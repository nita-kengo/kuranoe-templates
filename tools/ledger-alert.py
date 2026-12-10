"""DEV-048. Local incident signals only. No writes to ledgers, delivery, or receipt."""
import argparse
import hashlib
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

PREFIX = 'Kuranoe-Ledger-Alert-'
JST = timezone(timedelta(hours=9))
REASONS = ('runtime', 'busy', 'version', 'unavailable', 'unconfirmed')
STEPS = ('check', 'reserve', 'ledger', 'finish', 'tree', 'fetch_index', 'fetch_tree', 'fetch_ledger', 'transfer', 'readback')
# Read just the data declaration. Never execute JS or import from the work area.
src = Path(__file__).with_name('thread-inbox.mjs').read_text(encoding='utf-8')
OWNERS = set(json.JSONDecoder().raw_decode(src.split('export const aliases = ', 1)[1])[0]) - {'ThreadDeck'}


def encode(data):
    return (json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(',', ':'))+'\n').encode()


def signal(owner, reason, step, at):
    if owner not in OWNERS or reason not in REASONS or step not in STEPS:
        raise ValueError()
    when = datetime.fromisoformat(at)
    if when.utcoffset() != timedelta(hours=9) or at != when.isoformat(timespec='minutes'):
        raise ValueError()
    data = dict(schema=1, owner=owner, reason=reason, step=step, at=at, kind='incident-only')
    key = hashlib.sha256(encode(data)).hexdigest()[:24]
    return PREFIX+key+'.json', encode(data)


def create(args):
    at = args.at or datetime.now(JST).isoformat(timespec='minutes')
    name, content = signal(args.owner, args.reason, args.step, at)
    dest = Path(args.directory) / name
    with os.fdopen(os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as out:
        out.write(content)
    if dest.read_bytes() != content:
        raise ValueError()
    print(json.dumps(dict(local=name, at=at, sent=False), ensure_ascii=False))


def wake(args):
    # Pair a freshly downloaded, verified signal with the fixed private route.
    # No message body, timestamp or identifier is ever copied into a comment.
    path, config = Path(args.file), Path(args.route)
    if any(p.is_symlink() or not p.is_file() or p.stat().st_size > 2048 for p in (path, config)):
        raise ValueError()
    raw = path.read_bytes()
    data = json.loads(raw)
    name, expected = signal(args.owner, data['reason'], data['step'], data['at'])
    route = config.read_bytes()
    if (path.name != name or raw != expected or
            hashlib.sha256(route).hexdigest() != '61663d6dea73235d39952444d84e72facde67643a095bb2ee7d2c9e46b9caa38'):
        raise ValueError()
    print(json.dumps(dict(**json.loads(route), comment='Kuranoe check v1')))


def reviewed(root):
    # Only a checked lead snapshot, never self-declared status in an alert.
    import sqlite3
    from contextlib import closing
    folder = Path(root)
    idx = json.loads((folder/'Kuranoe-Work-Index.json').read_bytes())
    if idx.get('operation') or idx['mode'] != 'direct' or not idx['cutover']['at']:
        raise ValueError()
    row, = [d for d in idx['departments'] if d['name']=='開発統括']
    owner = row['name']
    stem = hashlib.sha256(owner.encode()).hexdigest()[:16]
    file = folder / ('Kuranoe-Work-'+stem+'.sqlite')
    if file.name != row['file'] or file.is_symlink() or hashlib.sha256(file.read_bytes()).hexdigest()!=row['sha256']:
        raise ValueError()
    done = set()
    with closing(sqlite3.connect(file.resolve().as_uri()+'?mode=ro&immutable=1',uri=True)) as db:
        db.execute('PRAGMA trusted_schema=OFF')
        if db.execute('SELECT id,owner FROM identity').fetchall()!=[(stem,owner)]:
            raise ValueError()
        for event, raw in db.execute("SELECT event,original FROM journal WHERE source='owner' AND (event LIKE 'job:alert-review-%' OR event='job:lead-20261211-next-case48alert')"):
            for name in (json.loads(raw)['fields'][-1] or '').split('、'):
                if event=='job:lead-20261211-next-case48alert' or event=='job:alert-review-'+name[len(PREFIX):-5]:
                    done.add(name)
    return done


def review(args):
    seen = {}
    rejected = 0
    for path in map(Path, args.files):
        try:
            if path.is_symlink() or not path.is_file() or path.stat().st_size > 2048:
                raise ValueError()
            with path.open('rb') as fh:
                raw = fh.read(2049)
            data = json.loads(raw)
            name, expected = signal(data['owner'], data['reason'], data['step'], data['at'])
            if raw != expected or path.name != name:
                raise ValueError()
            seen[name] = data
        except (OSError, ValueError, TypeError, KeyError, RecursionError):
            rejected += 1
    out = {}
    if args.lead:
        done = reviewed(args.lead)
        out['checked'] = len(set(seen) & done)
        out['unreviewed'] = sorted(set(seen) - done, key=lambda k:seen[k]['at'])
    print(json.dumps(dict(**out, signals=sorted(seen.values(), key=lambda v:v['at']),
                          rejected=rejected, duplicates=len(args.files)-rejected-len(seen)),
                     ensure_ascii=False))
    return int(rejected != 0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    make = commands.add_parser('make')
    make.add_argument('owner')
    make.add_argument('reason', choices=REASONS)
    make.add_argument('step', choices=STEPS)
    make.add_argument('directory')
    make.add_argument('--at', help='Original incident minute in JST, YYYY-MM-DDTHH:MM+09:00')
    make.set_defaults(fn=create)
    check = commands.add_parser('review')
    check.add_argument('files', nargs='+')
    check.add_argument('--lead', help='Freshly verified private lead folder')
    check.set_defaults(fn=review)
    pulse = commands.add_parser('wake')
    pulse.add_argument('owner')
    pulse.add_argument('file')
    pulse.add_argument('route')
    pulse.set_defaults(fn=wake)
    args = parser.parse_args()
    try:
        return args.fn(args)
    except (OSError, ValueError, TypeError, KeyError, RecursionError):
        print('作成を保留。担当・時刻・保存先または既存の通知を確認してください。', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
