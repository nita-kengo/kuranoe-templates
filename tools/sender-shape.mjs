// A schema change does not authorize sender numbering. During legacy operation
// both ledger shapes are valid, but no sender-specific record may exist yet.
import recordInput from './record-input.cjs';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {existsSync,lstatSync} from 'node:fs';
import {senderSchema} from './sender-delivery.mjs';
import {parseKey} from './sender-id.mjs';

const senderObjects=db=>db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE lower(name) GLOB 'sender_*' ORDER BY name").all();
let schema;
function expected(){
 if(!schema){
  const db=new DatabaseSync(':memory:');
  try{db.exec(senderSchema);schema=senderObjects(db)}finally{db.close()}
 }
 return schema;
}
export function ledgerShape(db){
 recordInput.checkGuards(db);
 assert(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='mail_next'").get(),'unfinished migration or trigger');
 const objects=senderObjects(db),modern=objects.length>0;
 assert.deepEqual(objects,modern?expected():[],'unknown sender schema');
 const cols=db.prepare('PRAGMA table_xinfo(mail)').all();
 assert.deepEqual(cols.map(x=>x.name),['key','job','seq','sender','subject','original','digest','source']);
 assert(cols.every((x,i)=>x.type===(i===2?'INTEGER':'TEXT')&&!x.hidden&&
  (i===0?x.pk===1:x.notnull===1&&!x.pk)),'invalid mail schema');
 const indexes=db.prepare('PRAGMA index_list(mail)').all();
 assert(indexes.length===2&&indexes.filter(x=>x.origin==='pk').length===1,'unknown mail indexes');
 for(const i of indexes){
  const columns=db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(i.name).map(x=>x.name);
  if(i.origin==='pk')assert.deepEqual(columns,['key']);
  else{
   assert(!i.partial&&(modern?i.name==='mail_job_sender_seq'&&!i.unique:i.origin==='u'&&i.unique),'inconsistent mail constraint');
   assert.deepEqual(columns,modern?['job','sender','seq']:['job','seq']);
  }
 }
 return modern;
}
export function stagedLedger(path){
 assert(lstatSync(path).isFile()&&!['-wal','-shm','-journal'].some(s=>existsSync(path+s)),'open snapshot');
 const db=new DatabaseSync(path,{readOnly:true});
 try{
  db.exec('PRAGMA trusted_schema=OFF;PRAGMA query_only=ON;BEGIN');
  const modern=ledgerShape(db);
  if(modern){
   assert(!db.prepare('SELECT 1 FROM sender_delivery LIMIT 1').get()&&
    !db.prepare('SELECT 1 FROM sender_deferred_progress LIMIT 1').get(),'sender records in legacy mode');
  }
  for(const r of db.prepare('SELECT key,job,seq FROM mail').all()){
   const k=parseKey(r.key);
   assert(k.code===null&&k.job===r.job&&k.number===r.seq,'non-legacy mail');
  }
  return modern;
 }finally{db.close()}
}
