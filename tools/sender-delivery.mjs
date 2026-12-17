// DEV-048. The caller supplies verified registry, office, operation scope,
// encryption/seal and Library compare-and-swap adapters. No credentials here.
// Only ever edit private copies, and never call this on a legacy writer.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {basename,dirname,join} from 'node:path';
import {existsSync,lstatSync,mkdtempSync,copyFileSync,chmodSync,readFileSync,rmSync} from 'node:fs';
import {statement,bind,hash,jobVersion,retiredOffice,requireOffice} from './work-ledger.mjs';
import {makeKey,parseKey} from './sender-id.mjs';

export const senderSchema=`
CREATE TABLE IF NOT EXISTS sender_delivery (
 operation TEXT PRIMARY KEY NOT NULL, job TEXT NOT NULL, code TEXT NOT NULL,
 seq INTEGER NOT NULL CHECK(seq>0), key TEXT NOT NULL UNIQUE REFERENCES mail(key),
 request TEXT NOT NULL, phase TEXT NOT NULL CHECK(phase IN ('pending','confirmed')),
 created TEXT NOT NULL, confirmed TEXT, UNIQUE(job,code,seq),
 CHECK((phase='pending' AND confirmed IS NULL) OR (phase='confirmed' AND confirmed IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS sender_unconfirmed ON sender_delivery(phase,job);
CREATE TABLE IF NOT EXISTS sender_deferred_progress (
 operation TEXT PRIMARY KEY NOT NULL REFERENCES sender_delivery(operation), deferred TEXT NOT NULL
);`;
const one=(db,q,...params)=>statement(db,q).get(...params);
const all=(db,q,...params)=>statement(db,q).all(...params);
const run=(db,q,...params)=>statement(db,q).run(...params);
const stamp=()=>new Date().toISOString();
const validStamp=s=>typeof s==='string'&&Number.isFinite(Date.parse(s));
const line=s=>typeof s==='string'&&s.trim()===s&&s.length&&!/[\p{C}\u2028\u2029]/u.test(s);
const department=s=>line(s)&&!retiredOffice(s)&&!/[、,，]/u.test(s);
const unique=a=>a.length===new Set(a).size;
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?
 Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const fingerprint=path=>hash(readFileSync(path));
const locked=(db,keys)=>keys.some(k=>['凍結','本人判断待ち'].includes(one(db,'SELECT state FROM jobs WHERE job=?',k)?.state));
const hasTable=db=>!!one(db,"SELECT 1 FROM sqlite_master WHERE type='table' AND name='sender_delivery'");
function withDB(path,owner,fn,write=false){
 if(write)requireOffice(owner);
 assert(lstatSync(path).isFile()&&['-wal','-journal','-shm'].every(x=>!existsSync(path+x)));
 const db=new DatabaseSync(path,{readOnly:!write});
 try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;');
  assert.deepEqual(all(db,'SELECT id,owner FROM identity').map(x=>[x.id,x.owner]),[[hash(owner).slice(0,16),owner]]);
  if(write)db.exec('BEGIN IMMEDIATE');
  const value=fn(db);
  assert.equal(one(db,'PRAGMA integrity_check').integrity_check,'ok');
  assert.equal(all(db,'PRAGMA foreign_key_check').length,0);
  if(write)db.exec('COMMIT');
  return value;
 }finally{db.close()}
}
function validateProgress(p,owner,job){
 if(p===null)return;
 const fields=['event','job','kind','text','state','expected','decision','next','assignee','hold','resume','artifact'];
 assert(Object.keys(p).every(k=>fields.includes(k)));
 assert([p.event,p.job,p.kind,p.text].every(x=>typeof x==='string'&&x.trim()&&x.length<10000));
 assert((p.job===job||p.job.startsWith(job+'/')&&p.job.length>job.length+1)&&
  !p.event.startsWith('handover-review-')&&!p.job.startsWith('DEV-033/handover-review-'));
 assert(p.expected===null||/^[a-f0-9]{64}$/.test(p.expected));
 assert(p.assignee===undefined||p.assignee===owner);
 assert(['進行中','完了','保留','確認待ち','未着手','本人判断待ち'].includes(p.state));
 if(['保留','確認待ち','本人判断待ち'].includes(p.state))assert(p.hold?.trim()&&p.resume?.trim());
 for(const k of fields.slice(6))assert(p[k]==null||typeof p[k]==='string');
}
// Preserve operation hashes and validate old sender rows without reopening
// a historical route for delivery or replay.
export function senderRequest(input){return normalizeRequest(input)}
function normalizeRequest({owner,ownerId,epoch,code,draft,progress=null,recipientIds,source},archive=false){
 const {caseId,to,subject,body,parents=[]}=draft;
 assert(Object.keys(draft).every(k=>['caseId','to','subject','body','parents'].includes(k)));
 assert(department(owner)&&line(ownerId)&&line(epoch)&&line(code));
 makeKey(caseId,code,1);
 assert(Array.isArray(to)&&to.length&&to.every(department)&&unique([owner,...to]));
 if(!archive){requireOffice(owner,source?.conversationUrl,source);for(const n of to)requireOffice(n)}
 assert(Array.isArray(recipientIds)&&recipientIds.length===to.length&&recipientIds.every(line)&&unique([ownerId,...recipientIds]));
 assert(line(subject)&&typeof body==='string'&&body.trim()&&!/[\r\0]/.test(body)&&!/^(案件\s|送信元\s|宛先\s|過去ログ参照 )/m.test(body));
 assert(Array.isArray(parents)&&unique(parents)&&parents.every(k=>parseKey(k)?.job===caseId));
 validateProgress(progress,owner,caseId);
 const request=canonical({owner,ownerId,epoch,code,draft:{caseId,to,subject,body,parents},progress,recipientIds});
 return {request,operation:hash(JSON.stringify(request))};
}
function originalFor(request,key){
 const {draft:d,owner}=request;
 return ['案件 '+d.caseId+' ／ 便 '+key.split('/')[1]+' ／ 未処理','送信元　'+owner,
  '宛先　'+d.to.join('、'),'件名　'+d.subject,d.body].join('\n');
}
function matchMail(db,request,key,recipient){
 const {draft:d,owner}=request,original=originalFor(request,key),out=recipient===owner;
 const msg=one(db,'SELECT * FROM mail WHERE key=?',key);
 const routes=all(db,'SELECT recipient,direction FROM route WHERE key=? ORDER BY rowid',key);
 const parents=all(db,'SELECT parent,basis FROM edges WHERE key=? ORDER BY rowid',key);
 const receipts=all(db,'SELECT * FROM receipts WHERE key=?',key);
 const ack=one(db,'SELECT * FROM journal WHERE event=?','ack:'+key);
 if(!msg){
  assert(!routes.length&&!parents.length&&!receipts.length&&!ack,'orphaned delivery');
  return false;
 }
 assert(msg.job===d.caseId&&msg.seq===parseKey(key).number&&msg.sender===owner&&msg.subject==='件名　'+d.subject&&
  msg.original===original&&msg.digest===hash(original)&&msg.source==='direct','letter conflict');
 assert.deepEqual(routes.map(r=>[r.recipient,r.direction]),out?d.to.map(n=>[n,'out']):[[recipient,'in']]);
 assert.deepEqual(parents.map(e=>[e.parent,e.basis]),d.parents.map(k=>[k,'明示']));
 if(ack){
  const a=receipts[0];
  assert(!out&&receipts.length===1&&a.recipient===recipient&&a.event===ack.event&&
   ack.kind==='受領'&&ack.job===d.caseId&&ack.source==='owner'&&ack.original.trim()&&
   /^\d{4}-(0[1-9]|1[0-2])$/.test(a.month)&&a.month===ack.recorded.slice(0,7),'receipt mismatch');
 }else assert.equal(receipts.length,0);
 return true;
}
function checkParents(db,draft){
 for(const key of draft.parents){
  const m=one(db,'SELECT job,original,digest FROM mail WHERE key=?',key);
  assert(m?.job===draft.caseId&&m.digest===hash(m.original)&&one(db,'SELECT 1 FROM route WHERE key=?',key),'parent not in owner history');
 }
}
export function verifySenderRow(db,key){
 const row=one(db,'SELECT * FROM sender_delivery WHERE key=?',key);
 assert(row&&row.key===makeKey(row.job,row.code,row.seq)&&validStamp(row.created));
 assert(row.phase==='pending'&&row.confirmed===null||row.phase==='confirmed'&&validStamp(row.confirmed));
 const {request,operation}=normalizeRequest(JSON.parse(row.request),true);
 assert(row.operation===operation&&row.request===JSON.stringify(request)&&request.draft.caseId===row.job&&request.code===row.code);
 assert.equal(one(db,'SELECT owner FROM identity').owner,request.owner);
 assert(matchMail(db,request,key,request.owner));
 checkParents(db,request.draft);
 return {row,request,original:originalFor(request,key)};
}
// Historical deferral is never erased. Only an exact owner journal event
// from the normal, independently authorized progress path clears the flag.
export function deferredProgress(db){
 if(!one(db,"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sender_deferred_progress'"))return [];
 return all(db,'SELECT operation,deferred FROM sender_deferred_progress ORDER BY rowid').map(({operation,deferred})=>{
  const key=one(db,'SELECT key FROM sender_delivery WHERE operation=?',operation)?.key;
  const {row,request}=verifySenderRow(db,key),p=request.progress;
  assert(row.phase==='confirmed'&&p&&validStamp(deferred));
  const j=one(db,'SELECT * FROM journal WHERE event=?','job:'+p.event);
  const fields=[p.state,p.decision,p.next,p.assignee||request.owner,p.hold,p.resume,p.artifact].map(x=>x??null);
  const done=j&&j.job===p.job&&j.kind===p.kind&&j.source==='owner'&&j.original===JSON.stringify({text:p.text,fields});
  return {key,operation,deferred,job:p.job,event:p.event,status:done?'recorded':j?'conflict':'waiting'};
 });
}
function insert(db,request,key,recipient){
 assert(!matchMail(db,request,key,recipient),'duplicate route');
 const {draft:d,owner}=request,original=originalFor(request,key);
 run(db,'INSERT INTO mail(key,job,seq,sender,subject,original,digest,source) VALUES(?,?,?,?,?,?,?,?)',
  key,d.caseId,parseKey(key).number,owner,'件名　'+d.subject,original,hash(original),'direct');
 for(const to of recipient===owner?d.to:[recipient])
  run(db,'INSERT INTO route VALUES(?,?,?)',key,to,recipient===owner?'out':'in');
 for(const parent of d.parents)run(db,'INSERT INTO edges VALUES(?,?,?)',key,parent,'明示');
 // reserve verifies the full sender row, including this envelope, below.
 if(recipient!==owner)assert(matchMail(db,request,key,recipient));
}
function reserve(db,request,operation){
 const {owner,draft:d,code,progress}=request;
 db.exec(senderSchema);
 assert(!locked(db,[d.caseId,...d.parents]),'protected sender');
 checkParents(db,d);
 const seq=one(db,'SELECT count(*) AS n,coalesce(max(seq),0) AS last FROM sender_delivery WHERE job=? AND code=?',d.caseId,code);
 assert.equal(seq.n,seq.last,'sender sequence gap');
 const key=makeKey(d.caseId,code,seq.last+1);
 if(progress){
  const job=one(db,'SELECT * FROM jobs WHERE job=?',progress.job);
  assert(jobVersion(job)===progress.expected&&(!job||job.assignee===owner)&&!locked(db,[progress.job]));
  assert(!one(db,'SELECT 1 FROM journal WHERE event=?','job:'+progress.event));
 }
 insert(db,request,key,owner);
 run(db,"INSERT INTO sender_delivery VALUES(?,?,?,?,?,?,'pending',?,NULL)",operation,d.caseId,code,seq.last+1,key,JSON.stringify(request),stamp());
 if(progress?.job!==d.caseId)run(db,'INSERT OR IGNORE INTO jobs(job,state,assignee) VALUES(?,?,?)',d.caseId,'状態未確認',owner);
 verifySenderRow(db,key);
 return key;
}

// resolve(name) must pin the verified, active registry ID. authorize receives
// the exact request and operation before each write. read must validate the
// owner's lane seal, name, epoch, version and live fixed ID. commit must use
// the Ledger writer, authenticate the source again and check ALL guards
// including current registry/office, then CAS the exact staged bytes.
async function dispatch(host,input,mode){
 const {owner,ownerId,epoch,code}=input;
 const recovery=mode!=='send',stats={reads:0,saves:0,readbacks:0};
 let operation=input.operation,request,key,phase='authorize';
 const respond=(status,more={})=>({status,operation,key,stats,...more});
 const grant=async(extra={})=>{
  assert.equal(await host.authorize(structuredClone({owner,ownerId,epoch,code,operation,mode,phase,key,request,...extra})),true,'authority required');
 };
 const read=async(name,id,readback=false)=>{
  assert.equal(await host.resolve(name),id);
  if(readback)stats.readbacks++;else stats.reads++;
  const r=await host.read(name);
  assert(r.owner===name&&r.id===id&&Number.isSafeInteger(r.version)&&r.version>=0&&r.sha256===fingerprint(r.path),'unverified read');
  // Each read is immediately consumed by a checked withDB below. Do not
  // open the same file once more just to run an empty callback.
  return r;
 };
 const save=async(previous,guards,edit)=>{
  const name=previous.owner;
  await grant({target:name,previous});
  const dir=mkdtempSync(join(dirname(previous.path),'sender-')),path=join(dir,basename(previous.path));
  try{
   copyFileSync(previous.path,path,1);chmodSync(path,0o600);
   assert.equal(fingerprint(path),previous.sha256);
   edit(path);
   assert.equal(await host.seal({path,previous,operation,owner:name,phase}),true,'seal required');
   const sha256=fingerprint(path);
   await grant({target:name,previous,guards,sha256});
   stats.saves++;
   let receipt;
   try{receipt=await host.commit({expected:previous,guards,owner:name,phase,operation,path,sha256})}
   catch{receipt=null}
   // A missing or ambiguous response never authorizes a retry. Recovery
   // starts by reading the immutable operation in the sender's ledger.
   const fresh=await read(name,previous.id,true);
   assert(receipt?.id===fresh.id&&receipt.version===previous.version+1&&fresh.version===receipt.version&&
    receipt.sha256===sha256&&fresh.sha256===sha256,'unverified write');
   return fresh;
  }finally{rmSync(dir,{recursive:true,force:true})}
 };
 try{
  assert(['resolve','authorize','read','seal','commit'].every(k=>typeof host[k]==='function'));
  assert(department(owner)&&line(ownerId)&&line(epoch)&&line(code));
  requireOffice(owner,input.source?.conversationUrl,input.source);
  if(recovery)assert(['inspect','resume','finish'].includes(mode)&&/^[a-f0-9]{64}$/.test(operation));
  else{
   const names=input.draft.to;
   assert(Array.isArray(names)&&names.length&&names.every(department)&&unique([owner,...names]));
   for(const name of names)requireOffice(name);
   ({request,operation}=senderRequest({...input,recipientIds:await Promise.all(names.map(n=>host.resolve(n)))}));
  }
  await grant();
  phase='source';
  let source=await read(owner,ownerId);
  const checkLocks=(db,d,k,progress)=>{
   const targets=[d.caseId,k,...d.parents];
   assert(!locked(db,progress?[...targets,progress.job]:targets),'protected source');
  };
  let existing=withDB(source.path,owner,db=>{
   const prior=hasTable(db)&&one(db,'SELECT key FROM sender_delivery WHERE operation=?',operation);
   if(prior){
    const entry=verifySenderRow(db,prior.key);
    if(recovery)checkLocks(db,entry.request.draft,prior.key,entry.request.progress);
    return entry;
   }
   if(recovery)throw Error('unknown original operation');
   const d=request.draft;
   const duplicate=all(db,'SELECT DISTINCT key,original FROM sent WHERE job=? AND sender=? AND subject=?',d.caseId,owner,'件名　'+d.subject)
    .find(m=>m.original.split('\n').slice(4).join('\n')===d.body&&
     JSON.stringify(m.original.split('\n')[2].slice(3).split('、').sort())===JSON.stringify([...d.to].sort()));
   assert(!duplicate,'different operation for same delivery');
  });
  if(existing){
   key=existing.row.key;
   request=existing.request;
   for(const name of request.draft.to)requireOffice(name);
   assert(request.owner===owner&&request.ownerId===ownerId&&request.epoch===epoch&&request.code===code);
   await grant();
   if(!recovery)return respond('already_sent',{confirmed:existing.row.phase==='confirmed',retry:false});
  }else{
   phase='reserve';
   source=await save(source,[],p=>{key=withDB(p,owner,db=>reserve(db,request,operation),true)});
   existing=withDB(source.path,owner,db=>{
    const result=verifySenderRow(db,key);
    checkLocks(db,request.draft,key,request.progress);
    return result;
   });
   assert(existing.row.operation===operation&&existing.row.phase==='pending');
  }
  const d=request.draft,progress=request.progress;
  const targets=[d.caseId,key,...d.parents];
  phase='inspect';
  // Validate EVERY recipient before repairing the first gap.
  const destinations=[],missing=[];
  for(const [i,name] of d.to.entries()){
   const target=await read(name,request.recipientIds[i]);
   const found=withDB(target.path,name,db=>{
    const ok=matchMail(db,request,key,name);
    if(!ok)assert(!locked(db,targets),'protected recipient');
    return ok;
   });
   if(!found)missing.push(name);
   destinations.push(target);
  }
  if(existing.row.phase==='confirmed'){
   assert.equal(missing.length,0,'confirmed route missing');
   const deferred=progress&&withDB(source.path,owner,db=>deferredProgress(db).find(r=>r.operation===operation));
   return respond('verified',{rechecked:true,original:existing.original,alreadyConfirmed:true,...(deferred?{deferred}:{})});
  }
  if(mode==='inspect')return respond('checked',{missing,delivered:!missing.length,resumable:!!missing.length});
  if(mode==='finish'&&missing.length)return respond('reconcile',{phase,retry:false,missing});
  phase='deliver';
  for(const name of missing){
   const i=d.to.indexOf(name);
   destinations[i]=await save(destinations[i],[source],p=>withDB(p,name,db=>insert(db,request,key,name),true));
   assert(withDB(destinations[i].path,name,db=>matchMail(db,request,key,name)));
  }
  phase='confirm';
  const postpone=recovery&&host.deferProgress===true&&!!progress;
  source=await save(source,destinations,p=>{
   withDB(p,owner,db=>{
    const {row}=verifySenderRow(db,key);
    assert(row.phase==='pending'&&row.operation===operation);
    assert.equal(run(db,"UPDATE sender_delivery SET phase='confirmed',confirmed=? WHERE operation=? AND phase='pending'",stamp(),operation).changes,1);
    if(postpone){
     db.exec(senderSchema);
     run(db,'INSERT INTO sender_deferred_progress VALUES(?,?)',operation,stamp());
    }
   },true);
   // This is still an isolated staging file. Authority and optimistic job
   // version are rechecked. No progress can persist separately from delivery.
   if(progress&&!postpone)bind(owner,p).batch([],[progress]);
  });
  const deferred=withDB(source.path,owner,db=>{
   const {row}=verifySenderRow(db,key);
   assert(row.phase==='confirmed'&&row.operation===operation);
   if(postpone){
    const entry=deferredProgress(db).find(r=>r.operation===operation);
    assert(entry);return entry;
   }
   if(progress)assert(one(db,'SELECT 1 FROM journal WHERE job=? AND event=?',progress.job,'job:'+progress.event));
  });
  return respond('verified',{rechecked:true,original:existing.original,...(deferred?{deferred}:{}),
   stamps:[source,...destinations].map(r=>[r.owner,r.version])});
 }catch{
  return respond('reconcile',{phase,retry:false});
 }
}
export const sendBySender=(host,input)=>dispatch(host,structuredClone(input),'send');
export const recoverBySender=(host,input)=>{
 assert(['inspect','resume','finish'].includes(input.mode));
 return dispatch(host,structuredClone(input),input.mode);
};
