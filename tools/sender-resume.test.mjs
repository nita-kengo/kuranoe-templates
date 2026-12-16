import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {bind,filename,hash,init} from './work-ledger.mjs';
import {counterName} from './ledger-lanes.mjs';
import {senderRequest,senderSchema} from './sender-delivery.mjs';
import {migrateMail} from './sender-migration.mjs';
import {directoryDigest,render} from './workspace.mjs';
import {view} from './turn-view.mjs';
import flow from './handover-flow.cjs';

const who='開発統括',to='取締役会',job='DEV-048',key=job+'/統1',epoch='e'.repeat(64);
const url=i=>'https://chatgpt.com/c/00000000-0000-0000-0000-00000000000'+i;
const progress={job,event:'done',state:'完了',text:'試験結果',kind:'記録',expected:null};
function fixture(t,{legacy=false,lock=false}={}){
 const dir=mkdtempSync(join(tmpdir(),'sender-resume-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=n=>join(dir,filename(n)),ownerId='id-0';
 const departments=[who,to].map((name,i)=>{
  init(file(name),name);
  return {name,url:url(i),library_file_id:'id-'+i,file:filename(name)};
 });
 const owner=bind(who,file(who)),recipient=bind(to,file(to));
 const notice=owner.send({caseId:'DEV-033',number:1,to:[to],subject:'通常交代届　試験2',body:'後継直通URL　'+url(0)});
 function edit(fn,name=who){
  const db=new DatabaseSync(file(name));
  try{fn(db)}finally{db.close()}
 }
 edit(db=>{
  db.exec('CREATE TABLE lane_office(id INTEGER PRIMARY KEY,body TEXT NOT NULL)');
  db.prepare('INSERT INTO lane_office VALUES(1,?)').run(JSON.stringify({who,ownerId,operation:'b'.repeat(64),
   from:url(2),to:url(0),version:1,successor:'試験2',notice,reviewRequired:true}));
 });
 if(!legacy)for(const name of [who,to])edit(db=>{migrateMail(db);db.exec(senderSchema)},name);
 const proof=(id,path)=>({id,path,version:1,sha256:hash(readFileSync(path))});
 const write=(id,name,data)=>{
  const path=join(dir,name);writeFileSync(path,data);return proof(id,path);
 };
 const old={key:job+'/1',operation:'a'.repeat(64)};
 const reviewCounters=[0,1].map(slot=>{
  const pending=lock&&parseInt(hash(job).slice(0,8),16)%2===slot?{[job]:{number:1,id:old.operation,who}}:{};
  const body={epoch,slot,revision:0,next:{},pending};
  return write('seq'+slot,counterName(epoch,slot),JSON.stringify({body,digest:hash(JSON.stringify(body))}));
 });
 const tree=write('org','Kuranoe-Organization-Tree.md',render(departments.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+
  '\n## 担当リポジトリ\n架空の試験用\n',{departments}));
 const ix={mode:'direct',cutover:{at:'test'},departments,org_version:'1',org_sha256:tree.sha256,
  org_directory_sha256:directoryDigest(readFileSync(tree.path,'utf8'),departments),
  lanes:{schema:legacy?1:2,epoch,counters:reviewCounters.map(({path,...r})=>r)}};
 if(!legacy)ix.senderMode={schema:1,phase:'active',prior:[],assignments:[{id:ownerId,code:'統'},{id:'id-1',code:'役'}]};
 const binding={who,ownerId,pins:{idx:'idx',org:'org'},url:url(0)};
 const origin={kind:'manual',designatedOwner:who,conversationUrl:url(0)};
 async function read(extra={}){
  const ledger=proof(ownerId,file(who));
  for(const d of departments)d.anchor={version:1,sha256:hash(readFileSync(file(d.name)))};
  const base=write('idx','Kuranoe-Work-Index.json',JSON.stringify(ix));
  const result=await view({...binding,base,tree,ledger,privateDir:dir,purpose:'resume',finalCheck:true,
   source:origin,reviewCounters,...extra});
  assert.equal(ledger.sha256,hash(readFileSync(file(who))));
  return result;
 }
 function reserve(p=null){
  const subject='試験',body='非公開の本文';
  const {operation,request}=senderRequest({owner:who,ownerId,epoch,code:'統',recipientIds:['id-1'],progress:p,
   draft:{caseId:job,to:[to],subject,body}});
  const original=['案件 '+job+' ／ 便 統1 ／ 未処理','送信元　'+who,'宛先　'+to,'件名　'+subject,body].join('\n');
  edit(db=>{
   db.prepare('INSERT INTO mail VALUES(?,?,?,?,?,?,?,?)').run(key,job,1,who,'件名　'+subject,original,hash(original),'direct');
   db.prepare("INSERT INTO route VALUES(?,?,'out')").run(key,to);
   db.prepare("INSERT INTO sender_delivery VALUES(?,?,?,?,?,?,'pending',?,NULL)")
    .run(operation,job,'統',1,key,JSON.stringify(request),'2026-12-16T00:00:00Z');
  });
  return {key,operation};
 }
 const confirm=defer=>edit(db=>{
  db.exec("UPDATE sender_delivery SET phase='confirmed',confirmed=created");
  if(defer)db.exec('INSERT INTO sender_deferred_progress SELECT operation,confirmed FROM sender_delivery');
 });
 const state={options:{binding,origin,context:{}},seen:[],command:'other'};
 const turn={inspect:async()=>({...await read(),repositories:{status:'unregistered'},alerts:{status:'checked',fresh:[]}})};
 const check=()=>flow.run({state,turn,step:'resume',data:{key:notice}});
 return {owner,recipient,file,edit,read,check,old,reserve,confirm,ix};
}

test('旧方式のみの現任と、旧予約・部署別未確定が併存する現任の最終点検',async t=>{
 const old=fixture(t,{legacy:true,lock:true});
 assert.deepEqual((await old.read()).resume.reservations,[old.old]);
 const f=fixture(t,{lock:true}),pending=f.reserve();
 assert.deepEqual((await f.read({reviewCounters:undefined})).needCounters,['seq0','seq1']);
 assert.equal((await f.read({finalCheck:false})).resume.reservations,undefined);
 assert.equal((await f.read({source:{kind:'manual',designatedOwner:who,conversationUrl:url(2)}})).resume.current,false);
 const r=await f.check();
 assert.deepEqual(r.followUp.reservations,[f.old,pending]);
 assert.equal(r.followUp.status,'recheck');assert.equal(r.canAskCommand,false);
});

test('同番の受領履歴や配達先の受領があっても、送信元の確定まで新便の予約を維持',async t=>{
 const f=fixture(t);
 const old=f.recipient.send({caseId:job,number:1,to:[who],subject:'旧便',body:'試験'});
 f.owner.receive(old,'受領済',f.recipient.deliver(old,who,f.file(who)));
 const pending=f.reserve();
 f.recipient.receive(key,'宛先の受領',f.owner.deliver(key,to,f.file(to)));
 const r=await f.read();
 assert.deepEqual(r.resume.reservations,[pending]);assert.equal(r.pending,0);
 assert.deepEqual(r.resume.receiptReview,[]);assert.deepEqual(r.resume.finished,[]);
 f.confirm(false);
 assert.deepEqual((await f.read()).resume.reservations,[]);
});

test('留保進捗は一致する本人記録の再読まで完了不可。別の完了記録と同名イベントの衝突を区別',async t=>{
 for(const conflict of [true,false]){
  const f=fixture(t),pending=f.reserve(progress);
  f.confirm(true);
  const waiting={...pending,job,event:progress.event,progress:'waiting'};
  const blocked=await f.check();
  assert.deepEqual(blocked.followUp.reservations,[waiting]);
  assert.equal(blocked.followUp.status,'recheck');assert.equal(blocked.canAskCommand,false);
  f.owner.record({...progress,event:'other'});
  assert(!(await f.read()).resume.finished.includes(job));
  f.owner.record(conflict?{...progress,text:'異なる記録'}:progress);
  const r=await f.read();
  assert.equal(r.resume.finished.includes(job),!conflict);
  assert.deepEqual(r.resume.reservations,conflict?[{...waiting,progress:'conflict'}]:[]);
  assert.equal((await f.check()).followUp.status,conflict?'recheck':'review');
 }
});

test('未確定操作の破損、部署コードの相違、移行済み台帳の欠損を空の予約としない',async t=>{
 const f=fixture(t);f.reserve();
 f.ix.senderMode.assignments[0].code='異';
 await assert.rejects(f.read(),/sender reservation mismatch/);
 f.ix.senderMode.assignments[0].code='統';
 f.edit(db=>db.exec("UPDATE sender_delivery SET operation='invalid'"));
 await assert.rejects(f.read());
 f.edit(db=>db.exec('DROP TABLE sender_deferred_progress'));
 await assert.rejects(f.read(),/incomplete sender tables/);
 f.edit(db=>db.exec('DROP TABLE sender_delivery'));
 await assert.rejects(f.read(),/incomplete sender tables/);
});
