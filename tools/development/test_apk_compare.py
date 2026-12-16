"""模擬資料による照合テスト。実際の台帳・配布物・ネットワークは使用しない。"""
import csv
import hashlib
import io
import json
import runpy
import tempfile
import unittest
from pathlib import Path

api = runpy.run_path(str(Path(__file__).with_name('apk_compare.py')))
compare = api['compare']
run = api['run']
COMMIT, OTHER, STORE = '1' * 40, '2' * 40, '3' * 40
CERT, APK, SECOND, THIRD, FOURTH = (v * 64 for v in 'abcde')
COLUMNS = ('照合結果', 'ソースコミット', '保存先コミット')


def table(columns, *rows):
    out = io.StringIO(newline='')
    csv.writer(out).writerows([columns, *rows])
    return out.getvalue()


def fixture():
    melody = ('sample.apk', api['APPS']['melody'][1], '1', '1', '30', APK, CERT)
    # 同じアプリID・番号でも実体が違う。保存名が違えば同じ実体の履歴も残す。
    walk = ('east.apk', api['APPS']['walk'][1], '1', '1', '31', SECOND, CERT)
    west = ('west.apk', *walk[1:5], THIRD, CERT)
    item = ('alias.apk', api['APPS']['item'][1], '2', '9', '32', FOURTH, CERT)
    copy = ('other.apk', *item[1:])
    return dict(
        base=table(api['BASE'], melody, walk, west, item, copy),
        registry=table(api['REGISTRY'] + COLUMNS, melody + ('候補', '', ''),
                       walk + ('部分一致', COMMIT, ''), west + ('不明', '', ''),
                       item + ('保存', '', STORE), copy + ('保存', '', STORE)),
        melody=table(api['MELODY'] + ('ソース完全コミット', '照合元', 'Actionsビルド', 'mainから到達'),
                     melody + (OTHER, 'ログ照合', '7', 'いいえ')),
        walk=f"""### east.apk
- 版 1（1）
- 保存APKのSHA-256　`{SECOND}`
- 証明書のSHA-256　`{CERT}`
- 内容一致　除外項目あり
- 成果物内APKのSHA-256　`{APK}`
- [{COMMIT}](https://github.com/example/WalkHeading/commit/{COMMIT})

### west.apk
- 版 1（1）
- 保存APKのSHA-256　`{THIRD}`
- 証明書のSHA-256　`{CERT}`
- 対応する完全コミット、ビルド条件、試験結果は未確定です。
""",
        item=f"""アプリID {item[1]}。埋込み証明書SHA-256 {CERT}。
版9～9は保存されたdistとのバイト一致を別途確認。
alias.apk　9　{FOURTH}　{COMMIT}
other.apk　9　{FOURTH}　{OTHER}
""")


class CompareTests(unittest.TestCase):
    def setUp(self):
        self.text = fixture()

    def test_compare_by_name_and_digest(self):
        rows, metrics = compare(self.text)
        self.assertEqual([metrics[k] for k in ('横断表との7項目一致', '個別行', '個別APKハッシュ数',
                                               '個別の照合項目合計', '確認候補')], [5, 5, 4, 27, 3])
        self.assertEqual(metrics['同一ID・番号で複数実体'], [2])
        self.assertEqual([r[6] for r in rows], ['個別のみ記載', '同一', '個別未確定', '個別のみ記載', '個別のみ記載'])
        self.assertEqual([r[10:14] for r in rows[-2:]], [(COMMIT, '', STORE, 2), (OTHER, '', STORE, 2)])

    def test_single_app_and_source_differences(self):
        text = dict(registry=self.text['registry'].replace(COMMIT, OTHER).replace('不明,,', '不明,' + STORE + ','),
                    walk=self.text['walk'])
        rows, summary = compare(text)
        self.assertEqual([r[6] for r in rows], ['相違', '横断のみ記載'])
        self.assertEqual(summary['確認候補'], 2)
        self.assertNotIn('横断表との7項目一致', summary)
        with self.assertRaises(ValueError):
            compare(dict(registry=text['registry']))

    def test_unknown_evidence_stays_unknown(self):
        rows, _ = compare(dict(self.text, item=self.text['item'].replace('9～9', '2～3')))
        self.assertEqual(rows[-1][7], '履歴上の候補')

    def test_reject_bad_attributes_syntax_and_coverage(self):
        for source, before, after in [
            ('base', SECOND, APK), ('base', 'sample.apk', 'extra.apk'), ('registry', 'sample.apk', ''),
            ('registry', STORE, 'x' * 40), ('registry', '候補', ''), ('registry', '番号', 'アプリID'),
            ('melody', ',30,', ',83,'), ('melody', OTHER, ''), ('melody', OTHER, 'z' * 40),
            ('melody', APK, '0' * 64), ('walk', '（1）', '（2）'), ('walk', '/commit/' + COMMIT, '/commit/' + OTHER),
            ('walk', '内容一致', '不明'), ('walk', APK, SECOND), ('walk', 'east.apk', 'west.apk'),
            ('item', CERT, APK), ('item', 'alias.apk', 'other.apk'), ('item', COMMIT, 'a' * 39),
            ('item', 'alias.apk　9　' + FOURTH + '　' + COMMIT, ''),
        ]:
            with self.subTest(source=source, field=before):
                changed = self.text[source].replace(before, after, 1)
                self.assertNotEqual(changed, self.text[source])
                with self.assertRaises(ValueError):
                    compare({**self.text, source: changed})
        for source in self.text:
            content = self.text[source]
            with self.subTest(source=source), self.assertRaises(ValueError):
                compare({**self.text, source: content + content})

    def test_output_is_new_and_private(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            inputs = {k: root / k for k in self.text}
            for k, path in inputs.items():
                path.write_bytes(self.text[k].replace('ログ照合', '=1+2').encode('utf-8-sig'))
            original = {k: path.read_bytes() for k, path in inputs.items()}
            dest = root / 'result'
            metrics = run(out=dest, **inputs)
            self.assertEqual(metrics['資料SHA-256'], {k: hashlib.sha256(v).hexdigest() for k, v in original.items()})
            self.assertEqual(json.loads((dest / 'summary.json').read_text(encoding='utf-8')), metrics)
            with (dest / 'candidates.csv').open(encoding='utf-8-sig', newline='') as f:
                csv_rows = list(csv.reader(f))
            self.assertEqual(len(csv_rows), 4)
            self.assertEqual(csv_rows[1][7], "'=1+2")
            with self.assertRaises(FileExistsError):
                run(out=dest, **inputs)
            self.assertEqual({k: p.read_bytes() for k, p in inputs.items()}, original)
            inputs['base'].write_bytes(b'')
            with self.assertRaises(ValueError):
                run(out=root / 'invalid', **inputs)
            self.assertFalse((root / 'invalid').exists())


if __name__ == '__main__':
    unittest.main()
