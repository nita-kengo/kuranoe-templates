// Owner-only pre-staging while the registry and numbering remain legacy.
// This CLI can prepare a private copy or verify a readback. Only the host
// can check the latest remote versions, replace that one file and reread it.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readFileSync,copyFileSync,chmodSync,mkdtempSync,rmSync,lstatSync} from 'node:fs';
import {hash} from './work-ledger.mjs';
import {registry,checkOffice,hydrate,seal,sealed,proposal,validate} from './ledger-lanes.mjs';
import {readState} from './sender-cutover.mjs';
import {senderSchema} from './sender-delivery.mjs';
import {migrateMail} from './sender-migration.mjs';
import policy from './project-policy.cjs';

const sha=p=>hash(readFileSync(p));
const ref=r=>[r.id,r.version,r.sha256];
const stopped=()=>({status:'stopped',retry:false});
function eligible(s){
 const {source:o,who,url,message,stamp}=s,p=policy.current();
 assert(stamp===p.stamp&&message.stamp===stamp&&typeof message.text==='string');
 const options=message.options;
 assert(options&&['quoted','inEnvelope','awaitingNumber'].every(k=>options[k]===undefined||typeof options[k]==='boolean'));
 const command=policy.classify(p,message.text,{...options,who});
 if(command!=='next'&&!(command==='series'&&who==='業務改善室'))return false;
 assert(o?.kind==='manual'&&o.designatedOwner===who&&o.conversationUrl===url&&
  /^https:\/\/chatgpt\.com\/c\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(url)&&
  !o.stopped&&!o.revoked&&!o.test&&!o.quoted&&!o.inEnvelope&&!o.awaitingNumber&&!o.senderReceipt&&
  !o.acting&&!o.appointment&&!o.succession&&!s.pending&&!s.titleHint&&
  (s.confirmedUrl===undefined||s.confirmedUrl===url));
 return true;
}
function check(s,ix,d,r){
 const {pairs,staged}=hydrate(ix,d,r);
 assert.equal(typeof staged,'boolean');
 checkOffice(s,r);
 return {modern:staged,pairs};
}
function prepare(s,ix,d,previous,old){
 const epoch=ix.lanes.epoch,version=previous.version+1;
 assert(!old.modern&&Number.isSafeInteger(version));
 const before=readState(previous,epoch);
 assert(!before.modern&&!before.used);
 const operation=hash(JSON.stringify(['stageOwner',epoch,s.who,s.url,s.stamp,
  ref(s.base),ref(s.tree),ref(previous),before.digest,old.pairs]));
 const info={epoch,id:previous.id,owner:s.who,version,previous:previous.sha256,operation,pairs:old.pairs};
 function verify(r){
  assert(r.version===version&&r.id===previous.id&&r.sha256!==previous.sha256);
  const checked=check(s,ix,d,r);
  assert(checked.modern);
  assert.deepEqual(sealed(r.path),info);
  const after=readState(r,epoch);
  assert(after.modern&&!after.used&&after.digest===before.digest);
  assert(sha(previous.path)===previous.sha256&&sha(r.path)===r.sha256&&
   sha(s.base.path)===s.base.sha256&&sha(s.tree.path)===s.tree.sha256);
 }
 // Readback is verification only, including after a missing response. Never
 // fall through to building another candidate on a mismatch.
 if(s.expected!==undefined){
  assert.equal(s.expected,operation);
  verify(s.ledger);
  return {status:'ready',operation};
 }
 const dir=mkdtempSync(join(dirname(previous.path),'sender-stage-')),path=join(dir,d.file);
 try{
  copyFileSync(previous.path,path,1);chmodSync(path,0o600);
  assert.equal(sha(path),previous.sha256);
  const db=new DatabaseSync(path);
  try{
   db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON');
   assert(migrateMail(db).changed);
   db.exec(senderSchema);
  }finally{db.close()}
  seal(path,info);
  verify({id:previous.id,version,path,sha256:sha(path)});
  const plan=proposal(previous,path,'stageOwner');
  return {status:'staged',operation,plan:validate({plan,remote:previous})};
 }catch(e){rmSync(dir,{recursive:true,force:true});throw e}
}
export function stageOwner(s){
 try{
  const verify=s.expected!==undefined;
  assert(verify===(s.previous!==undefined));
  if(!eligible(s))return verify?stopped():{status:'skip'};
  for(const r of [s.base,s.tree,s.ledger,...(verify?[s.previous]:[])]){
   assert(typeof r.id==='string'&&r.id&&r.path.startsWith('/')&&lstatSync(r.path).isFile());
  }
  const ix=registry(s),d=ix.departments.find(x=>x.name===s.who);
  if(!ix.lanes||ix.senderMode!==undefined)return verify?stopped():{status:'skip'};
  assert(ix.lanes.schema===1&&!d.frozen&&!d.retirement);
  if(d.handoverPending)return verify?stopped():{status:'deferred',retry:false};
  const previous=verify?s.previous:s.ledger,old=check(s,ix,d,previous);
  if(!verify&&old.modern)return {status:'ready'};
  return prepare(s,ix,d,previous,old);
 }catch{return stopped()}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 let result;
 try{result=stageOwner(JSON.parse(readFileSync(0,'utf8')))}catch{result=stopped()}
 console.log(JSON.stringify(result));
}
