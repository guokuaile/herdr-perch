"""Delete one saved CLI session on request. desk.py stays read-only; every write lives here."""
import errno
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time

UUID = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')
FOLDERS = {
    'claude': ('projects', 'file-history', 'debug', 'session-env', 'tasks', 'teams'),
    # 后两个只读不删，但扫到的内容决定删哪些图片目录，不能来自家目录之外。
    'codex': ('shell_snapshots', 'generated_images', 'sessions', 'archived_sessions'),
}
# 这几项的目标应该是文件，别的都是目录。
FILE_ITEMS = ('debug', 'snapshots')
MAIN = {'claude': 'transcript', 'codex': 'thread'}
# shortcut: 只看最近 10 秒写没写过，认不出闲着的、等审批的或在跑不出声长命令的 Codex 会话，这些靠 is_open 查谁打开着文件；
# 要支持没有 lsof 也没有 /proc 的平台时，换成那个平台自己的查法。
RECENT = 10
HELP_TIMEOUT, FORCE_TIMEOUT, PROBE_TIMEOUT = 10, 120, 30
LOCK_WAIT, LOCK_STEP = 5, 0.2


class Refused(Exception):
    """预检不通过，盘上还什么都没动。"""


def one_line(text):
    return ' '.join(text.split())[:300]


def describe(error, path=None):
    text = f'{type(error).__name__}: {error}'
    # 有的系统错误只带文件名（rmtree 在 Python 3.12 之前），解析错误完全不带，补上完整路径。
    if path and repr(str(path))[1:-1] not in text:
        text += f': {str(path)!r}'
    return one_line(text)


def info(path):
    # 只有确实不存在才算没有。没有权限之类的错误要抛出去，不能当成已经删掉。
    try:
        return os.lstat(path)
    except (FileNotFoundError, NotADirectoryError):
        return None


def names(folder):
    try:
        return sorted(os.listdir(folder))
    except (FileNotFoundError, NotADirectoryError):
        return []


def matching(folder, wanted):
    """folder 里名字和 wanted（小写）只差大小写的条目，路径用盘上的实际名字。"""
    return [folder / name for name in names(folder) if name.lower() == wanted]


def regular(path):
    found = info(path)
    return bool(found) and stat.S_ISREG(found.st_mode)


def real(path):
    # Windows 的目录联接不算符号链接，is_symlink 认不出，所以比较解析后的路径。
    try:
        return path.resolve() == path.parent.resolve() / path.name
    except (OSError, RuntimeError):
        return False


def check_level(path):
    if info(path) and not (real(path) and path.is_dir()):
        raise Refused('outside')


def check_place(folder, expected):
    # 预检之后某一级可能被换成了链接，再照原来的路径动手就会动到链接指向的地方。
    if folder.resolve() != expected:
        raise ValueError(f'folder was moved or replaced after the check: {str(folder)!r}')


def remove(path, parent, folder=False):
    """parent 是上一级目录应有的真实路径。folder 为假时 path 应该是文件，是目录就不删。"""
    check_place(path.parent, parent)
    found = info(path)
    if not found:
        return
    if stat.S_ISDIR(found.st_mode) and real(path):
        if not folder:
            raise IsADirectoryError(f'expected a file, found a folder: {str(path)!r}')
        shutil.rmtree(path)
        return
    try:
        # 对符号链接和目录联接，unlink 只去掉链接本身。
        os.unlink(path)
    except FileNotFoundError:
        pass


def rollouts(base):
    """rollout 位置上的全部条目，不是普通文件的也在内。"""
    def fail(error):
        if not isinstance(error, FileNotFoundError):
            raise error
    for top in ('sessions', 'archived_sessions'):
        for folder, folders, files in os.walk(base / top, onerror=fail):
            for name in folders + files:
                if name.lower().endswith('.jsonl'):
                    yield Path(folder, name)


def own_rollouts(base, sid):
    return [path for path in rollouts(base) if path.name.lower().endswith('-' + sid + '.jsonl') and regular(path)]


def alive(pid, windows=os.name == 'nt'):
    """查不出来一律按还在处理。"""
    if type(pid) is not int or pid <= 0:
        return True
    if windows:
        # Windows 上的 os.kill 会结束进程，不能用来探测。
        try:
            result = subprocess.run(['tasklist', '/FI', f'PID eq {pid}', '/FO', 'CSV', '/NH'],
                                    stdin=subprocess.DEVNULL, capture_output=True, timeout=5)
        except (OSError, subprocess.SubprocessError):
            return True
        text = result.stdout + result.stderr
        # 没有匹配时输出一句随系统语言变化的提示，所以只认带引号的进程号。
        return result.returncode != 0 or not text.strip() or f'"{pid}"'.encode() in text
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except (OSError, OverflowError):
        return True
    return True


def is_open(path, windows=os.name == 'nt', proc=Path('/proc')):
    """有没有进程正打开着这个文件。查不了的时候算没有：不能因为查的办法用不了就不让删。"""
    if windows:
        return False
    # PATH 里不一定有 /usr/sbin，macOS 的 lsof 在那里。
    lsof = shutil.which('lsof') or shutil.which('/usr/sbin/lsof')
    if lsof:
        try:
            # 没有进程打开时退出码也是 1，和出错分不开，所以只看有没有列出进程号。
            listed = subprocess.run([lsof, '-t', '--', str(path)], stdin=subprocess.DEVNULL,
                                    capture_output=True, timeout=5).stdout
            # 只认进程号：别的输出（警告之类）不能让每次删除都被当成「还开着」。
            return any(line.strip().isdigit() for line in listed.splitlines())
        except (OSError, subprocess.SubprocessError):
            pass
    target = os.path.realpath(path)
    for pid in filter(str.isdigit, names(proc)):
        try:
            opened = names(proc / pid / 'fd')
        except OSError:
            # 别的用户的进程看不到，也可能刚好退出。
            continue
        for fd in opened:
            try:
                if os.readlink(proc / pid / 'fd' / fd) == target:
                    return True
            except OSError:
                # 这一个刚好关掉了，不说明同一个进程的下一个。
                continue
    return False


def is_live(base, provider, sid, transcripts):
    if provider == 'claude':
        for name in names(base / 'sessions'):
            # 命名管道之类会让读取一直等下去。
            if not name.endswith('.json') or not regular(base / 'sessions' / name):
                continue
            try:
                row = json.loads((base / 'sessions' / name).read_bytes())
            except FileNotFoundError:
                continue
            except ValueError:
                # Claude 原地改写这个文件，可能读到半截。认不出是哪个会话，进程还在就按开着处理。
                if re.fullmatch(r'[1-9][0-9]*[.]json', name) and alive(int(name[:-5])):
                    return True
                continue
            # 找文件不分大小写，认「还开着」也不能分，否则会删掉正开着的。
            if isinstance(row, dict) and str(row.get('sessionId')).lower() == sid and alive(row.get('pid')):
                return True
        records = transcripts
    else:
        records = own_rollouts(base, sid)
    for path in records:
        try:
            if time.time() - path.stat().st_mtime < RECENT:
                return True
        except FileNotFoundError:
            continue
        # Codex 运行时一直打开着自己的 rollout。Claude 不会，它靠上面的进程记录。
        if provider == 'codex' and is_open(path):
            return True
    return False


def run_codex(prefix, args, base, timeout):
    """返回 (退出码, 输出)。超时或起不来时退出码是 None，输出的最后一行是原因。"""
    env = dict(os.environ, CODEX_HOME=os.path.abspath(base))
    # 输出写文件而不接管道：Windows 上结束外层 .cmd 之后，里面的进程还占着管道，会一直等下去。
    with tempfile.TemporaryFile() as output:
        try:
            process = subprocess.Popen([*prefix, *args], env=env, stdin=subprocess.DEVNULL,
                                       stdout=output, stderr=subprocess.STDOUT)
        except OSError as error:
            return None, describe(error)
        code, cause = None, ''
        try:
            code = process.wait(timeout=timeout)
        except subprocess.TimeoutExpired as error:
            process.kill()
            process.wait()
            cause = '\n' + describe(error)
        output.seek(0)
        return code, output.read().decode('utf-8', 'replace') + cause


def parent_of(source):
    # 只认这一个位置。别处的同名字段不说明是谁派出的，照着它会删掉别的会话的图片。
    for key in ('subagent', 'thread_spawn', 'parent_thread_id'):
        source = source.get(key) if isinstance(source, dict) else None
    return source


def spawned(base):
    """按盘上的 rollout 返回 (会话号到它派出的子会话号, 第一个认不出的 rollout)。"""
    children, unknown = {}, None
    for path in rollouts(base):
        try:
            if not stat.S_ISREG(os.lstat(path).st_mode):
                raise ValueError('not a regular file')
            with path.open('rb') as stream:
                first = json.loads(stream.readline())
            # 早期版本的记录第一行没有 payload，会话号在顶层，那时还没有子 agent：它是顶层会话，不是认不出。
            old = isinstance(first, dict) and 'payload' not in first
            payload = first if old else first['payload']
            if not isinstance(payload.get('id'), str):
                raise ValueError('no session id in the first line')
            if old:
                continue
            parent, child = parent_of(payload.get('source')), payload['id'].lower()
        except FileNotFoundError:
            continue
        except Exception as error:
            # 读不出是谁派出的，就不能说没有留下的子 agent。
            unknown = unknown or describe(error, path)
            continue
        if isinstance(parent, str):
            # 记录里的会话号要和文件名末尾那个一致。对不上就说不准它是谁的，不能照着它去删别的会话的图片。
            if child != path.stem[-36:].lower() or not UUID.fullmatch(child):
                unknown = unknown or describe(ValueError('session id in the record does not match the file name'), path)
                continue
            children.setdefault(parent.lower(), set()).add(child)
    return children, unknown


def descendants(children, sid, known=()):
    """这个会话派出的子 agent，含子 agent 的子 agent。known 是已经知道的，也从它们往下找。"""
    found, queue = set(), [sid, *known]
    while queue:
        fresh = children.get(queue.pop(), set()) - found - {sid}
        found |= fresh
        queue.extend(fresh)
    return found


def leftovers(base, sid, known):
    """返回 (子 agent 里 rollout 还在盘上的会话号, 第一个认不出的 rollout)。known 是删除之前找到的子会话号。"""
    children, unknown = spawned(base)
    # 中间那一级的 rollout 已经删掉时，只有删除之前的登记还连得上。
    kept = {path.stem[-36:].lower() for path in rollouts(base)}.intersection(known)
    return sorted(kept | descendants(children, sid, known)), unknown


def delete_thread(prefix, base, sid, known):
    """返回 (没删干净的原因，删干净了是 None, 留下的子会话号)。"""
    code, output = run_codex(prefix, ['delete', '--force', sid], base, FORCE_TIMEOUT)
    if code == 0:
        return None, []
    lines = list(filter(None, map(one_line, output.splitlines())))
    cause = lines[-1] if lines else f'codex delete --force: exit code {code}'
    # 失败和「早就不在」的退出码一样。不带 --force 又没有终端时它不删东西，只说会话在不在。
    code, output = run_codex(prefix, ['delete', sid], base, PROBE_TIMEOUT)
    if code is None or 'No active or archived session found' not in output:
        return cause, []
    children, unknown = leftovers(base, sid, known)
    if not unknown and not children:
        # Codex 说会话不在了，盘上却还有它自己的 rollout：Codex 没认出这个文件，不能报成删掉了。
        own = own_rollouts(base, sid)
        if own:
            return describe(ValueError('Codex no longer lists the session but its rollout file is still on disk'), own[0]), []
    return unknown or (cause if children else None), children


def open_lock(path):
    """打开锁文件，没有就创建。它是链接或不是普通文件时返回 None，什么都不创建。"""
    if info(path) and not regular(path):
        return None
    try:
        # Windows 没有 O_NOFOLLOW，靠上面那次检查。
        fd = os.open(path, os.O_RDWR | os.O_CREAT | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    except OSError as error:
        if error.errno == errno.ELOOP:
            return None
        raise
    if stat.S_ISREG(os.fstat(fd).st_mode):
        return fd
    os.close(fd)
    return None


def try_lock(fd):
    try:
        if os.name == 'nt':
            import msvcrt
            os.lseek(fd, 0, os.SEEK_SET)
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except OSError as error:
        if error.errno in (errno.EACCES, errno.EAGAIN, errno.EWOULDBLOCK, errno.EDEADLK):
            return False
        raise


def unlock(fd):
    # POSIX 关掉文件就放锁；Windows 只保证「最终」会放，要显式解开。
    if os.name == 'nt':
        import msvcrt
        os.lseek(fd, 0, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)


def reject(name):
    raise ValueError(f'{name} is not JSON')


def without(data, provider, sid):
    key = 'sessionId' if provider == 'claude' else 'session_id'
    kept = []
    for line in io.BytesIO(data):
        try:
            # NaN 之类不是合法 JSON，这一行不动。数字不转换：位数太多时转换会出错，这里也用不着数值。
            row = json.loads(line, parse_constant=reject, parse_int=str, parse_float=str)
        except (ValueError, RecursionError):
            row = None
        owner = row.get(key) if isinstance(row, dict) else None
        # 会话号是十六进制，大小写写法不同也是同一个会话。
        if not isinstance(owner, str) or owner.lower() != sid:
            kept.append(line)
    return b''.join(kept)


def rewrite(path, temp, provider, sid, root):
    """只在持锁时调用。"""
    remove(temp, root)
    for _ in range(3):
        # 先记大小和时间再读：反过来的话，读完之后追加的行会被当成已经读到。
        before = info(path)
        if not before:
            return 'none'
        if not stat.S_ISREG(before.st_mode):
            return 'not-regular'
        data = path.read_bytes()
        kept = without(data, provider, sid)
        if kept == data:
            return 'none'
        fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_BINARY', 0), 0o600)
        with open(fd, 'wb') as stream:
            stream.write(kept)
            stream.flush()
            os.fsync(stream.fileno())
        if os.name != 'nt':
            os.chmod(temp, stat.S_IMODE(before.st_mode))
        after = info(path)
        if after and (after.st_size, after.st_mtime_ns) == (before.st_size, before.st_mtime_ns):
            os.replace(temp, path)
            return 'removed'
        remove(temp, root)
    return 'changing'


def forget_prompts(base, provider, sid, root):
    """从所有会话共用的提示词历史里去掉这个会话的行，返回 (结果, 没做成时卡在哪个文件)，出错就抛出。

    root 是 base 应有的真实路径。锁和临时文件的名字是和别的删除工具的约定。"""
    # shortcut: 这把锁只挡别的删除，挡不住两家命令行自己的追加，覆盖那一瞬间追加的一行会丢；
    # 等它们提供锁或按会话删提示词的命令，就改用那个。
    path = base / 'history.jsonl'
    temp, lock = base / 'history.jsonl.erase.tmp', base / 'history.jsonl.erase.lock'
    check_place(base, root)
    if not info(path):
        return 'none', path
    if not regular(path):
        return 'not-regular', path
    fd = open_lock(lock)
    if fd is None:
        return 'not-regular', lock
    try:
        deadline = time.monotonic() + LOCK_WAIT
        while not try_lock(fd):
            if time.monotonic() >= deadline:
                return 'busy', lock
            time.sleep(LOCK_STEP)
        try:
            return rewrite(path, temp, provider, sid, root), path
        finally:
            try:
                remove(temp, root)
            finally:
                unlock(fd)
    finally:
        os.close(fd)


def find_projects(base, sid):
    """返回 (有这个会话的项目目录, 有没有别的会话以同样 8 位开头)。"""
    def others(entries):
        # 对话记录、同名目录、文件快照目录都算：别的会话可能只剩其中一样。
        return any(entry.startswith(sid[:8]) and not entry.startswith(sid) for entry in entries)
    found, collision = [], others(map(str.lower, names(base / 'file-history')))
    for name in names(base / 'projects'):
        folder = base / 'projects' / name
        entries = list(map(str.lower, names(folder)))
        if sid in entries or sid + '.jsonl' in entries:
            found.append(folder)
        collision = collision or others(entries)
    return found, collision


def private_items(base, provider, sid, projects, collision, children):
    """第一段：项名和它的路径，按处理顺序。"""
    if provider == 'codex':
        folder = base / 'shell_snapshots'
        return [('snapshots', [folder / name for name in names(folder) if name.lower().startswith(sid + '.')]),
                ('images', [path for name in [sid, *sorted(children)] for path in matching(base / 'generated_images', name)])]
    team = 'session-' + sid[:8]
    return [
        ('sidecar', [path for folder in projects for path in matching(folder, sid)]),
        ('file-history', matching(base / 'file-history', sid)),
        ('debug', matching(base / 'debug', sid + '.txt')),
        ('session-env', matching(base / 'session-env', sid)),
        # 后两个目录只用会话号的前 8 位命名，可能属于另一个会话。
        ('tasks', matching(base / 'tasks', sid) + ([] if collision else [
            *matching(base / 'tasks', team), *matching(base / 'teams', team)])),
    ]


def remove_all(paths, base, root, folder=False):
    """全部处理一遍，返回第一处失败的原因，都删掉了是 None。"""
    cause = None
    for path in paths:
        try:
            remove(path, root / path.parent.relative_to(base), folder)
        except Exception as error:
            cause = cause or describe(error, path)
    return cause


def response(**fields):
    return dict(dict(ok=False, done=[], failed=[], prompts='skipped', children=[], error=None, refused=None),
                **fields)


def erase(request, home, codex=None):
    """home 是用户主目录。codex 是运行 Codex 的命令前缀，缺省用 PATH 里找到的那个。"""
    provider, sid = request.get('provider'), request.get('id')
    dry = request.get('dry', False)
    # dry 写错类型时不能当成真的要删。
    if provider not in ('claude', 'codex') or not isinstance(sid, str) or not isinstance(dry, bool):
        return response(refused='invalid')
    # 两家都用小写会话号。不统一的话，在不分大小写的盘上能删到文件，却认不出它还开着。
    sid = sid.lower()
    if not UUID.fullmatch(sid):
        return response(refused='invalid')
    base, main = Path(home) / ('.' + provider), MAIN[provider]
    try:
        # 只解开家目录自己的链接，不跟着 .claude / .codex 走：这一级必须是真目录。
        root = Path(home).resolve() / base.name
        check_level(base)
        for name in FOLDERS[provider]:
            check_level(base / name)
        projects, collision = find_projects(base, sid) if provider == 'claude' else ([], False)
        for folder in projects:
            check_level(folder)
        if provider == 'codex':
            if codex is None:
                command = shutil.which('codex')
                codex = [command] if command else None
            code, output = run_codex(codex, ['delete', '--help'], base, HELP_TIMEOUT) if codex else (None, '')
            # 没有 delete 的旧版会打印总帮助，退出码也是 0。
            if code != 0 or '--force' not in output:
                raise Refused('no-codex')
        # 要赶在删除之前找子 agent：主记录删掉之后就没有线索了。这时认不出的 rollout 跳过。
        children = descendants(spawned(base)[0], sid) if provider == 'codex' else set()
        items = private_items(base, provider, sid, projects, collision, children)
        transcripts = [path for folder in projects for path in matching(folder, sid + '.jsonl')]
        # 放在预检最后：前面跑 --help 和扫 rollout 要几秒，这期间会话可能又被打开。
        if is_live(base, provider, sid, transcripts):
            raise Refused('live')
        if dry:
            # 主记录在不在只有 Codex 自己说得准，所以 thread 总是列出。
            present = [name for name, paths in items if any(map(info, paths))]
            if provider == 'codex' or any(map(info, transcripts)):
                present.append(main)
            history = base / 'history.jsonl'
            if regular(history):
                data = history.read_bytes()
                if without(data, provider, sid) != data:
                    present.append('prompts')
            return response(done=present)
    except Refused as reason:
        return response(refused=str(reason))
    except Exception as error:
        # 预检自己出错：什么都没删，也说不清属于哪种拒绝，记在主记录名下。
        return response(failed=[main], error=describe(error))

    out = response()
    for name, paths in items:
        cause = remove_all(paths, base, root, name not in FILE_ITEMS)
        out['failed' if cause else 'done'].append(name)
        out['error'] = out['error'] or cause
    if out['failed']:
        return out
    if provider == 'claude':
        out['error'] = remove_all(transcripts, base, root)
    else:
        try:
            out['error'], out['children'] = delete_thread(codex, base, sid, children)
        except Exception as error:
            out['error'] = describe(error)
    out['ok'] = not out['error']
    out['done' if out['ok'] else 'failed'].append(main)
    if out['ok']:
        try:
            out['prompts'], blocked = forget_prompts(base, provider, sid, root)
            if out['prompts'] not in ('removed', 'none'):
                out['error'] = one_line(f"{out['prompts']}: {str(blocked)!r}")
        except Exception as error:
            # 出错之后清理临时文件又出错时，要报的是最早那个。
            while error.__context__:
                error = error.__context__
            out['prompts'], out['error'] = 'error', describe(error)
        out['failed' if out['error'] else 'done'].append('prompts')
    return out


def parse_request(args):
    if len(args) == 1 and args[0].startswith('{'):
        return json.loads(args[0])
    if len(args) == 2 and not args[0].startswith('{'):
        return dict(provider=args[0], id=args[1])
    return {}


def main(args):
    try:
        request = parse_request(args)
    except (ValueError, RecursionError):
        request = {}
    try:
        return erase(request, Path.home())
    except Exception as error:
        return response(failed=[MAIN.get(str(request.get('provider')), 'transcript')], error=describe(error))


if __name__ == '__main__':
    answer = main(sys.argv[1:])
    # 路径里可能有终端编码表示不了的字，所以应答只用 ASCII。
    print(json.dumps(answer, allow_nan=False))
    if answer['error']:
        print(answer['error'], file=sys.stderr)
