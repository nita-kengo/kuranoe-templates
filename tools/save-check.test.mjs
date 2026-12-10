import test from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync,copyFileSync} from 'node:fs';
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
