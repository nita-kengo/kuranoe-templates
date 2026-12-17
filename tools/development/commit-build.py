"""Prepare an exact text-only change in a disposable Git index and object store."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile


def need(value):
    if not value:
        raise ValueError('invalid change')


def prepare(q):
    root = Path(q['checkout']).resolve(strict=True)
    paths, base = q['paths'], q['base']
    need(re.fullmatch('[a-f0-9]{40}', base) and isinstance(paths, list)
         and 1 <= len(paths) <= 60 and len(paths) == len(set(paths)))
    env = {k: os.environ[k] for k in ('PATH', 'HOME') if k in os.environ}
    env.update(GIT_NO_REPLACE_OBJECTS='1', GIT_NO_LAZY_FETCH='1', GIT_OPTIONAL_LOCKS='0')

    def git(*args, data=None):
        return subprocess.check_output(['git', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
                                        *args], input=data, cwd=root, env=env, stderr=subprocess.DEVNULL).decode().strip()

    need(Path(git('rev-parse', '--show-toplevel')).resolve() == root)
    old = git('rev-parse', base+'^{tree}')
    objects = git('rev-parse', '--path-format=absolute', '--git-path', 'objects')
    changes, size = [], 0
    with tempfile.TemporaryDirectory() as tmp:
        env.update(GIT_INDEX_FILE=tmp+'/index', GIT_OBJECT_DIRECTORY=tmp,
                   GIT_ALTERNATE_OBJECT_DIRECTORIES=objects)
        git('read-tree', base)
        for path in sorted(paths):
            need(re.fullmatch(r'[\w+@/-][\w+@./-]{0,399}', path)
                 and not any(not p or p.startswith('.') for p in path.split('/')))
            need(path.lower().endswith(('.kt','.kts','.java','.xml','.gradle','.py','.js','.ts','.tsx',
                 '.cjs','.mjs','.css','.html','.md','.cpp','.h','.cs','.rs','.dart','.swift','.go','.sql')))
            file = root/path
            need(file.resolve(strict=True) == file and file.is_file() and file.stat().st_size <= 400000)
            raw = file.read_bytes()
            size += len(raw)
            need(size <= 400000 and b'\0' not in raw)
            text = raw.decode('utf-8')
            need(not re.search(r'-----BEGIN [A-Z ]*PRIVATE KEY-----|gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[\w]{40,}|sk-[\w-]{32,}', text))
            entry = git('ls-tree', base, '--', path)
            mode = entry.split(' ', 1)[0] if entry else '100644'
            need(mode in ('100644', '100755'))
            oid = git('hash-object', '-w', '--stdin', data=raw)
            if entry and entry.split()[2] == oid:
                continue
            git('update-index', '--add', '--cacheinfo', mode, oid, path)
            changes.append(dict(path=path, type='blob', mode=mode, content=text))
        tree = git('write-tree')
        actual = git('diff-tree', '--no-commit-id', '-r', '--no-renames', '--name-only', '-z', old, tree)
        need(set(actual.rstrip('\0').split('\0') if actual else []) == {c['path'] for c in changes})
        return dict(tree=tree, old=old, changes=changes)


if __name__ == '__main__':
    try:
        print(json.dumps(prepare(json.load(sys.stdin)), ensure_ascii=False))
    except Exception:
        sys.exit('unconfirmed change')
