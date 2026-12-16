"""Summarize observed checks without copying source, job text or download URLs."""
import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
import re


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


def save(paths, out):
    handlers = {'apk': apk, 'mock': mock, 'actions': actions}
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
    payload = (json.dumps(record, ensure_ascii=False, sort_keys=True) + '\n').encode()
    out = Path(out)
    with out.open('xb') as stream:
        stream.write(payload)
    require(out.read_bytes() == payload)
    return {'saved': sorted(checks), 'sha256': hashlib.sha256(payload).hexdigest()}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ('apk', 'mock', 'actions'):
        parser.add_argument('--' + key)
    parser.add_argument('--out', required=True)
    args = vars(parser.parse_args())
    target = args.pop('out')
    try:
        print(json.dumps(save(args, target)))
    except (ValueError, KeyError, TypeError, OSError):
        parser.exit(1, 'Input or output not confirmed. Check format, paths and saved file.\n')
