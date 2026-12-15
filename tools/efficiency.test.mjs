import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,readdirSync,copyFileSync,statSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {columns,collectSample,includeSamples,periodTotals,allowReport} from './efficiency.mjs';
import entry from './turn-call.cjs';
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
