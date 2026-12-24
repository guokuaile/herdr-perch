"""Synthetic local data only. No model or project folder is used."""
import datetime
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(sys.argv.pop(1)).resolve()
MOD = ROOT/'mods'/'perch-tabs'
sys.path.insert(0,str(MOD))
import monitor as mon
import monitor_reports as reports
import monitor_writes as writes

SID1='11111111-1111-1111-1111-111111111111'
SID2='22222222-2222-2222-2222-222222222222'


def write(file,text):
    file.parent.mkdir(parents=True,exist_ok=True)
    file.write_text(text,encoding='utf8')


def stamp(t):
    return datetime.datetime.fromtimestamp(t,datetime.timezone.utc).isoformat()


class UsageTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path=Path(tmp.name)/'rollout.jsonl'
        self.now=time.time()

    def rows(self, *events):
        write(self.path,''.join(json.dumps(e)+'\n' for e in events))

    def usage(self,sid,provider):
        state=writes.UsageState(sid,provider)
        list(writes.writes(self.path,sid,provider,None,self.now,self.now-900,set(),state))
        return state.result()

    def buddy(self, mid, inp=50, out=4, cached=42, **changes):
        u=dict(inputTokens=inp,outputTokens=out,totalTokens=inp+out)
        if cached is not None:
            u['inputTokensDetails']=[dict(cached_tokens=cached)]
        data=dict(messageId=mid,usage=u)
        return dict(dict(timestamp=int((self.now-4)*1000),type='message',role='assistant',
                         sessionId=SID1,providerData=data),**changes)

    def test_codebuddy_message_calls_and_cache_share_one_total(self):
        a=self.buddy('reply')
        tool=self.buddy('tools',10,2,3,type='function_call',role=None)
        self.rows(a,tool,dict(tool,type='message',role='assistant'),
                  self.buddy('other',sessionId=SID2),self.buddy('side',isSidechain=True),
                  self.buddy('fake',isSynthetic=True),self.buddy('credit',type='credit-usage'),
                  self.buddy('user',role='user'),self.buddy('future',timestamp=int((self.now+90)*1000)))
        self.assertEqual(self.usage(SID1,'codebuddy'),
                         dict(input=60,output=6,total=66,cached=45,at=a['timestamp']/1000,partial=False,stale=False))
        self.assertIsNone(self.usage(SID1,'claude'))
        self.assertIsNone(self.usage(SID1,'codex'))

    def test_codebuddy_counter_quality_and_partial_read(self):
        a=self.buddy('reply')
        b=self.buddy('text',3,0,None)
        self.rows(a,b)
        self.assertIsNone(self.usage(SID1,'codebuddy')['cached'])
        for value in (-1, 1.5, True, 10**12+1):
            bad=self.buddy('bad')
            bad['providerData']['usage']['inputTokens']=value
            self.rows(a,bad)
            got=self.usage(SID1,'codebuddy')
            self.assertEqual((got['total'],got['partial']),(54,True))
        zero=self.buddy('zero',0,0,0)
        self.rows(zero)
        self.assertEqual(self.usage(SID1,'codebuddy')['total'],0)
        self.rows(self.buddy('bad-cache',cached=51))
        self.assertIsNone(self.usage(SID1,'codebuddy')['cached'])
        self.rows(a,b)
        with patch.object(writes,'TAIL_BYTES',len(json.dumps(b))+4):
            got=self.usage(SID1,'codebuddy')
        self.assertEqual((got['total'],got['partial']),(3,True))
        bad=self.buddy('bad-total')
        bad['providerData']['usage']['totalTokens']=401
        self.rows(bad)
        self.assertIsNone(self.usage(SID1,'codebuddy'))

    def test_codebuddy_two_panes_same_project_and_recycled_pid(self):
        home=self.path.parent.resolve()
        base=home/'.codebuddy'
        table={i:dict(pid=i,parent=parent,name=name,rss=500,cpu=3,age=20) for i,parent,name in [
            (20,1,'shell'),(21,20,'node'),(30,1,'shell'),(31,30,'node.exe')]}
        sessions=[dict(address='t1',pid=20,front=21,provider='codebuddy'),
                  dict(address='t2',pid=30,front=31,provider='')]
        for pid, sid in [(21,SID1),(31,SID2)]:
            reg=dict(pid=pid,sessionId=sid,processIdentity=dict(procStart=stamp(self.now-20)))
            write(base/'sessions'/(str(pid)+'.json'),json.dumps(reg))
            self.path=base/'projects'/'same'/(sid+'.jsonl')
            self.rows(self.buddy('m',pid,1,4,sessionId=sid,content='private-example'))
        def snapshot(view):
            with patch.object(mon,'processes',return_value=table),patch.object(Path,'home',return_value=home), \
                    patch.object(mon.time,'time',return_value=self.now):
                return mon.snapshot(dict(sessions=sessions,view=view))
        with patch.object(writes,'writes',wraps=writes.writes) as reader:
            for view in ('','tests','conflicts'):
                d=snapshot(view)
                self.assertTrue(all('usage' not in r for r in d['sessions']))
            reader.assert_not_called()
        result=snapshot('resources')
        for secret in (SID1,SID2,'private-example','same','.codebuddy'):
            self.assertNotIn(secret,json.dumps(result))
        self.assertEqual([(s['provider'],s['usage']['total']) for s in result['sessions']],
                         [('codebuddy',22),('codebuddy',32)])
        table[21]['age']=4
        self.assertNotIn('usage',snapshot('resources')['sessions'][0])
        table[21]['age']=20
        sessions[0]['front']=31
        self.assertNotIn('usage',snapshot('resources')['sessions'][0])
        sessions[0]['front']=21
        write(base/'projects'/'other'/(SID1+'.jsonl'),'{}')
        self.assertNotIn('usage',snapshot('resources')['sessions'][0])
        write(base/'sessions'/'31.json',json.dumps(dict(reg,pid=21)))
        self.assertNotIn('usage',snapshot('resources')['sessions'][1])

    def test_claude_repeated_message_and_other_session(self):
        def event(sid, mid, inp, out, cache, offset):
            return dict(timestamp=stamp(self.now+offset),type='assistant',sessionId=sid,
                        message=dict(id=mid,usage=dict(input_tokens=inp,output_tokens=out,
                                          cache_read_input_tokens=cache,cache_creation_input_tokens=0)))
        self.rows(event(SID1,'m1',2,4,20,-5),event(SID1,'m1',2,9,20,-4),
                  event(SID2,'secret',900,900,900,-3),event(SID1,'m2',1,1,3,-2))
        got=self.usage(SID1,'claude')
        self.assertEqual({k:got[k] for k in ('total','input','output','cached','partial')},
                         dict(total=36,input=26,output=10,cached=23,partial=False))
        self.assertAlmostEqual(got['at'],self.now-2,places=1)

    def test_codex_latest_report_and_partial_tail(self):
        def event(total,inp,out,cached,offset):
            return dict(timestamp=stamp(self.now+offset),type='event_msg',payload=dict(type='token_count',
                        info=dict(total_token_usage=dict(total_tokens=total,input_tokens=inp,
                                         output_tokens=out,cached_input_tokens=cached))))
        self.rows(event(20,15,5,3,-4),event(50,40,10,8,-3),event(45,40,5,41,0),
                  dict(timestamp=stamp(self.now-2),type='event_msg',payload=dict(type='token_count',info={})))
        got=self.usage(SID1,'codex')
        self.assertEqual([got[k] for k in ('total','input','output','cached','partial')],[50,40,10,8,False])
        write(self.path,'x'*writes.TAIL_BYTES+'\n'+json.dumps(event(55,44,11,9,-1))+'\n')
        got=self.usage(SID1,'codex')
        self.assertEqual(got['total'],55)
        self.assertFalse(got['partial'])

    def test_missing_cache_is_not_a_reported_zero(self):
        usage=dict(input_tokens=7,output_tokens=4,total_tokens=11)
        self.rows(dict(timestamp=stamp(self.now-2),type='event_msg',
                       payload=dict(type='token_count',info=dict(total_token_usage=usage))))
        self.assertIsNone(self.usage(SID1,'codex')['cached'])

    def test_claude_usage_does_not_cross_sessions_or_sidechains(self):
        event=dict(timestamp=stamp(self.now-1),type='assistant',sessionId=SID1,
                   message=dict(id='a',usage=dict(input_tokens=10,output_tokens=5,cache_creation_input_tokens=3)))
        self.rows(event,dict(event,isSidechain=True,message=dict(id='extra',usage=event['message']['usage'])),
                  dict(event,sessionId=SID2),dict(event,isSynthetic=True),
                  dict(event,message=dict(id='other',usage=dict(input_tokens=-2,output_tokens=1))))
        result=self.usage(SID1,'claude')
        self.assertEqual((result['total'],result['cached'],result['partial']),(18,3,True))

    def test_missing_claude_message_usage_marks_subtotal(self):
        row=dict(type='assistant',sessionId=SID1,timestamp=stamp(self.now-2))
        for empty in (None,{},[]):
            self.rows(dict(row,message=dict(id='a',usage=dict(input_tokens=10,output_tokens=3))),
                      dict(row,message=dict(id='b',usage=empty)))
            got=self.usage(SID1,'claude')
            self.assertEqual((got['total'],got['partial']),(13,True))

    def test_invalid_newer_codex_count_retains_timestamp_and_flags_last_known(self):
        def report(n,seconds):
            return dict(timestamp=stamp(self.now-seconds),type='event_msg',payload=dict(type='token_count',
                        info=dict(total_token_usage=dict(total_tokens=n,input_tokens=8,output_tokens=4))))
        self.rows(report(12,6),report(4,5))
        got=self.usage(SID1,'codex')
        self.assertTrue(got.get('stale'))
        self.assertEqual(got['total'],12)
        self.assertAlmostEqual(got['at'],self.now-6,places=1)
        self.rows(report(12,6),report(4,5),report(15,2))
        self.assertFalse(self.usage(SID1,'codex').get('stale'))

    def test_two_real_rollouts_do_not_assign_a_random_total(self):
        home=self.path.parent.resolve()
        paths=[]
        for sid,total in [(SID1,25),(SID2,68)]:
            path=home/'.codex'/'sessions'/('rollout-'+sid+'.jsonl')
            meta=dict(timestamp=stamp(self.now-10),type='session_meta',payload=dict(id=sid))
            usage=dict(total_tokens=total,input_tokens=total-5,output_tokens=5)
            count=dict(timestamp=stamp(self.now-1),type='event_msg',payload=dict(type='token_count',
                       info=dict(total_token_usage=usage)))
            write(path,json.dumps(meta)+'\n'+json.dumps(count)+'\n')
            paths.append(str(path))
        row=dict(provider='codex',front=42,address='t1')
        for opened,n in [([paths[0]],25),([paths[1]],68),(paths,None),(paths[::-1],None)]:
            writes.collect([row],{42:opened},self.now,False,set(),home=home,usage_detail=True)
            self.assertEqual(row.get('usage',{}).get('total'),n)

        # A partially initialized second rollout can be the active session.
        write(Path(paths[1]),'{"type":"session_meta"')
        writes.collect([row],{42:paths},self.now,False,set(),home=home,usage_detail=True)
        self.assertNotIn('usage',row)
        unrelated=str(home/'.codex'/'history.jsonl')
        writes.collect([row],{42:[paths[0],unrelated]},self.now,False,set(),home=home,usage_detail=True)
        self.assertEqual(row['usage']['total'],25)

    def test_codex_root_and_nested_helpers_share_a_process(self):
        home=self.path.parent.resolve()
        ids=[f'{n:08d}-1111-1111-1111-111111111111' for n in range(5)]
        def rollout(i,parent):
            source='cli' if parent is None else dict(subagent=dict(thread_spawn=dict(parent_thread_id=ids[parent])))
            meta=dict(type='session_meta',timestamp=stamp(self.now-10),payload=dict(id=ids[i],source=source))
            usage=dict(total_tokens=20+i,input_tokens=16+i,output_tokens=4)
            count=dict(timestamp=stamp(self.now-1),type='event_msg',payload=dict(type='token_count',
                       info=dict(total_token_usage=usage)))
            path=home/'.codex'/'sessions'/('rollout-'+ids[i]+'.jsonl')
            write(path,json.dumps(meta)+'\n'+json.dumps(count)+'\n')
            return str(path)

        row=dict(provider='codex',front=42,address='t1')
        def total(opened):
            writes.collect([row],{42:opened},self.now,False,set(),home=home,usage_detail=True)
            return row.get('usage',{}).get('total')

        a,b,c,d=rollout(0,None),rollout(1,0),rollout(2,1),rollout(3,0)
        with patch.object(writes,'writes',wraps=writes.writes) as reader:
            self.assertEqual(total([d,c,b,a]),20)
            self.assertEqual(reader.call_count,4)
        self.assertEqual(total([a,b,c,d]),20)
        self.assertIsNone(total([a,b,c,d,rollout(4,None)]))
        self.assertIsNone(total([a,c]))
        self.assertIsNone(total([b]))
        self.assertIsNone(total([a,b,rollout(2,3),rollout(3,2)]))

    def test_unknown_or_ambiguous_attribution(self):
        self.rows(dict(timestamp=stamp(self.now-1),type='assistant',sessionId=SID1,
                       message=dict(id='m',usage=dict(input_tokens=-1,output_tokens=4))))
        self.assertIsNone(self.usage(SID1,'claude'))
        rows=[dict(provider='codex',front=42,address='t1')]
        with patch.object(writes,'codex_logs',return_value=iter([(SID1,self.path,None,'cli'),(SID2,self.path,None,'cli')])):
            writes.collect(rows,{42:[str(self.path)]},self.now,False,set(),usage_detail=True)
        self.assertNotIn('usage',rows[0])

    def test_resource_usage_shares_one_bounded_read_and_idle_session(self):
        event=dict(timestamp=stamp(self.now-3600),type='event_msg',payload=dict(type='token_count',
                   info=dict(total_token_usage=dict(total_tokens=13,input_tokens=10,output_tokens=3,cached_input_tokens=7))))
        home=self.path.parent.resolve()
        self.path=home/'.codex'/'sessions'/('rollout-'+SID1+'.jsonl')
        self.rows(dict(type='session_meta',timestamp=stamp(self.now-7200),payload=dict(id=SID1,source='cli')),event)
        rows=[dict(provider='codex',front=42,address='t1',since=self.now-7200)]
        with patch.object(writes,'writes',wraps=writes.writes) as reader:
            hits=writes.collect(rows,{42:[str(self.path)]},self.now,False,set(),home=home,usage_detail=True)
            self.assertEqual(reader.call_count,1)
        self.assertEqual(hits,[])
        self.assertEqual(rows[0]['usage']['total'],13)

    def test_claude_partial_and_synthetic_are_explicit(self):
        def event(mid,inp,extra=None):
            msg=dict(id=mid,model='test',usage=dict(input_tokens=inp,output_tokens=2))
            if extra: msg.update(extra)
            return dict(timestamp=stamp(self.now-2),type='assistant',sessionId=SID1,message=msg)
        self.rows(event('old',10),event('synthetic',999,dict(model='<synthetic>')),event('new',3))
        with patch.object(writes,'TAIL_BYTES',len(json.dumps(event('new',3)))+4):
            got=self.usage(SID1,'claude')
        self.assertEqual(got['total'],5)
        self.assertTrue(got['partial'])


class Monitor(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home=Path(tmp.name).resolve()
        self.now=round(time.time(),3)
        self.repo=self.home/'example project'
        (self.repo/'.git').mkdir(parents=True)
        self.source=self.repo/'src'/'Main.java'
        write(self.source,'class Main {}\n')
        self.file=self.repo/'target/surefire-reports/TEST-sample.xml'
        self.notes=set()

    def sample(self):
        return reports.collect({self.repo:[dict(address='t1',start=self.now-4)]},self.now,True,self.notes)

    def test_tree(self):
        table={20:dict(parent=1),21:dict(parent=20),22:dict(parent=21),35:dict(parent=38),38:dict(parent=35)}
        self.assertEqual(mon.owner(22,table,{20:'parent',21:'child'}),'child')
        self.assertIsNone(mon.owner(38,table,{20:'parent'}))
        self.assertEqual(mon.seconds('2-00:01:15'),172875)
        self.assertEqual(mon.classify('java','-jar /test/surefirebooter-123.jar'),'ForkedBooter')
        self.assertEqual(mon.classify('java.exe','org.codehaus.plexus.classworlds.launcher.Launcher'),'Maven')
        self.assertEqual(mon.classify('sh','ForkedBooter'),'sh')
        self.assertEqual(mon.build_dir('java "-Dmaven.multiModuleProjectDirectory='+str(self.repo)+'" org.foo',None),self.repo)

    def test_gradle_root(self):
        folder=self.repo/'lib'
        temp=folder/'build/tmp/test/work'
        temp.mkdir(parents=True)
        for value in ('"-Dorg.gradle.internal.worker.tmpdir='+str(temp)+'"',
                      '-Dorg.gradle.internal.worker.tmpdir="'+str(temp)+'"'):
            args='java '+value+' -classpath gradle.jar GradleWorkerMain "Gradle Test Executor 1"'
            self.assertEqual(mon.classify('java.exe',args),'Gradle test')
            self.assertEqual(mon.build_dir(args,None),folder)
        self.assertIsNone(mon.build_dir('-Dorg.gradle.internal.worker.tmpdir=/unrelated',None))

    def test_root_limit_warns(self):
        groups={self.home/str(i):[dict(address='t3',start=self.now-1)] for i in range(37)}
        jobs=reports.collect(groups,self.now,False,self.notes)
        self.assertEqual(len(jobs),36)
        self.assertTrue(self.notes)

    def test_process_sample(self):
        request=dict(sessions=[dict(pid=os.getpid(),front=os.getpid(),address='t1',cwd=str(self.repo))],view='resources')
        result=subprocess.run([sys.executable,'-IBS','-X','utf8',str(MOD/'monitor.py'),json.dumps(request)],capture_output=True,timeout=20,check=True)
        data=json.loads(result.stdout)
        self.assertEqual(len(data['sessions']),1)
        row=data['sessions'][0]
        self.assertIn(os.getpid(),[p['pid'] for p in row['processes']])
        self.assertGreater(row['rss'],0)
        self.assertNotIn('args',result.stdout.decode())

    def test_isolation(self):
        table={i:dict(pid=i,parent=parent,name=name,rss=1024,cpu=1,age=7) for i,parent,name in [
            (11,1,'hc'),(12,11,'shell'),(13,12,'java'),(14,13,'java'),(15,12,'shell'),(16,15,'codex'),(17,11,'other')]}
        targets=[dict(pid=i,front=i,address='t'+str(i),cwd=str(self.repo)) for i in (12,15)]
        procinfo=({13:'-Dmaven.multiModuleProjectDirectory='+str(self.repo),14:'ForkedBooter'},{13:str(self.repo)},{})
        with patch.object(mon,'processes',return_value=table),patch.object(mon,'inspect_java_and_logs', return_value=procinfo):
            d=mon.snapshot(dict(sessions=targets,core=11,view='resources'))
            self.assertEqual([s['rss'] for s in d['sessions']],[3072,2048])
            self.assertEqual(d['core'],1024)
            self.assertEqual(d['jobs'][0]['address'],'t12')
            self.assertEqual(len(d['jobs']),1)
            self.assertEqual(d['sessions'][0]['processes'][-1]['name'],'ForkedBooter')
            targets[0]['since']=self.now-650
            self.assertEqual(len(mon.snapshot(dict(sessions=targets))['sessions']),1)

    def test_reports(self):
        write(self.repo/'src/test/java/example/Example.java','class Example {\n  void test() {}\n}\n')
        write(self.file,'<testsuites><testsuite><testcase name="a"/><testcase name="b"><skipped/></testcase>'
              '<testcase classname="example.Example" name="wrong"><failure message="expected 401">at example.Example.test(Example.java:2)</failure></testcase>'
              '<testcase name="bad"><error>not found</error></testcase></testsuite></testsuites>')
        row=self.sample()[0]
        self.assertEqual([row['passed'],row['skipped'],row['failed']],[1,1,2])
        self.assertIn('void test',row['errors'][0]['source'][1][1])
        os.utime(self.file,(self.now-20,self.now-20))
        self.assertEqual(self.sample()[0]['passed'],0)
        recent=reports.collect({self.repo:[dict(address='t1')]},self.now,False,self.notes)
        self.assertFalse(recent[0]['running'])
        self.assertIsNone(recent[0]['address'])
        self.assertEqual(recent[0]['failed'],2)
        self.assertFalse(recent[0]['errors'])
        os.utime(self.file,(self.now-3600,self.now-3600))
        self.assertEqual(reports.collect({self.repo:[dict(address='t1')]},self.now,False,self.notes),[])

    def test_modules(self):
        xml='<testsuite><testcase name="a"/></testsuite>'
        write(self.repo/'pom.xml','<project/>')
        write(self.repo/'lib/target/failsafe-reports/TEST-demo.xml',xml)
        write(self.repo/'api/build/test-results/test/TEST-demo.xml',xml)
        owners=[dict(address='t1',start=self.now-1),dict(address='t2',start=self.now-2)]
        report=reports.collect({self.repo:owners,self.repo/'lib':[dict(address='t1')]},self.now,True,self.notes)
        self.assertEqual(sum(j['passed'] for j in report),2)
        self.assertIsNone(report[0]['address'])

    def test_untrusted_reports(self):
        for xml in ('<partial','<!DOCTYPE a [<!ENTITY e "bad">]><testsuite>&e;</testsuite>'):
            self.notes.clear()
            write(self.file,xml)
            self.assertFalse(self.sample()[0]['updated'])
            self.assertTrue(self.notes)
        if os.name!='nt':
            self.file.unlink()
            write(self.home/'outside.xml','<testsuite><testcase/></testsuite>')
            self.file.symlink_to(self.home/'outside.xml')
            self.assertEqual(self.sample()[0]['passed'],0)

    def logs(self,tool='Edit',failed=False,other=None,interval=18):
        info=self.home/'.claude/sessions/20.json'
        claude=self.home/'.claude/projects/project'/(SID1+'.jsonl')
        codex=self.home/'.codex/sessions/2026/03/05'/('rollout-'+SID2+'.jsonl')
        write(info,json.dumps(dict(pid=20,sessionId=SID1,cwd=str(self.repo))))
        write(claude,'\n'.join(json.dumps(dict(sessionId=SID1,timestamp=stamp(self.now-interval-1),type=role,
              message=dict(content=[item]))) for role,item in [
            ('assistant',dict(type='tool_use',id='a',name=tool,input=dict(file_path=str(self.source)))),
            ('user',dict(type='tool_result',tool_use_id='a',is_error=failed,content='body never exported'))]))
        events=[dict(type='session_meta',payload=dict(id=SID2,cwd=str(other or self.repo))),
                dict(type='event_msg',timestamp=stamp(self.now-1),payload=dict(type='patch_apply_end',success=True,changes={'src/Main.java':{}}))]
        write(codex,'\n'.join(map(json.dumps,events))+'\n')
        self.sessions=[dict(address='t1',provider='claude',front=20),dict(address='t2',provider='codex',front=21)]
        self.opened={21:[str(codex)]}
        return codex

    def hits(self):
        return writes.collect(self.sessions,self.opened,self.now,False,self.notes,self.home)

    def test_writes(self):
        self.logs()
        hit=self.hits()[0]
        self.assertEqual([v['address'] for v in hit['events']],['t1','t2'])
        self.assertEqual(hit['file'],'src/Main.java')
        self.assertNotIn('body never exported',str(hit))
        self.logs(interval=12)
        self.assertNotEqual(self.hits()[0]['key'],hit['key'])
        self.opened={}
        self.assertEqual(self.hits(),[])

    def test_later_single_writer_preserves_overlap(self):
        path=self.logs(interval=180)
        event=json.loads(path.read_text().splitlines()[1])
        event['timestamp']=stamp(self.now-165)
        with path.open('a') as f:
            f.write(json.dumps(event)+'\n')
        hits=self.hits()
        self.assertEqual(len(hits),1)
        self.assertAlmostEqual(hits[0]['events'][-1]['time'],self.now-165,places=2)
        self.now+=901
        self.assertEqual(self.hits(),[])

    def test_tail_limit_warns(self):
        path=self.logs()
        with path.open('a') as f:
            f.write((json.dumps(dict(timestamp=stamp(self.now-1),text='x'*8192))+'\n')*400)
        self.assertEqual(self.hits(),[])
        self.assertTrue(self.notes)

    def test_no_guesses(self):
        other=self.home/'other'
        (other/'.git').mkdir(parents=True)
        for kwargs in [dict(failed=True),dict(tool='Read'),dict(other=other),dict(interval=121)]:
            self.logs(**kwargs)
            self.assertEqual(self.hits(),[],kwargs)
        self.logs()
        self.sessions[0]['since']=self.now
        self.assertEqual(self.hits(),[])

    def test_codex_pair(self):
        path=self.logs()
        call='*** Begin Patch\n*** Update File: src/Main.java\n@@\n-old\n+new\n*** End Patch'
        meta=path.read_text().splitlines()[0]
        for name,src,out,expected in [
                ('apply_patch',call,'error',0),
                ('apply_patch',call,'Success. Updated the following files:\nM src/Main.java',1),
                ('exec','text(await tools.apply_patch('+chr(96)+call+chr(96)+'))',[dict(text='Script completed\nWall time 0.1 seconds\nOutput:\n'),dict(text='{}')],1),
                ('exec','if(false) tools.apply_patch('+chr(96)+call+chr(96)+')','{}',0)]:
            events=[dict(type='custom_tool_call',name=name,input=src),dict(type='custom_tool_call_output',output=out)]
            write(path,meta+'\n'+'\n'.join(json.dumps(dict(type='response_item',timestamp=stamp(self.now-1),payload=dict(e,call_id='1'))) for e in events))
            self.assertEqual(len(self.hits()),expected)


if __name__=='__main__':
    unittest.main()
