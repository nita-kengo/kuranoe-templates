// The shared account does not authenticate individual chats. Confirm the operator
// from the user's assignment independently of all message payloads.
import {waitingForBoard,retiredUrl} from './workspace.mjs';
import {patch,remember} from './ledger-delta.mjs';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,copyFileSync,chmodSync,mkdirSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {hash,bind,filename,inspect,scanArchive,retiredOffice,auxiliaryOffice,requireOffice} from './work-ledger.mjs';
import {parseKey,senderCodes} from './sender-id.mjs';
import {senderSchema,deferredProgress,verifySenderRow} from './sender-delivery.mjs';
import {readSenderOverview} from './sender-overview.mjs';
import {stagedLedger} from './sender-shape.mjs';
const now=()=>new Date(Date.now()+32400000).toISOString().slice(0,19)+'+09:00';
const get=p=>JSON.parse(readFileSync(p,'utf8'));
const save=(p,x)=>writeFileSync(p,JSON.stringify(x)+'\n',{flag:'wx'});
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
// DEV-047. Derive routing hints from explicit labels only. No letter text in the projection.
export function deadline(text){
 const m=/(?:回答期限|提出期限|期限|締切|締め切り)[ 　:：]*(\d{4}-\d{2}-\d{2})(?:[T 　](\d{2}:\d{2})(?![:+\-Z\d]))?(?![T\d]|[ 　]\d)/u.exec(text||'');
 if(!m)return null;
 const iso=m[1]+'T'+(m[2]||'23:59')+':'+(m[2]?'00':'59')+'+09:00',t=Date.parse(iso);
 return Number.isFinite(t)&&new Date(t+32400000).toISOString().slice(0,19)===iso.slice(0,19)?t:null;
}
function hint({sender,subject,original}){
 const labels=original.split('\n').slice(1).filter(x=>/^(?:回答期限|提出期限|期限|締切|締め切り|優先度|対応|返信|回答)[ 　:：]/.test(x));
 const text=[subject,...labels].join('\n');
 const urgent=/(?:【緊急】|【至急】|優先度[ 　:：]+(?:緊急|至急)|^件名[ 　:：]+(?:緊急|至急))/m.test(text);
 const reply=/(?:要回答|要返信|回答依頼|返信依頼|(?:回答|返信)[ 　:：]+(?:必須|必要)|回答期限)/.test(text)&&!/(?:回答|返信)[ 　:：]*(?:不要|なし)/.test(text);
 const due=deadline(text);
 const unclear=!due&&/(?:期限|締切|締め切り)[ 　:：]/.test(text);
 return urgent||reply||due||unclear?[reply?sender:'',Number(urgent),Number(reply),due,Number(unclear)]:null;
}
// Old snapshots must still reproduce exactly during backup verification.
export const attentionDigest=(r,items)=>hash(JSON.stringify([r.sha256,r.pendingKeys,items]));
// A proof stays local to the returned object. A JSON row or a copy cannot
// suppress inspection. Only closed byte-identical files can use its projection.
const snapshots=new WeakMap();
function checkedArchive(row,path,owner,digest){
 const hit=snapshots.get(row);
 if(!hit||hit.owner!==owner||hit.digest!==digest||retiredOffice(owner))return;
 assert(['-wal','-shm','-journal'].every(ext=>!existsSync(path+ext)),'open snapshot');
 return hit.archive;
}
export function summary(row,dir,withHints=!!row.attention&&row.attention.digest===attentionDigest(row,row.attention.items)){
 const p=join(dir,row.file),name=row.name,digest=sha(p);
 return scanArchive(p,name,undefined,(db,i)=>{
  const counts=db.prepare(`SELECT
   (SELECT count(*) FROM route WHERE direction='in') incoming,
   EXISTS(SELECT 1 FROM route WHERE direction='in' AND recipient IS NOT ?) wrongRecipient,
   EXISTS(SELECT 1 FROM sent WHERE sender IS NOT ?) wrongSender,
   (SELECT count(*) FROM (SELECT DISTINCT key FROM sent)) sent`).get(name,name);
  assert(!counts.wrongRecipient&&!counts.wrongSender);
  const pendingKeys=i.pending.map(m=>m.key),extra={};
  if(withHints){
   const missing=db.prepare(`SELECT 1 FROM route r WHERE direction='in' AND NOT EXISTS
    (SELECT 1 FROM inbox i WHERE i.key=r.key AND i.recipient=r.recipient) AND NOT EXISTS
    (SELECT 1 FROM history h WHERE h.key=r.key AND h.recipient=r.recipient AND month GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]' AND substr(month,6,2) BETWEEN '01' AND '12') LIMIT 1`).get();
   assert(!missing,'missing monthly receipt');
   const items=i.pending.map(m=>hint(m));
   extra.attention={schema:1,digest:attentionDigest({sha256:digest,pendingKeys},items),items};
  }
  const result={...row,...extra,sha256:digest,incoming:counts.incoming,received:counts.incoming-pendingKeys.length,
   pending:pendingKeys.length,pendingKeys,cases:new Set(pendingKeys.map(group)).size,
   sent:counts.sent,unchecked:i.jobs.filter(x=>x.state==='状態未確認').length,
   progress:i.jobs.filter(x=>x.state!=='状態未確認').map(({job,state,assignee,next_step,hold_reason,resume_when})=>
     ({job,state,assignee,next_step,hold_reason,resume_when}))};
  assert.equal(sha(p),digest,'snapshot changed');
  for(const item of i.pending)delete item.original;
  snapshots.set(result,{owner:name,digest,archive:i});
  return result;
 });
}
export function totals(idx){
 const rows=idx.departments,keys=rows.flatMap(r=>r.pendingKeys);
 for(const [col,src] of Object.entries({letters:'sent',deliveries:'incoming',received:'received',pending:'pending'}))
  idx[col]=rows.reduce((s,r)=>s+r[src],0);
 idx.uniquePending=new Set(keys).size;idx.cases=new Set(keys.map(group)).size;
 assert.equal(idx.received+idx.pending,idx.deliveries);
 idx.recorded=now();return idx;
}
// An exported sender snapshot keeps the epoch even after the live lane
// anchors are removed. A delivered but still unconfirmed send is not a
// commit. Deferred owner progress, on the other hand, must survive restore.
const senderTables=db=>db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name GLOB 'sender_*' ORDER BY name").all();
// Migrating an empty sender registry in one ledger never changes the
// numbering policy. An export may contain both shapes in this period.
function checkLegacyLedger(path,name){
 assert(!stagedLedger(path)||!retiredOffice(name),'retired ledger migrated');
}
function senderArchive(idx){
 const m=idx.senderMode;
 if(m===undefined){
  assert((!idx.lanes||idx.lanes.schema===1)&&idx.senderOverview===undefined&&idx.senderEpoch===undefined,'missing sender registry');
  if(idx.senderPrior!==undefined)senderCodes(idx.departments,idx.senderPrior,idx.senderPrior);
  return;
 }
 assert(m?.schema===1&&Array.isArray(m.prior)&&['prepared','active','draining','read-only'].includes(m.phase),'invalid sender registry');
 const codes=senderCodes(idx.departments,m.assignments,m.prior);
 if(idx.senderPrior!==undefined)senderCodes(idx.departments,m.assignments,idx.senderPrior);
 const epoch=idx.lanes?.epoch??idx.senderEpoch;
 assert(typeof epoch==='string'&&/^[a-f0-9]{64}$/.test(epoch)&&
  (!idx.lanes||idx.lanes.schema===2)&&(idx.senderEpoch===undefined||idx.senderEpoch===epoch),'missing sender epoch');
 // A later appointment may extend the registry. It cannot rewrite any of
 // the assignments or backup references frozen at the original cutover.
 if(m.cutoverId!==undefined||m.initialAssignments!==undefined||m.backups!==undefined){
  assert(m.legacyJob==='DEV-033'&&m.backups.length>0&&m.backups.length<=idx.departments.length&&
   m.initialAssignments.length>=m.backups.length&&m.cutoverId===hash(JSON.stringify(
    [epoch,m.origin,m.tree,m.counters,m.backups,m.initialAssignments])),'sender cutover mismatch');
  assert.deepEqual(m.assignments.slice(0,m.initialAssignments.length),m.initialAssignments,'cutover assignment changed');
  assert.deepEqual(m.assignments,m.prior,'sender baseline changed');
  for(const old of m.backups){
   const d=idx.departments.find(x=>x.library_file_id===old.id);
   assert(d&&old.file===d.file&&old.version<=d.version&&(old.version!==d.version||old.sha256===d.sha256),'cutover reference changed');
  }
 }
 const db=new DatabaseSync(':memory:');
 try{db.exec(senderSchema);return {codes,epoch,tables:senderTables(db)}}finally{db.close()}
}
function checkSenderArchive(db,d,mode,archive){
 const tables=senderTables(db);
 if(!tables.length){
  assert(mode?.phase!=='active'||(auxiliaryOffice(d)&&d.retirement)||(retiredOffice(d.name)&&d.retirement?.date==='2026-12-15'),'incomplete sender migration');
  assert(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='mail_job_sender_seq'").get(),'incomplete sender migration');
  return false;
 }
 assert(archive&&!retiredOffice(d.name),'unexpected sender tables');
 assert.deepEqual(tables,archive.tables,'unknown sender schema');
 assert(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger'").get(),'unexpected sender trigger');
 const indexes=db.prepare('PRAGMA index_list(mail)').all();
 const columns=i=>db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(i.name).map(x=>x.name).join(',');
 assert(indexes.length===2&&indexes.some(i=>i.origin==='pk'&&columns(i)==='key')&&
  indexes.some(i=>i.name==='mail_job_sender_seq'&&!i.unique&&!i.partial&&columns(i)==='job,sender,seq'),'unmigrated mail');
 assert(!db.prepare("SELECT 1 FROM sender_delivery WHERE phase!='confirmed' OR json_extract(request,'$.epoch') IS NOT ? LIMIT 1").get(archive.epoch),
  'unconfirmed sender delivery or wrong epoch');
 assert(!db.prepare('SELECT 1 FROM sender_delivery GROUP BY job,code HAVING count(*)!=max(seq) LIMIT 1').get(),'sender sequence gap');
 const deferred=new Set(deferredProgress(db).map(p=>p.operation));
 for(const {key,operation} of db.prepare("SELECT key,operation FROM sender_delivery WHERE json_extract(request,'$.progress') IS NOT NULL").all()){
  if(deferred.has(operation))continue;
  const {request:{progress:p}}=verifySenderRow(db,key);
  const j=db.prepare('SELECT * FROM journal WHERE event=?').get('job:'+p.event);
  const fields=[p.state,p.decision,p.next,p.assignee||d.name,p.hold,p.resume,p.artifact].map(x=>x??null);
  assert(j&&j.job===p.job&&j.kind===p.kind&&j.source==='owner'&&j.original===JSON.stringify({text:p.text,fields}),
   'missing sender progress or deferral');
 }
 return true;
}
// Full audit is for migration and recovery. Normal updates read only the participating ledgers.
export function audit(index,dir){
 const idx=structuredClone(index),find=registry(idx),out=new Map(),incoming=new Map(),seen=new Map(),numbers={};
 const archive=senderArchive(idx);
 idx.departments=idx.departments.map(d=>{
  if(!archive)checkLegacyLedger(join(dir,d.file),d.name);
  const row=summary(d,dir);assert.equal(d.sha256,row.sha256,d.name);
  const db=new DatabaseSync(join(dir,d.file),{readOnly:true});
  try{
   db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
   const modern=archive&&checkSenderArchive(db,d,idx.senderMode,archive);
   const scan=db.prepare('SELECT key,job,seq,sender,digest,source,recipient,direction FROM route JOIN mail USING(key)');
   for(const r of typeof scan.iterate==='function'?scan.iterate():scan.all()){
    find(r.recipient);find(r.sender);
    const {job,code,number}=parseKey(r.key);
    assert(job===r.job&&number===r.seq,'mail key mismatch');
    if(code===null)numbers[job]=Math.max(numbers[job]||1,number+1);
    else assert(modern&&archive.codes[r.sender]===code&&job!=='DEV-033','unverified sender');
    const sig=JSON.stringify([r.sender,r.digest,r.source]);
    if(seen.has(r.key))assert.equal(seen.get(r.key),sig,'nonunique number');
    seen.set(r.key,sig);
    const k=JSON.stringify([r.key,r.recipient]),m=r.direction==='in'?incoming:out;
    assert(!m.has(k));m.set(k,sig);
   }
  }finally{db.close()}
  return row;
 });
 assert.deepEqual(incoming,out,'delivery mismatch');
 idx.nextNumbers=numbers;
 assert.equal(totals(idx).letters,seen.size);
 if(archive){
  const rows=idx.departments.map(d=>({id:d.library_file_id,version:d.version,sha256:d.sha256,path:join(dir,d.file)}));
  const checked=readSenderOverview(idx,rows,archive.codes);
  assert(checked.status==='checked'&&!checked.undelivered.length,'sender delivery mismatch');
  if(idx.senderOverview!==undefined)assert.deepEqual(idx.senderOverview,checked,'stale sender overview');
  idx.senderOverview=checked;
 }
 return idx;
}
// Optional one-time projection during a normal commit. Never mutate the input or a ledger.
// Reject any change outside the projection, including an inconsistent historical count.
export function seedOverview(index,dir,live){
 assert(!index.operation&&index.mode==='direct'&&index.cutover?.at);
 const seeded=structuredClone(index);
 for(const row of seeded.departments){
  const info=live[row.name];
  assert(info&&row.library_file_id===info.id&&row.version===info.version,'unconfirmed version');
  row.attention=summary(row,dir,true).attention;
 }
 const verified=audit(seeded,dir);
 assert.deepEqual({...verified,recorded:seeded.recorded},seeded);
 return seeded;
}
export function read(index,dir,owner,url,verified){
 const d=registry(index)(owner);
 requireOffice(owner,url,d,index.taskRegistry);
 assert.equal(d.url,url,'conversation mismatch');
 const p=join(dir,d.file);
 assert.equal(sha(p),d.sha256,'version mismatch');
 const prior=checkedArchive(verified,p,owner,d.sha256);
 if(!index.senderMode)checkLegacyLedger(p,owner);
 return {...(prior?structuredClone(prior):inspect(p,owner)),mode:index.mode,updating:index.operation?.changes.some(x=>x.name===owner)||false};
}
function active(index,owner,url){
 assert.equal(index.mode,'direct');assert(index.cutover?.at);
 assert(!index.senderMode||index.lanes?.schema===2&&index.senderMode.phase==='active','offline sender snapshot');
 assert(owner!=='ThreadDeck','frozen');
 const lookup=registry(index);
 const find=name=>{const d=lookup(name);requireOffice(name,d.url,d,index.taskRegistry);return d};
 assert.equal(find(owner).url,url,'conversation mismatch');return find;
}
// DEV-049. Diagnostics only. Neither a URL source nor authorization.
function canonical(s){
 const m=/^https:\/\/chatgpt\.com\/(?:g\/g-[^/?#\s]+\/)?c\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/?(?:[?#].*)?$/i.exec(s);
 return m?'https://chatgpt.com/c/'+m[1].toLowerCase():null;
}
export function sample(op,idx,actual,_unused,cwd=process.cwd()){
 const registered=canonical(op.url),observed=canonical(actual);
 const id=/^\/workspace\/scratch\/([a-z0-9_-]+)(?:\/|$)/i.exec(cwd)?.[1];
 if(!id)return null;
 const workspace=hash('kuranoe-workspace-v1:'+id),target=observed||registered;
 const round=['receive','receiveMany'].includes(op.action)&&[op.key].flat().includes('DEV-049/3');
 const prev=(idx.urlIdPairs||[]).filter(r=>r.owner===op.owner&&r.url===target&&r.workspace);
 const source=observed?'direct':actual?'invalid':'registry';
 const last=prev.at(-1);
 if(!round&&last?.workspace===workspace&&last.registered===registered&&
   (last.source===source||last.source==='direct'&&source==='registry'))return null;
 return {schema:3,round,initial:!prev.length,event:op.id,at:op.started,owner:op.owner,
  orgVersion:idx.org_version,registered,url:target,source,workspace};
}
export function probeReport(idx){
 const seen=new Set(),alerts=[],groups=new Map(),byUrl=new Map(),byId=new Map(),previous=new Map(),moves=[];
 const rows=(idx.urlIdPairs||[]).filter(r=>r?.workspace);
 for(const r of rows){
  if(!r.event||seen.has(r.event))continue;
  seen.add(r.event);
  const warn=(type,field,old)=>alerts.push({type,field,prior:old?.event,current:r.event,
    evidence:old?.source==='direct'&&r.source==='direct'?'direct':'review'});
  if(!r.url||r.source==='invalid'){warn('invalid-url','url');continue}
  if(r.url!==r.registered)warn('registry-mismatch','url');
  const prev=previous.get(r.owner);
  if(prev&&prev.url!==r.url)moves.push({from:prev.event,to:r.event,owner:r.owner,
   evidence:prev.source==='direct'&&r.source==='direct'?'direct':'review',
   workspaceChanged:prev.workspace!==r.workspace});
  previous.set(r.owner,r);
  for(const field of ['workspace']){
   const value=r[field];if(!value)continue;
   const uk=field+':'+r.url,ik=field+':'+value;
   const gk=JSON.stringify([r.owner,r.url,field,r.source]);
   let g=groups.get(gk);
   if(!g){g={owner:r.owner,url:r.url,field,source:r.source,first:r.at,count:0,same:0,changed:0};groups.set(gk,g)}
   if(g.count)g.lastHash===value?g.same++:g.changed++;
   g.count++;g.last=r.at;g.lastHash=value;
   // Compare independent direct evidence separately, even after unconfirmed observations.
   for(const scope of r.source==='direct'?['all','direct']:['all']){
    const a=byUrl.get(scope+uk),b=byId.get(scope+ik);
    if(a&&a[field]!==value&&(scope==='direct'||a.source!=='direct'||r.source!=='direct'))warn('url-many-ids',field,a);
    if(b&&b.url!==r.url&&(scope==='direct'||b.source!=='direct'||r.source!=='direct'))warn('id-many-urls',field,b);
    byUrl.set(scope+uk,r);byId.set(scope+ik,r);
   }
  }
 }
 const survey=idx.departments.map(d=>{
  const matching=rows.filter(r=>r.schema>=2&&r.owner===d.name&&r.url===canonical(d.url));
  const r=matching.at(-1);
  return {owner:d.name,first:matching[0]?.at,last:r?.at,source:r?.source,
    round:matching.some(x=>x.round),missing:['workspace'].filter(k=>!r?.[k])};
 });
 return {survey,groups:[...groups.values()],moves,alerts,unobserved:idx.departments.filter(d=>!rows.some(r=>r.owner===d.name&&r.workspace&&r.url===canonical(d.url))).map(d=>d.name)};
}
export function stage(index,dir,owner,url,req,output,actual,verified){
 const idx=structuredClone(index),find=active(idx,owner,url);
 requireOffice(owner,actual?.conversationUrl??actual,actual,index.taskRegistry);
 assert(!idx.operation,'operation in progress');
 const {action,data}=req;
 assert(['record','receive','receiveMany','send'].includes(action));
 assert(Object.keys(req).every(k=>['action','data'].includes(k)));
 assert(!['owner','sender','recipient','path','actor','url'].some(k=>Object.hasOwn(data,k)));
 const names=[owner];
 if(action==='send'){
  assert(!idx.senderMode||data.caseId==='DEV-033','sender dispatch required');
  assert.equal(data.number,idx.nextNumbers[data.caseId]??1,'number conflict');
  assert(data.to.length>0&&!data.to.includes(owner)&&new Set(data.to).size===data.to.length);
  assert(!data.to.some(retiredOffice),'ThreadDeck は廃止済み');
  for(const dest of data.to)find(dest);
  names.push(...data.to);
 }
 assert(!existsSync(output),'use a new staging directory');
 mkdirSync(output,{recursive:true});
 const p=n=>join(output,find(n).file);
 for(const n of names){
  const row=find(n),src=join(dir,row.file);assert.equal(sha(src),row.sha256,'stale '+n);
  copyFileSync(src,p(n));chmodSync(p(n),0o600);assert.equal(sha(p(n)),row.sha256);
  if(!idx.senderMode&&!idx.lanes)checkLegacyLedger(p(n),n);
  if(!checkedArchive(verified?.get(n),p(n),n,row.sha256))inspect(p(n),n);
 }
 const actor=bind(owner,p(owner),idx.departments.filter(d=>d.appointed).map(d=>d.name),{taskRegistry:idx.taskRegistry});let key;
 if(action==='send'){
  key=actor.send(data);
  for(const dest of data.to)actor.deliver(key,dest,p(dest));
 }else if(action==='receiveMany'){
  if(Object.hasOwn(data,'records')){
   assert.deepEqual(Object.keys(data).sort(),['items','records']);assert(data.items.length);
   key=actor.batch(data.items,data.records);
  }else{
   const directoryOnly=data.directoryOnly===true;
   assert.deepEqual(Object.keys(data).sort(),directoryOnly?['directoryOnly','items']:['items']);
   key=actor.receiveMany(data.items,directoryOnly);
  }
 }else if(action==='receive'){
  key=data.key;assert(actor.receive(key,data.summary,data.digest),'already received');
 }else if(Object.hasOwn(data,'records')){
  assert.deepEqual(Object.keys(data),['records']);actor.batch([],data.records);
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
 // A successor may keep the same mailbox while awaiting board verification.
 // Do not label its folder with the predecessor's registered conversation.
 const roster=join(dir,'Kuranoe-Organization-Tree.md');
 const pending=actual==='--handover-pending'||!!find(owner).handoverPending||retiredUrl(url)||
   (existsSync(roster)&&waitingForBoard(readFileSync(roster,'utf8'),owner,idx));
 if(actual&&actual!=='--handover-pending')assert(!pending&&canonical(actual)&&canonical(actual)===canonical(url),'conversation mismatch');
 const observed=pending?null:sample(idx.operation,idx,actual);
 if(observed)idx.operation.sample=observed;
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
  if(!idx.senderMode)checkLegacyLedger(p,c.name);
  Object.assign(row,summary(row,dir,true),{version:v.version});
 }
 if(missing.length)return {missing};
 if(op.action==='send'){
  const [job,no]=op.key.split('/');
  assert.equal(idx.nextNumbers[job]??1,Number(no));idx.nextNumbers[job]=Number(no)+1;
  const msg=bind(owner,join(dir,find(owner).file)).read(op.key);
  assert(msg.sender===owner&&hash(msg.original)===msg.digest);
  const targets=op.changes.slice(1).map(c=>c.name);
  assert.equal(msg.original.split('\n')[2],'宛先　'+targets.join('、'));
  for(const c of op.changes.slice(1)){
   const m=bind(c.name,join(dir,c.file)).read(op.key);
   assert(m.sender===owner&&m.digest===msg.digest&&m.original===msg.original&&find(c.name).pendingKeys.includes(op.key),'delivery mismatch');
  }
 }
 if(op.action==='receiveMany'){
  const row=find(owner),db=new DatabaseSync(join(dir,row.file),{readOnly:true});
  try{
   const q=db.prepare('SELECT COUNT(*) n FROM history WHERE key=? AND recipient=? AND event=?');
   for(const k of op.key)assert.equal(q.get(k,owner,'ack:'+k).n,1);
  }finally{db.close()}
 }
 if(op.deltas)remember(idx,op.deltas.filter(d=>op.changes.some(c=>c.name===d.name&&c.id===d.id&&d.from===c.before&&d.to===c.after&&c.version===d.ver)));
 // Keep the original stage snapshot even if recovery runs elsewhere.
 const r=op.sample;
 if(r&&r.event===id&&r.owner===owner&&r.registered===canonical(url)&&r.at===op.started){
  idx.urlIdPairs??=[];
  if(!idx.urlIdPairs.some(x=>x.event===id))idx.urlIdPairs.push(r);
 }
 idx.lastOperation={id,owner,action:op.action,key:op.key,at:now()};
 delete idx.operation;
 return {missing,index:totals(idx)};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [cmd,file,dir,owner,url,a,b,c,flag]=process.argv.slice(2),index=cmd==='lookup'?null:get(file);
 if(cmd==='read')console.log(JSON.stringify(read(index,dir,owner,url)));
 else if(cmd==='audit')console.log(JSON.stringify(audit(index,dir),null,2));
 else if(cmd==='lookup')console.log(JSON.stringify((await import('./workspace.mjs')).lookup(readFileSync(dir||file,'utf8'))));
 else if(cmd==='probe')console.log(JSON.stringify(probeReport(index)));
 else if(cmd==='stage')console.log(JSON.stringify(stage(index,dir,owner,url,get(a),b,c).operation));
 else if(cmd==='finish'){
  const r=reconcile(index,dir,owner,url,a,get(b));if(r.index)save(c,flag==='--seed-overview'?seedOverview(r.index,dir,get(b)):r.index);
  console.log(JSON.stringify({missing:r.missing,ready:!!r.index,DEV049:r.index?probeReport(r.index).alerts.filter(x=>x.current===a):[]}));
 }else throw Error('read | audit | lookup | probe | stage | finish');
}

// No DB targets. Bind an interrupted directory publication to both fixed
// files, the original index, and the exact old and intended new tree.
export function directoryReservation(index,pins,version,owner,old,target,next,handover=null){
 const find=registry(index.lanes?{departments:index.departments.map(d=>({...d,version:d.anchor.version}))}:index);
 const url=find(owner).url;
 requireOffice(owner,url,find(owner),index.taskRegistry);
 assert(!index.operation&&['取締役会','開発統括'].includes(owner));
 assert(Number.isSafeInteger(version)&&version>=0&&Number.isSafeInteger(target)&&target>Number(index.org_version));
 assert(hash(old)===index.org_sha256&&pins.idx&&pins.org&&pins.idx!==pins.org);
 const plan={owner,url,action:'syncDirectory',changes:[],indexVersion:version,
  idx:pins.idx,org:pins.org,source:hash(JSON.stringify(index)),old,target,after:hash(next),handover};
 return {...plan,id:hash(JSON.stringify(plan))};
}
