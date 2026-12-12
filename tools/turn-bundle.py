"""Install the exact runtime from a trusted Git checkout, in a private cache."""
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile


def install(repo, revision, cache):
    if not re.fullmatch(r'[0-9a-f]{40}', revision):
        raise ValueError('full commit required')

    def git(*args):
        return subprocess.check_output(['git', '-C', repo, *args])

    if git('rev-parse', revision + '^{commit}').decode().strip() != revision:
        raise ValueError('commit mismatch')
    expected = {}
    for line in git('ls-tree', '-z', revision + ':tools').split(b'\0'):
        if not line:
            continue
        metadata, name = line.decode().split('\t')
        if not re.fullmatch(r'[\w.-]+\.(cjs|mjs|py)', name) or name.endswith('.test.mjs'):
            continue
        mode, kind, oid = metadata.split()
        if kind != 'blob' or mode not in ('100644', '100755'):
            raise ValueError('unexpected runtime entry')
        expected[name] = oid

    def valid(directory):
        if directory.is_symlink() or not directory.is_dir() or set(os.listdir(directory)) != set(expected):
            return False
        for name, oid in expected.items():
            p = directory / name
            if p.is_symlink() or not p.is_file():
                return False
            raw = p.read_bytes()
            if hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\0' + raw).hexdigest() != oid:
                return False
        return True

    cache.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (cache / 'install.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        for directory in sorted(cache.glob(revision + '-*')):
            if valid(directory):
                return {'codeDir': str(directory), 'installed': False, 'revision': revision}
        directory = Path(tempfile.mkdtemp(prefix=revision + '-', dir=cache))
        with tarfile.open(fileobj=io.BytesIO(git('archive', revision, 'tools'))) as tar:
            for name in expected:
                member = tar.getmember('tools/' + name)
                if not member.isfile():
                    raise ValueError('unexpected runtime member')
                (directory / name).write_bytes(tar.extractfile(member).read())
        if not valid(directory):
            raise ValueError('runtime integrity error')
        return {'codeDir': str(directory), 'installed': True, 'revision': revision}


if __name__ == '__main__':
    print(json.dumps(install(sys.argv[1], sys.argv[2], Path(sys.argv[3]).resolve())))
