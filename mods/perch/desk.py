"""Read local CLI histories on request. Live panes come only from Herdr."""
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
from quota import quotas
from transcript import clean, parse, history_prompts, history_input

UUID = re.compile(r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}')


def inside(path, base):
    return base.resolve() in path.resolve().parents


def file_for(r, home):
    sid,provider = r['session_id'],r['provider']
    p = Path(r.get('transcript_path') or '')
    root = home/('.codex/sessions' if provider=='codex' else '.claude/projects')
    if not p.is_absolute() or not UUID.fullmatch(sid) or not inside(p,root) or p.is_symlink():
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
    file = Path(raw)
    if '..' in file.parts or file.suffix.lower() not in {
        '.md','.txt','.mdx','.rst','.js','.ts','.jsx','.tsx','.css','.swift','.py',
        '.go','.java','.kt','.rs','.c','.cpp','.h','.vue','.sh','.sql','.toml','.json','.yaml','.yml'
    }: return None
    if not file.is_absolute():
        if not cwd or not Path(cwd).is_absolute(): return None
        file = Path(cwd)/file
    try:
        if file.is_symlink(): return None
        file = file.resolve(strict=True)
        if not cwd or not Path(cwd).is_absolute(): return None
        project = Path(cwd).resolve(strict=True)
        if project in (Path('/'), home.resolve()) or not project.is_dir(): return None
        roots = (project, home/'.claude/rules', home/'.claude/skills', home/'.agents/skills')
        if not any(inside(file,root) for root in roots): return None
        if re.search(r'(?i)(?:^|/)(?:\.git|\.ssh|\.aws|\.env|\.gnupg|\.kube)(?:/|$|\.)|(?:secret|credential|password|token|private[_-]?key|auth\.json)', str(file)): return None
        if file.is_file() and file.stat().st_uid==os.getuid(): return str(file)
    except (OSError, RuntimeError, ValueError):
        return None


def reference(record, home, handle):
    if not record or not isinstance(handle,str) or not re.fullmatch('[a-f0-9]{64}',handle): return None
    resolved = {}
    result = summary(record,home,documents=resolved)
    if any(handle in turn.get('links',{}).values() for turn in result['timeline']):
        return resolved.get(handle)


def summary(r, home, detail=True, previous=None, documents=None):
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
        stamp = f'{sid}-{stat.st_ino}-{stat.st_size}-{stat.st_mtime_ns}-{r.get("updated_at")}-{int(detail)}'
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
        info = parse(path,provider,sid,detail,reference_id)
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


def history(home):
    index = {}
    issues = []
    db = home/'.codex/state_5.sqlite'
    if db.is_file() and not db.is_symlink():
        try:
            with sqlite3.connect(db.as_uri()+'?mode=ro',uri=True,timeout=.2) as c:
                for sid,file,when,cwd,title,model in c.execute(
                    "SELECT id,rollout_path,updated_at,cwd,title,model FROM threads "
                    "WHERE source='cli' AND (has_user_event=1 OR length(trim(title))>0) "
                    "AND archived=0 ORDER BY updated_at DESC LIMIT 48"):
                    if isinstance(sid,str) and UUID.fullmatch(sid) and isinstance(file,str):
                        index.setdefault(sid,dict(session_id=sid,provider='codex',cwd=cwd,title=title,
                                                  model=model,transcript_path=file,updated_at=int(when)*1000))
        except (sqlite3.Error,ValueError,TypeError):
            issues.append('Codex 历史索引不可读')
    log = home/'.claude/history.jsonl'
    if log.is_file() and not log.is_symlink():
        try:
            with log.open('rb') as f:
                f.seek(max(log.stat().st_size-1024*1024,0))
                lines=f.read(1024*1024).splitlines()
            for raw in reversed(lines):
                try:
                    item=json.loads(raw)
                    sid=item.get('sessionId')
                    cwd=item.get('project')
                    label=history_input(home, 'claude', item.get('display'))[:80]
                    if not label or label.startswith(('[hidden]','<','!')):
                        continue
                    if not isinstance(sid,str) or not UUID.fullmatch(sid) or sid in index or not isinstance(cwd,str):
                        continue
                    folder=re.sub(r'[^a-zA-Z0-9]','-',cwd)
                    path=home/'.claude/projects'/folder/(sid+'.jsonl')
                    if not path.is_file():
                        continue
                    index[sid]=dict(session_id=sid,provider='claude',cwd=cwd,title=label.lstrip('/'),
                                    transcript_path=str(path),updated_at=int(item.get('timestamp') or 0))
                except (ValueError,TypeError,AttributeError,OSError):
                    continue
        except OSError:
            issues.append('Claude 历史索引不可读')
    rows=[]
    for r in sorted(index.values(),key=lambda v:-v['updated_at']):
        cwd=r.get('cwd')
        if not isinstance(cwd,str) or '\0' in cwd or not os.path.isabs(cwd) or not file_for(r,home):
            continue
        rows.append(dict(key=r['session_id'], provider=r['provider'],project=Path(cwd).name,
                         title=clean(r.get('title'),80),model=clean(r.get('model'),50),
                         time=r['updated_at'],resume=cwd if os.path.isdir(cwd) else None))
        if len(rows)>=48:
            break
    return rows,index,issues


def snapshot(request, home):
    mode = request.get('mode')
    if mode == 'reference':
        record = history(home)[1].get(request.get('id'))
        return {'path': reference(record, home, request.get('handle'))}
    out = {'issues': [], 'quota': quotas(home)}
    if mode == 'history':
        saved, index, issues = history(home)
        out.update(history=saved, issues=issues)
        if saved:
            sid = request.get('id')
            if not any(r['key'] == sid for r in saved):
                sid = saved[0]['key']
            out['detail'] = summary(index[sid], home, True, request.get('previous'))
    return out


if __name__ == '__main__':
    print(json.dumps(snapshot(json.loads(sys.argv[1]), Path.home()), ensure_ascii=False, allow_nan=False))
