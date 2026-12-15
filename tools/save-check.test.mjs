import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync,copyFileSync,readdirSync} from 'node:fs';
import {init,filename,hash,bind} from './work-ledger.mjs';
import {audit,stage} from './direct-ledger.mjs';
import {directoryDigest} from './workspace.mjs';
import {prepare,receiptProjection} from './save-check.mjs';
import save from './ledger-writer.cjs';
import connect from './ledger-host.cjs';
import {execSync} from 'node:child_process';
const who='開発統括',to='業務改善室',board='取締役会',idx='Kuranoe-Work-Index.json',org='Kuranoe-Organization-Tree.md';
function setup(t,actor=who){
 const root=mkdtempSync(join(tmpdir(),'guard-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const file=(...p)=>join(root,...p);
 for(const d of ['fetched','reserved'])mkdirSync(file(d));
 const pins={idx:'index',org:'tree'};
 const target=(name,dir='.')=>({id:name,version:3,path:file(dir,filename(name))});
 const departments=[who,to,board].map((name,i)=>{
  init(file(filename(name)),name);
  return {name,library_file_id:name,version:3,file:filename(name),sha256:hash(readFileSync(file(filename(name)))),
    url:'https://chatgpt.com/c/00000000-0000-0000-0000-00000000000'+i};
 });
 const text=departments.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n';
 const ix=audit({mode:'direct',cutover:{at:'x'},org_version:'3',org_sha256:hash(text),org_directory_sha256:directoryDigest(text,departments),departments},root);
 const base={id:pins.idx,version:3,path:file(idx)},tree={id:pins.org,version:3,path:file(org)};
 writeFileSync(base.path,JSON.stringify(ix));writeFileSync(tree.path,text);
 const url=departments.find(d=>d.name===actor).url;
 const op=stage(ix,root,actor,url,{action:'send',data:{caseId:'DEV-100',number:1,to:[to],subject:'件名',body:'原文'}},file('stage')).operation;
 const spec={root,who:actor,url,pins,base,tree,remote:base,phase:'reserve',intent:{action:'send',id:op.id}};
 const before=[base,tree,...departments.map(d=>target(d.name))].map(r=>[r.path,hash(readFileSync(r.path))]);

 function unchanged(){for(const [path,h] of before)assert.equal(hash(readFileSync(path)),h)}
 function ledger(){
  const r=prepare(spec);copyFileSync(r.request.file,file('reserved',idx));
  return {...spec,phase:'ledger',slot:0,reservation:{...base,version:4,path:file('reserved',idx)},remote:target(actor),versions:{}};
 }
 return {ix,file,spec,op,target,ledger,unchanged};
}
test('予約、送信控え、受信追記、確定。照合済みのファイルだけを渡す',t=>{
 const {ledger,file,target,unchanged}=setup(t),s=ledger();
 for(const [slot,name] of [who,to].entries()){
  const r=prepare({...s,slot,remote:target(name)});
  assert.equal(r.request.library_file_id,name);
  const f=target(name,'fetched');f.version++;
  copyFileSync(r.request.file,f.path);s.versions[name]=f;
 }
 const end=prepare({...s,phase:'finish',remote:s.reservation});
 const data=JSON.parse(readFileSync(end.request.file));
 assert.equal(data.pending,1);assert.equal(data.nextNumbers['DEV-100'],2);unchanged();
});
test('組織図・索引への誤保存、同版の別部署、取得失敗、版競合、操作変更を拒否',t=>{
 const {ledger,target,unchanged}=setup(t),s=ledger();
 for(const remote of [s.tree,s.base,target(to),null,{...target(who),version:4},{...target(who),path:target(to).path}])
  assert.throws(()=>prepare({...s,remote}));
 assert.throws(()=>prepare({...s,intent:{...s.intent,action:'receiveMany'}}));
 assert.throws(()=>prepare({...s,phase:'raw'}));unchanged();
});
test('受信追記に追加した案件更新は変更後ハッシュと予約を作り直しても拒否',t=>{
 const {file,spec,unchanged}=setup(t),p=file('stage','reserve.json'),ix=JSON.parse(readFileSync(p)),op=ix.operation;
 const dst=file('stage',filename(to));
 bind(to,dst).record({event:'X',job:'DEV-100',text:'無関係',kind:'記録',state:'完了'});
 op.changes[1].after=hash(readFileSync(dst));op.id=hash(JSON.stringify(op.changes));
 spec.intent.id=op.id;writeFileSync(p,JSON.stringify(ix));
 assert.throws(()=>prepare(spec),/exact delivery/);unchanged();
});
test('スレ交代で現行URLの同一部署を継承。旧URL・別担当からの保存は不可',t=>{
 const {spec,ledger,unchanged}=setup(t),s=ledger();
 assert.throws(()=>prepare({...s,url:s.url+'9'}));
 assert.throws(()=>prepare({...s,who:to}));
 assert.equal(prepare({...s,workspace:'unused'}).request.library_file_id,who);unchanged();
});
test('取締役会だけが組織図の照合欄を更新できる',t=>{
 const {spec,unchanged}=setup(t,board);
 const s={...spec,phase:'tree',remote:spec.tree,intent:{action:'tree'}};
 const r=prepare(s);assert.equal(r.request.library_file_id,s.pins.org);
 assert.throws(()=>prepare({...s,who}));assert.throws(()=>prepare({...s,remote:s.base}));unchanged();
});
test('既に別部署で受領された分の復旧は索引のみ。原本を変更しない',t=>{
 const {spec,ledger,file,target,unchanged}=setup(t),s=ledger();
 const r=JSON.parse(readFileSync(s.reservation.path));
 for(const d of r.operation.changes){
  copyFileSync(file('stage',d.file),file('fetched',d.file));
  s.versions[d.name]={...target(d.name,'fetched'),version:4};
 }
 const end=prepare({...s,phase:'finish',remote:s.reservation});
 const index=JSON.parse(readFileSync(end.request.file));
 const actual={...target(to,'stage'),version:5},actor=bind(to,actual.path);
 actor.receiveMany([{key:'DEV-100/1',summary:'確認',digest:actor.read('DEV-100/1').digest}]);
 const digest=hash(readFileSync(actual.path));
 const fixed=receiptProjection(index,who,file('fetched'),actual,to);
 assert.equal(fixed.pending,0);assert.equal(index.pending,1);assert.equal(hash(readFileSync(actual.path)),digest);
 assert.throws(()=>receiptProjection(index,who,file('fetched'),{...actual,version:6},to));
 actor.record({event:'bad',job:'DEV-100',kind:'手動',state:'完了',text:'追加'});
 assert.throws(()=>receiptProjection(index,who,file('fetched'),actual,to));unchanged();
});
test('照合直後に呼出元が宛先を変更しても送信先と版を変更できない',async t=>{
 const {spec,unchanged}=setup(t);
 const events=[];
 let calls=0;
 const api={latest:async s=>({required:[s.base],rows:[{id:s.base.id,version:3,file:idx}]}),
  verify:async s=>{const x=prepare(s);spec.remote={...spec.tree};return x},
  tools:{mcp__codex_apps__library_replace_library_file:async r=>{
   calls++;assert.ok(Object.isFrozen(r));assert.equal(r.library_file_id,'index');assert.equal(r.expected_current_version,3);
   return {isError:true,structuredContent:{status:'conflict'}};
  }},log:x=>events.push(x)};
 await assert.rejects(save(api,spec),/not confirmed/);
 assert.equal(calls,1);assert.equal(events[0].status,'unconfirmed');unchanged();
});
test('保存直前の取得不能・改版では書込み0件、非公開記録を残す',async t=>{
 const {spec,unchanged}=setup(t);let calls=0;
 const api={exec_command:async({cmd})=>({exit_code:0,output:execSync(cmd,{encoding:'utf8'})}),
  mcp__codex_apps__library_search:async()=>({structuredContent:{results:[]}}),
  mcp__codex_apps__library_replace_library_file:async()=>{calls++}};
 const log=join(spec.root,'audit.log'),host=connect(api,null,save,import.meta.dirname,log);
 await assert.rejects(host(spec),/metadata/);
 assert.equal(calls,0);assert.equal(JSON.parse(readFileSync(log)).status,'stopped');unchanged();
});
test('予約の解除は全変更先の保存前に限る。再開時も保存済み先には書き込まない',t=>{
 const {ledger,target,unchanged}=setup(t),s=ledger();
 const cancel={...s,phase:'cancel',remote:s.reservation,versions:{[who]:target(who),[to]:target(to)}};
 const out=prepare(cancel);
 assert.equal(JSON.parse(readFileSync(out.request.file)).operation,undefined);
 cancel.versions[who].version++;
 assert.throws(()=>prepare(cancel),/version/);
 assert.throws(()=>prepare({...s,remote:cancel.versions[who]}),/version/);unchanged();
});
test('実際の共通入口と複製の保存・再読。照合に失敗した場合は外部呼出しをしない',async t=>{
 const {spec,unchanged,file}=setup(t);
 let written,count=0;
 const api={exec_command:async({cmd})=>({exit_code:0,output:execSync(cmd,{encoding:'utf8'})}),
  mcp__codex_apps__library_search:async()=>({structuredContent:{results:[spec.base,spec.tree].map(x=>({library_file_id:x.id,version_id:String(x.version),name:x.path.split('/').pop()}))}}),
  mcp__codex_apps__library_replace_library_file:async r=>{
   assert.equal(r.library_file_id,'index');assert.equal(r.expected_current_version,3);
   written=r.file;count++;
   return {structuredContent:{library_file_id:'index',current_version_number:4,xattrs:[]}};
  }};
 const read=async id=>({status:'succeeded',library_file_id:id,current_version_number:4,workspace_path:written,local_metadata_applied:true});
 const go=connect(api,read,save,import.meta.dirname,file('log'));
 const got=await go(spec);
 assert.equal(got.version,4);assert.equal(JSON.parse(readFileSync(got.path)).operation.id,spec.intent.id);
 await assert.rejects(go({...spec,remote:spec.tree}));assert.equal(count,1);unchanged();
});

// Isolated fake object store. The real host, SQLite, stage, verifier and
// versioned writer run unchanged. Only the clock and remote service are fake.
function store(t,{busy=0,ours=false,race=false,uncertain=false,failLedger=false}={}){
 const {ix,spec,file}=setup(t);
 const objects=new Map(),writes=[],delays=[];
 const indexText=JSON.stringify(ix);
 const insert=(id,path,version=3)=>objects.set(id,{id,path,version});
 insert('index',spec.base.path);insert('tree',spec.tree.path);
 for(const d of ix.departments)insert(d.name,file(d.file));
 const row=({id,path,version})=>({library_file_id:id,name:path.split('/').pop(),version_id:String(version)});
 const api={
  exec_command:async({cmd})=>{try{return {output:execSync(cmd,{encoding:'utf8',stdio:['pipe','pipe','pipe']}),exit_code:0}}
    catch(e){return {exit_code:1,output:String(e.stderr)}}},
  mcp__codex_apps__library_search:async()=>{
   if(race){
    race=false;
    const target=objects.get('index');
    target.version++;writeFileSync(target.path,indexText);
   }
   return {structuredContent:{results:[...objects.values()].map(row)}};
  },
  mcp__codex_apps__library_replace_library_file:async req=>{
   const {library_file_id:id}=req,old=objects.get(id);
   assert.equal(old.version,req.expected_current_version);
   writes.push(id);
   if(failLedger&&id===to)return {isError:true,structuredContent:{}};
   const version=old.version+1;
   insert(id,req.file,version);
   if(uncertain)throw Object.assign(Error('upload outcome unknown'),{code:'INDEX_ADVANCED'});
   return {structuredContent:{library_file_id:id,current_version_number:version,xattrs:[]}};
  }
 };
 if(busy){
  const staged=stage(ix,spec.root,ours?who:board,ours?spec.url:ix.departments[2].url,
   {action:'record',data:{event:'OTHER',job:'DEV-102',kind:'test',state:'完了',text:'test'}},file('other'));
  writeFileSync(spec.base.path,JSON.stringify(staged));
 }
 let reads=0;
 const read=async id=>{
  const entry=objects.get(id);
  if(id==='index'&&busy>0&&reads++===busy){
   writeFileSync(spec.base.path,indexText);entry.version++;busy=0;
  }
  const out=mkdtempSync(file('download-')),path=join(out,entry.path.split('/').pop());
  copyFileSync(entry.path,path);
  return {status:'succeeded',library_file_id:id,current_version_number:entry.version,workspace_path:path,local_metadata_applied:true};
 };
 const host=connect(api,read,save,import.meta.dirname,file('wait.log'),async ms=>delays.push(ms));
 const input={who,ownerId:who,url:spec.url,pins:spec.pins,pending:true,
  request:{action:'send',data:{caseId:'DEV-101',number:1,to:[to],subject:'連絡',body:'本文'}}};
 return {start:()=>host.runWhenFree(input),input,writes,delays,objects,api,read,file};
}
test('他部署の予約解除後に新しい版で一度だけ配信し、再送を防ぐ',async t=>{
 const x=store(t,{busy:2});
 const result=await x.start();
 assert.equal(result.status,'verified');assert.equal(result.attempt,3);
 assert.deepEqual(x.writes,['index',who,to,'index']);
 const final=JSON.parse(readFileSync(result.done.path));
 assert.equal(final.operation,undefined);assert.equal(final.lastOperation.id,result.operation);
 assert.equal(final.pending,1);assert.equal(final.received,0);
 assert.equal(bind(to,result.versions[to].path).read('DEV-101/1').digest,bind(who,result.versions[who].path).read('DEV-101/1').digest);
 await assert.rejects(x.start(),/number and outbox/);assert.equal(x.writes.length,4);
});
test('予約直前の索引改版だけを再読して作り直す',async t=>{
 const x=store(t,{race:true});
 assert.equal((await x.start()).attempt,2);assert.equal(x.writes.length,4);
});
test('上限で停止し他部署の予約を消さない。自部署の予約は再開照合へ',async t=>{
 const x=store(t,{busy:99}),y=store(t,{busy:1,ours:true});
 assert.equal((await x.start()).status,'busy');assert.equal(x.writes.length,0);
 assert.deepEqual(x.delays.map(x=>Math.floor(x/1000)),[2,4,8,16,16]);
 assert.equal((await y.start()).status,'reconcile');assert.equal(y.delays.length+y.writes.length,0);
});
test('送信結果不明・一部反映は再試行しない',async t=>{
 const x=store(t,{uncertain:true}),y=store(t,{failLedger:true});
 await assert.rejects(x.start(),e=>e.unconfirmed);assert.deepEqual(x.writes,['index']);
 await assert.rejects(y.start(),e=>e.unconfirmed);assert.deepEqual(y.writes,['index',who,to]);
 assert.equal((await y.start()).status,'reconcile');
 assert.equal(x.delays.length+y.delays.length,0);
});
test('所有台帳の取り違え・凍結への送信は保存前に停止',async t=>{
 const x=store(t);
 x.input.ownerId=to;await assert.rejects(x.start(),/owner registration/);
 x.input.ownerId=who;x.input.request.data.to=['ThreadDeck'];
 await assert.rejects(x.start(),/invalid participants/);
 assert.equal(x.writes.length,0);
});

import bridge from './ledger-bridge.cjs';
import {execFileSync} from 'node:child_process';
function portable(t,{damage,lose=false,alter=false}={}){
 const a=store(t);
 const exec=a.api.exec_command;
 let reads=0;
 const readLatest=async id=>{
  const r=await a.read(id);
  delete r.local_metadata_applied;delete r.status;
  reads++;
  if(damage==='missing')return r;
  execFileSync('python3',['-c',`import os,sys
p,i,v=sys.argv[1:]
os.chmod(p,0o600)
os.setxattr(p,'user.library-file-id',i.encode())
os.setxattr(p,'user.library-file-version',v.encode())`,
   r.workspace_path,damage==='identity'?'wrong':id,String(r.current_version_number+(damage==='version'?1:0))]);
  if(damage==='failed')r.status='failed';
  if(alter&&reads===5)writeFileSync(r.workspace_path,'{}');
  return r;
 };
 const replaceVersioned=async req=>{
  const r=await a.api.mcp__codex_apps__library_replace_library_file(req);
  if(lose)throw Error('unknown outcome');
  return {structuredContent:{structuredContent:{results:[r.structuredContent]}}};
 };
 const options={connect,writer:save,codeDir:import.meta.dirname,auditPath:a.file('bridge.log'),exec,readLatest,replaceVersioned};
 const host=bridge(options);
 return {...a,options,start:()=>host.runWhenFree(a.input)};
}
test('取得時に成功フラグも名前検索もない環境で識別情報を現物照合して送信',async t=>{
 const a=portable(t);
 assert.equal((await a.start()).status,'verified');
 assert.deepEqual(a.writes,['index',who,to,'index']);
});
test('識別情報不足・別ID・版不一致・取得失敗・同版で内容変更のとき保存しない',async t=>{
 for(const damage of ['missing','identity','version','failed']){
  const a=portable(t,{damage});await assert.rejects(a.start());assert.deepEqual(a.writes,[]);
 }
 const b=portable(t,{alter:true});
 await assert.rejects(b.start());assert.deepEqual(b.writes,[]);
 await assert.rejects(bridge({...b.options,replaceVersioned:undefined}).runWhenFree(b.input),/missing replaceVersioned/);
 assert.deepEqual(b.writes,[]);
});
test('保存応答が不明なら再試行しない',async t=>{
 const a=portable(t,{lose:true});
 await assert.rejects(a.start(),e=>e.unconfirmed);
 assert.deepEqual(a.writes,['index']);
});
test('受領側が14便を一括受領し、月別履歴と照合して二重受領を防止',async t=>{
 const a=portable(t);
 const sender=bind(who,a.file(filename(who))),items=[];
 for(let number=1;number<=14;number++){
  const key=sender.send({caseId:'DEV-450',number,to:[to],subject:'案内',body:String(number)});
  sender.deliver(key,to,a.file(filename(to)));
  items.push({key,digest:sender.read(key).digest,summary:'確認'+number});
 }
 const ix=JSON.parse(readFileSync(a.file(idx)));
 for(const d of ix.departments)d.sha256=hash(readFileSync(a.file(d.file)));
 const ready=audit(ix,join(a.file(idx),'..'));
 writeFileSync(a.file(idx),JSON.stringify(ready));
 Object.assign(a.input,{who:to,ownerId:to,url:ready.departments.find(d=>d.name===to).url,request:{action:'receiveMany',data:{items}}});
 const result=await a.start();
 assert.equal(result.status,'verified');
 const end=JSON.parse(readFileSync(result.done.path));
 assert.equal(end.pending,0);assert.equal(end.received,14);
 assert.deepEqual(end.lastOperation.key,items.map(m=>m.key));
 await assert.rejects(a.start());assert.deepEqual(a.writes,['index',to,'index']);
});

test('世代保存の完全版と差分を別々に復元し、予約中は拒否',t=>{
 const {file,ix,spec}=setup(t);
 const backup=(...args)=>execFileSync('python3',['-I',join(import.meta.dirname,'ledger-backup.py'),...args],{stdio:'pipe'});
 const prev=file('prev'),full=file('full'),delta=file('delta');
 mkdirSync(prev);
 Object.assign(ix,{project:'test',source:'test',recorded:'2026-12-11'});
 writeFileSync(file(idx),JSON.stringify(ix));
 for(const f of [idx,...ix.departments.map(x=>x.file)])copyFileSync(file(f),join(prev,f));
 writeFileSync(join(prev,'manifest.json'),JSON.stringify({indexVersion:3}));
 backup('save','full',spec.root,prev,prev,'3',file('full.zip'));
 backup('restore',file('full.zip'),full);
 const path=file(filename(who));
 bind(who,path).record({event:'backup',job:'DEV-100',kind:'保存',text:'差分',state:'完了'});
 const row=ix.departments.find(d=>d.name===who);
 row.version++;row.sha256=hash(readFileSync(path));
 writeFileSync(file(idx),JSON.stringify(audit(ix,spec.root)));
 backup('save','delta',spec.root,full,full,'4',file('delta.zip'));
 backup('restore',file('delta.zip'),delta,full);
 // A memo is local to a single save. Altered bytes or an open journal
 // must not turn a previous audit into permission to write an archive.
 const probe=`import runpy,sys
from pathlib import Path
m=runpy.run_path(sys.argv[1])
root=Path(sys.argv[2])
seen=set()
m['inspect'](root,seen)
assert len(seen)==1
p=root/sys.argv[3]
raw=p.read_bytes()
side=Path(str(p)+'-journal')
try:
 for failure in ['bytes','journal']:
  if failure=='bytes': p.write_bytes(raw+b'x')
  else: side.write_bytes(b'x')
  try: m['inspect'](root,seen)
  except ValueError: pass
  else: raise AssertionError('cache accepted a changed snapshot')
  p.write_bytes(raw)
finally:
 p.write_bytes(raw)
 side.unlink(missing_ok=True)`;
 execFileSync('python3',['-I','-c',probe,join(import.meta.dirname,'ledger-backup.py'),full,filename(who)]);
 for(const f of [idx,...ix.departments.map(x=>x.file)])assert.deepEqual(readFileSync(file(f)),readFileSync(join(delta,f)));
 writeFileSync(file(idx),JSON.stringify({...ix,operation:{}}));
 assert.throws(()=>backup('save','full',spec.root,full,full,'5',file('bad.zip')),/uncommitted index/);
});
test('確認履歴を照合し、未確認と既確認を区別。通知は受領や復旧の証明にならない',t=>{
 const {file,ix,spec}=setup(t);
 const alert=(...args)=>JSON.parse(execFileSync('python3',['-I',join(import.meta.dirname,'ledger-alert.py'),...args]));
 const a=alert('make',who,'busy','reserve',spec.root).local;
 const review=()=>alert('review',file(a),'--lead',spec.root);
 assert.deepEqual(review().unreviewed,[a]);
 const row=ix.departments.find(d=>d.name===who);
 bind(who,file(row.file)).record({event:'alert-review-'+a.slice(-29,-5),job:'DEV-048/点検',kind:'点検',text:'確認',state:'保留',hold:'確認中',resume:'復旧確認',artifact:a});
 row.sha256=hash(readFileSync(file(row.file)));row.version++;
 writeFileSync(file(idx),JSON.stringify(audit(ix,spec.root)));
 assert.deepEqual(review().unreviewed,[]);
 assert.equal(review().checked,1);
});

test('ファイルの取得形式が保存途中で変わっても、同じ固定ID・版を照合',async t=>{
 const a=store(t),helper=a.file('fake-transfer.py');
 writeFileSync(helper,`import sys,os,json,shutil
mode,dst=sys.argv[1:]
obj=json.load(sys.stdin)
assert obj['proof']=='test-only'
if obj['workspace_path'] is None:
 assert mode=='materialize'
 shutil.copyfile(obj['origin'],dst)
else:
 assert mode=='apply-xattrs' and dst==obj['workspace_path']
os.chmod(dst,0o600)
os.setxattr(dst,'user.library-file-id',obj['library_file_id'].encode())
os.setxattr(dst,'user.library-file-version',str(obj['current_version_number']).encode())
print(dst)`);
 const modes=new Set();
 const tools={...a.api,mcp__codex_apps__library_prepare_materialize:async({items,destination})=>{
  const id=items[0].library_file_id,r=await a.read(id);
  const local=a.writes.length%2===0;
  const file_name=r.workspace_path.split('/').pop(),p=join(destination.directory,file_name);
  if(local)copyFileSync(r.workspace_path,p);
  modes.add(local);
  const transfers=[{...r,workspace_path:local?p:null,file_name,proof:'test-only',
   origin:r.workspace_path,download_url:local?null:'disposable-test'}];
  return {structuredContent:local?{transfers}:{result:{transfers}}};
 }};
 const host=bridge({tools,connect,writer:save,codeDir:import.meta.dirname,auditPath:a.file('host.log'),transferHelper:helper});
 assert.equal((await host.runWhenFree(a.input)).status,'verified');
 assert.deepEqual(a.writes,['index',who,to,'index']);assert.equal(modes.size,2);
});

test('診断付き取得で両属性を独立測定し、保存前に停止。新旧票を混在検証',async t=>{
 for(const damage of ['missing','version','identity']){
  const a=portable(t,{damage});
  const host=bridge({...a.options,diagnostics:true});
  let d;
  await assert.rejects(host.runWhenFree(a.input),e=>{d=e.diagnostic;return !!d});
  assert.deepEqual(a.writes,[]);
  assert.equal(d.write,'not_requested');
  assert.equal(d.write_phase,'none');
  assert.equal(d.code,damage==='missing'?'xattr_missing':'xattr_mismatch');
  const x=d.evidence.index;
  assert.equal(x.mode,'custom');
  assert.equal(x.transfer,undefined);
  assert.equal(x.copy,undefined);
  assert.equal(x.check.id,damage==='missing'?'missing':damage==='identity'?'different':'match');
  assert.equal(x.check.version,damage==='missing'?'missing':damage==='version'?'different':'match');
  const alert=(input,...args)=>JSON.parse(execFileSync('python3',['-I',join(import.meta.dirname,'ledger-alert.py'),...args],{input}));
  const args=['make',who,'unavailable','transfer',a.file('.'),'--at','2026-12-11T09:06+09:00','--diagnostic'];
  const v2=alert(JSON.stringify(d),...args);
  assert.equal(v2.diagnostic_fallback,false);
  const v1=alert(JSON.stringify({...d,path:'forbidden'}),...args);
  assert.equal(v1.diagnostic_fallback,true);
  const result=alert('', 'review','--summary',a.file(v1.local),a.file(v2.local),a.file(v2.local));
  assert.match(result.summaries[v2.local],/保存要求なし。索引の転送直後はID未確認/);
  assert.equal(result.duplicates,1);
  assert.deepEqual(result.signals.map(s=>s.schema),[1,2]);
  assert.deepEqual(result.signals[1].diagnostic,d);
 }
});
test('予約応答消失と応答後の再読停止を区別し保存を繰り返さない',async t=>{
 for(const lose of [true,false]){
  const a=portable(t,{lose});
  const host=bridge({...a.options,diagnostics:true,readLatest:async id=>{
   if(a.writes.length)throw Error('private');
   return a.options.readLatest(id);
  }});
  await assert.rejects(host.runWhenFree(a.input),e=>{
   assert(e.unconfirmed);
   const d=e.diagnostic;
   assert.equal(d.write_phase,'reserve');
   assert.equal(d.write,lose?'requested_unknown':'confirmed_unverified');
   assert.equal(d.code,lose?'write_unknown':'readback_failed');
   assert(!JSON.stringify(d).includes('private'));
   return true;
  });
  assert.deepEqual(a.writes,['index']);
 }
});
test('診断付き更新でも正常時は記録を返さない',async t=>{
 const a=portable(t);
 const result=await bridge({...a.options,diagnostics:true}).runWhenFree(a.input);
 assert.equal(result.status,'verified');
 assert(!('diagnostic' in result));
});

test('本番の標準接続から第2版の原本を一度だけ作成し、旧形式にも切り戻せる',async t=>{
 const {default:notify}=await import('./ledger-alert-host.cjs');
 const a=portable(t,{damage:'missing'});
 let diagnostic;
 await assert.rejects(a.start(),e=>{diagnostic=e.diagnostic;return diagnostic?.code==='xattr_missing'});
 assert.equal(diagnostic.tool_release,'2.4.0');
 const params={tools:a.api,codeDir:import.meta.dirname,directory:a.file('.'),owner:who,reason:'unavailable',
  step:'transfer',at:'2026-12-11T10:00+09:00',diagnostic};
 const r=await notify.prepare(params);
 assert.equal(r.diagnostic_fallback,false);
 assert.equal(r.sent,false);
 assert.deepEqual(JSON.parse(readFileSync(a.file(r.local))).diagnostic,diagnostic);
 await assert.rejects(notify.prepare(params));
 const old=bridge({...a.options,diagnostics:false});
 await assert.rejects(old.runWhenFree(a.input),e=>!e.diagnostic);
 const fallback=await notify.prepare({...params,diagnostic:undefined,at:'2026-12-11T10:01+09:00'});
 assert.equal(fallback.diagnostic_fallback,true);
 assert.equal(JSON.parse(readFileSync(a.file(fallback.local))).schema,1);
 assert.deepEqual(a.writes,[]);
});
test('診断補助のない旧接続でも必須の実ファイル照合を維持する',async t=>{
 for(const damage of ['missing',undefined]){
  const a=portable(t,{damage});
  const exec=arg=>arg.cmd.includes('ledger-alert.py')?Promise.resolve({exit_code:1}):a.options.exec(arg);
  const host=bridge({...a.options,exec});
  if(damage){
   await assert.rejects(host.runWhenFree(a.input),e=>e.diagnostic?.write==='not_requested');
   assert.deepEqual(a.writes,[]);
  }else assert.equal((await host.runWhenFree(a.input)).status,'verified');
 }
});
test('公式転送補助がなく取得に入れない場合も保存要求なしと記録',async t=>{
 const a=portable(t);
 const host=bridge({...a.options,readLatest:undefined});
 await assert.rejects(host.runWhenFree(a.input),e=>e.diagnostic?.code==='transfer_failed'&&
   e.diagnostic?.write==='not_requested'&&!Object.keys(e.diagnostic.evidence).length);
 assert.deepEqual(a.writes,[]);
});

// Only synthetic files and a fake catalog. Never fetch live resources in CI.
function provider(t,mode='installed'){
 const a=store(t),scriptDir=a.file('scripts');
 mkdirSync(scriptDir);
 const pkg='skill://plugin_connector_1p_0123456789abcdef/library';
 const source={name:'openai-library:library',authority:{kind:'cloud'},package:pkg,main_resource:pkg+'/SKILL.md'};
 const fake=`import json,os,sys,shutil
mode,dst=sys.argv[1:]
r=json.load(sys.stdin)
if mode=='materialize':
 assert r['workspace_path'] is None
 shutil.copyfile(r['fixture'],dst)
else:
 assert dst==r['workspace_path']
assert r['tag']=='fixture'
os.chmod(dst,0o600)
os.setxattr(dst,'user.library-file-id',r['library_file_id'].encode())
os.setxattr(dst,'user.library-file-version',str(r['current_version_number']).encode())
print(dst)`;
 writeFileSync(join(scriptDir,'library_file_transfer.py'),fake);
 const stats={reads:0,resources:0,probes:0};
 const tools={...a.api,
  skills__list:async({cursor})=>cursor?{skills:mode==='unavailable'?[]:[source]}:{skills:[],next_cursor:'next'},
  skills__installations:async()=>({installations:mode==='cloud'?[]:[{skill_root:a.file('.')}]}),
  skills__read:async({resource,cursor})=>{
   stats.resources++;
   assert(resource.startsWith(pkg+'/scripts/'));
   const body=resource.endsWith('transfer.py')?fake:'# fixture';
   return {resource,contents:cursor?body.slice(4):body.slice(0,4),next_cursor:cursor?null:'second'};
  },
  exec_command:async args=>{
   if(args.cmd.includes('user.kuranoe-check'))stats.probes++;
   return a.api.exec_command(args);
  },
  mcp__codex_apps__library_prepare_materialize:async({items,destination})=>{
   stats.reads++;
   const id=items[0].library_file_id,r=await a.read(id);
   delete r.local_metadata_applied;
   const file_name=r.workspace_path.split('/').pop(),p=join(destination.directory,file_name);
   const direct=mode!=='mixed'||stats.reads%2===1;
   if(direct)copyFileSync(r.workspace_path,p);
   if(mode==='conflict')execFileSync('python3',['-c',"import os,sys;os.setxattr(sys.argv[1],'user.library-file-id',b'wrong')",p]);
   if(mode==='changed'&&id===who)writeFileSync(p,'other');
   const entry={...r,tag:'fixture',file_name,fixture:r.workspace_path,workspace_path:direct?p:null,
    download_url:direct?null:'fixture-only'};
   return {structuredContent:{result:{transfers:[entry]}}};
  }};
 const host=()=>bridge({tools,connect,writer:save,codeDir:import.meta.dirname,auditPath:a.file('test.log')});
 return {...a,host,stats,tools};
}
test('補助パス指定なしで導入済み・公式配布の分割取得・取得経路の混在を同じ検査に通す',async t=>{
 for(const mode of ['installed','cloud','mixed']){
  const a=provider(t,mode);
  const result=await a.host().checkAccess(a.input);
  assert.deepEqual(result,{status:'checked',owner:who,pending:0,versions:[3,3,3]});
  assert.equal(a.stats.resources,mode==='cloud'?4:0);
  assert.equal(a.stats.reads,3);assert.equal(a.stats.probes,1);
  assert.deepEqual(a.writes,[]);
 }
});
test('手動の属性付与なしで取得・予約・保存・再読・確定を一巡、照会で受領しない',async t=>{
 const a=provider(t,'mixed'),h=a.host();
 const result=await h.runWhenFree(a.input);
 assert.equal(result.status,'verified');
 assert.deepEqual(a.writes,['index',who,to,'index']);
 const d=JSON.parse(readFileSync(result.done.path)).departments.find(d=>d.name===to);
 const read=()=>h.checkAccess({who:to,ownerId:d.library_file_id,url:d.url,pins:a.input.pins});
 assert.equal((await read()).pending,1);
 assert.equal((await read()).pending,1);
 assert.equal(a.writes.length,4);
});
test('補助なし・既存属性の矛盾・本文不一致・別部署IDをいずれも拒否',async t=>{
 for(const mode of ['unavailable','conflict','changed','wrong-owner']){
  const a=provider(t,mode);
  if(mode==='wrong-owner')a.input.ownerId=to;
  await assert.rejects(a.host().checkAccess(a.input));
  await assert.rejects(a.host().runWhenFree(a.input));
  assert.deepEqual(a.writes,[]);
 }
});
test('属性を保持できる作業先がない場合は取得も保存も開始しない',async t=>{
 const a=provider(t),exec=a.tools.exec_command;
 a.tools.exec_command=async arg=>arg.cmd.includes('user.kuranoe-check')?{exit_code:1}:exec(arg);
 await assert.rejects(a.host().runWhenFree(a.input),e=>e.diagnostic.write==='not_requested');
 assert.equal(a.stats.reads,0);assert.deepEqual(a.writes,[]);
});

for(const count of [18,19])test((count===18?'標準':'別名の取得・版指定保存')+'接続で模擬'+count+'便を一括受領し、再読と重複拒否を確認',async t=>{
 const a=provider(t,'cloud');
 const {exec_command:exec,mcp__codex_apps__library_prepare_materialize:prepareTransfer,
  mcp__codex_apps__library_replace_library_file:replaceVersioned,skills__list,skills__installations,skills__read}=a.tools;
 const host=count===18?a.host():bridge({exec,replaceVersioned,
  prepareTransfer:async req=>(await prepareTransfer(req)).structuredContent.result.transfers[0],
  tools:{skills__list,skills__installations,skills__read},connect,writer:save,codeDir:import.meta.dirname,auditPath:a.file('alt.log')});
 const sender=bind(who,a.file(filename(who))),items=[];
 for(let number=1;number<=count;number++){
  const key=sender.send({caseId:'DEV-450',number,to:[to],subject:'案内',body:String(number)});
  sender.deliver(key,to,a.file(filename(to)));
  items.push({key,digest:sender.read(key).digest,summary:'確認'+number});
 }
 const ix=JSON.parse(readFileSync(a.file(idx)));
 for(const d of ix.departments)d.sha256=hash(readFileSync(a.file(d.file)));
 const ready=audit(ix,join(a.file(idx),'..'));
 writeFileSync(a.file(idx),JSON.stringify(ready));
 Object.assign(a.input,{who:to,ownerId:to,url:ready.departments.find(d=>d.name===to).url,request:{action:'receiveMany',data:{items}}});
 assert.equal((await host.checkAccess(a.input)).pending,count);
 assert.deepEqual(a.writes,[]);
 const result=await host.runWhenFree(a.input);
 assert.equal(result.status,'verified');
 const end=JSON.parse(readFileSync(result.done.path));
 assert.equal(end.pending,0);assert.equal(end.received,count);
 assert.deepEqual(end.lastOperation.key,items.map(m=>m.key));
 assert.equal((await host.checkAccess(a.input)).pending,0);
 await assert.rejects(host.runWhenFree(a.input));assert.deepEqual(a.writes,['index',to,'index']);
});

test('保存部品なしで本物の読取検査を行い、全ての書込入口を停止',async t=>{
 for(const diagnostics of [true,false]){
  const a=portable(t);
  const opts={...a.options,diagnostics,writer:undefined,replaceVersioned:undefined};
  const caps=bridge.capabilities(opts);
  assert.deepEqual(caps,{exec:true,connect:true,writer:false,replaceVersioned:false,readLatest:true,prepareTransfer:false});
  const h=bridge(opts),out=await h.checkAccess(a.input);
  assert.equal(out.status,'checked_read_only');
  assert.deepEqual(out.missing,['writer','replaceVersioned']);
  for(const f of [h,h.dispatch,h.runWhenFree,h.syncDirectory])await assert.rejects(f(a.input),/read only/);
  assert.deepEqual(a.writes,[]);
 }
});
test('標準機能の不足を分け、代替の正式な取得接続を同じ転送補助へ渡す',async t=>{
 const a=provider(t),{exec_command:exec,mcp__codex_apps__library_prepare_materialize:prepareTransfer,
  skills__list,skills__installations}=a.tools;
 const args={exec,prepareTransfer,connect,tools:{skills__list,skills__installations},codeDir:import.meta.dirname,auditPath:a.file('check.log')};
 assert.throws(()=>bridge({...args,exec:undefined}),/missing exec/);
 assert.throws(()=>bridge({...args,connect:undefined}),/missing connect/);
 const out=await bridge(args).checkAccess(a.input);
 assert.equal(out.status,'checked_read_only');
 assert.equal(a.stats.reads,3);
 assert.deepEqual(a.writes,[]);
});
test('保存なしで属性欠落を正しく検出し、ダミーの書込関数を要求しない',async t=>{
 const a=portable(t,{damage:'missing'});
 const h=bridge({...a.options,replaceVersioned:undefined});
 await assert.rejects(h.checkAccess(a.input),err=>err.diagnostic?.write==='not_requested'&&
  err.diagnostic?.code==='xattr_missing'&&err.diagnostic.evidence.index.check.version==='missing');
 assert.deepEqual(a.writes,[]);
});
function localAccess(input){
 return JSON.parse(execFileSync(process.execPath,['--experimental-sqlite','--disable-warning=ExperimentalWarning',
  join(import.meta.dirname,'inbox-check.mjs'),'local-access'],{input:JSON.stringify(input),stdio:'pipe'}));
}
async function localExample(t,damage){
 const a=portable(t,{damage});
 const {who,url,ownerId,pins}=a.input;
 const receipts=await Promise.all([pins.idx,pins.org,ownerId].map(a.options.readLatest));
 const latest=(await a.api.mcp__codex_apps__library_search()).structuredContent;
 return {a,input:{who,url,ownerId,pins,receipts,latest}};
}
test('実行接続なしで3原本を検査し、両属性欠落でも内容のみと明記して書込不可',async t=>{
 for(const damage of ['missing',undefined]){
  const {a,input}=await localExample(t,damage);
  const r=localAccess(input);
  assert.equal(r.status,damage?'content_only':'checked_read_only');
  assert.equal(r.writeAvailable,false);assert.equal(r.pending,0);
  assert.deepEqual(Object.keys(r.evidence),['index','tree','own_ledger']);
  for(const p of Object.values(r.evidence))assert.equal(p.id,damage?'missing':'match');
  assert(!JSON.stringify(r).includes(a.file('.')));
  assert.deepEqual(a.writes,[]);
 }
});
test('独立検査でも別ID・版差・取得失敗・原本改変・最新情報欠落を拒否',async t=>{
 for(const damage of ['version','identity','failed']){
  const {input}=await localExample(t,damage);
  assert.throws(()=>localAccess(input));
 }
 const {a,input}=await localExample(t,'missing');
 for(const change of [
  x=>x.receipts[0].library_file_id='wrong',
  x=>x.receipts[1].current_version_number++,
  x=>x.receipts[0].size_bytes=0,
  x=>x.receipts[0].xattrs=[{name:'user.library-file-id',value:'wrong'}],
  x=>x.latest.results.splice(0,1),
  x=>x.latest.results.push(x.latest.results[0]),
  x=>x.who=to
 ]){
  const copy=structuredClone(input);change(copy);assert.throws(()=>localAccess(copy));
 }
 writeFileSync(input.receipts[2].workspace_path,'other bytes');
 assert.throws(()=>localAccess(input));
 assert.deepEqual(a.writes,[]);
});

test('別名の取得接続で失敗票や曖昧な受取票を適用しない',async t=>{
 const a=provider(t);
 for(const form of [x=>({...x,status:'failed'}),x=>({results:[x,x]}),x=>({transfers:[x],results:[x]})]){
  const host=bridge({tools:a.tools,connect,writer:save,codeDir:import.meta.dirname,auditPath:a.file('alt.log'),
   prepareTransfer:async req=>form((await a.tools.mcp__codex_apps__library_prepare_materialize(req)).structuredContent.result.transfers[0])});
  await assert.rejects(host.checkAccess(a.input),/operation failed|ambiguous download/);
 }
 assert.deepEqual(a.writes,[]);
});

import filesIO from './ledger-files.cjs';
function filesExample(input){
 const native=input.receipts.map((r,i)=>({file_id:'blob'+i,version_id:String(r.current_version_number),path:r.workspace_path}));
 const results=input.receipts.map((r,i)=>({library_file_id:r.library_file_id,file_id:native[i].file_id,
  version_id:native[i].version_id,name:r.workspace_path.split('/').pop(),size_bytes:readFileSync(r.workspace_path).length}));
 return {...input,receipts:native.reverse(),latest:{results}};
}
test('files形式の取得票と独立の最新版を対応づけ、欠落時は内容のみ、書込なし',async t=>{
 for(const damage of ['missing',undefined]){
  const {input,a}=await localExample(t,damage);
  const data=filesExample(input),x=localAccess({...data,receipts:{result:{files:data.receipts}}});
  assert.equal(x.status,damage?'content_only':'checked_read_only');assert.equal(x.identitySource,'provider_mapping');
  assert.equal(x.writeAvailable,false);assert.deepEqual(x.versions,input.receipts.map(r=>r.current_version_number));
  assert.equal(x.pending,0);assert.deepEqual(a.writes,[]);
 }
});
test('files取得で対応元・版・ファイル内容・応答の一意性を照合し、すり替えと推測を拒否',async t=>{
 const {input}=await localExample(t,'missing'),data=filesExample(input);
 for(const change of [
  x=>delete x.latest.results[0].file_id, x=>x.receipts[0].file_id=x.ownerId,
  x=>x.latest.results[0].file_id=x.latest.results[1].file_id,
  x=>x.latest.results.push({...x.latest.results[0]}),x=>x.receipts[0]=x.receipts[1],
  x=>x.receipts[1].version_id='04',x=>x.receipts[1].current_version_number=999,
  x=>x.receipts[1].library_file_id=x.ownerId,x=>x.receipts[0].workspace_path='other',
  x=>x.receipts[1].path=x.receipts[0].path,x=>x.latest.results[2].size_bytes=10,
  x=>x.latest.results[0].sha256='a'.repeat(64),x=>x.latest.results[0].name='wrong',
  x=>x.receipts={success:false,files:x.receipts},x=>x.latest.has_more=true,
  x=>x.latest.results[0].status='failed',x=>x.receipts[0].isError=true
 ]){
  const other=structuredClone(data);change(other);assert.throws(()=>localAccess(other));
 }
 const fixed=[input.pins.idx,input.pins.org,input.ownerId];
 for(const x of data.latest.results){x.current_version_number=Number(x.version_id);x.version_id='opaque-'+x.file_id}
 for(const r of data.receipts)r.version_id='opaque-'+r.file_id;
 assert.equal(localAccess(data).status,'content_only');
 delete data.latest.results[0].current_version_number;
 assert.throws(()=>filesIO.batch(fixed,data.receipts,data.latest),/missing_or_conflicting_version_number/);
});
function nativeIO(t,{damage,corrupt=false,race=false,lose=false,indirect=false}={}){
 const a=portable(t,{damage});
 let serial=0,calls=0,stages=0,queries=0;
 const backing=new Map([...a.objects.keys()].map(id=>[id,'object'+serial++])),staged=new Map();
 const lookup=async id=>{
  queries++;
  const obj=a.objects.get(id);
  return {results:[{library_file_id:id,file_id:backing.get(id),version_id:String(obj.version),name:obj.path.split('/').pop()}]};
 };
 const materialize=async row=>{
  const r=await a.options.readLatest(row.library_file_id);
  return {file_id:backing.get(row.library_file_id),path:r.workspace_path,version_id:r.current_version_number};
 };
 const stage=async p=>{
  stages++;const blob='temporary'+serial++,b=readFileSync(p);
  const dst=join(mkdtempSync(a.file('stage-blob-')),p.split('/').pop());writeFileSync(dst,corrupt?'changed':b);
  staged.set(blob,{src:p,path:dst});
  if(race)a.objects.get('index').version++;
  return {file_id:blob,file_name:p.split('/').pop(),file_size_bytes:b.length};
 };
 const materializeStage=async id=>({file_id:id,path:staged.get(id).path});
 const fingerprint=async p=>{const b=readFileSync(p);return {size_bytes:b.length,sha256:hash(b)}};
 const update=async({operations})=>{
  calls++;assert.equal(operations.length,1);
  const [op]=operations;assert.equal(op.operation,'update');
  const p=staged.get(op.file_uri.file_id).path;
  const res=await a.api.mcp__codex_apps__library_replace_library_file({file:p,library_file_id:op.library_file_id,expected_current_version:op.expected_current_version});
  backing.set(op.library_file_id,op.file_uri.file_id);
  if(lose)throw Error('response unknown');
  return {results:[{...res.structuredContent,file_id:indirect?'wrong':op.file_uri.file_id}]};
 };
 const options={...a.options,readLatest:filesIO.reader({lookup,materialize}),
  replaceVersioned:filesIO.replacement({lookup,stage,materializeStage,fingerprint,update})};
 const replaceFile=async request=>{
  calls++;
  const response=await a.api.mcp__codex_apps__library_replace_library_file(request);
  const backingId='replacement'+serial++;
  backing.set(request.library_file_id,backingId);
  return {results:[{...response.structuredContent,file_id:backingId}]};
 };
 return {...a,host:bridge(options),native:{lookup,materialize,stage,materializeStage,update,replaceFile},counts:()=>({calls,stages,queries})};
}
test('files形式で模擬20便を自部署受領、条件付き更新と再読・確定・再受領拒否',async t=>{
 const a=nativeIO(t),sender=bind(who,a.file(filename(who))),items=[];
 for(let number=1;number<=20;number++){
  const key=sender.send({caseId:'DEV-450',number,to:[to],subject:'案内',body:String(number)});
  sender.deliver(key,to,a.file(filename(to)));items.push({key,digest:sender.read(key).digest,summary:'確認'+number});
 }
 const ix=JSON.parse(readFileSync(a.file(idx)));for(const d of ix.departments)d.sha256=hash(readFileSync(a.file(d.file)));
 const ready=audit(ix,join(a.file(idx),'..'));writeFileSync(a.file(idx),JSON.stringify(ready));
 const input={...a.input,who:to,ownerId:to,url:ready.departments.find(d=>d.name===to).url,request:{action:'receiveMany',data:{items}}};
 assert.equal((await a.host.checkAccess(input)).pending,20);assert.equal(a.counts().calls,0);
 const r=await a.host.runWhenFree(input);assert.equal(r.status,'verified');
 assert.equal(JSON.parse(readFileSync(r.done.path)).received,20);
 assert.equal((await a.host.checkAccess(input)).pending,0);assert.equal(a.counts().calls,3);
 await assert.rejects(a.host.runWhenFree(input));assert.equal(a.counts().calls,3);
});
test('属性なしは保存前に停止し、ステージ内容の不一致・直前改版も更新しない',async t=>{
 for(const opts of [{damage:'missing'},{corrupt:true},{race:true}]){
  const a=nativeIO(t,opts);await assert.rejects(a.host.runWhenFree(a.input));
  assert.equal(a.counts().calls,0);
  if(opts.damage)assert.equal(a.counts().stages,0);
 }
});
test('filesの版指定更新後に応答喪失・実体ID不一致が起きても同じ更新を再発行しない',async t=>{
 for(const opts of [{lose:true},{indirect:true}]){
  const a=nativeIO(t,opts);await assert.rejects(a.host.runWhenFree(a.input));
  assert.equal(a.counts().calls,1);assert.deepEqual(a.writes,['index']);
  const next=await a.host.runWhenFree(a.input);assert.equal(next.status,'reconcile');assert.equal(a.counts().calls,1);
 }
});

import {dialogue,office} from './ledger-files-session.mjs';
function sessionExample(t,mode){
 const a=nativeIO(t,{damage:mode==='conflict'?'identity':'missing'}),m=a.native;
 let old,latestBlob,reads=0;
 async function lookup(id){
  const data=await m.lookup(id),row=data.results[0];latestBlob={...row};
  if(mode==='digest'||mode==='bad-digest')row.sha256=mode==='digest'?hash(readFileSync(a.objects.get(id).path)):'0'.repeat(64);
  return data;
 }
 async function materialize(id){
  assert.equal(id,latestBlob.file_id);old=await m.materialize(latestBlob);return old;
 }
 async function materializeFixed(id){
  ++reads;assert.equal(id,latestBlob.library_file_id);
  if(mode==='reused')return old;
  const r=await m.materialize((await m.lookup(id)).results[0]);
  if(mode==='alter')writeFileSync(r.path,'other bytes');
  return r;
 }
 const transport={lookup,materialize,materializeFixed,...{stage:m.stage,materializeStage:m.materializeStage,update:m.update}};
 if(mode==='none')delete transport.materializeFixed;
 return {...a,transport,reads:()=>reads,auditPath:a.file('files-session.log')};
}
function simulatedInbox(a, count) {
 const sender=bind(who,a.file(filename(who))),items=[];
 for(let number=1;number<=count;number++){
  const key=sender.send({caseId:'DEV-451',number,to:[to],subject:'通知',body:String(number)});
  sender.deliver(key,to,a.file(filename(to)));items.push({key,digest:sender.read(key).digest,summary:'読了'+number});
 }
 const ix=JSON.parse(readFileSync(a.file(idx)));for(const d of ix.departments)d.sha256=hash(readFileSync(a.file(d.file)));
 const ready=audit(ix,join(a.file(idx),'..'));writeFileSync(a.file(idx),JSON.stringify(ready));
 return {...a.input,who:to,ownerId:to,url:ready.departments.find(d=>d.name===to).url,request:{action:'receiveMany',data:{items}}};
}
test('属性が6つとも欠けても固定ID・実体IDで別々に取得し、原本一致時のみ模擬20便を正式受領',async t=>{
 const a=sessionExample(t),input=simulatedInbox(a,20);
 let seq=0;const operations=[];
 const exchange=async({seq:n,kind,args})=>{assert.equal(n,++seq);
  const method={lookup:'lookup',by_backing_id:'materialize',by_fixed_id:'materializeFixed',
   stage_private:'stage',read_staged:'materializeStage',conditional_update:'update'}[kind];
  operations.push(kind);return {seq:n,ok:true,result:await a.transport[method](args)}};
 const x=await dialogue({mode:'check',input,auditPath:a.auditPath,exchange});
 assert.deepEqual(x.proof,['independent_fixed_and_backing']);assert.equal(x.pending,20);assert.equal(a.reads(),3);
 assert(!operations.includes('stage_private'));assert.deepEqual(a.writes,[]);
 seq=0;const out=await dialogue({mode:'receive',input,auditPath:a.auditPath,exchange});
 assert.equal(out.status,'verified');assert.deepEqual(a.writes,['index',to,'index']);
 assert.equal(JSON.parse(readFileSync(out.done.path)).received,20);
 seq=0;assert.equal((await dialogue({mode:'check',input,auditPath:a.auditPath,exchange})).pending,0);
 seq=0;await assert.rejects(dialogue({mode:'receive',input,auditPath:a.auditPath,exchange}));assert.equal(a.writes.length,3);
});
test('独立の固定ID読取がなくても公式の内容ハッシュがあれば検証できる',async t=>{
 const a=sessionExample(t,'digest');delete a.transport.materializeFixed;
 const h=office({...a.transport,auditPath:a.auditPath});
 const out=await h.check(a.input);assert.deepEqual(out.proof,['registry_digest']);
 assert.equal(out.writeAvailable,false);assert.equal(a.reads(),0);assert.deepEqual(a.writes,[]);
});
test('単一の取得、同じコピー、不一致、属性矛盾、古い応答、別の操作では保存しない',async t=>{
 for(const mode of ['none','reused','alter','conflict','bad-digest']){
  const a=sessionExample(t,mode),h=office({...a.transport,auditPath:a.auditPath});
  await assert.rejects(h.check(a.input));await assert.rejects(h.receive(a.input),/owner receive only/);
  assert.deepEqual(a.writes,[]);
 }
 const a=sessionExample(t);
 await assert.rejects(dialogue({mode:'check',input:a.input,auditPath:a.auditPath,exchange:async()=>({seq:0,ok:true,result:{}})}));
 assert.deepEqual(a.writes,[]);
});

test('応答変更時も未知の補助項目、並び順、任意項目の省略を許容する',async t=>{
 const {input}=await localExample(t,'missing');
 const sample=filesExample(input);
 const future=structuredClone(sample);
 for(const row of [...future.receipts,...future.latest.results])row.additional_metadata={sample:true};
 future.latest.results.reverse();
 for(const row of future.latest.results)delete row.size_bytes;
 assert.deepEqual(localAccess(future),localAccess(sample));
 const a=portable(t);
 const readLatest=async id=>({structuredContent:null,content:[{type:'text',text:JSON.stringify(await a.options.readLatest(id))}]});
 assert.equal((await bridge({...a.options,readLatest}).checkAccess(a.input)).status,'checked');
});

test('成功・属性適用フラグの型変更を取得時に検出し、保存要求を出さない',async t=>{
 const {input}=await localExample(t,'missing');
 for(const native of [true,false]){
  for(const flag of [{success:'false'},{ok:1},{local_metadata_applied:'false'}]){
   const sample=native?filesExample(input):structuredClone(input);
   Object.assign(sample.receipts[0],flag);
   assert.throws(()=>localAccess(sample));
   const changedMetadata=native?filesExample(input):structuredClone(input);
   Object.assign(changedMetadata.latest.results[0],flag);
   assert.throws(()=>localAccess(changedMetadata));
  }
 }
 for(const wrap of [r=>({...r,success:'false'}),r=>({success:false,structuredContent:r}),
  r=>({structuredContent:{ok:'true',structuredContent:r}}),r=>({...r,local_metadata_applied:'false'})]){
  const a=portable(t);
  const readLatest=async id=>wrap(await a.options.readLatest(id));
  const h=bridge({...a.options,readLatest});
  await assert.rejects(h.runWhenFree(a.input));assert.deepEqual(a.writes,[]);
 }
});

test('更新応答の成功フラグの型変更を検出し、保存済みの予約を再発行しない',async t=>{
 const a=portable(t);
 const replaceVersioned=async req=>{
  const r=await a.options.replaceVersioned(req);
  r.structuredContent.structuredContent.results[0].success='false';
  return r;
 };
 const h=bridge({...a.options,replaceVersioned});
 await assert.rejects(h.runWhenFree(a.input),e=>e.unconfirmed===true);
 assert.deepEqual(a.writes,['index']);
 assert.equal((await h.runWhenFree(a.input)).status,'reconcile');assert.deepEqual(a.writes,['index']);
});


for (const mode of ['receive-file','receive-upload','receive-managed-upload']) {
 test(mode+' は外部ステージなしで自部署の21便を版指定で保存し、再読・確定する',async t=>{
  const a=sessionExample(t),input=simulatedInbox(a,21),updates=[];
  let seq=0;
  async function exchange({seq:n,kind,args}) {
   assert.equal(n,++seq);
   const reads={lookup:'lookup',by_backing_id:'materialize',by_fixed_id:'materializeFixed'};
   if(reads[kind]) return {seq:n,ok:true,result:await a.transport[reads[kind]](args)};
   let request=args;
   if(mode==='receive-upload'){
    assert.equal(kind,'replace_upload');
    assert.equal(args.uploads.length,1);
    const {purpose,local_path,...target}=args.uploads[0];
    assert.equal(purpose,'replace_library_file');
    request={...target,file:local_path};
   }else if(mode==='receive-managed-upload'){
    assert.equal(kind,'managed_upload');
    assert.equal(args.operations.length,1);
    const {operation,container_path,overwrite,...target}=args.operations[0];
    assert.equal(operation,'upload');
    assert.equal(overwrite,true);
    request={...target,file:container_path};
   }else assert.equal(kind,'replace_file');
   assert.deepEqual(Object.keys(request).sort(),['expected_current_version','file','library_file_id']);
   updates.push(request);
   return {seq:n,ok:true,result:await a.native.replaceFile(request)};
  }
  const result=await dialogue({mode,input,auditPath:a.auditPath,exchange});
  assert.equal(result.status,'verified');
  assert.equal(JSON.parse(readFileSync(result.done.path)).received,21);
  assert.equal(JSON.parse(readFileSync(result.done.path)).pending,0);
  assert.deepEqual(updates.map(x=>x.library_file_id),['index',to,'index']);
  assert.equal(updates[2].expected_current_version,updates[0].expected_current_version+1);
  assert.equal(a.counts().stages,0);
  seq=0;
  await assert.rejects(dialogue({mode,input,auditPath:a.auditPath,exchange}));
  assert.equal(updates.length,3);
 });
}
test('直接保存で期待版の相違・応答喪失・戻り先の相違・再取得時の破損を識別する',async t=>{
 for(const failure of ['stale','unknown','wrong_id','wrong_version','bad_bytes']){
  const a=sessionExample(t),input=simulatedInbox(a,1);
  let queries=0;
  const transport={lookup:a.transport.lookup,materialize:a.transport.materialize,materializeFixed:a.transport.materializeFixed,
   auditPath:a.auditPath,replaceFile:async req=>{
    if(failure==='stale')throw Error('unexpected update');
    const answer=await a.native.replaceFile(req);
    if(failure==='unknown')throw Error('unknown outcome');
    if(failure==='wrong_id')answer.results[0].library_file_id=to;
    if(failure==='wrong_version')answer.results[0].current_version_number++;
    if(failure==='bad_bytes')writeFileSync(a.objects.get(req.library_file_id).path,'changed');
    return answer;
   }};
  if(failure==='stale'){
   // A genuine provider-side CAS rejects a competing version.
   transport.replaceFile=async req=>{
    queries++;
    a.objects.get(req.library_file_id).version++;
    return a.native.replaceFile(req);
   };
  }
  await assert.rejects(office(transport).receive(input));
  assert.deepEqual(a.writes,failure==='stale'?[]:['index']);
  if(failure==='stale')assert.equal(queries,1);
 }
});

test('監視は全件の実保存を照合した予約の索引だけを確定する',async t=>{
 const {watchStep}=await import('./save-check.mjs');
 const {spec,file,target,ledger}=setup(t),prepared=ledger();
 const fresh=r=>({...r,sha256:hash(readFileSync(r.path))});
 const s={who,ownerId:who,url:spec.url,pins:spec.pins,base:fresh(prepared.reservation),tree:fresh(spec.tree),
  proofs:[who,to].map(n=>fresh(target(n)))};
 assert.equal(watchStep(s).phase,'reserved');
 for(const [slot,name] of [who,to].entries()){
  const output=prepare({...prepared,slot,remote:target(name)});
  const r=target(name,'fetched');copyFileSync(output.request.file,r.path);r.version++;
  prepared.versions[name]=r;s.proofs[slot]=fresh(r);
  assert.equal(watchStep(s).phase,slot?'all_saved':'partly_saved');
 }
 const expected=watchStep(s);
 const complete={...s,expected,phase:'confirmReservation',remote:s.base,intent:spec.intent};
 const req=prepare(complete).request;
 assert.equal(req.library_file_id,s.pins.idx);assert.equal(req.expected_current_version,s.base.version);
 const j=JSON.parse(readFileSync(req.file));assert.equal(j.operation,undefined);assert.equal(j.lastOperation.id,spec.intent.id);
 assert.throws(()=>prepare({...complete,expected:{...expected,progress:'changed'}}));
 assert.throws(()=>prepare({...complete,who:to}));
 assert.equal(watchStep({...s,proofs:[s.proofs[0],{...s.proofs[1],version:8}]}).phase,'version_conflict');
});

test('便34・同一台帳の受領3件と決定1件を1予約で保存し、前後を同じ模擬環境で比較',async t=>{
 const results=[];
 for(const compact of [false,true]){
  const a=store(t),input=simulatedInbox(a,3),stats={files:0,bytes:0,groups:0,metadata:0,waits:0};
  const measured=async id=>{
   const r=await a.read(id);stats.files++;stats.bytes+=readFileSync(r.workspace_path).length;return r;
  };
  const reader=async id=>{stats.groups++;return measured(id)};
  if(compact)reader.many=async ids=>{stats.groups++;return Promise.all(ids.map(measured))};
  const api={...a.api,ledgerVerifyById:true,compactTurn:compact,
   mcp__codex_apps__library_search:async arg=>{stats.metadata++;return a.api.mcp__codex_apps__library_search(arg)}};
  const host=connect(api,reader,save,import.meta.dirname,a.file('compare.log'),async()=>{stats.waits++});
  const {items}=input.request.data;
  const record={job:'DEV-452',event:'progress1',state:'進行中',kind:'進捗',text:'検査を開始した。'};
  const aiIn=[],aiOut=[],start=performance.now();
  const full=async()=>JSON.parse(readFileSync((await host.inspectTurn({...input,purpose:'next'})).path));
  const before=await full();assert.equal(before.letters.length,3);aiIn.push(before);
  const send=async request=>{
   aiOut.push(request);
   const r=await host.runWhenFree({...input,request});assert.equal(r.status,'verified');
   aiIn.push(compact?{status:r.status,attempt:r.attempt,operation:r.operation,indexVersion:r.done.version,ownerVersion:r.versions[to].version}:r);
  };
  if(compact)await send({action:'receiveMany',data:{items,records:[{...record,expected:null}]}});
  else{await send(input.request);await send({action:'record',data:record})}
  const after=JSON.parse(readFileSync((await host.inspectTurn({...input,purpose:'next',cursor:before.cursor})).path));
  aiIn.push(after);assert.equal(after.pending,0);
  assert.equal(after.jobs.find(r=>r.job===record.job).state,'進行中');
  const elapsedMs=Math.round(performance.now()-start);
  const count=sequence=>sequence.reduce((acc,v)=>acc+Array.from(JSON.stringify(v)).length,0);
  results.push({compact,elapsedMs,...stats,writes:a.writes.length,returnedChars:count(aiIn),requestChars:count(aiOut)});
  const clean=await host.inspectTurn({...input,purpose:'next',cursor:after.cursor});
  assert.equal(clean.fetched,0);
  assert.deepEqual(JSON.parse(readFileSync(clean.path)).jobs,[]);
  assert.equal(a.writes.length,compact?3:6);
  await assert.rejects(host.runWhenFree({...input,request:{action:'receiveMany',data:{items,records:[{...record,expected:null}]}}}));
  assert.equal(a.writes.length,compact?3:6);
 }
 const [old,now]=results;
 assert(now.files<old.files&&now.groups<old.groups);
 assert(now.returnedChars+now.requestChars<old.returnedChars+old.requestChars);
 console.log('turn-comparison '+JSON.stringify(results));
});

test('便別要約・月別履歴と複数案件を原子的に保存し、末尾失敗・他部署・凍結・古い決定を拒絶',t=>{
 const a=store(t),input=simulatedInbox(a,3),items=input.request.data.items;
 const actor=bind(to,a.file(filename(to)));
 const rec=(job,event)=>({job,event,kind:'進捗',text:'確認',state:'進行中',expected:null});
 const first=rec('DEV-503','r1'),second=rec('DEV-504','r2');
 assert.throws(()=>actor.batch(items,[first,{...second,text:''}]));
 assert.throws(()=>actor.batch(items,[first,{...second,expected:'old'}]));
 assert.throws(()=>bind(board,a.file(filename(board))).batch(items,[first]));
 assert.equal(actor.read(items[0].key).digest,items[0].digest);
 assert.throws(()=>actor.batch([items[1]],[first]));
 assert.deepEqual(actor.batch(items,[first,second]),items.map(r=>r.key));
 assert.throws(()=>actor.batch(items,[first]));
 const db=new DatabaseSync(a.file(filename(to)),{readOnly:true});
 assert.equal(db.prepare('select count(*) n from history').get().n,3);
 assert.equal(db.prepare("select count(*) n from jobs where state='進行中'").get().n,2);
 assert.equal(db.prepare("select count(distinct month) n from history").get().n,1);db.close();
 const frozen={...rec('DEV-555','freeze'),state:'凍結'};actor.record(frozen);
 const c=new DatabaseSync(a.file(filename(to)),{readOnly:true});
 const expected=hash(JSON.stringify(c.prepare('select * from jobs where job=?').get(frozen.job)));c.close();
 assert.throws(()=>actor.batch([],[{...frozen,event:'thaw',state:'進行中',expected}]),/protected job/);
});

test('競合中に索引だけを取得し、解除後に三原本を照合して一度だけ保存',async t=>{
 const a=store(t,{busy:2}),calls=[],waits=[];
 const reader=async id=>{calls.push(id);return a.read(id)};
 reader.many=ids=>Promise.all(ids.map(reader));
 const host=connect({...a.api,compactTurn:true},reader,save,import.meta.dirname,a.file('fast.log'),ms=>waits.push(ms));
 const r=await host.runWhenFree(a.input);
 assert.deepEqual(calls.slice(0,3),['index','index','index']);
 assert.equal(r.attempt,3);assert.equal(waits.length,2);assert.deepEqual(a.writes,['index',who,to,'index']);
});

test('差分カーソルは未受領を維持し、新着だけを返す。欠損・破損・不明版では原本を再取得',async t=>{
 const a=store(t),input=simulatedInbox(a,1),host=connect(a.api,a.read,save,import.meta.dirname,a.file('view.log'));
 const peek=async cursor=>{
  const r=await host.inspectTurn({...input,purpose:'next',cursor});
  return {...JSON.parse(readFileSync(r.path)),fetched:r.fetched};
 };
 const cold=await peek();assert.equal(cold.fetched,3);assert.equal(cold.letters.length,1);
 const warm=await peek(cold.cursor);assert.equal(warm.fetched,0);assert.equal(warm.pending,1);assert.deepEqual(warm.letters,[]);
 const path=join(a.file('views'),readdirSync(a.file('views'))[0],'latest.json'),rows=JSON.parse(readFileSync(path)).rows;
 writeFileSync(rows[0].path,'broken');rmSync(rows[1].path);
 assert.equal((await peek(warm.cursor)).fetched,2);
 const extra=await host.runWhenFree({...a.input,request:{action:'send',data:{caseId:'DEV-451',number:2,to:[to],subject:'追加',body:'追加原文'}}});
 assert.equal(extra.status,'verified');const next=await peek(warm.cursor);
 assert.equal(next.pending,2);assert.deepEqual(next.letters.map(r=>r.key),['DEV-451/2']);
 assert.equal((await peek('missing')).letters.length,2);
 const report=JSON.parse(readFileSync((await host.inspectTurn({...input,purpose:'overview'})).path));
 assert.match(report.overview,/未受領/);assert.equal(a.writes.length,4);
});

import openTurn from './turn.cjs';
test('短い入口で初回一括取得、再利用、破損修復、改版と空受信欄の無書込みを確認',async t=>{
 const a=store(t),repo=a.file('source'),dir=join(repo,'tools');
 mkdirSync(dir,{recursive:true});
 for(const n of readdirSync(import.meta.dirname).filter(n=>n==='PROJECT-RULES.md'||/\.(py|mjs|cjs)$/.test(n)&&!n.endsWith('.test.mjs')))
  copyFileSync(join(import.meta.dirname,n),join(dir,n));
 const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8'}).trim();
 for(const n of ['tools/WORK-LEDGER.md','COMMON-DEVELOPMENT.md'])copyFileSync(join(import.meta.dirname,'..',n),join(repo,n));
 git('init','-q');git('add','tools','COMMON-DEVELOPMENT.md');
 const commit=()=>{git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture');return git('rev-parse','HEAD')};
 let revision=commit();const calls=[];
 const api={...a.api,mcp__codex_apps__library_prepare_materialize:async({items,destination})=>{
  calls.push(items.length);
  const transfers=await Promise.all(items.map(async({library_file_id:id})=>{
   const r=await a.read(id),name=r.workspace_path.split('/').pop(),p=join(destination.directory,name);
   copyFileSync(r.workspace_path,p);
   execFileSync('python3',['-c',"import os,sys; p,i,v=sys.argv[1:];os.chmod(p,0o600);os.setxattr(p,'user.library-file-id',i.encode());os.setxattr(p,'user.library-file-version',v.encode())",p,id,String(r.current_version_number)]);
   return {library_file_id:id,current_version_number:r.current_version_number,file_name:name,workspace_path:p};
  }));return {structuredContent:{transfers:transfers.reverse()}};
 }};
 const privateDir=a.file('private'),binding={...a.input,who:to,ownerId:to,url:JSON.parse(readFileSync(a.file(idx))).departments.find(d=>d.name===to).url};
 const open=()=>openTurn({tools:api,repo,revision,privateDir,binding,origin:{kind:'manual',designatedOwner:binding.who,conversationUrl:binding.url}});
 const first=await open();assert(first.installed);
 const start=await first.inspect('next');assert.equal(start.pending,0);assert.deepEqual(calls,[3]);
 const warm=await open();assert.equal(warm.installed,false);
 assert.equal((await warm.finish(start.cursor)).pending,0);assert.deepEqual(calls,[3]);
 assert.deepEqual(await warm.commit({}),{status:'unchanged'});
 assert.deepEqual(a.writes,[]);
 const corrupt=join(privateDir,'runtime',readdirSync(join(privateDir,'runtime')).find(n=>n.startsWith(revision)),'ledger-host.cjs');
 writeFileSync(corrupt,'broken');assert.equal((await open()).installed,true);
 writeFileSync(join(dir,'extra.mjs'),'// new release\n');git('add','tools');revision=commit();
 assert.equal((await open()).installed,true);
 // Exercise the normal new entry and batch transfer path through all three writes.
 const input=simulatedInbox(a,3);
 // Simulate freshly visible input using normal metadata increments.
 for(const id of ['index',to,who])a.objects.get(id).version++;
 const ix=JSON.parse(readFileSync(a.file(idx)));
 for(const d of ix.departments)if([to,who].includes(d.name))d.version++;
 writeFileSync(a.file(idx),JSON.stringify(ix));
 const check=await warm.inspect('next');assert.equal(check.pending,3);
 assert.deepEqual(await warm.forMessage('　２　'),{...check,command:'next'});
 assert.equal((await warm.forMessage('二',{awaitingNumber:true})).command,'selection');
 assert.equal((await warm.forMessage('2',{inEnvelope:true})).command,'other');
 assert.deepEqual(a.writes,[]);
 const stamp=execFileSync(process.execPath,[join(dir,'project-policy.cjs'),'stamp'],{encoding:'utf8'}).trim();
 const session=await warm.begin('２',{stamp});
 assert.equal(session.view.command,'next');assert.equal(session.view.pending,3);
 assert(session.detail.includes('登録順'));assert(!session.detail.includes('実機試験'));
 await assert.rejects(session.receive({summaries:{foreign:'要約'}}));
 await assert.rejects(warm.begin('２',{stamp:'a'.repeat(64)}),/正本参照/);
 const choice=await warm.begin('２',{stamp,awaitingNumber:true});
 assert.equal(choice.view.command,'selection');await assert.rejects(choice.receive({summaries:{}}));
 assert.equal((await choice.end()).pending,3);assert.deepEqual(a.writes,[]);
 const out=await warm.commit({items:input.request.data.items,records:[{job:'DEV-600',event:'checked',expected:null,state:'進行中',text:'結果',kind:'進捗'}]});
 assert.equal(out.status,'verified');assert.deepEqual(a.writes,['index',to,'index']);
 assert.equal((await warm.finish(check.cursor)).pending,0);
});
test('結合保存後の応答喪失から、受領と記録を再実行せず索引だけを確定',async t=>{
 const a=store(t),input=simulatedInbox(a,3),record={job:'DEV-590',event:'one',text:'記録',kind:'進捗',state:'進行中',expected:null};
 let lose=true;
 const api={...a.api,compactTurn:true,mcp__codex_apps__library_replace_library_file:async req=>{
  const result=await a.api.mcp__codex_apps__library_replace_library_file(req);
  if(lose&&req.library_file_id===to){lose=false;throw Error('response lost')}
  return result;
 }};
 const host=connect(api,a.read,save,import.meta.dirname,a.file('lost.log'));
 const req={...input,request:{...input.request,data:{...input.request.data,records:[record]}}};
 await assert.rejects(host.runWhenFree(req),e=>e.unconfirmed);
 assert.deepEqual(a.writes,['index',to]);assert.equal((await host.runWhenFree(req)).status,'reconcile');
 const expected=await host.observeReservation(a.input);assert.equal(expected.phase,'all_saved');
 assert.equal((await host.completeReservation({...a.input,expected})).status,'verified');
 assert.deepEqual(a.writes,['index',to,'index']);
 assert.equal((await host.checkAccess(input)).pending,0);
});

test('二部署が同時に記録を開始しても順に確定し、別部署の状態と版を保つ',async t=>{
 const a=store(t);
 let reserveSeen,wakeOwner,finished;
 const reserved=new Promise(r=>{reserveSeen=r}),release=new Promise(r=>{wakeOwner=r}),done=new Promise(r=>{finished=r});
 let held=false,waits=0;
 const firstApi={...a.api,compactTurn:true,mcp__codex_apps__library_replace_library_file:async req=>{
  const saved=await a.api.mcp__codex_apps__library_replace_library_file(req);
  if(!held&&req.library_file_id==='index'){held=true;reserveSeen();await release}
  return saved;
 }};
 const h1=connect(firstApi,a.read,save,import.meta.dirname,a.file('first.log'));
 const h2=connect({...a.api,compactTurn:true},a.read,save,import.meta.dirname,a.file('second.log'),async()=>{waits++;wakeOwner();await done});
 const row=JSON.parse(readFileSync(a.file(idx))).departments.find(d=>d.name===to);
 const data={records:[{job:'DEV-600',event:'test',state:'進行中',kind:'進捗',text:'初回',expected:null}]};
 const first=h1.runWhenFree({...a.input,request:{action:'record',data}}).finally(finished);
 await reserved;
 const [one,two]=await Promise.all([first,h2.runWhenFree({...a.input,who:to,ownerId:to,url:row.url,request:{action:'record',data}})]);
 assert.equal(one.status,'verified');assert.equal(two.status,'verified');assert.equal(waits,1);
 assert.deepEqual(a.writes,['index',who,'index','index',to,'index']);
 const ix=JSON.parse(readFileSync(two.done.path));assert(!ix.operation);
 for(const d of ix.departments.filter(d=>[to,who].includes(d.name))){
  assert.equal(d.version,4);assert.equal(d.progress[0].job,'DEV-600');
 }
});

import {deliveryResult} from './save-check.mjs';
function measuredHost(a,available=true){
 const stats={groups:0,files:0,bytes:0,metadata:0};
 const take=async id=>{
  const r=await a.read(id);
  stats.files++;stats.bytes+=readFileSync(r.workspace_path).length;
  return {...r,backing:id+'-'+r.current_version_number};
 };
 const reader=async id=>{stats.groups++;return take(id)};
 reader.many=async ids=>{stats.groups++;return Promise.all(ids.map(take))};
 const api={...a.api,ledgerVerifyById:true,compactTurn:true,mcp__codex_apps__library_search:async args=>{
  stats.metadata++;
  const r=await a.api.mcp__codex_apps__library_search(args);
  for(const x of r.structuredContent.results)x.file_id=available?x.library_file_id+'-'+x.version_id:'conflict';
  return r;
 }};
 return {stats,host:connect(api,reader,save,import.meta.dirname,a.file('measurement.log'),async()=>{})};
}
test('送信の本文取得を削減。証跡照合は通信なし。矛盾時は現物に戻る',async t=>{
 for(const available of [false,true]){
  const a=store(t),{host,stats}=measuredHost(a,available),start=performance.now();
  const result=await host.runWhenFree(a.input),before=structuredClone(stats);
  assert.equal(result.status,'verified');
  const report=()=>deliveryResult({...a.input,result});
  assert.equal(report().state,'delivered');assert.equal(report().original.split('\n').at(-1),'本文');
  assert.deepEqual(stats,before);assert.equal(a.writes.length,4);
  assert.equal(stats.files,available?8:21);
  console.log('send-trial',JSON.stringify({available,...stats,ms:Math.round(performance.now()-start),writes:a.writes.length,report:Array.from(JSON.stringify(report())).length}));
  result.versions[to].sha256='f'.repeat(64);assert.throws(report);
 }
});
test('再開の優先順位、送信控え保存後の中断、証拠改変、他部署の代理再開禁止',async t=>{
 const a=store(t,{failLedger:true}),{host}=measuredHost(a);
 const inspect=async input=>JSON.parse(readFileSync((await host.inspectTurn({...input,purpose:'resume'})).path));
 const initial=await inspect(a.input);assert.equal(initial.resume.who,who);
 assert.equal(initial.pending,0);assert.deepEqual(initial.resume.versions,[3,3,3]);
 await assert.rejects(host.runWhenFree(a.input));
 const r=await inspect(a.input);assert.equal(r.recovery.next,to);assert.equal(r.recovery.saved,1);
 assert.equal(r.recovery.phase,'ledger');assert.match(r.recovery.original,/本文/);
 const other=await inspect({...a.input,who:to,ownerId:to,url:JSON.parse(readFileSync(a.file(idx))).departments[1].url});
 assert.equal(other.recovery.phase,'await_owner');assert.equal(other.recovery.original,undefined);
 a.objects.get(to).version++;await assert.rejects(inspect(a.input));
 assert.equal(a.writes.length,3);
});
test('新スレは3便の原文から開始。確認済みだけ省略、同時更新時は再計算',async t=>{
 const a=store(t),input=simulatedInbox(a,3),{host,stats}=measuredHost(a);
 const get=async cursor=>JSON.parse(readFileSync((await host.inspectTurn({...input,purpose:'resume',cursor})).path));
 const r=await get();assert.equal(r.letters.length,3);
 assert.equal(r.repositorySelection.status,'directory_unverified');
 const resumed=await get(r.cursor);
 assert.deepEqual(resumed.letters,[]);assert.equal(stats.files,3);
 assert.equal(resumed.repositorySelection.status,'directory_unverified');
 assert.equal((await get('0'.repeat(64))).letters.length,3);
 const b=store(t,{race:true}),run=measuredHost(b);
 const result=await run.host.runWhenFree(b.input);
 assert.equal(result.attempt,2);assert.equal(deliveryResult({...b.input,result}).rechecked,true);
 assert.equal(b.writes.length,4);
});
test('元の監査記録と予約だけで未保存の宛先から再開、再起動・別原文・操作重複を拒否',async t=>{
 const a=store(t,{failLedger:true}),{host}=measuredHost(a);
 await assert.rejects(host.runWhenFree(a.input));
 const expected=JSON.parse(readFileSync(a.objects.get('index').path)).operation.id;
 const props={...a.input,expected};
 await assert.rejects(host.resumeOwn({...props,expected:'a'.repeat(64)}));
 const bad=structuredClone(props);bad.request.data.body='別の本文';
 await assert.rejects(host.resumeOwn(bad));assert.equal(a.writes.length,3);
 const api={...a.api,mcp__codex_apps__library_replace_library_file:async r=>{
  const id=r.library_file_id,x=a.objects.get(id);assert.equal(r.expected_current_version,x.version);
  x.version++;x.path=r.file;a.writes.push(id);
  return {structuredContent:{library_file_id:id,current_version_number:x.version}};
 }};
 const recovered=connect(api,a.read,save,import.meta.dirname,a.file('measurement.log'));
 const result=await recovered.resumeOwn(props);
 assert(deliveryResult({...props,result}).rechecked);
 assert.deepEqual(a.writes.slice(3),[to,'index']);
 await assert.rejects(recovered.resumeOwn(props));assert.equal(a.writes.length,5);
});
test('用途別の必読箇所は同じ確定版から抽出し、欠損時に正本へ戻す',t=>{
 const a=store(t),repo=a.file('source');mkdirSync(repo);mkdirSync(join(repo,'tools'));
 const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8'}).trim();
 git('init','-q');
 for(const p of ['tools/WORK-LEDGER.md','COMMON-DEVELOPMENT.md','tools/turn-bundle.py'])copyFileSync(join(import.meta.dirname,'..',p),join(repo,p));
 const install=()=>{
  git('add','.');git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture');
  return JSON.parse(execFileSync('python3',['-I',join(repo,'tools/turn-bundle.py'),repo,git('rev-parse','HEAD'),a.file('local')],{encoding:'utf8'})).guides;
 };
 const good=install(),f=join(repo,'tools/WORK-LEDGER.md'),src=readFileSync(f,'utf8');
 assert.equal(good.digest,hash(src));
 for(const purpose of ['common','start','board','mail','recovery']){
  const g=good[purpose];assert.equal(src.split('\n').slice(g.lines[0]-1,g.lines[1]).join('\n'),g.text);
 }
 writeFileSync(f,src.replaceAll('代理受領','欠損'));assert.equal(install(),null);
});
test('着任では自部署の交代届だけを表示し、個別凍結と未確認案件を区別',async t=>{
 const a=store(t),owner=bind(who,a.file(filename(who)));
 owner.record({event:'pause',job:'DEV-400',kind:'試験',state:'凍結',text:'停止'});
 for(const [number,subject] of [[1,who+'第9スレへの交代届'],[2,'別部署交代と登録の事前通知']]){
  const key=owner.send({caseId:'DEV-033',number,subject,to:[board],body:'試験'});
  owner.deliver(key,board,a.file(filename(board)));
 }
 const ix=JSON.parse(readFileSync(a.file(idx)));
 for(const d of ix.departments)d.sha256=hash(readFileSync(a.file(d.file)));
 writeFileSync(a.file(idx),JSON.stringify(audit(ix,join(a.file(idx),'..'))));
 const {host}=measuredHost(a);
 const read=async purpose=>JSON.parse(readFileSync((await host.inspectTurn({...a.input,purpose})).path));
 const r=await read('resume'),full=await read('next');
 assert.equal(r.resume.notice.key,'DEV-033/1');assert.equal(r.resume.frozen,false);
 assert.deepEqual(r.resume.frozenJobs,['DEV-400']);
 assert.deepEqual(r.resume.unconfirmed,['DEV-033']);
 assert.deepEqual([...r.jobs.map(j=>j.job),...r.resume.unconfirmed].sort(),full.jobs.map(j=>j.job).sort());
});

test('一括起動と短い受領入力。確定版の再利用、原文改変、古い版、別所有者を検査',async t=>{
 const a=store(t),input=simulatedInbox(a,3),repo=a.file('repo'),dir=join(repo,'tools');
 mkdirSync(dir,{recursive:true});
 for(const n of readdirSync(import.meta.dirname).filter(n=>n==='PROJECT-RULES.md'||/\.(py|mjs|cjs)$/.test(n)&&!n.endsWith('.test.mjs')))
  copyFileSync(join(import.meta.dirname,n),join(dir,n));
 const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8'}).trim();
 git('init','-q');git('add','tools');git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture');
 const revision=git('rev-parse','HEAD'),privateDir=a.file('private');
 const calls=[],counts={exec:0,meta:0};let truncate=false;
 const api={...a.api,exec_command:async args=>{
  counts.exec++;const r=await a.api.exec_command(args);
  if(truncate&&args.cmd.endsWith(' entry'))r.output=r.output.slice(0,195);
  return r;
 },mcp__codex_apps__library_search:async args=>{
  counts.meta++;const r=await a.api.mcp__codex_apps__library_search(args);
  for(const x of r.structuredContent.results)x.file_id=x.library_file_id+'-'+x.version_id;
  return r;
 },mcp__codex_apps__library_prepare_materialize:async({items,destination})=>{
  calls.push(items.length);
  const transfers=await Promise.all(items.map(async({library_file_id:id})=>{
   const r=await a.read(id),name=r.workspace_path.split('/').pop(),p=join(destination.directory,name);
   copyFileSync(r.workspace_path,p);
   execFileSync('python3',['-c',"import os,sys; p,i,v=sys.argv[1:];os.chmod(p,0o600);os.setxattr(p,'user.library-file-id',i.encode());os.setxattr(p,'user.library-file-version',v.encode())",p,id,String(r.current_version_number)]);
   return {library_file_id:id,current_version_number:r.current_version_number,file_id:id+'-'+r.current_version_number,file_name:name,workspace_path:p};
  }));return {structuredContent:{transfers:transfers.reverse()}};
 }};
 const open=(binding=input)=>openTurn({tools:api,repo,revision,privateDir,binding,origin:{kind:'manual',designatedOwner:binding.who,conversationUrl:binding.url}});
 const turn=await open(),r=await turn.inspect('next'),cold=counts.exec;
 assert.equal(r.pending,3);assert.deepEqual(calls,[3]);
 const warmStart=counts.exec;
 const warmed=await open();const brief=await warmed.inspect('next',r.cursor);const warm=counts.exec-warmStart;
 assert.deepEqual(brief.letters,[]);assert.deepEqual(calls,[3]);
 const record={job:'DEV-600',event:'checked',expected:null,state:'進行中',text:'結果',kind:'進捗'};
 const plain={items:input.request.data.items,records:[record]};
 const short={items:plain.items.map(({key,summary})=>({key,summary})),records:[record]};
 const review=warmed.review(r);
 assert.deepEqual(review.groups,[{sender:who,job:'DEV-451',keys:short.items.map(x=>x.key)}]);
 const summaries=Object.fromEntries([...short.items].reverse().map(x=>[x.key,x.summary]));
 assert.throws(()=>review.commitGrouped({summaries:{[short.items[1].key]:'skip'}}),/earlier/);
 assert.throws(()=>warmed.review(brief).commitGrouped({summaries}),/full next/);
 assert.throws(()=>review.commitGrouped({summaries,records:[record,record]}),/one final/);
 assert.deepEqual(review.view.letters.map(x=>x.original),r.letters.map(x=>x.original));
 const size=(x,y)=>Array.from(JSON.stringify(x)+JSON.stringify(y)).length;
 const sizes=[size(r,plain),size(review.view,short)];
 const tamper=structuredClone(r);tamper.letters[0].original+='不正な変更';
 await assert.rejects(warmed.review(tamper).commit(short));
 await assert.rejects(warmed.review(brief).commit(short));
 const other=await open(a.input);await assert.rejects(other.review(r).commit(short));
 assert.equal(a.writes.length,0);
 const saveStart=counts.exec;
 const saved=await review.commitGrouped({summaries,records:[record]});
 const saveExec=counts.exec-saveStart;
 assert.equal(saved.status,'verified');assert.deepEqual(a.writes,['index',to,'index']);
 const before=calls.length,after=await warmed.finish(r.cursor);
 assert.equal(after.pending,0);
 const more=calls.length-before;
 console.log('native-run',JSON.stringify({cold,warm,saveExec,more,calls,sizes}));
 assert(cold<=8&&warm<=4&&more===0&&sizes[1]<sizes[0]);
 await assert.rejects(review.commit(short));assert.equal(a.writes.length,3);
 const latest=await warmed.inspect('next');
 const next=warmed.review(latest);
 const draft={job:'DEV-600',event:'checked2',state:'完了',text:'確認',kind:'進捗'};
 assert.equal((await next.commit({records:[draft]})).status,'verified');
 await assert.rejects(next.commit({records:[{...draft,event:'old'}]}));
 assert.equal(a.writes.length,6);
 truncate=true;
 assert.equal((await (await open()).finish(latest.cursor)).pending,0);
});
test('一括検査は提供元の自己申告ハッシュを信用せず、属性欠損や偽の実体を拒否する',async t=>{
 for(const damage of ['wrong-id','absent','symlink','hardlink','size','wrong-version','fake-hash']){
  const a=store(t);
  const tools={...a.api,mcp__codex_apps__library_prepare_materialize:async({items,destination})=>{
   const transfers=[];
   for(const {library_file_id:id} of items){
    const r=await a.read(id),name=r.workspace_path.split('/').pop(),p=join(destination.directory,name);
    copyFileSync(r.workspace_path,p);
    const mode=id===who?damage:'good';
    execFileSync('python3',['-c',"import os,sys\np,i,v,mode=sys.argv[1:]\nif mode!='absent':\n os.setxattr(p,'user.library-file-id',b'wrong' if mode=='wrong-id' else i.encode())\n os.setxattr(p,'user.library-file-version',b'99' if mode=='wrong-version' else v.encode())\nif mode=='symlink':\n os.rename(p,p+'-moved')\n os.symlink(p+'-moved',p)\nif mode=='hardlink':\n os.link(p,p+'-other')\n",p,id,String(r.current_version_number),mode]);
    transfers.push({library_file_id:id,file_name:name,workspace_path:p,current_version_number:r.current_version_number,
     sha256:'a'.repeat(64),...(mode==='size'?{size_bytes:0}:{})});
   }
   return {structuredContent:{transfers}};
  }};
  const host=bridge({tools,connect,writer:save,codeDir:import.meta.dirname,auditPath:a.file('reading.log')});
  const call=()=>host.inspectTurn({...a.input,purpose:'next'});
  if(damage==='fake-hash')assert.equal(JSON.parse(readFileSync((await call()).path)).pending,0);
  else await assert.rejects(call());
  assert.deepEqual(a.writes,[]);
 }
});

test('受信入口で短縮入力と次が同じ残件・原文を返す。番号回答・引用・説明・一覧は処理しない',async t=>{
 const a=store(t);
 bind(to,a.file(filename(to))).record({job:'DEV-600',kind:'確認',event:'pending',text:'残件',state:'進行中'});
 const input=simulatedInbox(a,3),{host}=measuredHost(a);
 const get=async(text,options={})=>{
  const r=await host.inspectTurn({...input,message:{text,options}});
  return {command:r.command,...JSON.parse(readFileSync(r.path))};
 };
 const baseline=await get('次');
 assert.equal(baseline.command,'next');assert.equal(baseline.letters.length,3);
 assert(baseline.jobs.length);
 for(const token of ['2','２','二']){
  assert.deepEqual(await get(token),baseline);
  const choice=await get(token,{awaitingNumber:true});
  assert.equal(choice.command,'selection');assert.equal(choice.jobs,undefined);
 }
 for(const [s,ctx] of [['2',{quoted:true}],['二',{inEnvelope:true}],['2と次の違い']]){
  const r=await get(s,ctx);assert.equal(r.command,'other');assert.equal(r.jobs,undefined);
 }
 const overview=await get('一覧');
 assert.equal(overview.command,'overview');assert(overview.overview);
 assert.deepEqual(a.writes,[]);
});

test('着任の直通先照合は本人の登録と照合した読取専用の下見。通常照会へは混入させない',async t=>{
 const a=store(t),{host}=measuredHost(a),project='g-p-'+'b'.repeat(32);
 const successor='★開発11',target='00000000-0000-0000-0000-000000000011';
 const href='https://chatgpt.com/g/'+project+'/c/'+target;
 const link={mode:'start',confirmedTitle:successor,project,previous:'★開発10',successor,number:17,observation:{project,prior:[],
  complete:true,rows:[{name:successor,href}],opened:{name:successor,href,userMatched:true}}};
 const before=[idx,org,filename(who),filename(board)].map(f=>hash(readFileSync(a.file(f))));
 const read=async detail=>JSON.parse(readFileSync((await host.inspectTurn({...a.input,purpose:'resume',link:detail})).path));
 const normal=await read();
 assert.equal(normal.resume.linkCheck.reviewer,board);
 assert.equal(normal.resume.preview,undefined);
 await assert.rejects(read({...link,confirmedTitle:null}),/manual title/);
 const r=(await read(link)).resume.preview;
 assert.equal(r.status,'matched');assert.equal(r.url,'https://chatgpt.com/c/'+target);
 assert.deepEqual(r.request.data.to,[board]);assert(!JSON.stringify(r).includes(project));
 assert.equal((await read({...link,observation:null})).resume.preview.status,'pending');
 await assert.rejects(read({...link,owner:board}));
 await assert.rejects(host.inspectTurn({...a.input,purpose:'overview',link}));
 assert.deepEqual(before,[idx,org,filename(who),filename(board)].map(f=>hash(readFileSync(a.file(f)))));
});
test('後継名候補は受信確認に同梱し通常時には返さない',async t=>{
 const a=store(t),owner=bind(who,a.file(filename(who)));
 const previous='■【試験】開発12';
 const key=owner.send({caseId:'DEV-033',number:1,subject:'通常交代届　'+previous,to:[board],body:'後継スレ　'+previous+'\n確認'});
 owner.deliver(key,board,a.file(filename(board)));
 const ix=JSON.parse(readFileSync(a.file(idx)));
 for(const d of ix.departments)d.sha256=hash(readFileSync(a.file(d.file)));
 writeFileSync(a.file(idx),JSON.stringify(audit(ix,join(a.file(idx),'..'))));
 const {host}=measuredHost(a);
 const read=async titleHint=>JSON.parse(readFileSync((await host.inspectTurn({...a.input,purpose:'check',local:{titleHint}})).path));
 const normal=await read(false),hint=await read(true);
 assert.equal(normal.titleHint,undefined);
 assert.deepEqual(hint.titleHint,{key,owner:who,previous,successor:'■【試験】開発13'});
 assert.equal(normal.cursor,hint.cursor);
 assert.deepEqual(normal.letters,hint.letters);
});
