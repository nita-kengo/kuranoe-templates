"""Synthetic cases only. Run with python3 -I -B tools/development/test_mock_env.py."""
import contextlib
import io
import json
import os
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch


module = Path(__file__).with_name('mock_env.py')
api = runpy.run_path(str(module))
run = api['run']


class MockTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.src = self.root / 'fixtures'
        self.src.mkdir()
        self.test = self.src / 'scenario.cjs'
        self.test.write_text('console.log("hidden-test-output")')

    def invoke(self, *names):
        args = [str(module), '--root', str(self.src), *names]
        out = io.StringIO()
        with patch.object(sys, 'argv', args), contextlib.redirect_stdout(out):
            code = api['main']()
        self.assertNotIn('hidden-test-output', out.getvalue())
        return code, json.loads(out.getvalue())

    def test_mock_inputs_and_isolation(self):
        lib = self.src / 'src' / 'button.js'
        lib.parent.mkdir()
        lib.write_text('module.exports = () => "test"')
        check = """
            const assert = require('node:assert/strict'), fs = require('node:fs')
            assert.equal(require('./src/button.js')(), 'test')
            assert.equal(process.env.SIMULATION_MARKER, undefined)
            assert.equal(process.env.HOME, process.cwd())
            assert.equal(globalThis.previous, undefined)
            assert.equal(fs.existsSync('not-selected.js'), false)
            assert.throws(() => fs.readFileSync('../outside'), {code:'ERR_ACCESS_DENIED'})
            assert.throws(() => fs.writeFileSync('scratch', ''), {code:'ERR_ACCESS_DENIED'})
            globalThis.previous = true
            console.log('hidden-test-output')
        """
        self.test.write_text(check)
        (self.src / 'next.cjs').write_text(check)
        (self.src / 'not-selected.js').write_text('throw 1')
        with patch.dict(os.environ, {'SIMULATION_MARKER': 'synthetic',
                                     'NODE_OPTIONS': '--invalid-for-test'}):
            code, result = self.invoke('--input', 'src/button.js', self.test.name, 'next.cjs')
        self.assertEqual(code, 0)
        self.assertEqual(result['exit'], [0, 0])
        self.assertEqual(result['files'], 3)
        self.assertEqual(check, self.test.read_text())

    def test_reject_non_input_paths(self):
        bad = ['../other.js', '/path.cjs', 'dir/../test.js', './scenario.cjs',
               '.git/info.js', '--init.cjs', 'keystore.p12', 'a\\b.js', 'missing.js']
        for name in bad:
            with self.subTest(name=name), self.assertRaises((ValueError, OSError)):
                run(self.src, [name])
        for names in ([], [self.test.name] * 2):
            with self.assertRaises(ValueError):
                run(self.src, names)
        with self.assertRaises(ValueError):
            run(self.src, [self.test.name], [self.test.name])
        self.assertEqual(self.invoke('missing.js')[0], 2)

    def test_no_links(self):
        (self.src / 'linked.cjs').symlink_to(self.test)
        (self.src / 'linked').symlink_to(self.src, target_is_directory=True)
        for name in ['linked.cjs', 'linked/scenario.cjs']:
            with self.assertRaises(ValueError):
                run(self.src, [name])

    def test_failure_does_not_skip_remaining_tests_or_leak_logs(self):
        (self.src / 'failure.cjs').write_text("throw Error('hidden-test-output')")
        with patch.object(tempfile, 'tempdir', str(self.root)):
            code, result = self.invoke('failure.cjs', self.test.name)
        self.assertEqual(code, 1)
        self.assertNotEqual(result['exit'][0], 0)
        self.assertEqual(result['exit'][1], 0)
        self.assertEqual(list(self.root.iterdir()), [self.src])

    def test_timeout_and_cleanup(self):
        for timeout in [0, -1, float('nan'), float('inf'), 601]:
            with self.assertRaises(ValueError):
                run(self.src, [self.test.name], timeout=timeout)
        self.test.write_text('setTimeout(()=>{}, 20000)')
        with patch.object(tempfile, 'tempdir', str(self.root)):
            code, result = self.invoke('--timeout', '0.3', self.test.name)
        self.assertEqual(code, 1)
        self.assertEqual(result['exit'], ['timeout'])
        self.assertEqual(list(self.root.iterdir()), [self.src])

    def test_hash_changes_and_fresh_execution(self):
        a = run(self.src, [self.test.name])
        self.assertEqual(a['sha256'], run(self.src, [self.test.name])['sha256'])
        self.test.write_text('throw 1')
        b = run(self.src, [self.test.name])
        self.assertNotEqual(a['sha256'], b['sha256'])
        self.assertNotEqual(a['exit'], b['exit'])


if __name__ == '__main__':
    unittest.main()
