"""Synthetic logs and throwaway repositories only. No model, project folder or real session is read."""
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
sys.path.insert(0, str(ROOT/'mods'/'perch-tabs'))
import session_state as state

SID = '11111111-1111-1111-1111-111111111111'
SID2 = '22222222-2222-2222-2222-222222222222'
ENV = dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_SYSTEM=os.devnull,
           GIT_AUTHOR_NAME='t', GIT_AUTHOR_EMAIL='t@example.invalid', GIT_COMMITTER_NAME='t', GIT_COMMITTER_EMAIL='t@example.invalid')


def git(folder, *args):
    subprocess.run(('git', '-c', 'init.defaultBranch=main')+args, cwd=folder, env=ENV, check=True, capture_output=True)


# The repository checks need a git that can be told never to fetch by itself. The reading of logs does not.
MODERN = state.modern()
needs_git = unittest.skipUnless(MODERN, 'this git has no --no-lazy-fetch')


def stamp(t):
    return datetime.datetime.fromtimestamp(t, datetime.timezone.utc).isoformat()


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()/'home'
        self.home.mkdir()
        self.now = time.time()

    def repo(self, name, upstream=True):
        folder = self.home/'work'/name
        folder.mkdir(parents=True)
        git(folder, 'init', '-q')
        (folder/'a.txt').write_text('one\n')
        git(folder, 'add', '.')
        git(folder, 'commit', '-q', '-m', 'first')
        if upstream:
            bare = self.home/'remotes'/(name+'.git')
            bare.parent.mkdir(exist_ok=True)
            git(self.home, 'clone', '-q', '--bare', str(folder), str(bare))
            git(folder, 'remote', 'add', 'origin', str(bare))
            git(folder, 'fetch', '-q', 'origin')
            git(folder, 'branch', '-q', '--set-upstream-to=origin/main')
        return folder

    def claude(self, pid, events, cwd):
        """Registers the log under the front process, the child of the terminal's `pid`."""
        pid += 1
        base = self.home/'.claude'
        (base/'sessions').mkdir(parents=True, exist_ok=True)
        (base/'sessions'/('%d.json' % pid)).write_text(json.dumps(dict(pid=pid, sessionId=SID, cwd=str(cwd))))
        log = base/'projects'/'p'/(SID+'.jsonl')
        log.parent.mkdir(parents=True, exist_ok=True)
        log.write_text(''.join(json.dumps(dict(dict(sessionId=SID, cwd=str(cwd), timestamp=stamp(self.now-5)), **e))+'\n' for e in events))
        return log

    def run_state(self, pid, provider, cwd, cache=None):
        table = {pid: dict(pid=pid, parent=1, rss=0, cpu=0, age=60, name='zsh'),
                 pid+1: dict(pid=pid+1, parent=pid, rss=0, cpu=0, age=50, name=provider)}
        request = dict(sessions=[dict(address='t1', pid=pid, front=pid+1, since=0, cwd=str(cwd), provider=provider)], cache=cache)
        return state.snapshot(request, home=self.home, table=table, app=self.home/'.config'/'herdr-app')['sessions']


def use(name, **args):
    return dict(type='assistant', message=dict(content=[dict(type='tool_use', id='x', name=name, input=args)]))


@needs_git
class DeliveryTests(Base):
    def test_every_touched_repository_is_listed_not_only_the_current_folder(self):
        """The session sits in a parent folder that is no repository and changed three repositories under it."""
        parent = self.home/'work'
        a, b, c = self.repo('alpha'), self.repo('beta'), self.repo('gamma', upstream=False)
        d = self.repo('delta')
        (d/'a.txt').write_text('someone else is editing here\n')
        e = self.repo('epsilon')
        (e/'mirrored.txt').write_text('written by a script\n')
        (a/'a.txt').write_text('two\n')
        (a/'new.txt').write_text('x\n')
        (b/'a.txt').write_text('two\n')
        git(b, 'commit', '-q', '-am', 'second')
        self.claude(101, [
            use('Edit', file_path=str(a/'a.txt')),
            use('Write', file_path='new.txt') | dict(cwd=str(a)),
            use('Bash', command='cd '+b.as_posix()+' && git commit -am second'),
            use('Bash', command='git -C "'+c.as_posix()+'" add -A; cd relative/only; cd ~/nowhere'),
            # Looking is not delivering: a folder it only read or searched stays out, dirty or not.
            use('Bash', command='cd '+d.as_posix()+' && rg -n one . | head'),
            use('Bash', command='git -C '+d.as_posix()+' status; git -C '+d.as_posix()+' log --oneline | head -3; git -C '+d.as_posix()+' diff'),
            use('Read', file_path=str(d/'a.txt')),
            # A script run in a repository may have changed it.
            use('Bash', command='cd '+e.as_posix()+' && sh sync.sh && git status --short'),
        ], parent)
        got = self.run_state(101, 'claude', parent)['t1']
        self.assertIsNone(got['cut'])
        self.assertEqual({r['name']: (r['dirty'], r['ahead']) for r in got['repos']},
                         {'alpha': (2, 0), 'beta': (0, 1), 'epsilon': (1, 0), 'gamma': (0, None)})
        self.assertEqual([r['name'] for r in got['repos']][-1], 'gamma', 'clean repositories sort last')

    def test_only_the_current_folder_is_known_without_a_log(self):
        a = self.repo('alpha')
        (a/'a.txt').write_text('two\n')
        got = self.run_state(101, 'opencode', a/'missing-sub')['t1']
        self.assertEqual(got, dict(cut=None, partial=False, gaps=False, repos=[dict(name='alpha', path=str(a), dirty=1, ahead=0)]),
                         'the card needs the folder, not only the name')
        self.assertEqual(self.run_state(101, 'claude', self.home)['t1'], dict(cut=None, partial=True, gaps=False, repos=[]),
                         'home is never a repository to scan, and a known CLI without its log is an incomplete answer')

    def test_roots_are_remembered_after_they_leave_the_log_tail(self):
        a, b = self.repo('alpha'), self.repo('beta')
        (a/'a.txt').write_text('two\n')
        cache = self.home/'.config'/'herdr-app'/'data'/'perch-agents'/'touched-v1.json'
        cache.parent.parent.mkdir(parents=True)
        log = self.claude(101, [use('Edit', file_path=str(a/'a.txt'))], b)
        self.assertEqual({r['name'] for r in self.run_state(101, 'claude', b, str(cache))['t1']['repos']}, {'alpha', 'beta'})
        saved = json.loads(cache.read_text())
        self.assertEqual(list(saved['sessions']), ['claude:'+SID])
        self.assertNotIn('a.txt', cache.read_text(), 'the cache keeps roots, never file names or log text')
        if os.name != 'nt':
            self.assertEqual(oct(cache.stat().st_mode & 0o777), '0o600')
        log.write_text(json.dumps(dict(sessionId=SID, cwd=str(b), timestamp=stamp(self.now), type='user', message=dict(content='next')))+'\n')
        self.assertEqual({r['name'] for r in self.run_state(101, 'claude', b, str(cache))['t1']['repos']}, {'alpha', 'beta'})
        self.assertEqual({r['name'] for r in self.run_state(101, 'claude', b)['t1']['repos']}, {'beta'}, 'without the cache only the tail counts')
        self.assertEqual(list(cache.parent.iterdir()), [cache], 'no draft file is left behind')
        app = self.home/'.config'/'herdr-app'
        for elsewhere in (self.home.parent/'outside.json', self.home/'touched-v1.json', app/'touched-v1.json',
                          app/'data'/'touched-v1.json', app/'data'/'perch-agents'/'deeper'/'touched-v1.json', app/'data'/'perch-agents'/'touched.txt'):
            self.assertEqual(self.run_state(101, 'claude', b, str(elsewhere))['t1']['repos'][0]['name'], 'beta')
            self.assertFalse(elsewhere.exists(), 'only data/<mod>/<name>.json under this app home is ever written: '+str(elsewhere))
        with patch.object(state, 'remember', side_effect=OSError('disk full')):
            self.claude(101, [use('Edit', file_path=str(self.repo('gamma')/'a.txt'))], b)
            self.assertEqual(len(self.run_state(101, 'claude', b, str(cache))['t1']['repos']), 3, 'a cache that cannot be saved still answers')

    def test_codex_and_codebuddy_folders(self):
        a, b = self.repo('alpha'), self.repo('beta')
        patch = '*** Begin Patch\n*** Update File: a.txt\n@@\n-one\n+two\n*** End Patch'
        rows = [dict(type='turn_context', payload=dict(cwd=str(a))),
                dict(type='response_item', payload=dict(type='custom_tool_call', name='apply_patch', call_id='1', input=patch)),
                dict(type='response_item', payload=dict(type='custom_tool_call', name='exec', call_id='2',
                     input='const r = await tools.exec_command({cmd:"git add -A && git commit -m x",workdir:"'+b.as_posix()+'"}); text(r.output);')),
                dict(type='response_item', payload=dict(type='custom_tool_call', name='exec', call_id='3',
                     input='const r = await tools.exec_command({cmd:"rg -n one; git status",workdir:"'+self.home.as_posix()+'"}); text(r.output);'))]
        lines = [json.dumps(r).encode() for r in rows]
        self.assertEqual(state.mentioned(lines, 'codex', None, self.home), [a, b], 'a patch, then a commit in the named workdir; reads add nothing')
        c, d = self.repo('gamma'), self.repo('delta')
        call = lambda name, **args: json.dumps(dict(type='response_item', payload=dict(type='function_call', name=name, call_id='1',
                                                                                         arguments=json.dumps(args)))).encode()
        start = json.dumps(dict(type='turn_context', payload=dict(cwd=str(a)))).encode()
        for line, want, why in [
                (call('exec_command', cmd='git commit -am x', workdir=b.as_posix()), [b], 'the usual form: JSON arguments'),
                (call('shell', command=['bash', '-lc', 'cd '+c.as_posix()+' && touch f'], workdir=b.as_posix()), [c/'f'], 'a script handed to a shell'),
                (call('shell', command=['git', 'commit', '-m', "it's a; b"], workdir=b.as_posix()), [b], 'one command given as words'),
                (call('shell', command=['git', '-C', c.as_posix()]), [], 'words are not mistaken for a script'),
                (call('shell_command', command='rg -n one', workdir=b.as_posix()), [], 'reading adds nothing'),
                (call('exec_command', cmd='git add -A'), [a], 'no folder given: where the turn runs'),
                (call('exec_command', cmd='git add -A', workdir='sub'), [a/'sub'], 'a relative folder is under it'),
                (call('update_plan', command='rm -rf '+b.as_posix()), [], 'another tool with a command is not a shell line'),
                (call('execute_sql', command='git commit -am x', workdir=b.as_posix()), [], 'nor is one whose name only resembles a shell tool'),
                (json.dumps(dict(type='response_item', payload=dict(type='local_shell_call', call_id='1', action=dict(
                    type='exec', command=['bash', '-lc', 'make'], working_directory=d.as_posix())))).encode(), [d], 'the older record'),
                (json.dumps(dict(type='response_item', payload=dict(type='custom_tool_call', name='exec', call_id='4', input=(
                    'const [x, y] = await Promise.all([tools.exec_command({cmd:"ls",workdir:"'+c.as_posix()+'"}),'
                    ' tools.exec_command({cmd:"make",workdir:"'+d.as_posix()+'"})]);')))).encode(), [d], 'each call with its own folder')]:
            self.assertEqual(state.mentioned([start, line], 'codex', None, self.home), want, why)
        script = lambda text: json.dumps(dict(type='response_item', payload=dict(type='custom_tool_call', name='exec', call_id='5', input=text))).encode()
        for text, want in [("await tools.exec_command({'cmd':'git commit -am \\'x\\'','workdir':'%s'})" % b.as_posix(), [b]),
                           ('await tools.exec_command({cmd:`make`,workdir:`%s`})' % c.as_posix(), [c]),
                           ('await tools.exec_command({"cmd":"make\\ntouch f","workdir":"%s"})' % d.as_posix(), [d, d/'f'])]:
            gaps = []
            self.assertEqual(state.mentioned([start, script(text)], 'codex', None, self.home, gaps), want, text)
            self.assertEqual(gaps, [])
        gaps = []
        self.assertEqual(state.mentioned([start, script('await tools.exec_command({cmd: line, workdir: dir})')], 'codex', None, self.home, gaps), [])
        self.assertEqual(gaps, [True], 'a command that cannot be read here is counted, so the answer is marked incomplete')
        # A script that builds its command or its folder as it runs: nothing is guessed, and the gap is counted.
        for text in ('await tools.exec_command({cmd:`git -C ${d} add -A`})', 'await tools.exec_command({cmd:"cd " + d + " && make"})',
                     'await tools.exec_command({cmd, workdir})', 'await tools.exec_command(options)'):
            gaps = []
            self.assertEqual(state.mentioned([start, script(text)], 'codex', None, self.home, gaps), [], text)
            self.assertEqual(gaps, [True], text)
        # A command or a folder taken from a variable is not guessed, however plainly the script spells out its values.
        for text in ('const all = ["git -C %s commit -am x", "ls"]; for (const cmd of all) await tools.exec_command({cmd});' % b.as_posix(),
                     'for (const d of ["%s", "%s"]) await tools.exec_command({cmd:"git push", workdir: d});' % (b.as_posix(), c.as_posix()),
                     'await tools.exec_command({cmd:"git push", workdir: path.join(root, name)}); text("no output");'):
            gaps = []
            self.assertEqual(state.mentioned([start, script(text)], 'codex', None, self.home, gaps), [], text)
            self.assertEqual(gaps, [True], text)
        # A key is a key only where the call lists its own values, and a value is not a key whatever it says.
        gaps = []
        text = 'await tools.exec_command({env:{cmd:"rm -rf %s"}, title:"cmd", cmd:"git add -A", workdir:"%s"});' % (c.as_posix(), b.as_posix())
        self.assertEqual(state.mentioned([start, script(text)], 'codex', None, self.home, gaps), [b])
        self.assertEqual(gaps, [])
        # A quote inside a comment or a pattern opens no string, and a call left hidden behind one is a gap.
        make = 'await tools.exec_command({cmd:"make", workdir:"%s"})' % b.as_posix()
        for text in ("// don't touch main\n"+make, "/* the user's choice */ "+make, 'const bare = s => s.replace(/"/g, "").replace(/[/\']/, ""); '+make,
                     'const half = 4 / 2; // it\'s two\n'+make,
                     'await tools.exec_command({cmd:"make", // don\'t forget the folder\n workdir:"%s"})' % b.as_posix()):
            gaps = []
            self.assertEqual(state.mentioned([start, script(text)], 'codex', None, self.home, gaps), [b], text)
            self.assertEqual(gaps, [], text)
        gaps = []
        self.assertEqual(state.mentioned([start, script("const open = 'never closed; "+make)], 'codex', None, self.home, gaps), [])
        self.assertEqual(gaps, [True], 'a call that could not be found is not passed over in silence')
        # One pass over a script, whatever it holds.
        began = time.monotonic()
        for text in ('await tools.exec_command({cmd:"'+'\\"'*250000+'})', '"'+'cmd:"'*200000, 'await tools.exec_command({cmd:"x"});'*30000,
                     '= /'*300000, '/*'*400000, '//'+'\n//'*300000):
            list(state.scripted(text))
        self.assertLess(time.monotonic()-began, 5)
        gaps = []
        self.assertEqual(state.mentioned([start, script('await tools.exec_command({cmd:"cd X && make".replace("X", d)})')], 'codex', None, self.home, gaps), [])
        self.assertEqual(gaps, [True], 'a string that is built upon is not read as it stands')
        gaps = []
        self.assertEqual(state.mentioned([start, call('exec_command', cmd='git add -A')], 'codex', None, self.home, gaps, time.monotonic()-1), [])
        self.assertEqual(gaps, [True], 'when the time for reading is up, the rest counts as a gap')
        gaps = []
        text = 'await tools.exec_command({cmd:"git add -A && touch %s/f", workdir: d})' % c.as_posix()
        self.assertEqual(state.mentioned([start, script(text)], 'codex', None, self.home, gaps), [c/'f'],
                         'the folder is not known: only what the command names in full counts')
        self.assertEqual(gaps, [True])
        buddy = [dict(type='function_call', name='Edit', cwd=str(a), arguments=json.dumps(dict(file_path='sub/x.txt'))),
                 dict(type='function_call', name='Bash', cwd=str(a), arguments=json.dumps(dict(command='cd '+b.as_posix()+' && git push'))),
                 dict(type='function_call', name='Bash', cwd=str(a), arguments=json.dumps(dict(command='cd '+self.home.as_posix()+' && ls'))),
                 dict(type='function_call', name='Bash', cwd=str(a), arguments=json.dumps(dict(command='git commit -m x'))),
                 dict(type='function_call', name='Read', cwd=str(a), arguments=json.dumps(dict(file_path=str(self.home/'no'))))]
        self.assertEqual(state.mentioned([json.dumps(r).encode() for r in buddy], 'codebuddy', None, self.home), [a/'sub', b, a],
                         'an edit, a push after cd, then a commit where the record ran; oldest mention first')
        self.assertEqual(state.mentioned([b'{broken', b'x'*(state.LINE+1)], 'claude', None, self.home), [])
        applied = lambda done: json.dumps(dict(type='event_msg', payload=dict(type='patch_apply_end', success=done, changes={str(b/'a.txt'): {}}))).encode()
        self.assertEqual(state.mentioned([start, applied(True)], 'codex', None, self.home), [b])
        self.assertEqual(state.mentioned([start, applied(False)], 'codex', None, self.home), [], 'a patch that was refused changed nothing')
        big = json.dumps(dict(use('Write', file_path=str(a/'big.txt'), content='x'*(state.LINE+1)), cwd=str(a))).encode()
        gaps = []
        self.assertEqual(state.mentioned([big, b'y'*(state.LINE+1)], 'claude', None, self.home, gaps), [])
        self.assertEqual(gaps, [True], 'a tool call too long to read is a gap; any other long line is not')


@needs_git
class UncertainTests(Base):
    def test_one_bad_path_in_a_log_does_not_fail_the_look(self):
        a, b = self.repo('alpha'), self.repo('beta')
        self.claude(101, [use('Bash', command='cd /'+'x'*5000+' && make'), use('Bash', command='cd /var/root && make'),
                          use('Edit', file_path=str(a/'a.txt'))], b)
        self.assertIsNone(state.repository(Path('/'+'x'*5000), self.home))
        with patch.object(state.logs, 'workspace', side_effect=PermissionError('denied')):
            self.assertIsNone(state.repository(a, self.home))
        self.assertEqual({r['name'] for r in self.run_state(101, 'claude', b)['t1']['repos']}, {'alpha', 'beta'})

    def test_an_unreadable_log_or_a_silent_git_is_reported_as_unknown_not_as_clean(self):
        a, b = self.repo('alpha'), self.repo('beta')
        (a/'a.txt').write_text('two\n')
        cache = self.home/'.config'/'herdr-app'/'data'/'perch-agents'/'touched-v1.json'
        cache.parent.parent.mkdir(parents=True)
        self.claude(101, [use('Edit', file_path=str(a/'a.txt'))], b)
        self.assertFalse(self.run_state(101, 'claude', b, str(cache))['t1']['partial'])
        with patch.object(state, 'tail', side_effect=OSError('gone')):
            got = self.run_state(101, 'claude', b, str(cache))['t1']
        self.assertTrue(got['partial'], 'the log could not be read')
        self.assertEqual({r['name']: r['dirty'] for r in got['repos']}, {'alpha': 1, 'beta': 0}, 'what was learnt before still counts')
        answer = state.state
        with patch.object(state, 'state', side_effect=lambda root, until: None if root.name == 'alpha' else answer(root, until)):
            got = self.run_state(101, 'claude', b, str(cache))['t1']
        self.assertEqual([(r['name'], r['dirty'], r['ahead']) for r in got['repos']], [('alpha', None, None), ('beta', 0, 0)],
                         'a repository git did not answer for stays listed as unknown, ahead of the clean ones')
        with patch.object(state, 'REPOS', 1):
            got = self.run_state(101, 'claude', b, str(cache))['t1']
        self.assertEqual(sum(r['dirty'] is None for r in got['repos']), 1, 'past the cap a repository is unknown, not dropped')
        with patch.object(state, 'BUDGET', 0):
            got = self.run_state(101, 'claude', b, str(cache))['t1']
        self.assertEqual([r['dirty'] for r in got['repos']], [None, None], 'out of time, nothing is guessed')
        with patch.object(state, 'modern', return_value=False), patch.object(state, 'state', side_effect=AssertionError('asked')):
            self.assertEqual(self.run_state(101, 'claude', b, str(cache))['t1'], dict(cut=None, partial=False, gaps=False, repos=[]),
                             'an older git is never asked, and nothing is shown')

    def test_what_a_claude_helper_changed_is_read_from_its_own_log(self):
        a, b, c = self.repo('alpha'), self.repo('beta'), self.repo('gamma')
        log = self.claude(101, [use('Edit', file_path=str(a/'a.txt'))], b)
        helpers = log.with_suffix('')/'subagents'
        helpers.mkdir(parents=True)
        (helpers/'agent-1.jsonl').write_text(json.dumps(dict(use('Bash', command='git commit -am x'), isSidechain=True, cwd=str(c)))+'\n')
        (helpers/'agent-1.meta.json').write_text('{}')
        self.assertEqual({r['name'] for r in self.run_state(101, 'claude', b)['t1']['repos']}, {'alpha', 'beta', 'gamma'})
        # Only the newest helper logs are read.
        e = self.repo('epsilon')
        (helpers/'agent-0.jsonl').write_text(json.dumps(dict(use('Bash', command='git commit -am x'), isSidechain=True, cwd=str(e)))+'\n')
        os.utime(helpers/'agent-0.jsonl', (self.now-100, self.now-100))
        self.assertIn('epsilon', {r['name'] for r in self.run_state(101, 'claude', b)['t1']['repos']})
        with patch.object(state, 'HELPERS', 1):
            self.assertEqual({r['name'] for r in self.run_state(101, 'claude', b)['t1']['repos']}, {'alpha', 'beta', 'gamma'})
        if os.name != 'nt':
            d = self.repo('delta')
            outside = self.home/'elsewhere.jsonl'
            outside.write_text(json.dumps(dict(use('Edit', file_path=str(d/'a.txt')), cwd=str(d)))+'\n')
            (helpers/'agent-2.jsonl').symlink_to(outside)
            self.assertNotIn('delta', {r['name'] for r in self.run_state(101, 'claude', b)['t1']['repos']}, 'a link is not followed')

    def test_unfinished_repositories_are_listed_before_clean_ones_and_a_cut_is_marked(self):
        repos = [self.repo('r%02d' % n, upstream=False) for n in range(10)]
        (repos[0]/'a.txt').write_text('two\n')
        self.claude(101, [use('Edit', file_path=str(folder/'a.txt')) for folder in repos], repos[9])
        got = self.run_state(101, 'claude', repos[9])['t1']
        self.assertEqual((len(got['repos']), got['repos'][0]['name'], got['partial']), (state.ROOTS, 'r00', False),
                         'the oldest is kept because it is the unfinished one')
        with patch.object(state, 'ROOTS', 2):
            got = self.run_state(101, 'claude', repos[9])['t1']
        self.assertEqual((len(got['repos']), got['partial']), (2, True), 'more repositories than are even asked about')
        for folder in repos:
            (folder/'a.txt').write_text('two\n')
        got = self.run_state(101, 'claude', repos[9])['t1']
        self.assertEqual((len(got['repos']), got['partial']), (state.ROOTS, True), 'more unfinished than are listed')

    def test_a_long_log_first_seen_late_stays_marked_incomplete(self):
        a, b = self.repo('alpha'), self.repo('beta')
        cache = self.home/'.config'/'herdr-app'/'data'/'perch-agents'/'touched-v1.json'
        cache.parent.parent.mkdir(parents=True)
        self.claude(101, [use('Edit', file_path=str(a/'a.txt'))], b)
        with patch.object(state.logs, 'TAIL_BYTES', 64):
            self.assertTrue(self.run_state(101, 'claude', b, str(cache))['t1']['partial'], 'what came before the tail was never read')
        self.assertTrue(json.loads(cache.read_text())['sessions']['claude:'+SID]['late'])
        self.assertTrue(self.run_state(101, 'claude', b, str(cache))['t1']['partial'], 'and that stays so on later looks')
        cache.unlink()
        self.assertFalse(self.run_state(101, 'claude', b, str(cache))['t1']['partial'], 'a log seen whole from its start is complete')
        with patch.object(state.logs, 'TAIL_BYTES', 64):
            self.assertFalse(self.run_state(101, 'claude', b, str(cache))['t1']['partial'], 'and followed from its start, its tail is enough')

    def test_reading_stops_when_its_time_or_its_room_is_used_up(self):
        a, b, c = self.repo('alpha'), self.repo('beta'), self.repo('gamma')
        self.claude(101, [use('Edit', file_path=str(folder/'a.txt')) for folder in (a, b)], c)
        # A time already past: a clock that ticks coarsely, as on Windows, can stand still for a whole short read.
        with patch.object(state, 'READ', -1):
            got = self.run_state(101, 'claude', c)['t1']
        self.assertEqual(([r['name'] for r in got['repos']], got['gaps']), (['gamma'], True), "the pane's own folder is still answered for")
        lines = [json.dumps(dict(use('Edit', file_path=str(folder/'a.txt')), cwd=str(c))).encode() for folder in (a, b, c)]
        with patch.object(state, 'NOTED', 2):
            gaps = []
            self.assertEqual(state.mentioned(lines, 'claude', None, self.home, gaps), [b, c], 'the latest are kept')
            self.assertEqual(gaps, [True])

    def test_every_session_gets_its_latest_repository_asked_about_first(self):
        a, b, c, d = (self.repo(name, upstream=False) for name in ('alpha', 'beta', 'gamma', 'delta'))
        self.claude(101, [use('Edit', file_path=str(folder/'a.txt')) for folder in (a, b)], c)
        table = {pid: dict(pid=pid, parent=parent, rss=0, cpu=0, age=60, name='x') for pid, parent in ((101, 1), (102, 101), (201, 1), (202, 201))}
        request = dict(sessions=[dict(address='t1', pid=101, front=102, since=0, cwd=str(c), provider='claude'),
                                 dict(address='t2', pid=201, front=202, since=0, cwd=str(d), provider='opencode')])
        with patch.object(state, 'REPOS', 2):
            got = state.snapshot(request, home=self.home, table=table)['sessions']
        self.assertEqual([r['dirty'] for r in got['t2']['repos']], [0], "the second session does not wait behind the first one's list")
        self.assertEqual(sorted(r['dirty'] is None for r in got['t1']['repos']), [False, True, True])

    def test_no_filter_of_the_account_runs_for_the_question_either(self):
        """A filter set up for the whole account, as git-lfs is, would be started by git status and write files."""
        a = self.repo('alpha')
        mark = self.home/'filter-ran'
        account = self.home/'account.cfg'
        account.write_text('[filter "probe"]\n\tclean = touch "%s"; cat\n\trequired = true\n'
                           '[filter "odd=name.x"]\n\tprocess = touch "%s"\n\trequired = true\n' % (mark.as_posix(), mark.as_posix()))
        (a/'.git'/'info').mkdir(exist_ok=True)
        # Same size, later time: only reading the file through the filter can tell git whether it changed.
        (a/'a.txt').write_text('two\n')
        os.utime(a/'a.txt', (self.now+5, self.now+5))
        with patch.dict(os.environ, GIT_CONFIG_GLOBAL=str(account)):
            for driver in ('probe', 'odd=name.x'):
                (a/'.git'/'info'/'attributes').write_text('* filter=%s\n' % driver)
                self.assertEqual(state.state(a, time.monotonic()+10), dict(dirty=1, ahead=0), driver)
                self.assertFalse(mark.exists(), 'the filter command did not run: '+driver)
            # Without git's own word that every filter is off, the question is not asked.
            found = state.settings(a, time.monotonic()+10)
            with patch.object(state, 'settings', return_value=[('global', 'filter.probe.clean', 'still set')]):
                self.assertIsNone(state.filters_off(a, found, time.monotonic()+10))
            # A name that is not text is kept byte for byte, or the question is not asked.
            account.write_bytes(b'[filter "x\xff"]\n\tclean = touch "'+mark.as_posix().encode()+b'"; cat\n\trequired = true\n')
            (a/'.git'/'info'/'attributes').write_bytes(b'* filter=x\xff\n')
            self.assertIn(state.state(a, time.monotonic()+10), (None, dict(dirty=1, ahead=0)))
            self.assertFalse(mark.exists(), 'the filter command did not run: a name that is not text')
            account.write_text('[filter "probe"]\n\tclean = touch "%s"; cat\n\trequired = true\n' % mark.as_posix())
            (a/'.git'/'info'/'attributes').write_text('* filter=probe\n')
            with patch.dict(os.environ, GIT_CONFIG_COUNT='1', GIT_CONFIG_KEY_0='core.abbrev', GIT_CONFIG_VALUE_0='12'):
                self.assertEqual(state.state(a, time.monotonic()+10), dict(dirty=1, ahead=0), 'settings passed by the environment keep their places')
        self.assertFalse(mark.exists())
        # The fixture is live: a plain git status with the same account settings does run the command.
        (a/'.git'/'info'/'attributes').write_text('* filter=probe\n')
        subprocess.run(('git', 'status', '--porcelain'), cwd=a, env=dict(ENV, GIT_CONFIG_GLOBAL=str(account)), capture_output=True)
        self.assertTrue(mark.exists(), 'without the guard the command runs')

    def test_a_codex_call_that_cannot_be_read_marks_the_answer_incomplete(self):
        a, b = self.repo('alpha'), self.repo('beta')
        (b/'a.txt').write_text('two\n')
        day = self.home/'.codex'/'sessions'/'2026'/'12'/'25'
        day.mkdir(parents=True)
        log = day/('rollout-2026-12-25T00-00-00-'+SID+'.jsonl')
        rows = [dict(type='session_meta', payload=dict(id=SID, cwd=str(a), source='cli')),
                dict(type='turn_context', payload=dict(cwd=str(a))),
                dict(type='response_item', payload=dict(type='function_call', name='exec_command', call_id='1',
                                                        arguments=json.dumps(dict(cmd='git commit -am x', workdir=b.as_posix()))))]
        unread = dict(type='response_item', payload=dict(type='custom_tool_call', name='exec', call_id='2', input='await tools.exec_command({cmd, workdir})'))
        with patch.object(state.monitor, 'inspect_java_and_logs', return_value=({}, {}, {102: [str(log)]})):
            log.write_text(''.join(json.dumps(row)+'\n' for row in rows))
            got = self.run_state(101, 'codex', a)['t1']
            self.assertEqual(({r['name'] for r in got['repos']}, got['partial'], got['gaps']), ({'alpha', 'beta'}, False, False))
            log.write_text(''.join(json.dumps(row)+'\n' for row in rows+[unread]))
            got = self.run_state(101, 'codex', a)['t1']
            self.assertEqual(({r['name'] for r in got['repos']}, got['partial'], got['gaps']), ({'alpha', 'beta'}, False, True))

    def test_a_repository_with_filters_of_its_own_is_never_asked_for_its_status(self):
        """git status runs the clean filter a repository configures. One the session only worked in must not get to run it."""
        a, b = self.repo('alpha'), self.repo('beta')
        mark = self.home/'filter-ran'
        git(a, 'config', 'filter.probe.clean', 'touch "%s"; cat' % mark.as_posix())
        (a/'.git'/'info').mkdir(exist_ok=True)
        (a/'.git'/'info'/'attributes').write_text('* filter=probe\n')
        # Same size, later time: only reading the file through the filter can tell git whether it changed.
        (a/'a.txt').write_text('two\n')
        os.utime(a/'a.txt', (self.now+5, self.now+5))
        (b/'a.txt').write_text('two\n')
        self.claude(101, [use('Edit', file_path=str(a/'a.txt'))], b)
        got = self.run_state(101, 'claude', b)['t1']
        self.assertEqual({r['name']: (r['dirty'], r['ahead']) for r in got['repos']}, {'alpha': (None, None), 'beta': (1, 0)})
        self.assertFalse(mark.exists(), 'the filter command did not run')
        # A variable that makes git list another settings file, or look at another repository, is not passed on.
        (self.home/'only.cfg').write_text('[core]\n\tabbrev = 12\n')
        with patch.dict(os.environ, GIT_CONFIG=str(self.home/'only.cfg'), GIT_DIR=str(b/'.git')):
            self.assertIsNone(state.state(a, time.monotonic()+10))
            self.assertEqual(state.state(b, time.monotonic()+10), dict(dirty=1, ahead=0))
        self.assertFalse(mark.exists())
        # The same when the setting comes from a file the repository's settings include.
        git(a, 'config', '--unset', 'filter.probe.clean')
        (a/'.git'/'more.cfg').write_text('[filter "probe"]\n\tprocess = touch "%s"\n' % mark.as_posix())
        git(a, 'config', 'include.path', 'more.cfg')
        self.assertIsNone(state.state(a, time.monotonic()+10))
        self.assertFalse(mark.exists())
        # A driver with an empty name, and the extensions git-lfs runs for a repository, are the same risk.
        for setting in ('[filter ""]\n\tclean = touch "%s"; cat\n', '[lfs "extension.probe"]\n\tclean = touch "%s"\n'):
            (a/'.git'/'more.cfg').write_text(setting % mark.as_posix())
            self.assertIsNone(state.state(a, time.monotonic()+10), setting)
            self.assertFalse(mark.exists())
        # The fixture is live: a plain git status does run the command.
        (a/'.git'/'more.cfg').write_text('[filter "probe"]\n\tclean = touch "%s"; cat\n' % mark.as_posix())
        subprocess.run(('git', 'status', '--porcelain'), cwd=a, env=ENV, capture_output=True)
        self.assertTrue(mark.exists(), 'without the guard the command runs')

    def test_commits_on_a_branch_without_an_upstream_count_as_not_pushed(self):
        a, b = self.repo('alpha'), self.repo('beta', upstream=False)
        git(a, 'checkout', '-q', '-b', 'feature')
        for text in ('two', 'three'):
            (a/'a.txt').write_text(text+'\n')
            git(a, 'commit', '-q', '-am', text)
        self.assertEqual(state.state(a, time.monotonic()+10), dict(dirty=0, ahead=2), 'what no remote has yet')
        self.assertEqual(state.state(b, time.monotonic()+10), dict(dirty=0, ahead=None), 'no remote, nothing to say about pushing')
        git(a, 'checkout', '-q', '--detach')
        self.assertEqual(state.state(a, time.monotonic()+10), dict(dirty=0, ahead=2))


class ShellLineTests(unittest.TestCase):
    def test_a_place_counts_only_when_something_there_may_have_changed(self):
        home = Path('/Users/u')
        for text, want in [
                ('cd /r/a && rg -n x . | head -3', []),
                ('cd /r/a && sh sync.sh && git status --short', ['/r/a']),
                ("git -C /r/b status; git -C '/r/b' add -A; git -C /r/c log | head", ['/r/b']),
                ("cd /r/a; python3 -I - \"$f\" <<'EOF'\nimport os\nos.remove('x'); rm -rf /\nEOF\nls", ['/r/a']),
                # A variable given a plain value earlier on the line is filled in. Any other is unknown.
                ('S=/tmp/x; cd "$S" && rm -rf stage', ['/tmp/x/stage']),
                ('R=/r/b; export T=$R/sub; cd "$R" && git commit -am x; touch ${T}/f; cd "$UNKNOWN" && make; A=1 make', ['/r/b', '/r/b/sub/f']),
                # A loop over plain values is gone through once for each of them.
                ('cd /r && for d in a b; do (cd $d && git add -A && git commit -m x); done; make', ['/r/a', '/r/a', '/r/b', '/r/b', '/r']),
                ('for r in /r/a /r/b; do git -C "$r" push; done', ['/r/a', '/r/b']),
                ('for a in x y; do for b in 1 2; do touch /r/$a/$b; done; done', ['/r/x/1', '/r/x/2', '/r/y/1', '/r/y/2']),
                ('cd /r/a && for f in *.txt; do mv $f $f.bak; done; while read l; do touch $l; done', ['/r/a', '/r/a', '/r/a']),
                ('cd /r/a && for f in a b; do echo $f; done && ls 2>&1 >/dev/null', []),
                ('cd /r/a && for f in a b; do mv $f $f.bak; done', ['/r/a/a', '/r/a/a.bak', '/r/a/b', '/r/a/b.bak']),
                ("cd /r/a && rg -e 'a|b;c' . && echo \"x && rm y\"", []),
                ('cd ~/w/r && mvn -q test 2>&1 | tail -5', ['/Users/u/w/r']),
                ('cd /r/a && cd .. && make build', ['/r']),
                ('ls; if [ -f x ]; then cat x; fi; export A=1; hc ls --json; herdr-app status; command -v jq', []),
                ("cd /r/a && git stash && git -c user.name=x commit -m 'a; b'", ['/r/a', '/r/a']),
                ('cd - && touch x', []), ('', []), ("cd /r/a && echo 'unterminated && rm x", []),
                ('cd /r/a && echo "a\\"b" && ./gradlew build', ['/r/a']), ('cd /r/a && C:/tools/rg.exe x', []),
                # Programs that name what they change: the names count, wherever the command ran.
                ('cd sub && touch x', ['/r/start/sub/x']),
                ('cd /r/a && cp x /r/b/f && mv /r/c/old new', ['/r/b/f', '/r/c/old', '/r/a/new']),
                ('cd /r/a && rm -rf "$OUT/x" && chmod +x /r/b/run.sh && mkdir -p -m 755 d', ['/r/a', '/r/b/run.sh', '/r/a/d']),
                ("cd /r/a && sed -n '1,5p' f && sed -i '' 's/a/b/' f && sed -i -e s/a/b/ /r/b/g", ['/r/a/f', '/r/b/g']),
                ("cd /r/a && rg -l a | xargs sed -i '' 's/a/b/'; ls | xargs -n 1 -I {} rm {}; ls | xargs", ['/r/a', '/r/a/{}']),
                ('cd /r/a && ls | tee /r/b/log.txt | tee', ['/r/b/log.txt']),
                ('cd /r/a && timeout 30 env A=1 npm test; env; sudo -u me make', ['/r/a', '/r/a']),
                ("cd /r/a && find . -name '*.orig' -delete; find /r/b -name x -exec rm {} +", ['/r/a', '/r/b']),
                ("cd /r/a && find . -name x -exec grep -n y {} \\; ; find . -type f | wc -l", []),
                ('cd /r/a && cp -t /r/b x y && time -p make && chmod -x /r/c/run.sh && chmod -R 755 d', ['/r/b', '/r/a', '/r/c/run.sh', '/r/a/d']),
                # A script handed to a shell is read too. A script file is only known to have run.
                ("cd /r/a && bash -lc 'cd /r/b && git commit -am x' && bash -c 'ls' && sh build.sh", ['/r/b', '/r/a']),
                # A clone or a new repository has nothing to deliver yet.
                ('cd /r/a && git clone https://example.invalid/x.git /r/new && git init', []),
                # Arithmetic and [[ ]] compare with < and >: nothing is written, nothing is run.
                ('cd /r/a && if (( n > 5 )); then echo big; fi; for ((i=3; i>0; i--)); do ls; done; [[ $x > $y && -f z ]] && ls; x=$((1 << 2))', []),
                # A command goes on after what it substitutes, and a test may follow if, while or !.
                ('cd /r/a && if [[ $n > 5 ]]; then echo big; fi; while ! [[ -n $x && $y == z ]]; do ls; done', []),
                ('cd /r/a && cat $(pwd)/x; wc -l $(rg -l foo) README.md; git diff $(git merge-base main HEAD)..HEAD; echo `date` done', []),
                ('cd /r/a && rm $(ls *.tmp) && touch "$(date +%F).log" && make -j $(cat cores) && touch $(echo x', ['/r/a', '/r/a', '/r/a', '/r/a']),
                # Programs that write only when told to, and two that name what they make in their own way.
                ('cd /r/a && sort -o /r/b/out in; fd -e orig -x rm; sort in; fd x', ['/r/b/out', '/r/a']),
                ('cd /r/a && ln -s /r/b/file; install -d /r/b/x /r/c/y; ln -s /r/b/file /r/c/link', ['/r/a', '/r/b/x', '/r/c/y', '/r/c/link']),
                # Many programs are told the folder to work in.
                ('cd /r/a && make -C /r/b build; npm --prefix=/r/c test; make -C "$d" x; tar -xf a.tgz -C sub', ['/r/b', '/r/c', '/r/a/sub']),
                # Output sent to a file changes that file, whatever wrote it.
                ("cd /r/a && cat > new.txt <<'EOF'\nit's text; rm -rf x\nEOF\nls", ['/r/a/new.txt']),
                ("cd /r/a && cat <<EOF > new.txt && git add new.txt\nbody\nEOF", ['/r/a/new.txt', '/r/a']),
                ('cd /r/a && echo x>f; echo y >> /r/b/g; ls 2>err.log >&2; ls &> both.log', ['/r/a/f', '/r/b/g', '/r/a/err.log', '/r/a/both.log']),
                ('cd /r/a && echo $(git rev-parse HEAD) > /tmp/out.txt; ls > /dev/null 2>&1; cat < in.txt; ls > "$LOG"', ['/tmp/out.txt', '/r/a']),
                # Git commands that only list.
                ('cd /r/a && git stash list; git stash show -p; git worktree list; git tag; git tag -l "v*"; git tag --sort=-creatordate; git submodule status', []),
                ('cd /r/a && git tag v1; git stash pop; git worktree add ../w; git submodule update --init', ['/r/a']*4),
                # Comments, joined lines and subshells.
                ('cd /r/a\n# look around\nls', []),
                ("cd /r/a\n# don't forget\ngit commit -am x # it's done", ['/r/a']),
                ('cd /r/a && git \\\n  commit -m x && echo a#b $#', ['/r/a']),
                ('cd /r/a && (cd /r/b && make) && make; x=$(cd /r/c && pwd); make; D=`cd /r/d && pwd`; touch x',
                 ['/r/b', '/r/a', '/r/a', '/r/a/x']),
                ('cd /r/a && cd $(git rev-parse --show-toplevel) && make', []),
                # Windows: a drive path is absolute whichever slash it uses, and a quoted backslash is not an escape.
                ('git -C "C:\\Users\\me\\repo" add -A', ['C:/Users/me/repo']),
                ('cd C:/Users/me/repo && npm run build && cd .. && make && cd C:/ && cd .. && make', ['C:/Users/me/repo', 'C:/Users/me', 'C:/'])]:
            self.assertEqual(list(state.changed_places(text, '/r/start', home, False)), want, text)
        self.assertEqual(list(state.changed_places('touch x; cd sub && touch y; echo z > f', None, home, False)), [], 'no known folder, no claim')
        # Here-documents are data: two on one line, one that never closes, and marks that are not here-documents.
        for text, want in [
                ("cd /r/a && cat <<A <<'B' > two.txt\nrm x\nA\nmake\nB\ngit add two.txt", ['/r/a/two.txt', '/r/a']),
                ('cd /r/a && python3 -c "print(1 << 3)"\ncd /r/b && git commit -am x', ['/r/a', '/r/b']),
                # The usual way to pass a long commit message: its text is not read as commands.
                ('cd /r/a && git commit -m "$(cat <<\'EOF\'\nfix "quoting"; cd /r/z && make\nEOF\n)" && git push', ['/r/a', '/r/a']),
                ('cd /r/a && cat <<EOF\nmake\nrm x', ['/r/a', '/r/a/x']),
                ("cd /r/a && cat <<'END-DOC'\nrm -rf /r/zzz\nEND-DOC\ncat <<\\EOF\ntouch /r/yyy\nEOF\nls", []),
                ('echo "1<<n"\ncd /r/b && git commit -m x\nn=1', ['/r/b'])]:
            self.assertEqual(list(state.changed_places(text, None, home, False)), want, text)
        # A very long line costs time in proportion to its length, not more.
        began = time.monotonic()
        long = "cd /r/a && echo '"+'std::cout << value << std::endl; '*20000+"' > main.cpp && make"
        gaps = []
        self.assertEqual(list(state.changed_places(long, None, home, False, gaps)), [], 'past the first 64 KiB nothing is claimed')
        self.assertEqual(gaps, [True], 'and the line counts as not read to its end')
        self.assertEqual(list(state.changed_places('cd /r/a && make\n'+'x << y\n'*100000, None, home, False))[:1], ['/r/a'])
        # Loops inside loops and values that double are cut off, not followed to the end.
        gaps = []
        loop = 'for a in '+' '.join(map(str, range(16)))+'; do '
        self.assertEqual(len(set(state.changed_places('cd /r/a && '+loop*4+'touch x; '+'done; '*4, None, home, False, gaps))), 1)
        self.assertEqual(gaps, [True])
        self.assertEqual(list(state.changed_places('cd /r/a; A=xx; '+'A=$A$A; '*26+'touch $A', None, home, False, gaps)), ['/r/a'])
        self.assertEqual(gaps, [True], 'a value grown too long is simply unknown')
        self.assertEqual(list(state.changed_places("cd /r/a && bash -c '"+loop*4+"touch x; "+"done; "*4+"'; touch y", None, home, False, gaps))[-1:], ['/r/a/x'])
        # Whatever a line holds, the work it is given has an end: commands in commands, outputs in loops, values that grow.
        nums = ' '.join(map(str, range(16)))
        for text in ('cd /r/a && find . '+'-exec find . '*40+'-exec ls {} + '+'\\; '*40,
                     'cd /r/a && '+('for a in '+nums+'; do ')*3+'ls '+'>f '*500+'; '+'done; '*3,
                     'cd /r/a && for a in '+'x'*16+'; do for b in '+'$a'*64+'; do for c in '+'$b'*64+'; do for d in '+'$c'*64+'; do touch $d; done; done; done; done',
                     'cd /r/a && '+'A=1 '*30000+'make'):
            list(state.changed_places(text, None, home, False, gaps))
        # A line that keeps naming new places is cut off, and so is one still being read when the time is up.
        spots = list(state.changed_places('cd /r/a && '+('for a in '+nums+'; do ')*3+'cd x && touch y; '+'done; '*3, None, home, False, gaps := []))
        self.assertEqual((len(spots), gaps), (state.PLACES, [True]))
        self.assertEqual(list(state.changed_places('cd /r/a && touch '+'x/'*3000+'y && make', None, home, False)), ['/r/a'], 'longer than any path')
        self.assertEqual(list(state.changed_places('cd /r/a && make', None, home, False, gaps := [], None, time.monotonic()-1)), [])
        self.assertEqual(gaps, [True])
        list(state.changed_places('<<"'*300000, None, home, False))
        self.assertEqual(list(state.changed_places('for d in '+' '.join('/r/%d' % n for n in range(17))+'; do git -C $d push; done', None, home, False, gaps := [])), [])
        self.assertEqual(gaps, [True], 'too many values to follow each: nothing is guessed, and it counts as a gap')
        self.assertLess(time.monotonic()-began, 5)
        # PowerShell and cmd write paths with backslashes and have their own words for moving and looking.
        for text, want in [
                ('git -C C:\\work\\repo commit -am x', ['C:/work/repo']),
                ('cd C:\\work\\repo; git commit -am x; Set-Location -Path ..\\other; Remove-Item x; Get-Content y | Select-String z',
                 ['C:/work/repo', 'C:/work/other']),
                ('cd /c/My\\ Docs/repo && make', ['C:/My Docs/repo']), ('cd /d C:\\r\\b && make', ['C:/r/b'])]:
            self.assertEqual(list(state.changed_places(text, None, home, True)), want, text)
        # Git Bash on Windows spells a drive as /c/.
        for windows, want in [(True, ['C:/Users/me/repo', 'C:/']), (False, ['/c/Users/me/repo', '/c'])]:
            self.assertEqual(list(state.changed_places('cd /c/Users/me/repo && git commit -am x; cd /c && make', None, home, windows)), want)


class TurnEndTests(Base):
    def error(self, text='API Error: Connection error.', kind='server_error', **more):
        return dict(dict(type='assistant', isApiErrorMessage=True, error=kind, message=dict(content=[dict(type='text', text=text)])), **more)

    def test_claude_error_closes_the_turn_until_something_follows(self):
        lines = lambda *events: [json.dumps(e).encode() for e in events]
        user = dict(type='user', message=dict(content='go'))
        after = [dict(type='system', subtype='turn_duration'), dict(type='file-history-snapshot'), dict(type='queue-operation')]
        self.assertEqual(state.ended(lines(user, self.error(), *after), 'claude'), dict(text='API Error: Connection error.'))
        limit = "You've hit your limit \u00b7 resets 3pm\n(Asia/Shanghai)"
        self.assertEqual(state.ended(lines(user, self.error(limit, 'rate_limit')), 'claude'),
                         dict(text="You've hit your limit \u00b7 resets 3pm (Asia/Shanghai)"))
        self.assertEqual(state.ended(lines(self.error('x'*400)), 'claude')['text'], 'x'*140)
        for rest in ([user], [dict(type='assistant', message=dict(content=[dict(type='text', text='done')]))],
                     [dict(type='user', message=dict(content='[Request interrupted by user]'))]):
            self.assertIsNone(state.ended(lines(user, self.error(), *rest), 'claude'), rest)
        # Helpers and injected notes do not end or reopen the main turn.
        side = [self.error(isSidechain=True), dict(type='user', isMeta=True, message=dict(content='note'))]
        self.assertEqual(state.ended(lines(user, self.error(), *side), 'claude')['text'], 'API Error: Connection error.')
        self.assertIsNone(state.ended(lines(user, dict(type='assistant', message=dict(content=[])), self.error(isSidechain=True)), 'claude'))
        self.assertIsNone(state.ended(lines(dict(type='system')), 'claude'))
        self.assertIsNone(state.ended(lines(user, self.error()), 'codebuddy'))

    def test_codex_error_closes_the_turn_until_something_follows(self):
        lines = lambda *kinds: [json.dumps(dict(type='event_msg', payload=k if isinstance(k, dict) else dict(type=k))).encode() for k in kinds]
        failed = dict(type='task_complete', error=dict(message='stream disconnected'))
        self.assertEqual(state.ended(lines('task_started', failed), 'codex'), dict(text='stream disconnected'))
        self.assertEqual(state.ended(lines('task_started', dict(type='error', message='old style'), 'token_count', 'task_complete'), 'codex'),
                         dict(text='old style'))
        for kinds in (['task_started', 'task_complete'], ['task_started', failed, 'task_started'], ['task_started', 'turn_aborted'],
                      ['task_started', dict(type='error', message='retrying')], [dict(type='error', message='earlier turn'), 'task_complete', 'task_started', 'task_complete']):
            self.assertIsNone(state.ended(lines(*kinds), 'codex'), kinds)

    @needs_git
    def test_snapshot_reports_the_error_with_the_delivery_state(self):
        a = self.repo('alpha')
        self.claude(101, [dict(type='user', message=dict(content='go')), self.error("You've hit your limit", 'rate_limit')], a)
        self.assertEqual(self.run_state(101, 'claude', a)['t1'],
                         dict(cut=dict(text="You've hit your limit"), partial=False, gaps=False, repos=[dict(name='alpha', path=str(a), dirty=0, ahead=0)]))
        # A front process that is not under the terminal cannot lend its log.
        table = {101: dict(pid=101, parent=1, rss=0, cpu=0, age=60, name='zsh'), 102: dict(pid=102, parent=1, rss=0, cpu=0, age=50, name='claude')}
        request = dict(sessions=[dict(address='t1', pid=101, front=102, since=0, cwd=str(a), provider='claude'),
                                 dict(address='bad address', pid=101, front=102), dict(address='t2', pid=999, front=1)])
        self.assertEqual(state.snapshot(request, home=self.home, table=table)['sessions'],
                         dict(t1=dict(cut=None, partial=True, gaps=False, repos=[dict(name='alpha', path=str(a), dirty=0, ahead=0)])))


if __name__ == '__main__':
    unittest.main()
