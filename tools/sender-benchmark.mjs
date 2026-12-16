// node --experimental-sqlite tools/sender-benchmark.mjs
// Isolated local comparison. No connector, user paths, or live ledger inputs.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,copyFileSync,readFileSync,writeFileSync,chmodSync} from 'node:fs';
import {basename,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {init,filename,hash} from './work-ledger.mjs';
import {senderSchema} from './sender-delivery.mjs';
import {migrateMail} from './sender-migration.mjs';
import {migrate,assign,sequence,build,validate} from './ledger-lanes.mjs';
import {render,directoryDigest} from './workspace.mjs';
import {audit} from './direct-ledger.mjs';
import {dispatchSender} from './sender-adapter.mjs';
import policy from './project-policy.cjs';
import writer from './ledger-writer.cjs';

const names=['開発統括','業務改善室','取締役会','WalkHeading','システム管理部門'];
const [A,B,X,Y,Z]=names,job='DEV-048',identity=n=>'ledger-'+names.indexOf(n);
const send=(owner,to)=>({owner,draft:{caseId:job,to,body:'架空の試験 '+owner,subject:'一般連絡',parents:[]}});
const scenarios={single:[send(A,[X])],multicast:[send(A,[X,Y,Z])],concurrent:[send(A,[X]),send(B,[Y])]};
function access(p,fn,readOnly=false){
 const db=new DatabaseSync(p,{readOnly});
 try{return fn(db)}finally{db.close()}
}
function fixture(dir,modern){
 const files=new Map(),stats={saves:0,readbacks:0,blocked:0};
 const info=(id,path,version=1)=>({id,path,version,sha256:hash(readFileSync(path))});
 const ds=names.map((name,i)=>{
  const file=filename(name),path=join(dir,file),id=identity(name);
  init(path,name);
  if(modern)access(path,db=>{migrateMail(db);db.exec(senderSchema)});
  files.set(id,info(id,path));
  return {name,file,library_file_id:id,url:'https://chatgpt.com/c/00000000-0000-0000-0000-'+String(i+1).padStart(12,'0'),
   version:1,sha256:files.get(id).sha256};
 });
 const roster=render(ds.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n',{departments:ds});
 const ix=audit({mode:'direct',cutover:{at:'t'},departments:ds,org_version:'1',org_sha256:hash(roster),
  org_directory_sha256:directoryDigest(roster,ds)},dir);
 const index=join(dir,'Kuranoe-Work-Index.json'),org=join(dir,'Kuranoe-Organization-Tree.md');
 writeFileSync(index,JSON.stringify(ix));writeFileSync(org,roster);
 const pins={idx:'idx',org:'org'},tree=info('org',org);
 const binding=who=>({who,url:ds[names.indexOf(who)].url,ownerId:identity(who),pins});
 const input={...binding(A),base:info('idx',index),tree,pending:true,rows:[...files.values()],expected:1,count:2};
 const counters=migrate({...input,mode:'seed'}).files.map((p,i)=>info('counter'+i,p,0));
 const active=migrate({...input,mode:'activate',counters});
 const live=JSON.parse(readFileSync(active.request.file,'utf8'));
 if(modern){
  const assignments=ds.map((d,i)=>({id:d.library_file_id,code:['統','改','役','歩','管'][i]}));
  live.lanes.schema=2;
  live.senderMode={schema:1,phase:'active',assignments,prior:assignments};
 }
 writeFileSync(index,JSON.stringify(live));
 for(const r of [...counters,tree,info('idx',index,2)])files.set(r.id,r);

 // Exercise the same version guard, verifier and fresh disk read on both paths.
 const io={
  read:async id=>{const r=files.get(id);return info(id,r.path,r.version)},
  authorize:async()=>true,
  current:async required=>({required,rows:required.map(({id})=>{
   const r=files.get(id);return {...r,file:basename(r.path)};
  })}),
  replaceLane:(plan,remote,guards,operation)=>writer({
   read:async id=>{const r=await io.read(id);stats.readbacks++;return r},
   verify:()=>validate({plan,remote}),latest:()=>io.current([remote,...guards]),
   log:()=>{},mark:()=>{},tools:{mcp__codex_apps__library_replace_library_file:async req=>{
    const {library_file_id:id,expected_current_version:v}=req;
    assert.equal(v,files.get(id).version);
    const p=join(mkdtempSync(join(dir,'save-')),basename(req.file));
    copyFileSync(req.file,p);chmodSync(p,0o600);files.set(id,info(id,p,v+1));stats.saves++;
    return {structuredContent:{library_file_id:id,current_version_number:v+1}};
   }}},{phase:'lane',remote,intent:{id:operation,action:plan.action}})
 };
 const stamp=policy.current().stamp;
 async function run({owner,draft}){
  const b=binding(owner);
  if(modern){
   const origin={kind:'manual',designatedOwner:owner,conversationUrl:b.url};
   const r=await dispatchSender(io,{binding:b,origin,stamp,expiresAt:Date.now()+60000},{mode:'send',draft});
   assert.equal(r.status,'verified');return;
  }
  const base=await io.read('idx'),orgRow=await io.read('org');
  const scope={...b,base,tree:orgRow,pending:true,draft,caseId:job};
  const counter=await io.read(sequence(scope).id);
  const rows=await Promise.all([owner,...draft.to].map(n=>io.read(identity(n))));
  const proposal=assign({...scope,rows,counter});
  if(proposal.status==='reconcile'){stats.blocked++;return 'blocked'}
  assert(!proposal.status);
  const request={action:'send',data:{...draft,number:proposal.number}};
  const staged=build({...scope,rows,counter,step:'start',request});
  assert.equal(staged.status,'staged');
  const save=(p,remote,guards)=>io.replaceLane(p,remote,[base,orgRow,...guards],staged.id);
  const lock=await save(staged.claim,counter,rows);
  const saved=[];
  for(const [i,plan] of staged.plans.entries())saved.push(await save(plan,rows[i],[lock,...saved]));
  const done=build({...scope,rows:saved,counter:lock,expected:staged.id,step:'finish',request});
  assert.equal(done.status,'finish');await save(done.advance,lock,saved);
 }
 async function measure([first,second]){
  // Start B while A's first write has been verified but before A delivers.
  // Disjoint destinations isolate contention on the case number.
  const save=io.replaceLane;
  let retry=false;
  if(second)io.replaceLane=async(...args)=>{
   const saved=await save(...args);
   if(stats.saves===1)retry=await run(second)==='blocked';
   return saved;
  };
  const start=performance.now();
  await run(first);
  if(retry)assert.equal(await run(second),undefined);
  const ms=performance.now()-start;
  assert.equal(stats.readbacks,stats.saves);
  assert.equal(stats.blocked,second&&!modern?1:0);
  const wanted=[first,second].filter(Boolean).flatMap(({owner,draft})=>draft.to.map(n=>owner+'/'+n));
  const actual=names.flatMap(n=>access(files.get(identity(n)).path,db=>db.prepare(
   "SELECT m.sender,r.recipient,m.original,m.digest FROM mail m JOIN route r ON r.key=m.key WHERE m.job=? AND r.direction='in'"
  ).all(job).map(r=>{
   assert.equal(r.recipient,n);assert.equal(hash(r.original),r.digest);
   assert(r.original.endsWith('架空の試験 '+r.sender));return r.sender+'/'+n;
  }),true));
  const duplicates=actual.length-new Set(actual).size,missing=wanted.filter(k=>!actual.includes(k)).length;
  assert.deepEqual(actual.sort(),wanted.sort());
  return {...stats,duplicates,missing,ms};
 }
 return measure;
}
export async function benchmark(runs=5){
 assert(Number.isSafeInteger(runs)&&runs>0&&runs%2===1);
 const results={};
 for(const [scenario,tasks] of Object.entries(scenarios)){
  const samples={legacy:[],sender:[]};
  for(let i=0;i<=runs;i++)for(const mode of (i%2?['legacy','sender']:['sender','legacy'])){
   const dir=mkdtempSync(join(tmpdir(),'sender-bench-'));
   try{
    const measurement=await fixture(dir,mode==='sender')(tasks);
    if(i)samples[mode].push(measurement);
   }finally{rmSync(dir,{recursive:true,force:true})}
  }
  results[scenario]={};
  for(const [mode,series] of Object.entries(samples)){
   const {ms,...counts}=series[0];
   for(const {ms:elapsed,...observed} of series)assert.deepEqual(observed,counts);
   const sorted=series.map(r=>r.ms).sort((a,b)=>a-b);
   results[scenario][mode]={...counts,medianMs:Number(sorted[Math.floor(runs/2)].toFixed(2))};
  }
 }
 return {environment:'架空SQLite・模擬Library。実通信なし。所要時間は模擬環境での中央値。初期化と事後集計を除く。',
  runs,warmups:1,readbacks:'各保存直後の再読のみ',concurrent:'同一案件の別部署、別宛先。先発の初回保存確認後に後発を開始し、採番待ちなら先発完了後に再試行。',
  results,model:{scope:'保存と保存直後の再読に限る追加通信負担の単純モデル。実測値は含まない。',
   assumptions:'各保存の追加通信時間を W、各再読の追加通信時間を R として全て直列と仮定。通常読取、権限確認、競合待ち、並列効果は含めない。',
   formula:'saves × W + readbacks × R'},
  unmeasured:['実通信時間','実環境での競合率','利用者の待ち時間']};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
 console.log(JSON.stringify(await benchmark(),null,2));
