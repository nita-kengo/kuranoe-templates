import json
from pathlib import Path
import runpy
import tempfile
import unittest

api = runpy.run_path(str(Path(__file__).with_name('record.py')))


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
    unittest.main()
