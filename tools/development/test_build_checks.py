"""Synthetic workflows, never executed. Run via python3 -I -B test_build_checks.py."""
import contextlib
import io
import json
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch


api = runpy.run_path(str(Path(__file__).with_name('build_checks.py')))
split, process = api['split'], api['process']
COMMON = b"""      - name: Timeout
        timeout-minutes: 3
        run: do-not-run
      - name: After
        if: success() || failure()
        shell: pwsh
        run: |
          Write-Output 'private-fixture'
          - nested: literal
      - uses: ./local
        with:
          mode: test
"""


class CheckCases(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.parts, self.out = self.root/'parts', self.root/'generated'
        self.at = []
        for file, runner, setup in [('draft.yml', b'windows-latest', b''),
                                    ('rel.yaml', b'windows-2025', b'      - run: prepare\n')]:
            path = self.root/file
            prefix = (b'on: push\njobs:\n  verify:\n    runs-on: ' + runner +
                      b'\n    steps:\n' + setup)
            path.write_bytes(prefix + COMMON + b'      - run: ' + runner +
                             b'\n  other:\n    steps:\n      - run: unchanged\n')
            self.at.append((path, prefix.count(b'\n') + 1))

    def create(self):
        return split(self.at, 'verify', 3, self.parts)

    def test_round_trip_and_conditions(self):
        initial = self.create()
        self.assertEqual(initial['shared_bytes'], len(COMMON))
        self.assertEqual((self.parts/'checks.steps').read_bytes(), COMMON)
        self.assertEqual(process(self.parts, workflows=self.root)['action'], 'checked')
        self.assertEqual(process(self.parts, out=self.out)['sha256'], initial['sha256'])
        for src, _ in self.at:
            self.assertEqual(src.read_bytes(), (self.out/src.name).read_bytes())
            self.assertNotIn(COMMON, (self.parts/(src.name+'.in')).read_bytes())

    def test_edit_once_applies_to_both_and_detects_drift(self):
        self.create()
        changed = COMMON.replace(b'do-not-run', b'revised')
        (self.parts/'checks.steps').write_bytes(changed)
        with self.assertRaises(ValueError):
            process(self.parts, workflows=self.root)
        process(self.parts, out=self.out)
        for src, _ in self.at:
            self.assertEqual(src.read_bytes().replace(COMMON, changed),
                             (self.out/src.name).read_bytes())
        process(self.parts, workflows=self.out)

    def test_different_condition_not_shared(self):
        src = self.at[0][0]
        src.write_bytes(src.read_bytes().replace(b'success() || failure()', b'always()'))
        with self.assertRaises(ValueError):
            self.create()
        self.assertFalse(self.parts.exists())

    def test_exact_crlf_and_no_trailing_newline(self):
        for src, _ in self.at:
            src.write_bytes(src.read_bytes().rstrip(b'\n').replace(b'\n', b'\r\n'))
        self.create()
        process(self.parts, workflows=self.root)

    def test_reject_wrong_job_mid_step_and_missing_steps(self):
        for job, count, shift in [('wrong', 3, 0), ('verify', 3, 1), ('verify', 5, 0),
                                  ('verify', 0, 0), ('verify', 3, -99)]:
            with self.subTest(job=job, count=count, shift=shift), self.assertRaises(ValueError):
                split([(p, i+shift) for p, i in self.at], job, count, self.parts)
        self.assertFalse(self.parts.exists())

    def test_no_clobber(self):
        self.create()
        with self.assertRaises(FileExistsError):
            self.create()
        with self.assertRaises(FileExistsError):
            process(self.parts, out=self.root)
        process(self.parts, workflows=self.root)

    def test_reject_invalid_names_and_incomplete_parts(self):
        for files in [self.at[:1], self.at[:1]*2]:
            with self.assertRaises(ValueError):
                split(files, 'verify', 3, self.parts)
        self.create()
        index = self.parts/'checks.json'
        spec = json.loads(index.read_bytes())
        for invalid in ['../a.yml', 'A:/b.yml', 'DRAFT.YML', '.git', '/tmp/f.yml']:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                index.write_text(json.dumps(dict(spec, files=['draft.yml', invalid])))
                process(self.parts, out=self.out)
        index.write_text(json.dumps(spec))
        (self.parts/'draft.yml.in').unlink()
        with self.assertRaises(ValueError):
            process(self.parts, out=self.out)
        self.assertFalse(self.out.exists())

    def test_reject_extra_job_or_missing_step(self):
        self.create()
        for invalid in [COMMON+b'  newjob:\n', COMMON+b'      - run: extra\n',
                        COMMON.split(b'      - uses:')[0], COMMON.rstrip(b'\n')]:
            (self.parts/'checks.steps').write_bytes(invalid)
            with self.assertRaises(ValueError):
                process(self.parts, out=self.out)
        self.assertFalse(self.out.exists())

    def test_reject_marker_outside_job_or_repeated(self):
        self.create()
        p = self.parts/'draft.yml.in'
        original = p.read_bytes()
        for invalid in [original.replace(b'  verify:', b'  other:'),
                        original + api['MARK'] + b'\n', original.replace(api['MARK'], b'')]:
            p.write_bytes(invalid)
            with self.assertRaises(ValueError):
                process(self.parts, out=self.out)
        self.assertFalse(self.out.exists())

    def test_symlink_input(self):
        link = self.root/'link.yml'
        try:
            link.symlink_to(self.at[0][0])
        except OSError:
            self.skipTest('no symlink support')
        with self.assertRaises(ValueError):
            split([(link, self.at[0][1]), self.at[1]], 'verify', 3, self.parts)

    def test_cli_uses_only_summary(self):
        base = ['checks', 'split', '--job', 'verify', '--steps', '3', '--out', str(self.parts)]
        at = [arg for path, i in self.at for arg in ['--at', str(path), str(i)]]
        args = ['--parts', str(self.parts)]
        for argv, result in [(base+at, 0), (['checks', 'check', *args, '--workflows', str(self.root)], 0),
                             (['checks', 'render', *args, '--out', str(self.out)], 0), (base+at, 1)]:
            log = io.StringIO()
            with patch.object(sys, 'argv', argv), contextlib.redirect_stdout(log), contextlib.redirect_stderr(log):
                self.assertEqual(api['main'](), result)
            self.assertNotIn('private-fixture', log.getvalue())
            self.assertNotIn(str(self.root), log.getvalue())
            self.assertEqual('error' in json.loads(log.getvalue()), bool(result))


if __name__ == '__main__':
    unittest.main()
