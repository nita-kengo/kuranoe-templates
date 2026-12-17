// Synthetic independent ledger files. No calls to a live host.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync,readFileSync,copyFileSync,existsSync} from 'node:fs';
import {bind,filename,hash,init,inspect,appointmentDraft,handoverRequest} from './work-ledger.mjs';
import {migrateMail} from './sender-migration.mjs';
import {initOffice} from './sender-directory.mjs';
import {senderRequest,sendBySender,recoverBySender,verifySenderRow} from './sender-delivery.mjs';
const [A,B,X,Y,Z]=['開発統括','業務改善室','取締役会','WalkHeading','システム管理部門'];
const job='DEV-048',identity=n=>'id-'+n;
const send=(owner=A,to=[X],body='同じ原文',parents=[])=>({
 owner,ownerId:identity(owner),epoch:'epoch',code:owner===A?'統':'改',
 draft:{caseId:job,to,body,subject:'試験',parents}
});
function access(file,fn){
 const db=new DatabaseSync(file);
 try{return fn(db)}finally{db.close()}
}
function setup(t){
 const root=mkdtempSync(join(tmpdir(),'sender-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const names=[A,B,X,Y,Z],files=new Map(),log=[],ownersRead=[];
 const update=(name,path,version)=>files.set(name,{id:identity(name),version,path,sha256:hash(readFileSync(path)),owner:name});
 for(const n of names){
  const p=join(root,filename(n));
  init(p,n);access(p,migrateMail);update(n,p,0);
 }
 const at=n=>files.get(n).path;
 const change=(n,f)=>{const row=files.get(n);f(row.path);update(n,row.path,row.version+1)};
 const query=(n,sql,...params)=>access(at(n),db=>db.prepare(sql).all(...params));
 const host={
  authorize:({owner,ownerId,epoch,code,mode,request,phase})=>!host.denied&&ownerId===identity(owner)&&epoch==='epoch'&&
   code===(owner===A?'統':'改')&&(!host.successor||mode!=='send')&&(!request||request.owner===owner)&&phase!==host.ban,
  resolve:n=>files.get(n)?.id,
  read:n=>{ownersRead.push(n);if(host.noRead===n)throw Error('unavailable');return {...files.get(n)}},
  // Test seals are substituted for the real host's version-bound lane seal.
  seal:({path,operation,previous})=>access(path,db=>{
   db.exec('CREATE TABLE IF NOT EXISTS test_seal (id INTEGER PRIMARY KEY, v INTEGER, operation TEXT)');
   db.prepare('INSERT OR REPLACE INTO test_seal VALUES(1,?,?)').run(previous.version+1,operation);
   return true;
  }),
  commit:async({owner,expected,guards,path,sha256,phase})=>{
   await host.before?.({owner,expected,phase});
   for(const g of [expected,...guards])assert.deepEqual(files.get(g.owner),g,'version conflict');
   const version=expected.version+1,target=join(root,owner+'-'+version);
   assert.equal(hash(readFileSync(path)),sha256);
   copyFileSync(path,target);update(owner,target,version);log.push([owner,phase]);
   if(host.corrupt===phase)change(owner,p=>access(p,db=>db.exec('PRAGMA user_version=4')));
   if(host.lose===phase){host.lose=null;throw Error('lost acknowledgement')}
   return {id:expected.id,version,sha256};
  }
 };
 const recover=(s,r,mode='resume')=>{
  const {owner,ownerId,epoch,code}=s;return recoverBySender(host,{owner,ownerId,epoch,code,operation:r.operation,mode});
 };
 return {host,recover,log,at,query,files,ownersRead,change};
}
test('3 CAS saves, 3 verified readbacks, one sender progress update and no unrelated reads',async t=>{
 const x=setup(t),s=send();
 s.progress={job,event:'event-1',expected:null,kind:'結果',text:'実測',state:'完了'};
 const r=await sendBySender(x.host,s);
 assert.equal(r.status,'verified');assert.equal(r.key,job+'/統1');
 assert.equal(r.stats.saves,3);assert.equal(r.stats.readbacks,3);
 assert.deepEqual(x.log,[[A,'reserve'],[X,'deliver'],[A,'confirm']]);
 assert.deepEqual(new Set(x.ownersRead),new Set([A,X]));
 assert.equal(x.query(A,'SELECT state FROM jobs WHERE job=?',job)[0].state,'完了');
 assert.equal(x.query(X,'SELECT count(*) n FROM receipts')[0].n,0);
 assert.equal(access(x.at(A),db=>verifySenderRow(db,r.key)).row.phase,'confirmed');
 const repeat=await sendBySender(x.host,s);assert.equal(repeat.status,'already_sent');assert.equal(x.log.length,3);
});
test('one case, legacy 17 and two new 17s. A later reply can reference a larger independent parent number',async t=>{
 const x=setup(t);
 x.change(A,p=>{
  const m=bind(A,p),key=m.send({caseId:job,number:17,to:[X],subject:'旧便',body:'旧17'});
  x.change(X,q=>m.deliver(key,X,q));
 });
 const replies=[];
 for(const owner of [A,B]){
  for(let i=1;i<=17;i++)replies.push(await sendBySender(x.host,send(owner,[X],'試験'+i,i===1&&owner===A?[job+'/17']:[])));
 }
 assert(replies.every(r=>r.status==='verified'));
 assert.deepEqual(x.query(X,'SELECT key FROM mail WHERE seq=17 ORDER BY rowid').map(m=>m.key),[job+'/17',job+'/統17',job+'/改17']);
 assert.deepEqual(x.query(X,'SELECT parent FROM edges WHERE key=?',job+'/統1').map(m=>m.parent),[job+'/17']);
 const reply=send(A,[B],'同期',[job+'/統17']);
 assert.equal((await sendBySender(x.host,reply)).status,'verified');
 const cross=await sendBySender(x.host,send(B,[A],'返信',[job+'/統18']));
 assert.equal(cross.key,job+'/改18');assert.equal(cross.status,'verified');
});
test('authority, tombstones, conflicting ID, nonexistent parents and frozen state stop writes',async t=>{
 const x=setup(t);
 x.host.denied=true;assert.equal((await sendBySender(x.host,send())).status,'reconcile');
 x.host.denied=false;
 for(const draft of [send(A,['ThreadDeck']),send(A,[A]),send(A,[X,X]),send(A,[X],'本文',[job+'/17']),
  {...send(),ownerId:'wrong'},{...send(),code:'改'}])assert.equal((await sendBySender(x.host,draft)).status,'reconcile');
 x.change(A,p=>bind(A,p).record({job,event:'freeze',state:'凍結',text:'対象外',kind:'停止'}));
 assert.equal((await sendBySender(x.host,send())).status,'reconcile');
 assert.equal(x.log.length,0);
});
test('same sender race loses CAS, no reuse and no skipped number',async t=>{
 const x=setup(t);
 let release;const barrier=new Promise(r=>{release=r});
 let started=0;
 x.host.before=async({phase})=>{if(phase==='reserve'){if(++started===2)release();await barrier}};
 const drafts=[send(A,[X],'first'),send(A,[Y],'second')];
 const outcomes=await Promise.all(drafts.map(d=>sendBySender(x.host,d)));
 assert.deepEqual(outcomes.map(r=>r.status).sort(),['reconcile','verified']);
 assert.equal(x.log.length,3);
 const retry=await sendBySender(x.host,drafts[outcomes.findIndex(r=>r.status==='reconcile')]);
 assert.equal(retry.status,'verified');assert.equal(retry.key,job+'/統2');
});
test('successor resumes only proven gaps and preserves already received mail and monthly history',async t=>{
 const x=setup(t),s=send(A,[X,Y,Z]);
 x.host.lose='deliver';
 const r=await sendBySender(x.host,s);assert.equal(r.status,'reconcile');assert.equal(x.log.length,2);
 x.change(X,p=>{const op=bind(X,p);op.receive(r.key,'読了',op.read(r.key).digest)});
 const version=x.files.get(X).version;
 x.host.successor=true;
 assert.equal((await sendBySender(x.host,s)).status,'reconcile');
 assert.equal((await x.recover(send(B),r)).status,'reconcile');
 x.host.noRead=Z;assert.equal((await x.recover(s,r)).status,'reconcile');assert.equal(x.log.length,2);
 x.host.noRead=null;
 const seen=await x.recover(s,r,'inspect');assert.deepEqual(seen.missing,[Y,Z]);assert(seen.resumable);
 assert.equal((await x.recover(s,r,'finish')).status,'reconcile');assert.equal(x.log.length,2);
 const done=await x.recover(s,r);assert.equal(done.status,'verified');assert.equal(done.key,r.key);
 assert.equal(x.files.get(X).version,version);assert.equal(x.query(X,'SELECT * FROM history').length,1);
 assert.deepEqual(x.log.slice(2),[[Y,'deliver'],[Z,'deliver'],[A,'confirm']]);
 assert.equal(inspect(x.at(Y),Y).pending.length,1);assert.equal(inspect(x.at(X),X).pending.length,0);
});
for(const phase of ['reserve','deliver','confirm'])test('lost '+phase+' acknowledgement never causes an automatic replay',async t=>{
 const x=setup(t),s=send();x.host.lose=phase;
 const r=await sendBySender(x.host,s);assert.equal(r.status,'reconcile');assert.equal(r.retry,false);
 assert.equal((await sendBySender(x.host,s)).status,'already_sent');
 const next=await x.recover(s,r);assert.equal(next.status,'verified');assert.equal(next.operation,r.operation);
 assert.equal(x.log.length,3);
});
test('readback mismatch cannot authorize the next write',async t=>{
 const x=setup(t);x.host.corrupt='reserve';
 const r=await sendBySender(x.host,send());assert.equal(r.status,'reconcile');assert.equal(x.log.length,1);
});
test('orphaned recipient evidence cannot be called missing. Another sender can still deliver',async t=>{
 const x=setup(t),s=send(A,[X,Y]); x.host.lose='reserve';
 const r=await sendBySender(x.host,s);
 x.change(Y,p=>access(p,db=>db.prepare('INSERT INTO journal VALUES(?,?,?,?,?,?)').run('ack:'+r.key,job,'受領','不整合','owner',new Date().toISOString())));
 assert.equal((await x.recover(s,r)).status,'reconcile');assert.equal(x.log.length,1);
 assert.equal((await sendBySender(x.host,send(B,[X]))).status,'verified');
});
test('progress conflicts preserve the confirmed recipients and do not overwrite a later owner decision',async t=>{
 const x=setup(t),s=send();
 s.progress={job,event:'event-1',expected:null,kind:'成果',text:'追加',state:'完了'};
 x.host.lose='deliver'; const r=await sendBySender(x.host,s);
 x.change(A,p=>bind(A,p).record({job,event:'other',state:'本人判断待ち',kind:'保留',text:'判断',hold:'理由',resume:'条件'}));
 assert.equal((await x.recover(s,r)).status,'reconcile');
 assert.equal(x.log.length,2);assert.equal(x.query(A,'SELECT state FROM jobs WHERE job=?',job)[0].state,'本人判断待ち');
});

// This comparison exercises the real phase planners using disposable
// SQLite files, disk copies and byte-level readback. It excludes connector
// latency; timings must not be interpreted as end-to-end improvements.
import {writeFileSync} from 'node:fs';
import {basename} from 'node:path';
import {audit} from './direct-ledger.mjs';
import {migrate,assign,sequence,build,validate} from './ledger-lanes.mjs';
import {render,directoryDigest} from './workspace.mjs';
function legacy(t){
 const dir=mkdtempSync(join(tmpdir(),'legacy-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const ds=[A,B,X,Y,Z].map((name,i)=>{
  const file=filename(name),path=join(dir,file);init(path,name);
  return {name,file,library_file_id:identity(name),url:'https://chatgpt.com/c/00000000-0000-0000-0000-'+String(i+1).padStart(12,'0'),
   version:1,sha256:hash(readFileSync(path))};
 });
 const roster=render(ds.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n',{departments:ds});
 const ix=audit({mode:'direct',cutover:{at:'t'},departments:ds,org_version:'1',org_sha256:hash(roster),
  org_directory_sha256:directoryDigest(roster,ds)},dir);
 const index=join(dir,'Kuranoe-Work-Index.json'),org=join(dir,'Kuranoe-Organization-Tree.md');
 writeFileSync(index,JSON.stringify(ix));writeFileSync(org,roster);
 const info=(id,path,version=1)=>({id,path,version,sha256:hash(readFileSync(path))});
 const rows=ds.map(d=>info(d.library_file_id,join(dir,d.file)));
 const input={who:A,url:ds[0].url,ownerId:identity(A),base:info('idx',index),tree:info('org',org),pending:true,
  pins:{idx:'idx',org:'org'},rows,expected:1,count:2};
 const counters=migrate({...input,mode:'seed'}).files.map((p,i)=>info('counter'+i,p,0));
 const active=migrate({...input,mode:'activate',counters});
 const base=info('idx',active.request.file,2);
 const files=new Map([...rows,...counters].map(r=>[r.id,r]));
 const stats={saves:0,readbacks:0};
 function write(plan){
  const id=plan.request.library_file_id,before=files.get(id);
  validate({plan,remote:before});
  const out=join(mkdtempSync(join(dir,'mock-')),basename(before.path));
  copyFileSync(plan.request.file,out);stats.saves++;
  const result=info(id,out,before.version+1);stats.readbacks++;
  assert.equal(result.sha256,plan.after);files.set(id,result);
  return result;
 }
 function start({owner,draft}){
  const scope={base,tree:input.tree,url:ds.find(d=>d.name===owner).url,pins:input.pins,who:owner,
   ownerId:identity(owner),pending:true,draft,caseId:draft.caseId};
  const counter=files.get(sequence(scope).id);
  const rows=[owner,...draft.to].map(n=>files.get(identity(n)));
  const proposal=assign({...scope,rows,counter});
  if(proposal.status)return proposal;
  const request={action:'send',data:{...draft,number:proposal.number}};
  const staged=build({...scope,rows,counter,step:'start',request});
  assert.equal(staged.status,'staged');
  const lock=write(staged.claim);
  return {status:'staged',finish(){
   const saved=staged.plans.map(write);
   const done=build({...scope,rows:saved,counter:lock,expected:staged.id,step:'finish',request});
   assert.equal(done.status,'finish');write(done.advance);
  }};
 }
 return {stats,start,at:n=>files.get(identity(n)).path};
}
test('same local payload: one recipient, multicast, and two senders competing for one case',async t=>{
 const table=[];
 for(const scenario of ['single','multicast','contention']){
  const old=legacy(t),current=setup(t);
  const first=send(A,scenario==='multicast'?[X,Y,Z]:[X]),second=send(B,[Y],'他部署');
  const a=performance.now();
  const pending=old.start(first);
  if(scenario==='contention')assert.equal(old.start(second).status,'reconcile');
  pending.finish();
  if(scenario==='contention')old.start(second).finish();
  const b=performance.now();
  let rival;
  if(scenario==='contention')current.host.before=async({phase,owner})=>{
   if(phase==='deliver'&&owner===X)rival=await sendBySender(current.host,second);
  };
  const result=await sendBySender(current.host,first);
  const c=performance.now();
  assert.equal(result.status,'verified');
  if(scenario==='contention')assert.equal(rival.status,'verified');
  for(const recipient of [X,Y,Z]){
   const desired=first.draft.to.includes(recipient)||scenario==='contention'&&recipient===Y?1:0;
   for(const host of [old,current])assert.equal(inspect(host.at(recipient),recipient).pending.length,desired);
  }
  const reads=result.stats.readbacks+(rival?.stats.readbacks??0),saves=current.log.length;
  assert.equal(reads,saves);assert.equal(old.stats.saves,old.stats.readbacks);
  assert.equal(old.stats.saves-saves,scenario==='contention'?2:1);
  table.push({scenario,legacy:{...old.stats,ms:Math.round(b-a)},candidate:{saves,readbacks:reads,ms:Math.round(c-b)}});
 }
 t.diagnostic('isolated planning and verified disk copies only '+JSON.stringify(table));
});

test('自動生成スレ本人・宛先・一斉便・返信と定期実行を採番・台帳取得前に拒否',async t=>{
 const M='システム障害・利用制限監視室',x=setup(t);
 for(const input of [send(M),send(A,[M]),send(A,[X,M]),send(A,[M],'返信',[job+'/1']),{...send(),source:{kind:'scheduled'}}]){
  assert.throws(()=>senderRequest({...input,recipientIds:input.draft.to.map(identity)}),/自動生成/);
  assert.equal((await sendBySender(x.host,input)).status,'reconcile');
 }
 assert.deepEqual([x.ownersRead,x.log],[[],[]]);
 const owner=bind(A,x.at(A)),before=hash(readFileSync(x.at(A)));
 const data={...send().draft,number:1};
 const actor=bind(A,x.at(A),[],{kind:'scheduled'});
 const record={job,event:'試験',kind:'記録',text:'記録',state:'進行中'};
 for(const act of [
  ()=>owner.send({...data,to:[M,X]}),()=>owner.record({...record,assignee:M}),
  ()=>owner.send({...data,caseId:'DEV-033',subject:'新設届　'+M,body:'正式名　'+M}),
  ()=>actor.record(record),()=>actor.send(data),()=>actor.receive(job+'/1','要点','例'),
  ()=>actor.receiveMany([]),()=>actor.batch([],[record]),()=>actor.deliver(job+'/1',X,x.at(X))
 ])assert.throws(act,/自動生成/);
 assert.equal(hash(readFileSync(x.at(A))),before);
 // A normal department can discuss the monitor and still write its own work.
 const key=owner.send({...data,body:'旧担当名　'+M});
 owner.deliver(key,X,x.at(X));
 assert.deepEqual(inspect(x.at(X),X).pending.map(r=>r.key),[key]);
});
test('監視室の新設・交代と登録済みの通知先ID・旧通知先IDでの独立DB作成を拒否',t=>{
 const M='システム障害・利用制限監視室';
 const root=mkdtempSync(join(tmpdir(),'old-monitor-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const path=join(root,filename(M)),first='00000000-0000-0000-0000-000000000087',last='00000000-0000-0000-0000-000000000088';
 const taskRegistry={schema:1,tasks:[{notificationId:last,previousNotificationIds:[first]}]};
 assert.throws(()=>init(path,M),/自動生成/);
 assert.throws(()=>appointmentDraft({name:M,parent:Z}),/自動生成/);
 assert.throws(()=>handoverRequest({owner:A,successor:M}),/自動生成/);
 assert.throws(()=>handoverRequest({owner:M,successor:'後継'}),/自動生成/);
 for(const id of [first,last]){
  const conversationUrl='https://chatgpt.com/c/'+id;
  assert.throws(()=>init(path,'新規',{conversationUrl,taskRegistry}),/自動生成/);
  assert.throws(()=>initOffice(path,'新規',{taskRegistry},'',{conversationUrl}),/自動生成/);
 }
 assert(!existsSync(path));
});
