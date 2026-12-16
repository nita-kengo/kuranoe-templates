import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {init,filename,bind} from './work-ledger.mjs';
import {migrateMail} from './sender-migration.mjs';
import {senderCodes,parseKey,makeKey} from './sender-id.mjs';
function setup(t){
 const dir=mkdtempSync(join(tmpdir(),'staging-')),file=n=>join(dir,filename(n)),who=['A','B'];
 for(const n of who)init(file(n),n);
 const a=bind('A',file('A'),who),b=bind('B',file('B'),who);
 const key='DEV-048/17';
 a.send({caseId:'DEV-048',number:17,to:['B'],subject:'test',body:'old'});
 a.deliver(key,'B',file('B'));b.receive(key,'ack',b.read(key).digest);
 const db=new DatabaseSync(file('B'));db.exec('PRAGMA foreign_keys=ON');
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})});return db;
}
test('mail migration retains order, original, history and schema integrity twice',t=>{
 const db=setup(t),all=()=>['mail','history','inbox','route','receipts','journal'].map(q=>db.prepare('select * from '+q).all());
 const old=all();assert(migrateMail(db).changed);assert(!migrateMail(db).changed);assert.deepEqual(all(),old);
 assert.equal(db.prepare('pragma foreign_keys').get().foreign_keys,1);
});
test('corrupt digest leaves original constraints and PRAGMAs intact',t=>{
 const db=setup(t);db.exec("UPDATE mail SET original='changed'");
 const before=db.prepare('SELECT * FROM sqlite_schema').all();
 assert.throws(()=>migrateMail(db),/invalid stored/);
 assert.deepEqual(db.prepare('SELECT * FROM sqlite_schema').all(),before);
 assert.equal(db.prepare('pragma foreign_keys').get().foreign_keys,1);
 assert.equal(db.prepare('pragma legacy_alter_table').get().legacy_alter_table,0);
});
test('unknown indexes cannot silently disappear',t=>{
 const db=setup(t);db.exec('CREATE INDEX mail_custom ON mail(sender)');
 assert.throws(()=>migrateMail(db),/unknown mail indexes/);
});
test('codes are bound to immutable owners and tombstones survive retirement',()=>{
 const old=[{id:'a',code:'改'},{id:'b',code:'統'}],ds=[{name:'renamed',library_file_id:'a'}];
 assert.equal(senderCodes(ds,old,old).renamed,'改');
 assert.throws(()=>senderCodes(ds,old.slice(0,1),old));
 assert.throws(()=>senderCodes(ds,[old[0],{id:'b',code:'管'}],old));
 assert.throws(()=>senderCodes(ds,[...old,{id:'c',code:'統'}],old));
 assert.deepEqual(parseKey(makeKey('DEV-048','改',17)),{job:'DEV-048',code:'改',number:17});
 for(const k of ['DEV-048/改017','DEV-048/0','DEV-048/改17x','DEV-048/改/17','DEV-048/改9007199254740992'])assert.throws(()=>parseKey(k));
});
