// Offline, on a disposable STAGING copy only. The owner must verify, seal and
// version-fence any later replacement. Do not attach live or other ledgers.
import assert from 'node:assert/strict';
import {parseKey} from './sender-id.mjs';
import {requireOffice} from './work-ledger.mjs';
import {createHash} from 'node:crypto';
const sha=s=>createHash('sha256').update(s).digest('hex');
const digest=(db,q)=>sha(JSON.stringify(db.prepare(q).all()));
const mail='SELECT rowid,* FROM mail ORDER BY rowid';
function check(db) {
 assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
 assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 const stmt=db.prepare(mail);
 for(const m of typeof stmt.iterate==="function"?stmt.iterate():stmt.all()){
  const k=parseKey(m.key);
  assert(m.job===k.job&&m.seq===k.number&&sha(m.original)===m.digest,'invalid stored envelope');
 }
}
export function migrateMail(db){
 if(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='identity'").get())
  for(const {owner} of db.prepare('SELECT owner FROM identity').all())requireOffice(owner);
 const cols=db.prepare('PRAGMA table_info(mail)').all();
 assert.deepEqual(cols.map(c=>c.name),['key','job','seq','sender','subject','original','digest','source']);
 assert(cols[0].pk===1&&cols.slice(1).every(c=>c.notnull===1));
 const indexes=db.prepare('PRAGMA index_list(mail)').all();
 const key=i=>db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(i.name).map(x=>x.name).join(',');
 const old=indexes.find(i=>i.origin==='u'&&i.unique&&key(i)==='job,seq');
 if(!old){
  assert(indexes.some(i=>i.unique&&i.origin==='pk'&&key(i)==='key')&&
    indexes.every(i=>!i.unique||i.origin==='pk'),'unknown mail constraint');
  check(db);return {changed:false};
 }
 assert(indexes.length===2&&indexes.some(i=>i.origin==='pk'&&key(i)==='key'),'unknown mail indexes');
 assert(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name='mail'").get(),'unknown mail triggers');
 const fk=db.prepare('PRAGMA foreign_keys').get().foreign_keys;
 const legacy=db.prepare('PRAGMA legacy_alter_table').get().legacy_alter_table;
 db.exec('PRAGMA foreign_keys=OFF; PRAGMA legacy_alter_table=ON;');
 try{
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys,0);
  db.exec('BEGIN IMMEDIATE');
  try {
   check(db);
   const before=digest(db,mail);
   db.exec(`CREATE TABLE mail_next(
    key TEXT PRIMARY KEY, job TEXT NOT NULL, seq INTEGER NOT NULL, sender TEXT NOT NULL,
    subject TEXT NOT NULL, original TEXT NOT NULL, digest TEXT NOT NULL, source TEXT NOT NULL);
    INSERT INTO mail_next(rowid,key,job,seq,sender,subject,original,digest,source)
    SELECT rowid,key,job,seq,sender,subject,original,digest,source FROM mail ORDER BY rowid;
    DROP TABLE mail; ALTER TABLE mail_next RENAME TO mail;
    CREATE INDEX mail_job_sender_seq ON mail(job,sender,seq);`);
   assert.equal(digest(db,mail),before);
   for(const v of ['inbox','sent','history'])db.prepare('SELECT * FROM '+v+' LIMIT 0').all();
   check(db);db.exec('COMMIT');return {changed:true};
  }catch(e){db.exec('ROLLBACK');throw e}
 }finally{db.exec('PRAGMA legacy_alter_table='+legacy+'; PRAGMA foreign_keys='+fk)}
}
