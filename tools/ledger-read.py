"""Verify a native read group locally. Only the official helper handles transfers."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import stat
import subprocess
import sys

observe = runpy.run_path(str(Path(__file__).with_name('ledger-alert.py')))['observe']


def need(test):
    if not test:
        raise ValueError('unverified file')


def stamp(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_nlink)


@contextmanager
def opened(path, size):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        need(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
        need(size is None or (type(size) is int and info.st_size == size))
        yield fd
        need(stamp(info) == stamp(os.fstat(fd)) == stamp(os.lstat(path)))
    finally:
        os.close(fd)


def inspect_one(row, helper, base):
    identity, t = row
    target = base / t['file_name']
    path = str(target)
    version, size = t['current_version_number'], t.get('size_bytes')
    need(identity == t['library_file_id'] and type(version) is int and version >= 0)
    expected = {'id': identity.encode(), 'version': str(version).encode()}
    local = t.get('workspace_path') is not None
    if local:
        need(path == t['workspace_path'])
        with opened(path, size) as fd:
            before = observe(fd, expected)
            need(all(before[k] in ('match', 'missing') for k in expected))
    else:
        need(helper and not os.path.lexists(path))
    result = {}
    if helper:
        mode = 'apply-xattrs' if local else 'materialize'
        done = subprocess.run([sys.executable, helper, mode, path], input=json.dumps(t).encode(),
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True)
        need(done.stdout.decode().strip() == path)
        with opened(path, size) as fd:
            result['transfer'] = observe(fd, expected)
    with opened(path, size) as fd:
        checks = observe(fd, expected)
        result['check'] = checks
        if any(checks[k] != 'match' for k in expected):
            return result
        h = hashlib.sha256()
        for piece in iter(lambda: os.read(fd, 262144), b''):
            h.update(piece)
        need(os.getxattr(fd, 'user.library-file-id') == expected['id'])
        need(os.getxattr(fd, 'user.library-file-version') == expected['version'])
        result['sha256'] = h.hexdigest()
    return result


def main():
    base, helper, rows = json.load(sys.stdin)
    base = Path(base)
    need(base.is_absolute() and base.is_dir() and not base.is_symlink())
    need(helper is None or os.path.isabs(helper))
    need(0 < len(rows) <= 20 and len(set(i for i, t in rows)) == len(rows))
    need(len(set(t['file_name'] for i, t in rows)) == len(rows))
    for _, t in rows:
        need(re.fullmatch(r'Kuranoe-(?:Organization-Tree\.md|Organization-Repositories-[a-f0-9]{12}\.json|Work-(?:Index\.json|Seq-[a-f0-9]{12}-(?:[0-9]|1[0-5])\.json|[a-f0-9]{16}\.sqlite))', t['file_name']))
    with ThreadPoolExecutor(max_workers=min(4, len(rows))) as pool:
        results = list(pool.map(lambda row: inspect_one(row, helper, base), rows))
    print(json.dumps(results, separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        sys.exit('native transfer check failed')
