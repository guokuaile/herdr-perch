"""Which helpers are at work inside each live local session: the sub-agents its program runs in its own
process, which have no terminal of their own.
Read-only: session records are read as text and processes are listed. A name and a one-line description
cross back to the view, never what a helper read or said."""
import json
import os
from pathlib import Path
import re
import sys
import time

if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
import monitor
import monitor_writes as logs
from session_state import clip, load, tail

# shortcut: a helper that has written nothing for 15 minutes in the middle of a turn is taken as gone, since
# its program can drop one without a word in the record. Of 153,000 pauses in the helper records this was
# measured on, five real ones lasted longer. Raise it if the rows of helpers on long commands disappear.
QUIET = 900
# A record written to in the last two seconds is in the middle of something, whatever its last line says:
# an answer and the tool call that follows it are separate lines.
SETTLE = 2
# shortcut: the last 256 KiB of a helper's record are read. A closing line longer than that reads as unfinished.
TAIL = 256*1024
# shortcut: 12 helpers are listed for a session, the latest first. Raise it if one really runs more at once.
MOST = 12


def small(path, base):
    """A small settings file as a dict. Anything else is no answer."""
    try:
        if not logs.safe_file(path, base) or path.stat().st_size > 65536:
            return {}
        with path.open('rb') as stream:
            data = json.loads(stream.read(65536))
    except (OSError, ValueError, RecursionError):
        return {}
    return data if isinstance(data, dict) else {}


def recent(folder, base, start, now):
    """A session's helper records written to since its program started and not silent for too long, as
    (seconds since the last write, path), the latest first."""
    found = []
    try:
        with os.scandir(folder) as entries:
            for entry in entries:
                if entry.name.startswith('agent-') and entry.name.endswith('.jsonl') and entry.is_file(follow_symlinks=False):
                    changed = entry.stat(follow_symlinks=False).st_mtime
                    if changed >= start-SETTLE and now-changed <= QUIET:
                        found.append((now-changed, Path(entry.path)))
    except OSError:
        return []
    return [(age, path) for age, path in sorted(found, key=lambda pair: pair[0]) if logs.safe_file(path, base)]


def settled(rows):
    """The same order at every look: whichever helper wrote last, a row keeps its place in the list."""
    return sorted(rows, key=lambda row: row['id'])


def claude_open(lines):
    """Whether a Claude helper's record stops in the middle of a turn."""
    for line in reversed(lines):
        if b'"user"' not in line and b'"assistant"' not in line:
            continue
        event = load(line)
        kind = event.get('type')
        if kind not in ('user', 'assistant'):
            continue
        message = event.get('message') if isinstance(event.get('message'), dict) else {}
        if kind == 'assistant':
            # No stop reason yet: the reply is still arriving. A tool call waits for its result.
            return event.get('isApiErrorMessage') is not True and message.get('stop_reason') in (None, 'tool_use')
        # Stopped by the person or by the main session: the record says so, and nothing follows.
        if event.get('toolUseResult') == 'User rejected tool use':
            return False
        content = message.get('content')
        said = [content] if isinstance(content, str) else [
            block['text'] for block in content if isinstance(block, dict) and isinstance(block.get('text'), str)
        ] if isinstance(content, list) else []
        # The mark opens the message. One that only quotes it, as a prompt may, is no interruption.
        return not any(text.startswith('[Request interrupted by user') for text in said)
    return True


def codebuddy_open(lines):
    """Whether a CodeBuddy helper's record stops in the middle of a turn."""
    for line in reversed(lines):
        event = load(line)
        kind = event.get('type')
        if kind in ('message', 'function_call', 'function_call_result', 'reasoning'):
            # An answer ends a turn, finished or cut short. A tool call, its result or a thought is the middle of one.
            return not (kind == 'message' and event.get('role') == 'assistant')
    return True


def codex_open(lines):
    """Whether a Codex helper's record stops in the middle of a turn."""
    for line in reversed(lines):
        if b'"event_msg"' not in line:
            continue
        payload = load(line).get('payload')
        kind = payload.get('type') if isinstance(payload, dict) else None
        if kind in ('task_started', 'task_complete', 'turn_aborted'):
            return kind == 'task_started'
    # No mark of a turn in what was read: the turn is longer than that, or the helper was only just made.
    return True


def teammates(home, group, sid, pid):
    """Names of the teammates a Claude session still has in one team. A stopped one is taken off the list."""
    teams = home/'.claude'/'teams'
    data = small(teams/group/'config.json', teams)
    lead, members = data.get('leadProcess'), data.get('members')
    if data.get('leadSessionId') != sid or not isinstance(lead, dict) or lead.get('pid') != pid or not isinstance(members, list):
        return set()
    return {m['name'] for m in members if isinstance(m, dict) and m.get('backendType') == 'in-process' and isinstance(m.get('name'), str)}


def claude_helpers(home, sid, path, pid, start, now):
    rows, teams, named = [], {}, set()
    for age, file in recent(path.with_suffix('')/'subagents', path.parent, start, now):
        meta = small(file.with_suffix('.meta.json'), path.parent)
        if not meta:
            continue
        if meta.get('taskKind') == 'in_process_teammate':
            name, group = meta.get('name'), meta.get('teamName')
            if not isinstance(name, str) or not isinstance(group, str):
                continue
            if group not in teams:
                teams[group] = teammates(home, group, sid, pid)
            # One row for a name: a teammate started again under it writes a new record, and the latest counts.
            if name not in teams[group] or (group, name) in named:
                continue
            named.add((group, name))
        elif meta.get('finished') is True:
            continue
        if age > SETTLE and not claude_open(tail(file, TAIL)):
            continue
        # A teammate goes by its name. Others share a kind, so what each was asked to do tells them apart.
        kind, task = clip(meta.get('agentType')), clip(meta.get('description'))
        name = (clip(meta.get('name')) or task or kind)[:48] or 'Subagent'
        rows.append(dict(id=file.stem, name=name, note=' · '.join(part for part in (kind, task) if part and part != name), app='claude'))
        if len(rows) == MOST:
            break
    return settled(rows)


def codebuddy_helpers(path, start, now):
    rows = []
    for age, file in recent(path.with_suffix('')/'subagents', path.parent, start, now):
        if age > SETTLE and not codebuddy_open(tail(file, TAIL)):
            continue
        # Its name is on the message that started it.
        with file.open('rb') as stream:
            first = stream.readline(1024*1024)
        given = load(first).get('providerData') if first.endswith(b'\n') else None
        rows.append(dict(id=file.stem, name=clip(given.get('agent') if isinstance(given, dict) else '')[:48] or 'Subagent',
                         note='', app='codebuddy'))
        if len(rows) == MOST:
            break
    return settled(rows)


def codex_processes(table, front):
    """The Codex in front, or the ones a launcher script in front started. The npm launcher stays in front where
    it cannot replace itself, on Windows and on an older Node, and the Codex below it holds the records."""
    if table[front]['name'].lower().startswith('codex'):
        return [front]
    below = {}
    for pid, row in table.items():
        below.setdefault(row['parent'], []).append(pid)
    seen, todo, holders = {front}, [front], [front]
    while todo:
        parent = todo.pop()
        for pid in below.get(parent, ()):
            # A process older than the one it names as its parent is no child of it: that number was given out again.
            if pid not in seen and table[pid]['age'] <= table[parent]['age']+2:
                seen.add(pid)
                todo.append(pid)
                if table[pid]['name'].lower().startswith('codex'):
                    holders.append(pid)
    return holders


def codex_helpers(records, now):
    """The helpers among the records one Codex process holds open: each names the session that made it."""
    rows = []
    for sid, path, _, source in records:
        made = source.get('subagent') if isinstance(source, dict) else None
        made = made.get('thread_spawn') if isinstance(made, dict) else None
        if not isinstance(made, dict):
            continue
        age = now-path.stat().st_mtime
        if age > QUIET or (age > SETTLE and not codex_open(tail(path, TAIL))):
            continue
        name = ' · '.join(part for part in (clip(made.get('agent_nickname'))[:24], clip(made.get('agent_role'))[:24]) if part)
        rows.append((age, dict(id=sid, name=name or 'Subagent', note=clip(made.get('agent_path')), app='codex')))
    return settled([row for _, row in sorted(rows, key=lambda pair: pair[0])][:MOST])


def codex_question(lines):
    """Return the newest unanswered call ID; an async acceptance is not an answer."""
    pending = {}
    for line in lines:
        if not (pending and b'"function_call_output"' in line) and not any(key in line for key in
                (b'"task_started"', b'"task_complete"', b'"turn_aborted"', b'"error"', b'"request_user_input', b'question_reply>')):
            continue
        event = load(line)
        p = event.get('payload')
        if not isinstance(p, dict):
            continue
        kind, key = p.get('type'), p.get('call_id')
        if event.get('type') == 'event_msg':
            if kind in ('task_started', 'turn_aborted', 'error') or (kind == 'task_complete' and p.get('error')):
                pending.clear()
            elif kind == 'task_complete':
                pending = {k: v for k, v in pending.items() if v[0] == 'request_user_input_async'}
        if event.get('type') != 'response_item':
            continue
        if kind == 'function_call' and p.get('name') in ('request_user_input_async', 'request_user_input'):
            args = load(p.get('arguments')) if isinstance(p.get('arguments'), str) else {}
            questions = args.get('questions')
            if isinstance(key, str) and key and isinstance(questions, list) and questions:
                pending[key] = (p['name'], set(range(len(questions))))
        elif kind == 'function_call_output' and isinstance(key, str) and key in pending:
            out = p.get('output')
            if pending[key][0] == 'request_user_input' or not isinstance(out, str) or load(out).get('accepted') is not True:
                del pending[key]
        elif pending and kind == 'message' and p.get('role') == 'user':
            text = logs.output_text(p.get('content')).strip()
            match = re.fullmatch(r'<((?:send_)?user_message_question_reply)>\s*(\[.*\])\s*</\1>', text, re.S)
            if not match:
                continue
            try:
                for item in json.loads(match[2]):
                    raw = item.get('questionItemId') if isinstance(item, dict) else None
                    if not isinstance(raw, str):
                        continue
                    ident = json.loads(raw)
                    if not isinstance(ident, list) or len(ident) != 3:
                        continue
                    name, call, index = ident
                    if isinstance(call, str) and call in pending and name == pending[call][0] and type(index) is int:
                        pending[call][1].discard(index)
                        if not pending[call][1]:
                            del pending[call]
            except (ValueError, RecursionError):
                continue
    return next(reversed(pending), None)


def snapshot(request, home=None, table=None, opened=None, now=None):
    home = home or Path.home().resolve()
    table = monitor.processes() if table is None else table
    now = time.time() if now is None else now
    rows = []
    for s in request.get('sessions', []):
        address, pid = s.get('address'), s.get('pid')
        if not isinstance(address, str) or not re.fullmatch(r't[A-Za-z0-9]+', address) or type(pid) is not int or pid <= 1 or pid not in table:
            continue
        if s.get('since') and now-table[pid]['age'] > s['since']+8:
            continue
        rows.append(dict(address=address, pid=pid, front=s.get('front'), provider=s.get('provider')))
    owners = {row['pid']: row for row in rows}
    live = [row for row in rows if type(row['front']) is int and monitor.owner(row['front'], table, owners) is row]
    codex = {row['front']: codex_processes(table, row['front']) for row in live if row['provider'] == 'codex'}
    if opened is None:
        opened = monitor.inspect_java_and_logs(set(), {pid for pids in codex.values() for pid in pids}, set())[2] if codex else {}
    sessions, waiting, unavailable = {}, {}, []
    for row in live:
        front, provider = row['front'], row['provider']
        start = now-table[front]['age']
        found = []
        try:
            if provider in ('claude', 'codebuddy'):
                for sid, path, _ in logs.registered_log(home, front, provider, start if provider == 'codebuddy' else None):
                    found = claude_helpers(home, sid, path, front, start, now) if provider == 'claude' else codebuddy_helpers(path, start, now)
            elif provider == 'codex':
                records = list(logs.codex_logs(home, [name for pid in codex[front] for name in opened.get(pid, [])]))
                found = codex_helpers(records, now)
                primary = logs.codex_primary(records)
                if primary:
                    path = next(path for sid, path, _, _ in records if sid == primary)
                    # shortcut: at most the final 8 MiB of this rollout are read. If a pending question is
                    # routinely buried by later tool output, increase this window.
                    question = codex_question(tail(path, 8 << 20))
                    if question:
                        waiting[row['address']] = question
                else:
                    # Missing or ambiguous rollout ownership cannot confirm an answer.
                    unavailable.append(row['address'])
        except (OSError, ValueError, RuntimeError, TypeError, AttributeError, OverflowError):
            if provider == 'codex':
                unavailable.append(row['address'])
            found = []
        if found:
            sessions[row['address']] = found
    result = dict(sessions=sessions)
    if waiting:
        result['waiting'] = waiting
    if unavailable:
        result['unavailable'] = unavailable
    return result


if __name__ == '__main__':
    print(json.dumps(snapshot(json.loads(sys.argv[1])), ensure_ascii=True, allow_nan=False))
