import test from 'node:test';
import assert from 'node:assert/strict';
import chatPost from './chat-post.cjs';
import directory from './directory-text.cjs';
import openTurn from './turn.cjs';
const base='https://chatgpt.com/g/g-p-'+'a'.repeat(32);
const path=n=>base+'/c/00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const permit={key:'sample/1',body:'担当スレ、引継いたします。更新願います。',source:path(1),url:path(2),title:'試験先',authorized:true};
function fixture(){
 let wake,started;
 const waiting=new Promise(r=>started=r);
 const pending=new Promise(r=>wake=r);
 const x={waiting,wake,history:[],calls:0,opens:0,busy:false,draft:'',title:permit.title};
 const box={isVisible:async()=>!x.hidden,waitFor:async()=>{x.hidden=false},innerText:async()=>x.draft,fill:async text=>{x.draft=text;x.onFill?.()},isEnabled:async()=>true};
 const stop={isVisible:async()=>x.busy,waitFor:async opts=>{started();if(x.onWait)return x.onWait(opts);if(x.timeout)throw Error();await pending;x.busy=false}};
 const send={isVisible:async()=>true,waitFor:async()=>{},isEnabled:async()=>true,click:async()=>{
  assert(!x.busy);x.calls++;
  if(!x.noPost)x.history.push(x.draft);
  x.draft='';
  if(x.lost)throw Error('response lost');
 }};
 const tab={url:async()=>x.url,title:async()=>x.title,goto:async url=>{x.url=url.replace('/c/','-example/c/')},
  playwright:{getByRole:(role,{name})=>role==='textbox'?box:name==='Stop'?stop:send,
   domSnapshot:async()=>x.history.map(s=>'- heading "You said:" [level=4]\n    - generic: '+s.split('\n').join('\n    - paragraph: ')+'\n    - heading "ChatGPT said:" [level=4]\n    - paragraph: '+permit.body).join('\n'),
   getByText:()=>({waitFor:async()=>{}})}};
 x.tab=tab;
 x.submit=chatPost({tabs:{new:async()=>{x.opens++;return tab}}});
 return x;
}
test('入力欄が隠れていても処理中と宛先の両方を確認できた場合だけ後回し',async()=>{
 const x=fixture(),url='https://chatgpt.com/c/00000000-0000-0000-0000-000000000002';
 const task={kind:'open',name:'試験先',source:'業務改善室',number:2,run:'run',url,body:'次 // 20261216-160000-A100B123'};
 const submit=chatPost({},x.tab);
 x.tab.playwright.getByRole('textbox',{}).waitFor=async()=>{throw Error('timeout')};
 for(const [busy,target,reason] of [[false,url,'transport'],[true,path(1),'wrong_target'],[true,url,'busy']]){
  x.url=target;x.busy=busy;
  const result=await submit.series({...task,token:reason});
  assert.equal(result.reason,reason);
  assert.equal(result.notExecuted===true,reason==='busy');
  assert.equal(x.calls,0);
 }
});
test('巡回で未入力を証明できるのは入力前まで。入力後の処理開始では再訪させない',async()=>{
 for(const when of ['before','after']){
  const x=fixture();x.history.push('直前の依頼');
  const task={kind:'open',token:'open',name:'検証先',source:'業務改善室',number:1,run:'run',
   url:'https://chatgpt.com/c/00000000-0000-0000-0000-000000000002',body:'次 // 20261216-160000-A100B123'};
  x.tab.goto=async url=>{x.url=url};
  assert.equal((await x.submit.series({...task,token:'bare',body:'次'})).reason,'invalid');
  assert.equal(x.opens,0);
  const opened=await x.submit.series(task);
  assert.equal(opened.type,'ready');
  if(when==='before')x.busy=true;
  else x.onFill=()=>{x.busy=true};
  const result=await x.submit.series({...task,kind:'send',baseline:opened.baseline,token:'send'});
  assert.equal(result.type,'error');
  assert.equal(result.reason,when==='before'?'busy':'draft');
  assert.equal(result.notExecuted===true,when==='before');
  assert.equal(x.draft,when==='before'?'':task.body);
  assert.equal(x.calls,0);
 }
});
test('送信待ちを呼出元から切り離し、待機後だけ一度投稿。既存投稿の本文も照合する',async()=>{
 const x=fixture();x.busy=true;x.history.push('以前の別件');
 const a=x.submit(permit);await x.waiting;
 assert.equal(a.state,'waiting');assert.equal(x.calls,0);
 assert.equal(x.submit(permit),a);
 assert.throws(()=>x.submit({...permit,key:'two'}),/busy/);
 assert.throws(()=>x.submit({...permit,body:'別の文'}),/conflict/);
 x.wake();assert.equal(await a.done,'posted');
 assert.deepEqual(a.events.map(r=>r[0]),['opening','waiting','ready','sending','posted']);
 assert.equal(await x.submit({...permit,key:'dupe'}).done,'already_visible');assert.equal(x.calls,1);
});
test('異なるプロジェクト、自己宛て、改行、権限欠落、送信先違い、下書き、再度処理中を保護',async()=>{
 const x=fixture();
 for(const bad of [{authorized:false},{url:path(1)},{source:path(1).replace('aaaa','bbbb')},{body:'a\nb'},{url:'http://example.invalid/'}])
  assert.throws(()=>x.submit({...permit,...bad}));
 assert.equal(x.opens,0);
 for(const [change,want] of [[{title:'別のスレ'},'wrong_target'],[{draft:'書きかけ'},'draft'],[{timeout:true,busy:true},'wait_stopped']]){
  const f=Object.assign(fixture(),change);assert.equal(await f.submit(permit).done,want);assert.equal(f.calls,0);
 }
 for(const edit of [f=>f.title='改称',f=>f.draft='変更',f=>f.busy=true]){
  const f=fixture();f.onFill=()=>edit(f);assert.equal(await f.submit(permit).done,'review_draft');assert.equal(f.calls,0);
 }
});
test('送信結果不明は再送せず、別のブラウザ担当でも逆方向に受信確認できる',async()=>{
 for(const mode of ['lost','noPost']){
  const x=fixture();x[mode]=true;
  assert.equal(await x.submit(permit).done,'uncertain');
  assert.equal(await x.submit(permit).done,'uncertain');assert.equal(x.calls,1);
 }
 const a=fixture(),b=fixture();
 assert.equal(await b.submit(permit).done,'posted');
 a.title='試験元';
 const response={...permit,key:'sample/2',source:permit.url,url:permit.source,title:a.title,body:'完了せり'};
 assert.equal(await a.submit(response).done,'posted');
 assert.deepEqual(b.history,[permit.body]);assert.deepEqual(a.history,[response.body]);
});

test('開いている宛先では再読み込みせず、別タブなら移動も書き込みもしない',async()=>{
 const x=fixture();
 x.url=path(3);
 x.tab.goto=()=>assert.fail('do not navigate an existing tab');
 const send=chatPost(null,x.tab);
 assert.equal(await send(permit).done,'wrong_target');
 assert.equal(x.calls,0);assert.equal(x.url,path(3));
 x.url=permit.url;
 const ticket=send({...permit,key:'confirmed/1'});
 assert.equal(await ticket.done,'posted');
 assert.equal(ticket.tab,x.tab);assert.equal(x.opens,0);assert.equal(x.calls,1);
});

test('一操作の上限を越える待機を分割し、解除時の一回だけ送る。期限・例外・遷移時は入力しない',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1000000});
 for(const mode of ['free','changed','busy','unknown','immediate']){
  const x=fixture(),slices=[];x.busy=true;
  x.onWait=({timeoutMs})=>{
   slices.push(timeoutMs);
   if(mode!=='immediate')t.mock.timers.tick(timeoutMs);
   if(mode==='changed')x.title='他部署';
   if(mode==='free'&&slices.length===3){x.busy=false;return}
   throw Error(mode==='unknown'?'closed':'Timeout exceeded');
  };
  const ticket=x.submit({...permit,waitMs:20000});
  assert.equal(await ticket.done,mode==='free'?'posted':mode==='changed'?'wrong_target':'wait_stopped');
  assert.deepEqual(slices,['free','busy'].includes(mode)?[8000,8000,4000]:[8000]);
  if(['unknown','immediate','busy'].includes(mode))assert.equal(ticket.reason,mode==='busy'?'deadline':'wait_error');
  assert.equal(x.calls,mode==='free'?1:0);assert.equal(x.draft,'');
 }
});
test('交代の一行は配達済みの提案と別途確認した宛先・許可・原文がそろうときだけ一度送る',async()=>{
 const x=fixture(),key='DEV-033/12',post={...permit,key:key+':handover-to-board'};
 delete post.authorized;delete post.title;
 const r={status:'delivered',key,post};
 for(const bad of [{authorized:false},{url:path(3)},{source:path(3)},{body:'別の文'}])
  assert.throws(()=>x.submit.handover(r,{...permit,...bad}));
 for(const bad of [{status:'existing'},{post:null},{key:'DEV-033/2'}])
  assert.throws(()=>x.submit.handover({...r,...bad},permit));
 assert.equal(x.opens,0);
 const first=x.submit.handover(r,permit);
 assert.equal(await first.done,'posted');assert.equal(x.submit.handover(r,permit),first);assert.equal(x.calls,1);
});
test('順次進行は古い「次」と区別し、応答消失後は履歴だけを照合する',async()=>{
 const x=fixture(),url='https://chatgpt.com/c/00000000-0000-0000-0000-000000000005';
 x.url=url;x.history.push('直前の指示','次');const submit=chatPost({},x.tab);
 const task={number:5,source:'業務改善室',name:'試験先',url,body:'次 // 20261215-170000-12AB34CD',run:'test',token:'one',kind:'open'};
 for(const bad of [{name:'ThreadDeck'},{source:'開発統括'},{body:'次'},{body:'次。'},{url:'https://example.invalid/'}])
  assert.equal((await submit.series({...task,...bad})).type,'error');
 const {baseline}=await submit.series(task);
 assert.equal(baseline.count,2);x.lost=true;
 const send={...task,token:'two',kind:'send',baseline};
 assert.equal((await submit.series(send)).type,'lost');
 assert.equal((await submit.series(send)).type,'error');
 const history={...task,token:'three',kind:'history',baseline};
 assert.equal((await chatPost({},x.tab).series(history)).type,'posted');
 x.history.push(task.body);assert.equal((await chatPost({},x.tab).series(history)).type,'error');
 x.history.splice(2,2);assert.equal((await chatPost({},x.tab).series(history)).type,'error');
 x.history.push('説明の'+task.body);assert.equal((await chatPost({},x.tab).series(history)).reason,'history');
 x.tab.playwright.domSnapshot=async()=>{throw Error('snapshot timeout')};
 assert.equal((await chatPost({},x.tab).series(history)).reason,'history');
 assert.equal(x.calls,1);
});

import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import step from './chat-step.cjs';
function split(t){
 const dir=mkdtempSync(join(tmpdir(),'chat-ui-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const key='DEV-033/12',operation='c'.repeat(64),who='担当',dst='取締役会';
 const p={...permit},post={source:p.source,url:p.url,body:p.body,key:key+':handover-to-board'};
 const plain=n=>path(n).replace(base,'https://chatgpt.com');
 const original='後継スレ　担当\n後継直通URL　'+plain(1);
 const delivery={status:'delivered',key,post,office:{status:'verified',operation},stamps:[[who,4],[dst,8]],original};
 const scope={owner:who,ownerId:'sample',revision:'a'.repeat(40),privateDir:dir,source:plain(1),acting:true,checked:true,
  resume:{who,current:false,reviewerUrl:plain(2),linkCheck:{reviewer:dst},expectedOffice:operation,frozen:false,unconfirmed:[],
   notice:{key,subject:'件名　通常交代届　担当',recipient:dst},noticeDigest:createHash('sha256').update(original).digest('hex')}};
 const input={scope,delivery,permit:p};
 const live={url:p.url.replace('/c/','-project/c/'),title:p.title,tab:'27',users:5,matches:0,complete:true,busy:false,enabled:true,draft:''};
 const run=(type,token,patch={})=>step({...input,event:{type,token,screen:{...live,...patch}}});
 const originalOpen=()=>step(input);
 const fill=()=>run('observed',originalOpen().token);
 const click=token=>run('filled',token,{sendEnabled:true,draft:p.body});
 return {run,open:originalOpen,fill,click,input,live};
}
test('分離実行、実際の本人欄が一件増えた後のみ確定。決定を再生しても二度目の送信は出さない',t=>{
 const x=split(t),a=x.open();
 assert.equal(a.action,'inspect');assert.equal(x.open().status,'stopped');
 const b=x.run('observed',a.token);assert.equal(b.action,'fill');
 assert.equal(x.run('observed',a.token).status,'stopped');
 const c=x.click(b.token);assert.equal(c.action,'click_once');
 assert.equal(x.click(b.token).status,'stopped');
 assert.equal(x.open().reason,'verify_only');
 for(const extra of [{users:5},{users:7},{lastUser:'他の入力'},{matches:2},{tab:'another'},{complete:false}]){
  const r=x.run('verify',c.token,{users:6,matches:1,lastUser:permit.body,...extra});
  assert.equal(r.status,'uncertain');assert.equal(r.retry,false);
 }
 assert.equal(x.run('verify',c.token,{users:6,matches:1,lastUser:permit.body}).status,'posted');
 assert.deepEqual(x.open(),{status:'posted',existing:true,retry:false});
 const bytes=readFileSync(join(x.input.scope.privateDir,'chat-steps','posts.sqlite'));
 for(const text of [permit.body,permit.url,permit.title,x.input.delivery.original])assert(!bytes.includes(Buffer.from(text)));
});
test('分離実行、誤宛先・下書き・既報・処理中・不完全な履歴からは入力しない',t=>{
 for(const change of [{title:'違う'},{url:path(3)},{url:permit.url.replace('a'.repeat(32),'e'.repeat(32))},
  {busy:true},{enabled:false},{draft:'保護する下書き'},{matches:1},{complete:false},{users:-1},{matches:null}]){
  const x=split(t),r=x.run('observed',x.open().token,change);
  assert.equal(r.status,change.matches===1?'already_visible':'stopped');assert(!r.action);
 }
});
test('分離実行、許可と配達、現行の宛先と交代記録を別々に照合',t=>{
 for(const change of [x=>x.permit.authorized=false,x=>x.delivery.post.url=path(3),x=>x.delivery.status='preview',
  x=>x.delivery=null,x=>x.delivery.stamps.pop(),x=>x.delivery.original='別文',x=>x.scope.resume.current=true,
  x=>x.scope.resume.expectedOffice='e'.repeat(64),x=>x.scope.resume.reviewerUrl=path(2),
  x=>x.scope.resume.notice.key='DEV-033/13',x=>x.scope.resume.frozen=true,x=>x.scope.checked=false]){
  const x=split(t);change(x.input);
  let r;try{r=x.open()}catch(e){assert.match(e.message,/invalid/);continue}assert.equal(r.status,'stopped');
 }
});
test('分離実行、入力後の変更、古いトークン、同じ宛先への並行操作は送信しない',t=>{
 for(const extra of [{tab:'28'},{users:6},{draft:'編集'},{sendEnabled:false},{busy:true},{matches:1}]){
  const x=split(t),f=x.fill();
  assert.equal(x.click('wrong').status,'stopped');
  const y=structuredClone(x.input);y.delivery=null;y.permit={...permit,body:'別件',purpose:'direct'};
  y.scope.resume.current=true;
  assert.equal(step(y).reason,'busy');
  assert(!x.run('filled',f.token,{draft:permit.body,sendEnabled:true,...extra}).action);
  assert.equal(x.click(f.token).status,extra.matches?'already_visible':'stopped');
 }
});
test('通常の明示許可と返信を区別し、交代届と巡回は汎用の送信許可で代用しない',t=>{
 for(const [body,purpose,allowed] of [['別件','direct',true],['次','direct',false],['次 // time','direct',false],['完了せり','direct',false],
   [permit.body,'direct',false],['担当スレ、新規着任いたします。更新願います。','direct',false]]){
  const x=split(t);delete x.input.delivery;Object.assign(x.input.permit,{body,purpose});x.input.scope.resume.current=true;
  assert.equal(x.open().action==='inspect',allowed);
 }
});
test('R16 は照合済みの初回案件以外の未確認状態を除外しない',t=>{
 for(const jobs of [['DEV-999'],['DEV-033','DEV-999'],['DEV-033']]){
  const x=split(t),s=x.input.scope,p=x.input.permit;
  s.resume.unconfirmed=jobs;
  assert.equal(step(x.input).reason,'registration');
  Object.assign(p,{policy:'R16',facts:{key:x.input.delivery.key}});
  assert.equal(step(x.input).reason,'directory_evidence');
  s.directoryChecked=true;
  assert.equal(step(x.input).action,jobs.includes('DEV-999')?undefined:'inspect');
 }
});
test('掲載前の定型依頼は照合済みの本人指定名のみ。入力と送信は各一回',t=>{
 const x=split(t),s=x.input.scope,p=x.input.permit;
 delete x.input.delivery;delete s.resume;
 s.founder=true;
 Object.assign(p,{key:'DEV-033/12:appointment-to-board',policy:'R16',direction:'appointment',purpose:'appointment',
  delivered:true,facts:{...boardPermit('handover').facts,owner:s.owner,key:'DEV-033/12'},body:directory.request(s.owner,true)});
 assert.equal(x.open().reason,'directory_evidence');
 s.directoryChecked=true;
 assert.equal(step({...x.input,permit:{...p,body:p.body.split('\n')[0]}}).reason,'founder');
 assert.throws(()=>step({...x.input,permit:{...p,body:'他'+p.body}}),/invalid/);
 const fill=x.fill(),c=x.click(fill.token);
 assert.equal(c.action,'click_once');assert(!x.click(fill.token).action);
 assert.equal(x.run('verify',c.token,{users:6,matches:1,lastUser:p.body}).status,'posted');
 assert.equal(x.open().existing,true);
});

// Use the real turn entry and SQLite step journal with a local, read-only
// stand-in for the host. No account, remote ledger or browser is accessed.
function predecessor(t){
 const dir=mkdtempSync(join(tmpdir(),'predecessor-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const direct=n=>path(n).replace(base,'https://chatgpt.com');
 const who='試験担当',project=base.split('/').at(-1),operation='1'.repeat(64),expectedOffice='2'.repeat(64);
 const binding={who,ownerId:'sample',url:direct(3),pending:true};
 const origin={kind:'manual',designatedOwner:who,conversationUrl:direct(1),
  succession:{project,ownerId:binding.ownerId,successor:'試験担当3',confirmedTitle:'試験担当3'}};
 const data={mode:'request',operation,expectedOffice,authorized:true,title:'試験担当2',historyClear:true};
 const checked={status:'checked',previous:'◯試験担当2',predecessor:direct(2),expectedOffice,
  pending:[{key:'DEV-055/17',operation,delivered:false,reason:'unproven'}]};
 const stamp='3'.repeat(64),revision='a'.repeat(40),calls=[];
 const resume={who,current:false,expectedOffice,frozen:false,unconfirmed:[],frozenJobs:[]};
 const sources=['module.exports=({tools,origin})=>tools.fake(origin)','','',''];
 const tools={
  fake:source=>({
   successorRecovery:async q=>{
    calls.push([q.mode,source.succession.expectedOffice]);
    assert.equal(q.stamp,stamp);
    if(q.mode==='finish'||q.mode==='resume'){
     assert.equal(source.succession.expectedOffice,expectedOffice);
     assert.equal(q.operation,operation);
     return {status:'verified',operation};
    }
    assert.equal(q.mode,'inspect');
    return structuredClone(checked);
   },
   inspectTurn:async()=>({inline:{status:'checked',resume}})
  }),
  exec_command:async({cmd})=>{
   let result;
   if(cmd.includes('turn-bundle.py'))result={revision,codeDir:dir,guides:{},sources};
   else{
    assert(cmd.includes('chat-step.cjs'));
    result=step(JSON.parse(cmd.split("\n")[1]));
   }
   return {exit_code:0,output:JSON.stringify(result)};
  }
 };
 const open=()=>openTurn({tools,repo:'test',revision,privateDir:dir,binding,origin});
 const screen={url:path(2),title:data.title,tab:'32',users:8,matches:0,complete:true,busy:false,enabled:true,draft:''};
 const post=async(permit,type,token,changes={})=>(await open()).postStep({permit,
  ...(type?{event:{type,token,screen:{...screen,...changes}}}:{})},[],stamp);
 return {open,post,screen,stamp,checked,data,origin,binding,calls,resume};
}
test('交代前の復旧は前任の現行URLと同じ未確定操作を再照合し、投稿を一度だけ許可',async t=>{
 const {open,post,stamp,data,checked,calls}=predecessor(t);
 const turn=await open();
 assert.deepEqual(await turn.successorRecovery({mode:'inspect'},stamp),checked);
 const {permit:p}=await turn.successorRecovery(data,stamp);
 assert.equal(p.url,path(2));assert.equal(p.source,path(1));assert.equal(p.title,data.title);
 assert.match(p.body,/^DEV-055\/17の未確定送信.*再送・予約解除・他の業務は行わず/);
 assert(!p.body.includes(data.operation));
 assert.throws(()=>fixture().submit(p),/verified predecessor/);
 const a=await post(p);assert.equal(a.action,'inspect');
 const b=await post(p,'observed',a.token);assert.equal(b.action,'fill');
 const clicked=await post(p,'filled',b.token,{draft:p.body,sendEnabled:true});
 assert.equal(clicked.action,'click_once');
 assert(!((await post(p,'filled',b.token,{draft:p.body,sendEnabled:true})).action));
 assert.deepEqual(calls,[['inspect',undefined],...Array(5).fill(['inspect',data.expectedOffice])]);
 checked.pending=[]; // The predecessor may finish before the UI is read back.
 assert.equal((await post(p,'verify',clicked.token,{users:9,matches:1,lastUser:p.body})).status,'posted');
 assert(!((await post(p)).action));
});
test('交代前の復旧依頼に自由文・別宛先・同名後継・配達済み・履歴不明・保護中の案件を流用しない',async t=>{
 const {open,post,stamp,data,checked,origin,resume}=predecessor(t);
 const turn=await open(),request=async change=>turn.successorRecovery({...data,...change},stamp);
 const {permit:p}=await request({});
 for(const patch of [{authorized:false},{historyClear:false},{operation:'b'.repeat(64)},{expectedOffice:null},
  {title:'他の担当'},{title:'試験担当2…'},{body:'別件'},{url:path(3)}])
  assert.equal((await request(patch)).status,'stopped');
 for(const patch of [{url:path(3)},{title:'他の担当'},{body:'別件'},{key:'別件'},{policy:'R16'},
  {purpose:'direct'},{facts:{...p.facts,mode:'finish',historyClear:false}}])
  assert.equal((await post({...p,...patch})).status,'stopped');
 resume.current=true;assert.equal((await post(p)).status,'stopped');resume.current=false;
 resume.frozenJobs=['DEV-055'];assert.equal((await post(p)).status,'stopped');resume.frozenJobs=[];
 const a=await post(p);assert.equal(a.action,'inspect');
 const [row]=checked.pending;
 for(const pending of [[],[row,row],[{...row,protected:true}],[{...row,reason:'protected'}],[{...row,delivered:true}]]){
  checked.pending=pending;
  assert.equal((await request({})).status,'stopped');
  assert(!(await post(p,'observed',a.token)).action);
 }
 checked.pending=[row];checked.previous='試験担当3';
 assert.equal((await request({title:'試験担当3'})).status,'stopped');
 origin.revoked=true;
 assert.equal((await (await open()).successorRecovery(data,stamp)).status,'stopped');
});
test('前任の採番確定は照合した着任版を別接続に固定し、旧接続の権限を変更しない',async t=>{
 const {open,stamp,data,origin,calls}=predecessor(t),turn=await open();
 const finish={mode:'finish',authorized:true,operation:data.operation,expectedOffice:data.expectedOffice};
 for(const patch of [{authorized:false},{expectedOffice:undefined},{operation:'bad'},{request:{}},{title:data.title}])
  assert.equal((await turn.successorRecovery({...finish,...patch},stamp)).status,'stopped');
 assert.equal((await turn.successorRecovery(finish,stamp)).status,'verified');
 await turn.successorRecovery({mode:'inspect'},stamp);
 assert.deepEqual(calls,[['finish',data.expectedOffice],['inspect',undefined]]);
 origin.succession.expectedOffice='b'.repeat(64);
 assert.equal((await (await open()).successorRecovery(finish,stamp)).status,'stopped');
});
test('後継の未達再開は操作IDと着任版だけを渡す。本文、宛先、番号の注入を拒否',async t=>{
 const {open,stamp,data,calls}=predecessor(t),turn=await open();
 const resume={mode:'resume',authorized:true,operation:data.operation,expectedOffice:data.expectedOffice};
 for(const patch of [{authorized:false},{expectedOffice:undefined},{operation:'bad'},{body:'差替'},{to:['試験']},{number:3}])
  assert.equal((await turn.successorRecovery({...resume,...patch},stamp)).status,'stopped');
 assert.equal((await turn.successorRecovery(resume,stamp)).status,'verified');
 assert.deepEqual(calls,[['resume',data.expectedOffice]]);
});

test('本人欄が3件のまま移動しても投稿を検出し、15秒の待機終了後も再照合する',async()=>{
 for(const delayed of [false,true]){
  const x=fixture(),url=path(3).replace(base,'https://chatgpt.com');
  x.url=url;x.history.push('次','次','次');
  const p=x.tab.playwright,render=p.domSnapshot,submit=chatPost({},x.tab);
  const task={source:'業務改善室',name:'試験先',number:1,url,body:'次 // 20261215-170000-ABCD3210',kind:'open',token:'a',run:'run'};
  let waited=false;
  p.domSnapshot=async()=>{
   if(x.history.length===4){
    if(delayed&&!waited)return (await render()).split('- heading "You said:"').slice(0,4).join('- heading "You said:"');
    x.history.shift();
   }
   return render();
  };
  p.getByText=(value,options)=>({waitFor:async o=>{
   waited=true;assert.equal(o.timeoutMs,15000);assert.equal(value,task.body);assert(options.exact);throw Error('timeout');
  }});
  const {baseline}=await submit.series(task);assert.equal(baseline.count,3);
  const r=await submit.series({...task,kind:'send',token:'b',baseline});
  assert.equal(r.type,'posted');assert.equal(r.body,task.body);assert.equal(r.matches,1);
  assert.equal(waited,delayed);assert.equal(x.history.length,3);assert.equal(x.calls,1);
  assert.equal((await submit.series({...task,token:'c'})).reason,'duplicate');
 }
});

function boardPermit(direction){
 const key='DEV-033/34',reply=direction==='response',source=permit.source,url=permit.url;
 const facts={key,owner:'担当',requester:'担当',title:permit.title,project:base.split('/').at(-1),
  source,url,historyClear:true,identityChecked:true,allowed:true};
 return {...permit,key:key+(reply?':board-response':':handover-to-board'),policy:'R16',direction,facts,
  ...(reply?{purpose:'response',published:true,body:directory.reply}:{body:directory.request(facts.owner)})};
}
test('R16 引継ぎの二行を一投稿で照合し、改変・重複・汎用の複数行を拒否する',async()=>{
 const x=fixture(),p=boardPermit('handover'),delivery={status:'delivered',key:p.facts.key,post:p};
 assert.throws(()=>x.submit({...permit,body:p.body}));
 assert.throws(()=>x.submit({...p,body:p.body+'追記'}));
 assert.throws(()=>x.submit({...p,body:p.body.replace('1回','2回')}));
 assert.equal(await x.submit.handover(delivery,p).done,'posted');
 assert.deepEqual(x.history,[p.body]);
 for(const previous of [p.body,p.body.split('\n')[0]]){
  const seen=fixture();seen.history.push(previous);
  assert.equal(await seen.submit.handover(delivery,p).done,'already_visible');
  assert.equal(seen.calls,0);
 }
});
test('R16 更新完了せりは5分超・非表示・入力後の再ロックを越えて一度だけ投稿',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1000000});
 const x=fixture(),p=boardPermit('response');
 let checks=0,waits=0,fills=0;
 x.hidden=true;x.busy=true;
 x.onWait=({timeoutMs})=>{
  waits++;t.mock.timers.tick(timeoutMs);
  if(waits<=40)throw Error('Timeout exceeded');
  x.busy=false;
 };
 x.onFill=()=>{fills++;x.busy=true};
 const options={recheck:async()=>{checks++;return true}};
 const ticket=x.submit(p,options);
 assert.equal(await ticket.done,'posted');
 assert.equal(waits,42);assert.equal(fills,1);assert.equal(checks,2);
 assert.equal(x.submit(p,options),ticket);assert.deepEqual(x.history,['更新完了せり']);
});
test('R16 待機中の旧・新の返信、転送先変更、取消、既存下書き、失効を保護する',async()=>{
 for(const [mode,want] of [['旧','already_visible'],['既報','already_visible'],['移動','wrong_target'],
  ['取消','cancelled'],['下書き','draft'],['失効','review']]){
  const x=fixture(),p=boardPermit('response');
  x.busy=true;
  const ticket=x.submit(p,{recheck:async()=>mode!=='失効'});
  await x.waiting;
  if(mode==='旧'||mode==='既報')x.history.push(mode==='旧'?'完了せり':p.body);
  if(mode==='移動')x.url=path(3);
  if(mode==='取消')ticket.cancel();
  if(mode==='下書き')x.draft='編集中';
  x.wake();
  assert.equal(await ticket.done,want);assert.equal(x.calls,0);
 }
});

function responseSession(t){
 const x=split(t);
 delete x.input.delivery;
 const p=boardPermit('response');
 x.input.permit=p;
 const s=x.input.scope;
 Object.assign(s,{owner:'取締役会',directoryChecked:true,acting:false});
 Object.assign(s.resume,{who:s.owner,current:true});
 const screen={...x.live,legacyVisible:false,busy:false,enabled:true,draft:''};
 return {p,open:x.open,observe:(event,extra)=>x.run(event.nextEvent||'observed',event.token,{...screen,...extra})};
}
test('R16 分離画面で待機・再接続・再ロック中も入力と送信は各1回',t=>{
 t.mock.timers.enable({apis:['Date'],now:1000000});
 const {open,observe,p}=responseSession(t);
 const a=open();
 const b=observe(a,{busy:true,visible:false,draft:null,enabled:false});
 assert.equal(b.action,'wait');assert.equal(b.nextEvent,'observed');
 t.mock.timers.tick(900000);
 const resumed=open();
 assert.equal(resumed.action,'wait');assert.notEqual(resumed.token,b.token);
 assert.equal(observe(b).status,'stopped');
 const c=observe(resumed,{enabled:false});
 assert.equal(c.action,'wait');
 const fill=observe(c);
 assert.equal(fill.action,'fill');
 const wait=observe({...fill,nextEvent:'filled'},{draft:p.body,sendEnabled:false});
 assert.equal(wait.action,'wait');assert.equal(wait.nextEvent,'filled');
 const click=observe(wait,{draft:p.body,sendEnabled:true});
 assert.equal(click.action,'click_once');
 assert.equal(open().reason,'verify_only');
 assert.equal(observe(wait,{draft:p.body,sendEnabled:true}).status,'stopped');
 assert.equal(observe({...click,nextEvent:'verify'},{users:6,matches:1,lastUser:p.body}).status,'posted');
});
test('R16 分離画面の待機後も別宛先・操作不明・旧返信・下書きを保護する',t=>{
 for(const [extra,want] of [[{url:path(3)},'stopped'],[{legacyVisible:true},'already_visible'],
     [{legacyVisible:undefined},'stopped'],[{draft:'下書き'},'stopped'],[{matches:1},'already_visible']]){
  const {open,observe}=responseSession(t);
  const wait=observe(open(),{busy:true});
  assert.equal(observe(wait,extra).status,want);
 }
});
