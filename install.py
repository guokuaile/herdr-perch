"""Install the public layout into an existing Herdr home without replacing files."""
from contextlib import ExitStack
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
MODS = ('perch', 'perch-agents', 'perch-finder', 'perch-review', 'perch-tabs')
FILES = ['mods/' + name for name in MODS] + [
    'themes/perch-day.json', 'themes/perch-night.json', 'layouts/perch.json',
]


def app_home():
    config = os.environ.get('XDG_CONFIG_HOME') or Path.home() / '.config'
    return Path(os.environ.get('HERDR_APP_HOME') or Path(config) / 'herdr-app')


def install(dest):
    if not (dest / 'layouts').is_dir():
        raise FileNotFoundError(f'Open Herdr once before installing in {dest}')
    for name in FILES:
        source, target = ROOT / name, dest / name
        if not source.exists():
            raise FileNotFoundError(source)
        if target.exists() or target.is_symlink():
            raise FileExistsError(f'Already installed or conflicting file: {target}')
    # Native checks may write declarations. Run them before touching any live files.
    with tempfile.TemporaryDirectory(prefix='perch-check-') as tmp:
        for name in MODS:
            folder = Path(tmp) / 'mods' / name
            shutil.copytree(ROOT / 'mods' / name, folder)
        for name in MODS:
            subprocess.run(['herdr-app', 'check', str(Path(tmp) / 'mods' / name)],
                           env=dict(os.environ, HERDR_APP_HOME=tmp), check=True)
    # Publish the layout last. Roll back only entries created by this invocation.
    with ExitStack() as rollback:
        def copy(source, target):
            if source.is_symlink():
                raise ValueError(f'Unexpected symlink: {source}')
            if source.is_dir():
                target.mkdir()
                rollback.callback(target.rmdir)
                for child in source.iterdir():
                    if child.name != '__pycache__' and child.suffix != '.pyc':
                        copy(child, target / child.name)
            else:
                with source.open('rb') as src, target.open('xb') as dst:
                    rollback.callback(target.unlink)
                    shutil.copyfileobj(src, dst)

        for name in FILES:
            target = dest / name
            if not target.parent.exists():
                target.parent.mkdir()
                rollback.callback(target.parent.rmdir)
            copy(ROOT / name, target)
        rollback.pop_all()


if __name__ == '__main__':
    try:
        install(app_home())
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        raise SystemExit(f'Perch installation stopped: {error}') from error
    print('Perch installed. Select Perch in Herdr or use the layout switcher.')
