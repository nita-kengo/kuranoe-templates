"""個別資料と横断表の記載を照合する。実体の再検査、署名確認、配布判定、原本の更新は行わない。"""
import argparse
import csv
import hashlib
import io
import json
import re
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import NamedTuple

# 業務改善室の照合試作を基に、各書式が明記する項目だけを比較する。
BASE = ('APKファイル名', 'アプリID', '版名', 'ビルド番号', 'バイト数', 'APK SHA-256', '署名ブロック等の証明書 SHA-256')
REGISTRY = ('保管ファイル名', 'アプリID', '版', '番号', '保存APKバイト数', '保存APK SHA-256', '証明書 SHA-256（元表）')
MELODY = ('保存APK', 'パッケージ', 'versionName', 'versionCode', 'バイト数', 'APK SHA-256', '署名証明書 SHA-256')
APPS = {'melody': ('MelodyVault', 'jp.melodyvault.app'), 'walk': ('WalkHeading', 'org.walkheading.android'),
        'item': ('ItemFinder', 'jp.kuranoe.itemfinder')}
HEADER = ('対象', '保存名', '内部番号', 'APK SHA-256', '一致項目数', '横断表の区分', 'ソース欄の差',
          '個別記録の根拠（配布判定なし）', 'CIビルド番号', 'main到達の申告', '個別記録のコミット',
          '横断表のコミット', '横断表の保存先コミット', '同一実体の保存名数', '確認候補')
CANDIDATE = {'個別のみ記載', '相違', '横断のみ記載'}


class APK(NamedTuple):
    name: str
    app: str | None
    version: str | None
    number: str
    size: str | None
    digest: str
    cert: str


@dataclass(frozen=True)
class Entry:
    apk: APK
    commit: str
    evidence: str
    build: str = ''
    main: str = ''


def check(ok, error):
    if not ok:
        raise ValueError(error)


def table(text, columns):
    data = csv.DictReader(io.StringIO(text, newline=''), strict=True)
    names = data.fieldnames or []
    check(all(names) and len(names) == len(set(names)) and set(columns) <= set(names), 'CSV列名が不正')
    for row in data:
        check(None not in row and None not in row.values(), f'CSV列数が不正 {data.line_num}行目')
        yield row


def key(apk):
    check(re.fullmatch(r'[^/\\\x00-\x1f]+\.apk', apk.name), '保存名が欠落または不正')
    check(all(re.fullmatch('[0-9a-f]{64}', h) for h in (apk.digest, apk.cert)), 'SHA-256が不正')
    check(re.fullmatch('[0-9]+', apk.number), '内部番号が不正')
    return apk.digest, apk.name


def full_commit(value):
    check(re.fullmatch('[0-9a-f]{40}', value), '完全コミットが不正')
    return value


def inventory(text, columns, extra=()):
    index, names, hashes = {}, set(), {}
    for row in table(text, columns + extra):
        apk = APK(*(row[k] for k in columns))
        ident = key(apk)
        check(apk.app.strip() and apk.version.strip() and re.fullmatch('[1-9][0-9]*', apk.size), 'APKの属性が不正')
        check(apk.name not in names, '保存名の重複')
        names.add(apk.name)
        check(hashes.setdefault(apk.digest, apk[1:]) == apk[1:], '同一実体の属性に差異')
        if extra:
            check(row['照合結果'].strip(), '横断表の照合結果が欠落')
            for field in ('ソースコミット', '保存先コミット'):
                if row[field]:
                    full_commit(row[field])
        index[ident] = (apk, row)
    check(index, '空の表')
    return index


def one(pattern, text):
    hits = re.findall(pattern, text, re.M)
    check(len(hits) == 1, '必要な記載の欠落または重複 ' + pattern)
    return hits[0]


def melody_entries(text):
    columns = ('ソース完全コミット', '照合元', 'Actionsビルド', 'mainから到達')
    for row in table(text, MELODY + columns):
        check(all(row[k].strip() for k in columns), 'MelodyVaultの記録が不完全')
        yield Entry(APK(*(row[k] for k in MELODY)), full_commit(row['ソース完全コミット']),
                    row['照合元'], row['Actionsビルド'], row['mainから到達'])


def walk_entries(text):
    for section in re.split('^### ', text, flags=re.M)[1:]:
        name, _, body = section.partition('\n')
        if not name.endswith('.apk'):
            check('保存APKのSHA-256' not in body, 'WalkHeadingの見出しが不正')
            continue
        version, number = one(r'^- 版 (\S+)（([0-9]+)）', body)

        def sha(label):
            return one('^- ' + label + 'のSHA-256　`([0-9a-f]{64})`$', body)

        apk = APK(name, None, version, number, None, sha('保存APK'), sha('証明書'))
        if '- 内容一致　' in body:
            one('^- 内容一致　.+$', body)
            check('対応する完全コミット、ビルド条件、試験結果は未確定' not in body, '一致区分が矛盾')
            check(apk.digest != sha('成果物内APK'), '全体一致は別途確認が必要')
            commit = one(r'^- \[([0-9a-f]{40})\]\(https://github\.com/[^/\s]+/WalkHeading/commit/\1\)', body)
            yield Entry(apk, commit, '署名関連を除く内容一致・全体差異')
        else:
            one('^- 対応する完全コミット、ビルド条件、試験結果は未確定', body)
            check('/commit/' not in body, '未確定欄にコミットあり')
            yield Entry(apk, '', '対応未確定')


def item_entries(text):
    cert = one(r'埋込み証明書SHA-256 ([a-f0-9]{64})(?!\w)', text)
    app = one(r'アプリID ([\w.]+)。', text)
    # 固定番号で証拠を補わない。報告に明示された対象だけにその区分を付ける。
    dist = re.search(r'版([0-9]+)～([0-9]+)は保存されたdistとのバイト一致を別途確認。', text)
    pr = re.search(r'^版([0-9]+)・([0-9]+)はPR #[0-9]+の固定コミットから[^\n]*署名付き再ビルドは未実施。', text, re.M)
    for line in text.splitlines():
        if '.apk' not in line:
            continue
        match = re.fullmatch(r'(\S+\.apk)　([0-9]+)　([a-f0-9]{64})　([a-f0-9]{40})', line)
        check(match, 'ItemFinderの明細行が不正')
        name, number, digest, commit = match.groups()
        if dist and int(dist[1]) <= int(number) <= int(dist[2]):
            note = 'distとのバイト一致'
        elif pr and number in pr.groups():
            note = 'PR復元・署名再ビルド未実施'
        else:
            note = '履歴上の候補'
        yield Entry(APK(name, app, None, number, None, digest, cert), commit, note)


def compare(text):
    """入力名をキーとする文字列辞書から、比較行と要約を返す。"""
    parsers = {'melody': melody_entries, 'walk': walk_entries, 'item': item_entries}
    check('registry' in text and set(text) <= {'registry', 'base', *parsers}, '資料の指定が不正')
    check(set(text) & parsers.keys(), '個別記録が必要')
    index = inventory(text['registry'], REGISTRY, ('照合結果', 'ソースコミット', '保存先コミット'))
    aliases = Counter(a.digest for a, _ in index.values())
    metrics = {'横断表の行': len(index), '横断表のAPKハッシュ数': len(aliases), '配布判定': '対象外'}
    if 'base' in text:
        base = inventory(text['base'], BASE)
        check(base.keys() == index.keys() and all(base[k][0] == index[k][0] for k in base), '元表と横断表に差異')
        metrics.update({'元表の行': len(base), '元表のAPKハッシュ数': len(aliases), '横断表との7項目一致': len(base)})
    groups = defaultdict(set)
    for apk, _ in index.values():
        groups[apk.app, apk.number].add(apk.digest)
    metrics['同一ID・番号で複数実体'] = sorted(len(g) for g in groups.values() if len(g) > 1)

    seen, rows, counts = set(), [], Counter()
    for label, parser in parsers.items():
        if label not in text:
            continue
        title, package = APPS[label]
        wanted = {k for k, (a, _) in index.items() if a.app == package}
        check(wanted, title + 'の横断表記録がない')
        for entry in parser(text[label]):
            a = entry.apk
            ident = key(a)
            check(ident in wanted and ident not in seen, title + 'の対応先不明または重複')
            seen.add(ident)
            before, meta = index[ident]
            check(all(x is None or x == y for x, y in zip(a, before)), title + 'の属性の差異')
            source = meta['ソースコミット']
            if not entry.commit:
                flag = '横断のみ記載' if source else '個別未確定'
            elif source:
                flag = '同一' if entry.commit == source else '相違'
            else:
                flag = '個別のみ記載'
            counts[title + ' ' + flag] += 1
            rows.append((title, a.name, a.number, a.digest, sum(x is not None for x in a),
                         meta['照合結果'], flag, entry.evidence, entry.build, entry.main, entry.commit,
                         source, meta['保存先コミット'], aliases[a.digest], '要確認' if flag in CANDIDATE else ''))
        check(wanted <= seen, title + 'の対象行が欠落')
    metrics.update({'個別行': len(rows), '個別APKハッシュ数': len({r[3] for r in rows}),
                    '個別の照合項目合計': sum(r[4] for r in rows), '個別と横断のソース欄': dict(counts),
                    '確認候補': sum(bool(r[-1]) for r in rows)})
    return rows, metrics


def safe(value):
    if isinstance(value, str) and value.lstrip().startswith(('=', '+', '-', '@')):
        return "'" + value
    return value


def run(registry, out, *, melody=None, walk=None, item=None, base=None):
    """資料を一度だけ読み、全件確認後に新規ディレクトリへ出力。summary.json を最後に作成する。"""
    sources = dict(registry=registry, melody=melody, walk=walk, item=item, base=base)
    raw = {role: Path(p).read_bytes() for role, p in sources.items() if p is not None}
    rows, metrics = compare({role: data.decode('utf-8-sig').replace('\r\n', '\n') for role, data in raw.items()})
    metrics['資料SHA-256'] = {role: hashlib.sha256(data).hexdigest() for role, data in raw.items()}
    dest = Path(out)
    dest.mkdir(mode=0o700)
    for name, data in [('comparison.csv', rows), ('candidates.csv', (r for r in rows if r[-1]))]:
        with (dest / name).open('x', encoding='utf-8-sig', newline='') as f:
            writer = csv.writer(f)
            writer.writerow(HEADER)
            writer.writerows([safe(x) for x in row] for row in data)
    with (dest / 'summary.json').open('x', encoding='utf-8') as f:
        json.dump(metrics, f, ensure_ascii=False, indent=2)
        f.write('\n')
    return metrics


def main():
    p = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    p.add_argument('--registry', required=True, help='横断表のCSV')
    p.add_argument('--base', help='元表のCSVも全件照合')
    p.add_argument('--melody', help='MelodyVaultのCSV')
    p.add_argument('--walk', help='WalkHeadingのMarkdown')
    p.add_argument('--item', help='ItemFinderのテキスト')
    p.add_argument('--out', required=True, help='今回新規に作成する出力ディレクトリ')
    try:
        metrics = run(**vars(p.parse_args()))
    except (OSError, ValueError, csv.Error) as exc:
        p.error(str(exc))
    print(json.dumps({k: v for k, v in metrics.items() if k != '資料SHA-256'}, ensure_ascii=False))


if __name__ == '__main__':
    main()
