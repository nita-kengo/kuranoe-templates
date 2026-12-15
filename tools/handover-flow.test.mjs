// handover-reviewed 8bfaa11eccc74c920e26197d780d088f4eaf4b2c2388bd066f52eb076c074ea9
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import flow from './handover-flow.cjs';
import {checkHandover,checkRevision} from './handover-check.mjs';
const path=i=>'https://chatgpt.com/c/00000000-0000-0000-0000-'+String(i).padStart(12,'0');
const project='g-p-'+'a'.repeat(32),successor='試験部門2',who='試験部門',board='取締役会';
function evidence(){
 const row={name:successor,href:path(2).replace('/c/','/g/'+project+'/c/')};
 return {origin:{kind:'manual',conversationUrl:path(2),designatedOwner:who},project,successor,confirmedTitle:successor,
  binding:{who,ownerId:'sample',url:path(1)},observation:{project,complete:true,rows:[row],prior:[],opened:{...row,userMatched:true}}};
}
test('後継の同名・別プロジェクト・旧URL・引用・未設定は候補にしない',()=>{
 for(const change of [
  e=>e.observation.rows.push({...e.observation.rows[0]}),e=>e.observation.complete=false,
  e=>e.observation.rows.push({...e.observation.rows[0],name:'別名'}),e=>e.confirmedTitle='',
  e=>e.observation.prior.push(path(2)),e=>e.observation.opened.quoted=true,
  e=>e.observation.opened.href=path(3),e=>e.observation.project+='x',e=>e.origin.designatedOwner='別部署']){
  const e=evidence();change(e);assert.equal(flow.successor(e).status,'review');
 }
});
function setup(){
 const {binding,origin}=flow.successor(evidence()),state={options:{binding,origin,context:{stamp:'sample'}},seen:[]};
 const request={action:'send',data:{caseId:'DEV-033',number:1,to:[board],subject:'通常交代届　'+successor,body:'指定の本文'}};
 const snapshot={status:'checked',cursor:'a',jobs:[{job:'01',state:'確認待ち',version:'1'}],pending:1,
  letters:[{key:'T/1',sender:who,subject:'試験',original:'原本'}],repositories:{status:'checked',items:[]},
  resume:{who,current:false,url:'registered',reviewerUrl:path(3),linkCheck:{reviewer:board},expectedOffice:null,
   versions:[1,2,3],unconfirmed:[],frozenJobs:[]}};
 const preview={status:'matched',url:path(2),request},written=[];
 const turn={inspect:async()=>structuredClone(snapshot),sequence:async()=>({number:1}),
  prepareHandover:async()=>structuredClone({preview,snapshot}),takeOffice:async()=>{
   written.push('office');snapshot.resume.expectedOffice='a'.repeat(64);snapshot.resume.versions[2]=4;
   return {status:'verified',operation:snapshot.resume.expectedOffice,version:4,repositories:snapshot.repositories};
  },apply:async()=>{written.push('send');return {status:'reconcile',operation:'b'.repeat(64)}}};
 const run=(data={},step='handover')=>flow.run({state,turn,step,data,reopen:async()=>turn,guard:x=>state.writing=x});
 const execute={mode:'execute',activate:true,origin,deliver:true,reviewed:structuredClone(request)};
 return {run,state,snapshot,preview,written,turn,execute};
}
test('再読時に同件数の原文変更、残件の更新・消失、凍結と欠落を区別する',async()=>{
 const {run,state,snapshot}=setup(),resume=()=>run({},'resume');
 const first=await resume(),again=await resume();
 assert.ok(JSON.stringify(again).length<JSON.stringify(first).length);
 assert.equal(again.sameInbox,true);assert.equal(again.jobs,undefined);
 snapshot.letters[0].original+='改';snapshot.jobs[0].state='凍結';snapshot.resume.frozenJobs=['01'];
 const next=await resume();
 assert.deepEqual(next.headers,[['T/1',who,'試験']]);assert.equal(next.jobs[0].state,'凍結');
 assert.equal(state.resume.letters[0].original,'原本改');assert.deepEqual(next.frozenJobs,['01']);
 snapshot.jobs=[];assert.deepEqual((await resume()).removed,['01']);
 snapshot.letters=[];await assert.rejects(resume,/受信結果/);
});
test('本人指定・原文・版・宛先の変化では書き込まない。既存届は再送しない',async()=>{
 for(const change of [x=>x.execute.origin={...x.execute.origin,conversationUrl:path(9)},x=>x.execute.reviewed.data.body+='改',
  x=>x.snapshot.resume.versions[2]++,x=>x.snapshot.resume.reviewerUrl=path(4),x=>x.snapshot.cursor+='x']){
  const x=setup();assert.equal((await x.run()).status,'preview');change(x);
  assert.equal((await x.run(x.execute)).status,'review');assert.deepEqual(x.written,[]);
 }
 const x=setup();Object.assign(x.preview,{status:'existing',key:'DEV-033/1',request:null});
 assert.equal((await x.run()).status,'existing');
 assert.equal((await x.run({...x.execute,deliver:false})).notice,'existing');assert.deepEqual(x.written,['office']);
});
test('切替後の競合、配達の応答消失や片側だけの検証では投稿せず、再送しない',async()=>{
 for(const stage of ['office','changed','lost','partial','verified']){
  const x=setup();await x.run();
  if(stage==='office')x.turn.takeOffice=async()=>({status:'reconcile'});
  if(stage==='changed'){
   const take=x.turn.takeOffice;x.turn.takeOffice=async()=>{const r=await take();x.snapshot.cursor='b';return r};
  }
  if(['partial','verified'].includes(stage))x.turn.apply=async()=>{
   x.written.push('send');
   const original=['案件 DEV-033 ／ 便 01 ／ 未処理','送信元　'+who,'宛先　'+board,'件名　通常交代届　'+successor,'指定の本文'].join('\n');
   return {status:'verified',operation:'b'.repeat(64),delivery:{state:'delivered',rechecked:stage==='verified',
    stamps:[[who,5],[board,7]],key:'DEV-033/1',original}};
  };
  const result=await x.run(x.execute);
  if(stage==='verified')assert.equal(result.post.body,successor+'スレ、引継いたします。更新願います。');
  else{assert.equal(result.post,undefined);assert.equal(result.status,'review')}
  assert.equal(x.state.writing,null);
  if(stage==='changed')assert.deepEqual(x.written,['office']);
  const count=x.written.length;assert.equal((await x.run(x.execute)).status,'review');
  assert.equal(x.written.length,count);
 }
});
test('手順の改訂漏れ・定型文の不一致・照合値だけの更新を拒否',()=>{
 const read=f=>readFileSync(resolve(import.meta.dirname,f),'utf8');
 checkHandover();
 for(const [f,word] of [['PROJECT-RULES.md','R17 着任'],['WORK-LEDGER.md','交代届の作成と照合\n'],
  ['../BACKUP-RESTORE.md','スレ交代・部門新設の復旧\n']]){
  assert.throws(()=>checkHandover(p=>p===f?read(p).replaceAll(word,word+'追記'):read(p)));
 }
 assert.throws(()=>checkHandover(f=>f==='turn.cjs'?read(f).replaceAll('スレ、引継いたします。更新願います。','別の合図'):read(f)),/更新漏れ/);
 const before=f=>read(f).replace(/handover-reviewed [0-9a-f]{64}/,'handover-reviewed '+'1'.repeat(64));
 assert.throws(()=>checkRevision(before,read),/実装/);
 assert.throws(()=>checkRevision(before,f=>read(f)+(f==='turn.cjs'?'\nrun()':'')),/試験/);
});
