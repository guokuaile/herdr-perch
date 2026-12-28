"""Read local CLI histories on request. Live panes come only from Herdr."""
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import shutil
import sys
from quota import quotas
from transcript import clean, parse, history_prompts, history_input, TURNS, MAX_TURNS

UUID = re.compile(r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}')
# The names the window shows and searches by.
LABELS = {'codex': 'Codex', 'claude': 'Claude'}
PAGE = 48
# shortcut: the whole prompt history is read on each refresh, up to this much of its end;
# past that the oldest sessions leave the list and the page says so. An index file would be the fix.
HISTORY_BYTES = 64 * 1024 * 1024


def local_path(value):
    if not isinstance(value, str) or not value or '\0' in value:
        return None
    if os.name == 'nt':
        # Rust may report a verbatim drive path. Do not probe UNC or device namespaces.
        value = re.sub(r'^\\\\\?\\(?=[A-Za-z]:[\\/])', '', value)
        if not re.match(r'^[a-zA-Z]:[\\/]', value) or ':' in value[2:]:
            return None
    p = Path(value)
    return p if p.is_absolute() else None


def owned(file):
    if os.name != 'nt':
        return file.stat().st_uid == os.getuid()
    # st_uid is always zero on Windows. Compare the owner's SID with the process token.
    import ctypes as ct
    adv = ct.windll.advapi32
    kernel = ct.windll.kernel32
    owner, descriptor, token = ct.c_void_p(), ct.c_void_p(), ct.c_void_p()
    if adv.GetNamedSecurityInfoW(str(file), 1, 1, ct.byref(owner), None, None, None, ct.byref(descriptor)):
        return False
    try:
        if not adv.OpenProcessToken(ct.c_void_p(-1), 8, ct.byref(token)):
            return False
        # Elevated Windows users may create files under TokenOwner rather than TokenUser.
        for kind in (1, 4):
            needed = ct.c_ulong()
            adv.GetTokenInformation(token, kind, None, 0, ct.byref(needed))
            if not needed.value:
                return False
            info = ct.create_string_buffer(needed.value)
            if not adv.GetTokenInformation(token, kind, info, len(info), ct.byref(needed)):
                return False
            if adv.EqualSid(owner, ct.c_void_p.from_buffer(info)):
                return True
        return False
    finally:
        if token.value:
            kernel.CloseHandle(token)
        kernel.LocalFree(descriptor)


def inside(path, base):
    return base.resolve() in path.resolve().parents


def file_for(r, home):
    sid,provider = r['session_id'],r['provider']
    p = local_path(r.get('transcript_path'))
    root = home/('.codex/sessions' if provider=='codex' else '.claude/projects')
    if not p or not UUID.fullmatch(sid) or not inside(p,root) or p.is_symlink():
        return None
    if p.name != sid+'.jsonl' and not (provider=='codex' and p.name.endswith('-'+sid+'.jsonl')):
        return None
    return p if p.is_file() else None


def small_json(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 256 * 1024:
        return {}
    data = json.loads(path.read_bytes())
    return data if isinstance(data, dict) else {}


def project_tasks(home, sid):
    root = home/'.claude/tasks'
    directory = root/sid
    if not UUID.fullmatch(sid) or not inside(directory,root) or directory.is_symlink():
        return []
    tasks = []
    for path in sorted(directory.glob('[0-9]*.json'))[:80]:
        try:
            d = small_json(path)
            text = clean(d.get('subject'))
            if text and d.get('status') in ('pending','in_progress','completed'):
                tasks.append(dict(id=str(d.get('id') or path.stem),text=text,status=d['status']))
        except (OSError,ValueError):
            continue
    return tasks


def document(raw, cwd, home):
    # Only structured tool paths, under known local roots. Never infer a file from a shell command.
    if not isinstance(raw, str) or not raw or len(raw)>4096 or any(ord(ch)<32 for ch in raw) or '://' in raw: return None
    directory = local_path(cwd)
    if not directory: return None
    file = local_path(raw) or Path(raw)
    if os.name == 'nt' and not local_path(raw) and (file.anchor or ':' in raw): return None
    if '..' in file.parts or file.suffix.lower() not in {
        '.md','.txt','.mdx','.rst','.js','.ts','.jsx','.tsx','.css','.swift','.py',
        '.go','.java','.kt','.rs','.c','.cpp','.h','.vue','.sh','.sql','.toml','.json','.yaml','.yml'
    }: return None
    if not file.is_absolute():
        file = directory/file
    try:
        if file.is_symlink(): return None
        file = file.resolve(strict=True)
        project = directory.resolve(strict=True)
        if project == project.parent or project == home.resolve() or not project.is_dir(): return None
        if not local_path(str(file)) or not local_path(str(project)): return None
        roots = (project, home/'.claude/rules', home/'.claude/skills', home/'.agents/skills')
        if not any(inside(file,root) for root in roots): return None
        if re.search(r'(?i)(?:^|/)(?:\.git|\.ssh|\.aws|\.env|\.gnupg|\.kube)(?:/|$|\.)|(?:secret|credential|password|token|private[_-]?key|auth\.json)', file.as_posix()): return None
        if file.is_file() and owned(file): return str(file)
    except (OSError, RuntimeError, ValueError):
        return None


def reference(record, home, handle, turns=TURNS):
    if not record or not isinstance(handle,str) or not re.fullmatch('[a-f0-9]{64}',handle): return None
    resolved = {}
    result = summary(record,home,documents=resolved,turns=turns)
    if any(handle in turn.get('links',{}).values() for turn in result['timeline']):
        return resolved.get(handle)


def summary(r, home, detail=True, previous=None, documents=None, turns=TURNS):
    sid = r['session_id']
    provider = r['provider']
    result = dict(key=sid, provider=provider, model=clean(r.get('model'),60),
                  time=r.get('updated_at'), project=Path(r.get('cwd') or '').name,
                  status=r.get('state'), tasks=[], timeline=[])
    try:
        path = file_for(r,home)
        if path is None:
            result['issue'] = '会话日志不可用'
            return result
        stat = path.stat()
        stamp = f'{sid}-{stat.st_ino}-{stat.st_size}-{stat.st_mtime_ns}-{r.get("updated_at")}-{int(detail)}-{turns}'
        tasks = project_tasks(home,sid) if provider=='claude' and detail else []
        if tasks:
            stamp += hashlib.sha256(json.dumps(tasks,ensure_ascii=False).encode()).hexdigest()[:16]
        if stamp == previous:
            return dict(unchanged=True,stamp=stamp)
        def reference_id(raw):
            file = document(raw, r.get('cwd'), home)
            if file:
                handle = hashlib.sha256((sid+'\0'+file).encode()).hexdigest()
                if documents is not None: documents[handle]=file
                return handle
        info = parse(path,provider,sid,detail,reference_id,turns)
        result['stamp']=stamp
        if not info.get('model'):
            info['model']=result['model']
        result.update(info)
        if detail and not info['timeline']:
            try:
                result['timeline'] = history_prompts(home,provider,sid)
                result['prompts_only'] = bool(result['timeline'])
            except (OSError, ValueError, OverflowError):
                result['issue'] = '日志缺少本轮提问，输入历史暂时不可读'
        if tasks:
            result['tasks']=tasks
        if not detail:
            for name in ('last','timeline','tasks'):
                result.pop(name,None)
    except (OSError,ValueError,TypeError,KeyError,AttributeError,OverflowError):
        result['issue'] = '记录不完整或身份不匹配'
    return result


def sessions(home):
    """Every session that can be listed, by ID."""
    index = {}
    issues = []
    db = home/'.codex/state_5.sqlite'
    if db.is_file() and not db.is_symlink():
        try:
            with closing(sqlite3.connect(db.as_uri()+'?mode=ro',uri=True,timeout=.2)) as c:
                for sid,file,when,cwd,title,model in c.execute(
                    "SELECT id,rollout_path,updated_at,cwd,title,model FROM threads "
                    "WHERE source='cli' AND (has_user_event=1 OR length(trim(title))>0) "
                    "AND archived=0 ORDER BY updated_at DESC"):
                    if isinstance(sid,str) and UUID.fullmatch(sid) and isinstance(file,str):
                        index.setdefault(sid,dict(session_id=sid,provider='codex',cwd=cwd,title=title,
                                                  model=model,transcript_path=file,updated_at=int(when)*1000))
        except (sqlite3.Error,ValueError,TypeError):
            issues.append('Codex 历史索引不可读')
    log = home/'.claude/history.jsonl'
    if log.is_file() and not log.is_symlink():
        try:
            with log.open('rb') as f:
                size=log.stat().st_size
                f.seek(max(size-HISTORY_BYTES,0))
                lines=f.read(HISTORY_BYTES).splitlines()
            if size>HISTORY_BYTES:
                issues.append('Claude 输入历史太长，更早的会话没有列出')
            # Most lines belong to a session already listed or to one whose log is gone: settle those first.
            gone=set()
            for raw in reversed(lines):
                try:
                    item=json.loads(raw)
                    sid=item.get('sessionId')
                    cwd=item.get('project')
                    if (not isinstance(sid,str) or sid in index or not isinstance(cwd,str) or (sid,cwd) in gone
                            or not UUID.fullmatch(sid)):
                        continue
                    label=history_input(home, 'claude', item.get('display'))[:80]
                    if not label or label.startswith(('[hidden]','<','!')):
                        continue
                    folder=re.sub(r'[^a-zA-Z0-9]','-',cwd)
                    path=home/'.claude/projects'/folder/(sid+'.jsonl')
                    if not path.is_file():
                        gone.add((sid,cwd))
                        continue
                    index[sid]=dict(session_id=sid,provider='claude',cwd=cwd,title=label.lstrip('/'),
                                    transcript_path=str(path),updated_at=int(item.get('timestamp') or 0))
                except (ValueError,TypeError,AttributeError,OSError):
                    continue
        except OSError:
            issues.append('Claude 历史索引不可读')
    return index, issues


def history(home, count=PAGE, query='', keep=None):
    """One page of sessions, newest first, and how many more there are. `keep` stays listed past the page."""
    index, issues = sessions(home)
    rows=[]
    more=0
    for r in sorted(index.values(),key=lambda v:-v['updated_at']):
        cwd=r.get('cwd')
        if not local_path(cwd) or not file_for(r,home):
            continue
        row = dict(key=r['session_id'], provider=r['provider'],project=Path(cwd).name,
                   title=clean(r.get('title'),80),model=clean(r.get('model'),50),
                   time=r['updated_at'],resume=str(local_path(cwd)) if local_path(cwd).is_dir() else None)
        # The same words the window filters by: title, project, model and program name.
        if query and query not in ' '.join((row['title'],row['project'],row['model'],LABELS[row['provider']])).lower():
            continue
        if len(rows)>=count and row['key']!=keep:
            more += 1
        else:
            rows.append(row)
    return rows,index,issues,more


def snapshot(request, home):
    mode = request.get('mode')
    turns = request.get('turns')
    turns = min(turns, MAX_TURNS) if type(turns) is int and turns > TURNS else TURNS
    if mode in ('reference', 'open'):
        record = sessions(home)[0].get(request.get('id'))
        path = reference(record, home, request.get('handle'), turns)
        if mode == 'open' and path:
            # Always launch a text editor, never the file's executable association.
            editors = ('notepad.exe',) if os.name == 'nt' else ('gnome-text-editor', 'kate', 'gedit', 'mousepad', 'pluma', 'xed', 'kwrite', 'code')
            editor = next(filter(None, map(shutil.which, editors)), None)
            if not editor:
                return {'error': '没有找到可用的图形文本编辑器'}
            process = subprocess.Popen([editor, path], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                if process.wait(timeout=0.6) != 0:
                    return {'error': '文本编辑器启动失败'}
            except subprocess.TimeoutExpired:
                # A new GUI window owns the file and outlives this short-lived reader.
                return {'path': path}
        return {'path': path}
    out = {'issues': [], 'quota': quotas(home)}
    if mode == 'history':
        count, query = request.get('count'), request.get('query')
        saved, index, issues, more = history(home, min(count, 4800) if type(count) is int and count > 0 else PAGE,
                                             query.strip().lower()[:80] if isinstance(query, str) else '', request.get('id'))
        out.update(history=saved, issues=issues, more=more)
        if saved:
            sid = request.get('id')
            if not any(r['key'] == sid for r in saved):
                sid = saved[0]['key']
            out['detail'] = summary(index[sid], home, True, request.get('previous'), turns=turns)
    return out


if __name__ == '__main__':
    print(json.dumps(snapshot(json.loads(sys.argv[1]), Path.home()), ensure_ascii=False, allow_nan=False))
