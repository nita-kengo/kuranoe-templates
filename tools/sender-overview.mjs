// Read-only reconciliation for a verified, same-generation overview. The
// ordinary delivery and inbox paths do not need every department's ledger.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {existsSync,lstatSync,readFileSync} from 'node:fs';
import {basename} from 'node:path';
import {filename,hash,retiredOffice} from './work-ledger.mjs';
import {senderSnapshotDigest} from './ledger-overview.mjs';
import {makeKey,parseKey} from './sender-id.mjs';
import {verifySenderRow} from './sender-delivery.mjs';
import tasks from './task-origin.cjs';

const json=JSON.stringify;
const distinct=xs=>new Set(xs).size;
const routeId=(key,recipient)=>json([key,recipient]);
const month=/^\d{4}-(?:0[1-9]|1[0-2])$/;
function scan(d,r,codes,owners,senders,received,history,copies){
 const owner=d.name;
 assert(r?.id===d.library_file_id&&r.id&&r.version===d.version&&Number.isSafeInteger(d.version)&&d.version>=0);
 assert(r.sha256===d.sha256&&basename(r.path)===d.file&&d.file===filename(owner)&&lstatSync(r.path).isFile());
 const sealed=()=>!['-wal','-journal','-shm'].some(s=>existsSync(r.path+s))&&hash(readFileSync(r.path))===d.sha256;
 assert(sealed());
 const db=new DatabaseSync(r.path,{readOnly:true});
 try{
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
  const all=q=>db.prepare(q).all();
  assert.deepEqual(all('SELECT id,owner FROM identity').map(x=>[x.id,x.owner]),[[hash(owner).slice(0,16),owner]]);
  assert.equal(all('PRAGMA foreign_key_check').length,0);
  // The recipient ledger is authoritative. Imported legacy receipts can
  // also exist in the sender ledger and must never be counted twice.
  const ack=new Set(),directEvents=new Set();
  for(const a of all(`SELECT a.key,a.recipient,a.month,a.event,j.kind,j.recorded,j.job,j.source AS origin,j.original,m.source,m.job AS letterJob,
    m.sender FROM receipts a JOIN journal j USING(event) JOIN mail m USING(key)`)){
   assert(month.test(a.month)&&a.month===a.recorded.slice(0,7)&&a.job===a.letterJob);
   const record=json([a.key,a.recipient,a.month,a.event,hash(a.original)]);
   if(a.recipient!==owner){
    assert(a.source!=='direct'&&a.sender===owner&&owners.has(a.recipient));
    copies.add(record);
    continue;
   }
   if(a.source==='direct'||a.event.startsWith('ack:')){
    assert(a.event==='ack:'+a.key&&a.kind==='受領'&&a.origin==='owner'&&a.original.trim()&&!ack.has(a.key));
    directEvents.add(a.event);
   }else history.add(record);
   ack.add(a.key);
  }
  for(const {event} of all("SELECT event FROM journal WHERE event GLOB 'ack:*'"))assert(directEvents.has(event));
  const refs=new Map();
  for(const {key,parent,basis} of all('SELECT key,parent,basis FROM edges ORDER BY key,parent,basis')){
   if(!refs.has(key))refs.set(key,[]);
   refs.get(key).push([parent,basis]);
  }
  const phases=new Map();
  if(all("SELECT 1 FROM sqlite_schema WHERE name='sender_delivery' AND type='table'").length){
   for(const {key} of all('SELECT key FROM sender_delivery')){
    const {row,request}=verifySenderRow(db,key);
    assert(row.code===codes[owner]&&request.ownerId===r.id);
    assert.deepEqual(request.recipientIds,request.draft.to.map(n=>owners.get(n).library_file_id));
    phases.set(key,row.phase);
   }
  }
  assert(!db.prepare('SELECT key FROM mail WHERE NOT EXISTS (SELECT 1 FROM route WHERE route.key=mail.key) LIMIT 1').get());
  const pending=[];
  let incoming=0;
  const outKeys=new Set(),legacyRoutes=new Map();
  for(const m of all(`SELECT m.*,r.recipient,r.direction FROM mail m JOIN route r USING(key) ORDER BY m.rowid,r.rowid`)){
   const {job,number,code}=parseKey(m.key);
   assert(job===m.job&&number===m.seq&&hash(m.original)===m.digest&&owners.has(m.recipient)&&owners.has(m.sender));
   if(code!==null)assert(codes[m.sender]===code&&m.source==='direct');
   const k=routeId(m.key,m.recipient);
   const fingerprint=json([m.sender,m.digest,m.source,m.subject,refs.get(m.key)??[]]);
   const route={key:m.key,sender:m.sender,recipient:m.recipient};
   if(m.direction==='out'){
    assert(m.sender===owner&&!senders.has(k));
    assert((code!==null)===phases.has(m.key));
    if(code===null&&m.source==='direct'){
     if(!legacyRoutes.has(m.key)){
      const [header,from,to,subject]=m.original.split('\n',4);
      assert.equal(header,'案件 '+job+' ／ 便 '+String(number).padStart(2,'0')+' ／ 未処理');
      assert(from==='送信元　'+owner&&subject===m.subject&&to.startsWith('宛先　'));
      legacyRoutes.set(m.key,new Set(to.slice(3).split('、')));
     }
     assert(legacyRoutes.get(m.key).delete(m.recipient));
    }
    outKeys.add(m.key);
    senders.set(k,{route,fingerprint,phase:phases.get(m.key)});
   }else{
    assert(m.direction==='in'&&m.recipient===owner&&!received.has(k));
    incoming++;
    const accepted=ack.delete(m.key);
    if(!accepted)pending.push(m.key);
    received.set(k,{route,fingerprint,accepted});
   }
  }
  assert(!ack.size&&[...phases.keys()].every(k=>outKeys.has(k)));
  assert([...legacyRoutes.values()].every(to=>!to.size));
  assert.equal(d.incoming,incoming);
  assert.equal(d.sent,outKeys.size);
  assert.equal(d.received,incoming-pending.length);
  assert.equal(d.pending,pending.length);
  assert.deepEqual(d.pendingKeys,pending);
  assert.equal(d.cases,distinct(pending.map(k=>parseKey(k).job)));
 }finally{db.close()}
 assert(sealed());
}
export function readSenderOverview(index,rows,codes){
 let context='全体';
 try{
  const ds=index.departments;
  assert(Array.isArray(ds)&&ds.length&&Array.isArray(rows)&&rows.length===ds.length);
  const owners=new Map(ds.map(d=>[d.name,d])),senders=new Map(),received=new Map();
  const history=new Set(),copies=new Set(),excluded=new Set(),skipped=new Set();
  assert(owners.size===ds.length&&distinct(ds.map(d=>d.library_file_id))===ds.length);
  const registered=Object.values(codes);
  assert(distinct(registered)===registered.length&&registered.length===ds.length);
  for(const [i,d] of ds.entries()){
   context=d.name;
   assert(Object.hasOwn(codes,d.name)&&typeof codes[d.name]==='string');
   makeKey('ID-1',codes[d.name],1);
   if(tasks.isAuxiliary(d.name,d.url,d,index.taskRegistry)){
    excluded.add(d.name);
    if(d.auxiliarySkipped===true){
     assert(rows[i]===null&&d.pending===0&&d.pendingKeys.length===0&&d.incoming===0&&d.received===0&&d.sent===0);
     skipped.add(d.name);
     continue;
    }
   }
   scan(d,rows[i],codes,owners,senders,received,history,copies);
  }
  context='全体';
  // A series projection has no task database. An independent full audit still
  // reconciles every old route, including copies of pre-migration receipts.
  assert([...copies].every(row=>skipped.has(JSON.parse(row)[1])||history.has(row)));
  const sources=new Map();
  for(const {route,fingerprint} of senders.values()){
   if(sources.has(route.key))assert.equal(sources.get(route.key),fingerprint);
   sources.set(route.key,fingerprint);
  }
  const unreceived=[],undelivered=[];
  // Map insertion order is the recipient's mail.rowid order, not the
  // outbound sequence number. The receipt of one addressee has no effect
  // on other routes, on a namesake old number or on completion of a job.
  for(const [k,{route,fingerprint,accepted}] of received){
   context=route.recipient;
   if(!skipped.has(route.sender))assert(senders.get(k)?.fingerprint===fingerprint);
   if(!accepted&&!retiredOffice(route.recipient)&&!excluded.has(route.recipient))unreceived.push(route);
  }
  for(const [k,{route,phase}] of senders)if(!received.has(k)){
   context=route.recipient;
   if(skipped.has(route.recipient))continue;
   assert.equal(phase,'pending');
   assert(!retiredOffice(route.recipient));
   if(!excluded.has(route.recipient)&&!excluded.has(route.sender))undelivered.push(route);
  }
  const counts=ds.filter(d=>!excluded.has(d.name)).map(({name})=>{
   const entries=unreceived.filter(m=>m.recipient===name);
   return [name,entries.length,distinct(entries.map(m=>parseKey(m.key).job))];
  });
  const keys=unreceived.map(m=>m.key);
  const total={deliveries:keys.length,letters:distinct(keys),cases:distinct(keys.map(k=>parseKey(k).job))};
  const body={status:'checked',total,counts,unreceived,undelivered,unknown:[]};
  return {...body,digest:senderSnapshotDigest(index,body)};
 }catch{
  // No outbox-only inference on an incomplete snapshot. Never leak paths,
  // raw messages, private IDs or internal SQLite errors into the report.
  return {status:'unconfirmed',total:null,counts:null,unreceived:null,undelivered:null,unknown:[context]};
 }
}
