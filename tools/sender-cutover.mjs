// DEV-048, offline candidates only. The host owns the exclusive writer fence,
// immutable backups, authenticated binding and individual authorizations. No
// letter, index flag or seal can stand in for those independent checks.
// Pre-staged: prepare -> activate. Otherwise prepare -> migrate per owner
// -> activate. To stop either path, pause first.
// A rollback restores only untouched business data, at a NEW sealed revision.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {basename,dirname,join} from 'node:path';
import {copyFileSync,chmodSync,mkdtempSync,readFileSync,writeFileSync,rmSync,lstatSync,existsSync} from 'node:fs';
import {hash,retiredOffice,auxiliaryOffice} from './work-ledger.mjs';
import {registry,office,checkOffice,hydrate,observe,counter,seal,sealed,proposal,validate} from './ledger-lanes.mjs';
import {senderCodes,parseKey} from './sender-id.mjs';
import {senderSchema,verifySenderRow} from './sender-delivery.mjs';
import {migrateMail} from './sender-migration.mjs';
import {ledgerShape} from './sender-shape.mjs';
export {stagedLedger} from './sender-shape.mjs';
import policy from './project-policy.cjs';
const fp=x=>hash(JSON.stringify(x));
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const sha=p=>hash(readFileSync(p));
const ref=r=>({id:r.id,version:r.version,sha256:r.sha256,file:basename(r.path)});
const stopped=f=>f.writesStopped===true&&f.legacyStopped===true;
const readiness=f=>fp([f.epoch,f.token,f.assignments,f.prior,f.writesStopped,f.legacyStopped,
 f.backupsVerified,f.clientsReady,f.directoryLegacyOnly]);
const ownerActions=['migrate','restore'];
const adminActions=['inspect','prepare','activate','pause','resume','rollback'];
const fresh=f=>assert(hex(f.token)&&Number.isSafeInteger(f.expiresAt)&&Date.now()<f.expiresAt,'expired fence');
const noSidecars=p=>assert(lstatSync(p).isFile()&&!['-wal','-shm','-journal'].some(s=>existsSync(p+s)),'open snapshot');
export function readState(r,epoch,next={}){
 noSidecars(r.path);
 const db=new DatabaseSync(r.path,{readOnly:true});
 try{
  db.exec('PRAGMA trusted_schema=OFF;PRAGMA query_only=ON;BEGIN');
  const all=q=>db.prepare(q).all();
  const modern=ledgerShape(db);
  assert.equal(all('PRAGMA integrity_check')[0].integrity_check,'ok');
  assert.deepEqual(all('PRAGMA foreign_key_check'),[]);
  let used=false;
  for(const {key} of all('SELECT key FROM mail')){
   const {job,code,number}=parseKey(key);
   if(code!==null){assert(modern&&job!=='DEV-033');used=true}
   else next[job]=Math.max(next[job]??1,number+1);
  }
  if(modern)assert.deepEqual(all('SELECT job,code FROM sender_delivery GROUP BY job,code HAVING min(seq)<>1 OR max(seq)<>count(*)'),[],'sender sequence gap');
  if(modern)for(const {key} of all('SELECT key FROM sender_delivery')){
   assert.equal(verifySenderRow(db,key).request.epoch,epoch);
   used=true;
  }
  // Preserve row order, receipts, office, checkpoints, samples and all other
  // business tables. Only the two seal tables and new empty tables may differ.
  const data=[];
  for(const {name,wr} of all("SELECT name,wr FROM pragma_table_list WHERE schema='main' AND type='table' AND name<>'sqlite_schema' ORDER BY name")){
   if(['lane_seal','lane_index','sender_delivery','sender_deferred_progress'].includes(name))continue;
   assert(/^[A-Za-z][A-Za-z_0-9]*$/.test(name),'unknown table');
   // Daily measurement tables use WITHOUT ROWID. Use their declared
   // primary-key order instead of relying on an implicit row number.
   const keys=wr?db.prepare('SELECT cid+1 AS col FROM pragma_table_info(?) WHERE pk>0 ORDER BY pk').all(name).map(x=>x.col).join(','):'rowid';
   data.push([name,fp(all('SELECT '+(wr?'':'rowid,')+'* FROM "'+name+'" ORDER BY '+keys))]);
  }
  return {modern,used,digest:fp(data)};
 }finally{db.close()}
}
function checkScope(s){
 const {action,who,url,source:o}=s;
 assert(ownerActions.includes(action)||adminActions.includes(action)&&who==='開発統括','cutover owner');
 assert(o?.kind==='manual'&&o.designatedOwner===who&&o.conversationUrl===url&&
  !o.acting&&!o.succession&&!o.appointment&&!o.stopped&&!o.revoked&&!o.test&&!o.quoted&&!o.inEnvelope&&
  !o.awaitingNumber&&!s.pending&&!s.titleHint&&(!s.confirmedUrl||s.confirmedUrl===url)&&
  s.stamp===policy.current().stamp,'unverified operator');
}
function inspect(s,ix,f){
 const {rows,counters,tree}=s,m=ix.senderMode,phase=m?.phase??'legacy';
 assert(ix.lanes&&rows.length===ix.departments.length&&counters.length===ix.lanes.counters.length);
 assert(f.epoch===ix.lanes.epoch&&Array.isArray(f.prior)&&Array.isArray(f.assignments));
 senderCodes(ix.departments,f.assignments,f.prior);
 const reserved=new Set([s.pins.idx,s.pins.org,...ix.lanes.counters.map(c=>c.id)]);
 assert(f.assignments.every(x=>!reserved.has(x.id)&&Object.keys(x).length===2),'invalid assignment');
 if(ix.senderPrior){
  assert(Array.isArray(ix.senderPrior));
  for(const old of ix.senderPrior)assert(f.assignments.some(x=>x.id===old.id&&x.code===old.code),'immutable sender code');
 }
 if(m){
  assert(['prepared','active','read-only'].includes(phase)&&hex(m.cutoverId)&&m.legacyJob==='DEV-033');
  assert.deepEqual(m.assignments,f.assignments,'assignment drift');
  assert.deepEqual(m.prior,f.assignments,'missing immutable assignments');
  assert(m.origin.id===s.base.id&&m.origin.file===basename(s.base.path)&&hex(m.origin.sha256)&&
   Number.isSafeInteger(m.origin.version)&&m.origin.version>=0&&m.origin.version<s.base.version&&
   (phase!=='prepared'||m.origin.version+1===s.base.version)&&m.backups.length>0&&m.backups.length<=rows.length&&m.initialAssignments.length>=m.backups.length);
  assert.deepEqual(m.assignments.slice(0,m.initialAssignments.length),m.initialAssignments,'changed cutover assignments');
  assert.equal(m.cutoverId,fp([ix.lanes.epoch,m.origin,m.tree,m.counters,m.backups,m.initialAssignments]));
 }
 const next={},expected={};
 let legacyPending=0;
 for(const [i,r] of counters.entries()){
  const c=counter(ix,i,r);
  legacyPending+=Object.keys(c.pending).length;
  Object.assign(expected,c.next);
 }
 const staged=!!m&&m.backups.some((x,i)=>x.staged===true&&!auxiliaryOffice(ix.departments[i],ix.taskRegistry));
 let unchanged=!!m&&m.backups.length===rows.length&&fp(m.counters)===fp(counters.map(ref))&&fp(m.tree)===fp(ref(tree));
 const states=ix.departments.map((d,i)=>{
  const r=rows[i],auxiliary=auxiliaryOffice(d,ix.taskRegistry),retired=retiredOffice(d.name)||auxiliary;
  assert(!d.handoverPending&&retired===!!d.retirement&&(retired||!d.frozen),'unavailable owner');
  const {pairs}=hydrate(ix,d,r),a=office(r);
  assert(!a||a.who===d.name&&a.to===d.url,'unpublished office');
  if(s.who===d.name)checkOffice(s,r);
  const state=readState(r,ix.lanes.epoch,next);
  assert(!(retiredOffice(d.name)&&state.modern),'retired ledger changed');
  const snapshot={...ref(r),digest:fp([state.digest,pairs])};
  if(m&&i>=m.backups.length){
   // Newly appointed after activation. It was not present in the original
   // backup set, so the read-only stop is available but rollback is unsafe.
   assert(phase!=='prepared'&&state.modern&&!retired,'new owner not migrated');
  }else if(m){
   const old=m.backups[i];
   assert(old.id===r.id&&old.file===d.file&&hex(old.digest)&&hex(old.sha256)&&
    Number.isSafeInteger(old.version)&&old.version>=0&&r.version>=old.version,'wrong backup');
   const prepared=auxiliary?old.staged===true:staged&&!retired;
   assert(prepared?old.staged===true&&state.modern:old.staged===undefined,'inconsistent preparation');
   let exact=snapshot.digest===old.digest;
   if(r.version===old.version)exact&&=r.sha256===old.sha256&&state.modern===prepared;
   else if(prepared)exact=false;
   else{
    const proof=sealed(r.path),operation=fp([m.cutoverId,state.modern?'migrate':'restore',old]);
    exact&&=(state.modern||phase==='read-only')&&proof.operation===operation&&r.version===old.version+(state.modern?1:2)&&
     (!state.modern||proof.previous===old.sha256);
   }
   if(retired||phase==='prepared')assert(exact,'migration order or content changed');
   unchanged&&=exact;
  }else assert(!state.used,'sender records in legacy mode');
  return {...state,snapshot,retired,pairs};
 });
 const observed=observe({...ix,senderMode:m??{phase:'prepared',assignments:f.assignments,prior:f.prior}},[...rows,...counters]);
 const pending=observed.pending.length;
 if(!pending)assert.deepEqual(expected,next,'legacy counters disagree');
 if(phase==='prepared')assert(unchanged,'changed during migration');
 const active=states.filter(x=>!x.retired),remaining=ix.departments.filter((d,i)=>!states[i].retired&&!states[i].modern).map(d=>d.name);
 const allReady=!remaining.length,allLegacy=active.every(x=>!x.modern);
 const progress={activeCount:active.length,readyCount:active.length-remaining.length,remaining};
 const reversible=unchanged&&!pending&&!states.some(x=>x.used);
 return {states,phase,allReady,allLegacy,progress,staged,reversible,pending,legacyPending,senderPending:pending-legacyPending};
}
async function current(io,receipts){
 const {rows}=await io.current(structuredClone(receipts));
 assert(Array.isArray(rows)&&rows.length===receipts.length,'unverified snapshot');
 for(const r of receipts){
  const hits=rows.filter(x=>x.id===r.id);
  assert(hits.length===1&&hits[0].file===basename(r.path)&&hits[0].version===r.version&&
   hits[0].sha256===r.sha256&&lstatSync(r.path).isFile()&&sha(r.path)===r.sha256,'snapshot changed');
 }
}
function ownerFile(s,ix,state,operation,path){
 const i=ix.departments.findIndex(d=>d.name===s.who),r=s.rows[i],old=ix.senderMode.backups[i];
 const up=s.action==='migrate',source=up?r:s.backup;
 assert.deepEqual(ref(source),{...ref(r),version:old.version,sha256:old.sha256},'wrong immutable backup');
 noSidecars(source.path);
 assert.equal(sha(source.path),old.sha256,'backup hash');
 copyFileSync(source.path,path,1);chmodSync(path,0o600);
 assert.equal(sha(path),old.sha256);
 if(up){
  const db=new DatabaseSync(path);
  try{
   db.exec('PRAGMA trusted_schema=OFF;PRAGMA foreign_keys=ON');
   assert(migrateMail(db).changed,'already migrated');db.exec(senderSchema);
  }finally{db.close()}
 }
 const pairs=state.states[i].pairs;
 seal(path,{epoch:ix.lanes.epoch,id:r.id,owner:s.who,version:r.version+1,previous:r.sha256,operation,pairs});
 const revised={...r,path,version:r.version+1,sha256:sha(path)};
 const checked=hydrate(ix,ix.departments[i],revised),out=readState(revised,ix.lanes.epoch);
 assert.equal(out.modern,up);
 assert(!out.used&&fp([out.digest,checked.pairs])===old.digest,'business data changed');
}
function cutoverIntent(s,ix,f){
 const {action,base,tree,rows,counters}=s,m=ix.senderMode;
 const refs=[base,tree,...rows,...counters].map(ref);
 const owner=ownerActions.includes(action),i=ix.departments.findIndex(d=>d.name===s.who);
 const remote=owner?rows[i]:base;
 const operation=owner?fp([m?.cutoverId,action,m?.backups?.[i]]):fp([action,refs,f.assignments]);
 return {action,who:s.who,url:s.url,ownerId:s.ownerId,stamp:s.stamp,operation,token:f.token,
  target:remote.id,refs,assignments:f.assignments};
}
export async function planCutover(io,input){
 const s=structuredClone(input);
 checkScope(s);
 const ix=registry(s),m=ix.senderMode,{action,base,tree,rows,counters}=s;
 const f=structuredClone(await io.fence());
 fresh(f);
 const checks=[base,tree,...rows,...counters],owner=ownerActions.includes(action);
 const i=ix.departments.findIndex(d=>d.name===s.who),remote=owner?rows[i]:base;
 const intent=cutoverIntent(s,ix,f),{operation,refs}=intent;
 assert.equal(await io.authorize(structuredClone(intent)),true,'not authorized');
 await current(io,checks);
 const state=inspect(s,ix,f);
 const {phase,allReady,allLegacy,reversible,pending,legacyPending,senderPending}=state;
 fresh(f);
 if(action==='inspect')return {phase,allReady,allLegacy,...state.progress,reversible,legacyPending,senderPending};
 assert(!pending&&stopped(f)&&f.backupsVerified===true,'unresolved operation, backup or writer fence');
 if(['prepare','migrate','activate','resume'].includes(action)){
  assert(f.clientsReady===true&&f.directoryLegacyOnly===true,'clients not ready');
 }
 switch(action){
  case 'prepare':{
   assert(phase==='legacy'&&(allLegacy||allReady),'finish partial preparation first');
   // Pin each starting shape inside the cutover digest. A short cutover never
   // replaces an owner ledger, including when returning to legacy numbering.
   const assignments=f.assignments,origin=ref(base),backups=state.states.map(x=>
    x.modern?{...x.snapshot,staged:true}:x.snapshot);
   const cutoverId=fp([ix.lanes.epoch,origin,ref(tree),counters.map(ref),backups,assignments]);
   ix.lanes.schema=2;
   ix.senderMode={schema:1,phase:'prepared',legacyJob:'DEV-033',assignments,prior:assignments,
    origin,tree:ref(tree),counters:counters.map(ref),backups,cutoverId,initialAssignments:assignments};
   break;
  }
  case 'migrate':assert(phase==='prepared'&&!state.states[i].modern);break;
  case 'activate':assert(phase==='prepared'&&allReady);m.phase='active';break;
  case 'pause':assert(['prepared','active'].includes(phase));m.pausedFrom=phase;m.phase='read-only';break;
  case 'resume':assert(phase==='read-only'&&m.pausedFrom==='active'&&allReady);delete m.pausedFrom;m.phase='active';break;
  case 'restore':assert(phase==='read-only'&&!state.staged&&reversible&&state.states[i].modern,'unsafe restore');break;
  case 'rollback':
   assert(phase==='read-only'&&reversible&&(state.staged?allReady:allLegacy),'unsafe rollback');
   ix.senderPrior=m.assignments;delete ix.senderMode;ix.lanes.schema=1;break;
 }
 const dir=mkdtempSync(join(dirname(remote.path),'cutover-')),path=join(dir,basename(remote.path));
 try{
  if(owner)ownerFile(s,ix,state,operation,path);
  else writeFileSync(path,JSON.stringify(ix)+'\n',{mode:0o600,flag:'wx'});
  const plan=proposal(remote,path,action);
  fresh(f);
  return {...plan,operation,token:f.token,readiness:readiness(f),guards:refs};
 }catch(e){rmSync(dir,{recursive:true,force:true});throw e}
}
// Call immediately before conditional replacement under the same exclusive
// fence. After save require a fresh ID/version+1/hash readback before any
// following step. An unknown result never permits automatic replay.
export async function verifyCutover(io,s,plan){
 s=structuredClone(s);plan=structuredClone(plan);
 const candidate=await planCutover(io,s);
 assert(candidate.request,'read-only operation');
 try{
  const file=candidate.request.file;
  assert.deepEqual({...plan,request:{...plan.request,file}},candidate,'changed cutover plan');
  const remote=[s.base,...s.rows].find(r=>r.id===candidate.request.library_file_id);
  assert.equal(basename(plan.request.file),basename(file));
  assert(lstatSync(plan.request.file).isFile());
  const lease=await io.fence();
  fresh(lease);
  assert(stopped(lease)&&readiness(lease)===candidate.readiness,'lost writer fence');
  await current(io,[s.base,s.tree,...s.rows,...s.counters]);
  fresh(lease);
  return validate({plan,remote});
 }finally{rmSync(dirname(candidate.request.file),{recursive:true,force:true})}
}

// Private CLI for the installed host. The CLI cannot access storage. Only
// the host owns the lease and authorization callbacks and performs CAS.
async function runHost(mode,{s,lease,approved,live,plan}){
 checkScope(s);
 const ix=registry(s);
 fresh(lease);
 assert(lease.authenticated===true&&lease.publishing===false&&lease.epoch===ix.lanes.epoch);
 if(mode==='inventory'){
  const i=ix.departments.findIndex(d=>d.name===s.who);
  return {ids:ix.departments.map(d=>d.library_file_id),counters:ix.lanes.counters.map(c=>c.id),
   ...(s.action==='restore'?{backup:ix.senderMode.backups[i]}:{})};
 }
 if(mode==='intent')return cutoverIntent(s,ix,lease);
 const io={authorize:async a=>fp(a)===fp(approved),fence:async()=>lease,current:async()=>({rows:live})};
 if(mode==='plan')return planCutover(io,s);
 if(mode==='verify')return verifyCutover(io,s,plan);
 assert(mode==='readback'&&s.action!=='inspect');
 const r=[s.base,...s.rows].find(r=>r.id===plan.request.library_file_id);
 assert(r.sha256===plan.after&&r.version===plan.request.expected_current_version+1&&
  approved.target===r.id&&approved.operation===plan.operation&&plan.action===s.action);
 await current(io,[s.base,s.tree,...s.rows,...s.counters]);
 const state=inspect(s,ix,lease);
 assert(!state.pending);
 if(ownerActions.includes(s.action)){
  const i=ix.departments.findIndex(d=>d.name===s.who);
  assert(r.id===s.ownerId&&state.states[i].modern===(s.action==='migrate')&&sealed(r.path).operation===plan.operation);
 }else assert.equal(state.phase,({prepare:'prepared',activate:'active',pause:'read-only',resume:'active',rollback:'legacy'})[s.action]);
 fresh(lease);
 return {status:'verified',phase:state.phase};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{console.log(JSON.stringify(await runHost(process.argv[2],JSON.parse(readFileSync(0,'utf8')))))}
 catch{process.exitCode=1}
}
