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
export function summary(row,dir,withHints=!!row.attention&&row.attention.digest===attentionDigest(row,row.attention.items)){
 const p=join(dir,row.file),i=inspect(p,row.name),db=new DatabaseSync(p,{readOnly:true});
 try{
  const all=q=>db.prepare(q).all();
  const identity=all('SELECT id FROM identity');
  assert.equal(identity[0].id,hash(row.name).slice(0,16));
  const incoming=all("SELECT key,recipient FROM route WHERE direction='in'");
  assert(incoming.every(x=>x.recipient===row.name));
  assert(all("SELECT DISTINCT sender FROM sent").every(x=>x.sender===row.name));
  const pendingKeys=i.pending.map(m=>m.key);
  const extra={},digest=sha(p);
  if(withHints){
   const byKey=new Map(all('SELECT key,sender,subject,original FROM inbox').map(m=>[m.key,hint(m)]));
   const missing=all(`SELECT key FROM route r WHERE direction='in' AND NOT EXISTS
    (SELECT 1 FROM inbox i WHERE i.key=r.key AND i.recipient=r.recipient) AND NOT EXISTS
    (SELECT 1 FROM history h WHERE h.key=r.key AND h.recipient=r.recipient AND month GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]' AND substr(month,6,2) BETWEEN '01' AND '12')`);
   assert.equal(missing.length,0,'missing monthly receipt');
   const items=pendingKeys.map(k=>byKey.get(k));
   extra.attention={schema:1,digest:attentionDigest({sha256:digest,pendingKeys},items),items};
  }
  return {...row,...extra,sha256:digest,incoming:incoming.length,received:incoming.length-pendingKeys.length,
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
// DEV-049. Diagnostics only. Neither a URL source nor authorization.
function canonical(s){
 const m=/^https:\/\/chatgpt\.com\/(?:g\/g-[^/?#\s]+\/)?c\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/?(?:[?#].*)?$/i.exec(s);
 return m?'https://chatgpt.com/c/'+m[1].toLowerCase():null;
}
export function sample(op,idx,actual,env=process.env,cwd=process.cwd()){
 const registered=canonical(op.url),observed=canonical(actual);
 const workspace=/^\/workspace\/scratch\/([a-z0-9_-]+)(?:\/|$)/i.exec(cwd)?.[1];
 const project=/^https:\/\/chatgpt\.com\/g\/(g-p-[a-f0-9]{32})(?:-[a-z0-9-]+)?\/c\//i.exec(actual)?.[1]||
   (/^g-p-[a-z0-9-]+$/i.test(env.KURANOE_PROJECT_ID)?env.KURANOE_PROJECT_ID:null);
 const round=['receive','receiveMany'].includes(op.action)&&[op.key].flat().includes('DEV-049/3');
 const initial=!(idx.urlIdPairs||[]).some(r=>r.owner===op.owner&&r.url===(observed||registered)&&r.schema===2);
 const fp=(prefix,s)=>s?hash(prefix+s):null;
 return {schema:2,round,initial,event:op.id,at:op.started,owner:op.owner,orgVersion:idx.org_version,
  project:fp('kuranoe-project-v1:',project),workspace:fp('kuranoe-workspace-v1:',workspace),
  registered,url:observed||registered,source:observed?'direct':actual?'invalid':'registry',
  thread:fp('kuranoe-dept-probe-v1:',env.CODEX_THREAD_ID),
  session:fp('kuranoe-session-v1:',env.CODEX_SESSION_ID),
  environment:fp('kuranoe-env-v1:',env.CODEX_ENVIRONMENT_ID)};
}
export function probeReport(idx){
 const seen=new Set(),alerts=[],groups=new Map(),byUrl=new Map(),byId=new Map(),previous=new Map(),moves=[];
 const rows=idx.urlIdPairs||[];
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
   threadChanged:prev.thread&&r.thread?prev.thread!==r.thread:null});
  previous.set(r.owner,r);
  for(const field of ['thread','session','environment','workspace']){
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
  const matching=rows.filter(r=>r.schema===2&&r.owner===d.name&&r.url===canonical(d.url));
  const r=matching.at(-1);
  return {owner:d.name,first:matching[0]?.at,last:r?.at,source:r?.source,
    round:matching.some(x=>x.round),missing:['thread','session','environment','workspace','project'].filter(k=>!r?.[k])};
 });
 return {survey,groups:[...groups.values()],moves,alerts,unobserved:idx.departments.filter(d=>!rows.some(r=>r.owner===d.name&&r.thread&&r.url===canonical(d.url))).map(d=>d.name)};
}
// DEV-049. Read-only candidate search. Never calls active(), bind() or stage().
export function lookup(index,tree,raw=process.env.CODEX_THREAD_ID){
 const result=(status,other={})=>({status,...other});
 if(!raw)return result('id-unavailable');
 if(hash(tree)!==index.org_sha256)return result('registry-out-of-sync');
 const key=hash('kuranoe-dept-probe-v1:'+raw);
 const rows=(index.urlIdPairs||[]).filter(r=>r.event&&r.thread&&canonical(r.url)&&['direct','registry'].includes(r.source));
 const hits=rows.filter(r=>r.thread===key);
 const legacy=[...new Set((index.observations||[]).filter(r=>r.fingerprint===key).map(r=>r.owner))];
 if(!hits.length)return result(legacy.length?'legacy-without-url':'not-observed',{legacy});
 const urls=[...new Set(hits.map(r=>canonical(r.url)))],owners=[...new Set(hits.map(r=>r.owner))];
 const candidates={urls,owners};
 if(urls.length!==1||owners.length!==1||rows.some(r=>canonical(r.url)===urls[0]&&(r.thread!==key||r.owner!==owners[0])))
  return result('ambiguous',candidates);
 const url=urls[0],owner=owners[0];
 const matches=index.departments.filter(d=>canonical(d.url)===url);
 const links=Array.from(tree.matchAll(/^\s*-\s+\[[^\]\n]+\]\((https:\/\/chatgpt\.com\/[^)\s]+)\)/gm),m=>canonical(m[1]));
 if(matches.length!==1||matches[0].name!==owner||links.filter(x=>x===url).length!==1||
    hits.some(r=>canonical(r.registered)!==url)||legacy.some(n=>n!==owner))return result('obsolete-or-conflicting',candidates);
 return result(hits.some(r=>r.source==='direct')?'unique-direct':'unique-registry',{owner,url,observations:hits.length});
}
// No cloud changes here. Publish the reservation with a version check BEFORE uploading any file.
export function stage(index,dir,owner,url,req,output,actual){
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
 idx.operation.sample=sample(idx.operation,idx,actual);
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
  Object.assign(row,summary(row,dir,true),{version:v.version});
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
 const [cmd,file,dir,owner,url,a,b,c,flag]=process.argv.slice(2),index=get(file);
 if(cmd==='read')console.log(JSON.stringify(read(index,dir,owner,url)));
 else if(cmd==='audit')console.log(JSON.stringify(audit(index,dir),null,2));
 else if(cmd==='lookup')console.log(JSON.stringify(lookup(index,readFileSync(dir,'utf8'))));
 else if(cmd==='probe')console.log(JSON.stringify(probeReport(index)));
 else if(cmd==='stage')console.log(JSON.stringify(stage(index,dir,owner,url,get(a),b,c).operation));
 else if(cmd==='finish'){
  const r=reconcile(index,dir,owner,url,a,get(b));if(r.index)save(c,flag==='--seed-overview'?seedOverview(r.index,dir,get(b)):r.index);
  console.log(JSON.stringify({missing:r.missing,ready:!!r.index,DEV049:r.index?probeReport(r.index).alerts.filter(x=>x.current===a):[]}));
 }else throw Error('read | audit | lookup | probe | stage | finish');
}
