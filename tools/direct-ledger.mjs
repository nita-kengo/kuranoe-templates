// The shared account does not authenticate individual chats. Confirm the operator
// from the user's assignment independently of all message payloads.
import {patch,remember} from './ledger-delta.mjs';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,copyFileSync,mkdirSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {hash,bind,filename,inspect} from './work-ledger.mjs';
const now=()=>new Date(Date.now()+32400000).toISOString().slice(0,19)+'+09:00';
const get=p=>JSON.parse(readFileSync(p,'utf8'));
const save=(p,x)=>writeFileSync(p,JSON.stringify(x,null,2)+'\n',{flag:'wx'});
const sha=p=>hash(readFileSync(p));
const group=k=>k.split('/')[0];
function registry(index){
 const rows=index.departments;
 assert(rows.length);
 for(const col of ['name','url','file','library_file_id']){
  assert(rows.every(d=>d[col]) && new Set(rows.map(d=>d[col])).size===rows.length,'ambiguous '+col);
 }
 for(const d of rows)assert(d.file===filename(d.name) && Number.isSafeInteger(d.version) && d.version>=0);
 return name=>{const d=rows.find(r=>r.name===name);assert(d,'unknown department');return d};
}
function summary(row,dir){
 const p=join(dir,row.file),i=inspect(p,row.name),db=new DatabaseSync(p,{readOnly:true});
 try{
  const all=q=>db.prepare(q).all();
  const identity=all('SELECT id FROM identity');
  assert.equal(identity[0].id,hash(row.name).slice(0,16));
  const incoming=all("SELECT key,recipient FROM route WHERE direction='in'");
  assert(incoming.every(x=>x.recipient===row.name));
  assert(all("SELECT DISTINCT sender FROM sent").every(x=>x.sender===row.name));
  const pendingKeys=i.pending.map(m=>m.key);
  return {...row,sha256:sha(p),incoming:incoming.length,received:incoming.length-pendingKeys.length,
   pending:pendingKeys.length,pendingKeys,cases:new Set(pendingKeys.map(group)).size,
   sent:all('SELECT DISTINCT key FROM sent').length,unchecked:i.jobs.filter(x=>x.state==='状態未確認').length,
   progress:i.jobs.filter(x=>x.state!=='状態未確認').map(({job,state,assignee,next_step,hold_reason,resume_when})=>
     ({job,state,assignee,next_step,hold_reason,resume_when}))};
 }finally{db.close()}
}
function totals(idx){
 const rows=idx.departments,keys=rows.flatMap(r=>r.pendingKeys);
 for(const [col,src] of Object.entries({letters:'sent',deliveries:'incoming',received:'received',pending:'pending'}))
  idx[col]=rows.reduce((s,r)=>s+r[src],0);
 idx.uniquePending=new Set(keys).size;idx.cases=new Set(keys.map(group)).size;
 assert.equal(idx.received+idx.pending,idx.deliveries);
 idx.recorded=now();return idx;
}
// Full audit is for migration and recovery. Normal updates read only the participating ledgers.
export function audit(index,dir){
 const idx=structuredClone(index),find=registry(idx),out=new Map(),incoming=new Map(),seen=new Map(),numbers={};
 idx.departments=idx.departments.map(d=>{
  const row=summary(d,dir);assert.equal(d.sha256,row.sha256,d.name);
  const db=new DatabaseSync(join(dir,d.file),{readOnly:true});
  try{
   for(const r of db.prepare('SELECT * FROM route JOIN mail USING(key)').iterate()){
    find(r.recipient);find(r.sender);assert.equal(r.key,r.job+'/'+r.seq);
    const sig=JSON.stringify([r.sender,r.digest,r.source]);
    if(seen.has(r.key))assert.equal(seen.get(r.key),sig,'nonunique number');
    seen.set(r.key,sig);
    const k=JSON.stringify([r.key,r.recipient]),m=r.direction==='in'?incoming:out;
    assert(!m.has(k));m.set(k,sig);
    numbers[r.job]=Math.max(numbers[r.job]||1,r.seq+1);
   }
  }finally{db.close()}
  return row;
 });
 assert.deepEqual(incoming,out,'delivery mismatch');
 idx.nextNumbers=numbers;
 assert.equal(totals(idx).letters,seen.size);
 return idx;
}
export function read(index,dir,owner,url){
 const d=registry(index)(owner);
 assert.equal(d.url,url,'conversation mismatch');
 const p=join(dir,d.file);
 assert.equal(sha(p),d.sha256,'version mismatch');
 return {...inspect(p,owner),mode:index.mode,updating:index.operation?.changes.some(x=>x.name===owner)||false};
}
function active(index,owner,url){
 assert.equal(index.mode,'direct');assert(index.cutover?.at);
 assert(owner!=='ThreadDeck','frozen');
 const find=registry(index);assert.equal(find(owner).url,url,'conversation mismatch');return find;
}
// No cloud changes here. Publish the reservation with a version check BEFORE uploading any file.
export function stage(index,dir,owner,url,req,output){
 const idx=structuredClone(index),find=active(idx,owner,url);
 assert(!idx.operation,'operation in progress');
 const {action,data}=req;
 assert(['record','receive','receiveMany','send'].includes(action));
 assert(Object.keys(req).every(k=>['action','data'].includes(k)));
 assert(!['owner','sender','recipient','path','actor','url'].some(k=>Object.hasOwn(data,k)));
 const names=[owner];
 if(action==='send'){
  assert.equal(data.number,idx.nextNumbers[data.caseId]??1,'number conflict');
  assert(data.to.length>0&&!data.to.includes(owner)&&new Set(data.to).size===data.to.length);
  names.push(...data.to);
 }
 assert(!existsSync(output),'use a new staging directory');
 mkdirSync(output,{recursive:true});
 const p=n=>join(output,find(n).file);
 for(const n of names){
  const row=find(n),src=join(dir,row.file);assert.equal(sha(src),row.sha256,'stale '+n);
  copyFileSync(src,p(n));assert.equal(sha(p(n)),row.sha256);
  inspect(p(n),n);
 }
 const actor=bind(owner,p(owner));let key;
 if(action==='send'){
  key=actor.send(data);
  for(const dest of data.to)actor.deliver(key,dest,p(dest));
 }else if(action==='receiveMany'){
  assert.deepEqual(Object.keys(data),['items']);key=actor.receiveMany(data.items);
 }else if(action==='receive'){
  key=data.key;assert(actor.receive(key,data.summary,data.digest),'already received');
 }else assert(actor.record(data),'already recorded');
 const changes=names.map(n=>{
  const row=find(n),x=summary(row,output);
  assert.notEqual(row.sha256,x.sha256);
  if(n!==owner){
   assert.deepEqual(x.pendingKeys,[...row.pendingKeys,key]);
   for(const c of ['received','progress','sent','unchecked'])assert.deepEqual(x[c],row[c]);
   assert.equal(bind(n,p(n)).read(key).digest,actor.read(key).digest);
  }
  return {name:n,file:row.file,id:row.library_file_id,version:row.version,before:row.sha256,after:x.sha256};
 });
 const deltas=changes.flatMap(c=>{
  const d=patch(find(c.name),readFileSync(join(dir,c.file)),readFileSync(p(c.name)));
  if(d)assert.equal(d.to,c.after);
  return d?[d]:[];
 });
 // Bound the transfer size even on a large broadcast.
 const temp={};remember(temp,deltas);
 const id=hash(JSON.stringify(changes));
 idx.operation={id,owner,url,action,key,started:now(),changes,deltas:temp.deltas};
 save(join(output,'reserve.json'),idx);
 return idx;
}
// Treat concurrent edits as conflicts. Never overwrite a newer or unexplained version.
// live contains {department:{id,version}} from a fresh download, not proposed versions.
export function reconcile(index,dir,owner,url,id,live){
 const idx=structuredClone(index),find=active(idx,owner,url),op=idx.operation;
 assert(op&&op.owner===owner&&op.id===id&&op.id===hash(JSON.stringify(op.changes)),'reservation mismatch');
 const missing=[];
 for(const c of op.changes){
  const row=find(c.name),v=live[c.name],p=join(dir,row.file);
  assert(row.library_file_id===c.id&&v.id===c.id&&row.version===c.version&&row.sha256===c.before);
  const digest=sha(p);
  if(v.version===c.version&&digest===c.before){missing.push(c.name);continue}
  assert(v.version===c.version+1&&digest===c.after,'unexpected update');
  assert(!missing.includes(owner),'outbox must be saved first');
  Object.assign(row,summary(row,dir),{version:v.version});
 }
 if(missing.length)return {missing};
 if(op.action==='send'){
  const [job,no]=op.key.split('/');
  assert.equal(idx.nextNumbers[job]??1,Number(no));idx.nextNumbers[job]=Number(no)+1;
  const msg=bind(owner,join(dir,find(owner).file)).read(op.key);
  for(const c of op.changes.slice(1))assert.equal(bind(c.name,join(dir,c.file)).read(op.key).digest,msg.digest);
 }
 if(op.action==='receiveMany'){
  const row=find(owner),db=new DatabaseSync(join(dir,row.file),{readOnly:true});
  try{
   const q=db.prepare('SELECT COUNT(*) n FROM history WHERE key=? AND recipient=? AND event=?');
   for(const k of op.key)assert.equal(q.get(k,owner,'ack:'+k).n,1);
  }finally{db.close()}
 }
 if(op.deltas)remember(idx,op.deltas.filter(d=>op.changes.some(c=>c.name===d.name&&c.id===d.id&&d.from===c.before&&d.to===c.after&&c.version===d.ver)));
 // Diagnostic only, never grants privileges or changes the binding. No raw IDs.
 const raw=process.env.CODEX_THREAD_ID;
 if(raw){
  const fingerprint=hash('kuranoe-dept-probe-v1:'+raw),day=now().slice(0,10);
  idx.observations??=[];
  if(!idx.observations.some(r=>r.day===day&&r.owner===owner&&r.fingerprint===fingerprint))
   idx.observations.push({owner,day,fingerprint});
 }
 idx.lastOperation={id,owner,action:op.action,key:op.key,at:now()};
 delete idx.operation;
 return {missing,index:totals(idx)};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [cmd,file,dir,owner,url,a,b,c]=process.argv.slice(2),index=get(file);
 if(cmd==='read')console.log(JSON.stringify(read(index,dir,owner,url)));
 else if(cmd==='audit')console.log(JSON.stringify(audit(index,dir),null,2));
 else if(cmd==='stage')console.log(JSON.stringify(stage(index,dir,owner,url,get(a),b).operation));
 else if(cmd==='finish'){
  const r=reconcile(index,dir,owner,url,a,get(b));if(r.index)save(c,r.index);
  console.log(JSON.stringify({missing:r.missing,ready:!!r.index}));
 }else throw Error('read | audit | stage | finish');
}
