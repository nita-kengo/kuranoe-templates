"""Install the exact runtime from a trusted Git checkout, in a private cache."""
import fcntl
import hashlib
import io
import tarfile
import shutil
import json
import os
from pathlib import Path
import re
import subprocess
import sys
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
        if name != 'PROJECT-RULES.md' and (not re.fullmatch(r'[\w.-]+\.(cjs|mjs|py)', name) or name.endswith(('.test.mjs', '.test.cjs'))):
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
        # Extract exactly the allowlisted files, without re-encoding text.
        raw = git('archive', revision + ':tools', '--', *expected)
        with tarfile.open(fileobj=io.BytesIO(raw)) as archive:
            for name in expected:
                member = archive.getmember(name)
                if not member.isfile():
                    raise ValueError('unexpected runtime member')
                with archive.extractfile(member) as src, (directory / name).open('xb') as dst:
                    shutil.copyfileobj(src, dst)
        if not valid(directory):
            raise ValueError('runtime integrity error')
        return {'codeDir': str(directory), 'installed': True, 'revision': revision}


def committed(repo, revision, paths):
    requests = ''.join(revision + ':' + path + '\n' for path in paths)
    source = io.BytesIO(subprocess.check_output(
        ['git', '-C', repo, 'cat-file', '--batch'], input=requests.encode(), stderr=subprocess.DEVNULL))
    values = []
    for path in paths:
        header = source.readline().split()
        if len(header) != 3 or header[1] != b'blob':
            raise ValueError('missing object ' + path)
        raw = source.read(int(header[2]))
        if source.read(1) != b'\n' or hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\0' + raw).hexdigest() != header[0].decode():
            raise ValueError('object mismatch')
        values.append((raw.decode(), hashlib.sha256(raw).hexdigest()))
    if source.read():
        raise ValueError('extra object')
    return values


def guides(repo, revision):
    name = 'tools/WORK-LEDGER.md'
    (src, digest), (manual, policy) = committed(repo, revision, [name, 'COMMON-DEVELOPMENT.md'])
    if '## 全体部門の方針' not in manual or 'DEV-048' not in manual:
        raise ValueError('missing policy')
    out = dict(source=name, digest=digest, policy=policy)
    sections = dict(common='本人指定 固定ID 版 ハッシュ 代理受領 凍結解除 承認代行 非公開 月別履歴 照会専用 上書き',
                    start='名乗る resume 未確定 交代届 初回連携 URL未確認 保存能力',
                    mail='原文 cursor 登録順 受領 commit 60秒 送信控え 再読 全宛先 返信全文 finish',
                    board='取締役会 受領済み 未解決 旧URL 一担当 事前通知 独立照合 syncDirectory',
                    recovery='未確定 操作ID 全宛先 版 ハッシュ 未保存分 応答喪失 再送 保留')
    if src.count('<!-- turn:') != len(sections) or src.count('<!-- /turn -->') != len(sections):
        raise ValueError('manual coverage')
    for key, terms in sections.items():
        marker = '<!-- turn:' + key + ' -->'
        if src.count(marker) != 1:
            raise ValueError('section mismatch')
        head, tail = src.split(marker)
        body, end, _ = tail.partition('<!-- /turn -->')
        if not end or '<!--' in body or not all(word in body for word in terms.split()):
            raise ValueError('incomplete safety coverage')
        line = head.count('\n') + 2
        out[key] = dict(lines=[line, line + len(body.strip().splitlines()) - 1], text=body.strip())
    return out


def entry(repo, online=False):
    """Generate code for the private host from committed blobs only."""
    def git(*args):
        return subprocess.check_output(['git', '-C', repo, *args])

    rev, main = git('rev-parse', 'FETCH_HEAD^{commit}', 'refs/remotes/origin/main^{commit}').decode().split()
    if not re.fullmatch('[a-f0-9]{40}', rev) or rev != main:
        raise ValueError('main commit required')
    (turn, _), (call, _), (flow, _), (chat, _), (tasks, _), (directory, _), (record, _), (policy, _), (engine, _), (model_assist, _) = committed(repo, rev, [
        'tools/turn.cjs', 'tools/turn-call.cjs', 'tools/handover-flow.cjs','tools/chat-post.cjs',
        'tools/task-origin.cjs', 'tools/directory-text.cjs', 'tools/record-input.cjs',
        'tools/workbench-policy.cjs', 'tools/workbench-engine.cjs', 'tools/model-assist.cjs'])
    print('((module)=>{const taskOrigin=((module)=>{', tasks, 'return module.exports})({});',
          'const directoryText=((module)=>{', directory, 'return module.exports})({});',
          'const recordInput=((module)=>{', record, 'return module.exports})({});',
          'const workbenchPolicy=((module)=>{', policy, 'return module.exports})({});',
          'let workbench; const loadWorkbench=()=>workbench??=((module)=>{', engine, 'return module.exports})({});',
          'let modelAssist; const loadModelAssist=()=>modelAssist??=((module)=>{', model_assist, 'return module.exports})({});',
          'const open=((module)=>{', turn, 'return module.exports})({});',
          'const flow=((module)=>{', flow, 'return module.exports})({});',
          'const chatPost=((module)=>{', chat, 'return module.exports})({});',
          call, 'return module.exports({tools,store,load,open,flow,chatPost,repo:',
          json.dumps(repo), ',revision:', json.dumps(rev), ',enforceMain:', json.dumps(online), '})})({})', sep='\n')


if __name__ == '__main__' and (len(sys.argv) == 2 or sys.argv[2:] == ['online']):
    entry(sys.argv[1], sys.argv[2:] == ['online'])
elif __name__ == '__main__':
    pkg = install(sys.argv[1], sys.argv[2], Path(sys.argv[3]).resolve())
    try:
        pkg['guides'] = guides(sys.argv[1], sys.argv[2])
    except (subprocess.CalledProcessError, ValueError):
        pkg['guides'] = None
    if sys.argv[4:] == ['sync']:
        guide = pkg.pop('guides')
        if not guide:
            raise ValueError('instructions unavailable')
        (_, rules), = committed(repo=sys.argv[1], revision=sys.argv[2], paths=['tools/PROJECT-RULES.md'])
        pkg['procedure'] = dict(schema=1, revision=pkg['revision'], ledgerSha256=guide['digest'],
                                commonSha256=guide['policy'], rulesSha256=rules,
                                applies='registered-manual', minimumEntry='work-start-online-v1',
                                changes='shared-changes.json')
        pkg['verified'] = True
        pkg['files'] = len(list(Path(pkg['codeDir']).iterdir()))
    if sys.argv[4:] == ['entry']:
        # Send the already validated modules in the same private response.
        modules = ['ledger-bridge.cjs', 'ledger-host.cjs', 'ledger-writer.cjs', 'ledger-alert-host.cjs']
        paths = [Path(pkg['codeDir']) / name for name in modules]
        if all(p.is_file() for p in paths):
            pkg['sources'] = [p.read_text(encoding='utf-8') for p in paths]
    print(json.dumps(pkg, ensure_ascii=False))
