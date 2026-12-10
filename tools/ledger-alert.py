"""DEV-048. Local incident signals only. No database, delivery, or receipt."""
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
STEPS = ('check', 'reserve', 'ledger', 'finish', 'tree')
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
    print(json.dumps(dict(signals=sorted(seen.values(), key=lambda v:v['at']),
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
    check.set_defaults(fn=review)
    args = parser.parse_args()
    try:
        return args.fn(args)
    except (OSError, ValueError):
        print('作成を保留。担当・時刻・保存先または既存の通知を確認してください。', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
