import test from 'node:test';
import assert from 'node:assert/strict';
import {supported,checkRuntime} from './ledger-runtime.mjs';
test('対応範囲と一時ファイルでのSQLite読み取り専用検査',async()=>{
 for(const v of ['22.0.0','22.11.9','20.19.0','23.8.1'])assert.equal(supported(v),false);
 for(const v of ['22.12.0','22.19.1','24.1.0'])assert.equal(supported(v),true);
 assert.equal((await checkRuntime()).ok,true);
});
