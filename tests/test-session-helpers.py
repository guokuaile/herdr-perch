"""Synthetic records and a made-up process table only. No model, project folder or real session is read."""
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(sys.argv.pop(1)).resolve()
sys.path.insert(0, str(ROOT/'mods'/'perch-tabs'))
import session_helpers as helpers

SID = '11111111-1111-1111-1111-111111111111'
KID = '22222222-2222-2222-2222-222222222222'
KID2 = '33333333-3333-3333-3333-333333333333'
SHELL, FRONT = 500, 600


def line(event):
    return json.dumps(event)+'\n'


def said(role, stop=None, blocks=None, **more):
    return dict(type=role, isSidechain=True, message=dict(role=role, stop_reason=stop, content=blocks or []), **more)


# The ends a Claude helper's record can have, by what they mean.
CALLING = [said('user', blocks='do it'), said('assistant', 'tool_use', [dict(type='tool_use', name='Bash', input={})])]
THINKING = CALLING+[said('user', blocks=[dict(type='tool_result', content='ok')])]
ARRIVING = THINKING+[said('assistant', None, [dict(type='thinking', thinking='hm')])]
ANSWERED = THINKING+[said('assistant', 'end_turn', [dict(type='text', text='done')])]
REFUSED = CALLING+[said('user', blocks=[dict(type='tool_result', is_error=True, content="The user doesn't want to proceed")],
                        toolUseResult='User rejected tool use', toolDenialKind='user-rejected')]
STOPPED = REFUSED+[said('user', blocks=[dict(type='text', text='[Request interrupted by user for tool use]')])]
FAILED = THINKING+[said('assistant', 'stop_sequence', [dict(type='text', text='API Error')], isApiErrorMessage=True)]
# Lines that are no part of the talk follow the last word in a real record and must not hide it.
TRAILING = ANSWERED+[{'type': 'api-request', 'params': {'role': 'user'}}, {'type': 'attachment'}]


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()/'home'
        self.home.mkdir()
        self.now = time.time()
        # The terminal's shell and the agent program in front of it.
        self.table = {SHELL: dict(pid=SHELL, parent=1, age=4000, name='zsh'), FRONT: dict(pid=FRONT, parent=SHELL, age=3600, name='claude')}

    def write(self, path, events, age=30):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(''.join(line(e) for e in events))
        os.utime(path, (self.now-age, self.now-age))
        return path

    def session(self, provider, **more):
        """Register a session of the program in front, as the program itself does."""
        base = self.home/('.'+provider)
        (base/'sessions').mkdir(parents=True, exist_ok=True)
        record = dict(pid=FRONT, sessionId=SID, cwd=str(self.home), **more)
        (base/'sessions'/('%d.json' % FRONT)).write_text(json.dumps(record))
        return self.write(base/'projects'/'p'/(SID+'.jsonl'), [dict(type='user')])

    def look(self, provider, **more):
        request = dict(sessions=[dict(address='t1', pid=SHELL, front=FRONT, since=self.now-4000, provider=provider)])
        return helpers.snapshot(request, home=self.home, table=self.table, now=self.now, **more)['sessions']

    def names(self, provider, **more):
        return [row['name'] for row in self.look(provider, **more).get('t1', [])]


class Claude(Base):
    def helper(self, key, events, age=30, **meta):
        folder = self.session('claude').with_suffix('')/'subagents'
        meta = dict(dict(agentType='general-purpose', description='Find the bug', requestShape='background'), **meta)
        (folder).mkdir(parents=True, exist_ok=True)
        (folder/('agent-%s.meta.json' % key)).write_text(json.dumps(meta))
        return self.write(folder/('agent-%s.jsonl' % key), events, age)

    def team(self, members, pid=FRONT, sid=SID, name='session-11111111'):
        folder = self.home/'.claude'/'teams'/name
        folder.mkdir(parents=True, exist_ok=True)
        rows = [dict(name='team-lead', backendType='in-process')]+[dict(name=m, backendType='in-process') for m in members]
        (folder/'config.json').write_text(json.dumps(dict(leadSessionId=sid, leadProcess=dict(pid=pid), members=rows)))

    def mate(self, name, events, age=30, key=None):
        return self.helper(key or name, events, age, name=name, taskKind='in_process_teammate', teamName='session-11111111', agentType=name)

    def test_a_helper_in_the_middle_of_a_turn_is_listed_by_what_it_was_asked(self):
        for key, events in (('a', CALLING), ('b', THINKING), ('c', ARRIVING)):
            self.helper(key, events, description='Task '+key)
        self.helper('d', [], description='Only just made')
        rows = self.look('claude')['t1']
        self.assertEqual(sorted(row['name'] for row in rows), ['Only just made', 'Task a', 'Task b', 'Task c'])
        self.assertEqual({row['app'] for row in rows}, {'claude'})
        self.assertEqual({row['note'] for row in rows}, {'general-purpose'})
        self.assertEqual({tuple(sorted(row)) for row in rows}, {('app', 'id', 'name', 'note')})
        self.assertTrue(all(row['id'].startswith('agent-') for row in rows))

    def test_a_turn_that_ended_is_not_listed_however_it_ended(self):
        for key, events in (('a', ANSWERED), ('b', REFUSED), ('c', STOPPED), ('d', FAILED), ('e', TRAILING)):
            self.helper(key, events)
        self.helper('f', CALLING, finished=True)
        self.assertEqual(self.look('claude'), {})

    def test_a_message_that_only_quotes_the_mark_of_an_interruption_is_not_one(self):
        self.helper('a', [said('user', blocks='Check how "[Request interrupted by user" is told apart')], description='Quoting')
        self.helper('b', [said('user', blocks=[dict(type='text', text='The log says: [Request interrupted by user]')])], description='Quoting too')
        self.helper('c', CALLING+[said('user', blocks='[Request interrupted by user]')], description='Interrupted')
        self.assertEqual(sorted(self.names('claude')), ['Quoting', 'Quoting too'])

    def test_a_record_still_being_written_is_at_work_whatever_its_last_line_says(self):
        self.helper('a', ANSWERED, age=0.5)
        self.assertEqual(self.names('claude'), ['Find the bug'])
        # Not so for one its program has marked as finished.
        self.helper('b', ANSWERED, age=0.5, finished=True, description='Marked')
        self.assertEqual(self.names('claude'), ['Find the bug'])

    def test_a_record_silent_for_too_long_is_not_listed(self):
        self.helper('quiet', CALLING, age=helpers.QUIET+60, description='Silent')
        self.helper('now', CALLING, age=helpers.QUIET-60, description='Long command')
        self.assertEqual(self.names('claude'), ['Long command'])

    def test_a_record_from_before_the_program_started_is_not_listed(self):
        # Left in the middle of a turn by an earlier run of the same session, which was then resumed.
        self.table[FRONT]['age'] = 100
        self.helper('earlier', CALLING, age=300, description='Earlier run')
        self.helper('now', CALLING, age=50, description='This run')
        self.assertEqual(self.names('claude'), ['This run'])

    def test_a_teammate_is_listed_while_its_team_still_has_it(self):
        self.mate('alpha', CALLING)
        self.mate('beta', CALLING)
        self.mate('gamma', ANSWERED)
        self.team(['alpha', 'gamma'])
        rows = self.look('claude')['t1']
        self.assertEqual([(row['name'], row['note']) for row in rows], [('alpha', 'Find the bug')])
        # Another program's team, or an earlier run's, proves nothing about this one.
        for wrong in (dict(pid=FRONT+1), dict(sid=KID)):
            self.team(['alpha', 'beta', 'gamma'], **wrong)
            self.assertEqual(self.look('claude'), {})
        (self.home/'.claude'/'teams'/'session-11111111'/'config.json').unlink()
        self.assertEqual(self.look('claude'), {})

    def test_a_teammate_started_again_has_one_row_and_its_latest_record_counts(self):
        self.team(['alpha'])
        self.mate('alpha', CALLING, age=300, key='alpha-old')
        self.mate('alpha', ANSWERED, age=20, key='alpha-new')
        self.assertEqual(self.look('claude'), {})
        self.mate('alpha', THINKING, age=20, key='alpha-new')
        self.assertEqual([row['id'] for row in self.look('claude')['t1']], ['agent-alpha-new'])

    def test_a_team_name_cannot_point_outside_the_teams_folder(self):
        self.team(['alpha'])
        outside = self.home/'.claude'/'elsewhere'
        outside.mkdir(parents=True)
        (outside/'config.json').write_text(json.dumps(dict(leadSessionId=SID, leadProcess=dict(pid=FRONT),
                                                             members=[dict(name='alpha', backendType='in-process')])))
        self.helper('alpha', CALLING, name='alpha', taskKind='in_process_teammate', teamName='../elsewhere')
        self.assertEqual(self.look('claude'), {})

    def test_what_cannot_be_read_is_left_out_and_the_rest_stays(self):
        folder = self.helper('good', CALLING, description='Readable').parent
        self.write(folder/'agent-nometa.jsonl', CALLING)
        (folder/'agent-badmeta.meta.json').write_text('{not json')
        self.write(folder/'agent-badmeta.jsonl', CALLING)
        self.write(folder/'agent-garbled.jsonl', [])
        (folder/'agent-garbled.meta.json').write_text(json.dumps(dict(description='Garbled')))
        (folder/'agent-garbled.jsonl').write_bytes(b'\xff\xfe not json\n{"type":"user"\n')
        os.utime(folder/'agent-garbled.jsonl', (self.now-30, self.now-30))
        # A record whose every line is unreadable shows no end of a turn: it counts as at work.
        self.assertEqual(sorted(self.names('claude')), ['Garbled', 'Readable'])

    def test_names_are_one_printable_line_and_the_list_has_an_end(self):
        self.helper('odd', CALLING, description='line one\nline\ttwo \x1b[31m'+'x'*200)
        name = self.names('claude')[0]
        self.assertTrue(name.startswith('line one line two'))
        self.assertLessEqual(len(name), 48)
        self.assertTrue(name.isprintable())
        for i in range(helpers.MOST+5):
            self.helper('n%02d' % i, CALLING, age=10+i, description='Task %02d' % i)
        got = self.names('claude')
        self.assertEqual(got, ['Task %02d' % i for i in range(helpers.MOST)], 'the latest are kept')

    def test_a_row_keeps_its_place_whichever_helper_wrote_last(self):
        for first, second in ((40, 5), (5, 40)):
            self.helper('a', CALLING, age=first, description='Task a')
            self.helper('b', CALLING, age=second, description='Task b')
            self.assertEqual(self.names('claude'), ['Task a', 'Task b'])


class CodeBuddy(Base):
    START = dict(type='message', role='user', content='go', providerData=dict(agent='fix-parser'))
    CALL = dict(type='function_call', name='Bash')
    RESULT = dict(type='function_call_result', name='Bash', status='completed')
    ANSWER = dict(type='message', role='assistant', status='completed')
    CUT = dict(type='message', role='assistant', status='incomplete')
    META = {'type': 'session-meta', 'meta': {'parentToolCallId': 'Agent_1'}}

    def helper(self, key, events, age=30):
        stamp = '2026-01-01T00:00:00Z'
        log = self.session('codebuddy', processIdentity=dict(procStart=stamp))
        return self.write(log.with_suffix('')/'subagents'/('agent-%s.jsonl' % key), events, age)

    def look(self, provider, **more):
        # CodeBuddy's registration is trusted only when it names the start of the process in front.
        import datetime
        start = datetime.datetime.fromtimestamp(self.now-3600, datetime.timezone.utc).isoformat()
        path = self.home/'.codebuddy'/'sessions'/('%d.json' % FRONT)
        record = json.loads(path.read_text())
        record['processIdentity'] = dict(procStart=start)
        path.write_text(json.dumps(record))
        return super().look(provider, **more)

    def test_a_helper_is_listed_under_the_name_it_was_started_with_until_it_answers(self):
        self.helper('a', [self.START, self.CALL])
        self.helper('b', [self.START, self.CALL, self.RESULT, dict(type='reasoning')])
        self.helper('c', [self.START, self.CALL, self.RESULT, self.ANSWER, self.META])
        self.helper('d', [self.START, self.CALL, self.CUT])
        self.helper('e', [dict(type='message', role='user', content='go')])
        rows = self.look('codebuddy')['t1']
        self.assertEqual(sorted((row['id'], row['name'], row['app']) for row in rows),
                         [('agent-a', 'fix-parser', 'codebuddy'), ('agent-b', 'fix-parser', 'codebuddy'), ('agent-e', 'Subagent', 'codebuddy')])

    def test_an_answer_just_written_may_be_followed_by_a_tool_call(self):
        self.helper('a', [self.START, self.ANSWER], age=0.5)
        self.assertEqual(self.names('codebuddy'), ['fix-parser'])

    def test_a_row_keeps_its_place_whichever_helper_wrote_last(self):
        for first, second in ((40, 5), (5, 40)):
            self.helper('a', [dict(self.START, providerData=dict(agent='probe-a')), self.CALL], age=first)
            self.helper('b', [dict(self.START, providerData=dict(agent='probe-b')), self.CALL], age=second)
            self.assertEqual(self.names('codebuddy'), ['probe-a', 'probe-b'])

    def test_a_registration_for_another_process_start_is_not_trusted(self):
        self.helper('a', [self.START, self.CALL])
        self.table[FRONT]['age'] = 60
        self.assertEqual(self.look('codebuddy'), {})


class Codex(Base):
    def rollout(self, sid, events, source='cli', age=30, **spawn):
        if source != 'cli':
            source = dict(subagent=dict(thread_spawn=dict(parent_thread_id=SID, depth=1, **spawn)))
        meta = dict(type='session_meta', payload=dict(id=sid, cwd=str(self.home), source=source))
        marks = [dict(type='event_msg', payload=dict(type=e)) if isinstance(e, str) else e for e in events]
        return str(self.write(self.home/'.codex'/'sessions'/'2026'/'01'/'01'/('rollout-2026-01-01T00-00-00-%s.jsonl' % sid), [meta]+marks, age))

    def test_async_question_stays_pending_until_matching_answer(self):
        self.table[FRONT]['name'] = 'codex'
        call = dict(type='response_item', payload=dict(type='function_call', name='request_user_input_async',
                    call_id='call-a', arguments=json.dumps(dict(questions=[dict(title='Example?')]))))
        accepted = dict(type='response_item', payload=dict(type='function_call_output', call_id='call-a',
                        output=json.dumps(dict(accepted=True))))
        item = json.dumps(['request_user_input_async', 'call-a', 0])
        answer = json.dumps([dict(questionItemId=item, answer='yes')])
        reply = dict(type='response_item', payload=dict(type='message', role='user',
                     content=[dict(type='input_text', text=f'<send_user_message_question_reply>{answer}</send_user_message_question_reply>')]))
        request = dict(sessions=[dict(address='t1', pid=SHELL, front=FRONT, provider='codex')])
        def look(events, other=()):
            root = self.rollout(SID, events)
            return helpers.snapshot(request, home=self.home, table=self.table, now=self.now, opened={FRONT: [root, *other]})
        self.assertEqual(look(['task_started', call, accepted]).get('waiting'), {'t1': 'call-a'})
        self.assertEqual(look(['task_started', call, accepted, 'task_complete']).get('waiting'), {'t1': 'call-a'})
        self.assertNotIn('waiting', look(['task_started', call, accepted, reply]))
        self.assertEqual(look(['task_started', call, accepted, dict(type='response_item', payload=dict(type='message', role='user', content='unrelated'))]).get('waiting'), {'t1': 'call-a'})
        self.assertNotIn('waiting', look(['task_started', call, accepted, 'task_complete', 'task_started']))
        self.assertNotIn('waiting', look(['task_started', call, dict(type='response_item', payload=dict(type='function_call_output', call_id='call-a', output=json.dumps(dict(accepted=False))))]))
        child = self.rollout(KID, ['task_started', call, accepted], 'sub')
        self.assertNotIn('waiting', look(['task_started'], (child,)))
        self.assertNotIn('Example?', json.dumps(look(['task_started', call, accepted])))

    def test_missing_or_ambiguous_primary_is_not_an_answer(self):
        self.table[FRONT]['name'] = 'codex'
        request = dict(sessions=[dict(address='t1', pid=SHELL, front=FRONT, provider='codex')])
        for opened in ([], [self.rollout(SID, ['task_started']), self.rollout(KID, ['task_started'])]):
            got = helpers.snapshot(request, home=self.home, table=self.table, now=self.now,
                                   opened={FRONT: opened})
            self.assertEqual(got.get('unavailable'), ['t1'])
            self.assertNotIn('waiting', got)

    def test_only_the_helpers_the_process_holds_open_and_that_are_mid_turn_are_listed(self):
        self.table[FRONT]['name'] = 'codex'
        root = self.rollout(SID, ['task_started'])
        busy = self.rollout(KID, ['task_started', dict(type='response_item')], 'sub', agent_nickname='Kepler', agent_role='explore', agent_path='/root/scope')
        done = self.rollout(KID2, ['task_started', 'task_complete'], 'sub', agent_nickname='Euler', agent_role='worker')
        got = self.look('codex', opened={FRONT: [root, busy, done]})
        self.assertEqual(got, {'t1': [dict(id=KID, name='Kepler · explore', note='/root/scope', app='codex')]})
        # One the process no longer holds open belongs to nobody here.
        self.assertEqual(self.look('codex', opened={FRONT: [root, done]}), {})
        self.assertEqual(self.look('codex', opened={}), {})

    def test_helpers_are_found_when_a_launcher_script_stays_in_front_of_codex(self):
        # Where the npm launcher cannot replace itself it stays in front, and the Codex it started holds the records.
        self.table[FRONT]['name'] = 'node'
        self.table.update({650: dict(pid=650, parent=FRONT, age=3590, name='codex.exe'), 651: dict(pid=651, parent=650, age=40, name='zsh'),
                           652: dict(pid=652, parent=651, age=40, name='codex'), 900: dict(pid=900, parent=1, age=3000, name='codex')})
        root = self.rollout(SID, ['task_started'])
        busy = self.rollout(KID, ['task_started'], 'sub', agent_nickname='Kepler', agent_role='explore')
        other = self.rollout(KID2, ['task_started'], 'sub', agent_nickname='Euler')
        self.assertEqual(self.names('codex', opened={650: [root, busy]}), ['Kepler · explore'])
        self.assertEqual(self.names('codex', opened={650: [root], 652: [busy]}), ['Kepler · explore'], 'any Codex below the program in front')
        # A Codex of another terminal, or a process that is no Codex, holds nothing of this session's.
        self.assertEqual(self.look('codex', opened={900: [other], 651: [busy]}), {})

    def test_the_processes_asked_about_are_the_codex_in_front_or_the_ones_a_launcher_started(self):
        root = self.rollout(SID, ['task_started'])
        busy = self.rollout(KID, ['task_started'], 'sub', agent_nickname='Kepler', agent_role='explore')
        asked = []

        def inspect(java, codex, warnings):
            asked.append(set(codex))
            return {}, {}, {650: [root, busy]}
        self.table.update({650: dict(pid=650, parent=FRONT, age=3590, name='codex.exe'), 651: dict(pid=651, parent=650, age=40, name='zsh'),
                           652: dict(pid=652, parent=651, age=40, name='codex'), 900: dict(pid=900, parent=1, age=3000, name='codex'),
                           # Older than the program it names as its parent: that number was given out again.
                           901: dict(pid=901, parent=FRONT, age=5000, name='codex')})
        with patch.object(helpers.monitor, 'inspect_java_and_logs', inspect):
            self.table[FRONT]['name'] = 'node'
            self.assertEqual(self.names('codex'), ['Kepler · explore'])
            self.assertEqual(asked, [{FRONT, 650, 652}])
            # With Codex itself in front nothing below it is asked about.
            self.table[FRONT]['name'] = 'codex'
            self.assertEqual(self.look('codex'), {})
            self.assertEqual(asked[1:], [{FRONT}])

    def test_an_aborted_turn_is_over_and_a_new_helper_counts_before_its_first_mark(self):
        self.table[FRONT]['name'] = 'codex'
        aborted = self.rollout(KID, ['task_started', 'turn_aborted'], 'sub', agent_nickname='Hume')
        fresh = self.rollout(KID2, [], 'sub', agent_role='verifier')
        self.assertEqual(self.names('codex', opened={FRONT: [aborted, fresh]}), ['verifier'])
        silent = self.rollout(KID2, ['task_started'], 'sub', agent_role='verifier', age=helpers.QUIET+60)
        self.assertEqual(self.look('codex', opened={FRONT: [aborted, silent]}), {})

    def test_a_row_keeps_its_place_whichever_helper_wrote_last(self):
        self.table[FRONT]['name'] = 'codex'
        for first, second in ((40, 5), (5, 40)):
            one = self.rollout(KID, ['task_started'], 'sub', agent_nickname='Kepler', age=first)
            two = self.rollout(KID2, ['task_started'], 'sub', agent_nickname='Euler', age=second)
            self.assertEqual(self.names('codex', opened={FRONT: [two, one]}), ['Kepler', 'Euler'])


class Ownership(Base):
    def test_only_a_program_running_in_the_terminal_it_is_claimed_for_is_looked_at(self):
        folder = self.session('claude').with_suffix('')/'subagents'
        folder.mkdir(parents=True)
        (folder/'agent-a.meta.json').write_text(json.dumps(dict(description='Inside')))
        self.write(folder/'agent-a.jsonl', CALLING)
        ask = lambda **s: helpers.snapshot(dict(sessions=[dict(dict(address='t1', pid=SHELL, front=FRONT, since=self.now-4000, provider='claude'), **s)]),
                                           home=self.home, table=self.table, now=self.now)['sessions']
        self.assertEqual(list(ask()), ['t1'])
        # Another terminal's shell, as old as this one's: the program in front is not below it.
        self.table[510] = dict(pid=510, parent=1, age=4000, name='zsh')
        for wrong in (dict(address='vps/t1'), dict(address='t1; rm'), dict(pid=None), dict(pid=1), dict(pid=12345), dict(front=None), dict(front='600'),
                      dict(pid=510),
                      # The shell is much younger than the terminal: its number was given to another process.
                      dict(since=self.now-9000), dict(provider='other'), dict(provider=None)):
            self.assertEqual(ask(**wrong), {}, wrong)

    def test_one_session_that_cannot_be_read_does_not_fail_the_others(self):
        folder = self.session('claude').with_suffix('')/'subagents'
        folder.mkdir(parents=True)
        (folder/'agent-a.meta.json').write_text(json.dumps(dict(description='Inside')))
        self.write(folder/'agent-a.jsonl', CALLING)
        self.table.update({510: dict(pid=510, parent=1, age=4000, name='zsh'), 610: dict(pid=610, parent=510, age=3600, name='codex')})
        request = dict(sessions=[dict(address='t2', pid=510, front=610, since=self.now-4000, provider='codex'),
                                 dict(address='t1', pid=SHELL, front=FRONT, since=self.now-4000, provider='claude')])
        broken = self.home/'.codex'/'sessions'/('rollout-x-%s.jsonl' % KID)
        broken.parent.mkdir(parents=True)
        broken.write_text('{not json\n')
        got = helpers.snapshot(request, home=self.home, table=self.table, now=self.now, opened={610: [str(broken)]})['sessions']
        self.assertEqual(list(got), ['t1'])

    def test_the_answer_is_plain_data(self):
        self.assertEqual(helpers.snapshot(dict(sessions=[]), home=self.home, table=self.table), dict(sessions={}))
        self.assertEqual(helpers.snapshot({}, home=self.home, table={}), dict(sessions={}))


if __name__ == '__main__':
    unittest.main(verbosity=1)
