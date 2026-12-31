// handover-reviewed 89472b59aec35fd0c1091119bb830a8f9ccefcdc803dc1bb02a0180aedb2b576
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
  if(stage==='verified')assert.equal(result.post.body,successor+'スレ、引継いたします。更新願います。\n代表の継続許可（R16）に基づき、組織図と索引への反映後、この依頼元の現行チャットへ「更新完了せり」と1回だけご返信ください。');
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
  ['PROJECT-RULES.md','R13 の同義合図・R22 の識別子付き'],
  ['PROJECT-RULES.md','自室の台帳だけを事前移行'],
  ['WORK-LEDGER.md','事前移行で保存できるのは現任の自部署台帳1件だけ'],
  ['WORK-LEDGER.md','業務改善室自身には投稿しない'],
  ['WORK-LEDGER.md','schema 1 は自部署台帳の事前移行後も案件別'],
  ['WORK-LEDGER.md','移行中の draining、prepared、read-only'],
  ['SENDER-MIGRATION.md','事前移行の途中では切替不可'],
  ['SENDER-MIGRATION.md','未移行なら0件も含め'],
  ['../COMMON-DEVELOPMENT.md','各部署の移行を代行しない'],
  ['../START-HERE.md','自室と廃止部署は除き'],
  ['../BACKUP-RESTORE.md','途中復旧では一覧を取り直さず'],
  ['../COMMON-DEVELOPMENT.md','新方式の通常便は案件と送信元ごとに'],
  ['../START-HERE.md','交代届など DEV-033 は数値キーを維持'],
  ['../BACKUP-RESTORE.md','送信元台帳の sender_delivery'],
  ['../BACKUP-RESTORE.md','スレ交代・部門新設の復旧\n']]){
  assert(read(f).includes(word));
  assert.throws(()=>checkHandover(p=>p===f?read(p).replaceAll(word,word+'追記'):read(p)));
 }
 assert.throws(()=>checkHandover(f=>f==='directory-text.cjs'?read(f).replaceAll('スレ、引継いたします。更新願います。','別の合図'):read(f)),/更新漏れ/);
 const before=f=>read(f).replace(/handover-reviewed [0-9a-f]{64}/,'handover-reviewed '+'1'.repeat(64));
 assert.throws(()=>checkRevision(before,read),/実装/);
 assert.throws(()=>checkRevision(before,f=>read(f)+(f==='turn.cjs'?'\nrun()':'')),/試験/);
 const startupChanged=(file,testFile)=>f=>read(f)+(f===file||f===testFile?'\nrun()':'');
 assert.throws(()=>checkRevision(before,startupChanged('work-start.cjs')),/実装/);
 assert.throws(()=>checkRevision(before,startupChanged('work-start.test.mjs')),/実装/);
 assert.doesNotThrow(()=>checkRevision(before,startupChanged('work-start.cjs','work-start.test.mjs')));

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

function published(){
 const x=setup(),{state,snapshot:v,turn}=x,key='DEV-033/7';
 const {succession,...origin}=state.options.origin;
 state.options.origin=origin;
 Object.assign(state.options.binding,{url:path(2),pending:false});
 Object.assign(v.resume,{current:true,expectedOffice:'1'.repeat(64),noticeForCurrent:key,noticeDigest:'2'.repeat(64),
  predecessor:path(1),reservations:[],receiptReview:[],finished:[],reviewed:false});
 v.jobs=[];v.repositories.status='verified';
 const read=()=>x.run({key},'resume');
 const report=f=>({checkpoint:f.checkpoint,predecessor:path(1),instructions:'前任での最終依頼と範囲を確認',
  operations:'保存・送信の結果確認',artifacts:'試験に合格し現物の一致を確認',remaining:[],additional:[],
  findings:f.refs.map(ref=>({ref,evidence:'照合結果',reason:'情報のみ'}))});
 const complete=data=>x.run(data,'completeHandover');
 turn.review=()=>({commit:async request=>{
  x.written.push(request);
  const row=request.records[0];
  v.resume.finished.push(row.job);v.resume.reviewed=true;
  v.resume.reviewedRefs=JSON.parse(row.text).findings.map(x=>x.ref);
  return {status:'verified',ownerVersion:++v.resume.versions[2]};
 }});
 return {...x,v,key,read,report,complete};
}
test('公開確認だけでは指示を求めない。前任の依頼・操作・成果物の照合と最終再読を必須にする',async()=>{
 const {turn,state,key,report,complete,written,v}=published();
 const p=await flow.publication({turn,state,key,reopen:async()=>turn});
 assert.equal(p.publication,'confirmed');assert.equal(p.canAskCommand,false);
 assert.equal(p.followUp.status,'review');
 assert.equal((await flow.finish(state,turn)).canAskCommand,false);
 const data=report(p.followUp);
 for(const edit of [{instructions:''},{operations:null},{artifacts:' '},{predecessor:path(3)},
  {remaining:['記録にない作業']},{additional:['未検証']},{checkpoint:{}}])
  assert.equal((await complete({...data,...edit})).status,'review');
 assert.deepEqual(written,[]);
 v.resume.finished=['別途記録した前任の依頼'];
 const saved=await complete({...data,additional:v.resume.finished});
 assert.equal(saved.canAskCommand,false);assert.equal(written.length,1);
 assert.deepEqual(Object.keys(written[0]),['records']);assert.equal(written[0].records.length,1);
 assert.equal((await flow.finish(state,turn)).canAskCommand,true);
 v.resume.versions[2]++;
 assert.equal((await flow.finish(state,turn)).canAskCommand,false);
 assert.equal((await complete(data)).reason,'checkpoint');assert.equal(written.length,1);
});
test('分割した進捗も全件再検査し、差分なし・単なる消失・親案件の保護を完了としない',async()=>{
 const {read,v,report,complete,written}=published();
 const job=(job,state,extra={})=>({job,state,assignee:who,...extra});
 v.jobs=[job('A','進行中'),job('B','未着手'),job('C','保留',{hold:'機器なし',resume:'接続'}),
  job('D','凍結'),job('D/1','進行中'),job('E','本人判断待ち'),job('F','未着手',{assignee:board}),job('G','完了')];
 v.resume.unconfirmed=['H'];v.resume.receiptReview=[{job:'G',key:'G/4'}];
 await read();const again=await read(),a=again.followUp;
 assert.equal(again.jobs,undefined);assert.deepEqual(a.active,['A','B']);
 assert.deepEqual(a.waiting,['C']);assert.deepEqual(a.other,['F']);
 assert.deepEqual(a.unknown,['H']);assert.deepEqual(a.protectedJobs,['D','D/1','E']);
 assert.deepEqual(a.receipts,['G/4']);assert.deepEqual(a.unreceived,['T/1']);
 assert.equal((await complete(report(a))).reason,'unfinished');
 v.jobs.splice(0,2);v.resume.versions[2]++;
 assert.deepEqual((await read()).followUp.missing,['A','B']);
 v.resume.finished.push('A','B');v.resume.versions[2]++;
 const b=(await read()).followUp;
 assert.equal((await complete({...report(b),findings:[]})).reason,'evidence');
 assert.deepEqual(written,[]);
 assert.equal((await complete(report(b))).followUp.status,'verified');
 assert.equal(v.pending,1);assert.equal(v.jobs.find(j=>j.job==='D').state,'凍結');
});
test('版競合、未確定送信、異なる現任、通知の取り違えでは点検を確定しない',async()=>{
 for(const change of [x=>x.v.resume.versions[1]++,x=>x.v.resume.reservations.push({key:'X/3'}),
  x=>x.v.resume.current=false,x=>x.v.resume.expectedOffice='8'.repeat(64),x=>x.v.resume.noticeForCurrent='DEV-033/8',
  x=>x.v.resume.noticeDigest='9'.repeat(64),x=>x.state.options.origin.acting=true,x=>x.v.cursor='別の原文']){
  const x=published(),data=x.report((await x.read()).followUp);
  change(x);assert.equal((await x.complete(data)).status,'review');assert.deepEqual(x.written,[]);
  assert.equal((await flow.finish(x.state,x.turn)).canAskCommand,false);
 }
 const x=published(),data=x.report((await x.read()).followUp);
 x.turn.review=()=>({commit:async()=>({status:'reconcile',operation:'b'.repeat(64)})});
 assert.equal((await x.complete(data)).reason,'reconcile');
 assert.equal((await x.complete(data)).reason,'checkpoint');
});
test('点検保存後に増えた受領や未確認分は再点検し、完了記録を重複させない',async()=>{
 const {state,turn,v,read,report,complete,written}=published();
 assert.equal((await complete(report((await read()).followUp))).followUp.status,'verified');
 v.resume.receiptReview.push({job:'X',key:'X/5'});v.resume.versions[2]++;
 assert.equal((await flow.finish(state,turn)).canAskCommand,false);
 const p=(await read()).followUp;
 assert.equal(p.status,'review');assert.deepEqual(p.refs,['receipt:X/5']);
 assert.equal((await complete({...report(p),findings:[]})).reason,'evidence');
 assert.equal((await complete(report(p))).followUp.status,'verified');
 assert.equal(written.length,1);assert.equal((await flow.finish(state,turn)).canAskCommand,true);
});

test('自動実行の証跡があれば後継候補にせず、探索・復元・引継ぎ・公開照合を開始しない',async()=>{
 for(const choose of [e=>e,e=>e.binding,e=>e.origin,e=>e.observation,e=>e.observation.rows[0],e=>e.observation.opened]){
  const e=evidence();
  choose(e).generated=true;
  assert.equal(flow.successor(e).reason,'auxiliary');
 }
 const e=evidence(),info={...e,observation:undefined,prior:[]};
 const adapter={list:async()=>e.observation,open:async()=>assert.fail('自動生成スレを開いた')};
 e.observation.rows[0].automatic=true;
 assert.equal((await flow.discover(adapter,info)).reason,'auxiliary');
 const taskRegistry={tasks:[{notificationId:path(2).split('/').at(-1)}]};
 assert.equal(flow.successor({...evidence(),taskRegistry}).reason,'auxiliary');
 const clean=evidence();
 clean.observation.rows.push({name:'別スレ',href:path(3),kind:'scheduled'});
 assert.equal(flow.successor(clean).status,'candidate');
 const {state,turn,run,written}=setup();
 state.options.origin.succession.observation.opened.generated=true;
 turn.inspect=turn.sequence=async()=>assert.fail('業務照会を行った');
 assert.equal((await run({},'resume')).reason,'auxiliary');
 assert.equal((await run()).reason,'auxiliary');
 assert.equal((await flow.publication({state,turn,key:'DEV-033/1'})).reason,'auxiliary');
 assert.deepEqual(written,[]);
});

import {directoryWork} from './turn-view.mjs';
import {DatabaseSync} from 'node:sqlite';
import {hash} from './work-ledger.mjs';
test('交代の残工程は受領後も残り、改名・環境変更後も既存通知と公開履歴を再利用',()=>{
 const db=new DatabaseSync(':memory:'),lead='開発統括',base='a'.repeat(64);
 try{
  db.exec('create table mail(key,subject,original,sender,digest,job,source,seq);create table route(key,direction,recipient);create table history(key,recipient,month)');
  const add=(i,from,to,subject,body)=>{
   const key='DEV-033/'+i;
   db.prepare("insert into mail values(?,?,?,?,?,'DEV-033','direct',?)").run(key,'件名　'+subject,body,from,hash(body),i);
   db.prepare("insert into route values(?,'in',?)").run(key,to);
  };
  const d={name:board,url:path(1)},ix={org_version:'57',org_sha256:base,departments:[d]};
  const next=(w=lead,t='')=>directoryWork(db,w,ix,t)[0];
  add(113,board,lead,'通常交代届　旧表示','後継直通URL　'+path(2));
  assert.equal(next().stage,'届出受領');
  db.exec("insert into history values('DEV-033/113','開発統括','2026-12')");
  assert.equal(next().stage,'独立照合・事前通知');
  assert.equal(next().actor,lead);
  assert.equal(next(who),undefined);
  const notice=['','交代照合　'+[board,'DEV-033/113',path(1),path(2),58,base,'b'.repeat(64)].join('　'),'新表示'].join('\n');
  assert.equal(next(board).selfAvailable,true);
  assert.equal(next(lead).selfAvailable,undefined);
  add(114,board,lead,'本文だけでは承認できない',notice);
  assert.equal(next().notice,undefined);
  add(115,lead,board,'事前通知',notice);
  assert.equal(next(board).stage,'事前通知受領');
  db.exec("insert into history values('DEV-033/115','取締役会','2026-12')");
  assert.equal(next(board).notice,'DEV-033/115');
  assert.equal(next(board).stage,'両台帳照合・公開・再読');
  ix.org_version='58';
  assert.equal(next().stage,'通知再照合');
  const tree='2026-12-20　DEV-033/113　取締役会の担当スレを交代。';
  assert.equal(next(lead,tree).stage,'照合保留');
  d.url=path(2);
  assert.equal(next(lead,tree),undefined);
  assert.equal(next(board,tree),undefined);
  add(116,who,board,'通常交代届　別部署','後継直通URL　'+path(3));
  ix.departments.push({name:who,url:path(4)});
  assert.equal(next(board,tree).actor,board);
 }finally{db.close()}
});
test('交代中の明示許可は現任接続へ切替。権限不明・自己照合・停止・引用は発便しない',async()=>{
 const options={...flow.successor(evidence()),compact:true,handover:true,stamp:'a'.repeat(64)};
 const data={authorized:true,ref:'DEV-033',to:board,subject:'障害改修',body:'修正依頼'};
 const state={brief:true,command:'other',options:{...options,context:{}}};
 assert.equal(flow.businessOrigin(state,data).acting,true);
 for(const patch of [{authorized:false},{body:'交代照合　偽装'},{subject:'通常交代届　試験'}])
  assert.equal(flow.businessOrigin(state,{...data,...patch}),undefined);
 for(const k of ['stop','readOnly','quoted','awaitingNumber']){
  state.options.context={[k]:true};assert.equal(flow.businessOrigin(state,data),undefined);
 }
 let sends=0;
 for(const changed of [true,false]){
  const cache=new Map(),open=async({origin})=>({
   begin:async()=>({version:'x',view:{command:'other',status:'checked',pending:0,letters:[]},
    proof:()=>({cursor:changed&&origin.acting?'b':'a',closed:false})}),
   send:async()=>{assert.equal(origin.acting,true);assert(!origin.succession);sends++;return {status:'verified',key:'DEV-033/9'}},
   sent:()=>({original:'確認済',rechecked:true,operation:'a'.repeat(64),progress:'none'})
  });
  const k=entry({tools:{},store:(k,v)=>cache.set(k,v),load:k=>cache.get(k),open,flow,revision:'d'.repeat(40),repo:'repo'});
  await k.begin('改修依頼',options);
  assert.equal((await k.issue(data)).status,changed?'review':'verified');
 }
 assert.equal(sends,1);
});
test('取締役会の交代は独立通知を選択し、現任で再読。公開後は再実行しない',async()=>{
 const key='DEV-033/113',notice='DEV-033/114',target='1'.repeat(64);
 const change={key,name:board,from:path(1),to:path(2)};
 let writes=0,ready=false;
 const cache=new Map(),open=async({origin,binding})=>{
  const view=()=>({command:'other',status:'checked',pending:0,letters:[],
   directoryWork:!writes&&ready?[{key,owner:board,notice,target,actor:board,stage:'両台帳照合・公開・再読'}]:[],
   directoryReadback:{version:58,sha256:target}});
  return {inspect:async()=>view(),begin:async()=>{
   if(writes){assert(!origin.acting);assert.equal(binding.url,path(2))}
   return {view:view(),version:'one',proof:()=>({cursor:'x',closed:false})};
  },syncDirectory:async q=>{
   assert.deepEqual(q,{publish:true,handover:{change,notice}});
   writes++;return {status:'verified',version:58};
  }};
 };
 const k=entry({tools:{},open,flow,store:(k,v)=>cache.set(k,v),load:k=>cache.get(k),revision:'a'.repeat(40),repo:'repo'});
 await k.begin('公開',{binding:{who:board,url:path(1),pending:true},origin:{kind:'manual',designatedOwner:board,conversationUrl:path(2),acting:true}});
 const publish=()=>k.publishHandover({authorized:true,change});
 assert.equal((await publish()).executed,false);
 ready=true;
 assert.equal((await publish()).status,'verified');
 assert.equal((await publish()).executed,false);
 assert.equal(writes,1);
});

test('推奨モデルは作業の難易度に合わせて表示し、切替完了文は新規の処理指示にしない',async()=>{
 const cache=new Map(),open=async()=>({
  begin:async()=>({version:'x',view:{command:'other',status:'checked',pending:0,letters:[]},
   proof:()=>({cursor:'a',closed:false})})
 });
 const k=entry({tools:{},store:(k,v)=>cache.set(k,v),load:k=>cache.get(k),open,flow,revision:'d'.repeat(40),repo:'repo'});
 assert.equal(k.modelRecommendation({command:'next'}).model,'Sol medium');
 assert.equal(k.modelRecommendation({task:'investigation'}).model,'Astra 6.3 medium');
 assert.equal(k.modelRecommendation({message:'全部署共通プログラムを改修'}).model,'Astra 6.3 high');
 assert.equal(k.modelRecommendation({task:'%bad'}).model,'Sol medium');
 assert.equal(k.modelRecommendation({view:{status:'checked',directoryWork:[{stage:'照合保留'}]}}).model,'Astra 6.3 medium');
 for(const options of [{origin:{kind:'scheduled'}},{context:{quoted:true}},{context:{inEnvelope:true}},{origin:{test:true}},{context:{stop:true}},{message:'【自動連絡】'}])
  assert.equal(k.modelRecommendation(options),null);
 const opt={binding:{who,url:path(1)},origin:{kind:'manual',designatedOwner:who,conversationUrl:path(1)}};
 const a=await k.begin('全部署共通プログラムの改修',opt);
 assert.equal(a.modelRecommendation.model,'Astra 6.3 high');
 const message=a.modelRecommendation.continuation.message;
 const p=await import('./project-policy.cjs');
 assert.equal(p.default.classify(p.default.current(),message,{who}), 'other');
 const b=await k.begin(message,opt);
 assert.equal(b.modelRecommendation.continuationRequested,true);
 assert.equal(b.command,'other');
 assert.equal(b.pending,0);
});

test('compact next reconstruction with A3-style repeated checks and replacements',()=>{
 const state={},a={key:'T/1',sender:who,subject:'同件',original:'原文'.repeat(90),summary:'要約'};
 const b={...a,key:'T/2'},c={...a,key:'T/3'},d={...a,summary:'変更'},e={...d,original:'差替'};
 let visible=new Map(),before=0,after=0,i=0;
 for(const letters of [[a,b],[a,b],[a,b],[d,b],[e,b],[b,e],[c,e],[e],[],[a]]){
  const source=structuredClone(letters),head={status:'checked',pending:letters.length};
  const out=flow.inbox(state,{...head,letters},true);
  assert.deepEqual(letters,source);
  for(const key of out.removedMail||[])assert(visible.delete(key));
  for(const row of out.letters||[])visible.set(row.key,row);
  if(out.mailOrder)visible=new Map(out.mailOrder.map(k=>[k,visible.get(k)]));
  assert.deepEqual([...visible.values()],letters.map(({key,original,summary})=>({key,original,summary})));
  if(i++<3){
   before+=JSON.stringify({...head,letters:letters.map(({key,original})=>({key,original}))}).length;
   after+=JSON.stringify({...head,inboxVersions:[1,2,3],...out}).length;
  }
 }
 console.log('mock three inbox checks',{before,after});assert(after<before);
 assert.throws(()=>flow.inbox(state,{pending:2,letters:[a]},true));
 assert.throws(()=>flow.inbox(state,{pending:2,letters:[a,a]},true));
});
