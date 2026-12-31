// DEV-048. Each business ledger and its version-bound local index are one
// conditional replacement. The directory pins the first revision of each chain.
// An integrity seal detects corruption; it is not an identity or authorization.
import assert from 'node:assert/strict';
import recordInput from './record-input.cjs';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdtempSync,copyFileSync,chmodSync,existsSync} from 'node:fs';
import {join,dirname,basename} from 'node:path';
import {pathToFileURL} from 'node:url';
import {hash,bind,jobVersion,frozenEnded,filename,appointmentDraft,handoverRequest,handoverClaim,bareTitle,directoryNotice,newDeclaration,auxiliaryOffice,requireOffice} from './work-ledger.mjs';
import {audit,summary,stage,totals} from './direct-ledger.mjs';
import {rememberRole} from './role.mjs';
import {rejectConflict} from './workspace.mjs';
import {verifyRoster,preparationSnapshot,researchSection,activeOffice} from './ledger-overview.mjs';
import {checkInitialSchema} from './sender-directory.mjs';
import {verifySuccession,identify} from './handover-link.mjs';
import {collectSample,includeSamples,periodTotals,periodStarts,periodAwb,summarizeAwb,allowReport,columns} from './efficiency.mjs';
import policy from './project-policy.cjs';
import directory from './directory-text.cjs';
import {senderCodes,parseKey} from './sender-id.mjs';
import {senderRequest,verifySenderRow} from './sender-delivery.mjs';
import {readSenderOverview} from './sender-overview.mjs';
import {stagedLedger} from './sender-shape.mjs';
export {registry,seal,officeCandidate,counter,proposal,sealed};
function requireLegacy(ix,k){
 if(ix.senderMode)assert(k==='DEV-033'&&ix.senderMode.phase==='active','sender dispatch required');
}

const json=JSON.stringify,parse=p=>JSON.parse(readFileSync(p,'utf8'));
const name='Kuranoe-Work-Index.json',org='Kuranoe-Organization-Tree.md';
const sha=p=>hash(readFileSync(p)),hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const pos=n=>Number.isSafeInteger(n)&&n>=0;
const find=(ix,n)=>{const d=ix.departments.find(d=>d.name===n);assert(d&&d.file===filename(n),'registration');return d};
const liveOffice=(ix,n)=>{
 const d=find(ix,n);requireOffice(n,d.url,d,ix.taskRegistry);
 assert(!d.retirement&&!d.frozen,'inactive registration');return d;
};
// Routine views never request auxiliary databases. Only explicit archival
// operations materialize the historical data and compare its full totals.
const archiveView=s=>s.who==='開発統括'&&(s.mode==='export'||s.mode==='rollback');
const viewDepartments=(ix,s)=>archiveView(s)?ix.departments:ix.departments.filter(d=>!auxiliaryOffice(d,ix.taskRegistry));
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
function seal(path,info,measurement){
 requireOffice(info.owner);
 // A separate one-row table keeps this 32-byte blob on a single page.
 const token=randomBytes(32),cx=new DatabaseSync(path);
 try{
  cx.exec('PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS lane_seal (id INTEGER PRIMARY KEY, digest BLOB); CREATE TABLE IF NOT EXISTS lane_index (id INTEGER PRIMARY KEY, info TEXT)');
  if(measurement)includeSamples(cx,measurement);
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
 if(ix.lanes?.schema===1&&!ix.senderMode){
  const staged=stagedLedger(r.path);
  assert(!staged||auxiliaryOffice(d,ix.taskRegistry)||!(d.retirement||d.name==='ThreadDeck'),'retired department changed');
  return {row,pairs,staged};
 }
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
// Read the entire counter set, exposing only this owner's outstanding sends.
export function officeReservations(ix,who,rows){
 assert(Array.isArray(rows)&&rows.length===ix.lanes.counters.length);
 return rows.flatMap((r,i)=>Object.entries(counter(ix,i,r).pending)
  .filter(([,lock])=>lock.who===who)
  .map(([job,{number,id}])=>({key:job+'/'+number,operation:id})));
}
function saveCounter(r,c){
 c.revision++;
 const path=join(work(r.path),basename(r.path));
 put(path,envelope(c));
 return proposal(r,path,'send');
}
// Normal dispatch and verified successor recovery share just the last step.
// No claim, letter or ledger can be created from this operation.
function finishCounter(r,c,k,id,who){
 const lock=c.pending[k],n=c.next[k]??1;
 assert(lock?.id===id&&lock.who===who&&lock.number===n&&pos(n+1),'different reservation');
 delete c.pending[k];c.next[k]=n+1;c.completed??={};c.completed[k]=id;
 return saveCounter(r,c);
}
// A founder's verified address exists only in this dispatch. Never
// append to the real index or route an incoming letter via this row.
function foundingFacts(s){
 const {who:name,url,ownerId:id,source:o}=s,a=o?.appointment;
 assert(a&&o.kind==='manual'&&o.designatedOwner===name&&o.conversationUrl===url&&
  !o.succession&&!o.acting&&!s.pending&&!s.confirmedUrl&&a.ownerId===id&&
  a.confirmedTitle===name&&a.roleAssigned===true&&a.stamp===policy.current().stamp,'appointment origin');
 return {name,url,id,parent:a.parent,sha256:a.sha256,appointment:{role:a.role,project:a.project}};
}
function founder(ix,tree,s){
 const c=foundingFacts(s),{name,url,id,parent,sha256,appointment:{project}}=c;
 appointmentDraft(c);
 const a=s.source.appointment;
 requireOffice(name,url,a,ix.taskRegistry);
 assert(ix.lanes&&!ix.operation&&ix.mode==='direct'&&ix.cutover?.at&&
  ix.org_sha256===s.tree.sha256&&Number(ix.org_version)===s.tree.version,'directory changed');
 verifyRoster(ix,tree);
 assert(!find(ix,'取締役会').handoverPending);
 if(researchSection(ix,tree,parent)<0)assert(!liveOffice(ix,parent).handoverPending&&parent!=='ThreadDeck');
 assert(!ix.departments.some(d=>bareTitle(d.name)===bareTitle(name)||d.file===filename(name)),'duplicate office');
 const head=tree.split(/^## +(?:更新履歴|変更履歴|履歴)\s*$/m,1)[0];
 assert([...head.matchAll(/\]\(https:\/\/chatgpt\.com\/g\/(g-p-[a-f0-9]{32})/g)].every(m=>m[1]===project));
 const observation=a.observation,opened=observation?.opened;
 assert(opened?.author==='user'&&opened.source==='original'&&opened.formalName===name&&
  opened.roleAssigned===true&&!opened.quoted&&!opened.forwarded,'direct appointment only');
 const hit=identify({project,successor:name,observation},ix,tree);
 assert(hit.status==='matched'&&hit.url===url,'confirm unique project conversation');
 ix.departments.push({name,url,file:filename(name),library_file_id:id,anchor:{version:0,sha256},appointed:true});
}
export function foundingDraft(s){
 registry(s);
 return appointmentDraft(foundingFacts(s));
}
function checkFoundingMail(s,r,ix){
 if(!s.source?.appointment)return;
 const draft=appointmentDraft(foundingFacts(s)),q=s.request;
 assert(!q||q.action==='send','dispatch only');
 const {number,...proposed}=q?q.data:s.draft;
 const notice=proposed.subject===draft.subject;
 if(notice)assert.deepEqual(proposed,draft,'appointment draft changed');
 else assert(!/^(?:新設届|着任届|通常交代届|交代届|後継URL補足|新設照合)/u.test(proposed.subject),'unexpected notice');
 readDb(r.path,db=>{
  checkInitialSchema(db,ix);
  if(!r.version){
   assert(notice,'send appointment first');
   for(const table of ['mail','route','receipts','journal','jobs','edges','checkpoints'])
    assert(!db.prepare('select 1 from '+table+' limit 1').get(),'not empty');
   return;
  }
  const initial=db.prepare('select * from mail order by rowid limit 1').get();
  assert(initial&&initial.sender===s.who&&initial.source==='direct'&&initial.job==='DEV-033'&&
   initial.original===['案件 DEV-033 ／ 便 '+String(initial.seq).padStart(2,'0')+' ／ 未処理','送信元　'+s.who,'宛先　取締役会',
    '件名　'+draft.subject,draft.body].join('\n')&&hash(initial.original)===initial.digest,'different appointment');
  assert(db.prepare("select 1 from sent where key=? and recipient='取締役会'").get(initial.key));
  if(notice&&q)assert.equal(number,initial.seq,'do not reissue');
 });
}
function registry(s){
 const {base,tree,pins,who,url,ownerId}=s;
 live(base,pins.idx,name);live(tree,pins.org,org);
 const ix=parse(base.path),roster=readFileSync(tree.path,'utf8');
 requireOffice(who,s.source?.conversationUrl??url,s.source,ix.taskRegistry);
 const initial=!!s.source?.appointment;
 if(initial)founder(ix,roster,s);
 const d=liveOffice(ix,who);
 assert(ix.mode==='direct'&&ix.cutover?.at&&!ix.operation&&who!=='ThreadDeck'&&d.url===url&&d.library_file_id===ownerId,'owner or operation');
 assert(ix.org_sha256===tree.sha256&&Number(ix.org_version)===tree.version,'directory changed');
 if(!initial)verifyRoster(ix,roster);
 rejectConflict(roster,s,process.cwd(),ix);
 const ids=[pins.idx,pins.org,...ix.departments.map(d=>d.library_file_id)];
 if(ix.lanes){
  if(ix.senderMode){
   const m=ix.senderMode;
   assert(m.schema===1&&['active','draining','prepared','read-only'].includes(m.phase),'unknown sender mode');
   senderCodes(initial?ix.departments.slice(0,-1):ix.departments,m.assignments,m.prior);
  }
  assert(ix.lanes.schema===(ix.senderMode?2:1)&&hex(ix.lanes.epoch)&&ix.lanes.counters.length>=2);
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
 assert(!ix.senderMode||mode==='export','sender migration required');
 assert(s.who==='開発統括'&&base.version===s.expected&&rows.length===ix.departments.length);
 const dir=work(base.path);
 copy(tree,dir);
 if(mode==='rollback'||mode==='export'){
  assert(ix.lanes&&counters.length===ix.lanes.counters.length);
  const joined=collect(s);
  assert(!joined.pending.length,'delivery incomplete');
  const flat=parse(joined.path);
  delete flat.senderPreparation;
  if(mode==='rollback')for(const [i,d] of ix.departments.entries()){
   const active=office(rows[i]);
   assert(!active||active.to===d.url,'unpublished office');
  }
  for(const r of rows)copy(r,dir);
  for(const d of flat.departments)delete d.anchor;
  if(flat.senderMode)flat.senderEpoch=flat.lanes.epoch;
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
 const ix=registry(s),{counters}=s;
 const selected=viewDepartments(ix,s);
 assert(ix.lanes&&s.rows.length===selected.length&&counters.length===ix.lanes.counters.length);
 // Preserve directory order, including the retired ID needed to validate
 // old sender codes. A null is an explicit omission, never a failed read.
 let cursor=0;
 const rows=ix.departments.map(d=>selected[cursor]===d?s.rows[cursor++]:null);
 ix.nextNumbers={};const pending=[];
 for(const [i,r] of counters.entries()){
  const c=counter(ix,i,r);Object.assign(ix.nextNumbers,c.next);
  for(const [k,lock] of Object.entries(c.pending))pending.push({key:k+'/'+lock.number,...lock});
 }
 // Reuse only immutable per-department projections. Always recompute
 // counters, combined totals, deadlines, unresolved work and live links.
 const scope=hash(json([s.who,s.url,s.ownerId,s.pins,s.base.sha256,s.tree.sha256,
  archiveView(s),process.version,process.versions.sqlite,process.platform,process.arch]));
 let old=[],reused=0;
 if(!pending.length&&hex(s.prior?.digest)){
  try{
   const raw=readFileSync(s.prior.path),prior=JSON.parse(raw);
   if(hash(raw)===s.prior.digest&&prior.scope===scope&&Array.isArray(prior.parts))old=prior.parts;
  }catch{}
 }
 const parts=[],staged=[];
 ix.urlIdPairs??=[];
 const seen=new Set(ix.urlIdPairs.map(x=>x.event));
 ix.departments=ix.departments.map((d,i)=>{
  if(!archiveView(s)&&auxiliaryOffice(d,ix.taskRegistry)){
   staged.push(null);parts.push(null);
   return {...d,version:d.anchor?.version,sha256:d.anchor?.sha256,auxiliarySkipped:true,incoming:0,received:0,sent:0,pending:0,
    pendingKeys:[],cases:0,unchecked:0,progress:[],attention:undefined};
  }
  const r=rows[i],k=json([d.name,r.id,r.version,r.backing,r.sha256]);
  let item;
  if(r.backing&&old[i]?.k===k&&(ix.lanes.schema!==1||typeof old[i].staged==='boolean')){
   live(r,d.library_file_id,d.file);
   assert(['-wal','-journal','-shm'].every(x=>!existsSync(r.path+x)),'open database');
   item=old[i];reused++;
  }else item={k,...hydrate(ix,d,r)};
  staged.push(item.staged);
  parts.push(r.backing&&!item.row.pending&&!item.row.unchecked?item:null);
  for(const pair of item.pairs)if(!seen.has(pair.event)){seen.add(pair.event);ix.urlIdPairs.push(pair)}
  return item.row;
 });
 const dir=work(s.base.path),path=join(dir,name);
 totals(ix);
 // This progress belongs to the disposable projection only. Ordinary
 // snapshots, exports and the shared index must never receive a cached flag.
 if(ix.lanes.schema===1)ix.senderPreparation=preparationSnapshot(ix,staged);
 if(ix.senderMode){
  const m=ix.senderMode;
  ix.senderOverview=readSenderOverview(ix,rows,senderCodes(ix.departments,m.assignments,m.prior));
  assert.equal(ix.senderOverview.status,'checked','unconfirmed delivery snapshot');
 }
 put(path,json(ix)+'\n');
 let memo;
 if(!pending.length&&parts.some(Boolean)){
  const raw=json({scope,parts}),digest=hash(raw);
  if(old.length&&s.prior.digest===digest)memo=s.prior;
  else {memo={path:join(dir,'verified-rows.json'),digest};put(memo.path,raw)}
 }
 return {path,pending,memo,reused};
}
// A department has a single office. Its verified switch lives inside the
// owner's sealed SQLite file, not the directory, a title, or a user's message.
// Copying the database on delivery preserves this fence for incoming mail.
export function office(r){
 return readDb(r.path,db=>{
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='lane_office'").get())return null;
  const rows=db.prepare('SELECT body FROM lane_office WHERE id=1').all();
  assert(rows.length===1,'missing office');
  const v=JSON.parse(rows[0].body);
  assert(v.ownerId===r.id&&pos(v.version)&&v.version<=r.version&&v.from!==v.to&&
   [v.from,v.to].every(x=>/^https:\/\/chatgpt\.com\/c\/[a-f0-9-]{36}$/.test(x))&&hex(v.operation),'invalid office');
  return v;
 });
}
export function checkOffice(s,r){
 requireOffice(s.who,s.source?.conversationUrl??s.url,s.source);
 const a=office(r),o=s.source;
 if(!a){assert(!o?.acting,'unconfirmed office');return}
 assert(a.who===s.who&&a.ownerId===s.ownerId,'different office');
 if(a.to===s.url){
  // Directory caught up. Require actual current origin, never an anonymous
  // invocation of a retired binding. Allow the next verified handover.
  assert(!o?.acting&&(o?.succession||o?.conversationUrl===a.to),'current origin required');
  return;
 }
 assert((a.from===s.url||a.retired?.includes(s.url))&&o?.kind==='manual'&&o.designatedOwner===a.who&&
  o.conversationUrl===a.to&&s.pending===true&&!s.confirmedUrl,'retired or unconfirmed conversation');
 if(o.succession){
  const h=o.succession;
  assert((h.previous==null||a.previous!=null&&bareTitle(h.previous)===bareTitle(a.previous))&&h.successor===a.successor&&h.project===a.project,'different handover');
 }else assert(o.acting===true,'active successor required');
 rejectConflict(readFileSync(s.tree.path,'utf8'),{who:s.who,url:a.to});
}
// Never let an ordinary draft install a new holder. The last local office, not a directory publication, serializes successors.
function officeCandidate(s,ix,inspection=false){
 const {who,url,ownerId,source,ledger:r}=s,d=find(ix,who);
 assert(ix.lanes&&s.pending===true&&!s.confirmedUrl,'verified lanes required');
 assert(s.stamp===policy.current().stamp,'stale policy');
 const link=verifySuccession(ix,readFileSync(s.tree.path,'utf8'),{who,url,ownerId,source});
 const {project,successor,expectedOffice}=source.succession;
 requireOffice(successor,link.url,source,ix.taskRegistry);
 const {pairs}=hydrate(ix,d,r),prior=office(r);
 const reviewer=who==='取締役会'?'開発統括':'取締役会';
 if(prior){
  assert(prior.who===who&&prior.project===project&&
   (prior.to===url||prior.from===url||prior.retired?.includes(url)),'unrelated registration');
  if(prior.to===link.url){
   if(prior.successor!==successor){
    // verifySuccession has independently matched the new user-confirmed
    // title. Reuse only a delivered declaration of this installed office.
    const sent=readDb(r.path,db=>db.prepare("select original,digest from sent where sender=? and recipient=? and job='DEV-033' and subject=?").all(who,reviewer,'件名　通常交代届　'+prior.successor));
    assert(sent.length===1&&hash(sent[0].original)===sent[0].digest&&
     handoverClaim(sent[0].original)===prior.to&&expectedOffice===prior.operation,'different successor');
   }
   return {active:prior};
  }
 }
 // A stale inspection cannot displace a newer unpublished office. The
 // expected operation is read locally and is never part of the letter.
 if(expectedOffice!==undefined||!inspection&&prior&&(prior.to!==url||source.succession.previous==null))
  assert.equal(expectedOffice,prior?.operation??null,'competing successor');
 const retired=[...new Set([url,...(prior?.retired??[]),...(prior?[prior.from,prior.to]:[])])];
 assert(!retired.includes(link.url),'retired successor');
 const previous=prior?.successor??source.succession.previous??null;
 if(previous)assert(bareTitle(previous)!==bareTitle(successor),'same successor');
 const expected={who,ownerId,project,previous,successor,from:url,to:link.url,retired,
  predecessor:prior?.to??url,reviewRequired:true};
 const sent=readDb(r.path,db=>db.prepare("SELECT key,seq,original,subject FROM sent WHERE sender=? AND recipient=? AND job='DEV-033' AND subject LIKE '件名　通常交代届　%'")
  .all(who,reviewer)).filter(m=>{
   const same=m.subject==='件名　通常交代届　'+successor;
   if(!same)assert(handoverClaim(m.original)!==link.url,'reused conversation');
   return same;
  });
 assert(sent.length<=1,'ambiguous handover');
 return {prior,previous,successor,link,expected,pairs,sent,reviewer};
}
export function takeOffice(s){
 const ix=registry(s),{who,url,ownerId,ledger:r}=s,d=find(ix,who);
 assert(!ix.senderMode||ix.senderMode.phase==='active','migration in progress');
 const {active,previous,successor,link,expected,pairs,sent,reviewer}=officeCandidate(s,ix);
 if(active){
  const result={status:'active',operation:active.operation,version:r.version};
  if(s.confirmOffice===active.operation)result.currentRole=rememberRole(s,active).status;
  return result;
 }
 if(!s.counters)return {status:'inspect',ids:ix.lanes.counters.map(v=>v.id),reviewer:sent.length?find(ix,reviewer).library_file_id:null};
 assert.equal(s.counters.length,ix.lanes.counters.length);
 const counters=s.counters.map((v,i)=>counter(ix,i,v));
 assert(!counters.some(c=>Object.values(c.pending).some(lock=>lock.who===who)),'resolve pending send first');
 readDb(r.path,db=>{
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sender_delivery'").get())
   assert(!db.prepare("SELECT 1 FROM sender_delivery WHERE phase!='confirmed'").get(),'resolve sender delivery first');
 });
 let notice=null;
 if(sent.length){
  const {original,key}=sent[0];
  // verifySuccession above binds the live conversation independently.
  // Rebuild the historical letter as sent, never with a retrofitted URL.
  const old=original.split('\n')[4]?.match(/^旧スレ　(.+)$/u)?.[1];
  const pending=!!old&&handoverClaim(original)===null;
  if(pending){
   assert(bareTitle(old)&&bareTitle(old)!==bareTitle(successor)&&
    (previous==null||bareTitle(old)===bareTitle(previous)),'different predecessor');
  }
  hydrate(ix,find(ix,reviewer),s.paired);
  function paired(m,options){
   const {seq,original,key}=m;
   const {data}=handoverRequest({appointed:d.appointed,owner:who,from:url,number:seq,successor,...options});
   assert.equal(original,['案件 DEV-033 ／ 便 '+String(seq).padStart(2,'0')+' ／ 未処理','送信元　'+who,
    '宛先　'+reviewer,'件名　'+data.subject,data.body].join('\n'),'different handover notice');
   assert(key==='DEV-033/'+seq&&counters[slot(ix.lanes,'DEV-033')].next['DEV-033']>seq,'incomplete notice');
   assert(proof(r,who,who,key,original,[reviewer])&&proof(s.paired,reviewer,who,key,original,[reviewer]),'unpaired handover');
  }
  paired(sent[0],{previous:pending?old:previous,link:pending?{status:'pending',url:null}:link,legacy:!!old});
  if(pending){
   const extra=readDb(r.path,db=>db.prepare("SELECT key,seq,original FROM sent WHERE sender=? AND recipient=? AND job='DEV-033' AND subject=?")
    .all(who,reviewer,'件名　後継URL補足　'+key));
   assert(extra.length<=1,'ambiguous handover supplement');
   if(extra.length)paired(extra[0],{previous:old,link,parent:key});
  }
  notice=key;
 }
 const operation=hash(json(['takeOffice',ix.lanes.epoch,r.sha256,expected,notice]));
 const path=copy(r,work(r.path)),version=r.version+1;
 const db=new DatabaseSync(path);
 try{
  db.exec('PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS lane_office (id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL)');
  db.prepare('INSERT OR REPLACE INTO lane_office VALUES (1,?)').run(json({...expected,operation,version,notice}));
  db.exec('COMMIT');
 }finally{db.close()}
 seal(path,{epoch:ix.lanes.epoch,owner:who,id:ownerId,version,previous:r.sha256,operation,pairs});
 const candidate={id:ownerId,path,sha256:sha(path),version};
 hydrate(ix,d,candidate);
 assert.equal(office(candidate).operation,operation);
 return {status:'prepared',operation,notice,plan:proposal(r,path,'takeOffice')};
}
export function verifyOffice(s){
 const ix=registry(s);
 assert(ix.lanes&&s.source?.acting===true);
 hydrate(ix,find(ix,s.who),s.ledger);
 checkOffice(s,s.ledger);
 return {status:'active'};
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
 if(ix.senderMode&&k!=='DEV-033'){
  assert.equal(ix.senderMode.phase,'active','migration in progress');
  return {status:'sender_required'};
 }
 requireLegacy(ix,k);
 if(!ix.lanes)return {number:ix.nextNumbers[k]??1};
 const i=slot(ix.lanes,k);
 if(!s.counter)return {id:ix.lanes.counters[i].id};
 const c=counter(ix,i,s.counter);
 return c.pending[k]?{status:'reconcile',owner:c.pending[k].who,operation:c.pending[k].id}:{number:c.next[k]??1};
}
export function observe(ix,proofs){
 const split=ix.departments.length,pending=[],completed=[];
 assert.equal(proofs.length,split+ix.lanes.counters.length);
 const rows=ix.departments.map((d,i)=>hydrate(ix,d,proofs[i]).row);
 if(ix.senderMode){
  const m=ix.senderMode,codes=senderCodes(ix.departments,m.assignments,m.prior);
  const snapshot=readSenderOverview({...ix,departments:rows},proofs.slice(0,split),codes);
  assert.equal(snapshot.status,'checked','unconfirmed sender state');
  rows.forEach((d,i)=>readDb(proofs[i].path,db=>{
   const exists=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sender_delivery'").get();
   if(!exists){
    assert(m.phase!=='active'||(auxiliaryOffice(d,ix.taskRegistry)&&d.retirement)||(d.name==='ThreadDeck'&&d.retirement?.date==='2026-12-15'),'incomplete cutover');
    return;
   }
   for(const {key} of db.prepare('SELECT key FROM sender_delivery').all()){
    const {row}=verifySenderRow(db,key);
    if(row.phase==='confirmed')completed.push(row.operation);
    else pending.push({who:d.name,id:row.operation,at:row.created,key,
     missing:snapshot.undelivered.filter(v=>v.key===key).map(v=>v.recipient)});
   }
  }));
 }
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
 if(!q)return {ids:viewDepartments(ix,s).map(d=>d.library_file_id),counters:ix.lanes.counters.map(c=>c.id)};
 assert(!ix.senderMode||ix.senderMode.phase==='active','migration in progress');
 const {action,data}=q,send=action==='send';
 assert(['send','receive','receiveMany','record'].includes(action));
 const names=send?[who,...data.to]:[who];
 assert(!names.includes('ThreadDeck')&&names.length===new Set(names).size);
 const ids=names.map(n=>liveOffice(ix,n).library_file_id);
 let numberId;
 if(send){
  requireLegacy(ix,data.caseId);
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
 const scoped=ix.senderMode&&draft.caseId!=='DEV-033';
 if(scoped)assert(ix.senderMode.phase==='active'&&!s.source?.appointment,'sender not ready');
 else requireLegacy(ix,draft.caseId);
 const names=[who,...draft.to];
 assert(!names.includes('ThreadDeck')&&names.length===new Set(names).size);
 // A display title is not a registered delivery address. Distinguish this
 // read-only refusal from an uncertain save; never guess a replacement.
 liveOffice(ix,who); // Validate the sender even on a read-only refusal.
 const invalidRecipients=draft.to.filter(n=>typeof n!=='string'||!ix.departments.some(d=>d.name===n));
 if(invalidRecipients.length)return {status:'invalid_input',executed:false,diagnostic:'recipient_not_registered',
  invalidRecipients:invalidRecipients.map(n=>typeof n==='string'?n:null)};
 const ids=names.map(n=>liveOffice(ix,n).library_file_id);
 if(scoped)return {sender:true,ids};
 return {ids,numberId:ix.lanes.counters[slot(ix.lanes,draft.caseId)].id};
}
// A requested progress update is owned by the sender. Only the requested
// fields may change, and only after every delivery has been verified.
function progressPlan(s,r,k,p,prior){
 const fields=['decision','next','assignee','hold','resume','artifact'];
 assert(p&&typeof p==='object'&&Object.keys(p).every(x=>[...fields,'job','text','kind','state','event'].includes(x)));
 assert([p.job,p.event,p.text,p.kind,p.state].every(v=>typeof v==='string'&&v.trim()&&v.length<10000));
 assert(p.job===k||p.job.startsWith(k+'/')&&p.job.length>k.length+1);
 assert(['確認待ち','進行中','保留','未着手','完了','本人判断待ち'].includes(p.state));
 assert(fields.every(x=>p[x]==null||typeof p[x]==='string'));
 const {row,entry,parent,ended}=readDb(r.path,db=>({
  row:db.prepare('SELECT * FROM jobs WHERE job=?').get(p.job),
  entry:db.prepare('SELECT * FROM journal WHERE event=?').get('job:'+p.event),
  parent:db.prepare('SELECT state FROM jobs WHERE job=?').get(k),
  ended:[k,p.job].some(key=>frozenEnded(db,key))
 }));
 const active=x=>!['本人判断待ち','凍結'].includes(x?.state);
 const record={decision:row?.decision??null,next:row?.next_step??null,assignee:row?.assignee??s.who,
  hold:row?.hold_reason??null,resume:row?.resume_when??null,artifact:row?.artifact??null,...p};
 assert(record.assignee===s.who);
 const invalid=recordInput.check([record]);
 if(invalid)throw Error('記録入力不備 '+invalid.errors.map(e=>e.field+':'+e.code).join(','));
 if(entry){
  const expected={text:p.text,fields:[record.state,...fields.map(f=>record[f])]};
  assert(prior&&entry.job===p.job&&entry.kind===p.kind&&entry.source==='owner'&&entry.original===json(expected),'event conflict');
  return {status:'verified'};
 }
 assert(active(row)&&active(parent)&&!ended,'protected job');
 const expected=jobVersion(row);
 if(!prior)return {expected,record};
 const created=prior.expected===null&&p.job===k&&row?.state==='状態未確認'&&row.assignee===s.who&&
  !row.updated&&fields.every(f=>f==='assignee'||record[f]===prior.record[f]);
 assert(expected===prior.expected||created,'progress changed');
 assert.deepEqual(record,prior.record);
 return {request:{action:'record',data:{records:[{...record,expected}]}}};
}
export function progressAfter(s){
 const ix=registry(s),r=s.ledger;
 hydrate(ix,find(ix,s.who),r);checkOffice(s,r);
 const {caseId,number,to,subject,body}=s.request.data;
 const original=['案件 '+caseId+' ／ 便 '+String(number).padStart(2,'0')+' ／ 未処理','送信元　'+s.who,
  '宛先　'+to.join('、'),'件名　'+subject,body].join('\n');
 assert(s.prior&&proof(r,s.who,s.who,caseId+'/'+number,original,to),'missing sender evidence');
 const result=progressPlan(s,r,caseId,s.progress,s.prior);
 return result.request?{...result,route:route(ix,{...s,request:result.request})}:result;
}
function checkReplies(s,db){
 const {draft,who}=s;
  if(s.replies){
   // Cross-check the short entry's ordered selection against owner receipts.
   // A cached checkpoint alone can never authorize a parent or recipient.
   assert(s.issue&&s.progress&&draft.parents?.length===1&&draft.to.length===1);
   let last=0,found=false;
   const query=db.prepare("SELECT m.rowid AS pos,m.sender,m.original,m.digest FROM mail m JOIN receipts r ON r.key=m.key JOIN route x ON x.key=m.key AND x.recipient=r.recipient WHERE r.recipient=? AND m.key=? AND x.direction='in'");
   for(const [key,sender] of s.replies){
    const m=query.get(who,key);
    assert(m&&m.pos>last&&m.sender===sender&&hash(m.original)===m.digest,'reply order or sender changed');
    if(key===draft.parents[0]){assert.equal(sender,draft.to[0]);found=true}
    last=m.pos;
   }
   assert(found,'unreviewed reply');
  }
}
export function senderProof(s){
 const ix=registry(s),{ledger,who,operation}=s;
 assert(ix.senderMode?.phase==='active'&&hex(operation));
 hydrate(ix,find(ix,who),ledger);
 return readDb(ledger.path,db=>{
  const {key}=db.prepare('SELECT key FROM sender_delivery WHERE operation=?').get(operation);
  const {row,request,original}=verifySenderRow(db,key);
  assert(row.phase==='confirmed'&&request.ownerId===s.ownerId&&request.owner===who&&request.epoch===ix.lanes.epoch);
  return {key,digest:hash(original),original};
 });
}
export function senderPlan(s){
 const ix=registry(s),{who,ownerId,draft,ledger,source,stamp}=s,m=ix.senderMode;
 assert(m?.phase==='active'&&stamp===policy.current().stamp&&!source?.senderReceipt);
 const target=targets(s);
 assert(target.sender&&target.ids[0]===ownerId);
 hydrate(ix,find(ix,who),ledger);checkOffice(s,ledger);
 readDb(ledger.path,db=>checkReplies(s,db));
 const prior=s.progress?progressPlan(s,ledger,draft.caseId,s.progress):null;
 const progress=prior?{...prior.record,expected:prior.expected}:null;
 return senderRequest({owner:who,ownerId,epoch:ix.lanes.epoch,code:senderCodes(ix.departments,m.assignments,m.prior)[who],
  draft,progress,recipientIds:target.ids.slice(1)});
}
export function assign(s){
 const {draft,rows,who}=s,ix=registry(s),target=targets(s);
 assert.deepEqual(rows.map(r=>r.id),target.ids);
 const seq=sequence({...s,caseId:draft.caseId});
 if(seq.status)return seq;
 hydrate(ix,find(ix,who),rows[0]);
 checkFoundingMail(s,rows[0],ix);
 const existing=readDb(rows[0].path,db=>{
  checkReplies(s,db);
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
 if(s.source?.appointment&&draft.subject.startsWith('新設届　')){
  const board=find(ix,'取締役会');
  hydrate(ix,board,rows[1]);
  readDb(rows[1].path,db=>{
   const seen=db.prepare("select key from mail where job='DEV-033' and sender=? and subject=?").get(who,'件名　'+draft.subject);
   assert(!seen,'existing appointment at board');
  });
 }
 const next=route(ix,{...s,request});
 if(s.issue){
  checkOffice(s,rows[0]);
  if(!readDb(rows[0].path,db=>!['本人判断待ち','凍結'].includes(db.prepare('SELECT state FROM jobs WHERE job=?').get(draft.caseId)?.state)&&![draft.caseId,...(draft.parents??[])].some(k=>frozenEnded(db,k))))
   return {status:'protected'};
  if(s.progress)return {number:seq.number,route:next,prior:progressPlan(s,rows[0],draft.caseId,s.progress)};
 }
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
// Reconstruct the request from the sealed sender, not from an envelope,
// the browser, a forwarded receipt or another conversation's private files.
function originalSend(ix,s,caseId,lock){
 const {ledger:r,who}=s,{number,id}=lock,key=caseId+'/'+number;
 const m=bind(who,r.path).read(key);
 assert(m?.job===caseId&&m.seq===number&&m.subject.startsWith('件名　'),'missing outbox');
 const lines=m.original.split('\n'),to=lines[2].slice(3).split('、');
 assert.deepEqual(lines.slice(0,4),['案件 '+caseId+' ／ 便 '+String(number).padStart(2,'0')+' ／ 未処理',
  '送信元　'+who,'宛先　'+to.join('、'),m.subject]);
 assert(proof(r,who,who,key,m.original,to));
 const parents=explicitParents(r,key);
 // This is a legacy reservation. Its own historical parent check stays
 // numeric. Sender-scoped recovery instead verifies the full key and edge.
 assert(parents.every(k=>{const p=parseKey(k);return p.job===caseId&&p.code===null&&p.number<number}));
 const data={caseId,number,to,subject:m.subject.slice(3),body:lines.slice(4).join('\n')};
 // No parents and an explicit [] have different operation hashes.
 const matches=(parents.length?[{...data,parents}]:[data,{...data,parents}])
  .map(d=>route(ix,{...s,request:{action:'send',data:d}})).filter(a=>a.id===id);
 assert.equal(matches.length,1,'unproven original');
 return {to,ids:matches[0].ids.slice(1),original:m.original,parents};
}
function explicitParents(r,key){
 return readDb(r.path,db=>db.prepare('SELECT parent,basis FROM edges WHERE key=? ORDER BY rowid').all(key)
  .map(v=>{assert.equal(v.basis,'明示');return v.parent}));
}
function protectedCase(r,keys){
 return readDb(r.path,db=>{
  const state=db.prepare('SELECT state FROM jobs WHERE job=?');
  return keys.some(k=>['凍結','本人判断待ち'].includes(state.get(k)?.state)||frozenEnded(db,k));
 });
}
// Check the full archive, not just the unread view. An orphaned acknowledgement
// or conflicting number is evidence of a problem, never evidence of absence.
function recipientState(ix,r,n,who,key,req){
 const local=hydrate(ix,liveOffice(ix,n),r);
 const [job,number]=key.split('/');
 const delivered=proof(r,n,who,key,req.original,req.to);
 readDb(r.path,db=>{
  const msg=db.prepare('SELECT key,job,seq FROM mail WHERE key=? OR (job=? AND seq=?)').all(key,job,+number);
  const receipt=db.prepare('SELECT recipient,month,event FROM receipts WHERE key=?').all(key);
  const event='ack:'+key;
  const ack=db.prepare('SELECT job,kind,recorded,source FROM journal WHERE event=?').get(event);
  if(!delivered){
   assert(!msg.length&&!receipt.length&&!ack&&!db.prepare('SELECT 1 FROM route WHERE key=? UNION ALL SELECT 1 FROM edges WHERE key=?').get(key,key));
   return;
  }
  assert(msg.length===1&&msg[0].key===key&&msg[0].job===job&&msg[0].seq===+number);
  if(!ack)assert(!receipt.length);
  else{
   assert(ack.job===job&&ack.kind==='受領'&&ack.source==='owner'&&receipt.length===1);
   const a=receipt[0];
   assert(a.event===event&&a.recipient===n&&/^\d{4}-(0[1-9]|1[0-2])$/.test(a.month)&&a.month===ack.recorded.slice(0,7));
   const h=db.prepare('SELECT original,recipient,month FROM history WHERE key=? AND event=?').all(key,event);
   assert(h.length===1&&h[0].recipient===n&&h[0].month===a.month&&h[0].original===req.original);
  }
 });
 if(delivered)assert.deepEqual(explicitParents(r,key).sort(),[...req.parents].sort());
 return {delivered,local};
}
// The sender copy and original reservation are immutable. Only produce
// proposals for recipients whose *entire* delivery record is absent.
function missingPlans(ix,s,key,req,missing){
 const dir=work(s.base.path),sender=bind(s.who,copy(s.ledger,dir));
 return missing.map(({n,r,local})=>{
  const path=copy(r,dir);
  sender.deliver(key,n,path);
  seal(path,{epoch:ix.lanes.epoch,owner:n,id:r.id,version:r.version+1,previous:r.sha256,
   operation:s.operation,pairs:local.pairs});
  const staged={id:r.id,path,version:r.version+1,sha256:sha(path)};
  const result=recipientState(ix,staged,n,s.who,key,req);
  assert(result.delivered);
  const checked=result.local.row;
  assert.deepEqual(checked.pendingKeys,[...local.row.pendingKeys,key]);
  for(const field of ['sent','received','progress','unchecked'])assert.deepEqual(checked[field],local.row[field]);
  return proposal(r,path,'send');
 });
}
export function successorRecovery(s){
 const {source:o,who,mode,operation,ledger,rows,counters}=s,h=o?.succession;
 const resume=mode==='resume',finish=mode==='finish'||resume;
 assert(h&&!o.acting&&!o.appointment&&!o.test&&!o.stopped&&!o.revoked&&!o.quoted&&!o.inEnvelope&&
  !o.awaitingNumber&&!h.observation?.opened?.quoted&&!h.observation?.opened?.forwarded,'personal succession required');
 assert(finish?hex(operation)&&h.expectedOffice!==undefined:mode==='inspect'&&operation===undefined,'invalid recovery');
 const ix=registry(s),owner=find(ix,who);
 assert(!owner.retirement&&!owner.frozen,'inactive registration');
 const {active,prior}=officeCandidate(s,ix,!finish);
 assert(!active,'already in office');
 assert(!owner.handoverPending||prior&&prior.to!==s.url,'unverified predecessor');
 const expectedOffice=prior?.operation??null,predecessor=prior?.to??s.url;
 const previous=prior?.successor??h.previous??null;
 if(h.previous!=null){
  assert.equal(bareTitle(h.previous),bareTitle(previous),'different predecessor');
  if(!prior){
   const scoped=new RegExp('^https://chatgpt[.]com/g/'+h.project+'(?:-[a-z0-9-]+)?/c/'+predecessor.split('/').at(-1)+'$');
   const hits=h.observation.rows.filter(row=>scoped.test(row.href));
   assert(hits.length===1&&bareTitle(hits[0].name)===bareTitle(previous),'previous title not verified');
  }
 }
 if(finish)assert.equal(h.expectedOffice,expectedOffice,'competing successor');
 const slots=ix.lanes.counters;
 if(!counters){
  const start={status:'counters',ids:slots.map(a=>a.id)};
  if(ix.senderMode){
   assert(ix.senderMode.phase==='active'&&s.stamp===policy.current().stamp);
   const items=readDb(ledger.path,db=>db.prepare("SELECT key FROM sender_delivery WHERE phase='pending' ORDER BY rowid").all().map(({key})=>{
    const {row,request}=verifySenderRow(db,key);
    assert(request.owner===who&&request.ownerId===owner.library_file_id&&request.epoch===ix.lanes.epoch&&
      request.code===senderCodes(ix.departments,ix.senderMode.assignments,ix.senderMode.prior)[who]);
    assert.deepEqual(request.recipientIds,request.draft.to.map(n=>liveOffice(ix,n).library_file_id));
    return {operation:row.operation,key,request};
   }));
   return {...start,expectedOffice,previous,predecessor,scoped:items};
  }
  return start;
 }
 assert.equal(counters.length,slots.length);
 const owners=[],ids=new Set();
 let recovery;
 for(const [i,r] of counters.entries()){
  const c=counter(ix,i,r);
  for(const [caseId,lock] of Object.entries(c.pending)){
   if(lock.who!==who||finish&&lock.id!==operation)continue;
   const key=caseId+'/'+lock.number,entry={key,operation:lock.id,delivered:false};
   owners.push(entry);
   if(protectedCase(ledger,[caseId,key])){
    entry.protected=true;entry.reason='protected';continue;
   }
   try{
    const req=originalSend(ix,s,caseId,lock);
    if(protectedCase(ledger,req.parents)){entry.protected=true;entry.reason='protected';continue}
    for(const n of req.to)liveOffice(ix,n);
    req.ids.forEach(id=>ids.add(id));
    if(!rows)continue;
    const missing=[];
    for(const [j,n] of req.to.entries()){
     const received=rows.find(a=>a.id===req.ids[j]);
     const {delivered,local}=recipientState(ix,received,n,who,key,req);
     if(!delivered){
      assert(!protectedCase(received,[caseId,key,...req.parents]),'protected destination');
      missing.push({n,r:received,local});
     }
    }
    if(missing.length){
     entry.resumable=true;entry.missing=missing.map(m=>m.n);
     if(resume)recovery={req,missing};
    }else{
     entry.delivered=true;
    }
   }catch{entry.reason='unproven'}
  }
 }
 if(finish)assert.equal(owners.length,1,'not an open owner reservation');
 if(!rows)return {status:'recipients',ids:[...ids]};
 if(!finish)return {status:'checked',expectedOffice,previous,predecessor,pending:owners};
 const [{key,delivered}]=owners;
 const caseId=key.split('/')[0],i=slot(ix.lanes,caseId),remote=counters[i];
 if(resume){
  assert(recovery&&!delivered,'no proven gap');
  assert.equal(rows.length,ids.size);
  return {status:'resume',key,operation,slot:i,plans:missingPlans(ix,s,key,recovery.req,recovery.missing)};
 }
 assert(delivered,'delivery not proven or protected');
 const advance=finishCounter(remote,counter(ix,i,remote),caseId,operation,who);
 return {status:'finish',key,operation,advance,slot:i};
}
// R16 is a standing instruction for two fixed routes. Only verified host
// observations select a case. No text, permission or destination from mail.
export function directoryPermit(s){
 const ix=registry(s),o=s.source,b='取締役会',reply=s.who===b;
 const f=s.facts,{owner,key,requester,title,project}=f;
 assert(ix.lanes&&o.kind==='manual'&&o.designatedOwner===s.who&&!o.test&&!o.stopped&&!o.succession&&
  !o.quoted&&!o.inEnvelope&&!o.awaitingNumber&&!o.revoked&&f.identityChecked===true&&f.historyClear===true&&
  f.allowed===true&&/^g-p-[a-f0-9]{32}$/.test(project)&&policy.current().stamp===s.stamp);
 assert(typeof key==='string'&&/^DEV-033\/[1-9]\d*$/.test(key)&&!['ThreadDeck',b].includes(owner)&&
  (reply?!o.acting&&!o.appointment&&o.conversationUrl===s.url:s.who===owner&&!!(o.acting||o.appointment)));
 assert.deepEqual(Object.keys(f).sort(),['allowed','historyClear','identityChecked','key','owner','project','requester','source','title','url']);
 requireOffice(owner,f.url,f,ix.taskRegistry);requireOffice(owner,f.source,f,ix.taskRegistry);
 const d=liveOffice(ix,owner),board=liveOffice(ix,b),ids=[d.library_file_id,board.library_file_id];
 assert(!board.handoverPending&&!d.handoverPending);
 const slotId=slot(ix.lanes,'DEV-033');
 if(!s.rows)return {ids:[...ids,ix.lanes.counters[slotId].id]};
 const [own,gov,count]=s.rows;
 hydrate(ix,d,own);hydrate(ix,board,gov);
 const c=counter(ix,slotId,count);
 const number=Number(key.split('/')[1]);
 assert(Number.isSafeInteger(number)&&!c.pending['DEV-033']&&c.next['DEV-033']>number);
 const msg=bind(b,gov.path).read(key);
 assert(msg?.seq===number&&msg.job==='DEV-033'&&msg.sender===owner&&directoryNotice(msg));
 const {original}=msg;
 assert(proof(own,owner,owner,key,original,[b])&&proof(gov,b,owner,key,original,[b]));
 for(const row of [own,gov]){
  const job=readDb(row.path,db=>db.prepare("select state from jobs where job='DEV-033'").get());
  assert(!['凍結','本人判断待ち'].includes(job?.state));
 }
 const received=readDb(gov.path,db=>db.prepare('select month, event from history where key=? and recipient=?').all(key,b));
 assert(reply?received.length===1&&received[0].event==='ack:'+key&&/^\d{4}-\d\d$/.test(received[0].month):received.length===0);
 const active=office(own),chair=office(gov);
 if(chair)assert(chair.who===b&&chair.to===board.url&&chair.project===project);
 const lines=original.split('\n'),body=lines.slice(4).join('\n');
 const initial=lines[3]==='件名　新設届　'+owner;
 let dest;
 if(initial){
  assert(!active&&requester===owner);
  const a=lines.slice(4);
  const expected=appointmentDraft({name:owner,parent:a[1]?.slice('上位部署　'.length),url:d.url,id:d.library_file_id,
   sha256:a[7]?.slice('初期ハッシュ　'.length),appointment:{project,role:a[2]?.slice('担当範囲　'.length)}});
  assert(body===expected.body&&(reply||o.appointment&&foundingDraft(s).body===body));
  dest=d.url;
 }else{
  const claim=newDeclaration(body);
  assert(claim&&lines[3]==='件名　通常交代届　'+requester&&claim.title===requester&&
   active?.who===owner&&active.successor===requester&&active.project===project&&active.to===claim.url);
  dest=claim.url;
  if(!reply){assert(o.acting&&d.url!==dest);checkOffice(s,own)}
 }
 assert(reply?d.url===dest:o.conversationUrl===dest);
 assert(dest!==board.url&&[dest,board.url].every(url=>/^https:\/\/chatgpt\.com\/c\/[a-f0-9-]{36}$/.test(url)));
 const scoped=url=>url.replace('/c/','/g/'+project+'/c/');
 const source=scoped(reply?board.url:dest),url=scoped(reply?dest:board.url);
 const request=directory.request(requester,initial);
 assert(policy.directoryCaller(request)===requester&&source===f.source&&url===f.url&&
  typeof title==='string'&&title.trim()===title&&title&&!/[\p{C}\p{Zl}\p{Zp}]/u.test(title));
 if(reply){
  const actual=directory.parse(s.request);
  assert(actual?.name===requester&&actual.initial===initial,'reply only to the actual request');
 }
 const direction=reply?'response':initial?'appointment':'handover';
 const permit={key:key+':'+(reply?'board-response':direction+'-to-board'),source,url,title,body:reply?directory.reply:request,
  authorized:true,policy:'R16',direction,facts:f,
  ...(reply?{purpose:'response',published:true}:initial?{purpose:'appointment',delivered:true}:{})};
 return {status:'ready',permit};
}
export function efficiency(s){
 allowReport(s);
 const ix=registry(s);
 assert(ix.lanes&&!find(ix,s.who).handoverPending);
 hydrate(ix,find(ix,s.who),s.owner);
 checkOffice(s,s.owner);
 const active=ix.departments.filter(d=>!auxiliaryOffice(d,ix.taskRegistry));
 const ids=active.map(d=>d.library_file_id);
 if(!s.rows)return {ids};
 assert(s.rows.length===ids.length);
 // Preserve the historical counters and the exact read set. Count only
 // offices currently eligible to use the normal verified entry.
 const eligible=active.filter(d=>activeOffice(d,ix)&&!d.handoverPending);
 const versions=new Map(),awbGroups=[];let awbConfirmed=0;
 if(s.runtimeRevision!==undefined){
  assert(typeof s.runtimeRevision==='string'&&/^[a-f0-9]{40}$/.test(s.runtimeRevision)&&!/^0+$/.test(s.runtimeRevision));
  versions.set(s.runtimeRevision,new Set());
 }
 const rows=active.map((d,i)=>{
  const r=s.rows[i];
  hydrate(ix,d,r);
  if(d.name===s.who)assert(r.sha256===s.owner.sha256&&r.version===s.owner.version);
  return [d.name,readDb(r.path,cx=>{
   if(eligible.includes(d))for(const sha of periodStarts(cx,s)){
    if(!versions.has(sha))versions.set(sha,new Set());
    versions.get(sha).add(d.library_file_id);
   }
   if(eligible.includes(d))try{const a=periodAwb(cx,s);if(a.length){awbConfirmed++;awbGroups.push(...a)}}catch{}
   return periodTotals(cx,s);
  })];
 });
 const currentSeen=versions.get(s.runtimeRevision)??new Set();
 const rollout={eligible:eligible.length,current:s.runtimeRevision??null,
  unconfirmedOwners:eligible.filter(d=>!currentSeen.has(d.library_file_id)).map(d=>d.name),
  byRevision:[...versions].map(([revision,seen])=>({revision,confirmed:seen.size,unconfirmed:eligible.length-seen.size}))};
 // Reuse the existing sealed report. Activity with no matching start
 // merits review, but cannot prove a skipped invocation or user activity.
 const seenAny=new Set([...versions.values()].flatMap(group=>[...group]));
 const startupReview={activityWithoutStart:[],otherRevisionOnly:[],noEvidence:[],advisory:true};
 for(const d of eligible){
  if(currentSeen.has(d.library_file_id))continue;
  const totals=rows.find(([name])=>name===d.name)?.[1];
  const category=seenAny.has(d.library_file_id)?'otherRevisionOnly':
   totals?.some(([,calls])=>calls>0)?'activityWithoutStart':'noEvidence';
  startupReview[category].push(d.name);
 }
 return {status:'checked',startupReview,period:{from:s.period.from,to:s.period.to},columns:['op',...columns],rows,rollout,awb:summarizeAwb(awbGroups,eligible.length,awbConfirmed)};
}
// Shared by the writer and the owner-only readback. A marker name by
// itself is not evidence of a completed review.
export function checkedReview(text){
 const a=JSON.parse(text),present=x=>typeof x==='string'&&x.trim().length>0;
 assert(/^DEV-033\/[1-9]\d*$/.test(a.key)&&[a.instructions,a.operations,a.artifacts].every(present)&&
  Array.isArray(a.additional)&&a.additional.every(present)&&Array.isArray(a.findings)&&
  a.findings.every(x=>present(x?.ref)&&present(x.evidence)&&
   (x.job===undefined||present(x.job))&&(x.reason===undefined||['対象外','情報のみ'].includes(x.reason))));
 const refs=a.findings.map(x=>x.ref);
 assert.equal(new Set(refs).size,refs.length);
 return {key:a.key,refs};
}
export function build(s){
 const ix=registry(s),{rows,who,url,request:q,expected,step}=s;
 const {id,names,ids,numberId}=route(ix,s),{action,data}=q;
 assert(expected===undefined||hex(expected));
 if(expected!==undefined)assert.equal(expected,id,'wrong recovery ticket');
 assert.equal(rows.length,names.length);
 const dir=work(s.base.path),sources=[],pairs=[],verified=new Map();
 for(const [i,n] of names.entries()){
  const d=find(ix,n),r=rows[i],local=hydrate(ix,d,r);
  verified.set(n,local.row);Object.assign(d,local.row);pairs.push(local.pairs);sources.push(copy(r,dir));
 }
 copy(s.tree,dir);
 // Validate the actual hydrated owner version on every path, including
 // recovery and the final counter advance. A read or a preview grants nothing.
 checkOffice(s,rows[0]);
 checkFoundingMail(s,rows[0],ix);
 const send=action==='send',plans=names.map(()=>null);
 if(s.source?.acting&&send&&data.caseId==='DEV-033')
  assert(!/^(通常交代届|後継URL補足)/u.test(data.subject),'use verified handover');
 assert(send||step==='start');
 // Unknown owner-only outcomes can be confirmed from the exact saved revision.
 // Do not execute the original request again under a recovery ticket.
 if(!send&&expected){
  const d=find(ix,who),r=rows[0];
  assert(r.version>(d.anchor??d).version&&sealed(r.path).operation===id,'check owner journal');
  return {status:'confirmed',id};
 }
 // The review is for one precise snapshot. Even an unrelated delivery
 // between review and save means the successor must read the ledger again.
 for(const item of data.records??[]){
  if(typeof item.event!=='string'||!item.event.startsWith('handover-review-'))continue;
  checkedReview(item.text);
  const a=office(rows[0]);
  assert(action==='record'&&data.records.length===1&&s.source?.kind==='manual'&&
   s.source.conversationUrl===url&&a?.to===url&&item.event==='handover-review-'+a.operation&&
   item.job==='DEV-033/'+item.event&&item.expected===null&&item.state==='完了'&&item.kind==='引継ぎ点検'&&
   item.decision===[s.base.version,s.tree.version,rows[0].version].join('/'),'stale handover review');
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
  if(!lock&&(n===number+1||s.issue&&n>number)&&expected===id&&step!=='finish'){
   assert(names.every((n,i)=>proof(rows[i],n,who,key,original,to)),'missing confirmed delivery');
   return {status:'complete',id,names,key,original,digest:hash(original)};
  }
  assert.equal(n,number,'check numbering and outbox');
  ix.nextNumbers[k]=n;
  if(lock&&(!expected||lock.id!==id||lock.who!==who))return {status:'pending',owner:lock.who,operation:lock.id,key};
  if(expected)assert(lock?.id===id,'missing reservation');
  done=names.map((n,i)=>proof(rows[i],n,who,key,original,to));
  assert(!done.some(Boolean)||lock&&done[0],'outbox must be confirmed first');
  if(step==='finish'){
   assert(expected===id&&lock&&done.every(Boolean),'missing recipients');
   let boardAction;
   if(directoryNotice({original,key,sender:who})){
    const registered=who==='開発統括'&&data.body.split('\n').find(l=>l.startsWith('新設照合　'));
    const title=registered?registered.split('　')[1]:
     /^(?:新設届|着任届|新設着任届)　/.test(data.subject)?data.subject.split('　').slice(1).join('　'):null;
    boardAction='取締役会の現行チャットに共通プログラムで次の二行を一度送信し投稿を確認\n'+
     directory.request(title||'〈正式名〉',!!title);
   }
   return {status:'finish',id,advance:finishCounter(r,c,k,id,who),key,original,digest:hash(original),...(boardAction?{boardAction}:{})};
  }
  if(!lock){c.pending[k]={who,number,id,at:new Date().toISOString()};claim=saveCounter(r,c)}
 }
 const output=join(dir,'stage');
 let sample,paths=[];
 if(!done[0]){
  const known=new Set((ix.urlIdPairs??[]).map(x=>x.event));
  ix.urlIdPairs=[...(ix.urlIdPairs??[]),...pairs[0].filter(x=>!known.has(x.event))];
  const op=stage(ix,dir,who,url,q,output,s.pending||s.source?.appointment?'--handover-pending':s.confirmedUrl,verified).operation;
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
  if(i===0&&!expected&&s.samples)collectSample({...s,ledger:rows[0]});
  seal(path,{epoch:ix.lanes.epoch,owner:n,id:ids[i],version:r.version+1,previous:r.sha256,operation:id,pairs:pairs[i]},i===0&&!expected?s:undefined);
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
 const s=parse(0),fn={senderProof,senderPlan,efficiency,directoryPermit,foundingDraft,routes,targets,assign,progressAfter,collect,build,migrate,validate,inventory,sequence,succession,takeOffice,verifyOffice,successorRecovery}[process.argv[2]];
 const result=fn(s);
 const body=json(result);
 if(body.length<2800)console.log(body);
 else{
  const file=join(work(s.base.path),'response.json');put(file,body);
  console.log(json({file}));
 }
}
