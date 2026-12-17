import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {saveOne,step,identify,excludeTasks} from './series.mjs';
import entry from './turn-call.cjs';
import chatPost from './chat-post.cjs';
const who='業務改善室';
const link=n=>'https://chatgpt.com/c/00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const name=i=>'試験'+i;
function list(n){
 const rows=Array.from({length:n},(_,i)=>[name(i+1),n-i]);
 return {report:{checked:'2026-12-15T00:00:00.000Z',priority:[],counts:rows,total:{deliveries:n*(n+1)/2}},
  links:new Map(rows.map(([key],i)=>[key,link(i+1)]))};
}
function fixture(t){
 const privateDir=mkdtempSync(join(tmpdir(),'series-'));
 t.after(()=>rmSync(privateDir,{force:true,recursive:true}));
 const binding={who,ownerId:'office',url:link(99),pins:{org:'org',idx:'idx'}};
 const origin={kind:'manual',designatedOwner:who,conversationUrl:binding.url};
 const revision='a'.repeat(40),s={...binding,source:origin,revision,privateDir};
 let now=Date.UTC(2026,11,15),tick=10;
 const advance=(ms,elapsed=ms)=>{now+=ms;tick+=elapsed};
 const call=event=>step(s,event,()=>[now,tick]);
 const cache=new Map(),store=(k,v)=>cache.set(k,structuredClone(v)),load=k=>structuredClone(cache.get(k));
 const turn={begin:async()=>({version:'1',proof:()=>({cursor:'ok',closed:false}),
  view:{status:'checked',pending:0,letters:[],command:'series'}}),
  seriesStart:()=>call({type:'start'}),seriesStep:call};
 const make=()=>entry({open:async()=>turn,store,load,revision});
 return {s,call,advance,time:()=>now,make,settings:{binding,origin,privateDir}};
}
// Re-create an older, correctly checksummed executor checkpoint in the
// isolated fixture. Never read a real roster or progress database.
function checkpoint(x,key,edit){
 const scope=identify(x.s),db=new DatabaseSync(join(x.s.privateDir,'series',scope,'progress.sqlite'));
 try{
  const row=JSON.parse(db.prepare('SELECT data FROM saved WHERE k=?').get(key).data);
  if(edit){
   edit(row);
   const data=JSON.stringify(row);
   db.prepare('UPDATE saved SET data=?,digest=? WHERE k=?')
    .run(data,createHash('sha256').update(scope+key+data).digest('hex'),key);
  }
  return row;
 }finally{db.close()}
}
function browserMock(x){
 const clicks=[],visits=[],threads=new Map(),busy=new Set(),disabled=new Set(),fills=[];
 const connect=()=>chatPost({tabs:{new:async()=>{
  let url,body='';
  const box={waitFor:async()=>{},fill:async v=>{fills.push(url);body=v},innerText:async()=>body,isEnabled:async()=>!disabled.has(url)};
  const send={waitFor:async()=>{},isEnabled:async()=>true,click:async()=>{
   clicks.push([url,x.time(),body]);threads.get(url).push(body);body='';
  }};
  return {goto:async u=>{url=u;visits.push(u);if(!threads.has(u))threads.set(u,['最初','次'])},
   url:async()=>url,playwright:{getByRole:(role,o)=>role==='textbox'?box:o.name==='Stop'?{isVisible:async()=>busy.has(url)}:send,
    domSnapshot:async()=>threads.get(url).map(v=>'- heading "You said:" [level=4]\n - generic: '+v+'\n - heading "ChatGPT said:" [level=4]\n - paragraph: 次').join('\n')}};
 }}});
 return {clicks,visits,connect,busy,disabled,fills};
}
test('処理中の宛先は入力せず次へ。残りの送信後に元の番号順でもう一度だけ確認',async t=>{
 const x=fixture(t),k=x.make(),b=browserMock(x),client=b.connect();
 saveOne(x.s,list(4));await k.begin('順次進行',x.settings);
 const opens=[],waits=[],bodies=new Map();
 const result=await k.driveSeries({
  sleep:async ms=>{waits.push(ms);x.advance(ms)},reconnect:async()=>assert.fail('unexpected reset'),
  perform:async task=>{
   assert.equal(task.name,name(task.number));assert.equal(task.url,link(task.number));
   if(!bodies.has(task.number))bodies.set(task.number,task.body);
   assert.equal(task.body,bodies.get(task.number));
   if(task.kind==='open'){
    assert(opens.length<8);opens.push(task.number);
    if(opens.length===1){b.busy.add(link(1));b.busy.add(link(4))}
    if(opens.length===5){b.busy.delete(link(1));b.busy.delete(link(4))}
   }
   if(task.kind==='send'&&task.number===2)b.busy.add(task.url);
   return client.series(task);
  }
 });
 assert.deepEqual(opens,[1,2,3,4,1,2,4]);
 assert.deepEqual(b.fills,[link(3),link(1),link(4)]);
 assert.deepEqual(b.clicks.map(c=>c[0]),b.fills);
 assert.deepEqual(waits,[600000,600000]);
 assert.equal(result.status,'completed');assert.equal(result.total,4);assert.equal(result.remaining,1);
 assert.deepEqual(result.sent.map(r=>r.name),[name(3),name(1),name(4)]);
 assert.deepEqual(result.deferred.map(r=>r.name),[name(2)]);
 assert.equal(result.deferred[0].number,2);
 assert.deepEqual(result.unconfirmed,[]);assert.equal(result.uncertain,false);
 assert.deepEqual(x.make().read('series'),result);
 assert.equal(x.call({type:'start'}).status,'need_list');
});
test('停止ボタンのない入力欄の無効化を処理中と誤認しない',async t=>{
 const x=fixture(t),k=x.make(),b=browserMock(x),client=b.connect();
 saveOne(x.s,list(2));await k.begin('順次進行',x.settings);
 b.disabled.add(link(1));
 const result=await k.driveSeries({perform:q=>client.series(q),reconnect:async()=>assert.fail(),sleep:async()=>assert.fail()});
 assert.equal(result.status,'stopped');assert.equal(result.remaining,2);
 assert.deepEqual(b.visits,[link(1)]);assert.deepEqual(b.fills,[]);assert.deepEqual(b.clicks,[]);
});
test('全員処理中でも二巡で終了し、送信なし・未確認なし・全員未送信のまま報告',t=>{
 const x=fixture(t);saveOne(x.s,list(3));const {run}=x.call({type:'start'});
 let out=x.call({type:'next',run});
 for(const number of [1,2,3,1,2,3]){
  assert.equal(out.task.kind,'open');assert.equal(out.task.number,number);
  out=x.call({type:'error',reason:'busy',token:out.task.token,run});
 }
 assert.equal(out.status,'completed');assert.equal(out.remaining,3);
 assert.deepEqual(out.deferred.map(r=>r.name),[1,2,3].map(name));
 assert.deepEqual(out.sent,[]);assert.deepEqual(out.unconfirmed,[]);
 assert.deepEqual(x.call({type:'next',run}),out);
});
test('後回しと送信未確認を別に保存し、再接続後も元の順序と10分間隔を維持',async t=>{
 const x=fixture(t);saveOne(x.s,list(3));await x.make().begin('順次進行',x.settings);
 // Each step reconnects to the same saved run, even after the list changes.
 const run=event=>x.make().series(event);
 const first=(await run()).task;
 const busy={type:'error',reason:'busy',token:first.token};
 const second=(await run(busy)).task;
 assert.equal(second.number,2);assert.equal((await run(busy)).status,'stale');
 saveOne(x.s,list(0));
 const baseline={count:2,digest:'d'.repeat(16)};
 const send=(await run({type:'ready',token:second.token,baseline})).task;
 const history=(await run({type:'lost',token:send.token})).task;
 assert.equal(history.kind,'history');assert.equal(history.body,send.body);
 assert.equal((await run({type:'error',reason:'history',token:history.token})).ms,600000);
 x.advance(599999);assert.equal((await run()).ms,1);x.advance(1);
 const third=(await run()).task;
 assert.equal(third.number,3);
 const post=(await run({type:'ready',token:third.token,baseline})).task;
 assert.equal((await run({type:'posted',token:post.token,before:baseline.digest,body:post.body,matches:1})).ms,600000);
 x.advance(600000);
 const retry=(await run()).task;
 assert.equal(retry.number,1);assert.equal(retry.kind,'open');assert.notEqual(retry.token,first.token);
 assert.equal(retry.body,first.body);
 const reopened=(await run({type:'reset',token:retry.token})).task;
 assert.equal(reopened.number,1);
 const out=await run({type:'error',reason:'busy',token:reopened.token});
 assert.equal(out.status,'completed');assert.equal(out.remaining,1);
 assert.deepEqual(out.sent.map(r=>r.name),[name(3)]);
 assert.deepEqual(out.unconfirmed.map(r=>r.name),[name(2)]);
 assert.deepEqual(out.deferred.map(r=>r.name),[name(1)]);
});
test('処理中以外の失敗と送信可否の不明な応答を後回しにしない',t=>{
 for(const reason of ['wrong_target','draft','history','duplicate','transport','failed']){
  const x=fixture(t);saveOne(x.s,list(2));const {run}=x.call({type:'start'});
  const first=x.call({type:'next',run}).task;
  const out=x.call({type:'error',reason,notExecuted:true,token:first.token,run});
  assert.equal(out.status,'stopped');assert.equal(out.remaining,2);
  assert.equal(out.sent.length,0);assert.equal(out.deferred.length,0);
 }
 for(const phase of ['send','history']){
  const x=fixture(t);saveOne(x.s,list(2));const {run}=x.call({type:'start'});
  const first=x.call({type:'next',run}).task;
  const baseline={count:1,digest:'c'.repeat(16)};
  const send=x.call({type:'ready',token:first.token,baseline,run}).task;
  const task=phase==='send'?send:x.call({type:'uncertain',token:send.token,run}).task;
  const result=x.call({type:'error',reason:'busy',token:task.token,run,notExecuted:phase==='history'});
  if(phase==='send'){
   assert.equal(result.task.kind,'history');assert.equal(result.task.number,1);
   assert.equal(result.task.body,send.body);
  }else{
   assert.equal(result.status,'wait');assert.equal(result.ms,600000);
  }
  const report=x.call({type:'report',run});
  assert.equal(report.sent.length,0);assert.equal(report.deferred.length,0);
  if(result.status==='wait')assert.equal(report.unconfirmed[0].name,name(1));
 }
});
test('25スレの4件送信後、5番の試験先の操作前リセット。ブラウザ外の順序と最終時刻で全件再開',async t=>{
 const x=fixture(t),b=browserMock(x);saveOne(x.s,list(25));
 const k=x.make(),start=await k.begin('順次進行。',x.settings);
 assert.equal(start.series.total,25);assert.equal(start.series.source,'saved');
 let client=b.connect(),resets=0,waited=0;
 const result=await x.make().driveSeries({
  sleep:async ms=>{assert.equal(ms,600000);x.advance(ms);waited++},
  reconnect:async()=>{client=b.connect();resets++},
  perform:async task=>{
   if(task.number===5&&resets===0){
    assert.equal(b.clicks.length,4);assert.equal(task.name,name(5));assert.equal(task.kind,'open');
    assert(!b.visits.includes(link(5)));
    const state=await x.make().series({type:'report'});
    assert.equal(state.remaining,21);assert.equal(state.resume.number,5);
    assert.equal(state.sent[3].at,'2026-12-15 09:30:00 JST');
    saveOne(x.s,list(1)); // no reordering or recount of the active queue
    throw Object.assign(Error('idle reset before evaluation'),{code:'BROWSER_RESET',notExecuted:true});
   }
   return client.series(task);
  }
 });
 assert.equal(resets,1);assert.equal(waited,24);assert.equal(result.status,'completed');
 assert.equal(result.sent.length,25);assert.equal(result.remaining,0);assert.equal(result.resume,null);
 assert.equal(result.sent[4].name,name(5));assert.equal(result.sent[4].at,'2026-12-15 09:40:00 JST');
 assert.deepEqual(b.clicks.map(x=>x[0]),Array.from({length:25},(_,i)=>link(i+1)));
 assert(b.clicks.every(([,when,text],i)=>/^次 \/\/ 20261215-\d{6}-[A-F0-9]{8}$/.test(text)&&(!i||when-b.clicks[i-1][1]>=600000)));
 assert.equal(new Set(b.clicks.map(r=>r[2])).size,25);
 assert.deepEqual(x.make().read('series'),result);
});
test('送信直後リセットは履歴を確認し、機械的に再送しない。未確認は分離し明示的な失敗で停止',async t=>{
 for(const mode of ['confirmed','missing','error','lost']){
  const x=fixture(t),b=browserMock(x);saveOne(x.s,list(3));const k=x.make();
  await k.begin('順次進行',x.settings);let client=b.connect(),restored=0;
  const out=await k.driveSeries({sleep:async n=>x.advance(n),reconnect:async()=>{restored++;client=b.connect()},
   perform:async task=>{
    if(task.kind==='send'&&task.number===1){
     if(mode==='error')return {type:'error',reason:'failed'};
     if(mode!=='missing')await client.series(task);
     if(mode==='lost')return {type:'lost'};
     throw Object.assign(Error('reset'),{code:'BROWSER_RESET'});
    }
    return client.series(task);
   }});
  assert.equal(out.status,mode==='error'?'stopped':'completed');
  if(mode==='confirmed'){assert.equal(restored,1);assert.equal(b.clicks.length,3);assert.equal(out.sent[0].time,'履歴確認時刻')}
  if(mode==='missing'){
   assert(out.uncertain);assert.equal(out.resume,null);assert.equal(out.remaining,0);assert.equal(out.sent.length,2);
   assert.equal(out.unconfirmed.length,1);assert.equal(out.unconfirmed[0].name,name(1));
   assert.deepEqual(b.clicks.map(a=>a[0]),[link(2),link(3)]);assert.equal(b.clicks[0][1],Date.UTC(2026,11,15,0,10));
   assert.equal(x.call({type:'start'}).status,'blocked');
  }
  if(mode==='lost'){assert.equal(out.reason,null);assert(!out.uncertain);assert.equal(out.sent[0].time,'履歴確認時刻');assert.equal(b.clicks.length,3)}
  if(mode==='error'){assert.equal(out.reason,'送信失敗');assert.equal(b.clicks.length,0)}
 }
});
test('同数は表示順、ゼロを除く。異なる発言元・欠損・開始重複・時計補正・旧応答を保護',t=>{
 const x=fixture(t),v=list(4);
 assert.throws(()=>step({...x.s,who:'開発統括'},{type:'start'}));
 assert.throws(()=>step({...x.s,source:{...x.s.source,kind:'scheduled'}},{type:'start'}));
 assert.equal(x.call({type:'start'}).status,'need_list');
 v.report.total=null;saveOne(x.s,v);assert.equal(x.call({type:'start',fetched:true}).status,'unavailable');
 v.report.total={deliveries:7};v.report.counts=[[name(1),2],[name(2),0],[name(3),3],[name(4),2]];
 v.report.priority=[{name:name(4)}];saveOne(x.s,v);
 const {run,total}=x.call({type:'start'});assert.equal(total,3);
 assert.equal(x.call({type:'start'}).status,'blocked');
 const next=()=>x.call({type:'next',run});
 const a=next();assert.equal(a.task.name,name(3));assert.equal(next().status,'pending');
 const baseline={count:3,digest:'b'.repeat(16)};
 const ready={type:'ready',token:a.task.token,baseline,run};
 const send=x.call(ready);assert.equal(x.call(ready).status,'stale');
 assert.equal(x.call({type:'posted',token:send.task.token,before:baseline.digest,body:send.task.body,matches:1,run}).ms,600000);
 x.advance(700000,599999);assert.equal(next().ms,1);
 x.advance(1);assert.equal(next().task.name,name(4));
});
test('0件は正常終了、重複・直通先不明は未送信で停止',t=>{
 const x=fixture(t);saveOne(x.s,list(0));assert.equal(x.call({type:'start'}).status,'completed');
 const v=list(2);v.links.set(name(2),link(1));saveOne(x.s,v);
 assert.equal(x.call({type:'start'}).reason,'直通先の重複');
 v.links.delete(name(1));saveOne(x.s,v);
 const {run}=x.call({type:'start'});assert.equal(x.call({type:'next',run}).reason,'直通先未確認');
});
test('待機中のリセットは残時間だけ待つ。通常の待機エラーは送信を停止',async t=>{
 for(const reset of [true,false]){
  const x=fixture(t),b=browserMock(x),k=x.make();saveOne(x.s,list(2));
  await k.begin('順次進行',x.settings);let client=b.connect(),times=0;
  const result=await k.driveSeries({perform:q=>client.series(q),reconnect:async()=>client=b.connect(),sleep:async ms=>{
   if(!times++){x.advance(250000);throw Object.assign(Error('wait'),{code:reset?'BROWSER_RESET':'OTHER'})}
   assert.equal(ms,350000);x.advance(ms);
  }});
  assert.equal(result.status,reset?'completed':'stopped');assert.equal(result.sent.length,reset?2:1);
  if(reset)assert.equal(b.clicks[1][1]-b.clicks[0][1],600000);
 }
});

test('確認待ちから履歴へ同じ全文を引き継ぐ。宛先や証跡が異なると成功にしない',t=>{
 for(const mode of ['confirmed','wrong_target','wrong_body','missing']){
  const x=fixture(t);saveOne(x.s,list(2));const {run}=x.call({type:'start'});
  const open=x.call({type:'next',run}).task,baseline={count:3,digest:'a'.repeat(16)};
  const send=x.call({type:'ready',baseline,run,token:open.token}).task;
  const h=x.call({type:'uncertain',token:send.token,run}).task;
  assert.equal(h.kind,'history');assert.equal(h.body,open.body);assert.equal(h.body,send.body);
  const event=mode==='wrong_target'?{type:'error',reason:mode}:mode==='missing'?{type:'error',reason:'history'}:
   {type:'posted',body:mode==='confirmed'?h.body:'次',matches:1,before:baseline.digest};
  const a=x.call({...event,token:h.token,run});
  if(mode.startsWith('wrong')){assert.equal(a.status,'stopped');assert.equal(a.sent.length,0);continue}
  assert.equal(a.ms,600000);
  const r=x.call({type:'report',run});
  assert.equal(r.remaining,1);assert.equal(r.reason,null);assert.equal(r.uncertain,mode==='missing');
  assert.equal((mode==='missing'?r.unconfirmed:r.sent)[0].body,h.body);
  x.advance(599999);assert.equal(x.call({type:'next',run}).ms,1);
  x.advance(1);assert.equal(x.call({type:'next',run}).task.number,2);
 }
});

test('廃止前に保存した一覧からもThreadDeckを除外し、残りの順番と待機を保持',async t=>{
 const x=fixture(t),v=list(3),b=browserMock(x),k=x.make();
 v.report.counts[0][0]='ThreadDeck';v.links.set('ThreadDeck',link(1));
 saveOne(x.s,v);
 const start=await k.begin('順次進行',x.settings);assert.equal(start.series.total,2);
 const client=b.connect();
 const out=await k.driveSeries({perform:q=>client.series(q),reconnect:async()=>assert.fail('unexpected reconnect'),sleep:async ms=>x.advance(ms)});
 assert.equal(out.status,'completed');assert.equal(out.remaining,0);
 assert.deepEqual(b.visits,[link(2),link(3)]);assert.equal(b.clicks[1][1]-b.clicks[0][1],600000);
});
test('未受領便と未移行を合わせて一度ずつ、同数は一覧順。自部署・廃止・凍結・準備済みの0便は除外',t=>{
 const x=fixture(t),v=list(5);
 v.report.counts=[[name(1),1],[name(2),3],[name(3),0],[name(4),0],[name(5),0],[who,5],['ThreadDeck',0],['凍結',2]];
 v.report.total.deliveries=11;
 v.report.priority=[{name:name(4)}];
 v.links.set(who,x.s.url);
 v.report.senderPreparation={activeCount:6,readyCount:2,remaining:[name(2),name(3),name(4),who]};
 assert.equal(saveOne(x.s,v,[{name:'凍結',frozen:true}]).complete,true);
 assert.equal(x.call({type:'start'}).status,'need_list');
 const {run,total}=x.call({type:'start',fetched:true});
 assert.equal(total,4);
 const baseline={count:1,digest:'d'.repeat(16)};
 const order=[name(2),name(1),name(4),name(3)];
 for(const [i,n] of order.entries()){
  const open=x.call({type:'next',run}).task;
  assert.equal(open.name,n);
  if(i===0){
   saveOne(x.s,list(0));
   assert.equal(x.call({type:'start',refresh:true}).status,'blocked');
  }
  const send=x.call({type:'ready',run,token:open.token,baseline}).task;
  const out=x.call({type:'posted',run,token:send.token,body:send.body,matches:1,before:baseline.digest});
  if(i===order.length-1)assert.deepEqual(out.sent.map(r=>r.name),order);
  else{assert.equal(out.ms,600000);x.advance(600000)}
 }
 assert.equal(x.call({type:'start',refresh:true}).status,'need_list');
});
test('旧一覧は一度だけ取り直す。移行状況未確認・矛盾・自スレのURLは投稿しない',t=>{
 const x=fixture(t),v=list(1);
 saveOne(x.s,v);
 checkpoint(x,'one',one=>{
  delete one.schema;
  one.rows=one.rows.map(({name,count,url,index})=>({name,count,url,index}));
 });
 assert.equal(x.call({type:'start'}).status,'need_list');
 assert.equal(x.call({type:'start',fetched:true}).status,'unavailable');
 for(const bad of [null,{activeCount:1,readyCount:0,remaining:['不明']},{activeCount:2,readyCount:0,remaining:[name(1),name(1)]}]){
  v.report.senderPreparation=bad;
  assert.equal(saveOne(x.s,v).complete,false);
  assert.equal(x.call({type:'start',fetched:true}).status,'unavailable');
 }
 v.report.senderPreparation={activeCount:1,readyCount:1,remaining:[]};
 v.links.set(name(1),x.s.url);
 saveOne(x.s,v);
 assert.equal(x.call({type:'start',refresh:true}).status,'need_list');
 assert.equal(x.call({type:'start',fetched:true}).reason,'直通先の重複');
});

const formerMonitor='システム障害・利用制限監視室';
const registry=(n,...previous)=>({schema:1,tasks:[{taskId:'fixture-task',owner:'試験担当',ownerId:'test-office',
 notificationId:link(n).split('/').pop(),previousNotificationIds:previous.map(i=>link(i).split('/').pop())}]});
test('通知先の登録変更で新旧IDを保存一覧・開始直前・復旧後の投稿から除く',t=>{
 const x=fixture(t),r=registry(1,2);
 assert.throws(()=>excludeTasks(x.s,[],registry(99)),/業務改善室専用/);
 assert.throws(()=>saveOne(x.s,list(1),[],registry(99)),/業務改善室専用/);
 assert.equal(saveOne(x.s,list(4),[],r).count,2);
 saveOne(x.s,list(4));
 excludeTasks(x.s,[],r);
 const data=checkpoint(x,'excluded');
 assert.equal(data.length,2);assert(data.every(h=>/^[0-9a-f]{64}$/.test(h)));
 const {run,total}=x.call({type:'start'});assert.equal(total,2);
 const open=x.call({run,type:'next'}).task;
 assert.equal(open.url,link(3));
 excludeTasks(x.s,[],registry(3,1,2));
 const next=x.call({run,type:'ready',token:open.token,baseline:{count:1,digest:'c'.repeat(16)}}).task;
 assert.equal(next.kind,'open');assert.equal(next.url,link(4));assert.equal(next.number,2);
});
test('付属スレは開始元にもならず、優先順・正数・未移行・別表示名を含め保存一覧から外す',async t=>{
 const x=fixture(t),v=list(6),k=x.make(),browser=browserMock(x),client=browser.connect();
 assert.throws(()=>identify({...x.s,source:{...x.s.source,generated:true}}),/業務改善室専用/);
 assert.throws(()=>identify({...x.s,automatic:true}),/業務改善室専用/);
 v.report.counts=[[formerMonitor,8],[name(2),5],[name(3),0],[name(4),4],[name(5),1],[name(6),1]];
 v.report.total.deliveries=19;
 v.report.priority=[{name:formerMonitor},{name:name(6)},{name:name(4),kind:'scheduled'}];
 v.links.set(formerMonitor,link(1));
 v.report.senderPreparation={activeCount:6,readyCount:3,remaining:[formerMonitor,name(2),name(3)]};
 const departments=[{name:name(2),automatic:true},{name:name(3),generated:true},
  {name:'別名の付属スレ',url:link(5),kind:'scheduled'}];
 assert.deepEqual(saveOne(x.s,v,departments),{at:v.report.checked,complete:true,count:1});
 assert.deepEqual(checkpoint(x,'one').rows.map(r=>[r.name,r.needsStage]),[[name(6),false]]);
 const start=await k.begin('順次進行',x.settings);assert.equal(start.series.total,1);
 const result=await k.driveSeries({perform:q=>client.series(q),sleep:async()=>assert.fail(),reconnect:async()=>assert.fail()});
 assert.equal(result.status,'completed');assert.deepEqual(browser.visits,[link(6)]);assert.deepEqual(browser.fills,[link(6)]);
});
test('旧キャッシュに残った監視室と自動生成行を移行判定・初回巡回で除外する',t=>{
 const x=fixture(t);saveOne(x.s,list(4));
 checkpoint(x,'one',v=>{
  v.rows[0].name=formerMonitor;
  Object.assign(v.rows[1],{kind:'scheduled',count:0,needsStage:true});
  v.rows[2].generated=true;
 });
 const begin=x.call({type:'start'});
 assert.equal(begin.total,1);assert.equal(begin.resume.name,name(4));
 const first=x.call({type:'next',run:begin.run});
 assert.equal(first.task.url,link(4));
});
test('付属スレとその別名だけの旧一覧はブラウザを使わず完了する',t=>{
 const x=fixture(t);saveOne(x.s,list(3));
 checkpoint(x,'one',v=>{
  v.rows[0].generated=true;
  v.rows[1].url=v.rows[0].url;
  Object.assign(v.rows[2],{name:formerMonitor,needsStage:true,url:null});
 });
 const begin=x.call({type:'start'});
 assert.equal(begin.status,'completed');assert.equal(begin.total,0);assert.equal(begin.resume,null);
 assert.deepEqual(x.call({type:'next',run:begin.run}),begin);
});
test('旧巡回の再接続、投稿直前、後回しの再確認で付属スレを飛ばし、元の順位と時刻を保つ',t=>{
 const x=fixture(t);saveOne(x.s,list(4));
 const {run}=x.call({type:'start'}),first=x.call({run,type:'next'}).task;
 const second=x.call({run,type:'error',reason:'busy',token:first.token}).task;
 checkpoint(x,'current',r=>{
  r.queue[0].name=formerMonitor;
  r.queue[1].automatic=true;
  r.queue[2].generated=true;
 });
 const info=x.call({run,type:'report'});
 assert.equal(info.total,1);assert.deepEqual(info.deferred,[]);assert.equal(info.resume.number,4);
 const baseline={count:1,digest:'e'.repeat(16)};
 const fourth=x.call({run,type:'ready',baseline,token:second.token}).task;
 assert.equal(fourth.kind,'open');assert.equal(fourth.number,4);assert.equal(fourth.url,link(4));
 assert.notEqual(fourth.body,second.body);
 assert.equal(x.call({run,type:'ready',baseline,token:second.token}).status,'stale');
 const send=x.call({run,type:'ready',baseline,token:fourth.token}).task;
 const out=x.call({run,type:'posted',before:baseline.digest,matches:1,body:send.body,token:send.token});
 assert.equal(out.status,'completed');assert.equal(out.remaining,0);assert.deepEqual(out.deferred,[]);
 assert.deepEqual(out.sent.map(a=>a.name),[name(4)]);
});
test('旧巡回で既に投稿可能だった付属スレは未確認のまま再送せず、履歴も再訪せず10分空ける',t=>{
 for(const phase of ['send','history']){
  const x=fixture(t);saveOne(x.s,list(2));
  const {run}=x.call({type:'start'}),open=x.call({run,type:'next'}).task;
  const baseline={count:1,digest:'e'.repeat(16)};
  const send=x.call({run,type:'ready',token:open.token,baseline}).task;
  const pending=phase==='history'?x.call({run,type:'lost',token:send.token}).task:send;
  checkpoint(x,'current',r=>{r.queue[0].generated=true});
  const wait=x.call({run,type:'reset',token:pending.token});
  assert.equal(wait.status,'wait');assert.equal(wait.ms,600000);assert.equal(wait.next.number,2);
  const report=x.call({run,type:'report'});
  assert.equal(report.unconfirmed.length,1);assert.equal(report.unconfirmed[0].body,open.body);
  assert.equal(report.remaining,1);assert.equal(report.uncertain,true);
  assert.equal(x.call({run,type:'reset',token:pending.token}).status,'stale');
  x.advance(600000);
  const second=x.call({run,type:'next'}).task;
  assert.equal(second.kind,'open');assert.equal(second.url,link(2));
  const result=x.call({run,type:'error',reason:'busy',token:second.token});
  assert.equal(result.task.number,2);
  assert.equal(x.call({run,type:'error',reason:'busy',token:result.task.token}).status,'completed');
  assert.equal(x.call({type:'start'}).status,'blocked');
 }
});
test('除外前の投稿証跡は保持し、証跡不一致で次の担当に進まない',t=>{
 for(const matches of [1,2]){
  const x=fixture(t);saveOne(x.s,list(2));
  const {run}=x.call({type:'start'}),open=x.call({run,type:'next'}).task;
  const baseline={count:2,digest:'a'.repeat(16)};
  const send=x.call({run,type:'ready',token:open.token,baseline}).task;
  checkpoint(x,'current',r=>{r.queue[0].automatic=true});
  const posted={run,type:'posted',token:send.token,body:send.body,before:baseline.digest,matches};
  const out=x.call(posted);
  if(matches===1){
   assert.equal(out.ms,600000);
   assert.deepEqual(x.call({run,type:'report'}).sent.map(r=>r.body),[send.body]);
   assert.equal(x.call(posted).status,'stale');
  }else{
   assert.equal(out.status,'stopped');assert.equal(out.uncertain,true);assert.equal(out.sent.length,0);
   assert.equal(x.call({type:'start'}).status,'blocked');
  }
 }
});

// Accumulate real step results in the temporary executor, without seeding
// private storage or relying on its representation of conversation IDs.
function recordStops(x,count){
 const reasons=['disabled','history','failed','transport'];
 for(let i=0;i<count;i++){
  const v=list(count);
  v.report.checked=new Date(x.time()).toISOString();
  saveOne(x.s,v);
  const start=x.call({type:'start'}),{run}=start;
  assert.equal(start.status,'running');
  assert.deepEqual(start.priorStops,Array.from({length:i},(_,j)=>({number:count-i+j+1,name:name(j+1)})));
  const open=x.call({type:'next',run}).task;
  assert.equal(open.kind,'open');assert.equal(open.url,link(i+1));
  const reason=reasons[i],baseline={count:1,digest:'a'.repeat(16)};
  const task=reason==='failed'?x.call({type:'ready',token:open.token,baseline,run}).task:open;
  const out=x.call({type:'error',token:task.token,reason,notExecuted:true,run});
  assert.equal(out.status,'stopped');assert.equal(out.remaining,count);
  assert.deepEqual(out.resume,{number:1,name:name(i+1)});
  assert.deepEqual(out.sent,[]);assert.deepEqual(out.deferred,[]);
  assert.deepEqual(x.call({type:'next',run}),out);
  x.advance(600000);
 }
}
test('複数の巡回で異常終了を累積し、全件に記録があっても対象を減らさず送る。別の実行元には持ち出さない',async t=>{
 const x=fixture(t);recordStops(x,4);
 const other={...x.s,url:link(98),source:{...x.s.source,conversationUrl:link(98)}};
 saveOne(other,list(4));
 assert.deepEqual(step(other,{type:'start'}).priorStops,[]);
 const k=x.make(),b=browserMock(x),client=b.connect();
 const {series}=await k.begin('順次進行',x.settings);
 assert.deepEqual(series.priorStops,[1,2,3,4].map(number=>({number,name:name(number)})));
 assert.equal(x.call({type:'start'}).status,'blocked');
 const out=await x.make().driveSeries({perform:q=>client.series(q),sleep:async ms=>x.advance(ms),reconnect:async()=>assert.fail()});
 assert.equal(out.status,'completed');assert.equal(out.remaining,0);
 assert.deepEqual(b.clicks.map(c=>c[0]),[1,2,3,4].map(link));
 assert.deepEqual(out.priorStops,series.priorStops);
 assert.deepEqual(x.call({type:'start'}).priorStops,series.priorStops);
});
test('異常終了の有無ごとに件数降順、同数は表示順。未移行の0便も記録なしなら先に処理',t=>{
 const x=fixture(t);recordStops(x,3);
 const v=list(7),counts=[9,6,9,3,2,3,0];
 v.report.counts=counts.map((n,i)=>[name(i+1),n]);
 v.report.total.deliveries=counts.reduce((a,b)=>a+b,0);
 v.report.priority=[{name:name(3)},{name:name(6)}];
 v.report.senderPreparation={activeCount:7,readyCount:6,remaining:[name(7)]};
 saveOne(x.s,v);
 assert.equal(x.call({type:'start'}).status,'need_list');
 const {run,priorStops}=x.call({type:'start',fetched:true});
 assert.deepEqual(priorStops,[3,1,2].map((n,i)=>({number:i+5,name:name(n)})));
 const order=[6,4,5,7,3,1,2],baseline={count:2,digest:'d'.repeat(16)};
 for(const [i,n] of order.entries()){
  const open=x.call({type:'next',run}).task;
  assert.equal(open.number,i+1);assert.equal(open.url,link(n));
  const send=x.call({type:'ready',run,token:open.token,baseline}).task;
  const out=x.call({type:'posted',run,token:send.token,body:send.body,matches:1,before:baseline.digest});
  if(i+1<order.length){assert.equal(out.ms,600000);x.advance(600000)}
  else assert.deepEqual(out.sent.map(r=>r.name),order.map(name));
 }
});
test('改称時は会話で照合し、同名の後継には引き継がない。付属・凍結・準備済み0便は記録があっても除く',t=>{
 const x=fixture(t);recordStops(x,4);
 const v=list(5),renamed='改称後';
 v.report.counts=[[renamed,9],[name(2),8],[name(3),7],[name(4),0],[name(1),1]];
 v.report.total.deliveries=25;
 v.links.set(renamed,link(1));v.links.set(name(1),link(11));
 saveOne(x.s,v,[{name:name(3),frozen:true}]);
 excludeTasks(x.s,[],registry(2));
 const start=x.call({type:'start'});
 assert.equal(start.total,2);assert.deepEqual(start.priorStops,[{number:2,name:renamed}]);
 const first=x.call({type:'next',run:start.run}).task;
 assert.equal(first.name,name(1));assert.equal(first.url,link(11));
 const next=x.call({type:'error',reason:'busy',token:first.token,run:start.run}).task;
 assert.equal(next.name,renamed);assert.equal(next.url,link(1));
});
test('両群の処理中だけ一巡後に調整済みの順位で一度再訪し、送信間隔を維持する',async t=>{
 const x=fixture(t);recordStops(x,2);saveOne(x.s,list(4));
 const k=x.make(),b=browserMock(x),client=b.connect(),opens=[],waits=[];
 const {series}=await k.begin('順次進行',x.settings);
 assert.deepEqual(series.priorStops,[{number:3,name:name(1)},{number:4,name:name(2)}]);
 b.busy.add(link(3));b.busy.add(link(1));
 const out=await k.driveSeries({sleep:async ms=>{waits.push(ms);x.advance(ms)},reconnect:async()=>assert.fail(),
  perform:async task=>{
   if(task.kind==='open'){
    opens.push(task.number);assert(opens.length<=6);
    if(opens.length===5)b.busy.delete(link(3));
   }
   return client.series(task);
  }});
 assert.equal(out.status,'completed');assert.equal(out.remaining,1);
 assert.deepEqual(opens,[1,2,3,4,1,3]);
 assert.deepEqual(b.visits,[3,4,1,2,3,1].map(link));
 assert.deepEqual(b.clicks.map(c=>c[0]),[4,2,3].map(link));
 assert.deepEqual(b.clicks.map(c=>c[1]-b.clicks[0][1]),[0,600000,1200000]);
 // The final revisit also opens only after the last send's full interval.
 assert.deepEqual(waits,[600000,600000,600000]);
 assert.deepEqual(out.deferred.map(r=>[r.number,r.name]),[[3,name(1)]]);
 assert.deepEqual(out.priorStops,series.priorStops);assert.deepEqual(out.unconfirmed,[]);
 assert.equal(x.call({type:'start'}).status,'need_list');
});

test('旧版の直前の停止を保存済み順位から一度だけ取り込み、識別子や本文を履歴として複製しない',t=>{
 const x=fixture(t);saveOne(x.s,list(3));
 const {run}=x.call({type:'start'}),open=x.call({run,type:'next'}).task;
 // Simulate the old version's final checkpoint. The old code had no
 // separate stop history and kept the tagged line when opening failed.
 checkpoint(x,'current',r=>{
  r.status='stopped';r.reason='入力不可・処理中未確認';r.uncertain=false;r.pending=null;
  for(const row of r.queue)delete row.priorStop;
 });
 x.s.revision='b'.repeat(40);
 assert.equal(x.call({type:'start',refresh:true}).status,'need_list');
 assert.equal(checkpoint(x,'current').run,run);
 saveOne(x.s,list(3));
 const next=x.call({type:'start',fetched:true});
 assert.deepEqual(next.priorStops,[{number:3,name:name(1)}]);
 assert.equal(next.resume.name,name(2));
 assert.equal(x.call({type:'ready',run,token:open.token}).status,'stale');
 assert.deepEqual(checkpoint(x,'targetStops'),[createHash('sha256').update(link(1).split('/').pop()).digest('hex')]);
 assert.equal(x.call({type:'start'}).status,'blocked');
});
test('安全停止や取消、操作中でない時の障害では次の宛先を後回しにしない',t=>{
 for(const reason of ['cancel','draft','wrong_target','duplicate','reset_failed','invalid']){
  const x=fixture(t);saveOne(x.s,list(2));
  const {run}=x.call({type:'start'}),{token}=x.call({type:'next',run}).task;
  assert.equal(x.call({type:'error',reason,token,run}).status,'stopped');
  const next=x.call({type:'start'});
  assert.deepEqual(next.priorStops,[]);assert.equal(next.resume.name,name(1));
 }
 const x=fixture(t);saveOne(x.s,list(2));
 const {run}=x.call({type:'start'}),open=x.call({type:'next',run}).task;
 const baseline={count:1,digest:'a'.repeat(16)};
 const send=x.call({type:'ready',token:open.token,baseline,run}).task;
 assert.equal(x.call({type:'posted',token:send.token,run,before:baseline.digest,body:send.body,matches:1}).status,'wait');
 assert.equal(x.call({type:'abort',run,reason:'transport'}).status,'stopped');
 const next=x.call({type:'start'});assert.deepEqual(next.priorStops,[]);
 assert.equal(x.call({type:'next',run:next.run}).ms,600000);
});
test('未確認・処理中の記録は異常終了の履歴に流用しない。旧一覧で再送しない',t=>{
 const x=fixture(t);saveOne(x.s,list(2));
 const {run}=x.call({type:'start'}),a=x.call({type:'next',run}).task;
 const b=x.call({type:'error',reason:'busy',token:a.token,run}).task;
 const baseline={count:1,digest:'a'.repeat(16)};
 const c=x.call({type:'ready',baseline,run,token:b.token}).task;
 const history=x.call({type:'lost',run,token:c.token}).task;
 assert.equal(x.call({type:'error',run,token:history.token,reason:'history'}).ms,600000);
 x.advance(600000);
 const last=x.call({type:'next',run}).task;
 const end=x.call({type:'error',reason:'busy',run,token:last.token});
 assert.equal(end.deferred.length,1);assert.equal(end.unconfirmed.length,1);
 assert.equal(x.call({type:'start'}).status,'blocked');
 const fresh=list(2);fresh.report.checked='2026-12-15T02:00:00.000Z';
 saveOne(x.s,fresh);const next=x.call({type:'start',fetched:true});
 assert.deepEqual(next.priorStops,[]);assert.equal(next.resume.name,name(1));
});
test('異常終了を記録した履歴の不整合は黙って無視せず、停止位置を保全する',t=>{
 const x=fixture(t);saveOne(x.s,list(2));
 const {run}=x.call({type:'start'}),open=x.call({type:'next',run}).task;
 x.call({type:'error',reason:'disabled',run,token:open.token});
 const db=new DatabaseSync(join(x.s.privateDir,'series',identify(x.s),'progress.sqlite'));
 try{db.exec("UPDATE saved SET data='[]' WHERE k='targetStops'")}finally{db.close()}
 assert.throws(()=>x.call({type:'start'}),/checksum/);
 assert.equal(checkpoint(x,'current').run,run);
});
