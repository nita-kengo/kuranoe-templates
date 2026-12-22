"""Read local DEV-016 evidence. This inventory never authorizes a release."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import sys

YES, NO, UNKNOWN = '確認済み', '不足', '未確認'
# Observations must come from the existing checks for this exact artifact.
OBS = {
    'source': ('保存元と作成記録', '作成担当', '保存済みソース、ビルド条件と現物の対応を照合する'),
    'tests': ('対象版の試験', '試験担当', '必要な試験を完了し結果を照合する'),
    'signature': ('署名・版・経路', '配布担当', '実物の署名または真正性と版・経路を照合する'),
    'storage': ('復旧用保管先', '保管担当', '保管先の権限と保存結果を確認する'),
    'approval': ('権限者の承認記録', '審査担当', '自己承認を含む現行の承認記録を確認する'),
}


def require(ok):
    if not ok:
        raise ValueError('invalid evidence')


def unique(pairs):
    require(len(dict(pairs)) == len(pairs))
    return dict(pairs)


def read(path, *, stdin=False):
    if path is None:
        return None
    if stdin and path == Path('-'):
        payload = sys.stdin.buffer.read(8_388_609)
    else:
        require(path.is_file() and not path.is_symlink() and path.stat().st_size <= 8_388_608)
        payload = path.read_bytes()
    require(len(payload) <= 8_388_608)
    data = json.loads(payload, object_pairs_hook=unique)
    require(isinstance(data, dict))
    return data


def positive(n):
    return type(n) is int and n > 0


def text(s):
    return isinstance(s, str) and 0 < len(s) <= 128 and s == s.strip() and s.isprintable()


def key(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False)


def validate(t):
    # Same target fields as DEV-016 restore_target. Do not accept a partial match.
    fields = {'repository', 'repositoryId', 'storageGeneration', 'commit', 'tree',
              'artifactSha256', 'artifactSize'}
    require(set(t) in (fields, fields | {'apk'}))
    require(text(t['repository']) and all(positive(t[k]) for k in
            ('repositoryId', 'storageGeneration', 'artifactSize')))
    require(all(re.fullmatch('[a-f0-9]{40}', t[k]) for k in ('commit', 'tree')))
    require(re.fullmatch('[a-f0-9]{64}', t['artifactSha256']))
    if 'apk' in t:
        a = t['apk']
        require(set(a) == {'package', 'version', 'code', 'certificateSha256', 'route', 'channel'})
        require(text(a['package']) and text(a['version']) and positive(a['code']))
        require(a['route'] in ('direct', 'update', 'validation') and
                re.fullmatch('[a-z][a-z0-9-]{0,31}', a['channel']) and
                re.fullmatch('[a-f0-9]{64}', a['certificateSha256']))


def entries(data, field):
    if data is None:
        return []
    require(type(data['schema']) is int and data['schema'] == 1 and isinstance(data[field], list))
    return data[field]


def recovery(history, t):
    if history is None:
        return UNKNOWN
    hits = [r for r in entries(history, 'restored') if key(r['target']) == key(t)]
    if not hits:
        return NO
    if len(hits) != 1:
        return UNKNOWN
    r = hits[0]
    if 'readbackQuarter' in r:
        now = datetime.now(timezone.utc)
        quarter = r['readbackQuarter']
        if not re.fullmatch(r'[0-9]{4}-Q[1-4]', quarter) or quarter > f'{now.year}-Q{(now.month-1)//3+1}':
            return UNKNOWN
    if r.get('result') == 'restored' and isinstance(r.get('evidence'), str) and r['evidence'].strip():
        return YES
    return UNKNOWN


def android(t, policy, add):
    a = t['apk']
    p = None if policy is None else policy.get(a['package'])
    bound, allowed = UNKNOWN, UNKNOWN
    reason = '現行の登録と廃番・保留条件を確認する'
    if p is None and policy is not None:
        bound = NO
    if p is not None:
        bound = YES if key([p['repo'], p['id'], p.get('storageGeneration', 1)]) == key(
            [t['repository'], t['repositoryId'], t['storageGeneration']]) else NO
        require(type(p.get('hold', False)) is bool and
                type(p.get('deliveredThrough', 0)) is int and p.get('deliveredThrough', 0) >= 0)
        for field in ('retired', 'retiredCodes', 'holdCodes'):
            values = p.get(field, [])
            require(isinstance(values, list) and all((text if field == 'retired' else positive)(v)
                                                    for v in values))
        if (a['version'] in p.get('retired', []) or a['code'] in p.get('retiredCodes', [])
                or a['code'] <= p.get('deliveredThrough', 0)):
            allowed, reason = NO, '廃番・使用済みのため再利用せず、新しい版と番号で照合する'
        elif p.get('hold') or a['code'] in p.get('holdCodes', []):
            allowed, reason = NO, '保留中。所管の解除判断と現行の登録を確認する'
        elif bound == YES:
            allowed = YES
        if 'reviewOnly' in p:
            pin = {k: v for k, v in a.items() if k != 'package'}
            pin.update(commit=t['commit'], tree=t['tree'], apkSha256=t['artifactSha256'])
            add('審査対象の一致', YES if bound == YES and key(pin) == key(p['reviewOnly']) else NO,
                '審査担当', '指定済みの同一候補と照合する')
    add('登録と保管世代', bound, '保管担当', '対象の登録と現行の保管世代を照合する')
    add('廃番・保留制限の確認', allowed, '配布担当', reason)
    return bound


def record_status(record, t):
    """Compare a DEV-016 preparation draft or build receipt without trusting its approval."""
    if record is None:
        return UNKNOWN
    source = ('repository', 'repositoryId', 'commit', 'tree')
    if key([record[k] for k in source]) != key([t[k] for k in source]):
        return NO
    inputs = record['inputs']
    require(isinstance(inputs, dict) and
            set(inputs) == {'source', 'build', 'conditions', 'tests', 'testResult', 'restore'})
    for value in inputs.values():
        require(set(value) == {'path', 'sha256'} and isinstance(value['path'], str) and value['path']
                and re.fullmatch('[a-f0-9]{64}', value['sha256']))
    require(len({item['path'] for item in inputs.values()}) == len(inputs))
    proof = {k: t[k] for k in source}
    proof.update(schema=1, inputs=inputs, artifactSha256=t['artifactSha256'], artifactSize=t['artifactSize'])
    if 'artifactSize' in record:
        return YES if key(record) == key(proof) else NO
    if 'apk' not in t:
        return NO
    version = record['schema']
    require(type(version) is int and version in (1, 2))
    expected = {k: t[k] for k in source}
    expected.update(**t['apk'], schema=version, apkSha256=t['artifactSha256'], inputs=inputs)
    if version == 2 or t['storageGeneration'] != 1:
        expected['storageGeneration'] = t['storageGeneration']
    if version == 2:
        expected['sourceBuildSha256'] = hashlib.sha256(key(proof).encode()).hexdigest()
    return YES if key(record) == key(expected) else NO


def inspect(versions, policy=None, history=None, checks=None, artifact=None, record=None):
    requests = entries(versions, 'versions')
    require(requests and ((artifact is None and record is None) or len(requests) == 1))
    seen, output = set(), []
    if artifact is not None:
        require(artifact.is_file() and not artifact.is_symlink())
        hasher = hashlib.sha256()
        with artifact.open('rb') as stream:
            for chunk in iter(lambda: stream.read(1 << 20), b''):
                hasher.update(chunk)
    for request in requests:
        t = request['target']
        validate(t)
        owner, version = request['owner'], request['version']
        require(text(owner) and text(version) and key(t) not in seen)
        seen.add(key(t))
        require('apk' not in t or version == t['apk']['version'])
        rows = []

        def add(name, status, role, resume):
            rows.append(dict(condition=name, status=status, owner=role,
                             resume=None if status == YES else resume))

        facts = [r for r in entries(checks, 'checks') if key(r['target']) == key(t) and r['version'] == version]
        require(len(facts) <= 1)
        evidence = facts[0]['observations'] if facts else {}
        allowed = set(OBS) | {'incidentClear'}
        if 'apk' not in t:
            allowed.update(('binding', 'policy'))
        require(isinstance(evidence, dict) and set(evidence) <= allowed)

        def observation(name):
            if name not in evidence:
                return UNKNOWN
            item = evidence[name]
            require(type(item['passed']) is bool and text(item['reference']))
            return YES if item['passed'] else NO

        if 'apk' in t:
            bound = android(t, policy, add)
        else:
            bound = observation('binding')
            add('登録と保管世代', bound, '保管担当', '製品側の登録と保管世代を照合する')
            add('廃番・保留制限の確認', observation('policy'), '配布担当', '製品側の廃番・保留条件を確認する')
        result = recovery(history, t)
        if bound != YES:
            result = UNKNOWN
        if observation('incidentClear') == NO:
            result = NO
        add('初回復元実績', result, owner,
            '障害・方式変更後は再検査し、通常は同じ世代と成果物の既存の復元成功記録を照合する')
        add('既存記録の対象一致', record_status(record, t), '作成担当',
            '対象版の作成記録または審査用の候補記録を照合する')
        actual = UNKNOWN if artifact is None else (
            YES if artifact.stat().st_size == t['artifactSize'] and hasher.hexdigest() == t['artifactSha256'] else NO)
        add('現物のサイズとハッシュ', actual, '配布担当', '同一の配布候補を取得し実物を照合する')
        for name, (label, role, resume) in OBS.items():
            add(label, observation(name), role, resume)
        apk = t.get('apk', {})
        output.append(dict(owner=owner, version=version, product=apk.get('package', t['repository']),
                           code=apk.get('code'), target_sha256=hashlib.sha256(key(t).encode()).hexdigest(),
                           conditions=rows, counts={s: sum(r['status'] == s for r in rows) for s in (YES, NO, UNKNOWN)}))
    return dict(schema=1, distribution='対象外', versions=output)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('versions', 'policy', 'history', 'checks', 'artifact', 'record'):
        parser.add_argument('--' + arg, type=Path, required=arg == 'versions')
    args = vars(parser.parse_args())
    try:
        sources = {k: v if k == 'artifact' else read(v, stdin=k == 'versions') for k, v in args.items()}
        print(json.dumps(inspect(**sources), ensure_ascii=False))
    except (ValueError, TypeError, KeyError, AttributeError, OSError, OverflowError, RecursionError):
        sys.exit('資料の読取、書式または対象版を確認できません。配布判定は行いません。')
