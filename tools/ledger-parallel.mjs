// DEV-048: versioned replica transport for the cutover rehearsal. All writes
// go to a new private replica. There is deliberately no production ID writer.
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,linkSync,unlinkSync,readdirSync,existsSync,realpathSync,lstatSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {hash,filename} from './work-ledger.mjs';
import {audit,summary,totals,stage,reconcile} from './direct-ledger.mjs';
import {verifyRoster} from './ledger-overview.mjs';
const json=x=>JSON.stringify(x);
const parse=p=>JSON.parse(readFileSync(p,'utf8'));
const find=(ix,name)=>{
 const d=ix.departments.find(x=>x.name===name);
 assert(d&&d.file===filename(name),'unregistered department');
 return d;
};
const token=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const make=p=>mkdirSync(p,{mode:0o700});
const work=root=>mkdtempSync(join(root,'work-'));
const copy=(p,bytes)=>writeFileSync(p,bytes,{flag:'wx',mode:0o600});
// Atomic create-if-absent. Never replace a previously published version.
function publish(dir,file,bytes){
 const dest=join(dir,file),pending=join(work(dir),'pending');
 copy(pending,bytes);
 try{linkSync(pending,dest)}finally{unlinkSync(pending)}
 assert.equal(hash(readFileSync(dest)),hash(bytes),'readback');
}
function head(dir){
 const versions=readdirSync(dir).filter(s=>/^v[0-9]+$/.test(s));
 const version=versions.length-1;
 const file=join(dir,'v'+version);
 assert(version>=0&&lstatSync(file).isFile(),'missing revision');
 const rec=parse(file);
 assert.equal(rec.version,version);
 assert.equal(rec.digest,hash(json([version,rec.body])),'index integrity');
 return rec;
}
function replace(dir,prior,body){
 const version=prior?prior.version+1:0;
 if(prior)assert.equal(head(dir).digest,prior.digest,'stale reservation');
 const rec={version,body,digest:hash(json([version,body]))};
 publish(dir,'v'+version,json(rec));
 return rec;
}
const shard=(root,name)=>join(root,hash(name));
const data=(root,d)=>join(shard(root,d.name),'db-'+d.version);
function putCopy(root,row,dir){
 const bytes=readFileSync(data(root,row));
 assert.equal(hash(bytes),row.sha256,'ledger digest');
 copy(join(dir,row.file),bytes);
}
function confirm(ix,dir){
 const checked=audit(ix,dir);
 assert.deepEqual({...checked,recorded:ix.recorded},ix,'independent audit mismatch');
 for(const d of ix.departments)assert.deepEqual(summary(d,dir,true),d,'monthly history mismatch');
}
// Caller supplies a coherent, verified set of copies, never a partial export.
export function replica(index,tree,source){
 assert(!index.operation&&index.mode==='direct'&&index.cutover?.at&&hash(tree)===index.org_sha256);
 verifyRoster(index,tree);
 const seed=structuredClone(index);
 seed.departments=seed.departments.map(d=>{
  const r=summary(d,source,true);
  assert.deepEqual({...d,attention:d.attention??r.attention},r,'stale projection');
  return r;
 });
 confirm(seed,source);
 const root=mkdtempSync(join(tmpdir(),'ledger-replica-'));
 const epoch=hash(json(seed));
 for(const row of seed.departments){
  const path=shard(root,row.name);make(path);
  publish(path,'db-'+row.version,readFileSync(join(source,row.file)));
  assert.equal(hash(readFileSync(data(root,row))),row.sha256);
  replace(path,null,{epoch,row});
 }
 make(join(root,'shared'));
 replace(join(root,'shared'),null,{epoch,nextNumbers:seed.nextNumbers});
 copy(join(root,'directory.md'),tree);
 copy(join(root,'manifest.json'),json(seed));
 return {root,epoch};
}
export function openReplica({root,epoch}){
 assert(token(epoch)&&resolve(root)===realpathSync(root)&&!lstatSync(root).isSymbolicLink());
 const base=parse(join(root,'manifest.json')),tree=readFileSync(join(root,'directory.md'),'utf8');
 assert.equal(hash(json(base)),epoch);assert.equal(hash(tree),base.org_sha256);
 verifyRoster(base,tree);
 const shared=join(root,'shared');
 function state(name){
  const r=head(name?shard(root,name):shared);
  assert.equal(r.body.epoch,epoch);
  if(name){
   const d=find(base,name),a=r.body.row;
   for(const f of ['name','file','library_file_id','url'])assert.equal(a[f],d[f],'binding mismatch');
   assert(Number.isSafeInteger(a.version)&&a.version>=d.version&&token(a.sha256));
  }
  return r;
 }
 const owner=b=>{
  const d=find(base,b.who);
  assert(d.name!=='ThreadDeck'&&b.ownerId===d.library_file_id&&b.url===d.url,'wrong owner');
  return d;
 };
 // Only the owner shard is consulted for receipt/record. A send first
 // reserves numbering, then locks participating shards in a fixed order.
 function prepare(binding,request){
  const d=owner(binding),{action,data:args}=request;
  assert(['receiveMany','record','send'].includes(action));
  if(action==='record')assert(args.records?.length,'versioned decisions only');
  const sending=action==='send';
  const participants=[d.name,...(sending?args.to:[])];
  assert(new Set(participants).size===participants.length&&!participants.includes('ThreadDeck'));
  const slots=[...(sending?[null]:[]),...participants.slice().sort()];
  const snapshots=slots.map(name=>({name,prior:state(name)}));
  assert(snapshots.every(x=>!x.prior.body.lock),'busy');
  const dir=work(root),ix=structuredClone(base);
  for(const {name,prior} of snapshots){
   if(!name){ix.nextNumbers=prior.body.nextNumbers;continue}
   Object.assign(find(ix,name),prior.body.row);
   putCopy(root,prior.body.row,dir);
  }
  const reserved=stage(ix,dir,d.name,d.url,request,join(dir,'stage'),'--handover-pending');
  const op=reserved.operation;
  const plan={epoch,who:d.name,requestHash:hash(json(request)),op,snapshots};
  const id=hash(json(plan));
  copy(join(dir,'ticket'),json(plan));
  return {id,folder:dir.slice(root.length+1)};
 }
 function readPlan(binding,ticket,request){
  const d=owner(binding);
  assert(token(ticket.id)&&/^work-[a-zA-Z0-9]+$/.test(ticket.folder));
  const dir=join(root,ticket.folder),plan=parse(join(dir,'ticket'));
  assert(hash(json(plan))===ticket.id&&plan.who===d.name&&plan.epoch===epoch&&
    plan.requestHash===hash(json(request)),'wrong plan or request');
  assert.equal(plan.op.id,hash(json(plan.op.changes)));
  return {...plan,dir};
 }
 const path=name=>name?shard(root,name):shared;
 function reserve(binding,ticket,request,{stopAfter}={}){
  const {snapshots}=readPlan(binding,ticket,request);
  const held=[];
  try{
   for(const {name,prior} of snapshots){
    const r=replace(path(name),prior,{...prior.body,lock:ticket.id});
    held.push({name,prior,r});
    if(held.length===stopAfter)return {status:'interrupted',locks:held.length};
   }
  }catch(e){
   // Only this fresh, pre-DB attempt may release its own acquired prefix.
   for(const {name,prior,r} of held.reverse())replace(path(name),r,prior.body);
   throw e;
  }
  return {operation:ticket.id,locks:held.length};
 }
 // A crashed preflight may own a strict prefix. Release only that exact
 // prefix when a missing slot proves the DB phase has never started.
 function abandonPartial(binding,ticket,request){
  const {snapshots,op}=readPlan(binding,ticket,request);
  const held=[];
  let gap=false;
  for(const {name,prior} of snapshots){
   const r=state(name);
   if(r.body.lock!==ticket.id){gap=true;continue}
   assert(!gap&&r.version===prior.version+1,'not a partial reservation');
   assert.deepEqual(r.body,{...prior.body,lock:ticket.id});
   held.push({name,r,prior});
  }
  assert(gap&&held.length&&held.length<snapshots.length,'not a partial reservation');
  for(const c of op.changes){
   if(held.some(x=>x.name===c.name))assert(!existsSync(data(root,{name:c.name,version:c.version+1})),'delivery started');
  }
  for(const {name,prior,r} of held.reverse())replace(path(name),r,prior.body);
  return {status:'abandoned',released:held.length};
 }
 // Resume the SAME private ticket and request. Existing DB versions are
 // verified byte for byte and never written twice, including the outbox.
 function finish(binding,ticket,request,{stopAfter}={}){
  const {op,dir,snapshots,who}=readPlan(binding,ticket,request);
  const ix=structuredClone(base),live={},actual=work(root);
  const locks=snapshots.map(({name,prior})=>{
   const current=state(name);
   if(current.body.last===ticket.id&&!current.body.lock)return {name,done:true,current,prior};
   assert(current.body.lock===ticket.id&&current.version===prior.version+1,'missing or foreign reservation');
   assert.deepEqual(current.body,{...prior.body,lock:ticket.id});
   return {name,current,prior};
  });

  for(const {name,prior} of locks){
   if(name)Object.assign(find(ix,name),prior.body.row);
   else ix.nextNumbers=prior.body.nextNumbers;
  }
  const files=op.changes.map(c=>{
   const row=find(ix,c.name),next={...row,version:c.version+1,sha256:c.after};
   assert.equal(hash(readFileSync(data(root,row))),c.before);
   const present=existsSync(data(root,next));
   const bytes=readFileSync(present?data(root,next):join(dir,'stage',c.file));
   assert.equal(hash(bytes),c.after,'unverified slot');
   return {c,next,present,bytes};
  });
  const missing=files.findIndex(f=>!f.present);
  assert(missing<0||!files.slice(missing).some(f=>f.present),'non-prefix delivery');
  let saved=0;
  for(const {c,next,present,bytes} of files){
   if(!present){
    publish(shard(root,c.name),'db-'+next.version,bytes);
    saved++;
   }
   putCopy(root,next,actual);
   live[c.name]={id:c.id,version:next.version};
   if(stopAfter===saved&&saved)return {status:'interrupted',saved};
  }
  const completed=reconcile({...ix,operation:op},actual,who,op.url,op.id,live);
  assert(!completed.missing.length&&completed.index.lastOperation.id===op.id);
  // The shared marker is always cleared last. A full overview cannot
  // display a mixture of old and new delivery counts during this window.
  for(const {name,current,done} of locks.reverse()){
   const payload=name?{row:find(completed.index,name)}:{nextNumbers:completed.index.nextNumbers};
   const body={epoch,...payload,last:ticket.id};
   if(done)assert.deepEqual(current.body,body);
   else replace(path(name),current,body);
  }
  return {status:'verified',saved};
 }
 function collect({verify=false,previous}={}){
  const names=[null,...base.departments.map(d=>d.name)];
  const rows=names.map(state);
  const changed=[],index=structuredClone(base);
  if(rows.some(x=>x.body.lock))return {status:'busy',owners:names.filter((n,i)=>rows[i].body.lock)};
  index.nextNumbers=rows[0].body.nextNumbers;
  index.departments=rows.slice(1).map(({body:{row}})=>{
   if(previous?.[row.name]!==row.sha256)changed.push(row.name);
   return row;
  });
  delete index.deltas;
  delete index.lastOperation;
  totals(index);
  let dir;
  if(verify){
   dir=work(root);
   for(const row of index.departments)putCopy(root,row,dir);
   confirm(index,dir);
  }
  if(names.some((n,i)=>state(n).digest!==rows[i].digest))return {status:'changed'};
  return {status:'checked',index,changed,dir,stamp:Object.fromEntries(index.departments.map(d=>[d.name,d.sha256]))};
 }
 return {prepare,reserve,abandonPartial,finish,collect};
}
