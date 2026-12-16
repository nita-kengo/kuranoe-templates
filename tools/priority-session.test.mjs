import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import turn from './turn.cjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const letters=[1,2,3].map(n=>{
 const subject='件名　照合結果'+n,original=subject+'\n試験用原文'+n;
 return {key:'DEV-789/'+n,sender:'試験室',subject,original,digest:hash(original)};
});
const target=letters[1],decision={key:target.key,usefulness:'現在の不具合の再現条件を確認できる',urgency:'本日の修正判断が保留中'};
const report={...decision,digest:target.digest,summary:'再現条件は試験端末のみ'};
function fixture(opts={}){
 const requests=[],reads=[];
 const current={status:'checked',command:'other',cursor:hash('cursor'),letters,pending:3,...opts.view};
 const session=turn.session({first:current,started:0,eligible:opts.eligible??true,
  plan:{access:'notify',priority:true,...opts.plan},
  next:async()=>{reads.push(true);return {...current,letters:[letters[0],letters[2]],pending:2}},
  review:view=>({view,commitGrouped:()=>assert.fail('no batch')}),
  priority:async(cursor,letter,summary)=>{
   assert.equal(cursor,current.cursor);
   requests.push({letter,summary});
   if(opts.write&&summary!==undefined)return opts.write();
   if(summary!==undefined)return {status:'verified',ownerVersion:2,operation:hash('received')};
   return {status:'checked',key:letter.key,digest:letter.digest,original:letter.original};
  }});
 return {session,requests,reads};
}
test('優先受領は指定便の原文だけを返し、理由と要約だけを保存。通常の受領・記録の権限は増やさない',async()=>{
 const {session:s,requests,reads}=fixture();
 assert(s.priorityEligible);
 assert.deepEqual(await s.priorityOpen(decision),{status:'checked',key:target.key,digest:target.digest,original:target.original});
 assert.equal(requests[0].summary,undefined);
 await assert.rejects(s.receive({summaries:Object.fromEntries(letters.map(l=>[l.key,'他便']))}));
 await assert.rejects(s.record([{job:'DEV-789',state:'完了'}]));
 assert.equal((await s.priorityReceive(report)).status,'verified');
 assert.equal(s.priorityEligible,false);
 assert.equal(s.proof().owner,false);assert.equal(s.proof().processed,false);
 assert.equal((await s.priorityReceive(report)).status,'stopped');
 assert.deepEqual(requests.map(x=>x.letter.key),[target.key,target.key]);
 for(const field of ['usefulness','urgency','summary'])assert(requests[1].summary.includes(report[field]));
 assert.equal(await s.after(),null);
 assert.deepEqual((await s.end()).letters,[letters[0],letters[2]]);
 assert.equal(reads.length,1);
});
test('通常文かつ適格な本人確認・同一版の規則・照合済みの受信欄が必要',async()=>{
 for(const opts of [
  {eligible:false},{plan:{priority:false}},{plan:{priority:1}},{plan:{access:'read'}},
  {view:{alerts:{status:'unconfirmed'}}},{view:{pending:0,letters:[]}},{view:{pending:2}},
  {view:{cursor:null}},...['overview','next','selection','help','series','directory'].map(command=>({view:{command}}))
 ]){
  const {session:s,requests}=fixture(opts);
  assert.equal(s.priorityEligible,false);
  assert.equal((await s.priorityOpen(decision)).status,'stopped');
  assert.equal((await s.priorityReceive(report)).status,'stopped');
  assert.equal(requests.length,0);
 }
});
test('有用性・優先度の個別根拠がない便、複数指定、別操作の混入、未照合原文を拒否',async()=>{
 const {session:s,requests}=fixture();
 for(const patch of [{key:[]},{usefulness:true},{urgency:0},{urgency:'　'},{usefulness:'\n'},{records:[]},{to:'他部署'},{action:'send'}]){
  assert.equal((await s.priorityOpen({...decision,...patch})).status,'stopped');
  assert.equal((await s.priorityReceive({...report,...patch})).status,'stopped');
 }
 for(const patch of [{summary:''},{summary:{}},{digest:undefined},{digest:''}]){
  assert.equal((await s.priorityReceive({...report,...patch})).status,'stopped');
 }
 for(const patch of [{digest:hash('changed')},{key:'DEV-789/4'},{key:letters[0].key}]){
  assert.equal((await s.priorityReceive({...report,...patch})).status,'review');
 }
 assert.equal(requests.length,0);
 for(const bad of [[target,target],[],[{...target,sender:''}],[{...target,digest:'?'}]]){
  const x=fixture({view:{letters:bad,pending:bad.length}});
  assert.notEqual((await x.session.priorityOpen(decision)).status,'checked');
  assert.notEqual((await x.session.priorityReceive(report)).status,'verified');
  assert.equal(x.requests.length,0);
 }
});
test('受領保存中の重複操作を拒否し、成否不明時も再保存しない',async()=>{
 let finish;
 const wait=new Promise(resolve=>{finish=resolve});
 const {session:s,requests}=fixture({write:()=>wait});
 const first=s.priorityReceive(report);
 assert.equal((await s.priorityReceive(report)).status,'stopped');
 finish({status:'reconcile'});
 assert.equal((await first).status,'reconcile');
 assert(s.proof().closed);
 assert.equal((await s.priorityReceive(report)).status,'stopped');
 assert.equal(requests.length,1);
 const lost=fixture({write:()=>{throw Error('lost')}});
 await assert.rejects(lost.session.priorityReceive(report),/lost/);
 assert.equal((await lost.session.priorityReceive(report)).status,'stopped');
 assert.equal(lost.requests.length,1);
});
