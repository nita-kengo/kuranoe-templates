// handover-reviewed 7a5a1fd750d71447620fa5446ca332dca079effe139b7d2a407b65569bcedb97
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

test('便59 同件数の本文差替え、順序変更、消失を区別',()=>{
 const state={},a={key:'T/4',sender:who,subject:'同件',original:'原文'},b={...a,key:'T/5'};
 const show=(...letters)=>flow.inbox(state,{letters,pending:letters.length});
 assert.equal(show(a,b).headers.length,2);assert(show(a,b).sameInbox);
 assert.deepEqual(show(b,a).mailOrder,['T/5','T/4']);
 assert.deepEqual(show(b,{...a,original:'変更'}).headers,[['T/4',who,'同件']]);
 assert.deepEqual(show(b).removedMail,['T/4']);
});

test('便59 ページ展開、訂正後の再取得、重複と不完全な一覧の拒否',async()=>{
 const e=evidence(),row=e.observation.rows[0],opts={...e,prior:[]};
 const other={name:'別名',href:row.href.replace(/2$/,'3')};
 let expanded=false,opens=0;
 const adapter={list:async()=>({project,rows:expanded?[other,row]:[other],complete:expanded,more:!expanded}),
  more:async()=>{expanded=true},open:async href=>{opens++;return {...row,href,userMatched:true}}};
 assert.equal((await flow.discover(adapter,opts)).status,'candidate');assert.equal(opens,1);
 assert.equal((await flow.discover({...adapter,list:async()=>({project,rows:[row,row],complete:true})},opts)).status,'review');
 assert.equal((await flow.discover(adapter,{...opts,confirmedTitle:'訂正前'})).status,'review');
 assert.equal(opens,1);
});
test('便59 掲載待ちには回数上限。変更・別の届・照合不能を区別し再送はしない',async()=>{
 const x=setup(),key='DEV-033/9';
 const state={options:{binding:{who,url:path(1)},origin:{kind:'manual',designatedOwner:who,conversationUrl:path(2)}},
  seen:[],resume:{resume:{versions:[1,1,2]}},handover:{delivery:{key},office:{}}};
 let polls=0,reads=0;
 const q={turn:{changed:async()=>{polls++;return 'same'}},state,key,limit:2,sleep:async()=>{},
  reopen:async()=>({inspect:async()=>{reads++;throw Error('absent')}})};
 assert.equal((await flow.publication(q)).status,'waiting');assert.equal(polls,2);assert.equal(reads,0);
 assert.equal((await flow.publication({...q,key:'DEV-033/3'})).status,'review');
 assert.equal((await flow.publication({...q,turn:{changed:async()=>'changed'}})).reason,'recheck');
 assert.equal(reads,1);
});

import entry from './turn-call.cjs';
async function recovering({delivered=true,resumable=false,change=()=>{},lost=false,command='other'}={}){
 const options={...flow.successor(evidence()),compact:true,handover:true,stamp:'a'.repeat(64)};
 change(options);
 const operation='c'.repeat(64),expectedOffice=null,key='DEV-033/87';
 const calls=[],cache=new Map(),permit={policy:'R17',purpose:'predecessor',authorized:true,key};
 const open=async()=>({
  begin:async()=>({version:'x',view:{command,status:'checked',pending:0,letters:[],cursor:'a'},proof:()=>({cursor:'a',closed:false})}),
  successorRecovery:async(data,stamp)=>{
   assert.equal(stamp,options.stamp);calls.push(data.mode);
   if(data.mode==='inspect')return {status:'checked',expectedOffice,pending:[{key,operation,delivered,
    ...(resumable?{resumable,missing:['試験宛先']}:{})}]};
   if(data.mode==='request')return {status:'ready',permit};
   if(lost)throw Error('transport');
   return {status:'verified',operation,key,version:3};
  },
  postStep:async()=>{calls.push('post');return {status:'browser'}}
 });
 const make=()=>entry({tools:{},store:(k,v)=>cache.set(k,v),load:k=>cache.get(k),open,flow,revision:'d'.repeat(40),repo:'repo'});
 const k=make();
 assert.equal((await k.begin('引き継ぎ',options)).status,'checked');
 return {k,make,calls,permit,finish:{mode:'finish',operation,expectedOffice,authorized:true}};
}
test('後継入口は照合済み未達だけを一度再開し、成否不明時は再照合を要する',async()=>{
 for(const input of [{},{delivered:false},{delivered:false,resumable:true},{delivered:false,resumable:true,lost:true}]){
  const {k,make,calls,finish}=await recovering(input);
  const data={...finish,mode:'resume'};
  assert.equal((await k.successorRecovery(data)).status,'stopped');
  await k.successorRecovery();
  for(const change of [{authorized:false},{operation:'b'.repeat(64)},{expectedOffice:'a'.repeat(64)}])
   assert.equal((await k.successorRecovery({...data,...change})).status,'stopped');
  const result=await make().successorRecovery(data);
  assert.equal(result.status,input.resumable?input.lost?'reconcile':'verified':'stopped');
  assert.equal((await make().successorRecovery(data)).status,'stopped');
  assert.deepEqual(calls,input.resumable?['inspect','resume']:['inspect']);
 }
});
test('後継入口は自部署の照合後だけ採番を確定する。前スレへの投稿・応答は不要',async()=>{
 const {k,make,calls,finish}=await recovering();
 assert.equal((await k.successorRecovery(finish)).status,'stopped');
 assert.equal((await k.successorRecovery()).status,'checked');
 for(const change of [{authorized:false},{operation:'f'.repeat(64)},{expectedOffice:'b'.repeat(64)},{mode:'request'}])
  assert.equal((await k.successorRecovery({...finish,...change})).status,'stopped');
 assert.equal((await make().successorRecovery(finish)).status,'verified');
 assert.equal((await make().successorRecovery(finish)).status,'stopped');
 assert.deepEqual(calls,['inspect','finish']);
});
test('後継入口は引用・未指定・旧URL・担当違い・停止・本人確認なしで照合しない',async()=>{
 for(const change of [o=>o.quoted=true,o=>o.inEnvelope=true,o=>o.awaitingNumber=true,o=>o.origin.test=true,
  o=>o.origin.revoked=true,o=>o.origin.stopped=true,o=>o.origin.acting=true,o=>delete o.origin.succession,
  o=>o.origin.conversationUrl=path(1),o=>o.binding.ownerId='other',o=>o.origin.succession.observation.opened.userMatched=false]){
  const {k,calls}=await recovering({change});
  assert.equal((await k.successorRecovery()).status,'stopped');assert.deepEqual(calls,[]);
 }
});
test('前任への依頼は証明不足のときだけ。発行した許可と異なる投稿を拒否',async()=>{
 const {k,make,calls,permit,finish}=await recovering({delivered:false});
 await k.successorRecovery();
 assert.equal((await k.successorRecovery(finish)).status,'stopped');
 assert.equal((await k.postStep({permit})).status,'stopped');
 const gate=await k.successorRecovery({...finish,mode:'request',title:'試験部門1',historyClear:true});
 assert.equal(gate.status,'ready');
 for(const change of [{policy:'R16'},{purpose:'other'},{key:'tampered'}])
  assert.equal((await k.postStep({permit:{...gate.permit,...change}})).status,'stopped');
 assert.equal((await make().postStep({permit:gate.permit})).status,'browser');
 assert.deepEqual(calls,['inspect','request','post']);
});
test('確定応答が不明なら同じ状態から再実行しない。他部署の予約IDを案内しない',async()=>{
 const {k,make,finish,calls}=await recovering({lost:true});
 await k.successorRecovery();
 assert.equal((await k.successorRecovery(finish)).status,'reconcile');
 assert.equal((await make().successorRecovery(finish)).status,'stopped');
 assert.deepEqual(calls,['inspect','finish']);
 for(const owner of [who,board]){
  const {turn,run}=setup();
  turn.sequence=async()=>({owner,operation:finish.operation,status:'reconcile'});
  const r=await run();assert.equal(r.reason,'sequence');
  assert.equal(r.operation,owner===who?finish.operation:undefined);
  assert.equal(r.inspect,owner===who?'successorRecovery':undefined);
 }
});
