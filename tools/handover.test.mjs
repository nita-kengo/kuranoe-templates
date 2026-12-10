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
 send(name,name===lead?[board]:[board,lead],6,'旧URL '+from);
 send(board,[lead],7,handoverPlan(initial,original,change).notice);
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
