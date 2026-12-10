// Probe disposable files only. Never open a live ledger or access the network.
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';

export function supported(version){
 const [major,minor]=version.split('.').map(Number);
 return major===24||(major===22&&minor>=12);
}
export async function checkRuntime(){
 if(!supported(process.versions.node))throw Error('unsupported runtime');
 const {DatabaseSync}=await import('node:sqlite');
 const root=mkdtempSync(join(tmpdir(),'ledger-probe-'));
 let db;
 try{
  const file=join(root,'probe.sqlite');
  db=new DatabaseSync(file);
  db.exec('CREATE TABLE probe (id INTEGER PRIMARY KEY); BEGIN; INSERT INTO probe VALUES(1); ROLLBACK');
  db.prepare('INSERT INTO probe VALUES(?)').run(2);
  db.close();db=undefined;
  db=new DatabaseSync(file,{readOnly:true});
  assert.throws(()=>db.exec('DELETE FROM probe'),/readonly|read-only/i);
  assert.equal(db.prepare('SELECT id FROM probe').get().id,2);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  return {ok:true,node:process.version,sqlite:db.prepare('SELECT sqlite_version() v').get().v};
 }finally{try{db?.close()}finally{rmSync(root,{recursive:true,force:true})}}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{console.log(JSON.stringify(await checkRuntime()))}
 catch{
  console.log(JSON.stringify({ok:false,node:process.version,reason:'Node.js 24 または 22.12以降の22系で --experimental-sqlite を付け、検査に合格するまで保存しない'}));
  process.exitCode=1;
 }
}
