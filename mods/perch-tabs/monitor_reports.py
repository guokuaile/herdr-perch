"""Bounded local Surefire, Failsafe and Gradle JUnit report reader."""
import hashlib
import os
from pathlib import Path
import re
import time
from xml.etree import ElementTree as ET

SKIP = {'.git', '.gradle', 'node_modules', 'vendor', 'src', 'dist', 'out', '.venv'}
MAX_AGE = 1800


def child(base, *parts):
    """Only descend into physical children of this directory, including on Windows."""
    p = base
    for part in parts:
        p = p / part
        if p.is_symlink() or not p.exists() or p.resolve() != p:
            return None
    return p


def preview(module, case, error):
    name = case.get('classname', '').split('$')[0]
    simple = name.split('.')[-1]
    if not re.fullmatch(r'[\w]+(?:\.[\w]+)*', name):
        return {}
    match = re.search(r'\(' + re.escape(simple) + r'\.(java|kt):(\d{1,7})\)', (error.text or '')[:30000])
    if not match:
        return {}
    ext, line = match[1], int(match[2])
    file = simple + '.' + ext
    data = dict(file=file, line=line)
    path = child(module, 'src', 'test', 'java' if ext == 'java' else 'kotlin', *name.split('.')[:-1], file)
    if path and path.is_file() and path.stat().st_size <= 512 * 1024:
        lines = path.read_bytes()[:512*1024].decode('utf8', 'replace').splitlines()
        if 1 <= line <= len(lines):
            data['source'] = [[i+1, lines[i][:180]] for i in range(max(line-3, 0), min(line+2, len(lines)))]
    return data


def parse_report(path, module, detail):
    if path.stat().st_size > 4 * 1024 * 1024:
        raise ValueError('large report')
    with path.open('rb') as stream:
        raw = stream.read(4 * 1024 * 1024 + 1)
    if len(raw) > 4 * 1024 * 1024 or b'\0' in raw or b'<!DOCTYPE' in raw or b'<!ENTITY' in raw:
        raise ValueError('unsupported XML')
    doc = ET.fromstring(raw)
    if doc.tag not in ('testsuite', 'testsuites'):
        raise ValueError('not JUnit')
    passed = failed = skipped = 0
    examples = []
    for case in doc.iter('testcase'):
        err = case.find('failure')
        if err is None:
            err = case.find('error')
        if err is not None:
            failed += 1
            if detail and len(examples) < 30:
                msg = (err.get('message') or err.text or 'Failure').strip().split('\n')[0][:270]
                info = preview(module, case, err)
                examples.append(dict(name=case.get('name', '?')[:130], message=msg, **info))
        elif case.find('skipped') is not None:
            skipped += 1
        else:
            passed += 1
    return passed, failed, skipped, examples


def discover(root, cutoff, limits, warnings):
    # Bounded breadth-first walk. Never recurse into build outputs or arbitrary symlinks.
    queue = [(root, 0)]
    while queue:
        base, depth = queue.pop(0)
        if limits['dirs'] <= 0 or limits['entries'] <= 0 or time.monotonic() > limits['until']:
            warnings.add('目录较多，仅展示部分测试')
            return
        limits['dirs'] -= 1
        for folder in [('target','surefire-reports'), ('target','failsafe-reports'), ('build','test-results','test')]:
            results = child(base, *folder)
            if not results or not results.is_dir():
                continue
            with os.scandir(results) as entries:
                for entry in entries:
                    limits['entries'] -= 1
                    if limits['entries'] <= 0:
                        warnings.add('报告较多，仅展示部分测试')
                        return
                    if not entry.name.startswith('TEST-') or not entry.name.endswith('.xml') or not entry.is_file(follow_symlinks=False):
                        continue
                    stamp = entry.stat().st_mtime
                    if cutoff <= stamp <= limits['now'] + 1:
                        yield Path(entry.path), base, stamp
        if depth >= 4 or not any((base/n).is_file() for n in ('pom.xml','settings.gradle','settings.gradle.kts','build.gradle','build.gradle.kts')):
            continue
        with os.scandir(base) as entries:
            for entry in entries:
                limits['entries'] -= 1
                if limits['entries'] <= 0:
                    warnings.add('目录较多，仅展示部分测试')
                    return
                if entry.name.startswith('.') or entry.name in SKIP or entry.name in ('target','build'):
                    continue
                if entry.is_dir(follow_symlinks=False):
                    if len(queue) >= 160:
                        warnings.add('模块较多，仅展示部分测试')
                        break
                    d = Path(entry.path)
                    if d.resolve() == d and not (d/'.git').exists() and any((d/n).exists() for n in ('pom.xml','build.gradle','build.gradle.kts','target','build')):
                        queue.append((d,depth+1))


def collect(groups, now, detail, warnings):
    # A fork and its Maven parent can see the same XML. Assign it only once, to
    # the nearest active build root. Ambiguous owners never get a guessed link.
    limits = dict(dirs=720, entries=48000, until=time.monotonic()+1.7, now=now)
    jobs, seen = [], set()
    for root, owners in sorted(groups.items(), key=lambda pair:(not any(o.get('start') for o in pair[1]),-len(pair[0].parts))):
        if len(jobs) >= 36:
            warnings.add('构建目录较多，仅展示部分测试')
            break
        if root == Path.home() or not root.name:
            continue
        starts = [o['start'] for o in owners if o.get('start')]
        cutoff = min(starts)-1 if starts else now-MAX_AGE
        refs = {o['address'] for o in owners if bool(o.get('start')) == bool(starts)}
        job = dict(id=hashlib.sha256(str(root).encode()).hexdigest()[:16], name=root.name, address=next(iter(refs)) if starts and len(refs)==1 else None,
                   running=bool(starts), start=min(starts,default=None), passed=0, failed=0, skipped=0, errors=[], updated=0)
        if len(starts)>1:
            warnings.add('同目录并行构建按报告合并')
        try:
            for file, module, stamp in discover(root,cutoff,limits,warnings):
                if file in seen:
                    continue
                seen.add(file)
                if len(seen)>500 or time.monotonic()>limits['until']:
                    warnings.add('报告较多，仅展示部分测试')
                    break
                try:
                    good, bad, skip, errors = parse_report(file,module,detail and len(job['errors'])<30)
                except (OSError,ET.ParseError,ValueError,LookupError):
                    warnings.add('部分测试报告未写完或无法解析')
                    continue
                job['updated'] = max(job['updated'],stamp)
                job['passed'] += good
                job['failed'] += bad
                job['skipped'] += skip
                job['errors'].extend(errors[:30-len(job['errors'])])
        except (OSError,RuntimeError):
            warnings.add('部分测试目录不可读')
        if starts or job['updated']:
            jobs.append(job)
    return sorted(jobs,key=lambda j:(not j['running'],not j['failed'],-j['updated'],j['name']))
