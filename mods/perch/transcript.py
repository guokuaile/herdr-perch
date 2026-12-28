"""Bounded, read-only transcript summaries for Perch."""
import bisect
import collections
import datetime
import json
import re
import os
import hashlib
from pathlib import Path

# A detail read covers the last 64 MiB. Asking for earlier turns reads the whole log.
MAX_BYTES = 64 * 1024 * 1024
DEEP_BYTES = 4 * 1024 ** 3
TURNS = 30
# shortcut: the window takes at most 8 MiB from this script, so a timeline stops at 180 turns
# of 3000 + 6000 characters; to show more, page the timeline instead of raising these.
MAX_TURNS = 180
PROMPT_CHARS = 3000
REPLY_CHARS = 6000
# What is hidden. Nothing here parses a value: each rule names a trigger and a span that is simple to
# state, and hides more rather than less. Every trigger is found on the text as written, each gets its
# own span, and the spans are merged: no match can eat the trigger of another, in the same rule or not.
# A credential's name, then a colon or an equals sign with only spaces and a little punctuation between.
# A space is any whitespace but a line break: a tab, a no-break or a full-width space counts.
_NAMES = r'(?i)(?:(?:api|access|secret|private)[_-]?(?:access[_-]?)?key|token|password|passwd|secret)'
_NAME = re.compile(_NAMES + r'(?:[^\S\n]*(?:[^\w\s]|_)){0,12}[^\S\n]*[:：=＝]')
# Text shown on one line has its line breaks turned into spaces, so there a line break is a space too.
_NAME_ACROSS = re.compile(_NAMES + r'(?:\s*(?:[^\w\s]|_)){0,12}\s*[:：=＝]')
# After Bearer, the next word.
_BEARER = re.compile(r'(?i)bearer(?=\s)')
_WORD = re.compile(r'\s+\S{8,}')
# A key that starts a word with sk-, and tokens with a well-known prefix. Two patterns, searched
# apart: a key that runs straight into a prefix must not take that prefix's own, longer span away.
_KEY = re.compile(r'(?i)(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{12,}')
_PREFIXED = re.compile(r'(?i)(?:gh[pousr]_|github_pat_|xox[a-z]-|xapp-)[A-Za-z0-9_.=+/~-]{8,}')
# A link with a login or parameters: one with an @, a ? or an = anywhere before the next whitespace.
_RUN = re.compile(r'://\S*')
_SCHEME = re.compile(r'[A-Za-z0-9+.-]{0,64}$')
# Titles only: links and paths.
_PLACES = re.compile(r'(?i)(?:https?://\S+|(?:[A-Z]:[\\/]|\\\\)[^\r\n]*|/[A-Za-z0-9_.\-/]+)')
_SPACE = re.compile(r'\s+')
_INK = re.compile(r'\S')

def _hide(text, places=True, across=False):
    """Credentials become [hidden]. Titles hide links and paths as well (`places`); timeline text shows them.
    `across` is for text that will be shown on one line."""
    spans = [found.span() for rule in ((_KEY, _PREFIXED, _PLACES) if places else (_KEY, _PREFIXED)) for found in rule.finditer(text)]
    breaks = None
    for name in (_NAME_ACROSS if across else _NAME).finditer(text):
        # The rest of the line the value starts on: this line, or the next one when nothing follows the sign.
        if breaks is None:
            breaks = [found.start() for found in re.finditer('\n', text)]
        value = _INK.search(text, name.end())
        at = bisect.bisect_left(breaks, value.start()) if value else len(breaks)
        spans.append((name.start(), breaks[at] if at < len(breaks) else len(text)))
    for bearer in _BEARER.finditer(text):
        word = _WORD.match(text, bearer.end())
        if word:
            spans.append((bearer.start(), word.end()))
    for run in _RUN.finditer(text):
        if re.search(r'[@?=]', run[0]):
            # Hidden whole, from the scheme: no part of such a link is safe to keep.
            spans.append((run.start() - len(_SCHEME.search(text, max(0, run.start() - 64), run.start())[0]), run.end()))
    parts, at = [], 0
    for start, end in sorted(spans):
        if start > at:
            parts += [text[at:start], '[hidden]']
        elif not parts:
            parts.append('[hidden]')
        at = max(at, end)
    return ''.join(parts) + text[at:]


def _upto(text, size):
    """The first `size` characters and on to the end of the word that falls there: a word is hidden
    or shown as a whole, never judged by its first half."""
    stop = _SPACE.search(text, size)
    return text[:stop.start()] if stop else text


def clean(text, limit=140, places=True):
    if not isinstance(text, str):
        return ''
    text = _SPACE.sub(' ', _hide(_upto(text, max(4096, limit)), places, True)).strip()
    return text[:max(0, limit)]


def passage(text, limit):
    """Timeline text, shown whole: credentials hidden, links and paths readable, line breaks kept, any cut marked."""
    if not isinstance(text, str):
        return ''
    text = text.strip()
    read = _upto(text, limit * 4)
    body = re.sub(r'[^\S\n]+', ' ', _hide(read, False))
    body = re.sub(r'\n{3,}', '\n\n', re.sub(r' ?\n ?', '\n', body)).strip()
    if len(read) < len(text) or len(body) > limit:
        shown = body[:limit]
        # Not half a marker either.
        mark = shown.rfind('[')
        if mark >= 0 and len(shown) - mark < 8 and '[hidden]'.startswith(shown[mark:]):
            shown = shown[:mark]
        body = '\n'.join(filter(None, [shown.rstrip(), '…（已截断，原文 %d 字）' % len(text)]))
    return body

def _skill(name, args, whole=False):
    # Keep a standalone public article permalink. Never pass tracking or auth parameters through.
    article = re.fullmatch(r'(https://mp\.weixin\.qq\.com/s/[A-Za-z0-9_-]{22})(?:[?#]\S*)?', (args or '').strip())
    if article or not whole:
        return ('/' + name + ' ' + (article[1] if article else clean(args))).strip()[:140]
    return ('/' + name + ' ' + passage(args, PROMPT_CHARS)).strip()


def history_input(home, provider, text, whole=False):
    """Keep installed skill invocations, without treating CLI controls or paths as prompts."""
    if not isinstance(text, str):
        return ''
    text = text.strip()
    if text.startswith('/'):
        match = re.fullmatch(r'/([A-Za-z][\w-]{0,79})(?:\s+(.*))?', text, re.S)
        if provider == 'claude' and match and (home / '.claude/skills' / match[1] / 'SKILL.md').is_file():
            return _skill(match[1], match[2], whole)
        return ''
    return '' if text.startswith(('<', '!')) else _prompt(text, whole)


def _prompt(content, whole=False):
    text = _text(content).strip()
    # Skill requests precede the name with a matching message. Local controls are name-first.
    if text.startswith('<command-message>'):
        match = re.fullmatch(r'<command-message>([a-zA-Z][\w.:-]{0,79})</command-message>\s*'
                             r'<command-name>/\1</command-name>\s*(?:<command-args>(.*?)</command-args>)?', text, re.S)
        return _skill(match[1], match[2], whole) if match else ''
    # CLI wrappers inject context with the user role. Only show actual requests.
    if not text or text.lower().startswith(('# agents.md instructions', '<environment_context', '<permissions instructions', '<user_message_question_reply>', '<send_user_message_question_reply>', '<environment_details>', '<collaboration_mode>', '<subagent_notification>',
        '<hook_prompt','<system-reminder','<command-','<local-command','<task-notification',
        '<turn_aborted','<user_instructions','<permissions instructions','<subagent_notification',
        '<instructions>','<skill>','<app-context','<context_window','<developer_instructions',
        'this session is being continued from a previous conversation')):
        return ''
    return passage(text, PROMPT_CHARS) if whole else clean(text)


_REPLY = re.compile(r'<((?:send_)?user_message_question_reply)>\s*(\[.*\])\s*</\1>', re.S)


def _said(value):
    """An answer as text: a string, the choices of a multi-select, or a number."""
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, list):
        return '、'.join(filter(None, map(_said, value)))
    return str(value) if type(value) in (int, float) else ''


def _answer(pairs):
    """What the user chose when the agent asked: the answers, then the questions they belong to."""
    pairs = [(q, _said(v)) for q, v in pairs if isinstance(q, str) and _said(v)]
    return passage('；'.join(v for _, v in pairs), PROMPT_CHARS), clean('；'.join(q for q, _ in pairs), 300, False)


def _question_reply(content):
    match = _REPLY.fullmatch(_text(content).strip())
    try:
        items = json.loads(match[2]) if match else []
    except ValueError:
        items = []
    return _answer((i.get('question'), i.get('answer')) for i in items if isinstance(i, dict))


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
        text = history_input(home, provider, msg, True)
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

def parse(path, provider, session_id, detail=True, reference_id=None, turns=TURNS):
    if provider not in ('claude', 'codex') or not isinstance(session_id, str) or not session_id:
        raise ValueError('invalid transcript selector')
    path = Path(path)
    _verify_header(path, provider, session_id)
    # shortcut: earlier turns re-read the whole log on every change, seconds for a multi-GiB one;
    # keep a per-session offset index once such logs are read this way often.
    limit = (DEEP_BYTES if turns > TURNS else MAX_BYTES) if detail else 1024 * 1024
    result = _parse_tail(path, provider, session_id, detail, limit, turns)
    if result['more'] and turns >= MAX_TURNS:
        result.update(more=False, capped=True)
    for turn in result['timeline']:
        paths = turn.pop('_paths', {})
        if detail and reference_id:
            turn['links'] = {name: ref for name, raw in paths.items()
                             if raw and (ref := reference_id(raw))}
    return result


def _parse_tail(path, provider, session_id, detail, limit, wanted=TURNS):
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
    def begin(text, stamp, asked=''):
        nonlocal current
        result['activity'] = None
        result['activityTime'] = None
        current = {'time': stamp, 'prompt': text, 'reply': '', 'tools': 0, 'files': [], 'tokens': None}
        if asked: current['asked'] = asked
        turns.append(current)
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
            if a.get('isSidechain'):
                continue
            if typ == 'attachment':
                # Typed while the agent was busy: delivered mid-turn as an attachment, never as a user row.
                queued = a.get('attachment') if isinstance(a.get('attachment'), dict) else {}
                origin = queued.get('origin') if isinstance(queued.get('origin'), dict) else {}
                if queued.get('type') == 'queued_command' and queued.get('commandMode') == 'prompt' and origin.get('kind') == 'human':
                    text = _prompt(queued.get('prompt'), True)
                    if text: begin(text, stamp)
                continue
            if typ not in ('user', 'assistant'):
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
                text, asked = ('' if a.get('isMeta') or a.get('isCompactSummary') else _prompt(content, True)), ''
                chosen = a.get('toolUseResult')
                if isinstance(chosen, dict) and isinstance(chosen.get('answers'), dict) and isinstance(chosen.get('questions'), list):
                    text, asked = _answer(chosen['answers'].items())
                if text: begin(text, stamp, asked)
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
                    text = passage(_text(content), REPLY_CHARS)
                    if text: current['reply'] = text; result['last'] = clean(text)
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
                    text, asked = (_prompt(p.get('content'), True) if p['role']=='user' else passage(_text(p.get('content')), REPLY_CHARS)), ''
                    if p['role']=='user' and not text: text, asked = _question_reply(p.get('content'))
                    if detail and p['role']=='assistant' and text: _checklist(p.get('content'),checklist)
                    if not text: continue
                    if p['role'] == 'user':
                        begin(text, stamp, asked)
                    elif current:
                        current['reply'] = text; result['last'] = clean(text)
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
    result['timeline'] = turns[-wanted:][::-1]
    # Earlier turns exist, or may: the read stopped before the start of the log.
    result['more'] = result['partial'] or len(turns) > wanted
    return result
