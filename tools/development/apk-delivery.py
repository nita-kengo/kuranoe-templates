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


def cloud_handoff(x, apk, out):
    """Bind the official gate to verified connector bytes and SDK outputs."""
    import base64
    import importlib.util
    data = x['cloud']
    pins = data['pins']
    evidence = {k: base64.b64decode(v, validate=True) for k, v in data['ev'].items()}
    a = x['approval']
    repo, commit = a['repository'], a['commit']
    head = pins[repo]['head']
    expected = a['apkSha256']
    require(evidence['digest'].decode().strip() == digest(apk) == expected)
    require(evidence['headsha'].decode().strip() == head)
    path = apk.parent/'source_gate.py'
    require(digest(path) == '51aad225e8e518dc27fc0efaae9471ffbdc000a2019cbe5d1ad3dfc2eccea93a')
    spec = importlib.util.spec_from_file_location('official_gate', path)
    gate = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(gate)
    require(gate.parse(data['raw'].encode()) == a)
    proof = evidence['proof']
    lines = proof.splitlines()
    if lines and lines[0].startswith(b'V3.0 Signer:'):
        fields = [b'DN', b'SHA-256 digest', b'SHA-1 digest', b'MD5 digest']
        require(len(lines) == 4 and all(line.startswith(b'V3.0 Signer: certificate '+field+b': ')
                                        for line, field in zip(lines, fields)))
        proof = b''.join(b'Signer #1'+line[len(b'V3.0 Signer:'):] + b'\n' for line in lines)
    require(len([l for l in proof.splitlines() if b'certificate SHA-256 digest:' in l]) == 1)
    central = {gate.PATH+k: x[k].encode() for k in ('source_gate.py', 'release_policy.json')}
    central['direct-update/approved/'+expected+'-'+a['route']+'.json'] = data['raw'].encode()

    def api(name, suffix=''):
        meta = pins[name]
        if not suffix:
            return meta
        if suffix == '/git/ref/heads/main':
            return {'object': {'type': 'commit', 'sha': meta['head']}}
        require(name == gate.GATEWAY)
        for key, value in central.items():
            if suffix == '/contents/'+key+'?ref='+meta['head']:
                return dict(path=key, type='file', encoding='base64', content=base64.b64encode(value))
        raise ValueError('unsupported request')

    def selected(name, suffix, fields):
        require(name == repo)
        if suffix == '/git/commits/'+commit:
            return gate.parse(evidence['tree'])
        require(suffix == '/compare/'+commit+'...'+head+'?per_page=1')
        return gate.parse(evidence['ancestry'])

    def run(*args, **kwargs):
        if args[:-1] in (('apksigner', 'verify', '--print-certs'), ('aapt', 'dump', 'badging')):
            require(digest(Path(args[-1])) == expected)
            return proof if args[0] == 'apksigner' else evidence['package']
        for i, entry in enumerate(a['inputs'].values()):
            if args == ('gh','api','--hostname','github.com','-H','Accept: application/vnd.github.raw+json',
                        'repos/'+repo+'/contents/'+entry['path']+'?ref='+commit):
                return (apk.parent/('input-'+str(i))).read_bytes()
        raise ValueError('unsupported tool')

    gate.api, gate.selected, gate.run = api, selected, run
    sys.argv = [str(path),'handoff',str(apk),a['package'],a['channel'],a['certificateSha256'],
                a['route'],'--out',str(out)]
    import contextlib
    import io
    with contextlib.redirect_stdout(io.StringIO()) as buf:
        require(gate.main() == 0)
    require(buf.getvalue().strip() == 'VERIFIED '+commit+' '+expected)
    require(out.is_file() and not out.is_symlink() and digest(out) == expected)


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
    if x.get("cloud"):
        return cloud_handoff(x, apk, out)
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
