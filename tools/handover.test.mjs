import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync,copyFileSync} from 'node:fs';
import {hash,filename,bind,init} from './work-ledger.mjs';
import {buildIndex} from './thread-inbox.mjs';
import {handoverPlan,overview,syncAppendix} from './ledger-overview.mjs';
import {audit,stage} from './direct-ledger.mjs';
import {directoryDigest,render,split} from './workspace.mjs';
import {prepare} from './save-check.mjs';
const lead='開発統括',board='取締役会',app='WalkHeading';
const url=n=>'https://chatgpt.com/c/00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const read=p=>readFileSync(p,'utf8');
function setup(t,name=lead,to=url(4)){
 const root=mkdtempSync(join(tmpdir(),'transfer-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const path=(...xs)=>join(root,...xs);
 for(const d of ['fetched','reserved','old'])mkdirSync(path(d));
 const departments=[lead,board,app].map((name,i)=>{
  const file=filename(name);init(path(file),name);
  return {name,url:url(i+1),file,library_file_id:name,version:2};
 });
 const from=departments.find(x=>x.name===name).url;
 const change={name,from,to,date:'2026-12-11',key:'DEV-033/6'};
 const table=departments.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n';
 const pairs=['a','b'].map(x=>({owner:name,url:from,registered:from,workspace:x.repeat(64),at:'t',source:'direct',event:x}));
 const original=render(table,{departments,urlIdPairs:pairs});
 const initial={mode:'direct',cutover:{at:'t'},departments,org_version:'8',org_sha256:hash(original),
  org_directory_sha256:directoryDigest(original,departments),urlIdPairs:pairs};
 const send=(sender,to,number,body)=>{
  const actor=bind(sender,path(filename(sender)));
  const key=actor.send({caseId:'DEV-033',number,to,subject:'交代',body});
  for(const dest of to)actor.deliver(key,dest,path(filename(dest)));
 };
 send(name,name===board?[lead]:name===lead?[board]:[board,lead],6,'旧URL '+from);
 send(name===board?lead:board,name===board?[board]:[lead],7,handoverPlan(initial,original,change).notice);
 for(const d of departments)d.sha256=hash(readFileSync(path(d.file)));
 const ix=audit(initial,root),pins={idx:'index',org:'tree'};
 const base={id:pins.idx,version:9,path:path('Kuranoe-Work-Index.json')};
 const tree={id:pins.org,version:8,path:path('Kuranoe-Organization-Tree.md')};
 const old=path('old','Kuranoe-Organization-Tree.md');
 writeFileSync(base.path,JSON.stringify(ix));writeFileSync(tree.path,original);writeFileSync(old,original);
 const evidence=id=>({id,version:2,path:path(filename(id))});
 const h=who=>({change,old,evidence:evidence(who),notice:'DEV-033/7'});
 const spec={root,base,tree,pins,phase:'tree',who:board,url:url(2),remote:tree,intent:{action:'tree',id:'tree'},handover:h(board)};
 function sync(){
  const result=prepare(spec);
  copyFileSync(result.request.file,tree.path);
  const projected=handoverPlan(ix,original,change).index;
  const current=projected.departments.find(d=>d.name===lead).url;
  const request={action:'record',data:{event:'transfer',job:'DEV-033',kind:'交代',state:'完了',text:'組織図を同期'}};
  const {operation}=stage(projected,root,lead,current,request,path('stage'),'--handover-pending');
  assert.equal(operation.sample,undefined);
  return {...spec,tree:{...tree,version:9},phase:'reserve',who:lead,url:current,remote:base,handover:h(lead),
   intent:{action:'record',id:operation.id}};
 }
 return {ix,spec,path,sync,original,change,evidence};
}
test('旧称と後継名で同一部署に届く',()=>{
 const doc={revisionId:'r',paragraphs:['案件 DEV-033 ／ 便 01 ／ 未処理','宛先　★【開発統括】アプリ基盤プロジェクト5、●WalkHeading歩行ナビアプリ開発プロジェクト3'].map((text,startIndex)=>({text,startIndex}))};
 const i=buildIndex(doc);
 for(const name of ['開発統括','【開発統括】アプリ基盤プロジェクト4','WalkHeading','●WalkHeading歩行ナビアプリ開発プロジェクト2'])
  assert.equal(i.pending(name).matches.length,1);
});
for(const who of [lead,app])test(who+'の交代を予約から確定まで照合し、履歴と受信を維持',t=>{
 const {ix,sync,path,evidence}=setup(t,who),s=sync();
 const rows=split(read(s.tree.path)).rows;
 assert.deepEqual(rows.map(r=>r[0]),['旧','旧']);
 const reservation={...s.base,path:path('reserved','Kuranoe-Work-Index.json'),version:10};
 copyFileSync(prepare(s).request.file,reservation.path);
 const r=prepare({...s,phase:'ledger',remote:evidence(lead),slot:0,reservation,versions:{}});
 const saved={id:lead,version:3,path:path('fetched',filename(lead))};copyFileSync(r.request.file,saved.path);
 const final=prepare({...s,phase:'finish',remote:reservation,reservation,versions:{[lead]:saved}});
 const after=JSON.parse(read(final.request.file));
 assert.equal(after.org_sha256,hash(read(s.tree.path)));assert.equal(after.org_version,'9');
 assert.deepEqual(after.urlIdPairs,ix.urlIdPairs);
 for(const d of after.departments){
  const before=ix.departments.find(x=>x.name===d.name);
  assert.equal(d.url,d.name===who?url(4):before.url);
  assert.equal(d.library_file_id,before.library_file_id);
  assert.deepEqual(d.pendingKeys,before.pendingKeys);
  if(d.name!==lead)assert.equal(d.sha256,before.sha256);
 }
});
test('誤宛先、重複、未確認、予約中、旧版を拒否',t=>{
 const {ix,original,change,spec}=setup(t);
 for(const patch of [{from:url(2)},{to:url(3)},{to:'不明'},{to:url(1)},{name:board},{date:'2026-02-30'}])
  assert.throws(()=>handoverPlan(ix,original,{...change,...patch}));
 assert.throws(()=>handoverPlan({...ix,operation:{}},original,change));
 assert.throws(()=>handoverPlan(ix,original+'x',change));
 for(const patch of [{change:{...change,to:url(5)}},{notice:'DEV-033/8'},{evidence:{...spec.handover.evidence,version:3}}])
  assert.throws(()=>prepare({...spec,handover:{...spec.handover,...patch}}));
 assert.throws(()=>prepare({...spec,who:lead,url:url(1)}));
});
test('別の変更の混入・旧URLでの同期・根拠の取り違えを拒否',t=>{
 const {sync,evidence}=setup(t),s=sync();
 assert.throws(()=>prepare({...s,url:url(1)}));
 assert.throws(()=>prepare({...s,handover:{...s.handover,evidence:evidence(board)}}));
 assert.throws(()=>prepare({...s,tree:{...s.tree,version:10}}));
 assert.throws(()=>prepare({...s,handover:null}));
 const altered=read(s.tree.path)+'追記';rmSync(s.tree.path);writeFileSync(s.tree.path,altered);
 assert.throws(()=>prepare(s));
});
test('確認中の表示で旧リンクと照合値を無効にし、後で同じ台帳に正式リンクを設定',t=>{
 const {ix,spec,sync,change,original}=setup(t,lead,null);
 const held=handoverPlan(ix,original,change);
 const s=sync();
 assert.equal(read(spec.tree.path),held.tree);
 assert.equal(JSON.parse(read(prepare(s).request.file)).departments[0].handoverPending.key,change.key);
 assert.ok(held.tree.includes('開発統括（後継URL確認中）'));
 assert.ok(!held.tree.includes(']('+change.from+')'));
 assert.equal(overview(held.index,held.tree).links.get(lead),null);
 assert.equal(render(held.tree,held.index),held.tree);
 assert.throws(()=>handoverPlan(held.index,held.tree,change));
 assert.throws(()=>handoverPlan(held.index,held.tree,{...change,to:url(7),key:'DEV-033/1'}));
 const ready=handoverPlan(held.index,held.tree,{...change,to:url(7)});
 assert.equal(overview(ready.index,ready.tree).links.get(lead),url(7));
 assert.equal(ready.index.departments[0].handoverPending,undefined);
 assert.equal(ready.index.departments[0].library_file_id,ix.departments[0].library_file_id);
 assert.deepEqual(ready.index.urlIdPairs,ix.urlIdPairs);
 assert.deepEqual(split(ready.tree).rows.map(r=>r[0]),['旧','旧']);
});
test('二部署の確認中と照合欄の追記を両立、別部署の交代に影響しない',t=>{
 const {ix,change,original}=setup(t,lead,null);
 const first=handoverPlan(ix,original,change);
 const second=handoverPlan(first.index,first.tree,{...change,key:'DEV-033/5',name:app,from:url(3)});
 const observed={owner:board,url:url(2),registered:url(2),event:'b2',at:'t',source:'direct',workspace:'c'.repeat(64)};
 const latest={...second.index,urlIdPairs:[...second.index.urlIdPairs,observed]};
 const appended=render(second.tree,latest);
 const synced=syncAppendix(latest,second.tree,appended,11,hash(appended),lead);
 const after=handoverPlan(synced,appended,{...change,to:url(6)});
 const v=overview(after.index,after.tree);
 assert.equal(v.links.get(app),null);assert.equal(v.links.get(lead),url(6));
 assert.equal(v.links.get(board),url(2));
 assert.deepEqual(after.index.departments[2].pendingKeys,ix.departments[2].pendingKeys);
});

test('共通変更一覧を読み取れ、変更IDが重複しない',()=>{
 const changes=JSON.parse(read(new URL('../shared-changes.json',import.meta.url)));
 assert.ok(changes.some(x=>x.id==='dev033-pending-roster-2026-12-11'));
 assert.equal(new Set(changes.map(x=>x.id)).size,changes.length);
});

import {directoryStep,preflight} from './save-check.mjs';
function auto(t,name=app,to=url(4)){
 const {ix,spec,evidence,change,original}=setup(t,name,to);
 const {base,tree,pins}=spec;
 const plan=(who=board,handover)=>({
  base:{...base,sha256:hash(read(base.path))},tree:{...tree,sha256:hash(read(tree.path))},
  pins,who,ownerId:who,url:who===board?url(2):url(1),publish:who===board,handover
 });
 const run=(who,handover)=>{
  const s=plan(who,handover);
  const a=directoryStep(s);
  if(a.status!=='evidence')return a.status;
  s.proofs=a.required.map(evidence);
  const {phase,id}=directoryStep(s);
  const remote=phase==='publishDirectory'?tree:base;
  const result=prepare({...s,phase,intent:{id,action:'syncDirectory'},remote});
  assert.equal(result.request.expected_current_version,remote.version);
  assert.equal(result.request.library_file_id,remote.id);
  writeFileSync(remote.path,read(result.request.file));remote.version++;
  return phase;
 };
 const put=i=>writeFileSync(base.path,JSON.stringify(i));
 const extra={event:'third',at:'today',source:'direct',workspace:'c'.repeat(64),url:url(2),registered:url(2),owner:board};
 const newer={...ix,urlIdPairs:[...ix.urlIdPairs,extra]};
 return {run,plan,ix,put,newer,original,tree,base,h:{change,notice:'DEV-033/7'},get:()=>JSON.parse(read(base.path))};
}
test('独立点検で既に公開された追記だけを同期し、再実行は書込みなし',t=>{
 const {run,put,newer,tree,original,get,base}=auto(t);
 put(newer);writeFileSync(tree.path,render(original,newer));tree.version++;
 assert.equal(run(lead),'reserve');
 assert.equal(run(lead),'confirmDirectory');
 const after=get();
 assert.deepEqual(after,{...newer,org_version:'9',org_sha256:hash(read(tree.path))});
 assert.equal(run(lead),'current');assert.equal(run(board),'current');assert.equal(base.version,11);
});
test('公開直前・直後の中断から別担当が照合し、二重更新しない',t=>{
 const {run,put,newer,tree,get,plan}=auto(t);
 put(newer);
 assert.equal(run(board),'reserve');
 assert.equal(run(lead),'awaiting-board');
 assert.equal(preflight(plan(lead)).status,'busy');
 assert.equal(run(board),'publishDirectory');
 assert.equal(run(lead),'confirmDirectory');
 assert.equal(tree.version,9);assert.equal(get().operation,undefined);
 assert.equal(run(board),'current');
});
for(const target of [url(4),null])test('確認済の交代を予約し旧履歴を保持 '+(target?'確定':'確認中'),t=>{
 const {run,h,get,tree,ix,original}=auto(t,lead,target);
 assert.throws(()=>run(board,{...h,notice:'DEV-033/8'}));
 assert.throws(()=>run(lead,h));
 assert.equal(run(board,h),'reserve');
 assert.equal(run(board),'publishDirectory');
 assert.equal(run(lead),'confirmDirectory');
 const p=handoverPlan(ix,original,h.change);
 assert.equal(read(tree.path),p.tree);assert.deepEqual(get(),p.index);
});
test('履歴削除、初回記録の置換、名簿の混入、版の逆行を拒否',t=>{
 const {run,tree,put,newer,original}=auto(t);
 put(newer);tree.version++;
 const next=render(original,newer);
 for(const bad of [next.replace('a'.repeat(64),'e'.repeat(64)),next.replace('"t"','"y"'),next.replace(url(1),url(8)),next.replace('today','different')]){
  writeFileSync(tree.path,bad);assert.throws(()=>run(lead));
 }
 tree.version=7;writeFileSync(tree.path,original);assert.throws(()=>run(lead));
});
test('予約・指定台帳・担当・更新版のすり替えを拒否',t=>{
 const {run,get,put,plan,newer,base}=auto(t);
 put(newer);
 assert.throws(()=>directoryStep({...plan(),ownerId:lead}));
 assert.throws(()=>directoryStep({...plan(lead),publish:true}));
 assert.throws(()=>directoryStep({...plan(),who:app}));
 assert.equal(run(board),'reserve');
 const saved=get();
 put({...saved,letters:17});assert.throws(()=>run(board));
 put({...saved,operation:{...saved.operation,after:'0'.repeat(64)}});assert.throws(()=>run(board));
 put(saved);base.version++;assert.throws(()=>run(board));
});

import connect from './ledger-host.cjs';
import writer from './ledger-writer.cjs';
import {execSync} from 'node:child_process';
test('共通入口で取締役会の保存を中断し、統括の次回点検で索引のみを確定',async t=>{
 const {spec,evidence,ix,path}=setup(t);
 const {base,tree,pins}=spec;
 const rows=[base,tree,evidence(board),evidence(lead)],writes=[];
 const get=id=>rows.find(r=>r.id===id);
 ix.urlIdPairs.push({owner:board,workspace:'c'.repeat(64),registered:url(2),url:url(2),source:'direct',event:'third',at:'t'});
 writeFileSync(base.path,JSON.stringify(ix));
 const api={
  exec_command:async({cmd})=>({exit_code:0,output:execSync(cmd,{encoding:'utf8'})}),
  mcp__codex_apps__library_search:async()=>({structuredContent:{results:rows.map(r=>({library_file_id:r.id,version_id:String(r.version),name:r.path.split('/').pop()}))}}),
  mcp__codex_apps__library_replace_library_file:async r=>{
   const row=get(r.library_file_id);
   assert.equal(row.version,r.expected_current_version);
   writes.push(row.id);row.path=r.file;row.version++;
   if(row===tree)throw Error('response lost');
   return {structuredContent:{library_file_id:row.id,current_version_number:row.version}};
  }
 };
 const readFile=async id=>({workspace_path:get(id).path,current_version_number:get(id).version,library_file_id:id,status:'succeeded',local_metadata_applied:true});
 const host=connect(api,readFile,writer,import.meta.dirname,path('log'));
 await assert.rejects(host.syncDirectory({pins,who:board,url:url(2),ownerId:board,publish:true}),e=>e.unconfirmed);
 assert.deepEqual(writes,['index','tree']);
 const start=()=>host.syncDirectory({pins,who:lead,url:url(1),ownerId:lead});
 assert.equal((await start()).status,'verified');
 assert.equal((await start()).status,'current');
 assert.deepEqual(writes,['index','tree','index']);
 const final=JSON.parse(read(base.path));
 assert.equal(final.operation,undefined);assert.equal(final.org_sha256,hash(read(tree.path)));
 assert.deepEqual(final.departments,ix.departments);
});

import {check} from './inbox-check.mjs';
import {waitingForBoard} from './workspace.mjs';
for(const change of [false,true])test('組織図予約の前後も照会のみ継続 '+change,async t=>{
 const {run,put,get,newer,tree,base,plan,h}=auto(t);
 if(!change)put(newer);
 assert.equal(run(board,change?h:undefined),'reserve');
 const root=join(base.path,'..'),snap=read(base.path);
 for(let i=0;i<2;i++){
  const stamp={idx:base,org:tree,[lead]:{id:lead,version:2}};
  const a=await check(root,lead,url(1),stamp);
  assert.equal(a.report.pending,get().departments[0].pending);
  const v=overview(get(),read(tree.path),{stamp});
  assert.ok(v.report.total);
  assert.equal(v.links.get(app),change?null:url(3));
  assert.equal(read(base.path),snap);
  assert.equal(run(board),i?'confirmDirectory':'publishDirectory');
 }
});
test('不正な組織図予約・取得版は照会に使用しない',async t=>{
 const {run,put,get,newer,tree,base}=auto(t);
 put(newer);run(board);
 const stamp={idx:base,org:tree,[lead]:{id:lead,version:2}},original=get();
 for(const change of [{changes:[{name:lead}]},{idx:'another'},{source:'bad'},{indexVersion:1},{old:'bad'}]){
  put({...original,operation:{...original.operation,...change}});
  await assert.rejects(check(join(base.path,'..'),lead,url(1),stamp),/update pending/);
  assert.equal(overview(get(),read(tree.path),{stamp}).report.total,null);
 }
});
test('旧リンクの保留解除は部署別に行う',()=>{
 const old='DEV-033便05と代表の交代指定';
 const next=old+'\n2026-12-11　DEV-033/7　開発統括の担当スレを交代。';
 assert.ok(waitingForBoard(old,lead)&&waitingForBoard(old,app));
 assert.ok(!waitingForBoard(next,lead)&&waitingForBoard(next,app)&&!waitingForBoard(old,board));
});

test('取締役会の交代は統括の事前通知と両台帳を必要とする',async t=>{
 const {directoryStep}=await import('./save-check.mjs');
 const {ix,spec,change,original,path,evidence}=setup(t,board);
 const get=(r)=>({...r,sha256:hash(readFileSync(r.path))});
 const s={who:board,ownerId:board,url:change.from,pins:spec.pins,base:get(spec.base),tree:get(spec.tree),
  publish:true,handover:{change,notice:'DEV-033/7'}};
 assert.deepEqual(directoryStep(s).required,[board,lead]);
 const proofs=[board,lead].map(n=>get(evidence(n)));
 const ready=directoryStep({...s,proofs});assert.equal(ready.phase,'reserve');
 assert.throws(()=>directoryStep({...s,proofs:[proofs[0],proofs[0]]}));
 assert.throws(()=>prepare(spec));
 const staged=directoryStep({...s,proofs,phase:'reserve',intent:{action:'syncDirectory',id:ready.id},remote:s.base},true);
 copyFileSync(staged.request.file,s.base.path);s.base=get({...s.base,version:s.base.version+1});
 const plan=handoverPlan(ix,original,change);
 writeFileSync(s.tree.path,plan.tree);s.tree=get({...s.tree,version:s.tree.version+1});
 const leadRow=ix.departments.find(x=>x.name===lead);
 const confirm={...s,who:lead,ownerId:lead,url:leadRow.url,publish:false,proofs,phase:'confirmDirectory',
  intent:{action:'syncDirectory',id:ready.id},remote:s.base};
 const final=directoryStep(confirm,true);
 assert.deepEqual(JSON.parse(read(final.request.file)),plan.index);
 assert.equal(plan.index.departments.find(x=>x.name===board).library_file_id,board);
});
