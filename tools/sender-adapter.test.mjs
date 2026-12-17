import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync,copyFileSync,readFileSync,writeFileSync,chmodSync} from 'node:fs';
import {basename,join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {init,filename,hash,bind,inspect} from './work-ledger.mjs';
import {senderSchema,deferredProgress} from './sender-delivery.mjs';
import {migrateMail} from './sender-migration.mjs';
import {hydrate,validate,registry,seal,observe,counterName} from './ledger-lanes.mjs';
import {render,directoryDigest} from './workspace.mjs';
import {dispatchSender} from './sender-adapter.mjs';
import policy from './project-policy.cjs';
import writer from './ledger-writer.cjs';

const [owner,x,y,other]=['開発統括','取締役会','業務改善室','システム管理部門'];
const job='DEV-048',project='g-p-'+'f'.repeat(32);
const main={mode:'send',draft:{caseId:job,to:[x],subject:'一般連絡',body:'架空の試験'}};
const url=i=>'https://chatgpt.com/c/00000000-0000-0000-0000-'+String(i).padStart(12,'0');
function dbAt(p,fn){
 const db=new DatabaseSync(p);
 try{return fn(db)}finally{db.close()}
}
function setup(t,opt={}){
 const dir=mkdtempSync(join(tmpdir(),'sender-adapter-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const map=new Map(),saved=[],reads=[],approvals=[];
 const add=(id,path,version=1)=>map.set(id,{id,path,version,sha256:hash(readFileSync(path))});
 const names=[owner,x,y,other],codes=['統','役','改','管'];
 const departments=names.map((name,i)=>{
  const file=filename(name),p=join(dir,file),id='ledger-'+i;
  init(p,name);
  if(name!==opt.old)dbAt(p,db=>{
   migrateMail(db);db.exec(senderSchema);
   if(opt.office&&name===owner){
    db.exec('CREATE TABLE lane_office(id INTEGER PRIMARY KEY,body TEXT NOT NULL)');
    db.prepare('INSERT INTO lane_office VALUES(1,?)').run(JSON.stringify(opt.office));
   }
  });
  if(name===opt.protected)bind(name,p).record({event:'blocked',job,kind:'確認',text:'架空',state:'凍結'});
  add(id,p);
  return {name,file,library_file_id:id,url:url(i+1),anchor:{version:1,sha256:map.get(id).sha256}};
 });
 const org=render(departments.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n',{departments});
 const assignments=departments.map((d,i)=>({id:d.library_file_id,code:codes[i]}));
 const ix={mode:'direct',cutover:{at:'t'},org_version:'1',org_sha256:hash(org),org_directory_sha256:directoryDigest(org,departments),
  departments,org_project:project,lanes:{schema:2,epoch:'a'.repeat(64),counters:[{id:'counter1'},{id:'counter2'}]},
  senderMode:{schema:1,phase:'active',assignments,prior:structuredClone(assignments)}};
 opt.index?.(ix);
 const tree=join(dir,'Kuranoe-Organization-Tree.md'),index=join(dir,'Kuranoe-Work-Index.json');
 writeFileSync(tree,org);writeFileSync(index,JSON.stringify(ix));add('tree',tree);add('idx',index);
 const scope={binding:{who:owner,ownerId:'ledger-0',url:url(1),pins:{org:'tree',idx:'idx'}},
  origin:{kind:'manual',designatedOwner:owner,conversationUrl:url(1)},stamp:policy.current().stamp,expiresAt:Date.now()+60000};
 const io={
  read:async id=>{reads.push(id);return {...map.get(id)}},
  authorize:async f=>{approvals.push(f);return !io.denied&&(!io.denyPhase||io.denyPhase!==f.phase)},
  current:async required=>({required,rows:required.map(({id})=>{
   const r=map.get(id);return {...r,file:basename(r.path)};
  })}),
  replaceLane:async(plan,remote,guards,operation)=>{
   if(io.conflict===remote.id)map.get('idx').version++;
   return writer({read:io.read,verify:()=>validate({plan,remote}),latest:()=>io.current([remote,...guards]),
    log:()=>{},mark:()=>{},tools:{mcp__codex_apps__library_replace_library_file:async req=>{
     const {library_file_id:id,expected_current_version:v}=req;
     assert.equal(v,map.get(id).version);
     const target=join(mkdtempSync(join(dir,'save-')),basename(req.file));
     copyFileSync(req.file,target);chmodSync(target,0o600);add(id,target,v+1);saved.push(id);
     if(io.lose===id){io.lose=null;throw Error('missing acknowledgment')}
     return {structuredContent:{library_file_id:id,current_version_number:v+1}};
    }}},{phase:'lane',remote,intent:{id:operation,action:'send'}});
  }
 };
 const transition=()=>{
  const successor='担当2',href='https://chatgpt.com/g/'+project+'/c/'+url(11).split('/').at(-1);
  const observation={project,complete:true,prior:[url(1)],rows:[{name:successor,href}],opened:{name:successor,href,userMatched:true}};
  return {...scope,binding:{...scope.binding,pending:true},origin:{...scope.origin,conversationUrl:url(11),succession:{
   project,ownerId:scope.binding.ownerId,successor,confirmedTitle:successor,expectedOffice:null,observation}}};
 };
 return {map,io,scope,ix,transition,reads,saved,approvals,call:(input=main,auth=scope)=>dispatchSender(io,auth,input)};
}

test('実封印と版指定の保存、再読、独立した指示確認。宛先以外と旧採番は読まない',async t=>{
 const {map,ix,call,scope,saved,reads,approvals}=setup(t);
 const r=await call();
 assert.equal(r.status,'verified');assert.equal(r.key,job+'/統1');
 assert.deepEqual(saved,['ledger-0','ledger-1','ledger-0']);
 assert.equal(reads.length,7);
 assert.deepEqual(new Set(reads),new Set(['idx','tree','ledger-0','ledger-1']));
 assert(approvals.every(a=>a.operation===r.operation));
 const check=registry({...scope.binding,source:scope.origin,base:map.get('idx'),tree:map.get('tree')});
 assert.deepEqual(check,ix);
 for(const d of ix.departments)hydrate(check,d,map.get(d.library_file_id));
 const item=inspect(map.get('ledger-1').path,x).pending;
 assert.deepEqual(item.map(m=>m.key),[r.key]);
 const prior=await call();assert.equal(prior.status,'already_sent');assert.equal(saved.length,3);
});

test('未移行・権限不足・保護・期限・設定印・識別子の変更を拒否',async t=>{
 for(const opt of [{old:owner},{old:x},{protected:x},{protected:owner},
  {index:i=>delete i.senderMode},{index:i=>i.lanes.schema=1},{index:i=>i.senderMode.phase='prepared'},
  {index:i=>i.senderMode.assignments[0].code='新'},{index:i=>i.departments[1].frozen=true}]){
  const f=setup(t,opt);
  assert.notEqual((await f.call()).status,'verified');assert.equal(f.saved.length,0);
 }
 const f=setup(t);
 for(const change of [s=>s.origin.stopped=true,s=>s.origin.quoted=true,s=>s.origin.revoked=true,s=>s.origin.kind='scheduled',
  s=>s.stamp='x',s=>s.origin.designatedOwner=x,s=>s.origin.conversationUrl=url(5),s=>s.expiresAt=Date.now()-1,
  s=>s.binding.ownerId='ledger-1',s=>s.binding.pending=true]){
  const scope=structuredClone(f.scope);change(scope);
  assert.equal((await f.call(main,scope)).status,'stopped');
 }
 for(const draft of [{caseId:'DEV-033'},{subject:'通常交代届　担当2'},{body:'新設照合　架空'}]){
  assert.equal((await f.call({mode:'send',draft:{...main.draft,...draft}})).status,'stopped');
 }
 f.io.denied=true;assert.equal((await f.call()).status,'reconcile');
 assert.equal(f.saved.length,0);
});
test('送信直前の索引変更、撤回、封印不一致で先の保存を行わない',async t=>{
 const a=setup(t);a.io.conflict='ledger-0';
 assert.equal((await a.call()).status,'reconcile');assert.equal(a.saved.length,0);
 const f=setup(t);f.io.denyPhase='deliver';
 assert.equal((await f.call()).status,'reconcile');assert.deepEqual(f.saved,['ledger-0']);
 const r=f.map.get('ledger-0');
 dbAt(r.path,db=>db.exec('PRAGMA user_version=20'));r.sha256=hash(readFileSync(r.path));
 assert.equal((await f.call()).status,'stopped');assert.equal(f.saved.length,1);
});
test('公開待ちで前任を拒否、同一担当で現任の権限だけを確認',async t=>{
 const office={who:owner,ownerId:'ledger-0',operation:'c'.repeat(64),version:1,from:url(1),to:url(9),successor:'担当2',project};
 const f=setup(t,{office});
 assert.equal((await f.call()).status,'stopped');
 const acting=structuredClone(f.scope);
 acting.origin.acting=true;acting.origin.conversationUrl=url(9);acting.binding.pending=true;
 assert.equal((await f.call(main,acting)).status,'verified');
});
test('明示された後継のみ未達先へ同一原文を復旧し進捗は留保、既受領の月別記録を維持',async t=>{
 const f=setup(t),progress={event:'progress',job,kind:'結果',text:'確認',state:'完了',expected:null};
 f.io.lose='ledger-1';
 const first=await f.call({mode:'send',draft:{...main.draft,to:[x,y]},progress});
 assert.equal(first.status,'reconcile');assert.deepEqual(f.saved,['ledger-0','ledger-1']);
 const r=f.map.get('ledger-1'),saved=bind(x,r.path);
 saved.receive(first.key,'宛先で確認',saved.read(first.key).digest);
 seal(r.path,{owner:x,id:r.id,epoch:f.ix.lanes.epoch,version:r.version+1,previous:r.sha256,pairs:[],operation:'f'.repeat(64)});
 r.version++;r.sha256=hash(readFileSync(r.path));
 const restore={operation:first.operation,mode:'resume'},next=f.transition();
 assert.equal((await f.call(restore)).status,'stopped');
 assert.equal((await f.call(main,next)).status,'stopped');
 for(const edit of [h=>h.confirmedTitle='別の名前',h=>h.expectedOffice='f'.repeat(64),h=>h.observation.opened.userMatched=false,
  h=>h.observation.opened.quoted=true,h=>delete h.expectedOffice]){
  const bad=structuredClone(next);edit(bad.origin.succession);
  assert.equal((await f.call(restore,bad)).status,'stopped');
 }
 const seen=await f.call({...restore,mode:'inspect'},next);
 assert.deepEqual(seen.missing,[y]);
 assert.equal((await f.call({...restore,mode:'finish'},next)).status,'reconcile');
 assert.equal(f.saved.length,2);
 const rec=await f.call(restore,next);
 assert.equal(rec.status,'verified');assert.equal(rec.operation,first.operation);assert.equal(rec.key,first.key);
 assert.equal(rec.deferred.status,'waiting');
 assert.deepEqual(f.saved,['ledger-0','ledger-1','ledger-2','ledger-0']);
 assert.equal(dbAt(r.path,db=>db.prepare('SELECT count(*) n FROM history').get().n),1);
 const p=f.map.get('ledger-0').path;
 assert.deepEqual(dbAt(p,deferredProgress),[rec.deferred]);
 assert.equal(dbAt(p,db=>db.prepare('SELECT count(*) n FROM journal').get().n),0);
 assert.equal((await f.call(restore,next)).deferred.status,'waiting');assert.equal(f.saved.length,4);
 bind(owner,p).batch([],[progress]);
 assert.equal(dbAt(p,deferredProgress)[0].status,'recorded');
});

test('監視で新方式の配達途中を把握し、同じ元操作の確定後だけ解消する',async t=>{
 const f=setup(t),ix=f.ix;
 const counters=ix.lanes.counters.map((a,slot)=>{
  const epoch=ix.lanes.epoch,body={epoch,slot,revision:0,next:{},pending:{}};
  const path=join(dirname(f.map.get('idx').path),counterName(epoch,slot));
  writeFileSync(path,JSON.stringify({body,digest:hash(JSON.stringify(body))}));
  Object.assign(a,{version:0,sha256:hash(readFileSync(path))});
  return {...a,path};
 });
 const check=()=>observe(ix,[...ix.departments.map(d=>f.map.get(d.library_file_id)),...counters]);
 f.io.lose='ledger-1';
 const r=await f.call({mode:'send',draft:{...main.draft,to:[x,y]}});
 assert.equal(r.status,'reconcile');
 assert.deepEqual(check().pending.map(v=>[v.key,v.id,v.missing]),[[r.key,r.operation,[y]]]);
 const c=await f.call({operation:r.operation,mode:'resume'},f.transition());
 assert.equal(c.status,'verified');
 assert.deepEqual(check(),{pending:[],completed:[r.operation]});
});

test('一つの送信で同じ版の全件集計は一回。送信元3版、宛先2版を区別する',async t=>{
 const {call,saved}=setup(t);
 const original=DatabaseSync.prototype.prepare;
 let scans=0;
 t.mock.method(DatabaseSync.prototype,'prepare',function(sql,...args){
  if(sql==='SELECT * FROM mail')scans++;
  return original.call(this,sql,...args);
 });
 assert.equal((await call()).status,'verified');
 assert.equal(scans,5);
 assert.deepEqual(saved,['ledger-0','ledger-1','ledger-0']);
});

test('同一版の読取後にファイルが変われば、保存前に拒否する',async t=>{
 const {io,map,call,saved}=setup(t);
 const current=io.current;
 let changed=false;
 io.current=async rows=>{
  const result=await current(rows);
  if(!changed){
   changed=true;
   dbAt(map.get('ledger-0').path,db=>db.exec('PRAGMA user_version=19'));
  }
  return result;
 };
 assert.notEqual((await call()).status,'verified');
 assert(changed);assert.deepEqual(saved,[]);
});
