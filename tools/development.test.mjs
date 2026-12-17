import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import './development/actions.test.cjs';
import './development/handoff.test.cjs';

for (const name of ['apk_compare','mock_env','record','readiness','build_checks','specialist_inventory']) {
  test('dev tools / ' + name, () => {
    execFileSync('python3', ['-I','-B',join(import.meta.dirname,'development','test_'+name+'.py')],
      {timeout:60000,stdio:'pipe'});
  });
}
