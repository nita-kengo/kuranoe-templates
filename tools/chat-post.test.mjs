import test from 'node:test';
import assert from 'node:assert/strict';
import chatPost from './chat-post.cjs';
const base='https://chatgpt.com/g/g-p-'+'a'.repeat(32);
const path=n=>base+'/c/00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const permit={key:'sample/1',body:'担当スレ、引継いたします。更新願います。',source:path(1),url:path(2),title:'試験先',authorized:true};
function fixture(){
 let wake,started;
 const waiting=new Promise(r=>started=r);
 const pending=new Promise(r=>wake=r);
 const x={waiting,wake,history:[],calls:0,opens:0,busy:false,draft:'',title:permit.title};
 const box={waitFor:async()=>{},innerText:async()=>x.draft,fill:async text=>{x.draft=text;x.onFill?.()},isEnabled:async()=>true};
 const stop={isVisible:async()=>x.busy,waitFor:async opts=>{started();if(x.onWait)return x.onWait(opts);if(x.timeout)throw Error();await pending;x.busy=false}};
 const send={waitFor:async()=>{},isEnabled:async()=>true,click:async()=>{
  assert(!x.busy);x.calls++;
  if(!x.noPost)x.history.push(x.draft);
  x.draft='';
  if(x.lost)throw Error('response lost');
 }};
 const tab={url:async()=>x.url,title:async()=>x.title,goto:async url=>{x.url=url.replace('/c/','-example/c/')},
  playwright:{getByRole:(role,{name})=>role==='textbox'?box:name==='Stop'?stop:send,
   domSnapshot:async()=>x.history.map(s=>'- heading "You said:" [level=4]\n    - generic: '+s+'\n    - heading "ChatGPT said:" [level=4]\n    - paragraph: '+permit.body).join('\n'),
   getByText:()=>({waitFor:async()=>{}})}};
 x.tab=tab;
 x.submit=chatPost({tabs:{new:async()=>{x.opens++;return tab}}});
 return x;
}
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
 const task={number:5,source:'業務改善室',name:'ThreadDeck',url,body:'次',run:'test',token:'one',kind:'open'};
 for(const bad of [{source:'開発統括'},{body:'次。'},{url:'https://example.invalid/'}])
  assert.equal((await submit.series({...task,...bad})).type,'error');
 const {baseline}=await submit.series(task);
 assert.equal(baseline.count,2);x.lost=true;
 const send={...task,token:'two',kind:'send',baseline};
 assert.equal((await submit.series(send)).type,'lost');
 assert.equal((await submit.series(send)).type,'error');
 const history={...task,token:'three',kind:'history',baseline};
 assert.equal((await chatPost({},x.tab).series(history)).type,'posted');
 x.history.push('次');assert.equal((await chatPost({},x.tab).series(history)).type,'error');
 x.history.splice(2,2);assert.equal((await chatPost({},x.tab).series(history)).type,'error');
 x.history.push('説明の次');assert.equal((await chatPost({},x.tab).series(history)).type,'error');
 assert.equal(x.calls,1);
});
