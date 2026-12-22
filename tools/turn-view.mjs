// Render only explicitly requested owner data. The cursor acknowledges a view,
// never a receipt. A lost cursor can only cause a full read-only response.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdirSync,renameSync,mkdtempSync,existsSync,rmdirSync} from 'node:fs';
import {join,basename} from 'node:path';
import {pathToFileURL} from 'node:url';
import {hash,filename,jobVersion,ownerMemory,directoryNotice,retiredOffice} from './work-ledger.mjs';
import {nextName,rememberRole} from './role.mjs';
import {prepareLink} from './handover-link.mjs';
import policyCompiler from './project-policy.cjs';
import {classifyCommand} from './thread-inbox.mjs';
import {resumeStep} from './save-check.mjs';
import {overview,formatOverview,verifyRoster} from './ledger-overview.mjs';
import {rejectConflict} from './workspace.mjs';
import {checkOriginals} from './inbox-check.mjs';
import {ownerEvidence} from './owner-evidence.mjs';
import repos from './repository-directory.cjs';
import {saveOne,identify as seriesOwner,excludeTasks} from './series.mjs';
import {collectSample} from './efficiency.mjs';
import {checkOffice,office,officeReservations,checkedReview} from './ledger-lanes.mjs';
import {deferredProgress,verifySenderRow} from './sender-delivery.mjs';
import {senderCodes} from './sender-id.mjs';

const get=p=>JSON.parse(readFileSync(p,'utf8'));
const hex=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
function directory({privateDir,who,url,ownerId,pins,officeKey}){
 assert(privateDir?.startsWith('/')&&who&&url&&ownerId&&pins?.idx&&pins?.org);
 const p=join(privateDir,'views',hash(JSON.stringify([who,url,ownerId,pins.idx,pins.org,...(officeKey?[officeKey]:[])])));
 mkdirSync(p,{mode:0o700,recursive:true});return p;
}
function persist(dir,name,body){
 const dst=join(dir,name);
 try{if(readFileSync(dst,'utf8')===body)return false}catch{}
 const tmp=mkdtempSync(join(dir,'view-'));
 writeFileSync(join(tmp,'data'),body,{mode:0o600});
 renameSync(join(tmp,'data'),dst);
 rmdirSync(tmp);
 return true;
}
function remember(s,rows){
 persist(directory(s),'latest.json',JSON.stringify({rows,digest:hash(JSON.stringify(rows))}));
}
export function cached(s){
 const d=directory(s),file=join(d,'latest.json');
 if(!existsSync(file))return null;
 try{
  const saved=get(file),rs=saved.rows;
  assert(saved.digest===hash(JSON.stringify(rs)));
  const ids=[s.pins.idx,s.pins.org,s.ownerId],names=['Kuranoe-Work-Index.json','Kuranoe-Organization-Tree.md',filename(s.who)];
  assert(rs.length===ids.length&&rs.every((r,i)=>r.id===ids[i]&&basename(r.path)===names[i]&&hex(r.sha256)&&Number.isSafeInteger(r.version)));
  if(!s.latest)return rs;
  return rs.map(r=>{
   try{
    const unchanged=!refreshOne(r,s.latest);
    return unchanged&&hash(readFileSync(r.path))===r.sha256?r:null;
   }catch{return null}
  });
 }catch{return null}
}
function refreshOne(r,latest){
 const hits=latest.filter(x=>x.library_file_id===r.id||x.name===basename(r.path));
 return hits.length!==1||hits[0].invalid||hits[0].library_file_id!==r.id||r.backing&&hits[0].file_id!==r.backing||!['number','string'].includes(typeof hits[0].version_id)||hits[0].name!==basename(r.path)||!/^(0|[1-9][0-9]*)$/.test(String(hits[0].version_id))||Number(hits[0].version_id)!==r.version;
}
function linkPreview(s,cx,ix,tree){
 const {mode,project,number,previous,successor,confirmedTitle,observation,key,paired,legacyChecked}=s.link;
 const review=mode==='review',owner=review?s.link.owner:s.who;
 const dest=owner==='取締役会'?'開発統括':'取締役会';
 const d=ix.departments.find(r=>r.name===owner);
 assert(d&&s.who===(review?dest:owner)&&(!s.link.owner||s.link.owner===owner),'handover owner');
 const details={mode,project,number,previous,successor,confirmedTitle,observation,who:s.who,owner,ownerId:d.library_file_id,from:d.url};
 if(mode==='start'){
  assert(!key,'existing declaration');
  const existing=cx.prepare("select key from sent where job='DEV-033' and sender=? and recipient=? and (subject=? or instr(original,?)>0 or instr(original,?)>0) order by seq desc limit 1")
   .get(owner,dest,'件名　通常交代届　'+successor,'「'+successor+'」へ交代','\n後継スレ　'+successor+'\n');
  // A title correction on the same successor must not allocate another key.
  if(!existing&&s.source?.conversationUrl&&s.source.conversationUrl!==d.url){
   const prior=cx.prepare("select key,original,digest from sent where job='DEV-033' and sender=? and recipient=? and subject like '件名　通常交代届　%' order by seq desc limit 1").get(owner,dest);
   if(prior&&hash(prior.original)===prior.digest&&prior.original.split('\n').at(-1)==='後継直通URL　'+s.source.conversationUrl)
    return {status:'existing',key:prior.key,request:null};
  }
  if(existing)return {status:'existing',key:existing.key,request:null};
 }else{
  const m=cx.prepare("select m.*,r.recipient from mail m join route r using(key) where m.key=? and m.job='DEV-033' and m.sender=? and r.recipient=? and r.direction=? and m.source='direct'")
   .get(key,owner,dest,review?'in':'out');
  assert(m,'missing local declaration');
  details.declaration={...m,paired,legacyChecked,continuityChecked:s.link.continuityChecked};
  details.chainChecked=s.link.chainChecked===true;
  if(mode==='supplement'){
   const prior=cx.prepare("select key from sent where job='DEV-033' and sender=? and recipient=? and subject=?")
    .get(owner,dest,'件名　後継URL補足　'+key);
   if(prior)return {status:'existing',key:prior.key,request:null};
  }
 }
 return prepareLink(ix,tree,details);
}
// Rebuild from immutable, routed originals and monthly history. This projection
// never grants publication or delivery. The existing paired verifier owns both.
export function directoryWork(cx,who,ix,tree){
 const board='取締役会',lead='開発統括',work=[];
 const rows=cx.prepare(`select m.key,m.subject,m.original,m.sender,m.digest,r.direction,r.recipient,h.month
  from mail m join route r using(key) left join history h on h.key=m.key and h.recipient=r.recipient
  where m.job='DEV-033' and m.source='direct' and
   (m.subject like '件名　通常交代届　%' or m.subject like '件名　後継URL補足　%' or
    instr(m.original,char(10)||'交代照合　') or instr(m.original,char(10)||'一括交代照合　'))
  order by m.seq`).all();
 const notices=new Map(),extra=new Map(),published=new Map();
 for(const line of tree.split('\n')){
  const [,key,detail]=line.split('　');
  if(key&&detail)published.set(key,detail);
 }
 for(const m of rows){
  assert(hash(m.original)===m.digest);
  if(m.subject.startsWith('件名　後継URL補足　'))extra.set(m.subject.split('　')[2],m);
  if(![board,lead].includes(m.sender)||m.recipient!==(m.sender===board?lead:board))continue;
  for(const line of m.original.split('\n')){
   const [kind,name,keys,from,to,...rest]=line.split('　');
   if(!['交代照合','一括交代照合'].includes(kind)||!keys||m.sender!==(name===board?lead:board))continue;
   const offset=kind==='交代照合'?0:1;
   for(const key of keys.split(','))notices.set(key,{name,from,to,m,version:Number(rest[offset]),base:rest[offset+1],target:rest[offset+2]});
  }
 }
 for(const m of rows){
  if(!m.subject.startsWith('件名　通常交代届　'))continue;
  const owner=m.sender,reviewer=owner===board?lead:board,key=m.key;
  if(m.recipient!==reviewer||who!==owner&&who!==reviewer)continue;
  const d=ix.departments.find(x=>x.name===owner),detail=published.get(key);
  const supplement=extra.get(key),n=notices.get(key);
  const claim=(supplement??m).original.split('\n').find(x=>x.startsWith('後継直通URL　'))?.split('　')[1];
  if(d&&!d.handoverPending&&detail?.startsWith(owner+'の後継URLを確認中。')&&
     detail.includes('旧URL `')&&!detail.includes('`'+d.url+'`'))continue;
  const middle=detail?.startsWith(owner+'の中間の交代。');
  const done=detail?.startsWith(owner+'の担当スレを交代。');
  if(d&&!d.handoverPending&&(middle||done&&(!claim||claim===d.url||tree.includes('旧URL `'+claim+'`'))))continue;
  if(d?.handoverPending&&d.handoverPending.key!==key&&(middle||done))continue;
  let stage,actor=reviewer;
  if(!d||d.frozen||d.retirement||ix.operation||done||supplement&&(supplement.sender!==owner||supplement.recipient!==reviewer))stage='照合保留';
  else if(who===reviewer&&(!m.month||supplement&&!supplement.month))stage='届出受領';
  else if(n&&n.name===owner&&n.to!=='確認中'){
   actor=board;
   if(n.version!==Number(ix.org_version)+1||n.base!==ix.org_sha256||n.from!==d.url||claim&&claim!==n.to)stage='通知再照合';
   else if(who===board&&owner===board&&!n.m.month)stage='事前通知受領';
   else stage='両台帳照合・公開・再読';
  }else if(d.handoverPending?.key===key||n?.to==='確認中'&&detail)stage='後継URL再照合';
  else if(n)stage='通知再照合';
  else stage='独立照合・事前通知';
  // A UI hint only. The active appointment, paired notice and exact
  // proposed roster are verified separately at each publication phase.
  const selfAvailable=who===board&&owner===board&&claim&&!supplement&&!n&&stage==='独立照合・事前通知';
  work.push({key,owner,reviewer,actor,stage,...(selfAvailable?{selfAvailable:true}:{}),...(n?{notice:n.m.key,...(who===board?{target:n.target}:{})}:{}),...(supplement?{supplement:supplement.key}:{})});
 }
 return work;
}

function boardReview(s,cx,prior,history){
 assert.equal(s.who,'取締役会');
 const ix=get(s.projection??s.base.path),tree=readFileSync(s.tree.path,'utf8');
 assert(!ix.operation&&Number(ix.org_version)===s.tree.version&&ix.org_sha256===s.tree.sha256,'sync or reconcile first');
 verifyRoster(ix,tree);
 const unresolved=[],rows=Object.create(null),sources=new Map();
 function add(id,row,label){rows[id]=hash(JSON.stringify(row));sources.set(id,label)}
 for(const d of ix.departments){
  add('部署/'+d.name,[d.name,d.url,d.handoverPending,d.file,d.library_file_id],d.name);
  if(d.handoverPending)unresolved.push(d.name);
 }
 add('組織図',ix.org_sha256,'正本・履歴');
 add('照合',ix.urlIdPairs,'照合欄の根拠');
 add('方針',s.policy??null,'共通方針');
 for(const m of cx.prepare('select m.*,h.month from mail m left join history h on m.key=h.key and h.recipient=?').all(s.who)){
  assert(hash(m.original)===m.digest);
  if(m.job==='DEV-033'||/組織|改称|交代|新設|登録|後継|担当変更|統合|廃止|方針|代表決定|URL/.test(m.original))
   add(m.key,[m.digest,m.month],m.subject);
 }
 for(const r of cx.prepare('select event,job,kind,original from journal').all()){
  if(r.job==='DEV-033'||/組織|交代|新設|後継|代表|方針|決定|改称|登録|担当変更|統合|廃止/.test(r.kind+r.original))
   add('記録/'+r.event,r,[r.job,r.kind]);
 }
 for(const r of cx.prepare('select job,state,decision,hold_reason,resume_when from jobs').all()){
  if(r.decision||r.job==='DEV-033')add('案件/'+r.job,r,r.state);
  if(r.job==='DEV-033'&&r.state!=='完了')unresolved.push(r.job);
 }
 history.board=rows;
 const old=hex(s.policy)&&prior?.purpose==='board'&&prior.board||null;
 const changed=Object.keys(rows).filter(k=>rows[k]!==old?.[k]).map(k=>[k,sources.get(k)]);
 const removed=Object.keys(old??{}).filter(k=>!Object.hasOwn(rows,k));
 // Directory cursors do not cover browser changes. Keep lookup work visible
 // even when no ledger rows have changed. No page contents are persisted.
 const linkChecks=ix.departments.filter(r=>r.handoverPending&&r.name!=='ThreadDeck')
  .map(r=>({owner:r.name,key:r.handoverPending.key,reviewer:r.name==='取締役会'?'開発統括':'取締役会'}));
 return {full:!old,changed,removed,unresolved,...(linkChecks.length?{linkChecks}:{}),noChange:!!old&&!changed.length&&!removed.length};
}
// Final checks run on the published owner's snapshot. A delivered copy can
// already have been received elsewhere while its source is still pending.
// Deferred progress is a separate blocker and must never prompt redelivery.
function reviewReservations(cx,ix,s){
 const reservations=officeReservations(ix,s.who,s.reviewCounters),unrecorded=new Set();
 const mode=ix.senderMode;
 const tables=cx.prepare(`SELECT count(*) AS n FROM sqlite_schema WHERE type='table'
  AND name IN ('sender_delivery','sender_deferred_progress')`).get().n;
 assert(tables===2||tables===0&&mode?.phase!=='active','incomplete sender tables');
 const pending=tables?cx.prepare("SELECT key FROM sender_delivery WHERE phase='pending' ORDER BY rowid").all():[];
 const deferred=deferredProgress(cx).filter(p=>p.status!=='recorded');
 if(pending.length||deferred.length){
  assert(mode&&ix.lanes.schema===2,'sender registry required');
  const code=senderCodes(ix.departments,mode.assignments,mode.prior)[s.who];
  for(const {key,status,job,event} of [...pending,...deferred]){
   const {row,request}=verifySenderRow(cx,key);
   assert(request.owner===s.who&&request.ownerId===s.ownerId&&request.code===code&&request.epoch===ix.lanes.epoch,
    'sender reservation mismatch');
   assert.deepEqual(request.recipientIds,request.draft.to.map(n=>ix.departments.find(d=>d.name===n)?.library_file_id));
   if(request.progress)unrecorded.add(request.progress.job);
   reservations.push({key,operation:row.operation,...(status?{job,event,progress:status}:{})});
  }
 }
 return {reservations,unrecorded};
}
// A later receipt leaves a completed job's state and version untouched. Check
// all months in append order: a receipt and a decision can share a timestamp.
function completionReview(cx,who,unrecorded){
 if(retiredOffice(who))return {receiptReview:[],finished:[]};
 const receiptReview=cx.prepare(`select h.key,j.* from history h
  join journal a on a.event=h.event
  join jobs j on j.job=h.job and j.state='完了'
  where h.recipient=? and not exists (
   select 1 from journal p where p.job=h.job and p.source='owner'
    and p.event glob 'job:*' and p.rowid>a.rowid
  )
  group by h.key,j.job order by max(a.rowid),h.key`).all(who)
  .map(({key,...row})=>({key,job:row.job,assignee:row.assignee,version:jobVersion(row)}));
 // A job disappearing from the open list does not prove completion. Require
 // the latest local result to match the same owner's current job row.
 const pending=new Set(receiptReview.map(r=>r.job)),finished=[];
 const closed=cx.prepare(`select j.*,p.original from jobs j join journal p on p.rowid=(
   select max(rowid) from journal where job=j.job and source='owner' and event glob 'job:*'
  ) where j.state='完了' and j.assignee=? and j.updated=p.recorded order by j.job`);
 for(const r of typeof closed.iterate==='function'?closed.iterate(who):closed.all(who)){
  if(pending.has(r.job)||unrecorded?.has(r.job))continue;
  let result;
  try{result=JSON.parse(r.original)}catch{continue}
  const fields=[r.state,r.decision,r.next_step,r.assignee,r.hold_reason,r.resume_when,r.artifact];
  if(typeof result?.text==='string'&&result.text.trim()&&JSON.stringify(result.fields)===JSON.stringify(fields))
   finished.push(r.job);
 }
 return {receiptReview,finished};
}
export async function view(s){
 assert(['next','check','overview','resume','board','evidence'].includes(s.purpose));
 const d=directory(s),{base,tree,ledger}=s,stamp=[base,tree,ledger];
 rejectConflict(readFileSync(tree.path,'utf8'),s);
 if(s.purpose==='resume'){
  const recovery=resumeStep(s);
  if(recovery)return recovery.required?recovery:{status:'reconcile',recovery,owner:s.who,versions:stamp.map(r=>r.version)};
 }
 const inspected=await checkOriginals(s);
 if(s.purpose==='next'||s.purpose==='evidence'||s.series)checkOffice(s,ledger);
 if(s.series){
  seriesOwner(s);
  const ix=get(base.path),dept=ix.departments.find(d=>d.name===s.who);
  assert(!ix.operation&&Number(ix.org_version)===tree.version&&ix.org_sha256===tree.sha256&&
   dept?.url===s.url&&dept.library_file_id===s.ownerId&&!dept.handoverPending,'実行元を再照合');
  verifyRoster(ix,readFileSync(tree.path,'utf8'));
  excludeTasks(s,ix.departments,ix.taskRegistry);
 }
 // The owner, monthly receipts and current contents are always checked.
 // Only the pure, already delivered empty-inbox projection can be reused.
 let token;
 if(!s.memoryJob&&!s.officeKey&&s.local&&s.inline&&!s.cursor&&['check','next'].includes(s.purpose)&&inspected.pending===0&&
    hex(s.policy)&&hex(s.local.stamp)&&/^[0-9a-f]{40}$/.test(s.local.revision)&&
    stamp.every(r=>r.backing&&Number.isSafeInteger(r.version)&&r.version>=0)&&!get(base.path).operation){
  token=hash(JSON.stringify([process.version,process.versions.sqlite,process.platform,process.arch,
   s.local.revision,s.local.stamp,s.policy,s.who,s.ownerId,s.url,s.pins,s.purpose,s.local.titleHint===true,
   stamp.map(r=>[r.id,r.version,r.backing,r.sha256])]));
  if(s.local.reuse===token)return {status:'checked',same:true,token};
 }
 if(['overview','board'].includes(s.purpose)&&get(base.path).lanes&&!s.projection)return {lanes:true};
 // Read only verified local bytes; use the same file for all rows in this view.
 const cx=new DatabaseSync(ledger.path,{readOnly:true});
 try{
  cx.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
  if(s.purpose==='evidence'){
   const source=s.source;
   assert(source?.kind==='manual'&&source.designatedOwner===s.who&&source.conversationUrl&&
    !source.appointment&&!source.succession&&!source.stopped&&!source.test&&!source.revoked&&
    !source.generated&&!source.automatic&&!retiredOffice(s.who)&&
    !source.acting&&source.conversationUrl===s.url&&!s.pending&&
    !get(base.path).operation&&s.stamp===policyCompiler.current().stamp,'現任と設定印を照合してください');
   const entries=ownerEvidence(cx,s.who,s.evidenceKeys);
   const data=JSON.stringify({schema:1,owner:s.who,ownerId:s.ownerId,entries},null,2)+'\n';
   const digest=hash(data),name='evidence-'+digest+'.json';
   const written=persist(d,name,data);
   return {status:'checked',same:!written,count:entries.length,digest,path:join(d,name),ledgerVersion:ledger.version};
  }
  const letters=retiredOffice(s.who)?[]:cx.prepare('select m.key,m.job,m.sender,m.subject,m.original,m.digest from inbox m join mail x using(key) where m.recipient=? order by x.rowid').all(s.who);
  for(const r of letters)assert(hash(r.original)===r.digest);
  const jobs=!retiredOffice(s.who)&&['next','resume'].includes(s.purpose)?cx.prepare("select * from jobs where state<>'完了' or job in (select job from inbox) order by job").all().map(r=>({
   job:r.job,state:r.state,assignee:r.assignee,next:r.next_step,hold:r.hold_reason,resume:r.resume_when,version:jobVersion(r),...(s.purpose==='resume'?{decision:r.decision,artifact:r.artifact}:{})
  })):[];
  const history={purpose:s.purpose,letters:s.purpose==='overview'?{}:Object.fromEntries(letters.map(l=>[l.key,l.digest])),jobs:Object.fromEntries(jobs.map(j=>[j.job,hash(JSON.stringify(j))]))};

  let prior;
  if(hex(s.cursor)){
   try{const raw=readFileSync(join(d,s.cursor+'.json'),'utf8');if(hash(raw)===s.cursor)prior=JSON.parse(raw)}catch{}
  }
  const board=s.purpose==='board'?boardReview(s,cx,prior,history):undefined;
  const content=JSON.stringify(history),cursor=hash(content);
  persist(d,cursor+'.json',content);
  remember(s,stamp);
  const result={status:'checked',pending:letters.length,cursor,letters:letters.filter(l=>prior?.letters[l.key]!==l.digest)};
  if(['check','next'].includes(s.purpose))result.inboxVersions=stamp.map(r=>r.version);
  // Existing verified owner snapshot only; optional failure cannot affect view.
  if(s.memoryJob&&s.purpose==='next'&&!s.officeKey&&!s.pending&&!letters.length&&
     !retiredOffice(s.who)&&!get(base.path).operation&&s.source?.kind==='manual'&&
     s.source.designatedOwner===s.who&&s.source.conversationUrl===s.url&&
     !['acting','appointment','succession','test','stopped','revoked','automatic','generated'].some(k=>s.source[k])){
   try{result.memory=ownerMemory(cx,s.who,s.memoryJob)}catch{result.memory=null}
  }

  // hydrate already checked the entire schema against this exact sealed file.
  // This flag only avoids an unnecessary host call. Never use it as authority.
  if((s.purpose==='next'||s.series)&&!s.officeKey&&!s.pending&&!s.local?.titleHint){
   const ix=get(base.path),owner=ix.departments.find(d=>d.name===s.who);
   if(ix.lanes?.schema===1&&!ix.senderMode&&!ix.operation&&!owner?.frozen&&
      !owner?.retirement&&!owner?.handoverPending&&!retiredOffice(s.who))
    result.senderStage={status:cx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sender_delivery'").get()?'ready':'required'};
  }
  // A new handover survives a lost host session. This hint is never an
  // appointment or authorization. It is scoped to the published successor.
  const activeOffice=['check','next','resume'].includes(s.purpose)&&s.source?.kind==='manual'&&
   s.source.conversationUrl===s.url&&!s.source.acting&&!s.source.succession?office(ledger):null;
  let review;
  if(activeOffice?.to===s.url&&activeOffice.who===s.who&&activeOffice.ownerId===s.ownerId){
   const event='handover-review-'+activeOffice.operation;
   const marker=cx.prepare(`select p.original from journal p join jobs j using(job)
     where p.event=? and p.job=? and p.source='owner' and p.kind='引継ぎ点検'
     and j.assignee=? and j.state='完了' and p.recorded=j.updated`)
    .get('job:'+event,'DEV-033/'+event,s.who);
   if(marker)try{review=checkedReview(JSON.parse(marker.original).text)}catch{ /* recheck malformed evidence */ }
   if(activeOffice.reviewRequired&&!review)result.handoverDue=true;
  }
  if(s.helpGreeting&&s.source?.designatedOwner===s.who){
   const a=office(ledger),o=s.source;
   // The title is display-only, never an identity or an origin.
   const active=a&&a.who===s.who&&a.ownerId===s.ownerId&&a.to===o.conversationUrl;
   const name=o.confirmedTitle??(active?a.successor:s.who);
   result.greeting=policyCompiler.greeting(name);
  }
  if(s.refreshRole===true&&['check','next'].includes(s.purpose)){
   // This is a projection only. A cache failure must never replay a write.
   try{
    const ix=get(base.path),owner=ix.departments.filter(r=>r.name===s.who);
    assert(!ix.operation&&ix.org_sha256===tree.sha256&&Number(ix.org_version)===tree.version&&
     owner.length===1&&owner[0].url===s.url&&!owner[0].handoverPending&&owner[0].library_file_id===s.ownerId);
    checkOffice(s,ledger);
    const status=rememberRole(s,office(ledger)).status;
    if(status!=='skipped'&&status!=='same')result.currentRole=status;
    // Eligibility is derived afresh from this inspection. A registration
    // cache, receipt history or the text of an envelope never grants it.
    const src=s.source;
    if(status!=='check'&&s.purpose==='check'&&letters.length&&!s.pending&&!s.officeKey&&!s.local?.titleHint&&
       src?.kind==='manual'&&src.designatedOwner===s.who&&src.conversationUrl===s.url&&
       !src.acting&&!src.succession&&!src.appointment&&!owner[0].frozen&&!owner[0].retirement&&
       (ix.senderMode?ix.lanes?.schema===2&&ix.senderMode.phase==='active':ix.lanes?.schema===1)&&
       verifyRoster(ix,readFileSync(tree.path,'utf8')))result.priorityOwner=true;
   }catch{result.currentRole='check'}
  }
  if(s.local?.titleHint===true && s.purpose==='check' && s.who!=='ThreadDeck'){
   const ix=get(base.path),owner=ix.departments.find(d=>d.name===s.who);
   const dest=s.who==='取締役会'?'開発統括':'取締役会';
   const row=cx.prepare("select key,subject,original,digest from sent where job='DEV-033' and sender=? and recipient=? and subject like '件名　通常交代届　%' order by seq desc limit 1").get(s.who,dest);
   if(row && owner && !ix.operation && hash(row.original)===row.digest){
    const previous=row.subject.slice('件名　通常交代届　'.length);
    const successor=nextName(previous);
    if(successor && row.original.split('\n').includes('後継スレ　'+previous))
     result.titleHint={key:row.key,owner:owner.name,previous,successor};
   }
  }
  if(token)result.token=token;
  if(board)result.board=board;
  if(['check','next','board','resume'].includes(s.purpose)&&!retiredOffice(s.who)){
   const ix=get(base.path);
   if(ix.lanes&&!ix.operation&&ix.org_sha256===tree.sha256&&Number(ix.org_version)===tree.version){
    const roster=readFileSync(tree.path,'utf8');
    const work=directoryWork(cx,s.who,ix,roster);
    if(s.who==='取締役会'){
     verifyRoster(ix,roster);
     result.directoryReadback={version:tree.version,sha256:tree.sha256};
    }
    if(work.length){
     if(s.who!=='取締役会')verifyRoster(ix,roster);
     result.directoryWork=work;
     if(board){board.directoryWork=work;board.noChange=false}
    }
   }
  }
  if(s.purpose==='resume'){
   const ix=get(base.path),owner=ix.departments.find(d=>d.name===s.who);
   const dest=s.who==='取締役会'?'開発統括':'取締役会';
   const notice=cx.prepare("select key,subject,recipient,original from sent where job='DEV-033' and sender=? and recipient=? and (subject like '件名　通常交代届　%' or (instr(subject,?)>0 and (subject like '%交代届' or subject like '%着任%'))) order by seq desc limit 1").get(s.who,dest,s.who);
   const original=notice?.original;
   if(notice)delete notice.original;
   const reviewer=ix.departments.find(d=>d.name===dest);
   const registered=owner.url===s.url&&s.source?.conversationUrl===s.url&&!s.source.acting&&!s.source.succession&&
    !owner.handoverPending&&!ix.operation&&Number(ix.org_version)===tree.version&&ix.org_sha256===tree.sha256;
   let current=false;
   if(registered&&ix.lanes){
    try{verifyRoster(ix,readFileSync(tree.path,'utf8'));checkOffice(s,ledger);current=true}catch{/* A retired office stays read-only. */}
   }
   const activeOffice=office(ledger);
   const finalCheck=current&&s.finalCheck&&activeOffice?.to===s.url;
   if(finalCheck&&!s.reviewCounters)return {needCounters:ix.lanes.counters.map(c=>c.id)};
   const outstanding=finalCheck?reviewReservations(cx,ix,s):null;
   let claim=original;
   if(current&&activeOffice?.notice===notice?.key&&notice&&
      original.split('\n').at(-1)==='後継URL確認中　届出先で会話一覧を照合してください。'){
    const extra=cx.prepare("select original,digest from sent where sender=? and recipient=? and job='DEV-033' and subject=?")
     .all(s.who,dest,'件名　後継URL補足　'+notice.key);
    const lines=['元の交代届　'+notice.key,'後継スレ　'+activeOffice.successor,'後継直通URL　'+s.url];
    if(extra.length===1&&hash(extra[0].original)===extra[0].digest&&
       extra[0].original.split('\n').slice(4).join('\n')===lines.join('\n'))claim+='\n'+extra[0].original;
   }
   result.resume={who:s.who,expectedOffice:activeOffice?.operation??null,versions:stamp.map(r=>r.version),url:owner.handoverPending?'pending':'registered',
    ...(finalCheck?{reviewed:!!review&&review.key===notice?.key,reviewedRefs:review?.refs??[],reservations:outstanding.reservations}:{}),
    predecessor:activeOffice?.predecessor??activeOffice?.from??null,...completionReview(cx,s.who,outstanding?.unrecorded),
    current,noticeDigest:claim?hash(claim):null,noticeForCurrent:current&&claim?.split('\n').at(-1)==='後継直通URL　'+s.url?notice.key:null,
    reviewerUrl:reviewer&&!reviewer.handoverPending?reviewer.url:null,
    ...(s.who==='ThreadDeck'?{}:{linkCheck:{tool:'handover-link.mjs',reviewer:dest,prior:owner.handoverPending?.key??null}}),
    ...(s.link?{preview:linkPreview(s,cx,ix,readFileSync(tree.path,'utf8'))}:{}),
    notice:notice??null,frozen:s.who==='ThreadDeck',frozenJobs:jobs.filter(x=>x.state==='凍結').map(x=>x.job),busy:ix.operation?.owner};
  }
  if(['next','resume'].includes(s.purpose)){
   if(s.purpose==='next'&&s.who==='取締役会'){
    result.directoryKeys=letters.filter(directoryNotice).map(r=>r.key);
    result.linkChecks=get(base.path).departments.filter(r=>r.handoverPending&&r.name!=='ThreadDeck')
     .map(r=>({owner:r.name,key:r.handoverPending.key,reviewer:r.name==='取締役会'?'開発統括':'取締役会'}));
   }
   result.jobs=jobs.filter(j=>prior?.jobs[j.job]!==history.jobs[j.job]);
   if(s.purpose==='resume'){
    const unknown=j=>j.state==='状態未確認'&&j.assignee===s.who&&![j.next,j.decision,j.hold,j.resume,j.artifact].some(Boolean);
    result.resume.unconfirmed=jobs.filter(unknown).map(j=>j.job);
    result.jobs=result.jobs.filter(j=>!unknown(j));
   }
   result.closed=Object.keys(prior?.jobs??{}).filter(k=>!Object.hasOwn(history.jobs,k));
  }
  if(['resume','board'].includes(s.purpose)||s.repositoryCheck&&s.purpose==='check'){
   const ix=get(base.path),text=readFileSync(tree.path,'utf8');
   const load=s.catalog===undefined?undefined:()=>{
    const r=s.catalog;
    assert(r&&r.version===0&&basename(r.path)===repos.file&&r.sha256===repos.digest);
    return {id:r.id,raw:readFileSync(r.path,'utf8')};
   };
   const selected=repos.select(text,ix.departments.map(r=>r.name),s.who,hash,load,s.purpose==='board');
   if(selected.needCatalog)return selected;
   result.repositorySelection=selected;
  }
  if(s.purpose==='overview'){
   if(s.incomplete?.length)result.incomplete=s.incomplete;
   const snapshot=get(s.projection??base.path);
   const current=overview(snapshot,readFileSync(tree.path,'utf8'),{stamp:{idx:base,org:tree}});
   if(s.local?.rememberOne&&s.who==='業務改善室'){
    checkOffice(s,ledger);
    result.savedOne=saveOne(s,current,snapshot.departments,get(base.path).taskRegistry);
   }
   result.overview=formatOverview(current,{owner:s.who,pending:letters.length,letters});
   // Compare only after rebuilding the live view. Both the projection time
   // (asOf) and the display time change on a read. Keep actual due dates,
   // all deadline bands (including lower-ranked jobs) and every warning.
   const {checked,asOf,...report}=current.report;
   if(report.senderPreparation!==undefined)
    result.senderPreparation=result.incomplete?null:report.senderPreparation;
   result.overviewChecked=checked;
   if(!result.incomplete&&report.total&&result.savedOne?.complete!==false&&
      report.warnings.every(([,why])=>why==='リンク未確認')){
    const cases=Array.from(current.cache.owners,([name,jobs])=>[name,[...jobs]]);
    result.overviewDigest=hash(JSON.stringify([s.who,s.ownerId,s.url,s.officeKey,office(ledger)?.operation,
     report,[...current.links],cases,letters.map(m=>[m.key,m.sender,m.subject,m.digest])]));
   }
   result.letters=[];
  }
  return result;
 }finally{cx.close()}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const s=get(0);
 if(process.argv[2]==='route'){
  const command=classifyCommand(s.message.text,{...s.message.options,who:s.who});
  let plan;
  if(s.message.stamp!==undefined){
   const p=policyCompiler.current();
   // Reject an old settings field before opening an inbox or authorizing work.
   plan=p.stamp===s.message.stamp?policyCompiler.plan(p,s.message.stamp,command,s.who):{blocked:true};
  }
  if(plan&&!plan.blocked&&command==='other'&&!s.message.options?.quoted&&!s.message.options?.inEnvelope&&
     typeof s.message.text==='string'&&s.who!=='業務改善室'&&
     ['overview','series'].includes(classifyCommand(s.message.text,{...s.message.options,who:'業務改善室'}))){
   plan.detail='R21 業務改善室専用。ここでは起動しない。一覧照会には「一覧」「一」を使う。';
   delete plan.priority;
  }
  if(command==='directory'&&plan&&!plan.blocked)plan.requester=policyCompiler.directoryCaller(s.message.text);
  console.log(JSON.stringify({command,plan,prior:cached(s)}));
 }else if(process.argv[2]==='cache')console.log(JSON.stringify(cached(s)));
 else{
  const run=async()=>{
   if(process.argv[2]==='proof'){
    assert(hex(s.cursor));
    const raw=readFileSync(join(directory(s),s.cursor+'.json'),'utf8');
    assert.equal(hash(raw),s.cursor);
    const prior=JSON.parse(raw);
    assert(['next','check','resume'].includes(prior.purpose));
    for(const x of s.letters){
     assert.equal(hash(x.original),x.digest);
     assert.equal(prior.letters[x.key],x.digest);
    }
    for(const x of s.jobs)assert.equal(prior.jobs[x.job],hash(JSON.stringify(x)));
    return true;
   }
   if(process.argv[2]==='remember'){
    const rows=[s.base,s.tree,s.ledger];
    assert(rows.every(r=>r.backing));
    await checkOriginals(s);
    remember(s,rows);
    return true;
   }
   if(process.argv[2]==='reuse'){
    const rows=cached(s);
    if(s.inputsOnly===true){
     // Always return via render() to repeat succession / verifyOffice, even
     // with three hits. Never lend a prior view, authority or token.
     return {missing:true,rows:rows?.map(r=>r?.backing?r:null)};
    }
    if(!rows||!rows.every(Boolean))return {missing:true,rows};
    [s.base,s.tree,s.ledger]=rows;
   }
   const value=await view(s);
   // The inbox, directory and index have already passed the full check.
   // Carry those verified rows to the supplement read instead of fetching
   // all three files again. The renderer rechecks them before returning.
   if(value.needCatalog&&process.argv[2]==='reuse')return {missing:true,rows:[s.base,s.tree,s.ledger]};
   if(value.required||value.lanes||value.needCatalog||value.needCounters)return value;
   if(value.status==='checked'&&Array.isArray(s.samples)&&s.samples.length<=32){
    try{checkOffice(s,s.ledger);collectSample(s)}catch{}
   }
   const data=JSON.stringify(value);
   if(s.inline&&Buffer.byteLength(data)<1400)return {inline:value};
   const out=join(mkdtempSync(join(directory(s),'result-')),'response.json');
   writeFileSync(out,data,{mode:0o600});
   return out;
  };
  console.log(JSON.stringify(await run()));
 }
}
