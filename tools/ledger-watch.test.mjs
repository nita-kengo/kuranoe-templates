import test from 'node:test';
import assert from 'node:assert/strict';
import watch from './ledger-watch.cjs';
const example=()=>({status:'observation',key:'operation',operation:'id',owner:'担当',action:'send',progress:'one',phase:'partly_saved'});
function fixture(){
 let state=watch.empty(),v=example(),clock=0,version=0,alerts=0,fixes=0,mails=0;
 const save={observeReservation:async()=>({...v}),completeReservation:async({expected})=>{
  assert.equal(expected.phase,'all_saved');fixes++;
  v={phase:'clear',status:'observation',lastOperation:'id'};return {status:'verified'};
 }};
 const tick=(observeOnly=false)=>watch.tick({save,observeOnly,input:{who:'開発統括'},now:()=>clock,load:async()=>({state:structuredClone(state),version}),
  commit:async(s,old)=>{assert.equal(old,version);state=structuredClone(s);return ++version},
  signal:async()=>{alerts++;throw Error('wake failed')},report:async()=>{mails++;return 'verified'}});
 return {tick,set:x=>Object.assign(v,x),delay:n=>clock+=n,counts:()=>[alerts,fixes,mails],state:()=>state};
}
test('進行中の監視、経過時間だけの解除を禁止、独立警報・確定・結果報告を別々に保存',async()=>{
 const a=fixture();await a.tick();a.delay(watch.quietMs);a.set({progress:'two'});await a.tick();
 assert.deepEqual(a.counts(),[0,0,0]);a.delay(watch.quietMs);await a.tick();await a.tick();
 assert.deepEqual(a.counts(),[1,0,0]);assert.equal(a.state().incidents[0].notice,'unconfirmed');
 a.set({progress:'three',phase:'all_saved'});await a.tick();assert.deepEqual(a.counts(),[1,0,0]);
 a.delay(watch.quietMs);await a.tick();await a.tick();assert.deepEqual(a.counts(),[1,1,1]);
 assert.equal(a.state().incidents[0].closed,'verified');
});
test('定期監視は確定可能でも操作しない。復旧確認後も未報告分を設置元の確認用に残す',async()=>{
 for(const phase of ['all_saved','directory_saved']){
  const a=fixture();
  const observe=()=>a.tick(true);
  a.set({phase,...(phase==='directory_saved'?{action:'syncDirectory',treeHash:'digest',treeTarget:42}:{})});
  await observe();a.delay(watch.quietMs);
  const first=await observe();assert.equal(first.status,'detected');
  assert.equal(first.pending[0].closed,null);assert.equal(first.pending[0].phase,phase);
  await observe();assert.deepEqual(a.counts(),[1,0,0]);
  a.set({phase:'clear',key:null,lastOperation:'id'});
  const recovered=await observe();
  assert.equal(recovered.pending[0].closed,'verified');
  assert.equal(recovered.pending[0].owner,'担当');
  assert.equal(a.state().incidents[0].reported,undefined);
  assert.deepEqual((await observe()).pending,recovered.pending);
  a.set({status:'changing'});
  assert.deepEqual((await observe()).pending,recovered.pending);
  assert.deepEqual(a.counts(),[1,0,0]);
  a.set({status:'observation'});
  assert.deepEqual((await a.tick()).pending,[]);
  assert.deepEqual(a.counts(),[1,0,1]);
 }
});
test('中断後に別の予約が進んでも元の完了とはみなさない',async()=>{
 const a=fixture();await a.tick();a.delay(watch.quietMs);await a.tick();
 a.set({phase:'clear',key:null,lastOperation:'different'});await a.tick();
 assert.deepEqual(a.counts(),[1,0,0]);assert.equal(a.state().incidents[0].closed,undefined);
});

import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import runWatch from './ledger-watch-host.cjs';
test('共有索引の取得停止中も独立ファイルへ一度だけ通知し毎時点検で補完する',async t=>{
 const root=mkdtempSync(join(tmpdir(),'private-watch-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const helper=join(root,'test-transfer.py');
 writeFileSync(helper,"import os,sys,json\nr=json.load(sys.stdin);p=sys.argv[2]\nfor k,v in [('id',r['library_file_id']),('version',str(r['current_version_number']))]:os.setxattr(p,'user.library-file-'+k,v.encode())\nprint(p)\n");
 const source=watch.empty();
 source.observation={key:'unavailable',phase:'unavailable',progress:'unavailable',since:0};
 const items=new Map([['checkpoint',{name:'Kuranoe-Reservation-Watch.json',v:0,bytes:JSON.stringify(source)}],
  ['route',{name:'Kuranoe-Ledger-Notify.json',v:1,bytes:'route\n'}]]);
 let alertsSaved=0,wakes=0;
 const ok=o=>({structuredContent:o});
 const tools={
  exec_command:async({cmd})=>({exit_code:0,output:execFileSync('/bin/sh',['-c',cmd],{encoding:'utf8'})}),
  mcp__codex_apps__library_prepare_materialize:async({items:[{library_file_id:id}],destination:{directory}})=>{
   const row=items.get(id),p=join(directory,row.name);writeFileSync(p,row.bytes);
   return ok({transfers:[{file_name:row.name,library_file_id:id,current_version_number:row.v,workspace_path:p}]});
  },
  mcp__codex_apps__library_replace_library_file:async({file,library_file_id:id,expected_current_version:v})=>{
   assert.equal(id,'checkpoint');const item=items.get(id);assert.equal(v,item.v);
   item.bytes=readFileSync(file,'utf8');return ok({library_file_id:id,current_version_number:++item.v});
  },
  mcp__codex_apps__library_search:async()=>ok({results:[]}),
  mcp__codex_apps__library_create_library_file:async({file})=>{
   alertsSaved++;items.set('alert',{name:file.split('/').pop(),v:0,bytes:readFileSync(file,'utf8')});
   return ok({library_file_id:'alert',current_version_number:0});
  }
 };
 const alerts=Object.assign(async({file,route})=>{assert.equal(readFileSync(file,'utf8'),'alert\n');assert.equal(readFileSync(route,'utf8'),'route\n');wakes++;throw Error('offline')},
  {prepare:async({directory})=>{const local='Kuranoe-Ledger-Alert-'+'a'.repeat(24)+'.json';writeFileSync(join(directory,local),'alert\n');return {local}}});
 let offline=true;
 const save={observeReservation:async()=>{
  if(offline)throw Error('index offline');
  return {status:'observation',key:null,phase:'clear'};
 },completeReservation:()=>assert.fail('unexpected recovery'),reportIncident:()=>assert.fail('unexpected mail')};
 const call=()=>runWatch({save,tools,watch:{tick:args=>{
  assert.equal(args.observeOnly,true);assert.equal(args.report,undefined);
  assert.deepEqual(Object.keys(args.save),['observeReservation']);return watch.tick(args);
 }},alerts,checkpoint:'checkpoint',routeId:'route',folderId:'folder',
  codeDir:root,privateDir:root,transferHelper:helper,input:{who:'開発統括',ownerId:'owner',pins:{idx:'idx',org:'org'}}});
 const detected=await call();assert.equal(detected.status,'detected');assert.equal(detected.pending[0].notice,'unconfirmed');
 await call();offline=false;
 const restored=await call();assert.equal(restored.pending[0].closed,'access_restored');
 assert.equal(JSON.parse(items.get('checkpoint').bytes).incidents[0].reported,undefined);
 assert.deepEqual((await call()).pending,restored.pending);
 assert.deepEqual([alertsSaved,wakes],[1,1]);
});
test('同じ連番の別送信元や部分一致を監視完了の根拠にしない',async()=>{
 const a=fixture();a.set({operation:'DEV-048/改17'});
 await a.tick();a.delay(watch.quietMs);await a.tick();
 a.set({phase:'clear',key:null,lastOperation:'DEV-048/17',completed:'DEV-048/改170'});await a.tick();
 a.set({completed:['DEV-048/開17','DEV-048/改170']});await a.tick();
 assert.deepEqual(a.counts(),[1,0,0]);assert.equal(a.state().incidents[0].closed,undefined);
 a.set({completed:['DEV-048/改17']});await a.tick();await a.tick();
 assert.deepEqual(a.counts(),[1,0,1]);assert.equal(a.state().incidents[0].closed,'verified');
});
