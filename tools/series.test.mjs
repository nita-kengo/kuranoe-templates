import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {saveOne,step,identify} from './series.mjs';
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
 const x=fixture(t),v=list(1),scope=identify(x.s);
 saveOne(x.s,v);
 const db=new DatabaseSync(join(x.s.privateDir,'series',scope,'progress.sqlite'));
 try{
  const one=JSON.parse(db.prepare("SELECT data FROM saved WHERE k='one'").get().data);
  delete one.schema;
  one.rows=one.rows.map(({name,count,url,index})=>({name,count,url,index}));
  const data=JSON.stringify(one);
  db.prepare("UPDATE saved SET data=?,digest=? WHERE k='one'").run(data,createHash('sha256').update(scope+'one'+data).digest('hex'));
 }finally{db.close()}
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
