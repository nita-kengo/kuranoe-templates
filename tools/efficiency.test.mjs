import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,readdirSync,copyFileSync,statSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {columns,collectSample,includeSamples,periodTotals,allowReport} from './efficiency.mjs';
import entry from './turn-call.cjs';
import turn from './turn.cjs';
const day='2026-12-15',period={from:day,to:day},url='https://chatgpt.com/c/00000000-0000-0000-0000-000000000001';
const ctx=who=>({who,url,ownerId:who,pins:{idx:'idx',org:'org'},source:{kind:'manual',designatedOwner:who,conversationUrl:url}});
const office={...ctx('業務改善室'),period};
function setup(t){
 const privateDir=mkdtempSync(join(tmpdir(),'counts-')),path=join(privateDir,'sample.sqlite');
 t.after(()=>rmSync(privateDir,{recursive:true,force:true}));
 const db=new DatabaseSync(path);
 db.exec('CREATE TABLE work(i INTEGER PRIMARY KEY)');
 db.close();
 const s={...ctx('開発統括'),privateDir,ledger:{path}};
 const row=i=>({op:'next',nonce:i.toString(16).padStart(32,'0'),day,values:columns.map((_,j)=>Number(j===0))});
 return {s,path,row};
}
test('DEV-048/61: conflict, replay, acknowledgement, period and cache loss',t=>{
 const {s,path,row}=setup(t),a=row(1),b={...row(2),day:'2026-12-14'};
 assert(!collectSample({...s,effort:{...a,op:'private secret'}}));
 assert(!collectSample({...s,effort:{...a,values:['body']}}));
 assert(collectSample({...s,samples:[a,b,a]}));
 const old=readFileSync(path);
 const candidate=path+'-conflict';copyFileSync(path,candidate);
 const stale=new DatabaseSync(candidate);
 includeSamples(stale,s);stale.close();assert.deepEqual(readFileSync(path),old);
 const db=new DatabaseSync(path);
 try{
  assert.equal(periodTotals(db,office),null);
  db.exec('BEGIN');includeSamples(db,s);db.exec('ROLLBACK');
  assert.equal(periodTotals(db,office),null);
  includeSamples(db,s);includeSamples(db,s);
  assert.deepEqual(periodTotals(db,office),[['next',...a.values]]);
  assert(collectSample({...s,samples:[a,row(3)]}));
  includeSamples(db,s);assert.equal(periodTotals(db,office)[0][1],2);
  assert.equal(periodTotals(db,{...office,period:{from:b.day,to:day}})[0][1],3);
  const dir=join(s.privateDir,'efficiency'),file=join(dir,readdirSync(dir)[0]);
  writeFileSync(file,'damaged');
  assert(!collectSample({...s,effort:row(4)}));
  db.exec('BEGIN');includeSamples(db,s);db.exec('INSERT INTO work VALUES(1);COMMIT');
  rmSync(dir,{recursive:true});
  assert(collectSample({...s,effort:row(5)}));includeSamples(db,s);
  assert.equal(periodTotals(db,office)[0][1],3);
  for(const q of [ctx('開発統括'),{...office,pending:true},{...office,source:{...office.source,acting:true}},
   {...office,period:{from:'2026-11-01',to:day}},{...office,period:{from:'2026-02-31',to:day}}])
    assert.throws(()=>allowReport(q));
  assert(!readFileSync(path).includes('private secret'));
 }finally{db.close()}
});
test('DEV-048/61: UTF-8, duplicate reads, redaction, unavailable metrics and scope',async()=>{
 const m=new Map(),binding=ctx('開発統括'),origin=binding.source;
 const options={binding,origin,stamp:'example'};
 const open=async({effort})=>({begin:async()=>{
  effort.file('private-id',7,'existing');effort.file('private-id',7,'existing');
  effort.command("run <<'DOC'\nprivate-data\nDOC");effort.cached(2);
  return {version:'1',view:{command:'other',pending:0,letters:[],status:'checked'},proof:()=>({cursor:'c'})};
 }});
 const service=()=>entry({store:(k,v)=>m.set(k,v),load:k=>m.get(k),open,revision:'rev'});
 const k=service(),out=await k.begin('星⭐🌟',options);
 assert.equal(out.status,'checked');
 const samples=m.get('kuranoe.effort.v1'),v=samples[0].values;
 assert.deepEqual(v.slice(2,7),[2,1,0,3,10]);
 assert.equal(v[8],Buffer.byteLength(JSON.stringify(out)));assert.equal(v[9],3);
 assert.equal(v[12],2);assert(!JSON.stringify(samples).includes('private'));
 assert.equal((await service().efficiency(period)).status,'stopped');
 const q=entry({open,revision:'rev',load:k=>m.get(k),store:(k,v)=>{
  if(k.includes('effort'))throw Error('quota');
  m.set(k,v);
 }});
 assert.deepEqual(await q.begin('星⭐🌟',options),out);
});
// Actual session lifecycle, disposable host observations and no external I/O.
function listFixture(){
 const m=new Map(),reads=[],stores=[],binding=ctx('開発統括');
 const options={binding,origin:binding.source,privateDir:'/mock',stamp:'s',compact:true};
 const input={command:'overview',pending:0,letters:[],status:'checked',cursor:'c',overview:'一覧⭐',
  overviewChecked:'2026-12-15T00:00:00.000Z',overviewDigest:'a'.repeat(64)};
 const env={version:'1'};
 const open=async({effort})=>{
  function check(){
   reads.push(effort.take()??[]);
   if(env.offline)throw Error('offline');
   return structuredClone(input);
  }
  return {begin:async()=>turn.session({first:check(),started:0,next:check,
   plan:{version:env.version,access:'read'}})};
 };
 const make=(revision='r')=>entry({open,revision,load:k=>structuredClone(m.get(k)),store:(k,v)=>{
  if(env.quota&&v?.overviewEnd)throw Error('quota');
  stores.push(k);m.set(k,structuredClone(v));
 }});
 const start=async()=>{
  const k=make(),r=await k.begin('一覧',options);
  assert.equal(r.status,'checked');assert.equal(r.overview,input.overview);
  return k;
 };
 return {start,make,options,reads,stores,input,m,env};
}
test('DEV-048/64 一覧終了の再接続は照合2回。時刻更新・再出力の実測を次の通常照合に同梱',async t=>{
 const {s,path}=setup(t),db=new DatabaseSync(path);
 try{
  const same=listFixture(),sameStart=await same.start();
  same.input.overviewChecked='2026-12-15T00:00:59.000Z';
  const within=await sameStart.end();
  assert.equal(within.sameOverview,true);assert.equal(within.overviewChecked,undefined);
  assert.equal(sameStart.read('view').overviewChecked,same.input.overviewChecked);
  const all=[];
  for(const reconnect of [false,true])for(const changed of [false,true]){
   const {start,make,options,reads,stores,input}=listFixture(),k=await start();
   input.overviewChecked='2026-12-15T00:01:00.000Z';
   if(changed){input.overview+=' 期限到来🌟';input.overviewDigest='b'.repeat(64)}
   stores.length=0;
   const out=await (reconnect?make():k).end();
   assert.equal(out.status,'checked');assert.equal(out.overviewChecked,changed?undefined:input.overviewChecked);
   assert.equal(out.sameOverview===true,!changed);assert.equal(out.overview,changed?input.overview:undefined);
   assert.equal(reads.length,2);assert.deepEqual(reads[1].map(x=>x.op),['overview']);
   // Consume the original begin buffer, then save the normal closed state.
   assert.deepEqual(stores,['kuranoe.effort.v1','kuranoe.turn']);assert.equal((await make().end()).status,'stopped');
   await make().begin('一覧',options);
   assert.equal(reads.length,3);assert.equal(reads[2].length,1);
   const [sample]=reads[2],output=JSON.stringify(out);
   assert.equal(sample.op,'overviewEnd');assert(!JSON.stringify(sample).includes('一覧'));
   assert.deepEqual(sample.values.slice(7,9),[Array.from(output).length,Buffer.byteLength(output)]);
   assert.equal(sample.values[13],Number(!changed));
   all.push({...sample,day});
  }
  assert(collectSample({...s,samples:all}));includeSamples(db,s);includeSamples(db,s);
  const [[op,...totals]]=periodTotals(db,office);
  assert.equal(op,'overviewEnd');assert.equal(totals[0],4);assert.equal(totals[13],2);
 }finally{db.close()}
});
test('DEV-048/64 古い接続、不一致、前回の未完了・計測欠落を別の結果に転用しない',async()=>{
 for(const change of [
  f=>f.options.privateDir='/new',f=>f.options.binding.ownerId='different',f=>f.options.origin.revoked=true,
  f=>f.options.stamp='changed',f=>f.options.quoted=true,f=>f.options.awaitingNumber=true,
  f=>f.options.inEnvelope=true,f=>f.m.get('kuranoe.turn').writing=true,
  f=>f.m.get('kuranoe.turn').closed=false,f=>f.m.clear(),f=>f.revision='new']){
  const f=listFixture();await (await f.start()).end();change(f);
  await f.make(f.revision).begin('一覧',f.options);assert.deepEqual(f.reads[2],[]);
 }
 for(const [change,expected] of [
  [f=>f.env.version='2','unconfirmed'],[f=>f.input.command='other','unconfirmed'],
  [f=>f.env.offline=true,'unconfirmed'],[f=>f.input.cursor='new','review'],
  [f=>f.input.incomplete=['missing'],'review'],[f=>f.input.alerts={status:'checked',fresh:[{}],count:1},'review'],
  [f=>f.env.quota=true,'checked']]){
  const f=listFixture();await f.start();change(f);
  const end=await f.make().end();
  assert.equal(end.status,expected);assert.equal(f.reads.length,2);
  assert(!f.m.get('kuranoe.turn').overviewEnd);
 }
});
test('DEV-048/61: paired disposable owner transactions, no remote access',t=>{
 const {s,path,row}=setup(t),db=new DatabaseSync(path);
 const count=120;
 const apply=(measure,i)=>{
  if(measure)assert(collectSample({...s,effort:row(i)}));
  db.exec('BEGIN;INSERT INTO work DEFAULT VALUES');
  if(measure)includeSamples(db,s);
  db.exec('COMMIT');
 };
 try{
  const initial=statSync(path).size;
  for(let i=1;i<=8;i++)apply(true,i);
  const elapsed=[0,0];
  for(let i=1;i<=count;i++)for(const mode of [i%2,1-i%2]){
   const start=performance.now();apply(mode,i+8);elapsed[mode]+=performance.now()-start;
  }
  const daily=db.prepare('SELECT sum(length(counts)) n FROM efficiency_daily').get().n;
  assert.equal(periodTotals(db,office)[0][1],count+8);
  console.log(JSON.stringify({count,baseMs:elapsed[0]/count,withMs:elapsed[1]/count,deltaMs:(elapsed[1]-elapsed[0])/count,
   dailyBytes:daily,growth:statSync(path).size-initial}));
 }finally{db.close()}
});

test('DEV-048/102: only the verified begin marks the actual revision',async()=>{
 const rev='a'.repeat(40),binding=ctx('開発統括'),origin=binding.source;
 for(const [patch,observed] of [[{},true],[{quoted:true},false],[{stop:true},false],
    [{origin:{...origin,test:true}},false],[{inEnvelope:true},false],[{badRevision:true},false]]){
  const m=new Map(),open=async()=>({revision:patch.badRevision?'c'.repeat(40):rev,begin:async()=>({
   version:'1',view:{command:'other',pending:0,letters:[],status:'checked'},proof:()=>({cursor:'c'})})});
  const k=entry({store:(k,v)=>m.set(k,v),load:k=>m.get(k),open,revision:rev});
  const view=await k.begin('通常依頼',{binding,origin,stamp:'s',revision:'b'.repeat(40),startupReceipt:true,...patch});
  assert.equal(k.startupCheck(view.startup?.token).status,observed?'checked':'unconfirmed');
  assert.equal(k.startupCheck('not-a-receipt').status,'unconfirmed');
  if(observed){
   const later=await k.begin('同じ依頼',{binding,origin,stamp:'s',startupReceipt:true});
   assert.notEqual(later.startup.token,view.startup.token);
   assert.equal(k.startupCheck(view.startup.token).status,'unconfirmed');
  }
  assert.equal(m.get('kuranoe.effort.v1')?.[0]?.started,observed?rev:undefined);
 }
});

test('DEV-048/102: preserve pre-upgrade queue, deduplicate dates, devices and commits, isolate rollback',async t=>{
 const {periodStarts}=await import('./efficiency.mjs');
 const {s,path,row}=setup(t),db=new DatabaseSync(path),sha='a'.repeat(40),second='b'.repeat(40);
 try{
  assert(collectSample({...s,effort:row(1)}));
  const dir=join(s.privateDir,'efficiency'),old=new DatabaseSync(join(dir,readdirSync(dir)[0]));
  old.exec('ALTER TABLE queue DROP COLUMN started');old.close();
  assert(collectSample({...s,samples:[{...row(2),started:sha},{...row(3),started:sha},
    {...row(4),started:second,day:'2026-12-14'},{...row(5),started:'unknown'},
    {...row(6),op:'issue',started:second}]}));
  db.exec('BEGIN');includeSamples(db,s);db.exec('ROLLBACK');
  assert.deepEqual(periodStarts(db,office),[]);
  includeSamples(db,s);includeSamples(db,s);
  assert.equal(periodTotals(db,office).find(r=>r[0]==='next')[1],4);
  assert.deepEqual(periodStarts(db,office),[sha]);
  assert.throws(()=>periodStarts(db,{...office,who:'開発統括'}));
  rmSync(dir,{recursive:true});
  assert(collectSample({...s,samples:[{...row(8),started:sha},{...row(9),started:sha,day:'2026-12-14'}]}));
  includeSamples(db,s);
  assert.deepEqual(periodStarts(db,{...office,period:{from:'2026-12-14',to:day}}).sort(),[sha,second]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM efficiency_start').get().n,3);
 }finally{db.close()}
});

test('AWB verified sample aggregation uses existing watermark, excludes texts and treats missing as unknown',async t=>{
 const {periodAwb,summarizeAwb}=await import('./efficiency.mjs');
 const {s,path,row}=setup(t),db=new DatabaseSync(path);
 const a={revision:'a'.repeat(40),task:'development',model:'sol',outcome:'unhelpful',issue:'missed_check',comment:'proposal',extraReads:0,extraCalls:null};
 const b={...a,outcome:'unknown',issue:'unknown',comment:'none',extraReads:null,extraCalls:0};
 try{
  assert(collectSample({...s,samples:[{...row(1),awb:a},{...row(2),awb:b},{...row(3),awb:{...a,text:'SECRET'}}]}));
  db.exec('BEGIN');includeSamples(db,s);db.exec('ROLLBACK');assert.deepEqual(periodAwb(db,office),[]);
  includeSamples(db,s);includeSamples(db,s);
  assert(collectSample({...s,samples:[{...row(1),awb:a}]}));includeSamples(db,s);
  const r=summarizeAwb(periodAwb(db,office),3,1);
  assert.equal(r.confirmed,1);assert.equal(r.unconfirmed,2);
  const x=r.byRevision[0];assert.equal(x.observations,2);assert.equal(x.outcomes.unknown,1);
  assert.deepEqual(x.improvementCandidates,[{task:'development',issue:'missed_check',count:1}]);
  assert.deepEqual(x.extraReads,{observed:1,total:0});assert.deepEqual(x.extraCalls,{observed:1,total:0});
  assert.equal(x.comments.proposal,1);assert.equal(x.actualTokens,null);
  assert(!readFileSync(path).includes('SECRET'));
  assert.throws(()=>periodAwb(db,{...office,who:'other'}));
 }finally{db.close()}
});
