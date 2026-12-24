"""One local snapshot for the Perch monitor. Only stdout crosses back to the view."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
import monitor_reports
import monitor_writes


def run(args, timeout=2):
    return subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True,
                          timeout=timeout, encoding='utf8', errors='replace', check=True).stdout


def seconds(value):
    days, sep, clock = value.rpartition('-')
    fields = [int(v) for v in clock.split(':')]
    return (int(days)*86400 if sep else 0) + sum(v*60**i for i,v in enumerate(reversed(fields)))


def processes():
    table={}
    if os.name=='nt':
        # Filter command lines inside PowerShell. Discard all but JVM launcher metadata.
        script = r"""
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
$ErrorActionPreference='Stop'
Get-CimInstance Win32_Process | ForEach-Object {
 $j=''; $cpu=$null; $elapsed=0
 if ($_.Name -in 'java.exe','javaw.exe') { $j=$_.CommandLine }
 if ($_.CreationDate) { $elapsed=([DateTime]::Now-$_.CreationDate).TotalSeconds }
 if ($elapsed -gt 0) { $cpu=([double]$_.UserModeTime+[double]$_.KernelModeTime)/100000/$elapsed }
 @([int]$_.ProcessId,[int]$_.ParentProcessId,$_.WorkingSetSize,$cpu,[int]$elapsed,$_.Name,$j) | ConvertTo-Json -Compress
}
"""
        output=run(['powershell.exe','-NoProfile','-NonInteractive','-Command',script],5)
        for line in output.splitlines():
            pid,parent,rss,cpu,age,name,args=json.loads(line)
            table[pid]=dict(pid=pid,parent=parent,rss=int(rss or 0),cpu=round(cpu or 0,1),age=age,name=name,args=args)
    else:
        for line in run(['/bin/ps','-axo','pid=,ppid=,rss=,%cpu=,etime=,comm=']).splitlines():
            fields=line.split(None,5)
            if len(fields)!=6:
                continue
            pid,parent,rss,cpu,elapsed,comm=fields
            table[int(pid)]=dict(pid=int(pid),parent=int(parent),rss=int(rss)*1024,
                                 cpu=float(cpu.replace(',','.')),age=seconds(elapsed),name=Path(comm).name)
    return table


def owner(pid, table, roots):
    seen=set()
    while pid in table and pid>1 and pid not in seen:
        if pid in roots:
            return roots[pid]
        seen.add(pid)
        pid=table[pid]['parent']
    return None


def classify(name, args):
    if name.lower() not in ('java','javaw','java.exe','javaw.exe'):
        return name[:36]
    if re.search(r'\bsurefirebooter[-.]|\bForkedBooter\b',args,re.I):
        return 'ForkedBooter'
    if 'org.codehaus.plexus.classworlds.launcher.Launcher' in args or 'org.apache.maven.cli.MavenCli' in args or '-Dmaven.multiModuleProjectDirectory=' in args:
        return 'Maven'
    if 'GradleWorkerMain' in args and 'Gradle Test Executor' in args:
        return 'Gradle test'
    return 'Java'


def windows_codex(pids, opened):
    """Match locks to owners by OS file handles. Never infer a session from a folder."""
    import ctypes as ct
    import msvcrt
    import sqlite3
    from contextlib import closing
    base=Path.home()/'.codex'
    db=base/'state_5.sqlite'
    locks=base/'thread-writer-locks'
    if not db.is_file() or not locks.is_dir():
        return
    query=ct.windll.ntdll.NtQueryInformationFile
    query.argtypes=[ct.c_void_p,ct.c_void_p,ct.c_void_p,ct.c_uint32,ct.c_uint32]
    # FileProcessIdsUsingFileInformation returns a count followed by pointer-sized PIDs.
    with closing(sqlite3.connect(db.as_uri()+'?mode=ro',uri=True,timeout=.1)) as conn:
        for sid,path in conn.execute('SELECT id,rollout_path FROM threads ORDER BY updated_at DESC LIMIT 96'):
            if not isinstance(sid,str) or not monitor_writes.UUID.fullmatch(sid) or not isinstance(path,str):
                continue
            lock=locks/(sid+'.lock')
            if not lock.is_file() or lock.resolve()!=lock:
                continue
            try:
                with lock.open('rb') as f:
                    status=(ct.c_size_t*2)()
                    data=(ct.c_size_t*65)()
                    if query(msvcrt.get_osfhandle(f.fileno()),status,data,ct.sizeof(data),47)!=0:
                        continue
                    for pid in data[1:min(64,data[0])+1]:
                        if pid in pids:
                            opened.setdefault(pid,[]).append(path)
            except OSError:
                continue


def inspect_java_and_logs(java, codex, warnings):
    args,dirs,opened={},{},{}
    if os.name=='nt':
        if codex:
            import sqlite3
            try:
                windows_codex(codex,opened)
            except (OSError,sqlite3.Error,AttributeError):
                warnings.add('Codex 日志归属暂不可用')
        return args,dirs,opened
    if java:
        try:
            rows=run(['/bin/ps','-ww','-p',','.join(map(str,java)),'-o','pid=,command='])
            for line in rows.splitlines():
                fields=line.split(None,1)
                if len(fields)==2:
                    args[int(fields[0])]=fields[1]
        except (OSError,subprocess.SubprocessError):
            warnings.add('部分 JVM 无法识别')
    if sys.platform=='darwin' and (java or codex):
        try:
            data=run(['/usr/sbin/lsof','-nP','-w','-p',','.join(map(str,java|codex)),'-F0pfn'])
            pid,fd=None,None
            for item in data.split('\0'):
                item=item.lstrip('\n')
                if item.startswith('p'):
                    pid=int(item[1:])
                elif item.startswith('f'):
                    fd=item[1:]
                elif item.startswith('n'):
                    if pid in java and fd=='cwd':
                        dirs[pid]=item[1:]
                    if pid in codex and item.endswith('.jsonl'):
                        opened.setdefault(pid,[]).append(item[1:])
        except (OSError,ValueError,subprocess.SubprocessError):
            warnings.add('部分进程目录或日志不可读')
    elif sys.platform.startswith('linux'):
        for pid in java|codex:
            proc=Path('/proc')/str(pid)
            try:
                if pid in java:
                    dirs[pid]=os.readlink(proc/'cwd')
                if pid in codex:
                    for fd in (proc/'fd').iterdir():
                        try:
                            file=os.readlink(fd)
                        except FileNotFoundError:
                            continue
                        if file.endswith('.jsonl'):
                            opened.setdefault(pid,[]).append(file)
            except OSError:
                warnings.add('部分进程目录或日志不可读')
    return args,dirs,opened


def build_dir(args, cwd):
    m=re.search(r'-Dmaven\.multiModuleProjectDirectory=(?:"([^"]+)"|(.+?)(?=" | -\S| org\.|$))',args)
    if m:
        root=monitor_writes.path_for((m[1] or m[2]).rstrip('"'))
        if root and root.is_dir():
            return root
    # Gradle workers report the test task temporary directory, even without a process cwd on Windows.
    gradle=re.search(r'-Dorg\.gradle\.internal\.worker\.tmpdir="?([^"]+?[/\\]build[/\\]tmp[/\\]test[/\\]work)(?="|\s|$)',args)
    if gradle:
        temp=monitor_writes.path_for(gradle[1])
        if temp and temp.parts[-4:]==('build','tmp','test','work') and temp.parents[3].is_dir():
            return temp.parents[3]
    return cwd


def snapshot(request):
    table=processes()
    now=time.time()
    sessions=[]
    warnings=set()
    groups={}
    for s in request['sessions']:
        address=s['address']
        pid=s['pid']
        if not re.fullmatch(r't[A-Za-z0-9]+',address) or not isinstance(pid,int) or pid<=1 or pid not in table:
            warnings.add('部分终端进程已退出或不可用')
            continue
        if s.get('since') and now-table[pid]['age'] > s['since']+8:
            warnings.add('进程已更换，等待重新采样')
            continue
        row=dict(address=address,pid=pid,front=s.get('front'),since=s.get('since',0),provider=s.get('provider'),
                 rss=0,cpu=0,processes=[])
        sessions.append(row)
        cwd=monitor_writes.path_for(s.get('cwd'))
        if cwd and cwd.is_dir() and cwd!=Path.home() and cwd.name:
            groups.setdefault(cwd,[]).append(row)
    roots={s['pid']:s for s in sessions}
    owned={pid:owner(pid,table,roots) for pid in table}
    java={pid for pid,s in owned.items() if s and table[pid]['name'].lower() in ('java','javaw','java.exe','javaw.exe')}
    live = [s for s in sessions if s['front'] and owned.get(s['front']) is s]
    codex={s['front'] for s in live if s['provider']=='codex'}
    args,dirs,opened=inspect_java_and_logs(java,codex,warnings)
    for pid,s in owned.items():
        if not s:
            continue
        p=table[pid]
        cmd=args.get(pid) or p.get('args') or ''
        name=classify(p['name'],cmd)
        cwd=monitor_writes.path_for(dirs.get(pid))
        if name in ('Maven','Gradle test'):
            cwd=build_dir(cmd,cwd)
            if cwd and cwd.name and cwd.is_dir():
                groups.setdefault(cwd,[]).append(dict(address=s['address'], start=now-p['age']))
            else:
                warnings.add('构建目录未确认，报告仅按最近时间显示')
        s['rss']+=p['rss']
        s['cpu']+=p['cpu']
        s['processes'].append(dict(pid=pid,name=name,rss=p['rss'],cpu=p['cpu'],folder=cwd.name if cwd else ''))
    for s in sessions:
        s['cpu']=round(s['cpu'],1)
        s['processes'].sort(key=lambda p:-p['rss'])
    core=table.get(request.get('core'))
    detail=request.get('view')
    issues=set()
    jobs=monitor_reports.collect(groups, now,detail=='tests',issues)
    notes=set()
    # CodeBuddy may run under Node without an agent report. Verify the registered
    # process against the live foreground process before trusting its session ID.
    starts={s['front']:now-table[s['front']]['age'] for s in live
            if s['provider']=='codebuddy' or (not s['provider'] and
                table[s['front']]['name'].lower() in ('node','node.exe','codebuddy','codebuddy.exe','cbc','cbc.exe'))}
    conflicts=monitor_writes.collect(live,opened,now,detail=='conflicts',notes,
                                     usage_detail=detail=='resources',buddy_starts=starts)
    if any(s not in live and s['provider'] in ('claude','codex') for s in sessions):
        notes.add('部分会话归属未确认')
    if not detail:
        sessions=[dict(address=s['address'],rss=s['rss']) for s in sessions]
        conflicts=[dict(key=c['key']) for c in conflicts]
    return dict(sessions=sessions,core=core['rss'] if core and core['name'].lower() in ('hc','hc.exe','herdr-core','herdr-core.exe') else None,
                jobs=jobs,conflicts=conflicts,warnings=sorted(warnings),reports=sorted(issues),notes=sorted(notes))


if __name__=='__main__':
    print(json.dumps(snapshot(json.loads(sys.argv[1])),ensure_ascii=True,allow_nan=False))
