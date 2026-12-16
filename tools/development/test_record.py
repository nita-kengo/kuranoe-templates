import json
from pathlib import Path
import runpy
import tempfile
import unittest

api = runpy.run_path(str(Path(__file__).with_name('record.py')))


class TestRecord(unittest.TestCase):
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
