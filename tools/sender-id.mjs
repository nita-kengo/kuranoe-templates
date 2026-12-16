// Legacy identifiers stay immutable. New codes belong to an immutable ledger ID,
// never to a display name or a conversation. Only canonical identifiers parse.
import assert from 'node:assert/strict';
const jobRE=/^[A-Z][A-Z0-9-]*-[0-9]+$/;
const codeRE=/^(?:[A-Z]{1,12}|\p{Script=Han}{1,4})$/u;
export function makeKey(job,code,number){
 assert(typeof job==='string'&&jobRE.test(job),'invalid case');
 assert(code===null||typeof code==='string'&&codeRE.test(code)&&code===code.normalize('NFC'),'invalid sender code');
 assert(Number.isSafeInteger(number)&&number>0,'invalid sequence');
 return job+'/'+(code??'')+number;
}
export function parseKey(key){
 assert(typeof key==='string'&&key.length<=256,'invalid mail key');
 const m=/^([^/]+)\/([^/0-9]*)([1-9][0-9]*)$/u.exec(key);
 assert(m,'invalid mail key');
 const job=m[1],code=m[2]||null,number=Number(m[3]);
 assert.equal(makeKey(job,code,number),key);
 return {job,code,number};
}
export function validKey(k){try{parseKey(k);return true}catch{return false}}
// Keep tombstones, including retired senders, even when their ledger goes offline.
export function senderCodes(departments,assignments,prior=[]){
 assert(Array.isArray(departments)&&departments.length&&Array.isArray(assignments)&&Array.isArray(prior));
 const fold=entries=>{
  const map=new Map(),codes=new Set();
  for(const {id,code} of entries){
   assert(typeof id==='string'&&id.trim()===id&&id.length&&typeof code==='string');
   makeKey('ID-1',code,1);
   assert(!map.has(id)&&!codes.has(code),'duplicate sender or reused code');
   map.set(id,code);codes.add(code);
  }
  return map;
 };
 const before=fold(prior),now=fold(assignments);
 for(const [id,code] of before)assert.equal(now.get(id),code,'immutable sender code');
 const names=new Set(),ids=new Set(),result=[];
 for(const {name,library_file_id:id} of departments){
  assert(typeof name==='string'&&name.trim()===name&&name&&now.has(id)&&!names.has(name)&&!ids.has(id),'unverified sender');
  names.add(name);ids.add(id);result.push([name,now.get(id)]);
 }
 for(const id of now.keys())assert(ids.has(id)||before.has(id),'unregistered id');
 return Object.freeze(Object.fromEntries(result));
}
