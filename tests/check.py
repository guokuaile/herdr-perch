"""Run the same install, host checks and regression tests on each desktop OS."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
os.chdir(root)
sys.path.insert(0, str(root))
from install import FILES, app_home, install

# Exercise the documented command, including the host checks, with no live config.
with tempfile.TemporaryDirectory() as tmp:
    home = Path(tmp) / 'Herdr 测试 & sample'
    env = dict(os.environ, HERDR_APP_HOME=str(home))
    command = [sys.executable, '-B', '-X', 'utf8', 'install.py']
    (home / 'layouts').mkdir(parents=True)
    for name in ('settings.json', 'keys.json', 'layouts/other.json'):
        (home / name).write_bytes(b'{}\n')
    conflict = home / FILES[-1]
    conflict.write_bytes(b'keep')
    failed = subprocess.run(command, env=env, capture_output=True)
    if not failed.returncode or b'Already installed' not in failed.stderr or conflict.read_bytes() != b'keep':
        raise AssertionError('Existing layout not protected')
    if any((home / name).exists() for name in FILES[:-1]):
        raise AssertionError('Partial install after a name conflict')
    conflict.unlink()
    # A non-directory parent makes the themes unwritable even for privileged CI users.
    (home / 'themes').write_bytes(b'untouched')
    try:
        install(home)
    except OSError:
        if any((home / item).exists() for item in FILES):
            raise AssertionError('Interrupted install left a partially published layout')
    else:
        raise AssertionError('Install should have failed')
    if (home / 'themes').read_bytes() != b'untouched':
        raise AssertionError('Existing unrelated file changed')
    (home / 'themes').unlink()
    subprocess.run(command, env=env, check=True)
    for name in FILES:
        if not (home / name).exists():
            raise AssertionError(name)
    for name in ('settings.json', 'keys.json', 'layouts/other.json'):
        if (home / name).read_bytes() != b'{}\n':
            raise AssertionError(name)
    for name in ('desk.py', 'wallpaper.py', 'erase.py', 'workspace-sprout.svg'):
        script = home / 'mods' / 'perch' / name
        if script.read_bytes() != (root / 'mods' / 'perch' / name).read_bytes():
            raise AssertionError(name)
    for name in ('monitor.js', 'monitor.py', 'monitor_reports.py', 'monitor_writes.py', 'session_state.py', 'session_helpers.py'):
        relative = Path('mods') / 'perch-tabs' / name
        if (home / relative).read_bytes() != (root / relative).read_bytes():
            raise AssertionError(name)
    print('Install, five native module checks and conflict protection passed.', flush=True)

tests = Path('tests')
env = dict(os.environ, HERDR_APP_HOME=str(app_home()))
for suite in [tests / 'verify.mjs', *sorted(tests.glob('test-*.cjs')), *sorted(tests.glob('test-*.mjs'))]:
    subprocess.run(['node', str(suite), str(root)], env=env, check=True)
subprocess.run([sys.executable, '-B', '-Es', '-X', 'utf8', 'tests/test-history.py', str(root)], check=True)
subprocess.run([sys.executable, '-B', '-Es', '-X', 'utf8', 'tests/test-erase.py', str(root)], check=True)
subprocess.run([sys.executable, '-IBS', '-X', 'utf8', 'tests/test-monitor.py', str(root)], check=True)
subprocess.run([sys.executable, '-B', '-Es', '-X', 'utf8', 'tests/test-session-state.py', str(root)], check=True)
subprocess.run([sys.executable, '-B', '-Es', '-X', 'utf8', 'tests/test-session-helpers.py', str(root)], check=True)
