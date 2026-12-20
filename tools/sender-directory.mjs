// A new office owns its initial file. No remote operations and no in-place
// upgrades. An existing file always needs its original identity and history.
import recordInput from './record-input.cjs';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {basename,dirname,join} from 'node:path';
import {chmodSync,existsSync,linkSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {bareTitle,filename,hash,init,inspect,retiredOffice,requireOffice} from './work-ledger.mjs';
import {verifyRoster} from './ledger-overview.mjs';
import {senderSchema} from './sender-delivery.mjs';
import {migrateMail} from './sender-migration.mjs';

const senderTables=db=>db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name GLOB 'sender_*' ORDER BY name").all();
// The caller has already checked the identity, version, seal and source.
// This check is read-only, including on replay of a delivered announcement.
export function checkInitialSchema(db,ix){
 if(ix.lanes?.schema!==2&&!ix.senderMode)return;
 assert(ix.lanes?.schema===2&&ix.senderMode?.schema===1&&ix.senderMode.phase==='active','inactive sender directory');
 const expected=new DatabaseSync(':memory:');
 try{
  expected.exec(senderSchema);
  assert.deepEqual(senderTables(db),senderTables(expected),'unverified initial sender schema');
 }finally{expected.close()}
 const indexes=db.prepare('PRAGMA index_list(mail)').all();
 const columns=i=>db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(i.name).map(x=>x.name).join(',');
 assert(indexes.length===2&&indexes.some(i=>i.origin==='pk'&&columns(i)==='key')&&
  indexes.some(i=>i.name==='mail_job_sender_seq'&&!i.unique&&!i.partial&&columns(i)==='job,sender,seq'),
  'unmigrated initial mail');
 recordInput.checkGuards(db,'unknown initial trigger: 案件記録制約の定義が不一致');
 assert(!db.prepare('SELECT 1 FROM sender_delivery UNION ALL SELECT 1 FROM sender_deferred_progress LIMIT 1').get(),
  'unregistered sender activity');
}

// Pass the verified, complete index and directory text. Only link the finished
// private file into place after checking the schema, identity and integrity.
export function initOffice(path,owner,ix,tree,source){
 requireOffice(owner,source?.conversationUrl??source?.url,source,ix.taskRegistry);
 assert(ix.mode==='direct'&&ix.cutover?.at&&!ix.operation&&hash(tree)===ix.org_sha256,'unconfirmed directory');
 verifyRoster(ix,tree);
 const modern=ix.lanes?.schema===2;
 assert(ix.lanes?.schema===1||modern&&ix.senderMode.phase==='active','inactive sender directory');
 assert(owner?.trim()===owner&&owner&&bareTitle(owner)&&!retiredOffice(owner)&&basename(path)===filename(owner));
 assert(!ix.departments.some(d=>d.file===filename(owner)||bareTitle(d.name)===bareTitle(owner)),'existing office');
 assert(['','-wal','-journal','-shm'].every(s=>!existsSync(path+s)),'existing ledger');
 const dir=mkdtempSync(join(dirname(path),'.office-')),file=join(dir,filename(owner));
 try{
  init(file,owner);
  if(modern){
   const db=new DatabaseSync(file);
   try{
    db.exec('PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF');
    assert(migrateMail(db).changed);db.exec(senderSchema);
    checkInitialSchema(db,ix);
   }finally{db.close()}
  }
  inspect(file,owner);
  chmodSync(file,0o600);
  const sha256=hash(readFileSync(file));
  linkSync(file,path);
  return {file:filename(owner),owner,sha256};
 }finally{rmSync(dir,{recursive:true,force:true})}
}
