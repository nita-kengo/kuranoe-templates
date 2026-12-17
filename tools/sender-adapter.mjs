// Node-side adapter for opt-in sender numbering. It has no Library
// credentials. The trusted host supplies read(id), current(receipts),
// replaceLane(plan,remote,guards,operation) and an independent authorization
// check for this specific request. Never deserialize those callbacks or the
// source binding from a letter. The writer must recheck guards at CAS time.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {basename} from 'node:path';
import {chmodSync,existsSync,lstatSync,readFileSync} from 'node:fs';
import policy from './project-policy.cjs';
import {requireOffice,hash,statement} from './work-ledger.mjs';
import {registry,hydrate,seal,checkOffice,officeCandidate,validate} from './ledger-lanes.mjs';
import {senderCodes} from './sender-id.mjs';
import {sendBySender,recoverBySender,verifySenderRow} from './sender-delivery.mjs';
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const direct=s=>typeof s==='string'&&/^https:\/\/chatgpt\.com\/c\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
const permitted=(obj,keys)=>Object.keys(obj).every(k=>keys.includes(k));
function inspectFile(r,fn,shape=true){
 const db=new DatabaseSync(r.path,{readOnly:true});
 try{
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
  if(!shape)return fn(db);
  // Reject old UNIQUE(job,seq) and unknown write triggers. Migration is
  // a separately fenced administrative operation, never a send side effect.
  const indexes=db.prepare('PRAGMA index_list(mail)').all();
  assert(indexes.every(i=>!i.unique||i.origin==='pk')&&indexes.some(i=>i.name==='mail_job_sender_seq'));
  assert.deepEqual(db.prepare('PRAGMA index_info(mail_job_sender_seq)').all().map(x=>x.name),['job','sender','seq']);
  assert(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger'").get());
  return fn(db);
 }finally{db.close()}
}
const clock=expiresAt=>assert(Number.isSafeInteger(expiresAt)&&Date.now()<expiresAt,'expired request');
function scopeCheck({binding:b,origin:o,stamp,expiresAt},input){
 clock(expiresAt);
 assert(stamp===policy.current().stamp&&b?.pins?.idx&&b.pins.org&&b.ownerId&&b.who&&!b.titleHint&&o&&direct(b.url)&&
  !o.stopped&&!o.revoked&&!o.appointment&&!o.test&&!o.quoted&&!o.inEnvelope&&!o.awaitingNumber);
 const h=o.succession,r=o.senderReceipt;
 requireOffice(b.who,o.conversationUrl??b.url,o);
 assert(o.kind==='manual'&&o.designatedOwner===b.who&&direct(o.conversationUrl));
 if(input.mode==='send'){
  assert(permitted(input,['mode','draft','progress'])&&input.draft&&!h&&!r);
 }else{
  assert(permitted(input,['mode','operation'])&&['inspect','resume','finish'].includes(input.mode)&&hex(input.operation));
  if(h){
   assert(!r&&!o.acting&&b.pending===true&&!b.confirmedUrl&&h.ownerId===b.ownerId&&
    (h.expectedOffice===null||hex(h.expectedOffice))&&o.conversationUrl!==b.url&&
    h.observation?.opened?.userMatched===true&&!h.observation.opened.quoted&&!h.observation.opened.forwarded);
   return;
  }
  // A host-owned receipt from this conversation only authorizes looking up
  // a prior operation. Never reserve when the source row cannot be proved.
  assert(r&&r.owner===b.who&&r.ownerId===b.ownerId&&r.conversationUrl===o.conversationUrl&&
   r.operation===input.operation&&r.request);
 }
 if(o.acting)assert(o.acting===true&&b.pending===true&&!b.confirmedUrl&&o.conversationUrl!==b.url);
 else assert(!b.pending&&b.url===o.conversationUrl&&(b.confirmedUrl===undefined||b.confirmedUrl===b.url));
}
function ordinary(d){
 // Keep the whole directory case on the former route during cutover.
 assert(d.caseId!=='DEV-033'&&!/^(?:通常交代届|交代届|着任届|新設届|新設着任届|後継URL補足|新設照合)/u.test(d.subject)&&
  !/^新設照合　/mu.test(d.body),'directory route required');
}
export async function dispatchSender(io,scope,input){
 try{
  scope=structuredClone(scope);input=structuredClone(input);
  scopeCheck(scope,input);
  const {binding:b,origin:o,stamp,expiresAt}=scope;
  const mode=input.mode,owner=b.who,ownerId=b.ownerId;
  for(const k of ['read','current','replaceLane','authorize'])assert.equal(typeof io[k],'function');
  if(mode==='send')ordinary(input.draft);
  const [base,tree]=await Promise.all([io.read(b.pins.idx),io.read(b.pins.org)]);
  const s={who:owner,url:b.url,ownerId,pins:b.pins,pending:b.pending,confirmedUrl:b.confirmedUrl,source:o,stamp,base,tree};
  const ix=registry(s),m=ix.senderMode;
  assert(ix.lanes?.schema===2&&m?.schema===1&&m.phase==='active'&&Array.isArray(m.prior));
  const codes=senderCodes(ix.departments,m.assignments,m.prior),code=codes[owner],epoch=ix.lanes.epoch;
  const department=name=>{
   const d=ix.departments.find(x=>x.name===name);
   assert(d&&!d.retirement&&!d.frozen&&d.name!=='ThreadDeck'&&Object.hasOwn(codes,name));
   requireOffice(name,d.url,d,ix.taskRegistry);
   return d;
  };
  const current=async required=>{
   const {rows}=await io.current(required);
   assert(Array.isArray(rows)&&rows.length===required.length);
   for(const r of required){
    const hits=rows.filter(x=>x.id===r.id),a=hits[0];
    assert(hits.length===1&&a.version===r.version&&a.file===basename(r.path)&&(!a.sha256||a.sha256===r.sha256));
   }
   clock(expiresAt);
  };
  // One dispatch, one pinned roster. Reuse only a closed, identical revision.
  // Never memoize authorization, CAS, a write result or a delivery decision.
  const checked=new Map();
  const inspect=(name,r)=>{
   const dept=department(name);
   assert(r.id===dept.library_file_id&&basename(r.path)===dept.file&&
    Number.isSafeInteger(r.version)&&r.version>=0&&hex(r.sha256));
   const closed=()=>assert(lstatSync(r.path).isFile()&&
    ['-wal','-shm','-journal'].every(ext=>!existsSync(r.path+ext)),'open snapshot');
   closed();
   const hit=checked.get(name);
   if(hit&&hit.version===r.version&&hit.digest===r.sha256){
    assert.equal(hash(readFileSync(r.path)),hit.digest,'changed snapshot');
    return hit.value;
   }
   const verified=hydrate(ix,dept,r);
   inspectFile(r,()=>{});
   if(name===owner){
    if(!o.succession){
     assert(!department(owner).handoverPending||o.acting);
     checkOffice(s,r);
    }else{
     const {active,prior}=officeCandidate({...s,ledger:r},ix);
     assert(!active&&o.succession.expectedOffice===(prior?.operation??null),'successor fence changed');
     if(department(owner).handoverPending)assert(prior&&prior.to!==b.url);
    }
   }
   closed();
   assert.equal(hash(readFileSync(r.path)),r.sha256,'changed during inspection');
   const value={pairs:verified.pairs};
   checked.set(name,{version:r.version,digest:r.sha256,value});
   return value;
  };
  const read=async name=>{
   const r=await io.read(department(name).library_file_id);
   inspect(name,r);return {...r,owner:name};
  };
  const source=await read(owner);
  const recovery=mode!=='send';
  let original;
  if(recovery){
   original=inspectFile(source,db=>{
    const row=db.prepare('SELECT key FROM sender_delivery WHERE operation=?').get(input.operation);
    assert(row);return verifySenderRow(db,row.key);
   });
   const r=original.request;
   assert(r.owner===owner&&r.ownerId===ownerId&&r.code===code&&r.epoch===epoch);
   if(!o.succession)assert.deepEqual(o.senderReceipt.request,r);
   assert.deepEqual(r.recipientIds,r.draft.to.map(n=>department(n).library_file_id));
  }
  const draft=original?.request.draft??input.draft;
  ordinary(draft);
  assert(Array.isArray(draft.to)&&draft.to.length&&new Set([owner,...draft.to]).size===1+draft.to.length);
  const snapshots=new Map([[owner,source]]);
  let operation=input.operation,reviewed=original?.request,key=original?.row.key;
  const authorize=async ctx=>{
   scopeCheck(scope,input);
   assert(ctx.mode===mode&&ctx.owner===owner&&ctx.ownerId===ownerId&&ctx.epoch===epoch&&ctx.code===code&&hex(ctx.operation));
   operation??=ctx.operation;assert.equal(operation,ctx.operation);
   reviewed??=ctx.request;
   assert(reviewed);
   if(ctx.request)assert.deepEqual(ctx.request,reviewed);
   key??=ctx.key;
   if(ctx.key)assert.equal(ctx.key,key);
   if(ctx.target){
    assert(mode!=='inspect'&&(!recovery||ctx.phase!=='reserve'));
    if(ctx.phase==='deliver')assert(draft.to.includes(ctx.target)&&mode!=='finish');
    else assert(ctx.target===owner&&['reserve','confirm'].includes(ctx.phase));
   }
   const ok=await io.authorize(structuredClone({scope,input,operation,phase:ctx.phase,target:ctx.target,
    request:reviewed,key}));
   clock(expiresAt);return ok===true;
  };
  const identity={owner,ownerId,code,epoch};
  const host={
   deferProgress:!!o.succession,
   resolve:n=>department(n).library_file_id,
   authorize:async ctx=>{
    if(!await authorize(ctx))return false;
    if(ctx.phase==='authorize'){
     // Refuse unmigrated or unreadable participants before reserving.
     for(const n of draft.to)snapshots.set(n,await read(n));
     const names=[draft.caseId,...(draft.parents??[])];
     for(const [name,r] of snapshots){
      inspect(name,r);
      inspectFile(r,db=>{
       for(const name of names){
        const state=statement(db,'SELECT state FROM jobs WHERE job=?').get(name)?.state;
        assert(!['凍結','本人判断待ち'].includes(state));
       }
      },false);
     }
     await current([base,tree,...snapshots.values()]);
    }
    return true;
   },
   read:async name=>{
    const r=snapshots.get(name)??await read(name);
    snapshots.delete(name);inspect(name,r);
    return r;
   },
   seal:async({path,previous,operation:id,owner:name,phase})=>{
    assert(id===operation&&mode!=='inspect'&&(!recovery||phase!=='reserve')&&previous.owner===name);
    const {pairs}=inspect(name,previous),version=previous.version+1;
    seal(path,{epoch,owner:name,id:previous.id,version,previous:previous.sha256,operation:id,pairs});
    return true;
   },
   commit:async({expected,guards,owner:name,phase,operation:id,path,sha256})=>{
    assert(id===operation&&mode!=='inspect'&&expected.owner===name);
    const plan={phase:'lane',action:'send',before:expected.sha256,after:sha256,
     request:{file:path,library_file_id:expected.id,expected_current_version:expected.version}};
    inspect(name,{path,sha256,id:expected.id,version:expected.version+1});
    validate({plan,remote:expected});
    const required=[base,tree,...guards];
    await current([expected,...required]);
    assert(await authorize({...identity,operation:id,phase,target:name,mode,request:original?.request}));
    chmodSync(path,0o400);
    const saved=await io.replaceLane(plan,expected,required,id);
    // replaceLane already did the fixed-ID readback. Consume it once.
    assert(saved.path!==path&&saved.id===expected.id&&saved.version===expected.version+1&&saved.sha256===sha256);
    inspect(name,saved);snapshots.set(name,{...saved,owner:name});return saved;
   }
  };
  return await (recovery?recoverBySender(host,{...identity,...input}):sendBySender(host,{...identity,draft,progress:input.progress}));
 }catch{return {status:'stopped',retry:false}}
}
