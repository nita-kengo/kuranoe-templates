"""DEV-048. Local incident signals only. No writes to ledgers, delivery, or receipt."""
import argparse
import errno
import stat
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


LIMIT = 2048


CODES = ("xattr_missing xattr_mismatch xattr_denied xattr_unsupported xattr_error "
         "transfer_failed hash_mismatch version_conflict receipt_missing "
         "runtime_error busy_timeout write_unknown readback_failed unknown").split()
POINTS = "transfer copy check".split()
TARGETS = "index tree own_ledger".split()
ATTRS = {"id":"user.library-file-id", "version":"user.library-file-version"}
STATES = "match missing different denied unsupported error unknown".split()
ACTIONS = "reacquired checked_original checked_copy checked_history updated_tool".split()
CHECKS = "runtime fetch transfer copy content_hash owner attributes reserve ledger finish readback unknown".split()
def enum(values):
    return {"type":"string","enum":list(values)}

def obj(fields, required=None):
    return {"type":"object","properties":fields,"additionalProperties":False,
            "required":list(fields if required is None else required)}

number = {"type":"integer","minimum":1,"maximum":4095}
pair = obj({"id":enum(STATES),"version":enum(STATES),
            "id_errno":number,"version_errno":number},["id","version"])
target = obj({"mode":enum(["direct","materialize","custom","unknown"]),
              **{p:pair for p in POINTS}},["mode"])
evidence = obj({k:target for k in TARGETS},[])
fields = {
    "code":enum(CODES),
    "last_ok":enum(CHECKS),
    "failed":enum(CHECKS),
    "write":enum("not_requested requested_unknown confirmed_unverified verified unknown".split()),
    "write_phase":enum("none reserve ledger tree finish unknown".split()),
    "repeat":enum("observed_once reproduced not_reproduced unknown".split()),
    "actions":{"type":"array","uniqueItems":True,"maxItems":len(ACTIONS),"items":enum(ACTIONS)},
    "tool_release":{"type":"string","pattern":r"^(unknown|[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4})$"},
    "hypothesis":enum("unknown transfer_loss copy_loss wrong_input unsupported_fs".split()),
    "open_questions":{"type":"array","uniqueItems":True,"maxItems":7,
        "items":enum("affected_target origin transfer_state copy_state write_result tool_release recovery".split())},
    "evidence":evidence
}
diagnostic = obj({**fields,"errno":number},list(fields))
base = {
    "kind":{"const":"incident-only"},
    "owner":{"type":"string","minLength":1,"maxLength":96},
    "at":{"type":"string","pattern":r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}\+09:00$"},
    "reason":enum(REASONS),"step":enum(STEPS)
}
SCHEMA={"$schema":"https://json-schema.org/draft/2020-12/schema",
        "title":"Kuranoe DEV-048 incident v1 / v2",
        "oneOf":[obj({**base,"schema":{"const":1}}),
                 obj({**base,"schema":{"const":2},"diagnostic":diagnostic})]}

def need(ok):
    if not ok:
        raise ValueError("invalid incident")

def shape(value, spec):
    """上記の固定スキーマ専用。汎用 JSON Schema エンジンではない。"""
    import re
    if "const" in spec:
        need(type(value) is type(spec["const"]) and value==spec["const"])
    elif spec["type"]=="object":
        need(type(value) is dict and set(spec["required"])<=value.keys()<=spec["properties"].keys())
        for k,v in value.items():
            shape(v,spec["properties"][k])
    elif spec["type"]=="array":
        need(type(value) is list and len(value)<=spec["maxItems"])
        for v in value:
            shape(v,spec["items"])
        need(len(value)==len(set(value)) and value==sorted(value))
    elif spec["type"]=="integer":
        need(type(value) is int and spec["minimum"]<=value<=spec["maximum"])
    else:
        need(type(value) is str and spec.get("minLength",0)<=len(value)<=spec.get("maxLength",128))
        if "enum" in spec:
            need(value in spec["enum"])
        if "pattern" in spec:
            need(re.fullmatch(spec["pattern"],value) is not None)

def validate(d, owners):
    need(type(d) is dict and type(d.get("schema")) is int and d["schema"] in (1,2))
    shape(d,SCHEMA["oneOf"][d["schema"]-1])
    need(d["owner"] in owners and d["owner"]!="ThreadDeck")
    dt=datetime.fromisoformat(d["at"])
    need(dt.utcoffset()==timedelta(hours=9) and dt.isoformat(timespec="minutes")==d["at"])
    if d["schema"]==1:
        return
    x=d["diagnostic"]
    phase=x["write_phase"]
    write=x["write"]
    need((phase=="none") == (write=="not_requested"))
    if write=="unknown":
        need(phase=="unknown")
    if x["code"]=="write_unknown":
        need(write in ("requested_unknown","unknown"))
    if write=="verified":
        need(phase!="unknown")
    if x["code"]=="readback_failed" or d["step"]=="readback":
        need(write not in ("not_requested","verified"))
    observed=set()
    for item in x["evidence"].values():
        for p in POINTS:
            if p not in item:
                continue
            s=item[p]
            for k in ATTRS:
                observed.add(s[k])
                if k+"_errno" in s:
                    need(s[k] in ("missing","denied","unsupported","error"))
    if x["code"].startswith("xattr_"):
        status=x["code"][6:]
        need(x["failed"]=="attributes")
        need(("different" if status=="mismatch" else status) in observed)

def canonical(d):
    return (json.dumps(d,ensure_ascii=False,sort_keys=True,separators=(",",":"))+"\n").encode("utf-8")

def pack(d,owners):
    validate(d,owners)
    raw=canonical(d)
    need(len(raw)<=LIMIT)
    name="Kuranoe-Ledger-Alert-"+hashlib.sha256(raw).hexdigest()[:24]+".json"
    return name,raw

def parse(name,raw,owners):
    need(type(raw) is bytes and len(raw)<=LIMIT)
    try:
        d=json.loads(raw.decode("utf-8"))
        need(pack(d,owners)==(name,raw))
        return d
    except (ValueError, TypeError, OverflowError, RecursionError) as exc:
        raise ValueError("invalid incident") from None

def group(d):
    return (d["owner"],d["at"],d["reason"],d["step"])

def compare(a,b,owners):
    x,y=pack(a,owners),pack(b,owners)
    if x==y:
        return "identical"
    if x[0]==y[0]:
        return "conflict"
    return "related_review" if group(a)==group(b) else "separate"

def observe(fd,expected,reader=None):
    """検証済み取得票のバイト列と比較。観測結果のみを返す。"""
    if reader is None:
        reader=getattr(os,"getxattr",None)
    out={}
    for key,name in ATTRS.items():
        if reader is None:
            out[key]="unsupported"
            continue
        if type(expected.get(key)) is not bytes or not expected[key]:
            out[key]="unknown"
            continue
        try:
            out[key]="match" if reader(fd,name)==expected[key] else "different"
        except OSError as exc:
            n=exc.errno
            status="error"
            for label,keys in (("missing",("ENODATA","ENOATTR")),
                               ("denied",("EACCES","EPERM")),
                               ("unsupported",("ENOTSUP","EOPNOTSUPP","ENOSYS"))):
                if n is not None and n in [getattr(errno,k,None) for k in keys]:
                    status=label
                    break
            out[key]=status
            if type(n) is int and 1<=n<=4095:
                out[key+"_errno"]=n
    return out


def probe(args):
    # Only these categorical results leave the process. Never set attributes.
    path, identity, version = json.load(sys.stdin)
    need(type(identity) is str and identity and type(version) is int and version >= 0)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        need(stat.S_ISREG(os.fstat(fd).st_mode))
        print(json.dumps(observe(fd, {"id":identity.encode(), "version":str(version).encode()})))
    finally:
        os.close(fd)


def unique_pairs(items):
    obj = dict(items)
    need(len(obj) == len(items))
    return obj


def signal(owner, reason, step, at, detail=None):
    data = dict(schema=1, owner=owner, reason=reason, step=step, at=at, kind='incident-only')
    if detail is not None:
        data.update(schema=2, diagnostic=detail)
    return pack(data, OWNERS)


def needs_work_mode_check(data):
    code = data.get('diagnostic', {}).get('code', 'unknown')
    if code != 'unknown':
        return code in {'receipt_missing', 'runtime_error', 'transfer_failed',
                        'xattr_missing', 'xattr_unsupported', 'xattr_denied'}
    return data['reason'] == 'runtime' or (
        data['reason'] == 'unavailable' and
        data['step'] in {'check', 'fetch_index', 'fetch_tree', 'fetch_ledger', 'transfer'})


WORK_MODE_ADVICE = (
    'まずWeb版ChatGPTでモードとモデルの表示を確認してください。'
    '2026年12月12日はWorkとGPT-6.3 Astraを選び、同じプロジェクトに同じ担当の後継スレを作って復旧しました。'
    '表示が違う場合は現在選べる名前をお知らせください。'
    '新スレは保存途中の操作を先に照合します。代表向け手順は tools/WORK-MODE-RECOVERY.md にあります。')


def create(args):
    at = args.at or datetime.now(JST).isoformat(timespec='minutes')
    name, content = signal(args.owner, args.reason, args.step, at)
    fallback = False
    if args.diagnostic:
        try:
            raw = sys.stdin.buffer.read(LIMIT+1)
            need(len(raw) <= LIMIT)
            detail = json.loads(raw.decode('utf-8'), object_pairs_hook=unique_pairs)
            need(type(detail) is dict)
            name, content = signal(args.owner, args.reason, args.step, at, detail)
        except (ValueError, TypeError, OverflowError, RecursionError, OSError):
            fallback = True
    dest = Path(args.directory) / name
    with os.fdopen(os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as out:
        out.write(content)
    if dest.read_bytes() != content:
        raise ValueError()
    result = dict(local=name, at=at, sent=False, diagnostic_fallback=fallback)
    if needs_work_mode_check(json.loads(content)):
        result['representative_advice'] = WORK_MODE_ADVICE
    print(json.dumps(result, ensure_ascii=False))


def wake(args):
    # Pair a freshly downloaded, verified signal with the fixed private route.
    # No message body, timestamp or identifier is ever copied into a comment.
    path, config = Path(args.file), Path(args.route)
    if any(p.is_symlink() or not p.is_file() or p.stat().st_size > 2048 for p in (path, config)):
        raise ValueError()
    raw = path.read_bytes()
    data = parse(path.name, raw, OWNERS)
    need(data['owner'] == args.owner)
    route = config.read_bytes()
    if (hashlib.sha256(route).hexdigest() != '61663d6dea73235d39952444d84e72facde67643a095bb2ee7d2c9e46b9caa38'):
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


def summary(data):
    diag = data['diagnostic']
    codes = dict(zip(CODES, (
        '属性欠落','属性値不一致','属性読取拒否','属性非対応','属性読取異常',
        '取得失敗','内容不一致','版競合','取得票不備','実行環境異常','待機上限',
        '保存結果不明','再読失敗','原因未確認'), strict=True))
    writes = {'not_requested':'保存要求なし','requested_unknown':'保存要求済み・結果不明',
              'confirmed_unverified':'保存応答あり・再読未確認','verified':'再読一致','unknown':'保存有無未確認'}
    checks = dict(zip(CHECKS, ('実行環境','取得','転送','複製','ハッシュ計算','所有者',
                              '拡張属性','予約','台帳','索引確定','再読','未確認'), strict=True))
    phases = {'none':'','tree':'組織図', **{k:checks[k] for k in ('reserve','ledger','finish','unknown')}}
    phase = phases[diag['write_phase']]
    parts = [data['owner'], '直前の成功項目は'+checks[diag['last_ok']], codes[diag['code']],
             (phase+'の' if phase else '')+writes[diag['write']]]
    for key, label in zip(TARGETS, ('索引','組織図','自部署台帳'), strict=True):
        item = diag['evidence'].get(key)
        if not item:
            continue
        states = dict(zip(STATES, ('一致','欠落','異値','拒否','非対応','異常','未確認'), strict=True))
        for point, stage in zip(POINTS, ('転送直後','複製直後','検査時'), strict=True):
            if point == 'copy' and point not in item:
                continue
            pair = item.get(point, {})
            def attr(k):
                n = pair.get(k+'_errno')
                return states[pair.get(k,'unknown')]+(f'（errno {n}）' if n else '')
            parts.append(label+'の'+stage+'はID'+attr('id')+'・版'+attr('version'))
    return '。'.join(parts)+'。'


def review(args):
    seen = {}
    rejected = 0
    for path in map(Path, args.files):
        try:
            if path.is_symlink() or not path.is_file() or path.stat().st_size > 2048:
                raise ValueError()
            with path.open('rb') as fh:
                raw = fh.read(2049)
            data = parse(path.name, raw, OWNERS)
            seen[path.name] = data
        except (OSError, ValueError, TypeError, KeyError, RecursionError):
            rejected += 1
    out = {}
    if args.summary:
        out['summaries'] = {name:summary(v) for name,v in seen.items() if v['schema']==2}
    if args.lead:
        done = reviewed(args.lead)
        out['checked'] = len(set(seen) & done)
        out['unreviewed'] = sorted(set(seen) - done, key=lambda k:seen[k]['at'])
    if any(needs_work_mode_check(seen[name]) for name in out.get('unreviewed', seen)):
        out['representative_advice'] = WORK_MODE_ADVICE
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
    make.add_argument('--diagnostic', action='store_true', help='Read a v2 diagnostic object on stdin before creation')
    make.set_defaults(fn=create)
    commands.add_parser('probe').set_defaults(fn=probe)
    check = commands.add_parser('review')
    check.add_argument('files', nargs='+')
    check.add_argument('--lead', help='Freshly verified private lead folder')
    check.add_argument('--summary', action='store_true')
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
