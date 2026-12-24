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
