// All ledgers, receipts, operations and archives in this test are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,copyFileSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {bind,init,filename,hash} from './work-ledger.mjs';
import {audit,stage} from './direct-ledger.mjs';
import {counterName,migrate} from './ledger-lanes.mjs';
import {directoryDigest,render} from './workspace.mjs';
import {senderSchema,sendBySender,recoverBySender} from './sender-delivery.mjs';
import {migrateMail} from './sender-migration.mjs';

const [a,b,x,spare]=['開発統括','業務改善室','取締役会','試験室'];
const names=[a,b,x,spare],index='Kuranoe-Work-Index.json',job='DEV-048',epoch=hash('fixture');
const id=n=>'id-'+n,code=n=>'ABXY'[names.indexOf(n)],key=n=>job+'/'+code(n)+'1';
const sha=p=>hash(readFileSync(p)),load=dir=>JSON.parse(readFileSync(join(dir,index)));
const save=(p,data)=>writeFileSync(p,JSON.stringify(data));
const backup=(...args)=>execFileSync('python3',['-I',join(import.meta.dirname,'ledger-backup.py'),...args],{stdio:'pipe'});
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'sender-backup-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const at=f=>join(root,f),path=n=>at(filename(n)),actor=n=>bind(n,path(n),names);
 const ver=new Map(names.map(n=>[n,1]));
 const touch=n=>ver.set(n,ver.get(n)+1);
 const edit=(n,fn)=>{const db=new DatabaseSync(path(n));try{fn(db);touch(n)}finally{db.close()}};
 const receipt=(id,path,version=1)=>({id,path,version,sha256:sha(path)});
 const read=owner=>({owner,...receipt(id(owner),path(owner),ver.get(owner))});
 const departments=names.map((name,i)=>{
  init(path(name),name);
  return {name,file:filename(name),library_file_id:id(name),url:'https://chatgpt.com/c/00000000-0000-0000-0000-00000000000'+i};
 });
 const old=actor(a).send({caseId:job,number:1,to:[x],subject:'旧便',body:'本文'});
 actor(a).deliver(old,x,path(x));
 const org=at('Kuranoe-Organization-Tree.md'),text=render(departments.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n',{departments});
 writeFileSync(org,text);
 const counters=[0,1].map(slot=>{
  const next=slot===parseInt(hash(job).slice(0,8),16)%2?{[job]:2}:{};
  const p=at(counterName(epoch,slot)),body={epoch,slot,next,revision:0,pending:{}};
  save(p,{body,digest:hash(JSON.stringify(body))});return receipt('slot-'+slot,p);
 });
 const assignments=names.map(n=>({id:id(n),code:code(n)}));
 function snapshot(modern=true){
  const rows=names.map(read);
  const ix={mode:'direct',cutover:{at:'t'},project:'fixture',source:'test',org_version:'1',org_sha256:hash(text),
   org_directory_sha256:directoryDigest(text,departments),lanes:{schema:modern?2:1,epoch,counters:counters.map(({path,...r})=>r)},
   departments:departments.map((d,i)=>({...d,anchor:{version:rows[i].version,sha256:rows[i].sha256}}))};
  if(modern)ix.senderMode={schema:1,phase:'active',assignments,prior:assignments};
  save(at(index),ix);
  return migrate({base:receipt('idx',at(index)),tree:receipt('org',org),rows,counters,pins:{idx:'idx',org:'org'},
   who:a,ownerId:id(a),url:departments[0].url,mode:'export',expected:1}).dir;
 }
 const previous=snapshot(false);
 save(join(previous,'manifest.json'),{indexVersion:1});
 for(const n of names)edit(n,db=>{migrateMail(db);db.exec(senderSchema)});
 const host={read,authorize:()=>true,resolve:id,seal:()=>true,
  commit({owner,expected,path:src,phase}){
   if(host.interrupt&&phase==='confirm')throw Error('pause before confirmation');
   assert.deepEqual(read(owner),expected);copyFileSync(src,path(owner));touch(owner);return read(owner);
  }};
 const send=async(owner,body='本文',progress=null)=>{
  const scope={owner,ownerId:id(owner),epoch,code:code(owner)};
  const r=await sendBySender(host,{...scope,progress,draft:{caseId:job,to:[x],subject:'新便',body,parents:owner===a?[old]:[]}});
  assert.equal(r.status,host.interrupt?'reconcile':'verified');
  return ()=>recoverBySender(host,{...scope,mode:'finish',operation:r.operation});
 };
 return {at,snapshot,previous,send,host,edit,actor,assignments,touch};
}
test('正式な書出しで旧1・A1・B1と保留中の進捗を完全保存し、受領後の差分を復元する',async t=>{
 const f=fixture(t),{at,host}=f;
 await f.send(a);
 host.interrupt=true;
 const finish=await f.send(b,'進捗あり',{job,event:'e',kind:'確認',text:'試験',state:'完了',expected:null});
 // All recipient copies exist, but the sender still has not confirmed.
 assert.throws(()=>f.snapshot(),/unconfirmed sender delivery/);
 host.interrupt=false;host.deferProgress=true;
 assert.equal((await finish()).deferred.status,'waiting');
 const first=f.snapshot(),ix=load(first);
 assert.deepEqual(ix.departments[2].pendingKeys,[job+'/1',key(a),key(b)]);
 assert.deepEqual(ix.nextNumbers,{[job]:2});assert.equal(ix.senderEpoch,epoch);
 assert.equal(ix.senderOverview.total.letters,3);
 assert.throws(()=>stage(ix,first,a,ix.departments[0].url,{action:'record',data:{}},at('stage')),/offline sender snapshot/);
 backup('save','full',first,f.previous,f.previous,'2',at('full.zip'));
 backup('restore',at('full.zip'),at('base'));
 await f.send(a,'2便目');
 f.actor(x).receive(key(a),'受領済み',f.actor(x).read(key(a)).digest);f.touch(x);
 const second=f.snapshot(),end=load(second);
 assert.deepEqual(end.nextNumbers,{[job]:2});
 assert.deepEqual(end.departments[2].pendingKeys,[job+'/1',key(b),job+'/A2']);
 backup('save','delta',second,at('base'),at('base'),'3',at('delta.zip'));
 backup('restore',at('delta.zip'),at('restored'),at('base'));
 for(const file of [index,...names.map(filename)])assert.deepEqual(readFileSync(join(second,file)),readFileSync(join(at('restored'),file)));
 f.edit(b,db=>db.exec("UPDATE sender_deferred_progress SET deferred='2026-01-01T00:00:00Z'"));
 assert.throws(()=>backup('save','full',f.snapshot(),at('restored'),at('base'),'4',at('changed.zip')),/sender_deferred_progress/);
 assert(!existsSync(at('changed.zip')));
 f.edit(b,db=>db.exec("DELETE FROM sender_deferred_progress"));
 assert.throws(()=>f.snapshot(),/missing sender progress or deferral/);
});
test('発行元と宛先の固定ID・世代・対応表・送信証跡・集計を独立照合する',async t=>{
 const f=fixture(t);await f.send(a);
 const dir=f.snapshot();
 for(const change of [ix=>delete ix.senderMode,ix=>delete ix.senderEpoch,ix=>ix.senderEpoch=hash('other'),
  ix=>ix.senderMode.assignments[0].code='Z',ix=>ix.senderOverview.unreceived.pop(),
  ...[0,2].map(i=>ix=>ix.departments[i].library_file_id=ix.senderMode.assignments[i].id=ix.senderMode.prior[i].id='replaced')]){
  const ix=load(dir);change(ix);
  assert.throws(()=>audit(ix,dir));
 }
 f.assignments[3].code='Z';
 save(join(dir,'manifest.json'),{indexVersion:2});
 assert.throws(()=>backup('save','full',f.snapshot(),dir,dir,'3',f.at('changed.zip')),/sender assignment changed/);
 f.edit(a,db=>db.exec('DELETE FROM sender_delivery'));
 assert.throws(()=>f.snapshot());
});
test('未移行や未検証のテーブルを有効な台帳として扱わない',t=>{
 const f=fixture(t);
 f.edit(spare,db=>db.exec('DROP TABLE sender_deferred_progress'));
 assert.throws(()=>f.snapshot(),/unknown sender schema/);
 f.edit(spare,db=>db.exec('DROP TABLE sender_delivery'));
 assert.throws(()=>f.snapshot(),/incomplete sender migration/);
});
test('切替時の対応表とその後の増設を区別し、確認した進捗の消失を拒否する',async t=>{
 const f=fixture(t);
 await f.send(b,'通常記録',{job,event:'done',kind:'記録',text:'確認済み',state:'完了',expected:null});
 const dir=f.snapshot(),ix=load(dir),m=ix.senderMode;
 const backups=load(f.previous).departments.slice(0,3).map(({library_file_id:id,file,version,sha256})=>({id,file,version,sha256}));
 Object.assign(m,{legacyJob:'DEV-033',origin:{id:'idx'},tree:{id:'org'},counters:[{id:'slot-0'},{id:'slot-1'}],
  backups,initialAssignments:structuredClone(m.assignments.slice(0,3))});
 m.cutoverId=hash(JSON.stringify([epoch,m.origin,m.tree,m.counters,m.backups,m.initialAssignments]));
 assert.equal(audit(ix,dir).letters,2);
 m.prior[1].code=m.assignments[1].code='Z';
 assert.throws(()=>audit(ix,dir),/cutover assignment changed/);
 f.edit(b,db=>db.exec("DELETE FROM journal WHERE event='job:done'"));
 assert.throws(()=>f.snapshot(),/missing sender progress or deferral/);
});
