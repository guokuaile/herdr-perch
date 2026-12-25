"""Where each live local session left its work, and whether its last turn died on an API error.
Read-only: logs and shell lines are read as text, and git is asked only for its settings, its status and
two counts. The cache keeps repository roots, never log text."""
import itertools
import json
import os
from pathlib import Path
import posixpath
import re
import shlex
import subprocess
import sys
import time

if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
import monitor
import monitor_writes as logs

# shortcut: a log line over 1 MiB is not read. One that holds a tool call marks the answer incomplete.
# Read them if writes that large turn out to be common.
LINE = 1024*1024
# shortcut: 8 repositories listed for a session, 32 asked and 10 seconds of git in one look. Past them the row
# shows "?" beside its numbers. Raise them if sessions that really span more keep showing it.
ROOTS = 8
REPOS = 32
BUDGET = 10
# shortcut: the newest 16 helper logs of a Claude session, 512 KiB of each. An older helper's repositories are
# known only if an earlier look saw them. Read more if repositories that helpers changed go missing.
HELPERS = 16
HELPER_BYTES = 512*1024
KEEP = 14*86400
WRITERS = ('Write','Edit','MultiEdit','NotebookEdit')
TOOLS = tuple(('"%s"'%name).encode() for name in WRITERS+('Bash',))
ESCAPE = re.compile(r'\\(u[0-9a-fA-F]{4}|.)', re.S)
# shortcut: the first 20000 words and strings of a script are read. A longer script marks the answer incomplete.
SCRIPT_TOKENS = 20000
SHELLS = frozenset('sh bash zsh dash ksh fish pwsh powershell cmd'.split())
SHELL_TOOLS = frozenset('shell shell_command exec_command exec unified_exec local_shell container.exec'.split())
SHELL_FLAG = re.compile(r'-[a-z]*c|-command|/c', re.I)
HEREDOC = re.compile(r'''(?<!<)<<(?!<)-?[ \t]*(?:(['"])([^'"\n]{1,64})\1|\\?([\w.-]+))''')
# shortcut: only the first 64 KiB of a shell line is read as commands, here-documents aside. Raise it if a real command is ever longer.
COMMANDS = 64*1024
ASSIGNMENT = re.compile(r'[A-Za-z_][A-Za-z0-9_]*=')
VARIABLE = re.compile(r'\$(?:\{(\w+)\}|(\w+))')
DECLARES = frozenset('export local declare typeset readonly'.split())
# shortcut: a loop over more than 16 values is gone through once, and a line is given 20000 steps of work in all.
# A line cut short marks the answer incomplete. Raise them if real lines are ever cut.
LOOP = 16
WALK = 20000
VALUE = 1024
# shortcut: one line names at most 256 places, and one session at most 4096. Past that the answer is incomplete.
PLACES = 256
NOTED = 4096
# shortcut: 6 seconds of reading logs in one look, for all sessions together. What is left unread marks its
# session incomplete. Raise it if healthy sessions show "?" on a slow disk.
READ = 6


class Overrun(Exception):
    """A shell line asked for more work than one line is given."""
DRIVE = re.compile(r'[A-Za-z]:[\\/]')
# Words before the program itself.
PREFIX = frozenset('if then else elif fi do done esac while until ! { } command exec nohup builtin'.split())
# Lines that open a block without running a program.
HEADS = frozenset('for case select function'.split())
# Programs that run another one: the options of each that take a value, and how many plain words come before the command.
WRAPS = dict(sudo=('ugCDhpRrTU', 0), xargs=('InPLdEsa', 0), env=('uCS', 0), timeout=('sk', 1), nice=('n', 0), time=('of', 0))
# Programs that only look or move around. Anything else run in a repository may have changed it.
READS = frozenset('''ls pwd cat head tail wc rg grep egrep fgrep stat file du df which type echo printf test [ [[ : true false
    sleep date sort uniq cut tr jq diff cmp tree basename dirname realpath readlink nl awk fd less more ps lsof column shasum
    md5 export unset set local declare typeset alias return exit break continue wait trap umask shift read hc herdr-app'''.split())
# PowerShell spells the same things its own way, in any case.
MOVES = frozenset('chdir sl set-location push-location'.split())
LOOKS = re.compile(r'(?:get|test|select|measure|format|sort|where|resolve|compare|convertto|convertfrom)-\w+|write-(?:output|host)|out-(?:null|string|host)', re.I)
# Options by which many programs are told the folder to work in.
FOLDER = frozenset('-C --prefix --cwd --dir --directory'.split())
FOLDER_IS = ('--prefix=', '--cwd=', '--dir=', '--directory=')
# Programs that change the files their arguments name, wherever they are run, with the options of each that take a value.
NAMED = dict(rm=(), rmdir=(), unlink=(), mkdir=('-m',), touch=('-t', '-d', '-r'), mv=('-t',), cp=('-t',), ln=('-t',), install=('-m', '-o', '-g', '-t'),
             rsync=('-e', '--rsh', '--exclude', '--include'), tee=(), truncate=('-s', '-r'), chmod=())
# Of those, the ones that leave their sources alone: only the last name changes.
COPIES = frozenset('cp ln install rsync'.split())
FIND_WRITES = frozenset('-delete -fprint -fprint0 -fprintf -fls'.split())
GIT_CHANGES = frozenset('''add commit push pull merge rebase cherry-pick revert stash checkout switch restore reset mv rm
    apply am tag clean worktree submodule'''.split())
# Forms of those that only list. None stands for no word after the subcommand.
GIT_LOOKS = dict(stash=('list', 'show'), worktree=('list', None), submodule=('status', 'summary', None))
TAG_LOOKS = frozenset('-l --list -n --contains --no-contains --points-at --merged --no-merged -v --verify'.split())
GIT = ['git','--no-pager','--no-optional-locks','--no-lazy-fetch','-c','core.fsmonitor=false']
OWN_FILTER = re.compile(r'(?:filter|lfs\.extension)\.(?:.*\.)?(?:clean|smudge|process)')
# Variables that point git at another repository or at one settings file only.
SCRUB = frozenset('GIT_CONFIG GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_COMMON_DIR GIT_NAMESPACE'.split())
FILTER = re.compile(r'filter\.(.*)\.(clean|smudge|process|required)')
REMOTE = re.compile(r'remote\..+\.url')


def tail(path, most=None):
    most = most or logs.TAIL_BYTES
    start = max(0, path.stat().st_size-most)
    with path.open('rb') as stream:
        if start:
            stream.seek(start)
            stream.readline(most)
        return stream.read(most).splitlines()


def helper_logs(path):
    """The newest logs of a Claude session's helpers, and whether there are more: what a helper changed is
    written there, not in the main log."""
    try:
        found = sorted(((entry.stat().st_mtime, entry.path) for entry in os.scandir(path.with_suffix('')/'subagents')
                        if entry.name.endswith('.jsonl') and entry.is_file(follow_symlinks=False)), reverse=True)
    except OSError:
        return [], False
    return [file for file in (Path(text) for _, text in found[:HELPERS]) if logs.safe_file(file, path.parent)], len(found) > HELPERS


def load(line):
    try:
        event = json.loads(line)
    except (ValueError, RecursionError):
        return {}
    return event if isinstance(event, dict) else {}


def commands(text):
    """A shell line without the bodies of its here-documents, which are data. One pass over its lines."""
    lines = text.split('\n')
    last = {line.strip(): at for at, line in enumerate(lines)}
    kept, at = [], 0
    while at < len(lines):
        here = at
        # A mark with no closing line further down is not a here-document.
        opens = lambda mark: last.get(mark.group(2) or mark.group(3), -1) > here
        ends = [mark.group(2) or mark.group(3) for mark in HEREDOC.finditer(lines[at]) if opens(mark)]
        kept.append(HEREDOC.sub(lambda mark: ' ' if opens(mark) else mark.group(0), lines[at]))
        at += 1
        for end in ends:
            while at < len(lines) and lines[at].strip() != end:
                at += 1
            at += 1
    return '\n'.join(kept)


def steps(text, windows=False):
    """Each simple command of a shell line as (words, files its output goes to), quotes respected.
    A lone ( or ) marks where a subshell opens and closes. What a $( ) or a pair of backticks runs comes
    before the command it is part of, which then goes on. Lexical: nothing is expanded or run."""
    found, words, outputs, held, opened = [], [], [], [], []
    word, begun, quote, into, test, i = '', False, None, None, False, 0
    sums = text.rfind('))')

    def close():
        nonlocal word, begun, into, test
        if begun:
            if into is None:
                words.append(word)
                # Inside [[ ]] the signs < > && || ( ) compare and group. They redirect and separate nothing.
                test = word == '[[' and all(before in PREFIX for before in words[:-1]) or test and word != ']]'
            else:
                # 2>&1 and >&- copy or close a descriptor: no file is written.
                if into.startswith('>') and not (into == '>&' and (word.isdigit() or word == '-')):
                    outputs.append(word)
                into = None
        word, begun = '', False

    def flush():
        nonlocal words, outputs, into
        close()
        if words or outputs:
            found.append((words, outputs))
        words, outputs, into = [], [], None

    def enter(mark):
        # The command around a substitution waits. Its word keeps a sign that part of it is not known.
        nonlocal words, outputs, word, begun, into
        held.append((words, outputs, word+mark, into))
        words, outputs, word, begun, into = [], [], '', False, None
        found.append((['('], []))

    def leave():
        nonlocal words, outputs, word, begun, into
        flush()
        found.append(([')'], []))
        words, outputs, word, into = held.pop()
        begun = True

    while i <= len(text):
        ch = text[i] if i < len(text) else '\n'
        if quote:
            if ch == quote:
                quote = None
            elif ch == '\\' and quote == '"' and text[i+1:i+2] in ('"', '\\', '$', '`', '\n'):
                i += 1
                if text[i] != '\n':
                    word += text[i]
            else:
                word += ch
        elif ch in '\'"':
            quote, begun = ch, True
        elif ch == '\\' and i+1 < len(text):
            if windows and (text[i+1].isalnum() or text[i+1] in '._-~$%{'):
                word += ch  # on Windows a backslash before a name is part of a path, not an escape
            else:
                i += 1
                if text[i] == '\n':  # a backslash at a line end joins the two lines
                    i += 1
                    continue
                word += text[i]
            begun = True
        elif ch == '#' and not begun:
            while i+1 < len(text) and text[i+1] != '\n':
                i += 1
        elif ch == '(' and text[i+1:i+2] == '(' and i+2 <= sums:
            i = text.find('))', i+2)+1  # arithmetic: its < and > compare, and nothing in it is a command
        elif (ch in '<>' or (ch == '&' and text[i+1:i+2] == '>')) and not test:
            # A redirection. Digits right before it name the descriptor and are not a word.
            if not word.isdigit():
                close()
            word, begun = '', False
            if ch == '&':
                i += 1
            into = text[i]
            while text[i+1:i+2] in ('<', '>', '&', '|'):
                i += 1
                into += text[i]
        elif ch == '`':
            if opened and opened[-1] == '`':
                opened.pop()
                leave()
            else:
                opened.append('`')
                enter('`')
        elif ch == '(' and not test:
            if word.endswith('$'):
                opened.append('$')
                enter('')
            else:
                opened.append('(')
                flush()
                found.append((['('], []))
        elif ch == ')' and not test:
            if opened and opened[-1] == '$':
                opened.pop()
                leave()
            else:
                if opened and opened[-1] == '(':
                    opened.pop()
                flush()
                found.append(([')'], []))
        elif ch.isspace() or ch == ';' or (ch in '&|' and not test):
            close()
            if not ch.isspace() or ch == '\n':
                flush()
                test = test and ch != '\n'
        else:
            word += ch
            begun = True
        i += 1
    while held:
        leave()
    flush()
    return found


def name(word):
    """A program's own name, without its folder or .exe."""
    verb = re.split(r'[\\/]', word)[-1]
    return verb[:-4] if verb.lower().endswith('.exe') else verb


def operands(args, valued=()):
    """The arguments that are neither options nor the value of one."""
    found, words = [], iter(args)
    for arg in words:
        if arg == '--':
            found += [rest for rest in words if rest]
        elif arg in valued:
            next(words, None)
        elif arg and not arg.startswith('-'):
            found.append(arg)
    return found


def command(words):
    """The program a simple command really runs, past assignments, keywords and wrappers such as xargs."""
    plain, at = list(words), 0
    while at < len(plain):
        if plain[at] in PREFIX or ASSIGNMENT.match(plain[at]):
            at += 1
            continue
        wrap = WRAPS.get(name(plain[at]))
        if wrap is None:
            break
        at += 1
        while at < len(plain) and plain[at].startswith('-'):
            flag = plain[at]
            at += 1
            if flag == '--':
                break
            if len(flag) == 2 and flag[1] in wrap[0]:
                at += 1
        at += wrap[1]
    return plain[at:]


def changed_places(text, here, home, windows=os.name == 'nt', gaps=None, meter=None, until=None):
    """Folders and files a shell line may have changed: where it ran something that is neither navigation
    nor plain reading, what a file-changing program was pointed at, where output was redirected to, and
    where git altered a repository. A variable given a plain value earlier on the line is filled in, and
    a loop over plain values is gone through once for each. A line too long or too costly to read to its
    end, or still being read when the time is up, is counted in gaps."""
    meter = [0, 0, 0] if meter is None else meter  # how deep in scripts handed to shells, the work done, the places named

    def spend(work):
        meter[1] += work
        if meter[1] > WALK or (until is not None and time.monotonic() > until):
            raise Overrun
    def place(target, base):
        if not target or '$' in target or '`' in target:
            return None  # an unexpanded variable: the place is unknown
        if windows:
            target = target.replace('\\', '/')
        if target == '~' or target.startswith('~/'):
            target = home.as_posix()+'/'+target[2:]
        elif windows and re.match(r'/[A-Za-z](?:/|$)', target):
            target = target[1].upper()+':/'+target[3:]  # Git Bash spells C:\ as /c/
        if len(target) > 4*VALUE:
            return None  # longer than any path
        if DRIVE.match(target):
            # A drive keeps its root: C:/.. is still C:/.
            return target[:2]+posixpath.normpath('/'+target[2:].replace('\\', '/').lstrip('/'))
        if target.startswith('/'):
            return posixpath.normpath(target)
        return place(posixpath.join(base, target), None) if base else None

    def named(names, base):
        for target in names:
            spot = place(target, base)
            # A name held in a variable is taken to be in the folder the command ran in.
            if spot or (base and ('$' in target or '`' in target)):
                yield spot or base

    def effect(plain, here):
        """Places one command may change when run from here."""
        if not plain or plain[0] in HEADS or plain[0].startswith('-'):
            return
        spend(1+len(plain)//8)
        verb, args = name(plain[0]), plain[1:]
        if verb == 'git':
            where, sub, rest, words = here, None, [], iter(args)
            for arg in words:
                if arg == '-C':
                    where = place(next(words, ''), where)
                elif arg in ('-c', '--git-dir', '--work-tree', '--namespace'):
                    next(words, None)
                elif not arg.startswith('-'):
                    sub, rest = arg, list(words)
                    break
            first = next((arg for arg in rest if not arg.startswith('-')), None)
            if sub == 'tag':
                alters = first is not None and not TAG_LOOKS.intersection(rest)
            else:
                alters = sub in GIT_CHANGES and first not in GIT_LOOKS.get(sub, ())
            if alters and where:
                yield where
        elif verb == 'sed':
            if any(re.match(r'-[nErsuz]*i', arg) or arg.startswith('--in-place') for arg in args):
                names = operands(args, ('-e', '-f', '--expression', '--file'))
                if not any(arg in ('-e', '-f') or arg.startswith(('--expression', '--file')) for arg in args):
                    names = names[1:]  # the script
                if names:
                    yield from named(names, here)
                elif here:
                    yield here  # the names come from elsewhere, as with xargs
        elif verb == 'find':
            roots = list(itertools.takewhile(lambda arg: not arg.startswith(('-', '(', '!')), args))
            alters = bool(FIND_WRITES.intersection(args))
            for at, arg in enumerate(args):
                if alters:
                    break
                if arg in ('-exec', '-execdir', '-ok', '-okdir'):
                    spend(1+len(args)//64)
                    inner = command(itertools.takewhile(lambda word: word not in (';', '+'), args[at+1:]))
                    alters = any(True for _ in effect(inner, '/'))
            if alters and roots:
                yield from named(roots, here)
            elif alters and here:
                yield here
        elif verb == 'sort':
            yield from named([args[at+1] for at, arg in enumerate(args[:-1]) if arg in ('-o', '--output')]
                             + [arg.split('=', 1)[1] for arg in args if arg.startswith('--output=')], here)
        elif verb == 'fd':
            if here and any(arg in ('-x', '-X', '--exec', '--exec-batch') for arg in args):
                yield here
        elif verb.lower() in SHELLS:
            script = next((args[at+1] for at, arg in enumerate(args[:-1]) if SHELL_FLAG.fullmatch(arg)), None)
            if script is not None and meter[0] < 3:
                # A script handed to a shell is read as that shell would run it, from the same folder.
                meter[0] += 1
                try:
                    yield from changed_places(script, here, home, windows, gaps, meter, until)
                finally:
                    meter[0] -= 1
            elif here:
                yield here
        elif verb in NAMED:
            names = operands(args, NAMED[verb])
            folder = next((args[at+1] for at, arg in enumerate(args[:-1]) if arg == '-t' and '-t' in NAMED[verb]), None)
            if verb == 'chmod':
                # The first word that is not an option is the mode, and a mode such as -x looks like one.
                names = [arg for arg in args if arg and not re.fullmatch(r'-[RfvchHLP]+|--[a-z-]+(?:=.*)?', arg)][1:]
            elif verb == 'ln' and len(names) == 1 and not folder:
                names = []  # a link named after its target, made in this folder
            elif verb in COPIES and not (verb == 'install' and {'-d', '--directory'}.intersection(args)):
                names = [folder] if folder else names[-1:]  # the sources stay as they were
            elif folder:
                names.append(folder)
            if names:
                yield from named(names, here)
            elif here and verb != 'tee':
                yield here
        elif verb not in READS and not LOOKS.fullmatch(verb):
            # make -C dir, npm --prefix dir and the like work in the folder they are given.
            folder = next((args[at+1] for at, arg in enumerate(args[:-1]) if arg in FOLDER), None)
            folder = folder or next((arg.split('=', 1)[1] for arg in args if arg.startswith(FOLDER_IS)), None)
            spot = place(folder, here) if folder else here
            if spot:
                yield spot

    def filled(word, known):
        if '$' not in word:
            return word

        def value(mark):
            found = known.get(mark.group(1) or mark.group(2))
            return found if isinstance(found, str) else mark.group(0)
        # A word that would grow past the length of any path stays as it is, and so stays unknown.
        size = len(word)+sum(len(known.get(mark.group(1) or mark.group(2)) or '') for mark in VARIABLE.finditer(word))
        return VARIABLE.sub(value, word) if size <= 4*VALUE else word

    def learn(words, known):
        for word in words:
            if ASSIGNMENT.match(word):
                key, value = word.split('=', 1)
                known[key] = None if '$' in value or '`' in value or len(value) > VALUE else value

    def walk(steps, here, known):
        """Yields what the commands may change, in order. Returns the folder they end in."""
        outer, at = [], 0
        while at < len(steps):
            words, outputs = steps[at]
            at += 1
            if words == ['(']:
                outer.append(here)
                continue
            if words == [')']:
                # A subshell's moves end with it.
                here = outer.pop() if outer else here
                continue
            # A loop that opens another loop's body comes with that body's "do" in front.
            loop = list(itertools.dropwhile(lambda word: word in ('do', 'then', 'else', '{'), words))
            if loop[:1] == ['for'] and loop[2:3] == ['in']:
                depth, end = 0, at
                while end < len(steps):
                    head = steps[end][0][:1]
                    depth += (head == ['do'])-(head == ['done'])
                    if head == ['done'] and depth == 0:
                        break
                    end += 1
                body = steps[at:end]
                spend(1+len(body)//32+len(loop)//4)
                items = [filled(item, known) for item in loop[3:]]
                plainly = 0 < len(items) <= LOOP and not any(len(item) > VALUE or re.search(r'[$`*?\[{]', item) for item in items)
                if len(items) > LOOP and gaps is not None:
                    gaps.append(True)  # too many values to go through each
                for item in items if plainly else [None]:
                    spend(1)
                    here = yield from walk(body, here, dict(known, **{loop[1]: item}))
                at = end
                continue
            words = [filled(word, known) for word in words]
            spend(1+len(words)//4+len(outputs)+(sum(map(len, words))+sum(map(len, outputs)))//256)
            for target in (filled(target, known) for target in outputs):
                if not target.startswith('/dev/') and target.lower() != 'nul':
                    yield from named([target], here)
            if words and all(ASSIGNMENT.match(word) for word in words):
                learn(words, known)
                continue
            plain = command(words)
            verb = name(plain[0]) if plain else ''
            if verb in DECLARES:
                learn(plain[1:], known)
            elif verb in ('cd', 'pushd') or verb.lower() in MOVES:
                targets = [arg for arg in plain[1:] if (arg == '-' or not arg.startswith('-')) and not (windows and arg.lower() == '/d')]
                target = targets[0] if targets else '~' if verb == 'cd' else '-'
                here = None if target == '-' else place(target, here)
            elif verb.lower() in ('popd', 'pop-location'):
                here = None
            else:
                yield from effect(plain, here)
        return here

    text = commands(text)
    if len(text) > COMMANDS:
        text = text[:COMMANDS]
        if gaps is not None:
            gaps.append(True)
    try:
        for spot in walk(steps(text, windows), here, {}):
            meter[2] += 1
            if meter[2] > PLACES:
                raise Overrun
            yield spot
    except Overrun:
        if gaps is not None:
            gaps.append(True)


UNREAD = object()  # a value a script computes as it runs


def tokens(text):
    """The strings, words and signs of a script in order: ('s', text, quote), ('w', word, '') or ('p', sign, '').
    Comments and patterns between slashes are passed over, so that a quote inside one opens no string.
    One pass, so that no script, whatever it holds, is gone over twice."""
    found, i, n = [], 0, len(text)
    while i < n and len(found) <= SCRIPT_TOKENS:
        ch = text[i]
        if ch == '/' and text[i+1:i+2] == '/':
            i = text.find('\n', i)
            i = n if i < 0 else i
        elif ch == '/' and text[i+1:i+2] == '*':
            i = text.find('*/', i+2)
            i = n if i < 0 else i+2
        elif ch == '/' and (not found or (found[-1][0] == 'p' and found[-1][1] not in ')]') or found[-1][:2] == ('w', 'return')):
            # Where a value is expected a slash opens a pattern, which ends at the next bare slash on its line.
            j, group = i+1, False
            while j < n and text[j] != '\n' and (group or text[j] != '/'):
                group = text[j] == '[' or group and text[j] != ']'
                j += 2 if text[j] == '\\' else 1
            if j < n and text[j] == '/':
                i = j+1
            else:
                found.append(('p', ch, ''))
                i += 1
        elif ch in '"\'`':
            j = i+1
            while j < n and text[j] != ch:
                j += 2 if text[j] == '\\' else 1
            found.append(('s', text[i+1:j], ch))
            i = j+1
        elif ch.isalnum() or ch in '_$':
            j = i+1
            while j < n and (text[j].isalnum() or text[j] in '_$'):
                j += 1
            found.append(('w', text[i:j], ''))
            i = j
        else:
            if not ch.isspace():
                found.append(('p', ch, ''))
            i += 1
    return found


def unescaped(text):
    """The text a string in a script stands for."""
    return ESCAPE.sub(lambda mark: chr(int(mark.group(1)[1:], 16)) if len(mark.group(1)) == 5
                      else dict(n='\n', t='\t', r='\r').get(mark.group(1), mark.group(1)), text)


def scripted(src):
    """(script, folder) for each call of the shell tool in a script. Only one whole plain string says what
    ran or where. The script is None when the command is computed as the script runs, and the folder is
    UNREAD when it is given but computed: nothing is put in their place."""
    found, at = tokens(src), 0
    # A script too long to read whole, or one in which a call stays hidden, as behind a quote left open: a gap.
    calls = sum(1 for at in range(len(found)-1) if found[at][:2] == ('w', 'exec_command') and found[at+1][:2] == ('p', '('))
    if len(found) > SCRIPT_TOKENS or src.count('exec_command(') > calls:
        yield None, None
    at = 0
    while at < len(found):
        if found[at][:2] != ('w', 'exec_command') or found[at+1:at+2] != [('p', '(', '')]:
            at += 1
            continue
        at += 2
        held, depth = dict(cmd=None, workdir=None), 0
        while at < len(found) and found[at][:2] != ('w', 'exec_command'):
            kind, text, _ = found[at]
            if kind == 'p' and text in '{[(':
                depth += 1
            elif kind == 'p' and text in '}])':
                depth -= 1
                if depth < 0:
                    break  # the end of the call
            elif depth == 1 and kind in 'sw' and text in held and found[at-1][:2] in (('p', '{'), ('p', ',')):
                after = found[at+1][:2] if at+1 < len(found) else None
                if after == ('p', ':'):
                    value = found[at+2] if at+2 < len(found) else ('p', '', '')
                    end = found[at+3][:2] if at+3 < len(found) else None
                    whole = value[0] == 's' and end in (('p', ','), ('p', '}')) and not (value[2] == '`' and '${' in value[1])
                    held[text] = unescaped(value[1]) if whole else UNREAD
                    at += 2  # past the value, which is not a key whatever it says
                elif after in (('p', ','), ('p', '}')):
                    held[text] = UNREAD  # the short form: the value is a variable of that name
            at += 1
        yield held['cmd'] if isinstance(held['cmd'], str) else None, held['workdir']


def shell_calls(p):
    """(script, folder) for every shell command one Codex record holds. A script of None is a command that
    cannot be read here, and a folder of UNREAD one that is given but cannot be read. The text is read, never run."""
    src = p.get('input', p.get('arguments'))
    if p.get('type') == 'local_shell_call':
        args = p.get('action')
    else:
        args = load(src) if isinstance(src, str) and src.lstrip()[:1] == '{' else None
        if not args and isinstance(src, str):
            # A script that calls the shell tool: each call's command goes with its own folder.
            yield from scripted(src)
            return
    if not isinstance(args, dict):
        return
    script = args.get('cmd', args.get('command'))
    if isinstance(script, list) and script and all(isinstance(word, str) for word in script):
        # ["bash", "-lc", "…"] carries a script. Anything else is the words of one command.
        wrapped = len(script) > 2 and name(script[0]).lower() in SHELLS and SHELL_FLAG.fullmatch(script[-2])
        script = script[-1] if wrapped else ' '.join(shlex.quote(word) for word in script)
    folder = next((args[key] for key in ('workdir', 'working_directory', 'cwd') if isinstance(args.get(key), str)), None)
    if isinstance(script, str):
        yield script, folder


def mentioned(lines, provider, base, home, gaps=None, until=None):
    """Folders and files the session wrote with its tools, changed through git, or may have changed with
    a shell command, oldest mention first. What it only read or searched is not among them. A command
    that could not be read is counted in gaps, and so is whatever is left when the time is up."""
    seen = {}
    gaps = [] if gaps is None else gaps

    def note(text, root=None, parent=False):
        path = logs.path_for(text, root)
        if path:
            path = path.parent if parent else path
            seen.pop(path, None)
            seen[path] = True
            if len(seen) > NOTED:
                seen.pop(next(iter(seen)))
                gaps.append(True)

    def shell(text, here):
        if isinstance(text, str):
            for spot in changed_places(text, here.as_posix() if here else None, home, gaps=gaps, meter=meter, until=until):
                note(spot)

    cwd = base
    for line in lines:
        if until is not None and time.monotonic() > until:
            gaps.append(True)
            break
        meter = [0, 0, 0]  # one budget for all that one record holds
        if len(line) > LINE:
            if any(mark in line for mark in (b'"tool_use"', b'tool_call', b'"function_call"', b'shell_call')):
                gaps.append(True)
            continue
        if provider == 'codex':
            if not any(mark in line for mark in (b'"turn_context"', b'tool_call', b'"function_call"', b'shell_call', b'"patch_apply_end"')):
                continue
            event = load(line)
            p = event.get('payload')
            if not isinstance(p, dict):
                continue
            kind = p.get('type')
            if event.get('type') == 'turn_context':
                cwd = logs.path_for(p.get('cwd')) or cwd
            elif kind == 'patch_apply_end' and p.get('success') is not False and isinstance(p.get('changes'), dict):
                for file in p['changes']:
                    note(file, cwd, True)
            elif kind in ('custom_tool_call', 'function_call', 'local_shell_call'):
                call = logs.patch_call(p)
                for file in call[1] if call else ():
                    note(file, cwd, True)
                # Only the shell tools: another tool's "command" is not a shell line.
                if not call and (kind == 'local_shell_call' or p.get('name') in SHELL_TOOLS):
                    for script, folder in shell_calls(p):
                        if script is None or folder is UNREAD:
                            gaps.append(True)
                        # A folder that cannot be read is unknown: only what the command names in full counts.
                        shell(script, None if folder is UNREAD else logs.path_for(folder, cwd) or cwd)
            continue
        marker = b'"tool_use"' if provider == 'claude' else b'"function_call"'
        if marker not in line or not any(tool in line for tool in TOOLS):
            continue
        event = load(line)
        root = logs.path_for(event.get('cwd')) or base
        calls = []
        if provider == 'claude':
            content = event.get('message', {}).get('content') if isinstance(event.get('message'), dict) else None
            if event.get('type') == 'assistant' and isinstance(content, list):
                calls = [(b.get('name'), b.get('input')) for b in content if isinstance(b, dict) and b.get('type') == 'tool_use']
        elif event.get('type') == 'function_call':
            args = event.get('arguments')
            calls = [(event.get('name'), load(args) if isinstance(args, str) else args)]
        for tool, args in calls:
            if not isinstance(args, dict):
                continue
            if tool in WRITERS:
                note(args.get('file_path') or args.get('notebook_path'), root, True)
            elif tool == 'Bash':
                shell(args.get('command'), root)
    return list(seen)


def clip(text):
    text = ' '.join(''.join(ch if ch.isprintable() else ' ' for ch in text).split()) if isinstance(text, str) else ''
    return text[:140]


def ended(lines, provider):
    """The API error that closed the last turn. None while a turn runs, after a normal finish, after an
    interrupt by the person, or once a new message follows."""
    if provider == 'claude':
        for line in reversed(lines):
            if len(line) > LINE or (b'"user"' not in line and b'"assistant"' not in line):
                continue
            event = load(line)
            if event.get('type') not in ('user', 'assistant') or event.get('isSidechain') is True or event.get('isMeta') is True:
                continue
            if event['type'] != 'assistant' or event.get('isApiErrorMessage') is not True:
                return None
            content = event.get('message', {}).get('content') if isinstance(event.get('message'), dict) else None
            texts = [content] if isinstance(content, str) else [
                b['text'] for b in content if isinstance(b, dict) and b.get('type') == 'text' and isinstance(b.get('text'), str)
            ] if isinstance(content, list) else []
            return dict(text=clip(texts[0] if texts else ''))
        return None
    if provider == 'codex':
        complete = False
        for line in reversed(lines):
            if len(line) > LINE or b'"event_msg"' not in line:
                continue
            event = load(line)
            p = event.get('payload')
            if event.get('type') != 'event_msg' or not isinstance(p, dict):
                continue
            kind = p.get('type')
            if complete:
                # Older releases write the error as its own event before a clean task_complete.
                if kind == 'error':
                    return dict(text=clip(p.get('message')))
                if kind in ('task_started', 'task_complete', 'turn_aborted'):
                    return None
                continue
            if kind in ('turn_aborted', 'task_started', 'error'):
                return None
            if kind == 'task_complete':
                error = p.get('error')
                if isinstance(error, dict):
                    return dict(text=clip(error.get('message')))
                complete = True
    return None


def repository(folder, home):
    """The repository holding a folder. A path that cannot be examined is no repository, not an error."""
    try:
        root = logs.workspace(folder)
    except (OSError, ValueError, RuntimeError):
        return None
    return root if root and root != home and root.parent != root else None


def tracked(root):
    try:
        return (root/'.git').exists()
    except OSError:
        return False


def modern():
    """Whether this git can be told never to fetch missing objects by itself, which came with 2.45."""
    try:
        return subprocess.run(['git', '--no-lazy-fetch', 'version'], stdin=subprocess.DEVNULL, capture_output=True, timeout=4).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def ask(root, args, until, more=None):
    """One read-only git answer as (exit code, text). Raises when the time is up."""
    left = until-time.monotonic()
    if left <= 0.2:
        raise TimeoutError
    env = {key: value for key, value in os.environ.items() if key.upper() not in SCRUB}
    env.update(more or {})
    done = subprocess.run(GIT+args, cwd=root, env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=min(4, left))
    # Bytes that are not text come back as they went in, so that a name is never mistaken for another.
    return done.returncode, done.stdout.decode('utf8', 'surrogateescape')


def settings(root, until, more=None):
    """Every setting git would use in a repository as (scope, key, value), in the order git applies them,
    or None when git cannot list them."""
    code, listed = ask(root, ['config', '--includes', '--show-scope', '-z', '--list'], until, more)
    if code:
        return None
    parts = listed.split('\0')
    return [(scope,)+entry.partition('\n')[::2] for scope, entry in zip(parts[::2], parts[1::2])]


def filters_off(root, found, until):
    """Settings under which no content filter has a command, or None when git does not confirm it.
    git status starts the filter programs it is configured with, such as git-lfs, and those write files."""
    names = sorted({mark.group(1) for mark in (FILTER.fullmatch(key) for _, key, _ in found) if mark})
    if not names:
        return {}
    try:
        at = int(os.environ.get('GIT_CONFIG_COUNT') or 0)
    except ValueError:
        return None
    more = {}
    for driver in names:
        for variable, value in (('clean', ''), ('smudge', ''), ('process', ''), ('required', 'false')):
            more['GIT_CONFIG_KEY_%d' % at], more['GIT_CONFIG_VALUE_%d' % at] = 'filter.%s.%s' % (driver, variable), value
            at += 1
    more['GIT_CONFIG_COUNT'] = str(at)
    # Proof before trust: with these in place git itself must list every filter command as empty.
    proof = settings(root, until, more)
    if proof is None:
        return None
    for key, value in {key: value for _, key, value in proof}.items():
        mark = FILTER.fullmatch(key)
        if mark and value != ('false' if mark.group(2) == 'required' else ''):
            return None
    return more


def state(root, until):
    """Uncommitted entries, and commits ahead of the upstream branch as git status counts them, or None when
    git is not asked or cannot say in time. A branch without an upstream counts what no remote has.
    No content filter runs for the answer. A repository that sets filters of its own is not asked at all."""
    try:
        found = settings(root, until)
        if found is None or any(scope not in ('system', 'global', 'command') and OWN_FILTER.fullmatch(key) for scope, key, _ in found):
            return None
        more = filters_off(root, found, until)
        if more is None:
            return None
        code, status = ask(root, ['status', '--porcelain=v1', '--untracked-files=normal', '--ignore-submodules=dirty'], until, more)
        if code:
            return None
        code, count = ask(root, ['rev-list', '--count', '@{upstream}..HEAD'], until)
        if code and any(REMOTE.fullmatch(key) for _, key, _ in found):
            # No upstream branch yet: count what none of the remotes has.
            code, count = ask(root, ['rev-list', '--count', 'HEAD', '--not', '--remotes'], until)
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    dirty = sum(1 for line in status.splitlines() if line.strip())
    # No remote at all: nothing can be said about pushing.
    ahead = int(count) if code == 0 and count.strip().isdigit() else None
    return dict(dirty=min(dirty, 999), ahead=None if ahead is None else min(ahead, 999))


def cache_file(text, app):
    """Only data/<mod>/<name>.json under the app home this script is installed in is ever written."""
    path = logs.path_for(text)
    try:
        inside = path is not None and path.suffix == '.json' and path.parents[2] == app and path.parents[1] == app/'data' and path.parents[1].is_dir()
    except (OSError, IndexError):
        return None
    return path if inside else None


def remembered(path):
    try:
        with path.open('rb') as stream:
            data = json.loads(stream.read(2*1024*1024))
    except (OSError, ValueError, AttributeError):
        return {}
    rows = data.get('sessions') if isinstance(data, dict) and data.get('v') == 1 else None
    return {k: v for k, v in rows.items() if isinstance(v, dict) and isinstance(v.get('roots'), list)} if isinstance(rows, dict) else {}


def remember(path, rows):
    path.parent.mkdir(mode=0o700, exist_ok=True)
    draft = path.with_name('%s.%d.tmp' % (path.name, os.getpid()))
    with os.fdopen(os.open(draft, os.O_WRONLY|os.O_CREAT|os.O_TRUNC, 0o600), 'w', encoding='utf8') as stream:
        json.dump(dict(v=1, sessions=rows), stream, ensure_ascii=True)
    os.replace(draft, path)


def forget(path):
    try:
        path.unlink()
    except OSError:
        pass


def snapshot(request, home=None, table=None, app=None):
    home = home or Path.home().resolve()
    app = app or Path(__file__).resolve().parents[2]
    table = monitor.processes() if table is None else table
    now = time.time()
    rows = []
    for s in request.get('sessions', []):
        address, pid = s.get('address'), s.get('pid')
        if not isinstance(address, str) or not re.fullmatch(r't[A-Za-z0-9]+', address) or type(pid) is not int or pid <= 1 or pid not in table:
            continue
        if s.get('since') and now-table[pid]['age'] > s['since']+8:
            continue
        rows.append(dict(address=address, pid=pid, front=s.get('front'), provider=s.get('provider'), cwd=logs.path_for(s.get('cwd'))))
    owners = {row['pid']: row for row in rows}
    live = [row for row in rows if type(row['front']) is int and monitor.owner(row['front'], table, owners) is row]
    codex = {row['front'] for row in live if row['provider'] == 'codex'}
    opened = monitor.inspect_java_and_logs(set(), codex, set())[2] if codex else {}
    store = cache_file(request.get('cache'), app)
    known = remembered(store) if store else {}
    before = json.dumps(known, sort_keys=True)
    sessions, wanted = {}, {}
    clock = time.monotonic()+READ
    for row in rows:
        folders, cut, key = [], None, None
        provider = row['provider']
        # Without its log only the pane's own folder is known: more may be unfinished elsewhere.
        partial = provider in ('claude', 'codex', 'codebuddy')
        gaps, late = [], False
        # No session reads for more than a third of the time there is, so that one cannot use up the others' share.
        reading = min(clock, time.monotonic()+READ/3)
        if row in live:
            try:
                if provider in ('claude', 'codebuddy'):
                    started = now-table[row['front']]['age'] if provider == 'codebuddy' else None
                    for sid, path, base in logs.registered_log(home, row['front'], provider, started):
                        key = provider+':'+sid
                        lines = tail(path)
                        folders = mentioned(lines, provider, base, home, gaps, reading)
                        cut = ended(lines, provider)
                        partial = False
                        helpers, more = helper_logs(path) if provider == 'claude' else ([], False)
                        for helper in helpers:
                            folders += mentioned(tail(helper, HELPER_BYTES), provider, base, home, gaps, reading)
                        # A long log first seen late: what came before its tail was never read.
                        late = key not in known and (more or path.stat().st_size > logs.TAIL_BYTES)
                elif provider == 'codex':
                    # In one order every time: the files a process holds open come as a set.
                    records = sorted(logs.codex_logs(home, opened.get(row['front'], [])), key=lambda record: str(record[1]))
                    primary = logs.codex_primary(records) if len(records) <= 12 else None
                    for sid, path, base, _ in records[:12]:
                        lines = tail(path)
                        folders += mentioned(lines, provider, base, home, gaps, reading)
                        if sid == primary:
                            key = provider+':'+sid
                            cut = ended(lines, provider)
                            partial = False
                            late = key not in known and path.stat().st_size > logs.TAIL_BYTES
            except (OSError, ValueError, RuntimeError, TypeError, AttributeError, OverflowError):
                folders, cut, partial, late = [], None, True, False
        roots = [Path(text) for text in known.get(key, {}).get('roots', []) if isinstance(text, str)] if key else []
        for folder in folders:
            if time.monotonic() > reading:
                partial = True  # the folders left were not looked up
                break
            roots.append(repository(folder, home))
        # The pane's own folder always counts, and comes last, as the latest.
        roots = [root for root in roots+[repository(row['cwd'], home) if row['cwd'] else None] if root]
        kept = []
        for root in reversed(roots):
            if root not in kept and tracked(root):
                kept.append(root)
        # Twice what is listed is asked about, so that the unfinished ones can be told from the clean.
        # partial: the session's own record could not be followed. gaps: single commands in it could not be read.
        sessions[row['address']] = dict(roots=kept[:2*ROOTS], cut=cut, partial=partial or len(kept) > 2*ROOTS, gaps=bool(gaps), key=key, late=late)
    # Each session's latest repository first, then each one's next: no session waits behind another's long list.
    for turn in range(2*ROOTS):
        for info in sessions.values():
            if turn < len(info['roots']):
                wanted.setdefault(info['roots'][turn], None)
    # An older git is not asked at all: nothing is shown, as before a session's first look.
    able = bool(wanted) and modern()
    until = time.monotonic()+BUDGET
    for root in list(wanted)[:REPOS] if able else ():
        wanted[root] = state(root, until)
    # Unfinished first, then the ones git could not answer for, then the clean ones, the latest first in each.
    rank = lambda answer: 0 if answer['dirty'] or answer['ahead'] else 1 if answer['dirty'] is None else 2
    for info in sessions.values():
        key = info.pop('key')
        late = info.pop('late') or known.get(key, {}).get('late') is True
        answers = sorted(((root, wanted.get(root) or dict(dirty=None, ahead=None)) for root in info.pop('roots')), key=lambda pair: rank(pair[1]))
        if able and any(rank(answer) < 2 for _, answer in answers[ROOTS:]):
            info['partial'] = True  # more unfinished repositories than are listed
        answers = answers[:ROOTS]
        info['repos'] = [dict(name=root.name, path=str(root), **answer) for root, answer in answers] if able else []
        if key:
            # A day's grain: the file is rewritten when roots change, not on every look.
            seen = known.get(key, {}).get('seen')
            known[key] = dict(roots=[str(root) for root, _ in reversed(answers)],
                              seen=seen if type(seen) is int and now-seen < 86400 else int(now), **(dict(late=True) if late else {}))
        info['partial'] = info['partial'] or late
    if store:
        known = {k: v for k, v in known.items() if isinstance(v.get('seen'), int) and now-v['seen'] <= KEEP}
        if json.dumps(known, sort_keys=True) != before:
            try:
                remember(store, known)
            except OSError:
                forget(store.with_name('%s.%d.tmp' % (store.name, os.getpid())))
    return dict(sessions=sessions)


if __name__ == '__main__':
    print(json.dumps(snapshot(json.loads(sys.argv[1])), ensure_ascii=True, allow_nan=False))
