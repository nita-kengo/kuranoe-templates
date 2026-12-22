import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import guard from './record-input.cjs';
import {init,bind,inspect,jobVersion} from './work-ledger.mjs';
const owner='開発統括';
const row=(n,state='進行中',extra={})=>({event:'mock-'+n,job:'DEV-900/'+n,kind:'模擬',text:'架空の記録',state,expected:null,...extra});
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'record-input-')),p=join(dir,'ledger.sqlite');
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 init(p,owner);
 const sql=(fn,readOnly=false)=>{const db=new DatabaseSync(p,{readOnly});try{return fn(db)}finally{db.close()}};
 const triggers=()=>sql(db=>db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'kuranoe_job_fields_%' ORDER BY name").all(),true);
 const count=()=>sql(db=>db.prepare('SELECT count(*) n FROM journal').get().n,true);
 return {p,sql,triggers,count,ledger:bind(owner,p)};
}
test('状態別の入力エラーは保存前に項目名だけ返す、理由の推測なし',()=>{
 for(const state of ['保留','本人判断待ち','確認待ち']){
  const r=guard.check([row(1,state)]);
  assert.equal(r.status,'invalid_input');assert.equal(r.executed,false);
  assert.deepEqual(r.errors.map(x=>x.field),['hold','resume']);
  assert.equal(guard.check([row(1,state,{hold:'端末未確認',resume:'実測受領後'})]),null);
 }
 assert.equal(guard.check([row(1)]),null);
 assert.ok(guard.check([row(1,'保留',{hold:' \t　',resume:'済み次第'})]));
 assert.ok(guard.check([row(1,'その他')]));
 assert.ok(guard.check([row(1,'進行中',{hold_reason:'誤った項目'})]));
 assert.ok(guard.check([row(1),row(1)]));
 const invalid=guard.check([row(1,'保留',{hold:'秘密文字列',resume:null})]);
 assert.ok(!JSON.stringify(invalid).includes('秘密文字列'));
});
test('新規台帳のSQL制約はINSERTとUPDATEを拒否し正常な状態は許可する',t=>{
 const {sql,triggers,ledger,count}=fixture(t);
 assert.equal(triggers().length,2);
 sql(db=>{
  const add=db.prepare('INSERT INTO jobs(job,state,hold_reason,resume_when) VALUES(?,?,?,?)');
  assert.throws(()=>add.run('DEV-900/1','確認待ち',null,null),/案件記録の状態/);
  assert.throws(()=>add.run('DEV-900/1','保留','理由','　\t'),/案件記録の状態/);
  assert.throws(()=>add.run('DEV-900/1','未知の状態',null,null),/案件記録の状態/);
  add.run('DEV-900/1','確認待ち','現物なし','入手後');
  assert.throws(()=>db.exec("UPDATE jobs SET resume_when=NULL WHERE job='DEV-900/1'"),/案件記録の状態/);
  assert.equal(db.prepare("SELECT resume_when FROM jobs WHERE job='DEV-900/1'").get().resume_when,'入手後');
 });
 // The existing guards must also match verbatim on subsequent saves.
 ledger.batch([], [row(2)]);
 assert.equal(count(),1);
});
test('旧台帳の読み取りは無変更。失敗時は全件未保存、正常な自部署の記録で制約追加',t=>{
 const {p,sql,triggers,count,ledger}=fixture(t);
 sql(db=>db.exec('DROP TRIGGER kuranoe_job_fields_insert; DROP TRIGGER kuranoe_job_fields_update;'));
 assert.equal(triggers().length,0);
 const before=readFileSync(p);
 inspect(p,owner);assert.ok(readFileSync(p).equals(before));
 assert.throws(()=>ledger.batch([], [row(1),row(2,'確認待ち')]),/hold:required_for_state/);
 assert.equal(triggers().length,0);assert.equal(count(),0);assert.ok(readFileSync(p).equals(before));
 ledger.batch([], [row(1),row(2,'確認待ち',{hold:'現物なし',resume:'確保後'})]);
 assert.equal(triggers().length,2);assert.equal(count(),2);
 const state=inspect(p,owner).jobs;
 assert.deepEqual(state.map(r=>r.state),['進行中','確認待ち']);
 // A valid update works with the same schema; no duplicated triggers.
 ledger.batch([], [row(3,'完了',{job:state[0].job,expected:jobVersion(state[0])})]);
 assert.equal(triggers().length,2);assert.equal(count(),3);
});
test('旧台帳の既存の不完全行は勝手に補完せず、別案件の記録と履歴を保全する',t=>{
 const {sql,ledger,triggers}=fixture(t);
 sql(db=>{
  db.exec('DROP TRIGGER kuranoe_job_fields_insert; DROP TRIGGER kuranoe_job_fields_update;');
  db.prepare('INSERT INTO jobs(job,state,assignee) VALUES(?,?,?)').run('DEV-900/old','保留',owner);
 });
 ledger.batch([], [row(1)]);
 assert.equal(triggers().length,2);
 assert.equal(sql(db=>db.prepare("SELECT hold_reason FROM jobs WHERE job='DEV-900/old'").get().hold_reason,true),null);
});
test('同名の異なるDB制約は上書きせず停止',t=>{
 const {sql,ledger,count}=fixture(t);
 sql(db=>db.exec('DROP TRIGGER kuranoe_job_fields_update; CREATE TRIGGER kuranoe_job_fields_update BEFORE UPDATE ON jobs BEGIN SELECT 1; END;'));
 assert.throws(()=>ledger.batch([], [row(1)]),/定義が不一致/);
 assert.equal(count(),0);
});

test('authorized frozen closure is final, versioned, assigned and evidenced',t=>{
 const {ledger,sql}=fixture(t);
 const f=row(90,'凍結');ledger.batch([], [f]);
 const prior=sql(db=>db.prepare('select * from jobs where job=?').get(f.job),true);
 const close={...f,event:'close-90',kind:'凍結終了',state:'完了',decision:'本人の廃止決定',artifact:'mock-authorization',expected:jobVersion(prior)};
 for(const wrong of [{artifact:''},{decision:''},{state:'進行中'},{expected:'0'.repeat(64)},{assignee:'取締役会'},{kind:'通常記録'}])
  assert.throws(()=>ledger.batch([], [{...close,...wrong}]));
 assert.throws(()=>ledger.record({...close,expected:null}));
 ledger.batch([], [close]);
 assert.equal(sql(db=>db.prepare('select state from jobs where job=?').get(f.job).state,true),'完了');
 assert.throws(()=>ledger.batch([], [close]));
 const ended=sql(db=>db.prepare('select * from jobs where job=?').get(f.job),true);
 assert.throws(()=>ledger.record({...f,event:'repeat-90',state:'進行中',expected:jobVersion(ended)}));
 assert.throws(()=>ledger.send({caseId:'DEV-900',number:91,to:['取締役会'],subject:'模擬',body:'再開',parents:['DEV-900/90']}),/frozen closure/);
 const w=row(91,'本人判断待ち',{hold:'確認',resume:'本人確認'});ledger.batch([], [w]);
 const wait=sql(db=>db.prepare('select * from jobs where job=?').get(w.job),true);
 assert.throws(()=>ledger.batch([], [{...close,job:w.job,event:'close-91',expected:jobVersion(wait)}]));
});
