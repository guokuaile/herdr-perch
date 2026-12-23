"""Manual contract check: run the real Codex CLI through erase.py against a temporary home.

Usage: python3 -B -X utf8 tests/manual/check-codex-delete.py [path/to/erase.py]
Exit codes: 0 all checks hold, 1 a check failed, 2 skipped (no Codex or no usable sample).
The real ~/.codex is only read. No model is called.
"""
from contextlib import closing
import importlib.util
import json
import os
from pathlib import Path
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
REAL = Path.home() / '.codex'
STATE, PAGES = 'state_5.sqlite', 'thread_history_1.sqlite'
TOPS = ('sessions', 'archived_sessions')
UNRELATED = '00000000-0000-4000-8000-000000000000'
failures = 0


def skip(reason):
    print('SKIP ' + reason)
    sys.exit(2)


def check(label, holds, seen=''):
    global failures
    failures += not holds
    print(('OK   ' if holds else 'FAIL ') + label + ('' if holds else f'（实际：{seen}）'))


def read_only(path):
    return closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=5))


def files(base, *tops):
    return [Path(folder, name) for top in tops for folder, _, names in os.walk(base / top) for name in names]


def prompt_lines(base, sid):
    """这个会话号的提示词行数。文件不在算 0。"""
    count = 0
    path = base / 'history.jsonl'
    for line in path.read_bytes().splitlines() if path.is_file() else []:
        try:
            count += json.loads(line).get('session_id') == sid
        except (ValueError, AttributeError):
            continue
    return count


def find_sample():
    """最小的一对：主会话只派出一个子线程，子线程没有再派出，两份 rollout 和分页历史都在。"""
    for name in (STATE, PAGES):
        if not (REAL / name).is_file():
            skip(f'没有 {name}')
    with read_only(REAL / STATE) as db:
        rows = db.execute(
            "SELECT p.id, p.rollout_path, c.id, c.rollout_path FROM thread_spawn_edges e "
            "JOIN threads p ON p.id = e.parent_thread_id JOIN threads c ON c.id = e.child_thread_id "
            "WHERE p.source = 'cli' "
            "AND (SELECT count(*) FROM thread_spawn_edges WHERE parent_thread_id = p.id) = 1 "
            "AND NOT EXISTS (SELECT 1 FROM thread_spawn_edges WHERE parent_thread_id = c.id)").fetchall()
    sized = []
    for parent, parent_file, child, child_file in rows:
        paths = Path(parent_file), Path(child_file)
        if all(path.is_file() and REAL in path.parents for path in paths):
            sized.append((sum(path.stat().st_size for path in paths), parent, child, paths))
    with read_only(REAL / PAGES) as db:
        for _, parent, child, paths in sorted(sized):
            if db.execute('SELECT 1 FROM thread_items WHERE thread_id IN (?, ?) LIMIT 1', (parent, child)).fetchone():
                return parent, child, paths
    skip('没有可用的样本：带一个子线程、rollout 与分页历史都在的会话')


def fresh_id(sid, taken):
    while True:
        new = sid[:-4] + secrets.token_hex(2)
        if new != sid and not any(new in name for name in taken):
            return new


def copy_pages(target, ids):
    with read_only(REAL / PAGES) as old, closing(sqlite3.connect(target)) as new:
        # 触发器和索引依赖表，先建表。
        for sql, in old.execute("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' "
                                "ESCAPE '\\' ORDER BY type <> 'table'"):
            new.execute(sql)

        def copy(table, rows):
            for row in rows:
                new.execute(f"INSERT INTO {table} VALUES ({','.join('?' * len(row))})", row)
        copy('_sqlx_migrations', old.execute('SELECT * FROM _sqlx_migrations'))
        for table in ('thread_turns', 'thread_items', 'thread_history_projection_state'):
            rows = old.execute(f'SELECT * FROM {table} WHERE thread_id IN (?, ?)', tuple(ids))
            at = [column[0] for column in rows.description].index('thread_id')
            copy(table, (row[:at] + (ids[row[at]],) + row[at + 1:] for row in rows))
        new.commit()


def build(base, ids, paths):
    for path in paths:
        name, data = path.relative_to(REAL).as_posix(), path.read_bytes()
        for old, new in ids.items():
            name, data = name.replace(old, new), data.replace(old.encode(), new.encode())
        target = base / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        # 刚写过的 rollout 会被当成还开着的会话。
        when = time.time() - 3600
        os.utime(target, (when, when))
    copy_pages(base / PAGES, ids)
    parent = next(iter(ids.values()))
    (base / 'history.jsonl').write_text(''.join(
        json.dumps(dict(session_id=sid, ts=1, text='contract check')) + '\n' for sid in (parent, UNRELATED)))
    (base / 'shell_snapshots').mkdir()
    (base / 'shell_snapshots' / (parent + '.1.sh')).write_text('# contract check\n')
    for sid in ids.values():
        folder = base / 'generated_images' / sid
        folder.mkdir(parents=True)
        (folder / 'ig_1.png').write_bytes(b'contract check')


def counts(base, parent, child):
    def rows(name, where, args):
        try:
            with read_only(base / name) as db:
                return db.execute('SELECT count(*) FROM ' + where, args).fetchone()[0]
        except sqlite3.Error as error:
            # 读不了不能当成 0，否则删除之后的检查会误报通过。
            return str(error)
    return {
        'rollout 文件': sum(parent in path.name or child in path.name for path in files(base, *TOPS)),
        '线程行': rows(STATE, 'threads WHERE id IN (?, ?)', (parent, child)),
        '派生关系': rows(STATE, 'thread_spawn_edges WHERE parent_thread_id = ?', (parent,)),
        '分页历史行': rows(PAGES, 'thread_items WHERE thread_id IN (?, ?)', (parent, child)),
        '主会话的提示词行': prompt_lines(base, parent),
        '快照': sum(path.name.startswith(parent + '.') for path in files(base, 'shell_snapshots')),
        '图片目录（主会话与子线程）': sum(os.path.lexists(base / 'generated_images' / sid) for sid in (parent, child)),
    }


def main():
    script = Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / 'mods/perch/erase.py').resolve()
    spec = importlib.util.spec_from_file_location('erase', script)
    erase = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(erase)
    codex = shutil.which('codex')
    if not codex:
        skip('PATH 里没有 codex')
    # Codex 的库位置可以单独指定，继承下来就会写到临时目录之外。
    os.environ.pop('CODEX_SQLITE_HOME', None)
    old_parent, old_child, paths = find_sample()
    taken = [path.name for path in files(REAL, *TOPS, 'shell_snapshots')]
    parent, child = fresh_id(old_parent, taken), fresh_id(old_child, taken)

    with tempfile.TemporaryDirectory() as folder:
        home = Path(folder).resolve()
        base = home / '.codex'
        base.mkdir()
        build(base, {old_parent: parent, old_child: child}, paths)

        def probe():
            done = subprocess.run([codex, 'delete', parent], env=dict(os.environ, CODEX_HOME=str(base)),
                                  stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60)
            return done.stdout.decode('utf-8', 'replace').strip()

        def run():
            return erase.erase(dict(provider='codex', id=parent), home)

        said = probe()
        check('删除前探测：cannot confirm', 'cannot confirm' in said, said)
        before = counts(base, parent, child)
        for (name, seen), want in zip(before.items(), (2, 2, 1, None, 1, 1, 2)):
            holds = seen == want if want else isinstance(seen, int) and seen > 0
            check(f'删除前 {name} {want or "> 0"}', holds, seen)
        if failures:
            print('样本不成立')
            return 1

        first = run()
        check('第一遍 ok 为真，prompts 为 removed', first['ok'] is True and first['prompts'] == 'removed', first)
        for name, seen in counts(base, parent, child).items():
            check(f'删除后 {name} 0', seen == 0, seen)
        kept = prompt_lines(base, UNRELATED)
        check('别的会话的提示词行还在', kept == 1, kept)
        said = probe()
        check('删除后探测：No active or archived session found', 'No active or archived session found' in said, said)
        second = run()
        check('第二遍 ok 为真，prompts 为 none', second['ok'] is True and second['prompts'] == 'none', second)

    lines = prompt_lines(REAL, old_child)
    check('样本的子线程没有提示词行', lines == 0, lines)
    snapshots = sum(old_child in path.name for path in files(REAL, 'shell_snapshots'))
    check('样本的子线程没有快照', snapshots == 0, snapshots)
    print(f'{failures} 项不符' if failures else '全部符合')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
