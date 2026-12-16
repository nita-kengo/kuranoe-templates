import json
import hashlib
from pathlib import Path
import runpy
import sys
import tempfile
import unittest

api = runpy.run_path(str(Path(__file__).with_name('record.py')))


def fixture():
    return {'対象版': '模擬アプリ 1.2.3 (4)', '実測値': {'失敗件数': 0, '所要時間（秒）': 1.25},
            '成否': '成功', '未確認事項': ['実機での再起動'], '根拠': ['試験記録-17', '試験記録-18']}


def measure_drafts():
    # Control: prepare each draft separately. The legacy CLI never wrote drafts.
    control = {
        '送り状': {'件名': '試験結果　模擬アプリ 1.2.3 (4)',
                '本文': '対象版　模擬アプリ 1.2.3 (4)\n成否　成功\n実測値　失敗件数 0、所要時間（秒） 1.25\n'
                      '未確認事項　実機での再起動\n根拠　試験記録-17、試験記録-18'},
        '台帳': {'text': '模擬アプリ 1.2.3 (4) の試験結果は「成功」です。\n'
                       '実測値　失敗件数 0、所要時間（秒） 1.25\n未確認事項　実機での再起動',
               'artifact': '試験記録-17、試験記録-18'},
        '代表向け報告': '模擬アプリ 1.2.3 (4) の試験結果は「成功」です。\n実測値　失敗件数 0、所要時間（秒） 1.25\n'
                    '未確認事項　実機での再起動\n根拠　試験記録-17、試験記録-18'}

    def stats(paths):
        return dict(files=len(paths), bytes=sum(p.stat().st_size for p in paths))

    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        src, out = root/'facts', root/'bundle'
        src.write_bytes((json.dumps(fixture(), ensure_ascii=False, sort_keys=True)+'\n').encode())
        separate = []
        for i, (key, value) in enumerate(control.items()):
            dest = root/str(i)
            payload = (json.dumps({key: value}, ensure_ascii=False, sort_keys=True)+'\n').encode()
            with dest.open('xb') as stream:
                stream.write(payload)
            if json.loads(dest.read_bytes()) != {key: value}:
                raise ValueError('control mismatch')
            separate.append(dest)
        api['save']({'report': src}, out)
        if json.loads(out.read_bytes())['drafts'] != control:
            raise ValueError('draft mismatch')
        return dict(separate=stats(separate), combined=stats([out]), facts=stats([src]))


class TestDrafts(unittest.TestCase):
    def test_same_drafts_and_output_operations(self):
        stats = measure_drafts()
        self.assertEqual(stats['separate']['files'], 3)
        self.assertEqual(stats['combined']['files'], 1)

    def test_backward_compatible_and_no_send_or_status_change(self):
        with tempfile.TemporaryDirectory() as folder:
            src, obs, dst, old = [Path(folder)/name for name in ('facts', 'mock', 'both', 'old')]
            src.write_text(json.dumps(fixture()), encoding='utf8')
            obs.write_text(json.dumps(dict(sha256='a'*64, node='v24.0.0', exit=[0, 1], elapsed_ms=30)))
            api['save']({'mock': obs}, old)
            api['save']({'report': src, 'mock': obs}, dst)
            before, after = [json.loads(p.read_bytes()) for p in (old, dst)]
            self.assertNotIn('drafts', before)
            for key in ('schema', 'outside_scope'):
                self.assertEqual(before[key], after[key])
            self.assertEqual(before['checks']['mock'], after['checks']['mock'])
            self.assertEqual(after['checks']['mock']['observed']['failed'], 1)
            self.assertEqual(after['checks']['report'], dict(observed=fixture(),
                             source_sha256=hashlib.sha256(src.read_bytes()).hexdigest()))
            self.assertEqual(set(after['drafts']['送り状']), {'件名', '本文'})
            self.assertEqual(set(after['drafts']['台帳']), {'text', 'artifact'})
            with self.assertRaises(FileExistsError):
                api['save']({'report': src}, dst)
            self.assertEqual(json.loads(dst.read_bytes()), after)

    def test_failure_and_absent_measurements_do_not_turn_into_success_or_zero(self):
        for outcome in ('失敗', '未確認', '中断'):
            row = fixture()
            row.update(成否=outcome, 実測値={'失敗件数': 2} if outcome == '失敗' else {})
            for value in api['drafts'](api['report'](row)).values():
                draft = json.dumps(value, ensure_ascii=False)
                self.assertIn(outcome, draft)
                self.assertIn('失敗件数 2' if outcome == '失敗' else '未取得', draft)
                self.assertIn('実機での再起動', draft)
                self.assertNotIn('成功', draft)

    def test_bad_input_no_output(self):
        invalid = [{'実測値': {'x': n}} for n in (False, None, float('inf'), float('nan'), '0')]
        invalid += [{'対象版': ''}, {'成否': '配布許可'}, {'実測値': {}}, {'根拠': []},
                    {'未確認事項': ['abc\n次']}, {'根拠': ['https://example.invalid/private']},
                    {'根拠': ['/tmp/private']}, {'対象版': 'a\u202eb'}, {'宛先': 'test'}]
        with tempfile.TemporaryDirectory() as folder:
            src, dst = Path(folder)/'src', Path(folder)/'dst'
            for bad in invalid:
                src.write_bytes(json.dumps({**fixture(), **bad}).encode())
                with self.subTest(bad=bad), self.assertRaises(ValueError):
                    api['save']({'report': src}, dst)
                self.assertFalse(dst.exists())
            src.write_bytes(b'{"version":1,"version":1}')
            with self.assertRaises(ValueError):
                api['save']({'report': src}, dst)
            self.assertFalse(dst.exists())


class TestRecord(unittest.TestCase):
    def test_saved_expiry_counts_are_observations_not_downloads(self):
        groups = [[False], [True], [None], [], [False, True, None, False]]
        rows = [dict(status='checked', run=n, jobs=[dict(id=5, conclusion='success')],
                     artifacts=[dict(id=i, expired=x, name='private') for i, x in enumerate(flags, 1)])
                for n, flags in enumerate(groups, 1)]
        rows[-1].update(status='reference-received', artifactId=1)
        rows.append(dict(status='unconfirmed'))
        with tempfile.TemporaryDirectory() as folder:
            src, out = Path(folder) / 'list', Path(folder) / 'record'
            src.write_text(json.dumps(rows), encoding='utf8')
            api['save']({'actions': src}, out)
            data = json.loads(out.read_bytes())
            self.assertNotIn('private', json.dumps(data))
        self.assertEqual(data['schema'], 1)
        saved = data['checks']['actions']['observed']
        self.assertEqual(len(saved), len(rows))
        self.assertEqual(saved[-1], {'status': 'unconfirmed'})
        self.assertEqual(saved[-2]['reference'], 1)
        expected = [(1, 0, 0), (0, 1, 0), (0, 0, 1), (0, 0, 0), (2, 1, 1)]
        for row, old, (valid, expired, unknown) in zip(saved, rows, expected):
            self.assertEqual(row['status'], old['status'])
            self.assertEqual(row['artifacts'], len(old['artifacts']))
            self.assertEqual(row['artifact_expiry'],
                             dict(unexpired=valid, expired=expired, unknown=unknown))
            self.assertEqual(sum(row['artifact_expiry'].values()), row['artifacts'])

    def test_unknown_or_invalid_expiry_cannot_confirm_reference(self):
        row = dict(status='checked', run=3, jobs=[dict(id=1, conclusion='success')],
                   artifacts=[dict(id=2, expired=False), dict(id=3)])
        self.assertEqual(api['actions']([row])[0]['artifact_expiry']['unknown'], 1)
        for flag in (0, 1, 'false', [], {}):
            row['artifacts'][1] = dict(id=3, expired=flag)
            with self.assertRaises(ValueError):
                api['actions']([row])
        row.update(status='reference-received', artifactId=3)
        for fields in ({}, {'expired': None}, {'expired': True}, {'expired': 0}):
            row['artifacts'][1] = dict(id=3, **fields)
            with self.assertRaises(ValueError):
                api['actions']([row])

    def test_private_and_no_clobber(self):
        with tempfile.TemporaryDirectory() as folder:
            src, out = Path(folder) / 'in', Path(folder) / 'out'
            src.write_text('[{"status":"unconfirmed","url":"private"}]', encoding='utf8')
            api['save']({'actions': src}, out)
            self.assertNotIn('private', out.read_text())
            self.assertEqual(json.loads(out.read_bytes())['checks']['actions']['observed'],
                             [{'status': 'unconfirmed'}])
            with self.assertRaises(FileExistsError):
                api['save']({'actions': src}, out)

    def test_separate_evidence(self):
        row = dict(run=2, status='checked', jobs=[dict(id=1, conclusion='success')], artifacts=[])
        self.assertEqual(api['actions']([row])[0]['artifacts'], 0)
        with self.assertRaises(ValueError):
            api['actions']([row, row])
        with self.assertRaises(ValueError):
            api['actions']([{**row, 'status': 'reference-received', 'artifactId': 5}])
        m = dict(sha256='a'*64, node='v24.0.0', exit=[0, 1, 'timeout'], elapsed_ms=40)
        self.assertEqual(api['mock'](m)['failed'], 2)
        with self.assertRaises(ValueError):
            api['mock']({**m, 'exit': [False]})
        a = {'資料SHA-256':{'registry':'b'*64,'walk':'a'*64}, '配布判定':'対象外',
             '個別行':5, '個別APKハッシュ数':4, '確認候補':2}
        self.assertEqual(api['apk'](a)['distinct'], 4)
        with self.assertRaises(ValueError):
            api['apk']({**a,'確認候補':10})


if __name__ == '__main__':
    if sys.argv[1:] == ['--measure-drafts']:
        print(json.dumps(measure_drafts()))
    else:
        unittest.main()
