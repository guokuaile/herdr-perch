"""Read recent edits and token counters for live local sessions without storing logs."""
import datetime
import difflib
import hashlib
import itertools
import json
import os
from pathlib import Path
import re
import subprocess

UUID = re.compile(r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}')
HORIZON = 900
COINCIDENCE = 120
TAIL_BYTES = 3 * 1024 * 1024


def token_count(value):
    return type(value) is int and 0<=value<=10**12


class UsageState:
    def __init__(self, sid, provider):
        self.sid,self.provider=sid,provider
        self.partial=False
        self.stale=False
        self.by_message={}
        self.latest=None
        self.at=None

    def consume(self,event,stamp,now):
        if not 0<stamp<=now+1:
            return
        if self.provider=='claude':
            if event.get('sessionId')!=self.sid or event.get('isSidechain') or event.get('isSynthetic') or event.get('type')!='assistant':
                return
            msg=event.get('message')
            if not isinstance(msg,dict) or msg.get('model')=='<synthetic>' or not isinstance(msg.get('id'),str) or not msg['id']:
                return
            u=msg.get('usage')
            if not isinstance(u,dict) or not all(token_count(u.get(k)) for k in ('input_tokens','output_tokens')):
                self.partial=True
                return
            read=u.get('cache_read_input_tokens',0)
            created=u.get('cache_creation_input_tokens',0)
            if not token_count(read) or not token_count(created):
                self.partial=True
                return
            # Claude separates cache hits and writes. Codex includes hits in input.
            cached=read+created
            self.by_message[msg['id']]=(u['input_tokens']+cached,u['output_tokens'],cached)
            self.at=stamp
        elif self.provider=='codebuddy':
            if event.get('sessionId')!=self.sid or event.get('isSidechain') or event.get('isSynthetic'):
                return
            if event.get('type')!='function_call' and not (event.get('type')=='message' and event.get('role')=='assistant'):
                return
            data=event.get('providerData')
            if not isinstance(data,dict) or data.get('isTeamMember'):
                return
            mid=data.get('messageId')
            u=data.get('usage')
            # Text and tool records may share one response. Only one needs usage.
            if not isinstance(mid,str) or not mid:
                if u is not None: self.partial=True
                return
            if u is None:
                self.by_message.setdefault(mid,None)
                return
            if not isinstance(u,dict) or not all(token_count(u.get(k)) for k in ('inputTokens','outputTokens','totalTokens')):
                self.partial=True
                return
            inp,out=u['inputTokens'],u['outputTokens']
            if u['totalTokens']!=inp+out:
                self.partial=True
                return
            details=u.get('inputTokensDetails')
            cached=None
            if isinstance(details,list) and len(details)==1 and isinstance(details[0],dict):
                hit=details[0].get('cached_tokens')
                if token_count(hit) and hit<=inp:
                    cached=hit
            self.by_message[mid]=(inp,out,cached)
            self.at=stamp
        elif self.provider=='codex':
            p=event.get('payload')
            if event.get('type')!='event_msg' or not isinstance(p,dict) or p.get('type')!='token_count':
                return
            # Until validation succeeds, retain the previous snapshot and its timestamp.
            self.stale=True
            info=p.get('info')
            u=info.get('total_token_usage') if isinstance(info,dict) else None
            if not isinstance(u,dict) or not all(token_count(u.get(k)) for k in ('total_tokens','input_tokens','output_tokens')):
                return
            cached=u.get('cached_input_tokens')
            if cached is not None and (not token_count(cached) or cached>u['input_tokens']):
                return
            if u['total_tokens']<u['input_tokens']+u['output_tokens']:
                return
            self.stale=False
            self.latest=(u['total_tokens'],u['input_tokens'],u['output_tokens'],cached)
            self.at=stamp

    def result(self):
        if self.by_message:
            rows=[row for row in self.by_message.values() if row is not None]
            if not rows:
                return None
            if len(rows)!=len(self.by_message):
                self.partial=True
            inp=sum(row[0] for row in rows)
            out=sum(row[1] for row in rows)
            cached=sum(row[2] for row in rows) if all(row[2] is not None for row in rows) else None
            self.latest=(inp+out,inp,out,cached)
        if self.latest is None or self.latest[0]>10**12:
            return None
        total,inp,out,cached=self.latest
        return dict(total=total,input=inp,output=out,cached=cached,
                    partial=self.provider!='codex' and self.partial,stale=self.stale,at=self.at)


def path_for(text, base=None):
    if not isinstance(text, str) or not text or any(ord(ch)<32 for ch in text) or text.startswith(('//','\\\\')):
        return None
    p = Path(text)
    if os.name=='nt' and (':' in text[2:] or (p.anchor and not p.is_absolute())):
        return None
    if not p.is_absolute():
        if not base:
            return None
        p = base/p
    try:
        return p.resolve()
    except (OSError,ValueError,RuntimeError):
        return None


def workspace(folder):
    if folder:
        for f in (folder, *folder.parents):
            if (f/'.git').exists():
                return f
    return None


def safe_file(p, base):
    return (p and base in p.parents and p.resolve()==p and not p.is_symlink() and p.is_file()
            and (os.name=='nt' or p.stat().st_uid==os.getuid()))


def registered_log(home, pid, provider, started=None):
    base = home/('.'+provider)
    info = base/'sessions'/('%d.json'%pid)
    if not safe_file(info,base) or info.stat().st_size>65536:
        return
    with info.open('rb') as f:
        data = json.loads(f.read(65536))
    if not isinstance(data,dict) or data.get('pid')!=pid:
        return
    if provider=='codebuddy':
        identity=data.get('processIdentity')
        start=identity.get('procStart') if isinstance(identity,dict) else None
        if started is None or not isinstance(start,str):
            return
        actual=datetime.datetime.fromisoformat(start.replace('Z','+00:00'))
        # OS elapsed time is sampled in whole seconds. Reject a recycled PID.
        if actual.tzinfo is None or abs(actual.timestamp()-started)>3:
            return
    sid = data.get('sessionId')
    if not isinstance(sid,str) or not UUID.fullmatch(sid):
        return
    projects = base/'projects'
    found = []
    with os.scandir(projects) as entries:
        for entry in entries:
            if entry.is_dir(follow_symlinks=False):
                path = Path(entry.path)/(sid+'.jsonl')
                if path.exists() and safe_file(path,projects):
                    found.append(path)
    if len(found)==1:
        yield sid,found[0],path_for(data.get('cwd'))


def codex_logs(home, opened):
    base = home/'.codex/sessions'
    for name in set(opened):
        path = Path(name)
        if path.suffix!='.jsonl' or base not in path.parents or not safe_file(path,base):
            continue
        with path.open('rb') as f:
            first = f.readline(1024*1024)
        if not first.endswith(b'\n'):
            continue
        row = json.loads(first)
        meta = row.get('payload') if isinstance(row,dict) else None
        if not isinstance(meta,dict) or row.get('type')!='session_meta':
            continue
        sid = meta.get('id') or meta.get('session_id')
        if isinstance(sid,str) and UUID.fullmatch(sid) and path.name.endswith(sid+'.jsonl'):
            yield sid,path,path_for(meta.get('cwd')),meta.get('source')


def codex_primary(logs):
    # One CLI process can hold its own rollout and all spawned assistants.
    # An incomplete tree, a second root or a cycle cannot identify a pane.
    if len(logs)==1 and logs[0][3] is None:
        return logs[0][0]  # legacy single rollout without a source field
    roots=set()
    children={}
    for sid,_,_,source in logs:
        if source=='cli':
            roots.add(sid)
            continue
        for key in ('subagent','thread_spawn','parent_thread_id'):
            source=source.get(key) if isinstance(source,dict) else None
        if not isinstance(source,str) or not UUID.fullmatch(source):
            return None
        children.setdefault(source,set()).add(sid)
    if len(roots)!=1:
        return None
    root=next(iter(roots))
    reached=set()
    while roots:
        sid=roots.pop()
        if sid in reached: return None
        reached.add(sid)
        roots.update(children.get(sid,()))
    return root if len(reached)==len(logs) else None


def output_text(raw):
    if isinstance(raw,list):
        return '\n'.join(p['text'] for p in raw if isinstance(p,dict) and isinstance(p.get('text'),str))
    return raw if isinstance(raw,str) else ''


def patch_call(p):
    # Never interpret shell, JS, template expressions or user message text.
    name, src = p.get('name'),p.get('input',p.get('arguments'))
    if not isinstance(src,str):
        return None
    if name=='exec':
        match = re.fullmatch(r'\s*(?:text\(\s*await tools\.apply_patch\(\x60([^\x60\\]+)\x60\)\))\s*;?\s*',src)
        if not match or '$'+'{' in src:
            return None
        src = match[1]
    elif name!='apply_patch':
        return None
    if not src.startswith('*** Begin Patch\n') or not src.strip().endswith('*** End Patch'):
        return None
    return name, re.findall(r'^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$',src,re.M)


def success(kind,raw):
    out = output_text(raw).strip()
    if kind=='exec':
        return bool(re.fullmatch(r'Script completed\s+Wall time [0-9.]+ seconds\s+Output:\s*\{\}',out))
    if out.startswith('{'):
        try:
            res=json.loads(out)
        except ValueError:
            return False
        if not isinstance(res,dict) or (res.get('metadata') or {}).get('exit_code',0)!=0:
            return False
        out=output_text(res.get('output'))
    return out.startswith('Success. Updated the following files:')


def writes(path, sid, provider, cwd, now, floor, warnings, usage_state=None):
    pending={}
    with path.open('rb') as stream:
        start = max(0,path.stat().st_size-TAIL_BYTES)
        if start:
            stream.seek(start)
            stream.readline(TAIL_BYTES)
        data=stream.read(TAIL_BYTES)
    if usage_state: usage_state.partial=start>0
    for line in data.splitlines():
        if len(line)>1024*1024:
            if usage_state: usage_state.partial=True
            if start and provider!='codebuddy':
                warnings.add('日志较大，仅核对部分写入')
            continue
        if not line:
            continue
        try:
            event=json.loads(line)
            if not isinstance(event,dict):
                continue
            raw=event.get('timestamp')
            if provider=='codebuddy' and type(raw) is int:
                stamp=raw/1000
            elif isinstance(raw,str):
                stamp=datetime.datetime.fromisoformat(raw.replace('Z','+00:00')).timestamp()
            else:
                continue
        except (ValueError,OverflowError,OSError,RecursionError):
            if usage_state: usage_state.partial=True
            continue
        if usage_state:
            usage_state.consume(event,stamp,now)
        if provider=='codebuddy':
            continue
        if start:
            if stamp>floor:
                warnings.add('日志较大，仅核对部分写入')
            start=0
        if not floor<=stamp<=now+1:
            continue
        changed=[]
        if provider=='claude':
            if event.get('sessionId')!=sid or event.get('isSidechain'):
                continue
            msg=event.get('message')
            if not isinstance(msg,dict) or not isinstance(msg.get('content'),list):
                continue
            for b in msg['content']:
                if not isinstance(b,dict):
                    continue
                if event.get('type')=='assistant' and b.get('type')=='tool_use' and b.get('name') in ('Write','Edit','MultiEdit','NotebookEdit'):
                    args=b.get('input')
                    key=b.get('id')
                    if isinstance(args,dict) and isinstance(key,str) and key:
                        pending[key]=(args.get('file_path') or args.get('notebook_path'),path_for(event.get('cwd')) or cwd)
                if event.get('type')=='user' and b.get('type')=='tool_result' and isinstance(b.get('tool_use_id'),str):
                    target=pending.pop(b['tool_use_id'],None)
                    if target and (b.get('is_error') is False or ('is_error' not in b and isinstance(event.get('toolUseResult'),dict) and not event['toolUseResult'].get('error'))):
                        changed.append(target)
        else:
            p=event.get('payload')
            if not isinstance(p,dict):
                continue
            kind=p.get('type')
            key=p.get('call_id')
            if event.get('type')=='turn_context':
                cwd=path_for(p.get('cwd')) or cwd
            if event.get('type')=='event_msg' and kind=='patch_apply_end' and p.get('success') is True and isinstance(p.get('changes'),dict):
                changed=[(f,cwd) for f in p['changes']]
            elif event.get('type')=='response_item' and isinstance(key,str) and key:
                if kind in ('custom_tool_call','function_call'):
                    call=patch_call(p)
                    if call:
                        pending[key]=(call,cwd)
                if kind in ('custom_tool_call_output','function_call_output'):
                    call=pending.pop(key,None)
                    if call and success(call[0][0],p.get('output')):
                        changed=[(f,call[1]) for f in call[0][1]]
        for text,base in changed:
            file=path_for(text,base)
            if file:
                yield file,stamp
    if start and provider!='codebuddy':
        warnings.add('日志较大，仅核对部分写入')


def changes(root, file):
    # Read a bounded HEAD blob, never run checkout filters, diff drivers or lazy fetch.
    rel=file.relative_to(root).as_posix()
    if any(part.startswith('.') for part in file.relative_to(root).parts) or file.suffix.lower() in ('.pem','.key','.p12','.pfx','.env') or file.name in ('credentials.json','auth.json'):
        return []
    if not file.is_file() or file.stat().st_size>256*1024:
        return []
    cmd=['git','--no-optional-locks','--no-lazy-fetch','--no-replace-objects','-c','core.fsmonitor=false','cat-file']
    name='HEAD:'+rel
    opts=dict(cwd=root,timeout=2,capture_output=True,stdin=subprocess.DEVNULL)
    size=subprocess.run(cmd+['-s',name],**opts)
    if size.returncode or not size.stdout.strip().isdigit() or int(size.stdout)>256*1024:
        return []
    old=subprocess.run(cmd+['blob',name],**opts)
    if old.returncode:
        return []
    with file.open('rb') as stream:
        new=stream.read(256*1024+1)
    if b'\0' in old.stdout or b'\0' in new:
        return []
    diff=difflib.unified_diff(old.stdout.decode('utf8','replace').splitlines(),new.decode('utf8','replace').splitlines(),n=2,lineterm='')
    return [s[:180] for s in itertools.islice(diff,2,27)]


def collect(sessions, opened, now, detail, warnings, home=None, usage_detail=False, buddy_starts=None):
    byfile={}
    home=home or Path.home().resolve()
    for session in sessions:
        provider=session['provider']
        pid=session['front']
        if usage_detail: session.pop('usage',None)
        if provider not in ('codex','claude'):
            if not usage_detail or provider not in (None,'','codebuddy') or not buddy_starts or pid not in buddy_starts:
                continue
            provider='codebuddy'
        try:
            primary=None
            if provider in ('claude','codebuddy'):
                started=buddy_starts[pid] if provider=='codebuddy' else None
                logs=list(registered_log(home,pid,provider,started))
                if provider=='codebuddy':
                    if not logs: continue
                    session['provider']=provider
                if usage_detail and len(logs)==1:
                    primary=logs[0][0]
            else:
                paths=opened.get(pid,[])
                records=list(itertools.islice(codex_logs(home,paths),13))
                logs=[row[:3] for row in records]
                if usage_detail and len(records)<=12:
                    base=home/'.codex/sessions'
                    candidates={p for p in map(Path,paths) if p.suffix=='.jsonl' and base in p.parents}
                    if len(records)==len(candidates):
                        primary=codex_primary(records)
            if len(logs)>12:
                warnings.add('仅核对部分活跃会话')
            selected=None
            for sid,path,base in logs[:12]:
                recent=path.stat().st_mtime>=now-HORIZON
                state=UsageState(sid,provider) if sid==primary else None
                if not recent and not state: continue
                floor=max(now-HORIZON,session.get('since',0))
                for file,stamp in writes(path,sid,provider,base,now,floor,warnings,state):
                    key=provider+':'+sid
                    if recent: byfile.setdefault(file,[]).append((key,dict(address=session['address'],provider=provider,time=stamp,base=base)))
                if state: selected=state.result()
            if selected: session['usage']=selected
            if not logs:
                warnings.add('部分会话缺少可核对的日志')
        except (OSError,ValueError,RuntimeError,TypeError,AttributeError,OverflowError):
            warnings.add('部分会话日志暂不可读')
    results=[]
    for file,items in byfile.items():
        if len(items)<2:
            continue
        root=workspace(file.parent)
        if not root:
            continue
        # Keep the newest overlap even when one writer later continues alone.
        entries=sorted(items,key=lambda x:(-x[1]['time'],x[0]))
        pair=next((b['time'] for (k,a),(j,b) in zip(entries,entries[1:])
                   if k!=j and a['time']-b['time']<=COINCIDENCE),None)
        if pair is None:
            continue
        newest={}
        for key,event in entries:
            if event['time']>pair+COINCIDENCE:
                continue
            if newest and next(iter(newest.values()))['time']-event['time']>COINCIDENCE:
                break
            newest.setdefault(key,event)
        chosen=list(newest.items())
        signature=hashlib.sha256(json.dumps([str(file),[(k,v['time']) for k,v in chosen]]).encode()).hexdigest()[:24]
        records=[dict(address=v['address'],provider=v['provider'],time=v['time'],session=k.split(':')[1][:8]) for k,v in reversed(chosen)]
        diff=[]
        if detail and len(results)<5 and any(v.get('base') and workspace(v['base'])==root for k,v in chosen):
            try:
                diff=changes(root,file)
            except (OSError,subprocess.TimeoutExpired,ValueError):
                warnings.add('部分差异暂不可用')
        results.append(dict(key=signature,file=file.relative_to(root).as_posix(),root=root.name,events=records,diff=diff))
    if len(results)>24:
        warnings.add('仅展示最近 24 个同文件提醒')
    return sorted(results,key=lambda r:-r['events'][-1]['time'])[:24]
