import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {join,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,copyFileSync,chmodSync,readdirSync} from 'node:fs';
import {hash,init,filename,bind} from './work-ledger.mjs';
import {directoryDigest,render} from './workspace.mjs';
import {checkOffice,hydrate,seal,sealed,validate} from './ledger-lanes.mjs';
import {stagedLedger} from './sender-shape.mjs';
import {readState} from './sender-cutover.mjs';
import {stageOwner} from './sender-stage.mjs';
import policy from './project-policy.cjs';
const epoch='a'.repeat(64),stamp=policy.current().stamp;
const url=i=>'https://chatgpt.com/c/00000000-0000-0000-0000-00000000000'+i;
const shaFile=r=>hash(readFileSync(r.path));
const proof=(id,path,version=1)=>({id,path,version,sha256:hash(readFileSync(path))});
const cli=input=>JSON.parse(execFileSync(process.execPath,['--experimental-sqlite','--disable-warning=ExperimentalWarning',
 join(import.meta.dirname,'sender-stage.mjs')],{input:JSON.stringify(input),encoding:'utf8'}));
function edit(path,fn){
 const db=new DatabaseSync(path);
 try{fn(db)}finally{db.close()}
}
function fixture(t,who='開発統括',old=false){
 const dir=mkdtempSync(join(tmpdir(),'owner-stage-test-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const other='取締役会',file=name=>join(dir,filename(name)),ownerId='owner';
 const departments=[who,other].map((name,i)=>{
  init(file(name),name);
  return {name,file:filename(name),library_file_id:i?'other':ownerId,url:url(i)};
 });
 const me=bind(who,file(who)),sender=bind(other,file(other));
 for(const number of [1,2]){
  const key=sender.send({caseId:'DEV-040',number,to:[who],subject:'試験',body:'架空の便'+number});
  const digest=sender.deliver(key,who,file(who));
  if(number===1)me.receive(key,'受領済み',digest);
 }
 me.record({event:'frozen',job:'DEV-041',kind:'記録',state:'凍結',text:'凍結を維持'});
 me.record({event:'waiting',job:'DEV-042',kind:'記録',state:'本人判断待ち',text:'保留',hold:'判断待ち',resume:'確認後'});
 edit(file(who),db=>{
  db.exec(`CREATE TABLE lane_office(id INTEGER PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE daily(op TEXT,day TEXT,val INTEGER,PRIMARY KEY(day,op)) WITHOUT ROWID;
    INSERT INTO daily VALUES('read','2026-12-16',1),('save','2026-12-16',2);`);
  db.prepare('INSERT INTO lane_office VALUES(1,?)').run(JSON.stringify({ownerId,who,operation:'a'.repeat(64),
   from:url(2),to:old?url(3):url(0),version:1,successor:'試験2'}));
 });
 for(const d of departments)d.anchor={version:1,sha256:hash(readFileSync(file(d.name)))};
 const pairs=[{owner:who,workspace:'2'.repeat(64),event:'3'.repeat(64)}];
 seal(file(who),{owner:who,id:ownerId,epoch,version:2,operation:'4'.repeat(64),previous:departments[0].anchor.sha256,pairs});
 const ledger=proof(ownerId,file(who),2),pins={org:'org',idx:'idx'};
 const body=render(departments.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n',{departments});
 const path=join(dir,'Kuranoe-Organization-Tree.md');
 writeFileSync(path,body);
 const tree=proof(pins.org,path),ix={mode:'direct',cutover:{at:'test'},departments,
  org_version:'1',org_sha256:tree.sha256,org_directory_sha256:directoryDigest(body,departments),
  lanes:{schema:1,epoch,counters:[{id:'c0'},{id:'c1'}]}};
 const index=()=>{const f=join(dir,'Kuranoe-Work-Index.json');writeFileSync(f,JSON.stringify(ix));return proof(pins.idx,f)};
 const s={base:index(),tree,ledger,pins,who,url:url(0),ownerId,stamp,
  source:{kind:'manual',designatedOwner:who,conversationUrl:url(0)},
  message:{stamp,text:'次',options:{quoted:false,inEnvelope:false,awaitingNumber:false}}};
 function readback({plan,operation}){
  const p=join(mkdtempSync(join(dir,'read-')),basename(ledger.path));
  copyFileSync(plan.request.file,p);chmodSync(p,0o600);
  return {...s,previous:ledger,ledger:proof(ownerId,p,ledger.version+1),expected:operation};
 }
 return {s,ix,index,dir,pairs,other,file,sender,readback};
}

test('巡回の次で旧番号のまま自台帳を一度だけ準備。全件、着任、月別履歴と版を再読し、旧方式で継続',t=>{
 const {s,ix,pairs,other,file,sender,readback}=fixture(t);
 const otherHash=hash(readFileSync(file(other)));
 s.message.text='次。 // 2026-12-16 10:00 JST R-1';
 const result=cli(s),{operation,plan}=result;
 assert.equal(result.status,'staged');assert.match(operation,/^[a-f0-9]{64}$/);
 assert.equal(plan.action,'stageOwner');assert.equal(plan.phase,'lane');
 assert.equal(plan.request.library_file_id,s.ownerId);assert.equal(plan.request.expected_current_version,2);
 assert.equal(validate({plan,remote:s.ledger}),plan);
 for(const r of [s.base,s.tree,s.ledger])assert.deepEqual(proof(r.id,r.path,r.version),r);
 assert.equal(hash(readFileSync(file(other))),otherHash);assert.equal(stagedLedger(s.ledger.path),false);
 const saved=readback(result),r=saved.ledger;
 assert.deepEqual(cli(saved),{status:'ready',operation});
 assert.equal(sealed(r.path).previous,s.ledger.sha256);assert.equal(sealed(r.path).operation,operation);
 assert.deepEqual(hydrate(ix,ix.departments[0],r).pairs,pairs);checkOffice(s,r);
 assert.equal(readState(r,epoch).digest,readState(s.ledger,epoch).digest);
 assert.deepEqual(stageOwner({...s,ledger:r}),{status:'ready'});
 const key=sender.send({caseId:'DEV-040',number:3,to:[s.who],subject:'通常連絡',body:'旧番号の追加'});
 const digest=sender.deliver(key,s.who,r.path);
 const me=bind(s.who,r.path);
 assert(me.receive(key,'追加分',digest));
 assert.equal(me.send({caseId:'DEV-040',number:4,to:[other],subject:'返信',body:'回答',parents:[key]}),'DEV-040/4');
 assert(stagedLedger(r.path));
});

test('既定の処理合図と業務改善室の順次進行に限定。選択・引用・通常文では書き出さない',t=>{
 const {s,dir}=fixture(t);
 for(const text of ['一覧','順次進行','1','次です','「次」','コマンド','次 // 巡回\n指示','完了せり']){
  assert.equal(stageOwner({...s,message:{...s.message,text}}).status,'skip');
 }
 for(const flag of ['quoted','inEnvelope','awaitingNumber']){
  assert.equal(stageOwner({...s,message:{stamp,text:'２。',options:{[flag]:true}}}).status,'skip');
 }
 assert(!readdirSync(dir).some(n=>n.startsWith('sender-stage-')));
 for(const text of ['２。','次の送り状','次 // 巡回']){
  assert.equal(stageOwner({...s,message:{...s.message,text}}).status,'staged');
 }
 assert.equal(stageOwner({...s,message:{stamp,text:'次',options:{awaitingNumber:true}}}).status,'staged');
 const b=fixture(t,'業務改善室');
 b.s.message.text='順次進行。';
 assert.equal(stageOwner(b.s).status,'staged');
});

test('権限・固定ID・登録・予約・受領元・版と設定印が不一致なら停止して原本を維持',t=>{
 const {s,dir,ix,index}=fixture(t);
 for(const change of [x=>x.stamp='0'.repeat(64),x=>x.message.stamp='0'.repeat(64),x=>x.source.kind='scheduled',
  x=>x.source.designatedOwner='他部署',x=>x.source.conversationUrl=url(1),x=>x.source.stopped=true,
  x=>x.source.test=true,x=>x.source.revoked=true,x=>x.source.acting=true,x=>x.source.succession={},
  x=>x.pending=true,x=>x.titleHint=true,x=>x.confirmedUrl=url(1),x=>x.pins.idx='elsewhere',
  x=>x.ownerId='other',x=>x.ledger.version++,x=>x.ledger.version--,x=>x.ledger.sha256='b'.repeat(64),
  x=>x.tree.version++,x=>x.tree.id='bad',x=>x.base.sha256='c'.repeat(64)]){
  const input=structuredClone(s);change(input);
  assert.deepEqual(stageOwner(input),{status:'stopped',retry:false});
 }
 assert.equal(stageOwner(fixture(t,'開発統括',true).s).status,'stopped');
 ix.operation={owner:s.who};assert.equal(stageOwner({...s,base:index()}).status,'stopped');
 delete ix.operation;ix.departments[0].frozen=true;
 assert.equal(stageOwner({...s,base:index()}).status,'stopped');
 assert(!readdirSync(dir).some(n=>n.startsWith('sender-stage-')));
 assert.equal(shaFile(s.ledger),s.ledger.sha256);
});

test('再読は元版と操作IDに拘束。未保存、版違い、再封印後の業務データ変更も再試行しない',t=>{
 const {s,dir,readback}=fixture(t);
 const saved=readback(stageOwner(s)),count=()=>readdirSync(dir).filter(n=>n.startsWith('sender-stage-')).length;
 assert.equal(count(),1);
 for(const change of [x=>delete x.expected,x=>delete x.previous,x=>x.expected='1'.repeat(64),
  x=>x.previous.id='other',x=>x.ledger=x.previous,x=>x.base.version++,x=>x.ledger.version++,
  x=>x.previous.version--,x=>x.previous.sha256='0'.repeat(64),x=>x.message.text='一覧']){
  const input=structuredClone(saved);change(input);
  assert.deepEqual(stageOwner(input),{status:'stopped',retry:false});
 }
 const r=saved.ledger,metadata=sealed(r.path);
 edit(r.path,db=>db.exec('UPDATE daily SET val=val+1'));
 seal(r.path,metadata);r.sha256=shaFile(r);
 assert.deepEqual(stageOwner(saved),{status:'stopped',retry:false});
 assert.equal(count(),1);
});
