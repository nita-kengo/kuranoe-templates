// DEV-048. Each business ledger and its version-bound local index are one
// conditional replacement. The directory pins the first revision of each chain.
// An integrity seal detects corruption; it is not an identity or authorization.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdtempSync,copyFileSync,chmodSync,existsSync} from 'node:fs';
import {join,dirname,basename} from 'node:path';
import {pathToFileURL} from 'node:url';
import {hash,bind,filename} from './work-ledger.mjs';
import {audit,summary,stage,totals} from './direct-ledger.mjs';
import {rejectConflict} from './workspace.mjs';
import {verifyRoster} from './ledger-overview.mjs';
import {verifySuccession} from './handover-link.mjs';

const json=JSON.stringify,parse=p=>JSON.parse(readFileSync(p,'utf8'));
const name='Kuranoe-Work-Index.json',org='Kuranoe-Organization-Tree.md';
const sha=p=>hash(readFileSync(p)),hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const pos=n=>Number.isSafeInteger(n)&&n>=0;
const find=(ix,n)=>{const d=ix.departments.find(d=>d.name===n);assert(d&&d.file===filename(n),'registration');return d};
const work=p=>mkdtempSync(join(dirname(p),'lane-'));
const put=(p,data)=>writeFileSync(p,data,{mode:0o600,flag:'wx'});
const copy=(r,dir)=>{const p=join(dir,basename(r.path));copyFileSync(r.path,p,1);chmodSync(p,0o600);assert.equal(sha(p),r.sha256);return p};
function live(r,id,file){
 assert(id&&r?.id===id&&pos(r.version)&&basename(r.path)===file&&hex(r.sha256)&&sha(r.path)===r.sha256,'receipt changed');
}
function readDb(path,fn){
 assert(['-wal','-journal','-shm'].every(x=>!existsSync(path+x)),'open database');
 const cx=new DatabaseSync(path,{readOnly:true});
 try{cx.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');return fn(cx)}finally{cx.close()}
}
function mask(raw,token){
 const off=raw.indexOf(token);
 assert(off>=0&&raw.indexOf(token,off+1)<0,'ambiguous seal');
 raw.fill(0,off,off+32);
 return off;
}
function seal(path,info){
 // A separate one-row table keeps this 32-byte blob on a single page.
 const token=randomBytes(32),cx=new DatabaseSync(path);
 try{
  cx.exec('PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS lane_seal (id INTEGER PRIMARY KEY, digest BLOB); CREATE TABLE IF NOT EXISTS lane_index (id INTEGER PRIMARY KEY, info TEXT)');
  cx.prepare('INSERT OR REPLACE INTO lane_index VALUES(1,?)').run(json(info));
  cx.prepare('INSERT OR REPLACE INTO lane_seal VALUES(1,?)').run(token);
  cx.exec('COMMIT');
 }finally{cx.close()}
 const raw=readFileSync(path),i=mask(raw,token);
 Buffer.from(hash(raw),'hex').copy(raw,i);
 writeFileSync(path,raw);
}
function sealed(path){
 const {digest,info}=readDb(path,cx=>cx.prepare('SELECT digest,info FROM lane_seal JOIN lane_index USING(id) WHERE id=1').get());
 const raw=readFileSync(path),token=Buffer.from(digest);
 assert.equal(token.length,32);mask(raw,token);
 assert.equal(hash(raw),token.toString('hex'),'seal mismatch');
 return JSON.parse(info);
}
export function hydrate(ix,d,r){
 live(r,d.library_file_id,d.file);
 const a=d.anchor??d;
 assert(d.file===filename(d.name)&&hex(a.sha256)&&pos(a.version)&&r.version>=a.version,'rollback');
 let pairs=[];
 if(r.version===a.version)assert.equal(r.sha256,a.sha256,'baseline changed');
 else{
  const m=sealed(r.path);
  assert(m.epoch===ix.lanes.epoch&&m.id===r.id&&m.owner===d.name&&m.version===r.version&&
   hex(m.previous)&&hex(m.operation)&&Array.isArray(m.pairs),'wrong lane');
  if(r.version===a.version+1)assert.equal(m.previous,a.sha256);
  pairs=m.pairs;
  for(const item of pairs)assert(item.owner===d.name&&hex(item.workspace)&&hex(item.event));
 }
 const row=summary({...d,version:r.version,sha256:r.sha256},dirname(r.path),true);
 assert.equal(row.sha256,r.sha256);
 return {row,pairs};
}
const job=k=>typeof k==='string'&&/^[A-Z][A-Z0-9-]*-\d+$/.test(k);
const slot=(lanes,k)=>{assert(job(k));return parseInt(hash(k).slice(0,8),16)%lanes.counters.length};
export const counterName=(epoch,i)=>'Kuranoe-Work-Seq-'+epoch.slice(0,12)+'-'+i+'.json';
const envelope=body=>json({body,digest:hash(json(body))})+'\n';
function counter(ix,i,r){
 const {epoch,counters}=ix.lanes,a=counters[i];
 live(r,a.id,counterName(epoch,i));
 const {body:b,digest}=parse(r.path);
 assert(r.version>=a.version&&b.revision===r.version-a.version&&b.epoch===epoch&&b.slot===i&&digest===hash(json(b)),'counter proof');
 if(!b.revision)assert.equal(a.sha256,r.sha256);
 for(const [k,n] of Object.entries(b.next))assert(slot(ix.lanes,k)===i&&pos(n)&&n>0);
 for(const [k,c] of Object.entries(b.pending))assert(slot(ix.lanes,k)===i&&hex(c.id)&&c.number===(b.next[k]??1)&&find(ix,c.who));
 return b;
}
function registry(s){
 const {base,tree,pins,who,url,ownerId}=s;
 live(base,pins.idx,name);live(tree,pins.org,org);
 const ix=parse(base.path),d=find(ix,who);
 assert(ix.mode==='direct'&&ix.cutover?.at&&!ix.operation&&who!=='ThreadDeck'&&d.url===url&&d.library_file_id===ownerId,'owner or operation');
 assert(ix.org_sha256===tree.sha256&&Number(ix.org_version)===tree.version,'directory changed');
 const roster=readFileSync(tree.path,'utf8');
 verifyRoster(ix,roster);
 rejectConflict(roster,s);
 const ids=[pins.idx,pins.org,...ix.departments.map(d=>d.library_file_id)];
 if(ix.lanes){
  assert(ix.lanes.schema===1&&hex(ix.lanes.epoch)&&ix.lanes.counters.length>=2);
  ids.push(...ix.lanes.counters.map(r=>r.id));
 }
 assert(ids.every(Boolean)&&new Set(ids).size===ids.length,'id collision');
 return ix;
}
function proposal(r,path,action){
 const after=sha(path);
 assert(basename(path)===basename(r.path)&&after!==r.sha256);
 chmodSync(path,0o400);
 return {phase:'lane',action,before:r.sha256,after,request:{file:path,library_file_id:r.id,expected_current_version:r.version}};
}
function checkFull(ix,dir){
 const full=audit(ix,dir);
 assert.deepEqual({...full,recorded:ix.recorded},ix,'full audit');
}
export function migrate(s){
 const ix=registry(s),{base,rows,tree,counters,mode}=s;
 assert(s.who==='開発統括'&&base.version===s.expected&&rows.length===ix.departments.length);
 const dir=work(base.path);
 copy(tree,dir);
 if(mode==='rollback'||mode==='export'){
  assert(ix.lanes&&counters.length===ix.lanes.counters.length);
  const joined=collect(s);
  assert(!joined.pending.length,'delivery incomplete');
  const flat=parse(joined.path);
  for(const r of rows)copy(r,dir);
  for(const d of flat.departments)delete d.anchor;
  delete flat.lanes;
  checkFull(flat,dir);
  const dst=join(dir,name);put(dst,json(flat)+'\n');
  return mode==='export'?{dir}:proposal(base,dst,mode);
 }
 assert(!ix.lanes&&['seed','activate'].includes(mode));
 for(const [i,d] of ix.departments.entries()){
  const r=rows[i];live(r,d.library_file_id,d.file);
  assert(r.sha256===d.sha256&&r.version===d.version,'stale baseline');
  copy(r,dir);
 }
 checkFull(ix,dir);
 const epoch=hash(json([base.id,base.version,base.sha256,tree.id,tree.version,tree.sha256]));
 const n=s.count??8;assert(Number.isInteger(n)&&n>=2&&n<=16);
 const lanes={epoch,schema:1,counters:Array(n).fill(null)};
 const files=lanes.counters.map((_,i)=>{
  const next=Object.fromEntries(Object.entries(ix.nextNumbers).filter(([k])=>slot(lanes,k)===i));
  const p=join(dir,counterName(epoch,i));
  put(p,envelope({epoch,slot:i,revision:0,next,pending:{}}));return p;
 });
 if(mode==='seed'){copy(base,dir);return {files,epoch,dir}}
 assert.equal(counters.length,n);
 lanes.counters=files.map((p,i)=>{
  const r=counters[i];live(r,r.id,basename(p));assert.equal(sha(p),r.sha256);
  return {id:r.id,version:r.version,sha256:r.sha256};
 });
 const ids=[s.pins.idx,s.pins.org,...rows.map(r=>r.id),...counters.map(r=>r.id)];
 assert.equal(new Set(ids).size,ids.length);
 // Older clients must fail closed before reserving the old common index.
 for(const d of ix.departments){
  d.anchor={version:d.version,sha256:d.sha256};
  for(const k of ['pendingKeys','pending','attention','sent','incoming','received','cases','unchecked','progress','version','sha256'])delete d[k];
 }
 for(const k of ['deltas','nextNumbers','lastOperation','letters','deliveries','received','pending','uniquePending','cases'])delete ix[k];
 ix.lanes=lanes;
 const dst=join(dir,name);put(dst,json(ix)+'\n');
 return proposal(base,dst,mode);
}
export function collect(s){
 const ix=registry(s),{rows,counters}=s;
 assert(ix.lanes&&rows.length===ix.departments.length&&counters.length===ix.lanes.counters.length);
 ix.nextNumbers={};const pending=[];
 for(const [i,r] of counters.entries()){
  const c=counter(ix,i,r);Object.assign(ix.nextNumbers,c.next);
  for(const [k,lock] of Object.entries(c.pending))pending.push({key:k+'/'+lock.number,...lock});
 }
 // Reuse only immutable per-department projections. Always recompute
 // counters, combined totals, deadlines, unresolved work and live links.
 const scope=hash(json([s.who,s.url,s.ownerId,s.pins,s.base.sha256,s.tree.sha256,
  process.version,process.versions.sqlite,process.platform,process.arch]));
 let old=[],reused=0;
 if(!pending.length&&hex(s.prior?.digest)){
  try{
   const raw=readFileSync(s.prior.path),prior=JSON.parse(raw);
   if(hash(raw)===s.prior.digest&&prior.scope===scope&&Array.isArray(prior.parts))old=prior.parts;
  }catch{}
 }
 const parts=[];
 ix.urlIdPairs??=[];
 const seen=new Set(ix.urlIdPairs.map(x=>x.event));
 ix.departments=ix.departments.map((d,i)=>{
  const r=rows[i],k=json([d.name,r.id,r.version,r.backing,r.sha256]);
  let item;
  if(r.backing&&old[i]?.k===k){
   live(r,d.library_file_id,d.file);
   assert(['-wal','-journal','-shm'].every(x=>!existsSync(r.path+x)),'open database');
   item=old[i];reused++;
  }else item={k,...hydrate(ix,d,r)};
  parts.push(r.backing&&!item.row.pending&&!item.row.unchecked?item:null);
  for(const pair of item.pairs)if(!seen.has(pair.event)){seen.add(pair.event);ix.urlIdPairs.push(pair)}
  return item.row;
 });
 const dir=work(s.base.path),path=join(dir,name);
 put(path,json(totals(ix))+'\n');
 let memo;
 if(!pending.length&&parts.some(Boolean)){
  const raw=json({scope,parts}),digest=hash(raw);
  if(old.length&&s.prior.digest===digest)memo=s.prior;
  else {memo={path:join(dir,'verified-rows.json'),digest};put(memo.path,raw)}
 }
 return {path,pending,memo,reused};
}
// Use the same live, pinned registry for the origin check and the send plan.
export function succession(s){
 const ix=registry(s);
 assert(ix.lanes&&s.pending===true&&!s.confirmedUrl,'handover only');
 const match=verifySuccession(ix,readFileSync(s.tree.path,'utf8'),s);
 return s.request===undefined?match:route(ix,s);
}
export function sequence(s){
 const ix=registry(s),{caseId:k}=s;
 assert(job(k));
 if(!ix.lanes)return {number:ix.nextNumbers[k]??1};
 const i=slot(ix.lanes,k);
 if(!s.counter)return {id:ix.lanes.counters[i].id};
 const c=counter(ix,i,s.counter);
 return c.pending[k]?{status:'reconcile',owner:c.pending[k].who,operation:c.pending[k].id}:{number:c.next[k]??1};
}
export function observe(ix,proofs){
 const split=ix.departments.length,pending=[],completed=[];
 assert.equal(proofs.length,split+ix.lanes.counters.length);
 for(const [i,d] of ix.departments.entries())hydrate(ix,d,proofs[i]);
 for(const [i,r] of proofs.slice(split).entries()){
  const c=counter(ix,i,r);
  if(c.completed)completed.push(...Object.values(c.completed));
  pending.push(...Object.values(c.pending));
 }
 pending.sort((a,b)=>a.at.localeCompare(b.at));
 return {pending,completed};
}
function route(ix,s){
 const {who,url,request:q}=s;
 assert(ix.lanes);
 if(!q)return {ids:ix.departments.map(d=>d.library_file_id),counters:ix.lanes.counters.map(c=>c.id)};
 const {action,data}=q,send=action==='send';
 assert(['send','receive','receiveMany','record'].includes(action));
 const names=send?[who,...data.to]:[who];
 assert(!names.includes('ThreadDeck')&&names.length===new Set(names).size);
 const ids=names.map(n=>find(ix,n).library_file_id);
 let numberId;
 if(send){
  assert(names.length>1&&pos(data.number)&&data.number>0&&Number.isSafeInteger(data.number+1));
  numberId=ix.lanes.counters[slot(ix.lanes,data.caseId)].id;
 }
 const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?
  Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
 const id=hash(json([ix.lanes.epoch,who,url,ids,canonical(q)]));
 return {ids,names,numberId,id};
}
export function routes(s){
 const ix=parse(s.base.path);
 if(!ix.lanes)return null;
 return route(registry(s),s);
}
// Select only the registered files. No provisional number or operation ID.
export function targets(s){
 const ix=registry(s),{who,draft}=s;
 assert(ix.lanes&&draft&&job(draft.caseId)&&Array.isArray(draft.to)&&draft.to.length);
 assert(Object.keys(draft).every(k=>['caseId','to','subject','body','parents'].includes(k)));
 const names=[who,...draft.to];
 assert(!names.includes('ThreadDeck')&&names.length===new Set(names).size);
 const ids=names.map(n=>find(ix,n).library_file_id);
 return {ids,numberId:ix.lanes.counters[slot(ix.lanes,draft.caseId)].id};
}
export function assign(s){
 const {draft,rows,who}=s,ix=registry(s),target=targets(s);
 assert.deepEqual(rows.map(r=>r.id),target.ids);
 const seq=sequence({...s,caseId:draft.caseId});
 if(seq.status)return seq;
 hydrate(ix,find(ix,who),rows[0]);
 const existing=readDb(rows[0].path,db=>{
  for(const key of draft.parents??[]){
   assert(key.startsWith(draft.caseId+'/')&&db.prepare('SELECT 1 FROM mail WHERE key=? AND job=?').get(key,draft.caseId),'unknown parent');
  }
  const prior=db.prepare('SELECT DISTINCT key,original FROM sent WHERE job=? AND sender=? AND subject=?')
   .all(draft.caseId,who,'件名　'+draft.subject);
  return prior.find(r=>r.original.split('\n').slice(4).join('\n')===draft.body&&
   JSON.stringify(r.original.split('\n')[2].slice(3).split('、').sort())===JSON.stringify([...draft.to].sort()));
 });
 // A lost final response must never be treated as permission to renumber.
 if(existing)return {status:'already_sent',key:existing.key};
 const request={action:'send',data:{...draft,number:seq.number}};
 const next=route(ix,{...s,request});
 return {number:seq.number,route:next};
}
function proof(r,n,who,k,original,to){
 const msg=bind(n,r.path).read(k);
 if(!msg)return false;
 assert(msg.original===original&&msg.digest===hash(original)&&msg.sender===who&&msg.source==='direct','letter conflict');
 const rows=readDb(r.path,cx=>cx.prepare('SELECT direction,recipient FROM route WHERE key=? ORDER BY recipient').all(k));
 const self=n===who;
 assert(rows.every(x=>x.direction===(self?'out':'in')));
 assert.deepEqual(rows.map(x=>x.recipient).sort(),self?[...to].sort():[n]);
 return true;
}
export function build(s){
 const ix=registry(s),{rows,who,url,request:q,expected,step}=s;
 const {id,names,ids,numberId}=route(ix,s),{action,data}=q;
 assert(expected===undefined||hex(expected));
 if(expected!==undefined)assert.equal(expected,id,'wrong recovery ticket');
 assert.equal(rows.length,names.length);
 const dir=work(s.base.path),sources=[],pairs=[];
 for(const [i,n] of names.entries()){
  const d=find(ix,n),r=rows[i],local=hydrate(ix,d,r);
  Object.assign(d,local.row);pairs.push(local.pairs);sources.push(copy(r,dir));
 }
 copy(s.tree,dir);
 const send=action==='send',plans=names.map(()=>null);
 assert(send||step==='start');
 // Unknown owner-only outcomes can be confirmed from the exact saved revision.
 // Do not execute the original request again under a recovery ticket.
 if(!send&&expected){
  const d=find(ix,who),r=rows[0];
  assert(r.version>(d.anchor??d).version&&sealed(r.path).operation===id,'check owner journal');
  return {status:'confirmed',id};
 }
 let key,original,done=[],claim;
 ix.nextNumbers={};
 for(const d of ix.departments)if(!names.includes(d.name)&&d.anchor)d.version=d.anchor.version;
 if(send){
  const {caseId:k,number,to,subject,body}=data;
  assert(to.every(n=>typeof n==='string'&&n.length));
  const r=s.counter,c=counter(ix,slot(ix.lanes,k),r);
  assert.equal(r.id,numberId);
  key=k+'/'+number;
  original=['案件 '+k+' ／ 便 '+String(number).padStart(2,'0')+' ／ 未処理','送信元　'+who,
   '宛先　'+to.join('、'),'件名　'+subject,body].join('\n');
  const n=c.next[k]??1,lock=c.pending[k];
  if(!lock&&n===number+1&&expected===id&&step!=='finish'){
   assert(names.every((n,i)=>proof(rows[i],n,who,key,original,to)),'missing confirmed delivery');
   return {status:'complete',id,names,key,original,digest:hash(original)};
  }
  assert.equal(n,number,'check numbering and outbox');
  ix.nextNumbers[k]=n;
  if(lock&&(!expected||lock.id!==id||lock.who!==who))return {status:'pending',owner:lock.who,operation:lock.id,key};
  if(expected)assert(lock?.id===id,'missing reservation');
  done=names.map((n,i)=>proof(rows[i],n,who,key,original,to));
  assert(!done.some(Boolean)||lock&&done[0],'outbox must be confirmed first');
  const next=()=>{
   c.revision++;const path=join(work(r.path),basename(r.path));
   put(path,envelope(c));return proposal(r,path,action);
  };
  if(step==='finish'){
   assert(expected===id&&lock&&done.every(Boolean),'missing recipients');
   delete c.pending[k];c.next[k]=n+1;c.completed??={};c.completed[k]=id;
   return {status:'finish',id,advance:next(),key,original,digest:hash(original)};
  }
  if(!lock){c.pending[k]={who,number,id,at:new Date().toISOString()};claim=next()}
 }
 const output=join(dir,'stage');
 let sample,paths=[];
 if(!done[0]){
  const known=new Set((ix.urlIdPairs??[]).map(x=>x.event));
  ix.urlIdPairs=[...(ix.urlIdPairs??[]),...pairs[0].filter(x=>!known.has(x.event))];
  const op=stage(ix,dir,who,url,q,output,s.pending?'--handover-pending':s.confirmedUrl).operation;
  sample=op.sample;
  paths=names.map(n=>join(output,filename(n)));
 }else{
  // A confirmed original is the sole source for missing recipients. Never
  // stage a second outgoing copy, even if the first receipt was lost.
  const actor=bind(who,sources[0]);
  paths=sources;
  for(const [i,n] of names.entries())if(!done[i])actor.deliver(key,n,paths[i]);
 }
 for(const [i,n] of names.entries()){
  if(done[i])continue;
  const r=rows[i],path=paths[i];
  if(!i&&sample)pairs[i].push(sample);
  seal(path,{epoch:ix.lanes.epoch,owner:n,id:ids[i],version:r.version+1,previous:r.sha256,operation:id,pairs:pairs[i]});
  const staged={id:r.id,path,version:r.version+1,sha256:sha(path)},d=find(ix,n);
  const checked=hydrate(ix,d,staged).row;
  if(send)assert(proof(staged,n,who,key,original,data.to));
  if(i){
   assert.deepEqual(checked.pendingKeys,[...d.pendingKeys,key]);
   for(const k of ['sent','received','progress','unchecked'])assert.deepEqual(checked[k],d[k]);
  }
  plans[i]=proposal(r,path,action);
 }
 return {status:'staged',id,claim,names,plans};
}
export function validate({plan,remote}){
 const {request:req}=plan;
 live(remote,req.library_file_id,basename(req.file));
 assert(remote.version===req.expected_current_version&&plan.before===remote.sha256&&plan.after===sha(req.file)&&plan.before!==plan.after,'changed candidate');
 return plan;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const inventory=s=>{
  const ix=registry(s);assert(s.who==='開発統括');
  return {ids:ix.departments.map(d=>d.library_file_id),counters:ix.lanes?.counters.map(r=>r.id)??[]};
 };
 const s=parse(0),fn={routes,targets,assign,collect,build,migrate,validate,inventory,sequence,succession}[process.argv[2]];
 const result=fn(s);
 const body=json(result);
 if(body.length<2800)console.log(body);
 else{
  const file=join(work(s.base.path),'response.json');put(file,body);
  console.log(json({file}));
 }
}
