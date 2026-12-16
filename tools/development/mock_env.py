"""Run reviewed offline Node mocks on a private copy, without app-specific checks.

This is not a sandbox or a network firewall. Review the selected files first.
Do not pass credentials, real user fixtures or tests that contact other systems.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import shutil
import subprocess
import tempfile
import time


def snapshot(root, inputs, tests):
    root = Path(root).resolve(strict=True)
    data = {}
    for name in [*inputs, *tests]:
        path = Path(name)
        if (not name or path.is_absolute() or name != path.as_posix()
                or '\\' in name or ':' in name or name in data
                or path.suffix not in ('.js', '.cjs', '.mjs')
                or any(p.startswith(('.', '-')) for p in path.parts)):
            raise ValueError('invalid or duplicate relative JS path')
        source = root
        for part in path.parts:
            source = source / part
            if source.is_symlink():
                raise ValueError('symlink')
        if not source.is_file() or source.resolve().relative_to(root) != path:
            raise ValueError('invalid input file')
        data[name] = source.read_bytes()
    return data


def run(root, tests, inputs=(), timeout=30):
    """Always run every listed test. Exit status is not a device or release verdict."""
    started = time.perf_counter()
    tests, inputs = list(tests), list(inputs)
    if not tests or not math.isfinite(timeout) or not 0 < timeout <= 600:
        raise ValueError('missing test or invalid timeout')
    files = snapshot(root, inputs, tests)
    manifest = {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}
    digest = hashlib.sha256(json.dumps([tests, manifest], sort_keys=True).encode()).hexdigest()
    node = shutil.which('node')
    if not node:
        raise FileNotFoundError('Node.js required')
    node = str(Path(node).resolve(strict=True))
    results = []
    with tempfile.TemporaryDirectory(prefix='mock-') as tmp:
        folder = Path(tmp).resolve()
        for name, data in files.items():
            target = folder / name
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with target.open('xb') as out:
                out.write(data)
            target.chmod(0o400)
            if target.read_bytes() != data:
                raise OSError('file verification failed')
        # No inherited tokens, NODE_OPTIONS, shell, stdin or persisted test output.
        options = dict(cwd=folder, env={'HOME': str(folder), 'TMPDIR': str(folder),
                                       'TZ': 'Asia/Tokyo', 'LANG': 'C.UTF-8'},
                       stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        version = subprocess.check_output([node, '--version'], timeout=5, **options).decode().strip()
        major, minor = map(int, version.removeprefix('v').split('.')[:2])
        if (major, minor) < (22, 12):
            raise ValueError('Node.js 22.12+ required')
        permission = '--experimental-permission' if (major, minor) == (22, 12) else '--permission'
        cmd = [node, permission, '--allow-fs-read=' + str(folder),
               '--unhandled-rejections=strict']
        subprocess.run([*cmd, '-e', ''], timeout=5, check=True, stdout=subprocess.DEVNULL, **options)
        for name in tests:
            try:
                result = subprocess.run([*cmd, '--', name], timeout=timeout,
                                        stdout=subprocess.DEVNULL, **options)
                results.append(result.returncode)
            except subprocess.TimeoutExpired:
                results.append('timeout')
    return {'node': version, 'files': len(files), 'sha256': digest, 'exit': results,
            'elapsed_ms': round((time.perf_counter() - started) * 1000)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', required=True)
    parser.add_argument('--input', action='append', default=[], help='support JS file (repeatable)')
    parser.add_argument('--timeout', type=float, default=30, help='seconds per test')
    parser.add_argument('tests', nargs='+')
    args = parser.parse_args()
    try:
        result = run(args.root, args.tests, args.input, args.timeout)
    except (OSError, ValueError, subprocess.SubprocessError):
        print('{"error":"check JS paths, permissions, timeout and Node version"}')
        return 2
    print(json.dumps(result, separators=(',', ':')))
    return int(any(result['exit']))


if __name__ == '__main__':
    raise SystemExit(main())
