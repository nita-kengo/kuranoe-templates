import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync,copyFileSync} from 'node:fs';
import {hash,filename,bind,init,handoverRequest} from './work-ledger.mjs';
import {buildIndex} from './thread-inbox.mjs';
import {handoverPlan,overview,syncAppendix,registrationPlan} from './ledger-overview.mjs';
import {audit,stage} from './direct-ledger.mjs';
import {directoryDigest,render,split,folder,lookup as lookupFolder} from './workspace.mjs';
import {prepare} from './save-check.mjs';
const lead='開発統括',board='取締役会',app='WalkHeading';
const url=n=>'https://chatgpt.com/c/00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const read=p=>readFileSync(p,'utf8');
function setup(t,name=lead,to=url(4),single=false){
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
 send(name,name===board?[lead]:name===lead||single?[board]:[board,lead],6,'旧URL '+from);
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
function auto(t,name=app,to=url(4),single=false){
 const {ix,spec,evidence,change,original}=setup(t,name,to,single);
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
test('旧履歴の番号・文面や古いリンクは現行欄を変更しない。再交代の保留と復旧は部署単位',t=>{
 const {ix,original,change}=setup(t);
 const old='DEV-033便05と代表の交代指定';
 const base=original.replace('## 作業フォルダ照合','## 更新履歴\n'+old+'\n\n## 作業フォルダ照合');
 const initial={...ix,org_sha256:hash(base),org_directory_sha256:directoryDigest(base,ix.departments)};
 const first=handoverPlan(initial,base,{...change,key:'DEV-033/35',to:url(11)});
 const second=handoverPlan(first.index,first.tree,{...change,key:'DEV-033/41',from:url(11),to:url(12)});
 for(const entry of [first,second]){
  assert.equal(waitingForBoard(entry.tree,lead,entry.index),false);
  assert.equal(verifyPublishedLinks(entry.index,entry.tree),true);
 }
 const text=second.tree.replace(old,'履歴形式変更').replace('担当スレを交代','更新');
 const index={...second.index,org_sha256:hash(text),org_directory_sha256:directoryDigest(text,second.index.departments)};
 assert.equal(overview(index,text).links.get(lead),url(12));
 const wrong=overview(index,text).links;
 wrong.set(lead,null);
 assert.throws(()=>verifyPublishedLinks(index,text,wrong),/confirmed link mismatch/);
 const paused=handoverPlan(index,text,{...change,key:'DEV-033/50',from:url(12),to:null});
 assert.equal(overview(paused.index,paused.tree).links.get(lead),null);
 assert.equal(overview(paused.index,paused.tree).links.get(app),url(3));
 const ready=handoverPlan(paused.index,paused.tree,{...change,key:'DEV-033/50',from:url(12),to:url(13)});
 assert.equal(overview(ready.index,ready.tree).links.get(lead),url(13));
 assert.equal(overview(ready.index,ready.tree).links.get(board),url(2));
});
test('別部署も同じ判定。旧形式の現行欄欠落・重複・索引不一致は照合不可',t=>{
 const {ix,original}=setup(t,board);
 assert.ok(waitingForBoard('過去の交代履歴だけ',board));
 assert.ok(waitingForBoard(original.replace(url(2),url(1)),board,ix));
 assert.ok(waitingForBoard(original.replace(url(2),url(19)),board,ix));
 assert.ok(waitingForBoard(original.replace('- [取締役会]('+url(2)+')','- 取締役会（後継URL確認中）'),board,ix));
 assert.ok(waitingForBoard(original.replace('[開発統括]','[取締役会]'),board,ix));
 assert.equal(waitingForBoard(original,board,ix),false);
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

test('通常交代は一宛先で確認中に移り、再採番しても同じ後継への届出は増えない',t=>{
 const {run,h,get}=auto(t,app,null,true);
 assert.equal(run(board,h),'reserve');
 assert.equal(run(board),'publishDirectory');
 assert.equal(run(lead),'confirmDirectory');
 assert.equal(get().departments.find(d=>d.name===app).handoverPending.key,h.change.key);
 const {path}=setup(t);
 const actor=bind(app,path(filename(app))),request=handoverRequest({owner:app,number:8,from:url(3),previous:'旧担当2',successor:'担当3'});
 assert.deepEqual(request.data.to,[board]);
 actor.send(request.data);
 assert.throws(()=>actor.send({...request.data,number:9}),/already sent/);
 assert.throws(()=>actor.send({...request.data,number:9,to:[board,lead]}));
 const affected={...request.data,number:9,to:[lead],subject:'期限変更に伴う作業依頼'};
 const key=actor.send(affected);actor.deliver(key,lead,path(filename(lead)));
 assert.equal(bind(lead,path(filename(lead))).read(key).digest,actor.read(key).digest);
 assert.throws(()=>bind(board,path(filename(board))).read(key).digest);
 actor.send({...request.data,number:10,subject:'以前の交代届',body:'「担当3」から「担当4」へ交代しました。'});
 const next=handoverRequest({owner:app,number:11,from:url(3),previous:'担当3',successor:'担当4'});
 assert.throws(()=>actor.send(next.data),/already sent/);
 assert.deepEqual(handoverRequest({owner:board,number:9,from:url(2),previous:'旧',successor:'新'}).data.to,[lead]);
});
test('独立台帳の新設を両当事者の原文と空の第0版から再現し、公開後の索引だけを確定',t=>{
 const {ix,original,spec,path}=setup(t),name='セキュリティ部門',id='libfile_testnew';
 const file=path(filename(name));init(file,name);
 const change={name,parent:app,url:url(8),id,version:0,sha256:hash(readFileSync(file)),key:'DEV-033/8',date:'2026-12-12'};
 const proposal=registrationPlan(ix,original,change),handover={kind:'registration',change,notice:'DEV-033/9'};
 const send=(sender,dest,no,body)=>{
  const actor=bind(sender,path(filename(sender)));
  const key=actor.send({caseId:'DEV-033',number:no,to:[dest],subject:'新設',body});
  actor.deliver(key,dest,path(filename(dest)));
 };
 send(board,lead,8,app+'に'+name+'を新設する');send(lead,board,9,proposal.notice);
 for(const d of ix.departments)d.sha256=hash(readFileSync(path(d.file)));
 const audited=audit(ix,path());writeFileSync(spec.base.path,JSON.stringify(audited));
 const stamp=r=>({...r,sha256:hash(readFileSync(r.path))});
 const proofs=[board,lead].map(n=>stamp({id:n,path:path(filename(n)),version:2}));
 proofs.push(stamp({id,path:file,version:0}));
 const state=()=>({base:stamp(spec.base),tree:stamp(spec.tree),pins:spec.pins,who:board,ownerId:board,url:url(2),publish:true,handover});
 assert.deepEqual(directoryStep(state()).required,[board,lead,id]);
 assert.throws(()=>directoryStep({...state(),proofs:[proofs[0],proofs[1],{...proofs[2],version:1}]}));
 for(const patch of [{url:url(1)},{name:app},{parent:'不明'},{version:1},{sha256:'x'}])
  assert.throws(()=>registrationPlan(ix,original,{...change,...patch}));
 for(const phase of ['reserve','publishDirectory','confirmDirectory']){
  const s={...state(),proofs};
  if(phase==='confirmDirectory')Object.assign(s,{who:lead,ownerId:lead,url:url(1),publish:false});
  const ready=directoryStep(s);assert.equal(ready.phase,phase);
  const dst=phase==='publishDirectory'?spec.tree:spec.base;
  const saved=prepare({...s,intent:{action:'syncDirectory',id:ready.id},phase,remote:stamp(dst)});
  writeFileSync(dst.path,readFileSync(saved.request.file));dst.version++;
  if(phase==='reserve')assert.equal(overview(JSON.parse(read(dst.path)),original,{stamp:{idx:dst,org:spec.tree}}).report.total.deliveries,audited.pending);
 }
 const result=JSON.parse(read(spec.base.path)),added=result.departments.at(-1);
 assert.deepEqual(result.departments.slice(0,-1),audited.departments);
 assert.equal(added.library_file_id,id);assert.equal(added.sha256,change.sha256);assert.equal(added.pending,0);
 assert.equal(result.deliveries,audited.deliveries);assert.equal(read(spec.tree.path),proposal.tree);
 assert.ok(proposal.tree.includes('- ['+app+']('+url(3)+')\n  - ['+name+']('+url(8)+')'));
 assert.throws(()=>registrationPlan(result,proposal.tree,change));
});

test('取締役会の正常照合と変更差分。URLの未確認、証拠不足、担当境界',async t=>{
 const {spec,evidence,path,ix}=setup(t,app,null,true);
 const rows=[spec.base,spec.tree,evidence(board)];
 const get=id=>rows.find(r=>r.id===id);
 const api={exec_command:async({cmd})=>{try{return {exit_code:0,output:execSync(cmd,{encoding:'utf8',stdio:'pipe'})}}catch(e){return {exit_code:1,output:String(e.stderr)}}}};
 const readFile=async id=>({workspace_path:get(id).path,current_version_number:get(id).version,library_file_id:id,status:'succeeded',local_metadata_applied:true});
 const host=connect(api,readFile,writer,import.meta.dirname,path('log'));
 const inspect=async(cursor,policy=hash('manual'))=>JSON.parse(readFileSync((await host.inspectTurn({...spec,ownerId:board,purpose:'board',cursor,policy})).path));
 const a=await inspect(),b=await inspect(a.cursor);
 assert(a.board.full&&a.board.changed.some(([k])=>k==='DEV-033/6'));
 assert(b.board.noChange&&!b.board.full);assert.deepEqual(b.letters,[]);
 assert((await inspect('f'.repeat(64))).board.full);
 assert.deepEqual((await inspect(a.cursor,hash('changed'))).board.changed,[['方針','共通方針']]);
 console.log('board-delta',JSON.stringify([a,b].map(x=>Array.from(JSON.stringify(x)).length)));
 ix.departments[0].url=ix.departments[1].url;writeFileSync(spec.base.path,JSON.stringify(ix));
 await assert.rejects(inspect(a.cursor));
});
test('組織図の一括読取と照合。変更なし、照合欄のみ、交代確定と確認中。複数同時は不許可',async t=>{
 for(const mode of ['none','extra','transfer','pending']){
  const {spec,evidence,path,ix,change}=setup(t,app,mode==='pending'?null:url(4),true);
  const rows=[spec.base,spec.tree,evidence(board),evidence(lead),evidence(app)],writes=[];
  const get=id=>rows.find(r=>r.id===id);
  if(mode==='extra'){
   ix.urlIdPairs.push({owner:board,workspace:'c'.repeat(64),registered:url(2),url:url(2),source:'direct',event:'third',at:'t'});
   writeFileSync(spec.base.path,JSON.stringify(ix));
  }
  const stats={files:0,gets:0,meta:0,bytes:0},start=performance.now();
  const api={compactTurn:true,ledgerVerifyById:true,exec_command:async({cmd})=>({exit_code:0,output:execSync(cmd,{encoding:'utf8',stdio:'pipe'})}),
   mcp__codex_apps__library_search:async()=>{
    stats.meta++;
    return {structuredContent:{results:rows.map(r=>({file_id:r.id+r.version,library_file_id:r.id,version_id:String(r.version),name:r.path.split('/').pop()}))}};
   },mcp__codex_apps__library_replace_library_file:async r=>{
    const row=get(r.library_file_id);
    assert.equal(row.version,r.expected_current_version);
    writes.push(row.id);row.path=r.file;row.version++;
    return {structuredContent:{library_file_id:row.id,current_version_number:row.version}};
   }};
  const one=async id=>{
   const x=get(id);stats.files++;stats.bytes+=readFileSync(x.path).length;
   return {workspace_path:x.path,backing:x.id+x.version,current_version_number:x.version,library_file_id:id,status:'succeeded',local_metadata_applied:true};
  };
  const readFile=async id=>{stats.gets++;return one(id)};
  readFile.many=async ids=>{stats.gets++;return Promise.all(ids.map(one))};
  const host=connect(api,readFile,writer,import.meta.dirname,path('log'));
  const h={change,notice:'DEV-033/7'},input={pins:spec.pins,who:board,url:url(2),ownerId:board,publish:true};
  if(['transfer','pending'].includes(mode))input.handover=h;
  const result=await host.syncDirectory(input);
  assert.equal(result.status,mode==='none'?'current':'verified');
  assert.equal(writes.length,mode==='none'?0:3);
  assert.equal(stats.gets+stats.meta+writes.length,mode==='none'?1:11);
  console.log('sync-trial',JSON.stringify({mode,...stats,writes:writes.length,ms:Math.round(performance.now()-start)}));
  await assert.rejects(host.syncDirectory({...input,handover:[h,h]}));
  assert.equal(writes.length,mode==='none'?0:3);
 }
});

import {batchPlan,verifyRoster,verifyPublishedLinks} from './ledger-overview.mjs';
function multi(t,{badNotice=false,extra=false,latest=url(8),reported,supplement}={}){
 const folder=mkdtempSync(join(tmpdir(),'grouped-'));
 t.after(()=>rmSync(folder,{recursive:true,force:true}));
 const file=n=>join(folder,filename(n));
 const deps=[lead,board,app,'業務改善室'].map((name,i)=>{
  init(file(name),name);
  return {name,url:url(i+1),file:filename(name),library_file_id:name,version:2};
 });
 const original=render(deps.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n',{departments:deps});
 const ix={mode:'direct',cutover:{at:'t'},departments:deps,org_version:'7',
  org_sha256:hash(original),org_directory_sha256:directoryDigest(original,deps)};
 const date='2026-12-12',from=url(1),key=n=>'DEV-033/'+n;
 const waiting=handoverPlan(ix,original,{name:lead,from,to:null,key:key(5),date});
 const groups=[{name:app,from:url(3),to:url(9),date,steps:[{key:key(6),previous:'甲',successor:'乙'}]},
  {name:lead,from,to:latest,date,steps:[5,7,8].map((n,i)=>({key:key(n),previous:'第'+(i+1),successor:'第'+(i+2)}))},
  {name:board,from:url(2),to:null,date,steps:[{key:key(9),previous:'旧会',successor:'後継会'}]}];
 const send=(sender,data)=>{
  const out=bind(sender,file(sender)),k=out.send(data);
  out.deliver(k,data.to[0],file(data.to[0]));
 };
 for(const g of groups)for(const s of g.steps){
  const number=+s.key.slice(8);
  if(number===5)send(lead,{number,caseId:'DEV-033',subject:'試験の第2スレ着任と連絡先の引き継ぎ',body:'「第1」から「第2」へ交代。旧URL '+from,to:[board]});
  else send(g.name,handoverRequest({owner:g.name,number,from:g.from,...s,
   link:number===8&&reported?{status:'matched',url:reported}:undefined}).data);
  if(number===8&&supplement)send(g.name,handoverRequest({owner:g.name,number:12,from:g.from,...s,
   link:{status:'matched',url:supplement},parent:s.key}).data);
 }
 if(extra)send(lead,handoverRequest({owner:lead,number:12,from,previous:'第4',successor:'第5'}).data);
 const preview=batchPlan(waiting.index,waiting.tree,groups);
 for(const [side,lines] of Object.entries(preview.lines)){
  const regular=side==='board';
  send(regular?board:lead,{caseId:'DEV-033',number:regular?10:11,subject:'交代事前通知',
   to:[regular?lead:board],body:lines.join('\n')+(badNotice&&regular?'x':'')});
 }
 for(const d of waiting.index.departments)d.sha256=hash(readFileSync(file(d.name)));
 const index=audit(waiting.index,folder);
 const base={id:'index',path:join(folder,'Kuranoe-Work-Index.json'),version:21};
 const tree={id:'tree',path:join(folder,'Kuranoe-Organization-Tree.md'),version:8};
 const h={kind:'batch',groups,notices:{board:key(10),lead:key(11)}};
 writeFileSync(base.path,JSON.stringify(index));writeFileSync(tree.path,waiting.tree);
 const get=()=>JSON.parse(read(base.path)),writes=[];
 const run=(who,handover)=>{
  const pins={idx:base.id,org:tree.id};
  const s={who,ownerId:who,url:who===board?url(2):url(1),publish:who===board,pins,handover,
   base:{...base,sha256:hash(read(base.path))},tree:{...tree,sha256:hash(read(tree.path))}};
  const r=directoryStep(s);
  if(r.status!=='evidence')return r.status;
  assert.deepEqual(new Set(r.required),new Set([lead,board,app]));
  s.proofs=r.required.map(id=>({id,path:file(id),version:2}));
  const {phase,id}=directoryStep(s);
  const remote=phase==='publishDirectory'?tree:base;
  const out=prepare({...s,phase,intent:{action:'syncDirectory',id},remote});
  assert.equal(out.request.expected_current_version,remote.version);
  assert.equal(out.request.library_file_id,remote.id);
  writeFileSync(remote.path,readFileSync(out.request.file));remote.version++;writes.push(remote.id);
  return phase;
 };
 return {run,index,base,tree,preview,get,h,writes,old:waiting.tree};
}
test('三部署・連続交代・取締役会の逆方向照合を一版で公開。両境界で再開し、通常照会では変更部署だけリンクを保留',t=>{
 const {run,index,base,tree,preview,get,h,writes,old}=multi(t);
 assert.equal(batchPlan(index,old,[...h.groups].reverse()).tree,preview.tree);
 assert.equal(run(board,h),'reserve');
 assert.equal(run(lead),'awaiting-board');
 for(let i=0;i<2;i++){
  const v=overview(get(),read(tree.path),{stamp:{idx:base,org:tree}});
  for(const n of [board,app,lead])assert.equal(v.links.get(n),null);
  assert.equal(v.links.get('業務改善室'),url(4));
  assert.equal(v.report.total.deliveries,index.pending);
  if(!i)assert.equal(run(board),'publishDirectory');
 }
 assert.equal(run(lead),'confirmDirectory');
 assert.throws(()=>run(lead),/operator binding/);assert.equal(run(board),'current');
 assert.deepEqual(writes,['index','tree','index']);
 const final=get(),text=read(tree.path);
 assert.equal(text,preview.tree);assert.equal(final.org_version,'9');assert(!final.operation);
 assert.equal(final.departments[0].url,url(8));assert.equal(final.departments[1].handoverPending.key,'DEV-033/9');
 assert.equal(final.departments[2].url,url(9));assert(verifyRoster(final,text));
 for(const k of [5,6,7,8,9])assert(text.includes('DEV-033/'+k+'　'));
 assert.deepEqual(final.nextNumbers,index.nextNumbers);
 for(const [i,d] of final.departments.entries()){
  const before=index.departments[i];
  for(const field of ['sha256','version','file','library_file_id','received','pendingKeys','progress'])assert.deepEqual(d[field],before[field]);
 }
 assert.throws(()=>run(board,h));
});
test('未確定から未確定への交代は最新届を保存し、以後は最新届に限って解決',t=>{
 const {run,tree,get,h}=multi(t,{latest:null});
 run(board,h);run(board);run(lead);
 const d=get().departments[0],last=h.groups[1].steps.at(-1);
 assert.equal(d.handoverPending.key,last.key);
 const g={...h.groups[1],steps:[last],to:url(12)};
 assert.equal(batchPlan(get(),read(tree.path),[g]).index.departments[0].url,g.to);
 assert.throws(()=>batchPlan(get(),read(tree.path),[h.groups[1]]));
});
test('交代の欠落・逆順・循環・重複・誤通知・陳腐化を予約前に拒否',t=>{
 const {run,h,writes}=multi(t);
 for(const edit of [
  x=>x.groups.push(x.groups[0]),x=>x.groups[1].steps.splice(1,1),
  x=>x.groups[1].steps.reverse(),x=>x.groups[1].steps[2].successor='第1',
  x=>x.groups[1].steps[2].successor='別の名前',x=>x.groups[1].to=url(9),
  x=>x.groups[0].steps[0].key='DEV-033/8',x=>x.notices.lead=x.notices.board,
  x=>delete x.notices.lead,x=>x.groups[0].from=url(1),x=>x.groups[0].name='ThreadDeck'
 ]){
  const b=structuredClone(h);edit(b);assert.throws(()=>run(board,b));
 }
 assert.equal(writes.length,0);
 for(const opts of [{badNotice:true},{extra:true}]){
  const b=multi(t,opts);
  assert.throws(()=>b.run(board,b.h),opts.extra?/superseded/:/notice mismatch/);
  assert.equal(b.writes.length,0);
 }
});

import {lookup,prepareLink} from './handover-link.mjs';
import {handoverClaim} from './work-ledger.mjs';
const project='g-p-'+'a'.repeat(32);
const pageUrl=(id,slug='')=>'https://chatgpt.com/g/'+project+slug+'/c/'+url(id).split('/').at(-1);
function ui(t,owner=app){
 const source=setup(t,owner,url(4),true),previous='★試験10',successor='★試験11';
 const from=source.ix.departments.find(r=>r.name===owner).url;
 const rows=[{name:previous,href:pageUrl(3)},{name:successor,href:pageUrl(8)}];
 const opened={name:successor,href:pageUrl(8,'-new-name'),userMatched:true};
 const input={mode:'start',confirmedTitle:successor,who:owner,owner,ownerId:owner,project,previous,successor,from,number:20,prior:[],
  observation:{project,complete:true,rows,opened,prior:[]}};
 const prepare=x=>prepareLink(source.ix,source.original,x??input);
 return {...source,input,prepare,rows,opened};
}
test('新スレが同じプロジェクトの一覧から取得。ページ追加、表示名付き直通先、本人発言を確認し最小限の情報だけ届ける',async t=>{
 const {input,ix,original,rows,opened}=ui(t);
 let clicks=0,opens=0;
 const result=await lookup(ix,original,input,{
  list:()=>({project,rows:clicks?rows:rows.slice(0,1),complete:!!clicks,more:true}),
  more:()=>clicks++,open:(href,name)=>{opens++;assert.equal(href,pageUrl(8));assert.equal(name,input.successor);return opened}
 });
 assert.equal(clicks,1);assert.equal(opens,1);
 assert.equal(result.url,url(8));assert.equal(handoverClaim(result.request.data.body),url(8));
 assert.deepEqual(result.request.data.to,[board]);assert(!JSON.stringify(result).includes(project));
});
test('同名・省略・別所属・未展開・別会話・本人確認不能・履歴は確認中。持出しも旧URL採用もしない',t=>{
 const {input,prepare}=ui(t);
 for(const change of [
  o=>o.rows.push(o.rows[1]),o=>o.rows.push({...o.rows[1],name:'別名'}),
  o=>o.rows[1].name='試験11',o=>o.rows[1].name='★試験110',o=>o.rows[1].href='…',
  o=>o.project+='1',o=>o.complete=false,o=>o.rows[1].href=url(8),o=>o.rows[1].href=pageUrl(8).replace(project,'g-p-'+'b'.repeat(32)),
  o=>o.opened.href=pageUrl(9),o=>o.opened.name='試験11',o=>o.opened.userMatched=false,
  o=>o.opened.href=pageUrl(8).replace('chatgpt.com','chatgpt.com.example'),o=>o.rows[1].href=pageUrl(8)+'?from=share',
  o=>o.rows[1].href=pageUrl(8).replace('/c/','/share/'),o=>o.prior.push(url(8)),
  o=>o.rows[1].href=o.opened.href=pageUrl(2),o=>o.rows[1].href=o.opened.href=pageUrl(3),
  o=>delete o.prior,o=>delete o.opened]){
  const x=structuredClone(input);change(x.observation);
  const r=prepare(x);assert.equal(r.status,'pending');assert.equal(r.url,null);
  if(x.observation.rows.filter(row=>row.href===pageUrl(3)).length>1){assert.equal(r.reason,'ambiguous-previous');assert.equal(r.request,null);continue}
  assert.match(r.request.data.body,/後継URL確認中/);assert.equal(handoverClaim(r.request.data.body),null);
 }
 assert.throws(()=>handoverClaim('後継直通URL　'+url(2)+'\n後継直通URL　'+url(3)));
});
test('利用不能、一覧の途中変更と停滞、遷移失敗で再試行ループに入らず交代届を維持',async t=>{
 const {input,ix,original,rows}=ui(t);
 let opens=0;
 for(const host of [undefined,{list(){throw Error()}},{list:()=>({project,rows,complete:false,more:true}),more(){}},
  {list:()=>({project,rows:[rows[1],rows[1]],complete:true}),open(){opens++}},
  {list:()=>({project,rows,complete:true}),open(){throw Error()}}]){
  const r=await lookup(ix,original,input,host);assert.equal(r.status,'pending');assert.deepEqual(r.request.data.to,[board]);
 }
 assert.equal(opens,0);
});
test('取締役会の交代は統括だけが確認。別部署・版ずれ・自己確認・既報の再送は拒否',t=>{
 const {prepare,input,path,ix,original}=ui(t,board),r=prepare();
 assert.deepEqual(r.request.data.to,[lead]);
 const actor=bind(board,path(filename(board))),key=actor.send(r.request.data);
 actor.deliver(key,lead,path(filename(lead)));
 const declaration={...actor.read(key),recipient:lead,paired:bind(lead,path(filename(lead))).read(key).original};
 const review={...input,mode:'review',who:lead,declaration};
 assert.equal(prepare(review).url,url(8));assert.equal(prepare(review).request,undefined);
 assert.throws(()=>prepare({...review,who:board}));
 assert.throws(()=>prepare({...review,ownerId:app}));
 assert.throws(()=>prepare({...review,declaration:{...declaration,paired:'改変'}}));
 assert.throws(()=>prepare({...review,declaration:{...declaration,key:'DEV-033/1'}}));
 assert.throws(()=>prepareLink(ix,original+' ',input));
 assert.throws(()=>prepare({...input,declaration}));
 assert.equal(prepare({...input,mode:'supplement',declaration}).request,null);
 const diff=structuredClone(review);diff.observation.rows[1].href=diff.observation.opened.href=pageUrl(9);
 assert.equal(prepare(diff).reason,'conflict');
});
test('未確認届の後日補足は同じ案件・親便・宛先に一度だけ。別名や再送を拒否',t=>{
 const {input,prepare,path}=ui(t),actor=bind(app,path(filename(app)));
 const key=actor.send(prepare({...input,observation:null}).request.data);
 actor.deliver(key,board,path(filename(board)));
 const declaration={...actor.read(key),recipient:board,paired:bind(board,path(filename(board))).read(key).original};
 const plus={...input,mode:'supplement',number:21,declaration};
 const {data}=prepare(plus).request;
 assert.deepEqual(data.parents,[key]);assert.deepEqual(data.to,[board]);
 assert.equal(prepare({...plus,mode:'review',who:board}).url,url(8));
 assert.equal(prepare({...plus,observation:null}).request,null);
 assert.throws(()=>actor.send({...data,body:data.body.replace('試験11','試験12')}));
 const k=actor.send(data);actor.deliver(k,board,path(filename(board)));
 assert.equal(actor.read(k).digest,bind(board,path(filename(board))).read(k).digest);
 assert.throws(()=>actor.send({...data,number:22}),/already sent/);
 assert.throws(()=>actor.send({...data,number:22,to:[lead]}));
});
test('一括交代の公開時に交代届または補足と異なる直通先を予約前に拒否',t=>{
 for(const kind of ['reported','supplement']){
  const ok=multi(t,{[kind]:url(8)});
  assert.equal(ok.run(board,ok.h),'reserve');
  assert.equal(ok.run(board),'publishDirectory');assert.equal(ok.run(lead),'confirmDirectory');
  const bad=multi(t,{[kind]:url(13)});
  assert.throws(()=>bad.run(board,bad.h),/successor URL mismatch/);
  assert.deepEqual(bad.writes,[]);
 }
});
test('手動設定の完了待ちと改名後の古い回答は検索前に停止',async t=>{
 const {input,ix,original,prepare}=ui(t);
 let reads=0;
 for(const confirmedTitle of [undefined,false,'いいえ',input.previous]){
  const pending={...input,confirmedTitle};
  assert.throws(()=>prepare(pending),/manual title/);
  await assert.rejects(lookup(ix,original,pending,{list(){reads++}}),/manual title/);
 }
 assert.equal(reads,0);
 assert.equal(prepare(input).status,'matched');
});

import {scope,notice,check as checkTitle,confirmedRole} from './rename.mjs';
test('本人の改名通知は同一登録に限定し、重複と改ざんを区別する',t=>{
 const {ix,original,input}=ui(t);
 const key=scope(original,ix,app,input.from),first=notice(key,'●新名10');
 assert.deepEqual(checkTitle(key,first),{previous:'●新名10',successor:'●新名11'});
 assert.equal(notice(key,'●新名10',first),first);
 const changed=notice(key,'変更後',first);
 assert.equal(changed.parent,first.digest);
 assert.equal(checkTitle(key,changed).successor,'変更後2');
 assert.throws(()=>scope(original,ix,lead,input.from));
 assert.throws(()=>checkTitle('f'.repeat(64),first));
 assert.throws(()=>checkTitle(key,{...first,successor:'別名'}));
 assert.throws(()=>notice(key,'不明01'));
});
test('既存一覧で旧名変更を検出し交代届を止める',t=>{
 const {input,prepare,rows}=ui(t);
 rows[0].name='●改名10';
 const r=prepare();
 assert.equal(r.reason,'previous-title-changed');assert.equal(r.request,null);
 assert.equal(r.candidate,'●改名11');
 assert.equal(prepare({...input,previous:rows[0].name}).status,'matched');
 rows.push(rows[0]);assert.equal(prepare().reason,'ambiguous-previous');
 rows.pop();rows[0].href=pageUrl(7);assert.equal(prepare().status,'matched');
});
test('本人が先に設定した正式名をそのまま照合し、推定名や別会話で代用しない',t=>{
 const {input,prepare,rows,opened}=ui(t);
 const name='★試験・移行版12';
 const own={...input,successor:name,confirmedTitle:name};
 assert.equal(prepare(own).status,'pending');
 rows[1].name=name;
 assert.equal(prepare(own).status,'pending');
 opened.name=name;
 assert.equal(prepare(own).status,'matched');
 assert.throws(()=>prepare({...own,confirmedTitle:input.successor}),/manual title/);
 opened.userMatched=false;
 assert.equal(prepare(own).status,'pending');
});
test('後継名と登録担当を一緒に用意し、設定済みの同名だけ担当を継承',t=>{
 const {ix,original,input}=ui(t);
 const key=scope(original,ix,app,input.from);
 const record=notice(key,'◯試験12',null,app);
 const candidate=checkTitle(key,record,app);
 assert.deepEqual(candidate,{owner:app,previous:'◯試験12',successor:'◯試験13'});
 for(const title of [undefined,'','はい','◯試験12','■試験13','◯試験14'])
  assert.throws(()=>confirmedRole(key,record,app,title));
 assert.deepEqual(confirmedRole(key,record,app,'◯試験13'),{status:'role-only',owner:app,title:'◯試験13'});
 assert.throws(()=>confirmedRole(key,record,lead,'◯試験13'));
 assert.throws(()=>confirmedRole(key,{...record,owner:lead},lead,'◯試験13'));
 assert.throws(()=>confirmedRole(scope(original,ix,board,ix.departments.find(d=>d.name===board).url),record,board,'◯試験13'));
 const changed=notice(key,'新名称',record);
 assert.equal(changed.owner,app);
 assert.throws(()=>confirmedRole(key,changed,app,'◯試験13'));
 assert.equal(confirmedRole(key,changed,app,'新名称2').owner,app);
});
test('担当欄のない既存の改名記録は照合済みの登録を使い、再保存しない',t=>{
 const {ix,original,input}=ui(t);
 const key=scope(original,ix,app,input.from);
 const old=notice(key,'旧名');
 assert.equal(notice(key,'旧名',old,app),old);
 assert.deepEqual(confirmedRole(key,old,app,'旧名2'),{status:'role-only',owner:app,title:'旧名2'});
 assert.throws(()=>confirmedRole(key,old,undefined,'旧名2'));
 const changed=notice(key,'新名',old,app);
 assert.equal(changed.owner,app);
 assert.equal(changed.parent,old.digest);
});
test('DEV-033 現行記号を外した旧名と、旧行がない一覧から新スレだけで照合する',t=>{
 const {input,prepare,rows}=ui(t);
 rows[0].name='試験10';
 assert.equal(prepare().status,'matched');
 rows.shift();delete input.previous;
 const r=prepare();
 assert.equal(r.status,'matched');
 assert.equal(r.request.data.body.split('\n').length,3);
 assert(!r.request.data.body.includes(input.from)&&!r.request.data.body.includes('試験10'));
 input.observation.opened.userMatched=false;
 assert.equal(prepare().request,null);
});
test('旧URLを括弧で併記した既受領の交代便は、両原文と登録URL・新旧順の一致を確認する',t=>{
 const {input,prepare}=ui(t);
 const from=input.from,head=['案件 DEV-033 ／ 便 06 ／ 未処理','送信元　'+app,'宛先　取締役会、開発統括','件名　交代'];
 const review=(body,legacyChecked=true)=>{
  const original=[...head,body].join('\n');
  return prepare({...input,mode:'review',who:board,declaration:{sender:app,recipient:board,key:'DEV-033/6',original,paired:original,digest:hash(original),legacyChecked}});
 };
 const body='本人の指定で「★試験10」（旧URL '+from+'）から「★試験11」へ交代しました。';
 assert.equal(review(body).status,'matched');
 assert.throws(()=>review(body,false));
 for(const bad of [body+body,body.replace('試験11','試験10'),body.replace('10','12'),body.replace(from,url(9))+' '+from])
  assert.throws(()=>review(bad));
});

import {directLinkPlan} from './ledger-overview.mjs';
function rebase(ix,tree){
 return {...ix,org_sha256:hash(tree),org_directory_sha256:directoryDigest(tree,ix.departments)};
}
function publishTest(source,ix,old,h,actors,prior){
 const {spec,path}=source;
 writeFileSync(spec.tree.path,old);spec.tree.version=Number(ix.org_version);
 for(const d of ix.departments)d.sha256=hash(readFileSync(path(d.file)));
 const audited=audit(ix,path());writeFileSync(spec.base.path,JSON.stringify(audited));
 const stamp=r=>({...r,sha256:hash(readFileSync(r.path))});
 const proofs=actors.map(n=>stamp({id:n,path:path(filename(n)),version:2}));
 const state=()=>({base:stamp(spec.base),tree:stamp(spec.tree),pins:spec.pins,who:board,ownerId:board,url:url(2),publish:true,handover:h,proofs});
 assert.throws(()=>directoryStep({...state(),who:lead,ownerId:lead,url:url(1)}));
 assert.throws(()=>directoryStep({...state(),proofs:proofs.slice(1)}));
 if(prior)prior(state());
 for(const phase of ['reserve','publishDirectory','confirmDirectory']){
  const s=state();
  const ready=directoryStep(s);assert.equal(ready.phase,phase);
  const dst=phase==='publishDirectory'?spec.tree:spec.base;
  const request={...s,intent:{action:'syncDirectory',id:ready.id},phase,remote:stamp(dst)};
  assert.throws(()=>prepare({...request,remote:{...request.remote,version:dst.version+1}}));
  const saved=prepare(request);
  assert.equal(saved.request.expected_current_version,dst.version);
  writeFileSync(dst.path,readFileSync(saved.request.file));dst.version++;
 }
 const index=JSON.parse(read(spec.base.path)),tree=read(spec.tree.path);
 assert.equal(index.operation,undefined);
 assert.equal(index.org_sha256,hash(tree));assert.equal(+index.org_version,spec.tree.version);
 verifyPublishedLinks(index,tree);
 return {index,tree,state,audited};
}
function fixtureMail(path,sender,to,no,body,subject='事前通知'){
 const a=bind(sender,path(filename(sender))),dest=bind(to,path(filename(to)));
 const key=a.send({caseId:'DEV-033',number:no,to:[to],body,subject});
 a.deliver(key,to,path(filename(to)));
 const result={...a.read(key),recipient:to,paired:dest.read(key).original};
 dest.receive(key,'照合済',result.digest);
 return result;
}
test('現行AとB混在を一括変換し履歴を保存。両台帳・事前通知・版を照合し再公開しない',t=>{
 const src=setup(t),{path}=src;
 const old=src.original.replace(url(1),pageUrl(1,'-old')).replace(url(3),pageUrl(3))
  .replace('## 作業フォルダ','## 更新履歴\n\n- [旧記録]('+pageUrl(91)+')\n\n## 作業フォルダ');
 const ix=rebase(src.ix,old),plan=directLinkPlan(ix,old,project);
 assert.deepEqual(plan.counts,{scoped:2,direct:1,pending:0});
 assert(plan.tree.includes(pageUrl(91))&&plan.tree.includes(url(1))&&!plan.tree.includes(pageUrl(3)));
 assert.throws(()=>directLinkPlan(ix,old,'g-p-'+'b'.repeat(32)));
 assert.throws(()=>directLinkPlan(ix,old+' ',project));
 const key=fixtureMail(path,lead,board,8,'直通形式対応　'+project).key;
 const h={kind:'direct-links',change:{name:lead,project,key},notice:fixtureMail(path,board,lead,9,plan.notice).key};
 const r=publishTest(src,ix,old,h,[board,lead],s=>assert.throws(()=>directoryStep({...s,handover:{...h,notice:'DEV-033/10'}})));
 assert.deepEqual(r.index.departments,r.audited.departments);
 assert.equal(r.index.org_project,project);assert.equal(r.tree,plan.tree);
 assert.equal(directoryStep(r.state()).status,'current');
 assert.throws(()=>directLinkPlan(r.index,r.tree,'g-p-'+'b'.repeat(32)));
});
test('プロジェクト経由の旧リンクや旧テンプレートを交代や確認中からの復帰に引き継がない',t=>{
 const src=setup(t,app),old=src.original.replace(url(3),pageUrl(3)).replace(url(2),pageUrl(2));
 const ix=rebase(src.ix,old);
 const moved=handoverPlan(ix,old,src.change);
 assert(moved.tree.includes(url(4))&&!moved.tree.includes(pageUrl(4)));
 const pause=handoverPlan(ix,old,{...src.change,to:null});
 const d=pause.index.departments.find(d=>d.name===app);
 assert(d.handoverPending.template.endsWith('](https://chatgpt.com/c/'));
 d.handoverPending.template='['+app+'](https://chatgpt.com/g/'+project+'/c/';
 const converted=directLinkPlan(rebase(pause.index,pause.tree),pause.tree,project);
 assert.deepEqual(converted.counts,{scoped:1,direct:1,pending:1});
 assert(converted.tree.includes(app+'（後継URL確認中）'));
 const resumed=handoverPlan(converted.index,converted.tree,src.change);
 assert(resumed.tree.includes(url(4))&&!resumed.tree.includes(pageUrl(4)));
});
function alternateFixture(t){
 const src=setup(t,app,url(4),true),owner=app,from=url(3),previous='【研究部会】マルチプラットフォーム開発1';
 const successor='❍【研究部会】マルチプラットフォーム開発2',name='マルチプラットフォーム開発引継ぎ';
 const {body,subject}=handoverRequest({owner,number:58,from,previous,successor,link:{status:'pending',url:null}}).data;
 const declaration=fixtureMail(src.path,owner,board,58,body,subject);
 const change={name:owner,key:declaration.key,from,to:null,date:'2026-12-15'};
 const paused=handoverPlan(src.ix,src.original,change);
 const opened={name,href:url(8),userMatched:true,author:'user',source:'original',formalName:successor,successorRequested:true};
 const observation={project,complete:true,rows:[{name,href:pageUrl(8)}],opened,prior:[],alternates:{complete:true,matches:[pageUrl(8)]}};
 const input={mode:'review',owner,ownerId:owner,who:board,previous,successor,project,from,declaration,observation};
 const review=x=>prepareLink(paused.index,paused.tree,x??input);
 return {src,paused,change,input,review};
}
test('便58相当の受領済み確認中案件を独立再照合して反映。発言本文や表示名を保存しない',async t=>{
 const {src,paused,change,input,review}=alternateFixture(t);
 const r=review();assert.equal(r.status,'matched');assert.equal(r.url,url(8));
 assert.deepEqual(review({...input,previous:'❍'+input.previous}),r);
 const o=input.observation;
 const browser={list:()=>o,reviewAlternates:()=>o.alternates,open:()=>o.opened};
 assert.deepEqual(await lookup(paused.index,paused.tree,{...input,prior:[]},browser),r);
 assert(!JSON.stringify(r).includes(o.opened.name));
 const next={...change,to:r.url,identity:r.identity},plan=handoverPlan(paused.index,paused.tree,next);
 const notice=fixtureMail(src.path,board,lead,59,plan.notice).key;
 const h={change:next,notice};
 const done=publishTest(src,paused.index,paused.tree,h,[board,lead,app],s=>{
  const altered={...next,identity:{...r.identity,declarationHash:'a'.repeat(64)}};
  assert.throws(()=>directoryStep({...s,handover:{...h,change:altered}}),/identity proof/);
 });
 assert.equal(done.tree,plan.tree);assert(plan.notice.includes('本人指定照合'));
 assert(!done.tree.includes(o.opened.name));assert(done.tree.includes(url(8)));
});
test('表示名例外は候補の一意性・本人の明示・両原文・所属・旧履歴・届出URLのどれが欠けても不採用',t=>{
 const {input,review}=alternateFixture(t);
 for(const mutate of [
  o=>o.complete=false,o=>o.alternates.complete=false,o=>o.alternates.matches.push(pageUrl(7)),
  o=>o.rows.push({...o.rows[0],href:pageUrl(9)}),o=>o.rows.push({name:'別名',href:pageUrl(8)}),
  o=>o.opened.author='assistant',o=>o.opened.source='quote',o=>o.opened.forwarded=true,o=>o.opened.quoted=true,
  o=>o.opened.formalName+='別',o=>o.opened.successorRequested=false,o=>o.opened.userMatched=false,
  o=>o.opened.href=url(9),o=>o.prior.push(url(8)),o=>o.opened.name+='…',o=>delete o.alternates,
  o=>o.alternates.matches[0]=o.rows[0].href=url(8),
  o=>o.alternates.matches[0]=o.rows[0].href=pageUrl(8).replace(project,'g-p-'+'f'.repeat(32)),
  o=>{o.alternates.matches[0]=o.rows[0].href=pageUrl(2);o.opened.href=url(2)}
 ]){
  const v=structuredClone(input);mutate(v.observation);
  assert.equal(review(v).status,'pending');
 }
 const v=structuredClone(input);v.declaration.paired+='別';assert.throws(()=>review(v));
 const m=structuredClone(input.declaration);
 m.original=m.paired=m.original.replace(/後継URL確認中　.*$/,'後継直通URL　'+url(9));m.digest=hash(m.original);
 assert.equal(review({...input,declaration:m}).reason,'conflict');
});

import {DatabaseSync} from 'node:sqlite';
import {retirementPlan,auxiliaryPlan} from './ledger-overview.mjs';
test('監視室の付属機能移行は正規部署間の確認のみ。旧DB、凍結、フォルダ履歴を変更しない',t=>{
 const src=setup(t),{path}=src,name='システム障害・利用制限監視室',parent='システム管理部門';
 const archived=path(filename(name)),file=path(filename(parent));
 init(file,parent);
 // Offline evidence from the old schema. A new monitor DB cannot be opened.
 assert.throws(()=>init(archived,name));
 copyFileSync(file,archived);
 const db=new DatabaseSync(archived);
 try{
  db.prepare('UPDATE identity SET id=?,owner=?').run(hash(name).slice(0,16),name);
  db.prepare('INSERT INTO jobs(job,state,assignee) VALUES(?,?,?)').run('DEV-001','凍結',name);
 }finally{db.close()}
 const departments=src.ix.departments.concat([parent,name].map((n,i)=>({name:n,url:url(i+7),file:filename(n),library_file_id:n,version:2})));
 const row=['保留',name,url(8).split('/').at(-1),'c'.repeat(64),'direct','t',name];
 const before=src.original.replace('## 作業フォルダ','- ['+parent+']('+url(7)+')\n  - ['+name+']('+url(8)+')\n\n## 更新履歴\n\n旧記録\n\n## 作業フォルダ')
  .replace('\n~~~\n','\n'+JSON.stringify(row)+'\n~~~\n');
 const ix=rebase({...src.ix,departments},before);
 const key=fixtureMail(path,lead,board,8,'付属機能移行　'+name+'　'+parent+'　2026-12-17').key;
 const plan=auxiliaryPlan(ix,before,key);
 const h={kind:'retirement',change:{name,key},notice:fixtureMail(path,board,lead,9,plan.notice).key};
 const raw=readFileSync(archived);
 const r=publishTest(src,ix,before,h,[board,lead,name],s=>{
  assert.throws(()=>directoryStep({...s,handover:{...h,change:{name:parent,key}}}));
  assert.throws(()=>directoryStep({...s,handover:{...h,notice:'DEV-033/10'}}));
 });
 assert.equal(r.tree,plan.tree);
 assert.deepEqual(split(r.tree).rows.at(-1),['旧',...row.slice(1)]);
 assert.deepEqual(r.index.departments.at(-1),{...r.audited.departments.at(-1),retirement:{key,date:'2026-12-17'}});
 assert.equal(r.index.departments.at(-1).progress[0].state,'凍結');
 assert.deepEqual(r.index.departments.slice(0,-1),r.audited.departments.slice(0,-1));
 assert.deepEqual(readFileSync(archived),raw);
});
test('廃止は指定部門だけ。取締役会の受領・版指定の事前通知・旧台帳の保存を確認',t=>{
 const src=setup(t),{path}=src,name='ThreadDeck',file=filename(name);
 init(path(file),name);
 const depts=src.ix.departments.concat({name,url:url(8),file,library_file_id:name,version:2});
 const base=src.original.replace('## 作業フォルダ','  - [ThreadDeck]('+url(8)+')\n\n## 更新履歴\n\n旧記録\n\n## 作業フォルダ');
 const before=render(base,{departments:depts,urlIdPairs:[{owner:name,url:url(8),registered:url(8),workspace:'c'.repeat(64),at:'t',source:'direct',event:'old'}]});
 const ix=rebase({...src.ix,departments:depts},before);
 const key=fixtureMail(path,lead,board,8,'部門廃止　ThreadDeck　2026-12-15','部門廃止届').key;
 const plan=retirementPlan(ix,before,key);
 assert.throws(()=>retirementPlan(ix,before+' ',key));
 const h={kind:'retirement',change:{name,key},notice:fixtureMail(path,board,lead,9,plan.notice).key};
 const raw=readFileSync(path(file));
 const r=publishTest(src,ix,before,h,[board,lead,name],s=>{
  assert.throws(()=>directoryStep({...s,handover:{...h,change:{name:app,key}}}));
  assert.throws(()=>directoryStep({...s,handover:{...h,notice:'DEV-033/10'}}));
  assert.throws(()=>directoryStep({...s,handover:{...h,change:{name,key:'DEV-033/6'}}}));
 });
 assert.match(r.tree,/ThreadDeck（廃止・2026年12月15日）/);
 assert(!r.tree.split('## 更新履歴')[0].includes(url(8)));
 assert(r.tree.includes('旧記録')&&r.tree.includes(url(8))&&r.tree.includes(url(3)));
 assert.deepEqual(split(r.tree).rows.find(v=>v[1]===name),['旧',name,url(8).split('/').at(-1),'c'.repeat(64),'direct','t','終了']);
 assert.equal(render(r.tree,r.index),r.tree);
 assert.equal(overview(r.index,r.tree).links.get(name),null);
 assert.equal(overview(r.index,r.tree,{dir:path(),rebuild:true}).report.warnings.length,0);
 assert.deepEqual(readFileSync(path(file)),raw);
 assert.throws(()=>retirementPlan(r.index,r.tree,key));
 assert.deepEqual(r.index.departments.slice(0,3),r.audited.departments.slice(0,3));
});

function collisionFixture(t){
 const {ix,original,change}=setup(t);
 const path='/workspace/scratch/shared',workspace=folder(path);
 const pairs=[lead,board].map((owner,i)=>({owner,url:url(i+1),registered:url(i+1),
  workspace,at:'t',source:'registry',event:'same-'+i}));
 // One unshared value plus a second value also observed for another conversation.
 const index={...ix,urlIdPairs:[ix.urlIdPairs[0],...pairs]};
 const tree=render(split(original).base,index);
 index.org_sha256=hash(tree);
 const {name,from,to,date,key}=change;
 const groups=[{name,from,to,date,steps:[{key,previous:'旧担当1',successor:'後継2'}]}];
 return {index,tree,change,path,groups};
}
test('別会話と重複した値だけ保留。単独・一括で旧対応を保持し、相手の保留と自動照合拒否を維持',t=>{
 const {index,tree,change,path,groups}=collisionFixture(t);
 const before=split(tree).rows;
 assert.deepEqual(before.map(r=>r[0]),['現行','保留','保留']);
 assert.equal(lookupFolder(tree,path).status,'ambiguous');
 for(const p of [handoverPlan(index,tree,change),batchPlan(index,tree,groups)]){
  assert.equal(p.index.departments[0].url,change.to);
  assert.equal(p.index.departments[0].library_file_id,index.departments[0].library_file_id);
  assert.deepEqual(split(p.tree).rows,before.map(r=>r[1]===lead?['旧',...r.slice(1)]:r));
  assert.equal(lookupFolder(p.tree,path).status,'ambiguous');
  assert.equal(render(p.tree,p.index),p.tree);
  assert(verifyPublishedLinks(p.index,p.tree));
 }
 const held=handoverPlan(index,tree,{...change,to:null});
 const resumed=handoverPlan(held.index,held.tree,change);
 assert.equal(lookupFolder(resumed.tree,path).status,'ambiguous');
 assert.equal(resumed.index.departments[0].url,change.to);
});
test('保留だけ・所有者違い・現行の競合・重複根拠のない保留は単独と一括の両方で拒否',t=>{
 const {index,tree,change,groups}=collisionFixture(t);
 const mutate=[
  r=>r.shift(), r=>r[1][1]=app, r=>r[1][6]=app, r=>r[0][6]=board,
  r=>r.push(['現行',lead,url(3).slice(-36),...r[0].slice(3)]),
  r=>r.pop(), r=>r[1][3]='e'.repeat(64), r=>r[2][2]=r[1][2],
  r=>r[2][0]='現行', r=>r[0][3]=r[1][3], r=>r[2][2]=url(8).slice(-36),
  r=>{r[2][0]='旧';r[2][2]=url(8).slice(-36)}
 ];
 for(const edit of mutate){
  const rows=split(tree).rows;
  edit(rows);
  const bad=tree.replace(/~~~jsonl\n[\s\S]*?\n~~~/,'~~~jsonl\n'+rows.map(r=>JSON.stringify(r)).join('\n')+'\n~~~');
  const ix={...index,org_sha256:hash(bad)};
  assert.throws(()=>handoverPlan(ix,bad,change),/ambiguous predecessor/);
  assert.throws(()=>batchPlan(ix,bad,groups),/ambiguous predecessor/);
 }
});

test('同じ値を保留した二部署の一括交代は先行分の旧履歴と登録根拠を照合する',t=>{
 const {index,tree,groups,path}=collisionFixture(t);
 index.urlIdPairs.push({...index.urlIdPairs[2],workspace:'c'.repeat(64),event:'independent'});
 const both=render(tree,index);
 index.org_sha256=hash(both);
 groups.push({name:board,from:url(2),to:url(5),date:groups[0].date,
  steps:[{key:'DEV-033/8',previous:'取締役会1',successor:'取締役会2'}]});
 const result=batchPlan(index,both,groups);
 assert(split(result.tree).rows.every(r=>r[0]==='旧'));
 assert.equal(lookupFolder(result.tree,path).status,'ambiguous');
 const unproven={...index,urlIdPairs:index.urlIdPairs.filter(p=>p.event!=='same-0')};
 assert.throws(()=>batchPlan(unproven,both,groups),/ambiguous predecessor/);
});
