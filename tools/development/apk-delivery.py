"""Private worker. Only the approved Gateway handoff output may leave staging."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import urllib.request
import zipfile

LIMIT = 1024**3


def require(ok):
    if not ok:
        raise ValueError('unconfirmed')


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024**2), b''):
            h.update(chunk)
    return h.hexdigest()


def extract(archive, target, metadata, expected):
    require(archive.stat().st_size == metadata['size'] and
            'sha256:' + digest(archive) == metadata['digest'])
    with zipfile.ZipFile(archive) as z:
        entries = [e for e in z.infolist() if e.filename.lower().endswith('.apk')]
        require(len(entries) == 1)
        e = entries[0]
        require(0 < e.file_size <= LIMIT and not e.flag_bits & 1 and
                stat.S_IFMT(e.external_attr >> 16) in (0, stat.S_IFREG) and
                e.orig_filename == e.filename and '\\' not in e.filename and
                not {'', '.', '..'}.intersection(e.filename.split('/')))
        with z.open(e) as src, target.open('xb') as out:
            shutil.copyfileobj(src, out)
        require(target.stat().st_size == e.file_size and digest(target) == expected)


def prepare(x):
    d = Path(x['dir'])
    z = d/'build.zip'
    meta = x['metadata']
    require(0 < meta['size'] <= LIMIT and x['url'].startswith('https://'))
    with urllib.request.urlopen(x['url'], timeout=90) as src, z.open('xb') as dst:
        require(src.geturl().startswith('https://'))
        remaining = meta['size']
        while chunk := src.read(min(remaining + 1, 1024**2)):
            remaining -= len(chunk)
            require(remaining >= 0)
            dst.write(chunk)
    apk = d/'input.apk'
    a = x['approval']
    extract(z, apk, meta, a['apkSha256'])
    for key in ('source_gate.py', 'release_policy.json'):
        (d/key).write_bytes(x[key].encode('utf8'))
    out = d/x['name']
    result = subprocess.run([sys.executable, '-I', str(d/'source_gate.py'), 'handoff',
                             str(apk), a['package'], a['channel'], a['certificateSha256'],
                             a['route'], '--out', str(out)], capture_output=True, timeout=300, check=True)
    require(result.stdout.decode().strip() == 'VERIFIED '+a['commit']+' '+a['apkSha256']
            and out.is_file() and not out.is_symlink() and digest(out) == a['apkSha256'])


if __name__ == '__main__':
    try:
        os.umask(0o077)
        prepare(json.load(sys.stdin))
        print('verified')
    except Exception:
        sys.exit('APK handoff unconfirmed')
