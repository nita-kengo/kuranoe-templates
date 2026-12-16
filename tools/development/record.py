"""Summarize observed checks without copying source, job text or download URLs."""
import argparse
import hashlib
import json
from datetime import datetime, timezone
import math
from pathlib import Path
import re
import unicodedata


def require(condition):
    if not condition:
        raise ValueError('invalid evidence')


def number(x, minimum=0):
    require(type(x) is int and x >= minimum)
    return x


def digest(s):
    require(isinstance(s, str) and re.fullmatch(r'[a-f0-9]{64}', s))
    return s


def apk(row):
    rows = number(row['個別行'], 1)
    hashes = row['資料SHA-256']
    require(row['配布判定'] == '対象外' and 'registry' in hashes and
            set(hashes) <= {'base', 'registry', 'walk', 'melody', 'item'} and
            set(hashes) & {'walk', 'melody', 'item'})
    require(number(row['確認候補']) <= rows and number(row['個別APKハッシュ数'], 1) <= rows)
    return dict(rows=rows, distinct=row['個別APKハッシュ数'], candidates=row['確認候補'],
                inputs={k: digest(v) for k, v in hashes.items()})


def mock(row):
    results = row['exit']
    require(isinstance(results, list) and results and
            all(type(x) is int or x == 'timeout' for x in results))
    require(re.fullmatch(r'v\d+\.\d+\.\d+', row['node']))
    return dict(inputs=digest(row['sha256']), node=row['node'], tests=len(results),
                failed=sum(x != 0 for x in results), timeouts=results.count('timeout'),
                elapsed_ms=number(row['elapsed_ms']))


def expiry_counts(artifacts):
    """Count the observation from inspect, without re-evaluating it at save time."""
    counts = dict(unexpired=0, expired=0, unknown=0)
    for artifact in artifacts:
        flag = artifact.get('expired')
        # JSON integers (even 0 and 1) are not expiry observations.
        require(flag is None or type(flag) is bool)
        if flag is None:
            counts['unknown'] += 1
        elif flag is True:
            counts['expired'] += 1
        else:
            counts['unexpired'] += 1
    return counts


def actions(rows):
    require(isinstance(rows, list) and rows)
    result, ids = [], set()
    for row in rows:
        status = row['status']
        if status == 'unconfirmed':
            result.append({'status': status})
            continue
        require(status in {'checked', 'reference-received'})
        run = number(row['run'], 1)
        require(run not in ids)
        ids.add(run)
        jobs, artifacts = row['jobs'], row['artifacts']
        require(isinstance(jobs, list) and jobs and isinstance(artifacts, list))
        require(all(j['conclusion'] == 'success' for j in jobs))
        for group in (jobs, artifacts):
            require(len({number(x['id'], 1) for x in group}) == len(group))
        item = dict(status=status, run=run, jobs=len(jobs), artifacts=len(artifacts),
                    artifact_expiry=expiry_counts(artifacts))
        if status == 'reference-received':
            item['reference'] = number(row['artifactId'], 1)
            require(any(x['id'] == item['reference'] and x.get('expired') is False for x in artifacts))
        result.append(item)
    return result


def unique(pairs):
    require(len(dict(pairs)) == len(pairs))
    return dict(pairs)


def label(value):
    # Only short, single-line, reviewed labels. No URLs, log text or assignments.
    require(isinstance(value, str) and 0 < len(value) <= 100 and value == value.strip())
    require(not re.search(r'[:：@＝=\\<>]|//|[\r\n\u2028\u2029]', value) and
            not any(unicodedata.category(c).startswith('C') for c in value))
    require(not re.search(r'(^|\s)(/|\.\./|gh[pousr]_|github_pat_|sk-|bearer\s)', value, re.I))
    return value


def report(row):
    """Observations supplied by the owner, independent of automated checks."""
    require(isinstance(row, dict) and set(row) == {'対象版', '実測値', '成否', '未確認事項', '根拠'})
    label(row['対象版'])
    require(row['成否'] in ('成功', '失敗', '一部成功', '合格', '不合格', '未確認', '未実施', '中断'))
    values = row['実測値']
    require(isinstance(values, dict) and len(values) <= 24)
    for key, value in values.items():
        label(key)
        require(type(value) is int or type(value) is float and math.isfinite(value))
    for key in ('未確認事項', '根拠'):
        items = row[key]
        require(isinstance(items, list) and len(items) <= 16)
        require(len({label(x) for x in items}) == len(items))
    require(row['根拠'])
    if row['成否'] in ('未確認', '未実施', '中断'):
        require(row['未確認事項'])
    else:
        require(values)
    return row


def drafts(facts):
    """Neither a mail request nor a ledger operation. No recipients or state."""
    version, outcome = facts['対象版'], facts['成否']
    metrics = '、'.join(f'{k} {v}' for k, v in sorted(facts['実測値'].items())) or '未取得'
    unknown = '、'.join(facts['未確認事項']) or 'なし'
    evidence = '、'.join(facts['根拠'])
    summary = f'{version} の試験結果は「{outcome}」です。'
    details = f'実測値　{metrics}\n未確認事項　{unknown}'
    body = f'対象版　{version}\n成否　{outcome}\n{details}\n根拠　{evidence}'
    return {'送り状': {'件名': f'試験結果　{version}', '本文': body},
            '台帳': {'text': f'{summary}\n{details}', 'artifact': evidence},
            '代表向け報告': f'{summary}\n{details}\n根拠　{evidence}'}


def save(paths, out):
    handlers = {'apk': apk, 'mock': mock, 'actions': actions, 'report': report}
    checks = {}
    for key, path in paths.items():
        if path is None:
            continue
        data = Path(path).read_bytes()
        checks[key] = dict(source_sha256=hashlib.sha256(data).hexdigest(),
                           observed=handlers[key](json.loads(data, object_pairs_hook=unique)))
    require(checks)
    record = dict(schema=1, recorded_utc=datetime.now(timezone.utc).isoformat(), checks=checks,
                  outside_scope=['apk-signature', 'device', 'source-approval', 'distribution'])
    if 'report' in checks:
        record['drafts'] = drafts(checks['report']['observed'])
    payload = (json.dumps(record, ensure_ascii=False, sort_keys=True) + '\n').encode()
    out = Path(out)
    with out.open('xb') as stream:
        stream.write(payload)
    require(out.read_bytes() == payload)
    return {'saved': sorted(checks), 'sha256': hashlib.sha256(payload).hexdigest()}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ('apk', 'mock', 'actions', 'report'):
        parser.add_argument('--' + key)
    parser.add_argument('--out', required=True)
    args = vars(parser.parse_args())
    target = args.pop('out')
    try:
        print(json.dumps(save(args, target)))
    except (ValueError, KeyError, TypeError, OSError):
        parser.exit(1, 'Input or output not confirmed. Check format, paths and saved file.\n')
