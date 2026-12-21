"""Bounded, read-only transcript summaries for Perch."""
import collections
import datetime
import json
import re
import os
import hashlib
from pathlib import Path

MAX_BYTES = 6 * 1024 * 1024
RECOVERY_BYTES = 64 * 1024 * 1024
_SECRET = re.compile(r'(?i)(?:sk-[A-Za-z0-9_-]{12,}|(?:api[_-]?key|token|password|secret)\s*[:=]\s*\S+|https?://\S+|(?:[A-Z]:[\\/]|\\\\)[^\r\n]*|/[A-Za-z0-9_.\-/]+)')
_SPACE = re.compile(r'\s+')

def clean(text, limit=140):
    if not isinstance(text, str):
        return ''
    text = re.sub(r'(?i)(?:bearer\s+|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_.=-]{8,}', '[hidden]', text[:max(4096,limit)])
    text = _SECRET.sub('[hidden]', text)
    text = _SPACE.sub(' ', text).strip()
    return text[:max(0, limit)]

def _skill(name, args):
    # Keep a standalone public article permalink. Never pass tracking or auth parameters through.
    article = re.fullmatch(r'(https://mp\.weixin\.qq\.com/s/[A-Za-z0-9_-]{22})(?:[?#]\S*)?', (args or '').strip())
    return ('/' + name + ' ' + (article[1] if article else clean(args))).strip()[:140]


def history_input(home, provider, text):
    """Keep installed skill invocations, without treating CLI controls or paths as prompts."""
    if not isinstance(text, str):
        return ''
    text = text.strip()
    if text.startswith('/'):
        match = re.fullmatch(r'/([A-Za-z][\w-]{0,79})(?:\s+(.*))?', text, re.S)
        if provider == 'claude' and match and (home / '.claude/skills' / match[1] / 'SKILL.md').is_file():
            return _skill(match[1], match[2])
        return ''
    return '' if text.startswith(('<', '!')) else _prompt(text)


def _prompt(content):
    text = _text(content).strip()
    # Skill requests precede the name with a matching message. Local controls are name-first.
    if text.startswith('<command-message>'):
        match = re.fullmatch(r'<command-message>([a-zA-Z][\w.:-]{0,79})</command-message>\s*'
                             r'<command-name>/\1</command-name>\s*(?:<command-args>(.*?)</command-args>)?', text, re.S)
        return _skill(match[1], match[2]) if match else ''
    # CLI wrappers inject context with the user role. Only show actual requests.
    if not text or text.lower().startswith(('# agents.md instructions', '<environment_context', '<permissions instructions', '<user_message_question_reply>', '<send_user_message_question_reply>', '<environment_details>', '<collaboration_mode>', '<subagent_notification>',
        '<hook_prompt','<system-reminder','<command-','<local-command','<task-notification',
        '<turn_aborted','<user_instructions','<permissions instructions','<subagent_notification',
        '<instructions>','<skill>','<app-context','<context_window','<developer_instructions',
        'this session is being continued from a previous conversation')):
        return ''
    return clean(text)


def _checklist(content, state):
    rows = re.findall(r'^\s*(?:[-*]|\d+\.)\s+\[([ xX])\]\s+(.{1,300})$', _text(content)[:12000],re.MULTILINE)
    if rows: state.clear()
    for mark, body in rows[:50]:
        label=clean(body,160)
        key=hashlib.sha256(label.encode()).hexdigest()[:12]
        state[key]=dict(id=key,text=label,status='completed' if mark.strip() else 'pending')


def _time(value):
    if isinstance(value, (int, float)):
        return int(value * (1000 if value < 10**11 else 1))
    if isinstance(value, str):
        try:
            return int(datetime.datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp() * 1000)
        except ValueError:
            return 0
    return 0

def _verify_header(path, provider, session_id):
    with path.open('rb') as stream:
        for _ in range(12):
            raw = stream.readline(768*1024)
            if not raw:
                break
            try:
                row = json.loads(raw)
            except (ValueError, UnicodeDecodeError):
                continue
            if not isinstance(row,dict): continue
            known = row.get('sessionId')
            if provider == 'codex' and row.get('type') == 'session_meta':
                known = (row.get('payload') or {}).get('id') or known
            if known:
                if known != session_id:
                    raise ValueError('session ID mismatch')
                return


def _basename(value):
    if not isinstance(value, str) or not value or value.startswith('-'):
        return None
    name = os.path.basename(value.strip())
    return name[:80] if re.fullmatch(r'[\w.() @+-]{1,80}', name) else None


_SHELL_TOOLS = ('bash', 'shell', 'exec', 'functions.exec', 'exec_command', 'mcp__codex_tui__exec')


def _shell_text(argument):
    if not isinstance(argument, dict):
        return ''
    raw = argument.get('command') or argument.get('cmd') or ''
    code = argument.get('code')
    if not raw and isinstance(code, str):
        match = re.search(r'''\btools[.]exec_command\s*\(\s*\{\s*["']?cmd["']?\s*:\s*([`'"])(.{1,2048}?)\1''', code[:16000])
        raw = match.group(2) if match else ''
    return raw if isinstance(raw, str) else ''


def _command(action, argument):
    action = (action or '').lower()
    if action in _SHELL_TOOLS:
        raw = _shell_text(argument)
        chunks = re.split(r'(?<!\\)[;|&\n]+', raw)
        verbs = [re.search(r'(?:^|\s)(?:sudo\s+)?([\w./-]+)(?:\s|$)', part.strip()) for part in chunks]
        words = [os.path.basename(v.group(1)).lower() for v in verbs if v]
        if (any(v in ('swift', 'pytest', 'cargo', 'npm', 'make', 'go', 'mvn', 'gradle') for v in words) and re.search(r'\b(test|check|pytest)\b', raw)) or re.search(r'\bpython(?:3)?\s+-m\s+(?:pytest|unittest)\b', raw):
            return 'test'
        if 'git' in words: return 'git'
        if any(v in ('rg', 'grep', 'cat', 'sed', 'head', 'tail', 'find', 'ls') for v in words): return 'read'
        return None
    return _activity(action)


def _commit_command(action, argument):
    if (action or '').lower() not in _SHELL_TOOLS:
        return False
    raw = _shell_text(argument)
    if re.search(r'(?<!\S)(?:--dry-run|--no-commit|--help|-h)(?=\s|$)', raw):
        return False
    return bool(re.search(r'(?:^|[;&|\n])\s*(?:/[^\s]+/)?git\s+(?:-C\s+\S+\s+)?commit(?=\s|$)', raw))


def _commit_succeeded(content):
    if isinstance(content, list):
        content = _text(content)
    if not isinstance(content, str): return False
    try:
        wrapped = json.loads(content)
    except ValueError:
        wrapped = None
    if isinstance(wrapped, dict):
        if wrapped.get('exit_code') not in (None, 0): return False
        content = wrapped.get('output') or wrapped.get('stdout') or ''
        if not isinstance(content, str): return False
    if re.search(r"(?i)\b(?:exit_code[\"']?|exit code|process exited with code)\s*[=: ]\s*[1-9]\d*\b", content): return False
    return bool(re.search(r'(?m)^\[[^\]\n]{1,100}\s+[0-9a-f]{7,40}\]\s+[^\n]{1,160}$', content[:10000]))


def _track_files(turn, argument):
    if not isinstance(argument, dict): return
    paths = turn.setdefault('_paths', {})
    for key in ('file_path', 'path', 'filename', 'target_file'):
        raw = argument.get(key)
        name = _basename(raw)
        if not name: continue
        if name in paths:
            if paths[name] != raw: paths[name] = None
        elif len(paths) < 12:
            paths[name] = raw
            turn['files'].append(name)


def _read(path, limit=MAX_BYTES):
    with path.open('rb') as stream:
        size = os.fstat(stream.fileno()).st_size
        if size > limit:
            stream.seek(size - limit - 1)
            if stream.read(1) != b'\n':
                stream.readline(limit)
        # Stream one record at a time and stop at the original EOF, even if the agent is still writing.
        remaining = size - stream.tell()
        while remaining > 0:
            row = stream.readline(remaining)
            if not row:
                break
            remaining -= len(row)
            try:
                yield json.loads(row)
            except (ValueError, UnicodeDecodeError):
                continue

def history_prompts(home, provider, sid):
    path = home / ('.' + provider) / 'history.jsonl'
    turns = collections.deque(maxlen=30)
    if path.is_symlink() or not path.is_file():
        return []
    for row in _read(path, 4 * 1024 * 1024):
        if not isinstance(row, dict):
            continue
        if provider == 'codex':
            owner, msg, stamp = row.get('session_id'), row.get('text'), row.get('ts')
        else:
            owner, msg, stamp = row.get('sessionId'), row.get('display'), row.get('timestamp')
        if owner != sid:
            continue
        text = history_input(home, provider, msg)
        if text and text != '[hidden]':
            turns.append(dict(time=_time(stamp), prompt=text, reply='', tools=0, files=[], tokens=None))
    return list(reversed(turns))


def _text(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return ' '.join(x.get('text', '') for x in content if isinstance(x, dict) and x.get('type') in ('text', 'input_text', 'output_text'))
    return ''

def _tasks(blocks, state):
    for block in blocks:
        if not isinstance(block, dict):
            continue
        name = block.get('name', '')
        if name not in ('TodoWrite', 'TaskCreate', 'TaskUpdate', 'update_plan'):
            continue
        try:
            arg = block.get('input') or json.loads(block.get('arguments', '{}'))
        except (ValueError, TypeError):
            continue
        if not isinstance(arg, dict):
            continue
        if name in ('TodoWrite', 'update_plan'):
            todos = arg.get('todos') if name == 'TodoWrite' else arg.get('plan')
            if isinstance(todos, list):
                state.clear()
                for i, t in enumerate(todos[:50]):
                    if isinstance(t, dict):
                        content = clean(t.get('content') or t.get('step'), 160)
                        ident = hashlib.sha256(content.encode()).hexdigest()[:12]
                        state[ident] = {'id': ident, 'text': content, 'status': _status(t.get('status'))}
        else:
            ident = str(arg.get('taskId') or arg.get('id') or block.get('id') or '')
            if not ident:
                continue
            if arg.get('status')=='deleted':
                state.pop(ident,None)
                continue
            existing = state.get(ident, {'id': ident, 'text': '', 'status': 'pending'})
            existing['text'] = clean(arg.get('subject') or arg.get('description') or existing['text'], 160)
            existing['status'] = _status(arg.get('status') or existing['status'])
            state[ident] = existing

def _status(value):
    return value if value in ('pending', 'in_progress', 'completed') else 'pending'

def _activity(name):
    name = (name or '').lower()
    if any(x in name for x in ('edit', 'write', 'patch')): return 'write'
    if any(x in name for x in ('test', 'pytest')): return 'test'
    if 'git' in name: return 'git'
    if any(x in name for x in ('read', 'search', 'glob', 'grep')): return 'read'
    return None

def parse(path, provider, session_id, detail=True, reference_id=None):
    if provider not in ('claude', 'codex') or not isinstance(session_id, str) or not session_id:
        raise ValueError('invalid transcript selector')
    path = Path(path)
    _verify_header(path, provider, session_id)
    result = _parse_tail(path, provider, session_id, detail, MAX_BYTES if detail else 1024 * 1024)
    # A single long tool run can push its prompt out of the tail. Recompute, never add totals twice.
    if detail and result['partial'] and not result['timeline']:
        result = _parse_tail(path, provider, session_id, detail, RECOVERY_BYTES)
    for turn in result['timeline']:
        paths = turn.pop('_paths', {})
        if detail and reference_id:
            turn['links'] = {name: ref for name, raw in paths.items()
                             if raw and (ref := reference_id(raw))}
    return result


def _parse_tail(path, provider, session_id, detail, limit):
    result = dict(model=None, context=None, window=None, tokens=None, input=None, output=None, cached=None, partial=path.stat().st_size > limit, tasks=[], timeline=[], last='', activity=None, activityTime=None, commitTime=None)
    tasks = {}
    turns = []
    current = None
    usage_by_message = {}
    last_total = None
    created = {}
    checklist = {}
    # The first total may already include a resumed conversation. Count only verified deltas.
    codex_tokens = None
    pending_commits = set()
    def activity(kind, stamp):
        if kind:
            result['activity'] = kind
            result['activityTime'] = stamp or None
            # Keep the event through later status checks between two UI polls.
            if kind == 'commit': result['commitTime'] = stamp or None
    for a in _read(path, limit):
        if not isinstance(a, dict):
            continue
        ident = a.get('sessionId')
        if ident and ident != session_id:
            raise ValueError('session ID mismatch')
        p = a.get('payload') if isinstance(a.get('payload'), dict) else {}
        if a.get('type') == 'session_meta' and p.get('id'):
            if p['id'] != session_id: raise ValueError('session ID mismatch')
        typ = a.get('type')
        stamp = _time(a.get('timestamp'))
        if provider == 'claude':
            if typ not in ('user', 'assistant') or a.get('isSidechain'):
                continue
            m = a.get('message') or {}
            if not isinstance(m, dict): continue
            content = m.get('content')
            if typ == 'user':
                if isinstance(content,list):
                    for block in content:
                        if not isinstance(block,dict) or block.get("type")!="tool_result": continue
                        if block.get('tool_use_id') in pending_commits:
                            pending_commits.discard(block['tool_use_id'])
                            if not block.get('is_error') and _commit_succeeded(block.get('content')):
                                activity('commit',stamp)
                        original = created.pop(block.get("tool_use_id"),None)
                        if not original or original not in tasks: continue
                        if block.get("is_error"):
                            tasks.pop(original)
                            continue
                        linked = re.search(r"(?i)task\s*#(\d+)",_text(block.get("content")))
                        if linked:
                            item=tasks.pop(original)
                            item["id"]=linked.group(1)
                            tasks[item["id"]]=item
                text = '' if a.get('isMeta') or a.get('isCompactSummary') else _prompt(content)
                if text:
                    result['activity']=None
                    result['activityTime']=None
                    current = {'time': stamp, 'prompt': text, 'reply': '', 'tools': 0, 'files': [], 'tokens': None}
                    turns.append(current)
            else:
                result['model'] = m.get('model') if m.get('model') not in ('<synthetic>', None) else result['model']
                usage = m.get('usage') or {}
                mid = m.get('id') or a.get('uuid')
                if mid and isinstance(usage, dict) and usage:
                    before = usage_by_message.get(mid,{})
                    usage_by_message[mid] = usage
                    if current:
                        keys=('input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens')
                        delta=sum((usage.get(k) or 0)-(before.get(k) or 0) for k in keys)
                        current['tokens']=(current['tokens'] or 0)+delta
                if isinstance(content,list):
                    for block in content:
                        if isinstance(block,dict) and block.get('name')=='TaskCreate' and block.get('id'):
                            created[block['id']]=block['id']
                    if detail: _tasks(content,tasks)
                if detail: _checklist(content,checklist)
                for block in content if isinstance(content, list) else []:
                    if not isinstance(block, dict) or block.get('type') != 'tool_use': continue
                    arguments = block.get('input') or {}
                    activity(_command(block.get('name'), arguments),stamp)
                    if block.get('id') and _commit_command(block.get('name'),arguments):
                        pending_commits.add(block['id'])
                    if current:
                        current['tools'] += 1
                        _track_files(current, arguments)
                if current:
                    text = clean(_text(content))
                    if text: current['reply'] = text; result['last'] = text
        elif provider == 'codex':
            if typ == 'turn_context':
                result['model'] = p.get('model') or result['model']
            elif typ == 'event_msg':
                if p.get('type') == 'task_started':
                    result['window'] = p.get('model_context_window') or result['window']
                if p.get('type') == 'token_count':
                    info = p.get('info') or {}
                    last_total = info.get('total_token_usage') or last_total
                    result['window'] = info.get('model_context_window') or result['window']
                    last_usage = info.get('last_token_usage') or {}
                    result['context'] = last_usage.get('total_tokens') or result['context']
                    total_tokens = (info.get('total_token_usage') or {}).get('total_tokens')
                    if isinstance(total_tokens, int):
                        if current and codex_tokens is None and total_tokens == last_usage.get('total_tokens'):
                            current['tokens'] = total_tokens
                        if current and isinstance(codex_tokens, int) and total_tokens >= codex_tokens:
                            current['tokens'] = (current['tokens'] or 0) + total_tokens - codex_tokens
                        codex_tokens = total_tokens
            elif typ == 'response_item':
                sub = p.get('type')
                if sub in ('function_call_output','custom_tool_call_output'):
                    call_id=p.get('call_id')
                    if call_id in pending_commits:
                        pending_commits.discard(call_id)
                        if _commit_succeeded(p.get('output')): activity('commit',stamp)
                if sub in ('custom_tool_call', 'function_call'):
                    if current: current['tools'] += 1
                    arguments = p.get('arguments') or p.get('input') or {}
                    if isinstance(arguments, str):
                        try: arguments = json.loads(arguments)
                        except ValueError:
                            arguments = {'code':arguments} if p.get('name') in ('exec','functions.exec') else {}
                    if not isinstance(arguments, dict): arguments = {}
                    activity(_command(p.get('name'), arguments),stamp)
                    if p.get('call_id') and _commit_command(p.get('name'),arguments):
                        pending_commits.add(p['call_id'])
                    if current:
                        _track_files(current, arguments)
                    if detail: _tasks([p], tasks)
                elif sub == 'message' and p.get('role') in ('user', 'assistant'):
                    text = _prompt(p.get('content')) if p['role']=='user' else clean(_text(p.get('content')))
                    if detail and p['role']=='assistant' and text: _checklist(p.get('content'),checklist)
                    if not text: continue
                    if p['role'] == 'user':
                        result['activity']=None
                        result['activityTime']=None
                        current = {'time': stamp, 'prompt': text, 'reply': '', 'tools': 0, 'files': [], 'tokens': None}
                        turns.append(current)
                    elif current:
                        current['reply'] = text; result['last'] = text
    if provider == 'claude' and usage_by_message:
        total = collections.Counter()
        for u in usage_by_message.values():
            for k in ('input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'):
                total[k] += u.get(k) or 0
        result['input'] = total['input_tokens']
        result['output'] = total['output_tokens']
        result['cached'] = total['cache_read_input_tokens'] + total['cache_creation_input_tokens']
        result['tokens'] = result['input'] + result['output'] + result['cached']
        result['context'] = result['context'] or (list(usage_by_message.values())[-1].get('input_tokens') or 0) + (list(usage_by_message.values())[-1].get('cache_read_input_tokens') or 0) + (list(usage_by_message.values())[-1].get('cache_creation_input_tokens') or 0)
    if provider == 'codex' and last_total:
        result['input'] = last_total.get('input_tokens')
        result['output'] = last_total.get('output_tokens')
        result['cached'] = last_total.get('cached_input_tokens')
        result['tokens'] = last_total.get('total_tokens')
    result['tasks'] = [t for t in (tasks or checklist).values() if t['text']][:50]
    result['timeline'] = turns[-30:][::-1]
    return result
