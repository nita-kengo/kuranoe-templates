"""Synthetic local evidence only."""
import copy
import hashlib
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('readiness.py')
api = runpy.run_path(str(SCRIPT))
YES, NO, UNKNOWN = '確認済み', '不足', '未確認'


class TestReadiness(unittest.TestCase):
    def setUp(self):
        self.a = dict(package='org.example.demo', version='1.2', code=17,
                      certificateSha256='b'*64, route='validation', channel='test')
        self.target = dict(repository='test/example', repositoryId=55, commit='c'*40, tree='d'*40,
                           artifactSize=3, artifactSha256=hashlib.sha256(b'abc').hexdigest(),
                           storageGeneration=1, apk=self.a)
        self.v = dict(owner='Fixture', version='1.2', target=self.target)
        self.versions = dict(schema=1, versions=[self.v])
        self.p = dict(repo='test/example', id=55)
        self.policy = {self.a['package']: self.p}
        self.entry = dict(target=copy.deepcopy(self.target), result='restored', evidence='private-reference')
        self.history = dict(schema=1, restored=[self.entry])
        self.obs = {}
        self.checks = dict(schema=1, checks=[dict(target=copy.deepcopy(self.target), version='1.2',
                                                  observations=self.obs)])
        self.proof = {k: v for k, v in self.target.items() if k not in ('storageGeneration', 'apk')}
        self.proof.update(schema=1, inputs={k: dict(path=k, sha256='a'*64)
            for k in ('source', 'build', 'conditions', 'tests', 'testResult', 'restore')})

    def report(self, **args):
        data = api['inspect'](self.versions, self.policy, self.history, self.checks, **args)
        self.assertEqual(data['distribution'], '対象外')
        self.assertNotIn('private-reference', json.dumps(data))
        rows = data['versions'][0]['conditions']
        self.assertTrue(all(x['owner'] and (x['status'] == YES or x['resume']) for x in rows))
        return {r['condition']: r['status'] for r in rows}

    def test_held_exact_candidate_with_credit_remains_held(self):
        self.p.update(hold=True, reviewOnly=dict(version='1.2', code=17, route='validation',
                      channel='test', certificateSha256='b'*64, commit='c'*40, tree='d'*40,
                      apkSha256=self.target['artifactSha256']))
        rows = self.report()
        self.assertEqual(rows['審査対象の一致'], YES)
        self.assertEqual(rows['初回復元実績'], YES)
        self.assertEqual(rows['廃番・保留制限の確認'], NO)
        self.assertEqual(rows['権限者の承認記録'], UNKNOWN)
        self.p['reviewOnly']['route'] = 'update'
        self.assertEqual(self.report()['審査対象の一致'], NO)

    def test_restrictions_and_registration(self):
        for patch in [dict(holdCodes=[17]), dict(retiredCodes=[17]), dict(retired=['1.2']),
                      dict(deliveredThrough=17)]:
            self.p.update(patch)
            self.assertEqual(self.report()['廃番・保留制限の確認'], NO)
            self.p.pop(next(iter(patch)))
        self.p.update(storageGeneration=2)
        rows = self.report()
        self.assertEqual(rows['登録と保管世代'], NO)
        self.assertEqual(rows['初回復元実績'], UNKNOWN)
        self.policy.clear()
        self.assertEqual(self.report()['登録と保管世代'], NO)
        self.policy = None
        self.assertEqual(self.report()['登録と保管世代'], UNKNOWN)

    def test_exact_history_not_approximate(self):
        for table in (self.entry['target'], self.entry['target']['apk']):
            for field in list(table):
                old = table[field]
                table[field] = True if type(old) is int else 'other'
                self.assertEqual(self.report()['初回復元実績'], NO, field)
                table[field] = old
        self.history['restored'].append(self.entry)
        self.assertEqual(self.report()['初回復元実績'], UNKNOWN)
        self.history['restored'].pop()
        self.entry.update(readbackQuarter='9999-Q4')
        self.assertEqual(self.report()['初回復元実績'], UNKNOWN)
        self.entry.pop('readbackQuarter')
        self.entry['evidence'] = ''
        self.assertEqual(self.report()['初回復元実績'], UNKNOWN)
        self.history = None
        self.assertEqual(self.report()['初回復元実績'], UNKNOWN)

    def test_observations_do_not_transfer_and_incident_overrides(self):
        self.obs.update(incidentClear=dict(passed=False, reference='incident'),
                        tests=dict(passed=True, reference='test'),
                        approval=dict(passed=False, reference='review'))
        rows = self.report()
        self.assertEqual(rows['初回復元実績'], NO)
        self.assertEqual(rows['対象版の試験'], YES)
        self.assertEqual(rows['権限者の承認記録'], NO)
        self.checks['checks'][0]['target']['apk']['code'] += 1
        self.assertEqual(self.report()['対象版の試験'], UNKNOWN)

    def test_non_apk_and_separate_versions(self):
        self.target.pop('apk')
        self.entry['target'].pop('apk')
        self.checks['checks'][0]['target'].pop('apk')
        self.obs['binding'] = dict(passed=True, reference='registration')
        self.assertEqual(self.report()['初回復元実績'], YES)
        self.versions['versions'].append(dict(owner='Fixture', version='1.3',
                                              target=dict(self.target, commit='e'*40)))
        data = api['inspect'](self.versions, checks=self.checks, history=self.history)
        self.assertEqual(len(data['versions']), 2)
        self.assertEqual(data['versions'][1]['counts'][YES], 0)

    def test_receipt_and_both_draft_formats(self):
        self.assertEqual(self.report(record=self.proof)['既存記録の対象一致'], YES)
        draft = {**self.proof, **self.a}
        draft['apkSha256'] = draft.pop('artifactSha256')
        draft.pop('artifactSize')
        self.assertEqual(self.report(record=draft)['既存記録の対象一致'], YES)
        encoded = json.dumps(self.proof, sort_keys=True, separators=(',', ':')).encode()
        draft.update(schema=2, storageGeneration=1, sourceBuildSha256=hashlib.sha256(encoded).hexdigest())
        self.assertEqual(self.report(record=draft)['既存記録の対象一致'], YES)
        draft['inputs']['tests']['sha256'] = '0'*64
        self.assertEqual(self.report(record=draft)['既存記録の対象一致'], NO)

    def test_cli_readonly_rejects_ambiguous_or_malformed_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            binary, manifest = base/'artifact', base/'versions.json'
            binary.write_bytes(b'abc')
            manifest.write_text(json.dumps(self.versions))
            args = [sys.executable, '-I', '-B', str(SCRIPT), '--versions', str(manifest),
                    '--artifact', str(binary)]
            stdin_args = [arg if arg != str(manifest) else '-' for arg in args]
            data = json.loads(subprocess.check_output(stdin_args, input=manifest.read_bytes()))
            self.assertEqual(data['distribution'], '対象外')
            for actual, status in [(b'abc', YES), (b'abd', NO)]:
                binary.write_bytes(actual)
                before = {p: p.read_bytes() for p in base.iterdir()}
                rows = json.loads(subprocess.check_output(args))['versions'][0]['conditions']
                self.assertEqual(next(r['status'] for r in rows if 'ハッシュ' in r['condition']), status)
                self.assertEqual({p: p.read_bytes() for p in base.iterdir()}, before)
            for bad in ['{"schema":1,"schema":1}', '{"schema":1,"versions":[{}]}']:
                manifest.write_text(bad)
                r = subprocess.run(args, capture_output=True)
                self.assertNotEqual(r.returncode, 0)
                self.assertFalse(r.stdout)


if __name__ == '__main__':
    unittest.main()
