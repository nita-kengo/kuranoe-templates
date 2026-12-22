// Read-only projection of the latest confirmed index. No DB writes or outgoing calls.
import {readFileSync,existsSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {filename,hash,bareTitle,appointmentDraft,retiredOffice} from './work-ledger.mjs';
import assert from 'node:assert/strict';
import {sameDirectory,directoryDigest,split,render,waitingForBoard,currentRows,retiredUrl} from './workspace.mjs';
import repos from './repository-directory.cjs';
import {aliases} from './thread-inbox.mjs';
import {summary,deadline,attentionDigest,directoryReservation} from './direct-ledger.mjs';
import {parseKey,validKey,senderCodes} from './sender-id.mjs';
import tasks from './task-origin.cjs';
const {isAuxiliary}=tasks;
const auxiliary=(d,ix)=>isAuxiliary(d.name,d.url,d,ix.taskRegistry);
const monitor='システム障害・利用制限監視室',monitorOwner='システム管理部門';
const monitorMarker=monitor+'（付属機能移行・2026年12月17日）';
const monitorHistory=(d,key)=>monitorMarker+'　代表決定・'+key+'。管理部署　'+monitorOwner+'。旧URL　'+d.url+'。旧台帳は履歴照合専用。記録・未処理案件は管理部署で保全。';
const job=k=>k.split('/')[0],unique=a=>[...new Set(a)];
const num=n=>Number.isSafeInteger(n)&&n>=0;
const ok=r=>Array.isArray(r.pendingKeys)&&unique(r.pendingKeys).length===r.pending&&
 r.pendingKeys.length===r.pending&&r.pendingKeys.every(validKey)&&
 unique(r.pendingKeys.map(job)).length===r.cases&&num(r.unchecked)&&num(r.version)&&num(r.received)&&
 r.incoming===r.received+r.pending&&Array.isArray(r.progress)&&r.progress.every(p=>p?.job&&p.state);
const hints=r=>r.attention?.schema===1&&r.attention.digest===attentionDigest(r,r.attention.items)&&Array.isArray(r.attention.items)&&r.attention.items.length===r.pending&&
 r.attention.items.every(a=>a===null||Array.isArray(a)&&a.length===5&&typeof a[0]==='string'&&[a[1],a[2],a[4]].every(x=>x===0||x===1)&&(a[3]===null||num(a[3])));
const day=86400000;
const clock=(t,now)=>!t?0:t<=now?3:t<=now+day?2:1;
const names=(s,ds)=>ds.filter(x=>x.name===s).length;
function linkMap(index,tree,rows){
 const links=new Map();
 if(!tree||hash(tree)!==index.org_sha256&&!sameDirectory(index,tree))return links;
 for(const [name,u] of rows??currentRows(tree)){
  if(u)links.set(u,links.has(u)?null:name);
 }
 return links;
}
// Pending offices retain the verified internal routing key only. Their
// public roster entry is plain text, never a link to a previous conversation.
const pendingLine=name=>name+'（後継URL確認中）';
function matchesRoster(ix,tree,links){
 const ds=ix.departments;
 const past=ds.filter(d=>d.retirement);
 if(!past.every(d=>!d.handoverPending&&!links.has(d.url)&&/^DEV-033\/[1-9]\d*$/.test(d.retirement.key)&&
   (retiredOffice(d.name)&&d.retirement.date==='2026-12-15'&&tree.includes('ThreadDeck（廃止・2026年12月15日）')||
    d.name===monitor&&d.retirement.date==='2026-12-17'&&tree.split('\n').includes(monitorHistory(d,d.retirement.key))&&
    ds.some(p=>p.name===monitorOwner&&!p.retirement&&!auxiliary(p,ix)))))return false;
 const active=ds.filter(d=>!d.handoverPending&&!d.retirement);
 if(links.size!==active.length||active.some(d=>links.get(d.url)!==d.name))return false;
 const {base}=split(tree);
 const stripped=base.split('\n').map(l=>l.trim()).filter(l=>l.startsWith('- ')&&l.includes('（後継URL確認中）'));
 return stripped.length===ds.length-active.length-past.length&&ds.filter(d=>d.handoverPending).every(d=>
  !links.has(d.url)&&stripped.filter(l=>l.startsWith('- '+pendingLine(d.name))&&
    ['','（'].includes(l.slice(2+pendingLine(d.name).length,3+pendingLine(d.name).length))).length===1);
}
// A directory change cannot repair a missing or altered sender mapping.
// Keep the comparison set, including retired IDs, across every succession.
function directorySenders(ix,writing=false){
 const m=ix.senderMode;
 if(m===undefined&&(!ix.lanes||ix.lanes.schema===1))return;
 assert(ix.lanes?.schema===2&&m?.schema===1&&Array.isArray(m.prior)&&
  (m.legacyJob===undefined||m.legacyJob==='DEV-033')&&
  ['active','draining','prepared','read-only'].includes(m.phase),'unverified sender directory');
 senderCodes(ix.departments,m.assignments,m.prior);
 if(writing){
  assert.equal(m.phase,'active','sender directory is not active');
  assert.equal(m.prior.length,m.assignments.length,'incomplete sender baseline');
 }
 return m;
}
// Six base-26 letters, derived only from the immutable ledger ID. A collision
// requires an explicit alternative in the independently verified DEV-033 notice.
function candidateCode(id){
 let n=parseInt(hash('kuranoe-sender-v1:'+id).slice(0,12),16),code='';
 for(let i=0;i<6;i++){code=String.fromCharCode(65+n%26)+code;n=Math.floor(n/26)}
 return code;
}
export function verifyRoster(ix,tree){
 const ds=ix.departments;
 assert(!ds.some(d=>tasks.isManualOperation(d.name,d)),'manual operation is not an independent department');
 directorySenders(ix);
 for(const k of ['name','url','file','library_file_id'])assert(ds.every(d=>d[k])&&new Set(ds.map(d=>d[k])).size===ds.length,'duplicate or missing '+k);
 assert(ds.every(d=>d.file===filename(d.name))&&sameDirectory(ix,tree)&&matchesRoster(ix,tree,linkMap(ix,tree)),'inconsistent active roster');
 return true;
}
// Only for the coordinator's explicit, version-checked sync of a directory
// with no roster changes. No writes here. Preserve history, routing and jobs.
export function syncAppendix(index,oldTree,tree,version,expectedHash,owner){
 if(owner!=='開発統括'||index.operation||index.mode!=='direct'||!index.cutover?.at||
    !Number.isSafeInteger(version)||!(version>Number(index.org_version))||
    hash(oldTree)!==index.org_sha256||hash(tree)!==expectedHash)throw Error('unconfirmed sync');
 const old=split(oldTree),next=split(tree),ds=index.departments;
 if(!ds.length||old.base.trimEnd()!==next.base.trimEnd()||
    old.rows.some(r=>!next.rows.some(n=>n[1]===r[1]&&n[2]===r[2]&&n[3]===r[3])))
   throw Error('roster change or history missing');
 const result={...index,org_version:String(version),org_sha256:expectedHash,
  org_directory_sha256:directoryDigest(tree,ds)};
 const links=linkMap(result,tree);
 if(!matchesRoster(index,tree,links)||new Set(ds.map(d=>d.name)).size!==ds.length||
   ds.some(d=>!d.name)||
   next.rows.some(r=>r[0]==='現行'&&(!ds.some(d=>!d.handoverPending&&!d.retirement&&!auxiliary(d,index)&&d.name===r[6]&&d.url==='https://chatgpt.com/c/'+r[2])||
     next.rows.some(n=>n!==r&&n[3]===r[3]&&n[2]!==r[2]&&!isAuxiliary(n[1],n[2],null,index.taskRegistry)))))
  throw Error('ambiguous directory');
 return result;
}
// DEV-033. One confirmed conversation replacement, same office and ledger.
// The board publishes a fingerprint to the coordinator before changing the
// roster. Both sides independently reproduce exactly the same bytes.
// Compare the actual overview with the intended post-cutover registry.
export function verifyPublishedLinks(ix,tree,shown=overview(ix,tree).links){
 verifyRoster(ix,tree);
 assert.equal(shown.size,ix.departments.length,'link count mismatch');
 for(const d of ix.departments){
  const expected=retiredOffice(d.name)||auxiliary(d,ix)||d.handoverPending||retiredUrl(d.url)?null:d.url;
  assert.equal(shown.get(d.name),expected,'confirmed link mismatch: '+d.name);
 }
 return true;
}
// Convert only the live roster. Keep the project identity outside the
// clickable URL so that a B link alone never vouches for membership.
const directPrefix=s=>s.slice(0,s.indexOf('](')+2)+'https://chatgpt.com/c/';
const projectId=/^g-p-[a-f0-9]{32}$/;
const liveSection=text=>text.split(/^## +(?:更新履歴|変更履歴|履歴|作業フォルダ照合（DEV-049）)\s*$/m,1)[0];
export function directLinkPlan(ix,old,project){
 assert(typeof project==='string'&&projectId.test(project)&&(!ix.org_project||ix.org_project===project),'project mismatch');
 assert(ix.mode==='direct'&&ix.cutover?.at&&!ix.operation&&hash(old)===ix.org_sha256,'directory changed');
 verifyPublishedLinks(ix,old);
 const head=liveSection(old);
 const counts={scoped:0,direct:0,pending:ix.departments.filter(d=>d.handoverPending).length};
 const roster=head.replace(/^([ \t]*- +\[[^\]\n]+\]\()https:\/\/chatgpt\.com\/(?:g\/(g-p-[a-f0-9]{32})(?:-[a-z0-9-]+)?\/)?c\/([a-f0-9-]+)\)/gm,
  (_,prefix,scope,id)=>{
   assert(!scope||scope===project,'foreign project');
   const url='https://chatgpt.com/c/'+id;
   assert(ix.departments.some(d=>!d.handoverPending&&d.url===url),'unknown conversation');
   counts[scope?'scoped':'direct']++;
   return prefix+url+')';
  });
 assert.equal(counts.scoped+counts.direct+counts.pending,ix.departments.filter(d=>!d.retirement).length,'unrecognized link');
 const tree=roster+old.slice(head.length);
 if(tree===old)return {status:'current',tree,index:ix,counts};
 const target=Number(ix.org_version)+1;
 assert(Number.isSafeInteger(target)&&target>0);
 const index={...ix,org_project:project,org_version:String(target),org_sha256:hash(tree),
  org_directory_sha256:directoryDigest(tree,ix.departments)};
 verifyPublishedLinks(index,tree);
 const notice='直通形式照合　'+[project,target,ix.org_sha256,index.org_sha256,counts.scoped,counts.direct,counts.pending].join('　');
 return {status:'ready',tree,index,counts,notice};
}
export function handoverPlan(index,oldTree,change){
 return applyHandover(index,oldTree,change);
}
function checkIdentity(index,oldTree,d,identity,to){
 if(identity===undefined)return '';
 const {project,ownerId,formalName,displayHash,declarationHash}=identity;
 assert.deepEqual(identity,{method:'user-succession',project,ownerId,formalName,displayHash,declarationHash});
 assert(to&&d.library_file_id===ownerId&&projectId.test(project)&&(!index.org_project||index.org_project===project));
 assert([...liveSection(oldTree).matchAll(/\]\(https:\/\/chatgpt\.com\/g\/(g-p-[a-f0-9]{32})/g)].every(m=>m[1]===project));
 assert(typeof formalName==='string'&&formalName===formalName.trim()&&formalName&&!/[\x00-\x1f\x7f]/u.test(formalName));
 assert([displayHash,declarationHash].every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x))&&displayHash!==hash(formalName));
 return '　本人指定照合　'+hash(JSON.stringify([project,ownerId,formalName,displayHash,declarationHash,to]));
}
function applyHandover(index,oldTree,change,steps){
 const {name,from,to,key,date,identity}=change;
 if(directorySenders(index,true))seq(key);
 const id=url=>url?.match(/^https:\/\/chatgpt\.com\/c\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/)?.[1];
 const pause=to===null,a=id(from),b=id(to),ds=index.departments,d=ds.find(x=>x.name===name);
 const version=Number(index.org_version)+1,links=linkMap(index,oldTree);
 if(index.operation||index.mode!=='direct'||!index.cutover?.at||!Number.isSafeInteger(version)||version<1||
    hash(oldTree)!==index.org_sha256||!sameDirectory(index,oldTree)||!a||(!pause&&(!b||retiredUrl(to)))||a===b||d?.url!==from||
    (d?.handoverPending&&((pause&&!(steps?.length>1))||d.handoverPending.key!==(steps?.[0].key??key)))||
    !d?.library_file_id||name==='ThreadDeck'||d.retirement||auxiliary(d,index)||isAuxiliary(name,to,change,index.taskRegistry)||(!Object.hasOwn(aliases,name)&&!d.appointed)||
    !/^DEV-033\/[1-9]\d*$/.test(key)||!/^\d{4}-\d{2}-\d{2}$/.test(date)||
    new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date||
    !matchesRoster(index,oldTree,links)||
    (!pause&&(oldTree.includes(b)||(index.urlIdPairs||[]).some(r=>[r.url,r.registered].includes(to)))))
  throw Error('unconfirmed handover');
 const evidence=checkIdentity(index,oldTree,d,identity,to);
 const {base,rows}=split(oldTree);
 const prior=rows.filter(r=>r[2]===a);
 // A held folder never identifies a predecessor. It can follow an independently
 // verified row into history if another conversation explains the collision.
 const currentEvidence=prior.filter(r=>r[0]==='現行');
 const peer=x=>{
  const url='https://chatgpt.com/c/'+x[2];
  if(x[0]==='保留')return x[1]===x[6]&&links.get(url)===x[6];
  // A preceding handover in the same batch may already have retired the peer.
  return x[0]==='旧'&&!links.has(url)&&(index.urlIdPairs||[]).some(p=>
   p.event&&p.at&&p.owner===x[1]&&p.url===url&&p.registered===url&&p.workspace===x[3]&&
   ['registry','direct'].includes(p.source));
 };
 const held=prior.filter(r=>r[0]==='保留');
 const explained=!d.handoverPending&&held.length>0&&currentEvidence.length>0&&
  prior.every(r=>r[1]===name&&r[6]===name)&&
  currentEvidence.every(r=>rows.every(x=>x===r||x[3]!==r[3]))&&
  held.every(r=>rows.some(x=>x[2]!==a&&x[3]===r[3]&&peer(x)));
 const expected=d.handoverPending?'旧':'現行';
 if(prior.some(r=>r[6]!==name||(r[0]!==expected&&!(r[0]==='保留'&&explained)))||
    rows.some(r=>r[0]==='現行'&&r[6]===name&&r[2]!==a))
  throw Error('ambiguous predecessor');
 let count=0;
 let body,departments,template;
 if(d.handoverPending&&pause){
  count=1;body=base;
  departments=ds.map(r=>r===d?{...d,handoverPending:{...d.handoverPending,key}}:r);
 }else if(d.handoverPending){
  const {handoverPending,...rest}=d;
  if(!/^\[[^\]\n]+\]\(https:\/\/chatgpt\.com\/(?:g\/g-[^/\s]+\/)?c\/$/.test(handoverPending.template))
   throw Error('invalid roster label');
  body=base.split('\n').map(line=>{
   const marker='- '+pendingLine(name);
   if(!line.trimStart().startsWith(marker))return line;
   count++;
   return line.replace(marker,()=>'- '+directPrefix(handoverPending.template)+b+')');
  }).join('\n');
  departments=ds.map(r=>r===d?{...rest,url:to}:r);
 }else{
  const active=liveSection(base);
  body=active.replace(/^(\s*- )(\[[^\]\n]+\]\(https:\/\/chatgpt\.com\/(?:g\/g-[^/\s]+\/)?c\/)([a-f0-9-]+)\)/gm,
   (line,start,prefix,value)=>value===a?(count++,template=directPrefix(prefix),start+(pause?pendingLine(name):template+b+')')):line)+base.slice(active.length);
  departments=ds.map(r=>r!==d?r:pause?{...d,handoverPending:{key,template}}:{...d,url:to});
 }
 if(count!==1)throw Error('missing predecessor');
 const line=date+'　'+key+'　'+name+(pause?'の後継URLを確認中。':'の担当スレを交代。')+'旧URL `'+from+'` は履歴専用。台帳と受信宛名は継続。';
 let tail=oldTree.slice(base.length);
 for(const row of prior){
  const match='\n'+JSON.stringify(row)+'\n';
  if(!tail.includes(match))throw Error('unrecognized history');
  tail=tail.replace(match,'\n'+JSON.stringify(['旧',...row.slice(1)])+'\n');
 }
 const history=(steps??[]).slice(d.handoverPending?1:0,-1)
  .map(s=>date+'　'+s.key+'　'+name+'の中間の交代。届出原文は台帳に保存。').join('\n\n');
 const tree=body.trimEnd()+'\n\n'+(history?history+'\n\n':'')+line+'\n\n'+tail;

 const next={...index,departments,org_sha256:hash(tree),org_version:String(version),
  org_directory_sha256:directoryDigest(tree,departments)};
 const current=linkMap(next,tree);
 if(!matchesRoster(next,tree,current)||
    split(tree).rows.some(r=>r[2]===a&&r[0]!=='旧'))throw Error('ambiguous successor');
 verifyPublishedLinks(next,tree);
 const notice='交代照合　'+[name,key,from,to??'確認中',version,index.org_sha256,next.org_sha256].join('　')+evidence;
 return {tree,index:next,notice};
}
// A grouping in the live roster, never a ledger owner or delivery address.
export function researchSection(ix,tree,parent){
 const label='研究部会（共通窓口なし）';
 if(parent!=='研究部会'&&parent!==label)return -1;
 assert(!ix.departments.some(d=>d.name===label||d.name==='研究部会'),'ambiguous research section');
 const lines=liveSection(tree).split('\n');
 const rows=lines.flatMap((line,i)=>line.trimEnd()==='- '+label?[i]:[]);
 assert.equal(rows.length,1,'unique research section required');
 return rows[0];
}
// A new child office starts with the already saved, independently identified empty ledger.
export function registrationPlan(ix,old,c){
 const {name,parent,url,id,version,sha256,key,date}=c;
 const mode=directorySenders(ix,true);
 const explicit=mode&&Object.hasOwn(c,'senderCode');
 const first=c.appointment;
 if(first){
  const {role,project}=first;
  assert.deepEqual(first,{role,project});
  appointmentDraft(c);
  assert(ix.lanes&&(!ix.org_project||ix.org_project===project));
  assert([...liveSection(old).matchAll(/\]\(https:\/\/chatgpt\.com\/g\/(g-p-[a-f0-9]{32})/g)].every(m=>m[1]===project));
  assert(!ix.departments.some(d=>bareTitle(d.name)===bareTitle(name))&&!retiredUrl(url),'duplicate office');
 }
 assert.deepEqual(c,{name,parent,url,id,version,sha256,key,date,...(first?{appointment:first}:{}),
  ...(explicit?{senderCode:c.senderCode}:{})});
 const section=first?researchSection(ix,old,parent):-1;
 const ds=ix.departments,parentRow=ds.find(d=>d.name===parent);
 assert(ix.mode==='direct'&&ix.cutover?.at&&!ix.operation&&sameDirectory(ix,old)&&hash(old)===ix.org_sha256);
 assert(!isAuxiliary(name,url,c,ix.taskRegistry),'automatic thread is not a department');
 assert((first||Object.hasOwn(aliases,name))&&name!=='ThreadDeck'&&(section>=0||parentRow&&!parentRow.handoverPending&&parent!=='ThreadDeck'&&
  !parentRow.retirement&&!auxiliary(parentRow,ix)));
 assert(typeof id==='string'&&/^libfile_[a-zA-Z0-9_-]+$/.test(id)&&version===0&&/^[a-f0-9]{64}$/.test(sha256));
 assert(/^https:\/\/chatgpt\.com\/c\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(url));
 assert(/^DEV-033\/[1-9]\d*$/.test(key)&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&new Date(date+'T00:00:00Z').toISOString().slice(0,10)===date);
 assert(!old.includes(url.split('/').pop())&&!(ix.urlIdPairs||[]).some(r=>r.url===url||r.registered===url));
 const file=filename(name);
 assert(!ds.some(d=>d.name===name||d.url===url||d.library_file_id===id||d.file===file));
 assert(matchesRoster(ix,old,linkMap(ix,old)));
 const parentId=parentRow?.url.split('/').pop(),lines=old.split('\n');
 const at=section>=0?section:lines.findIndex(line=>/^ *- \[[^\]\n]+\]\(https:\/\/chatgpt\.com\//.test(line)&&line.split(')')[0].endsWith('/c/'+parentId));
 assert(at>=0,'registered parent missing');
 lines.splice(at+1,0,lines[at].match(/^ */)[0]+'  - ['+name+']('+url+')');
 const tree=lines.join('\n');
 const row={name,url,file,library_file_id:id,version,sha256,...(first?{appointed:true}:{}),incoming:0,received:0,pending:0,pendingKeys:[],cases:0,sent:0,unchecked:0,progress:[]};
 if(ix.lanes){
  assert(!ix.lanes.counters.some(c=>c.id===id));
  row.anchor={version,sha256};delete row.version;delete row.sha256;
 }
 const departments=[...ds,row],target=Number(ix.org_version)+1;
 assert(Number.isSafeInteger(target)&&target>0);
 const index={...ix,departments,org_version:String(target),org_sha256:hash(tree),org_directory_sha256:directoryDigest(tree,departments)};
 assert(matchesRoster(index,tree,linkMap(index,tree)));
 let allocation='';
 if(mode){
  seq(key);
  const code=explicit?c.senderCode:candidateCode(id);
  const assignments=[...mode.assignments,{id,code}];
  // Compare against the entire current mapping before extending its baseline.
  // No fallback or automatic renumbering on a duplicate ID or code.
  senderCodes(departments,assignments,mode.assignments);
  index.senderMode={...mode,assignments,prior:structuredClone(assignments)};
  allocation='　送信元コード　'+code;
 }
 const notice='新設照合　'+[name,parent,key,url,id,version,sha256,date,target,ix.org_sha256,index.org_sha256].join('　')+
  (first?'　着任届　'+hash(appointmentDraft(c).body):'')+allocation;
 return {tree,index,notice};
}
// The order of offices comes from the first declaration, never from object
// iteration order. Each group represents one uninterrupted succession.
function seq(key){
 assert(typeof key==='string'&&/^DEV-033\/[1-9]\d*$/.test(key)&&Number.isSafeInteger(+key.slice(8)),'declaration key');
 return +key.slice(8);
}
function normalizeGroups(groups,registry){
 assert(Array.isArray(groups)&&groups.length,'missing changes');
 const seen=new Set(),offices=new Set();
 return groups.map(g=>{
  const {name,from,to,date,steps}=g;
  assert(!offices.has(name)&&name!=='ThreadDeck'&&!isAuxiliary(name,from,g,registry)&&!isAuxiliary(name,to,g,registry)&&
   Array.isArray(steps)&&steps.length,'one chain per office');
  offices.add(name);
  let last=0,title;
  const titles=new Set();
  const chain=steps.map(s=>{
   const {key,previous,successor}=s;
   assert(seq(key)>last&&!seen.has(key),'duplicate or out-of-order declaration');
   seen.add(key);last=seq(key);
   for(const t of [previous,successor])
    assert(typeof t==='string'&&t.trim()&&t===t.trim()&&!/[\x00-\x1f\x7f]/.test(t),'invalid thread name');
   assert(!title||bareTitle(title)===bareTitle(previous),'disconnected chain');
   titles.add(bareTitle(previous));
   assert(!titles.has(bareTitle(successor)),'cycle');
   titles.add(bareTitle(successor));title=successor;
   return {key,previous,successor};
  });
  const result={name,from,to,date,steps:chain};
  if(g.identity!==undefined){
   assert.equal(g.identity.formalName,chain.at(-1).successor);
   result.identity=g.identity;
  }
  assert.deepEqual(g,result,'unknown handover field');
  return result;
 }).sort((a,b)=>seq(a.steps[0].key)-seq(b.steps[0].key));
}
// Build a preview only. The final tree has one physical version, independent
// of the number of changes. Published letters must bind this exact preview.
export function batchPlan(ix,old,groups){
 assert(!ix.operation&&hash(old)===ix.org_sha256,'directory changed');
 verifyRoster(ix,old);
 const sorted=normalizeGroups(groups,ix.taskRegistry);
 let index=ix,tree=old;
 const target=Number(ix.org_version)+1;
 assert(Number.isSafeInteger(target)&&target>0,'bad target');
 for(const g of sorted){
  const {name,from,to,date,steps}=g;
  const previous=index.departments.find(d=>d.name===name)?.handoverPending;
  const first=steps[0].key,key=steps.at(-1).key;
  if(previous)assert.equal(first,previous.key,'missing pending declaration');
  for(const s of steps){
   if(previous&&s.key===first)continue;
   assert(!old.split('\n').some(l=>l.split('　')[1]===s.key),'already applied');
  }
  ({tree,index}=applyHandover(index,tree,{name,from,to,key,date,identity:g.identity},steps));
 }
 index={...index,org_version:String(target)};
 verifyRoster(index,tree);
 const digest=hash(JSON.stringify([ix.org_sha256,target,index.org_sha256,sorted]));
 const lines={};
 for(const g of sorted){
  const side=g.name==='取締役会'?'lead':'board';
  (lines[side]??=[]).push('一括交代照合　'+[g.name,g.steps.map(s=>s.key).join(','),g.from,g.to??'確認中',g.date,target,ix.org_sha256,index.org_sha256,digest].join('　'));
 }
 return {index,tree,groups:sorted,lines};
}
function verifiedBatch(ix,old,h){
 const {groups,notices}=h;
 assert.deepEqual(h,{kind:'batch',groups,notices});
 const p=batchPlan(ix,old,groups);
 assert.deepEqual(Object.keys(notices).sort(),Object.keys(p.lines).sort(),'notice direction');
 const keys=Object.values(notices);
 assert.equal(new Set(keys).size,keys.length,'duplicate notice');
 const last=Math.max(...p.groups.map(g=>seq(g.steps.at(-1).key)));
 for(const key of keys)assert(seq(key)>last,'notice must follow declarations');
 return p;
}
export function repositoryPlan(ix,old,catalog){
 const version=Number(ix.org_version)+1;
 assert(!ix.operation&&ix.mode==='direct'&&ix.cutover?.at&&Number.isSafeInteger(version)&&version>0&&hash(old)===ix.org_sha256);
 verifyRoster(ix,old);
 repos.pinned(catalog,ix.departments.map(d=>d.name),hash,ix.departments.some(d=>retiredOffice(d.name)&&d.retirement));
 const tree=repos.render(old,catalog);
 assert(tree!==old,'directory already current');
 const index={...ix,org_version:String(version),org_sha256:hash(tree),org_directory_sha256:directoryDigest(tree,ix.departments)};
 verifyRoster(index,tree);
 return {index,tree,digest:repos.digest};
}
// A single explicit retirement. No caller-supplied replacement text, routing
// target, date, or other office. Preserve the ledger pin and the old URL.
export function retirementPlan(ix,old,key){
 const name='ThreadDeck',date='2026-12-15',version=Number(ix.org_version)+1;
 assert(/^DEV-033\/[1-9]\d*$/.test(key)&&Number.isSafeInteger(version)&&version>0);
 assert(!ix.operation&&ix.mode==='direct'&&ix.cutover?.at&&hash(old)===ix.org_sha256,'directory changed');
 verifyRoster(ix,old);
 const d=ix.departments.find(x=>x.name===name);
 assert(d&&!d.retirement&&!d.handoverPending,'not an active registration');
 const lines=liveSection(old).split('\n').filter(line=>/^\s*- \[ThreadDeck(?:（[^\]\n]*）)?\]\(https:\/\/chatgpt\.com\//u.test(line));
 assert(lines.length===1&&lines[0].endsWith('/c/'+d.url.split('/').pop()+')'),'retirement link');
 const marker='ThreadDeck（廃止・2026年12月15日）',anchor='\n## 更新履歴\n';
 assert(!old.includes(marker)&&old.split(anchor).length===2);
 const deps=ix.departments.map(row=>row===d?{...d,retirement:{key,date}}:row);
 const history=marker+'　代表決定・'+key+'。旧担当リンク　'+d.url+'。旧台帳は履歴照合専用。';
 let tree=old.replace(lines[0]+'\n','').replace(anchor,()=>anchor+'\n'+history+'\n');
 const first=liveSection(tree);
 tree=first.replace('ThreadDeckを含む各アプリの専用スレ','各現行アプリの専用スレ')
  .replace(/(更新責任　取締役会 ｜ )\d{4}年\d+月\d+日更新/u,'$1'+'2026年12月15日更新')+tree.slice(first.length);
 const catalog=repos.section(tree);
 if(catalog){
  const names=deps.map(r=>r.name);
  const c=repos.pinned(repos.decode(catalog),names,hash);
  assert(c.rows.filter(r=>r.who===name).length===1,'repository mapping');
  const next={...c,rows:c.rows.filter(r=>r.who!==name)};
  repos.pinned(next,names,hash,true);
  tree=repos.render(tree,next);
 }
 tree=render(tree,{...ix,departments:deps});
 const index={...ix,departments:deps,org_version:String(version),org_sha256:hash(tree),
  org_directory_sha256:directoryDigest(tree,deps)};
 verifyPublishedLinks(index,tree);
 const notice=['廃止照合',name,key,version,ix.org_sha256,index.org_sha256].join('　');
 return {tree,index,notice};
}
// The monitor's former ID is a historical join key. No other recipient,
// receipt, prior sender code or ledger file is replaced or acknowledged.
export function auxiliaryPlan(ix,old,key){
 const date='2026-12-17',version=Number(ix.org_version)+1;
 seq(key);
 assert(Number.isSafeInteger(version)&&version>0&&!ix.operation&&ix.mode==='direct'&&ix.cutover?.at&&hash(old)===ix.org_sha256,'directory changed');
 directorySenders(ix,true);
 verifyRoster(ix,old);
 const d=ix.departments.find(row=>row.name===monitor);
 const owner=ix.departments.find(row=>row.name===monitorOwner);
 assert(d&&auxiliary(d,ix)&&!d.retirement&&!d.handoverPending,'monitor unavailable');
 assert(owner&&!auxiliary(owner,ix)&&!owner.retirement&&!owner.handoverPending&&!owner.frozen,'parent unavailable');
 const anchor='\n## 更新履歴\n';
 assert(!old.includes(monitorMarker)&&old.split(anchor).length===2,'monitor history');
 const lines=liveSection(old).split('\n');
 const i=lines.findIndex(line=>line.trim()==='- ['+monitor+']('+d.url+')');
 assert(i>0&&lines.filter(line=>line.includes(']('+d.url+')')).length===1,'monitor link');
 const indent=line=>line.length-line.trimStart().length;
 const parentLine=lines.slice(0,i).reverse().find(line=>line.trim()&&indent(line)<indent(lines[i]));
 assert(parentLine?.endsWith(']('+owner.url+')')&&indent(lines[i])===indent(parentLine)+2,'monitor parent');
 const nextLine=lines.slice(i+1).find(line=>line.trim());
 assert(!nextLine||indent(nextLine)<=indent(lines[i]),'unexpected monitor child');
 const departments=ix.departments.map(row=>row===d?{...d,retirement:{key,date}}:row);
 let tree=old.replace(lines[i]+'\n','').replace(anchor,()=>anchor+'\n'+monitorHistory(d,key)+'\n');
 tree=liveSection(tree).replace(/(更新責任　取締役会 ｜ )\d{4}年\d+月\d+日更新/u,'$1'+'2026年12月17日更新')+tree.slice(liveSection(tree).length);
 // The published, pinned catalog has no separate entry for this monitor.
 const section=repos.section(tree);
 if(section){
  const c=repos.pinned(repos.decode(section),departments.map(r=>r.name),hash,departments.some(r=>retiredOffice(r.name)&&r.retirement));
  assert(!c.rows.some(r=>r.who===monitor)&&!c.unresolved.includes(monitor),'unverified repository migration');
 }
 tree=render(tree,{...ix,departments});
 const index={...ix,departments,org_version:String(version),org_sha256:hash(tree),
  org_directory_sha256:directoryDigest(tree,departments)};
 verifyPublishedLinks(index,tree);
 const notice=['付属機能移行照合',monitor,monitorOwner,key,version,ix.org_sha256,index.org_sha256].join('　');
 return {tree,index,notice};
}
export function manualOperationPlan(ix,old,change){
 const {name,key,title,project,ownerId,complete,matches}=change;
 assert.equal(name,'◎【研究部会】段階的推論エンジン開発2');
 assert(key==='DEV-033/110'&&tasks.isManualOperation(title)&&complete===true);
 assert(projectId.test(project)&&project===ix.org_project&&matches.length===1&&Array.isArray(matches));
 const {url}=matches[0];
 assert(/^https:\/\/chatgpt\.com\/c\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(url));
 assert.deepEqual(change,{name,key,title,project,ownerId,complete,matches:[
  {title,url,project,userTitle:title,userParent:name,reviewer:'取締役会'}]});
 assert(ix.mode==='direct'&&ix.cutover?.at&&!ix.operation&&hash(old)===ix.org_sha256);
 verifyPublishedLinks(ix,old);
 const d=ix.departments.find(x=>x.name===name);
 assert(d&&ownerId===d.library_file_id&&!d.handoverPending&&!d.retirement&&!d.frozen&&!auxiliary(d,ix));
 const id=url.split('/').pop();
 assert(!old.includes(title)&&!old.toLowerCase().includes(id)&&!JSON.stringify(ix).toLowerCase().includes(id)&&
  !tasks.isAuxiliary('',url,{},ix.taskRegistry),'duplicate or generated');
 const marker='['+name+']('+d.url+')';
 assert.equal(liveSection(old).split(marker).length,2);
 const tree=old.replace(marker,marker+'\n  - 付属運用（独立部署外）：['+title+']('+url+')');
 const target=Number(ix.org_version)+1;
 assert(Number.isSafeInteger(target)&&target>0);
 const index={...ix,org_version:String(target),org_sha256:hash(tree),org_directory_sha256:directoryDigest(tree,ix.departments)};
 verifyPublishedLinks(index,tree);
 return {tree,index,notice:['付属運用照合',name,ownerId,key,title,project,url,target,ix.org_sha256,index.org_sha256].join('　')};
}
export function directoryProposal(ix,old,h){
 if(h.kind==='manual-operation'){
  assert.deepEqual(h,{kind:'manual-operation',change:h.change,notice:h.notice});
  assert(seq(h.notice)>seq(h.change.key));
  return manualOperationPlan(ix,old,h.change);
 }
 if(directorySenders(ix,true)&&!['batch','repositories'].includes(h.kind))
  assert(seq(h.notice)>seq(h.change.key),'notice must follow declaration');
 if(h.kind==='retirement'){
  const {name,key}=h.change;
  assert(name==='ThreadDeck'||name===monitor,'unknown retirement');
  assert.deepEqual(h,{kind:'retirement',change:{name,key},notice:h.notice});
  assert(seq(h.notice)>seq(key),'notice must follow request');
  return (name===monitor?auxiliaryPlan:retirementPlan)(ix,old,key);
 }
 if(h.kind==='direct-links'){
  const {project,key}=h.change;
  assert.deepEqual(h,{kind:'direct-links',change:{name:'開発統括',project,key},notice:h.notice});
  assert(seq(h.notice)>seq(key),'notice must follow request');
  return directLinkPlan(ix,old,project);
 }
 if(h.kind==='repositories'){
  const {key,catalog}=h.change;
  assert.deepEqual(h,{kind:'repositories',change:{name:'開発統括',key,catalog}});
  assert(/^DEV-033\/[1-9]\d*$/.test(key));
  return repositoryPlan(ix,old,catalog);
 }
 if(h.kind==='batch')return verifiedBatch(ix,old,h);
 if(h.kind==='registration'||h.kind==='appointment'){
  assert.equal(h.kind==='appointment',!!h.change.appointment);
  assert.deepEqual(h,{kind:h.kind,change:h.change,notice:h.notice});
  return registrationPlan(ix,old,h.change);
 }
 const {name,from,to,key,date}=h.change;
 const checked={name,from,to,key,date};
 if(h.change.identity!==undefined)checked.identity=h.change.identity;
 assert.deepEqual(h,{change:checked,notice:h.notice});
 return handoverPlan(ix,old,h.change);
}
function recover(row,dir){
 if(!dir||row.file!==filename(row.name))return;
 const file=join(dir,row.file);
 try{
  if(!existsSync(file)||hash(readFileSync(file))!==row.sha256)return;
  const r=summary(row,dir,true);
  if(r.sha256===row.sha256&&ok(r)&&hints(r))return r;
 }catch{ /* report below, no fallback to stale values */ }
}
// Pass live only for departments where actual metadata was requested.
// A missing value explicitly represented by null is a failed retrieval, never a zero.
// Validate a directory-only reservation against acquisition receipts. Never
// apply its planned roster to a read or let this view authorize a writer.
export function directoryView(index,tree,stamp){
 const {operation:op,...ix}=index;
 if(op?.action!=='syncDirectory')return {index,tree};
 const {old,target,handover:h}=op,v=Number(ix.org_version);
 assert(stamp?.idx?.id&&stamp?.org?.id&&sameDirectory(ix,old));
 assert(Number.isSafeInteger(stamp.idx.version)&&Number.isSafeInteger(stamp.org.version));
 let next;
 if(h){
  next=directoryProposal(ix,old,h).tree;
  const own=h.kind===undefined&&h.change.name==='取締役会'&&h.notice==='self:'+hash(next);
  assert(op.owner==='取締役会'&&target===v+1&&(own||h.kind==='batch'||h.kind==='repositories'||/^DEV-033\/[1-9]\d*$/.test(h.notice)));
 }else{
  next=render(old,ix);
  assert(next!==old);
  syncAppendix(ix,old,next,target,hash(next),'開発統括');
 }
 assert(stamp.org.version===v?tree===old&&target===v+1:stamp.org.version===target&&tree===next);
 assert.deepEqual(op,directoryReservation(ix,{idx:stamp.idx.id,org:stamp.org.id},
   stamp.idx.version-1,op.owner,old,target,next,h));
 return {index:ix,tree:old,held:['repositories','direct-links'].includes(h?.kind)?undefined:h?.kind==='batch'?h.groups.map(g=>g.name):h?.change.name};
}
// The sender audit belongs only to an all-department snapshot. Never attach
// a check from a different snapshot to this projection, including a cache hit.
export function senderSnapshotDigest(index,body){
 return hash(JSON.stringify([index.departments.map(d=>[d.name,d.library_file_id,d.version,d.sha256,d.pendingKeys]),body]));
}
// Only the all-ledger projection can attest which DBs have the new shape.
// A missing result cannot turn a zero-letter department into a prepared one.
export const activeOffice=(d,ix)=>!auxiliary(d,ix)&&!d.retirement&&!retiredOffice(d.name)&&!d.frozen;
const prepDigest=(ix,body)=>senderSnapshotDigest(ix,['preparation',ix.lanes.epoch,ix.org_sha256,body]);
export function preparationSnapshot(ix,staged){
 assert(ix.lanes?.schema===1&&!ix.senderMode&&staged.length===ix.departments.length);
 const remaining=[];
 let activeCount=0;
 for(const [i,d] of ix.departments.entries()){
  if(!activeOffice(d,ix))continue;
  assert.equal(typeof staged[i],'boolean','unverified preparation status');
  activeCount++;
  if(!staged[i])remaining.push(d.name);
 }
 const body={activeCount,readyCount:activeCount-remaining.length,remaining};
 return {...body,digest:prepDigest(ix,body)};
}
function attachPreparation(ix,report){
 if(ix.lanes?.schema!==1)return;
 const {activeCount,readyCount,remaining,digest}=ix.senderPreparation??{};
 const active=ix.departments.filter(d=>activeOffice(d,ix)).map(d=>d.name);
 const body={activeCount,readyCount,remaining};
 if(!ix.senderMode&&report.total&&active.length===activeCount&&num(readyCount)&&
   Array.isArray(remaining)&&unique(remaining).length===remaining.length&&
   remaining.every(n=>active.includes(n))&&remaining.length+readyCount===activeCount&&
   digest===prepDigest(ix,body)){
  report.senderPreparation=body;
 }else{
  report.senderPreparation=null;
  report.warnings.push(['全体','部署別採番の移行準備を確認できません']);
 }
}
function attachSenderOverview(index,report){
 const checked=index.senderOverview;
 if(checked===undefined&&!index.departments.some(d=>!auxiliary(d,index)&&Array.isArray(d.pendingKeys)&&
  d.pendingKeys.some(k=>validKey(k)&&parseKey(k).code!==null)))return;
 const {digest,...body}=checked??{};
 const {total,unreceived,undelivered,counts}=body;
 const ok=report.total&&body.status==='checked'&&digest===senderSnapshotDigest(index,body)&&
  ['deliveries','letters','cases'].every(k=>total?.[k]===report.total[k])&&
  Array.isArray(unreceived)&&Array.isArray(undelivered)&&unreceived.length===total.deliveries&&
  JSON.stringify(counts)===JSON.stringify(report.counts.map(c=>c.slice(0,3)));
 if(!ok){
  report.total=report.confirmed=null;
  report.counts=report.counts.map(([name])=>[name,null,null,null,'配達・受領未確認']);
  report.unreceived=report.undelivered=null;
  report.priority=[];report.closed=[];
  report.warnings.push(['全体','配達・月別受領履歴の突合未確認']);
  return;
 }
 report.unreceived=unreceived;report.undelivered=undelivered;
}
export function overview(index,tree,{stamp,now=Date.now(),previous,dir,live={},rebuild=false}={}){
 if(index?.mode!=='direct'||!index.cutover?.at||!index.departments?.length||!Number.isFinite(now))
  throw Error('最新の確定索引を確認できません');
 let held;
 if(index.operation?.action==='syncDirectory'){
  try{({index,tree,held}=directoryView(index,tree,stamp))}
  catch{index={...index,operation:{changes:[]}};tree=''}
 }
 let roster=[];
 try{if(tree)roster=currentRows(tree)}catch{tree=''}
 const ds=index.departments,links=linkMap(index,tree,roster),warnings=[],affected=new Set(),changes=new Set();
 const inFlight=index.operation?.changes;
 const updating=new Set(index.operation&&(!Array.isArray(inFlight)||!inFlight.length||inFlight.some(x=>!ds.some(d=>d.name===x?.name)))
  ?ds.map(x=>x.name):(inFlight||[]).map(x=>x.name));
 const data=[],fingerprints=new Map(),owners=new Map(),byCase=new Map(),keys=[],archiveKeys=[],closed=[],counts=[],linksByName=new Map();
 const omitted=new Set();
 const issue=(name,why)=>{warnings.push([name,why])};
 for(const d of ds){
  const n=d.name;
  if(auxiliary(d,index)){
   // Full audit snapshots retain physical totals. A series projection
   // never fetches a task's DB. Neither projection creates an active row.
   omitted.add(n);
   linksByName.set(n,null);
   if(Array.isArray(d.pendingKeys))archiveKeys.push(...d.pendingKeys);
   continue;
  }
  const meta=live[n],busy=updating.has(n);
  const ambiguous=names(n,ds)!==1||ds.filter(x=>x.library_file_id===d.library_file_id).length!==1;
  const link=!(Array.isArray(held)?held.includes(n):n===held)&&!waitingForBoard(tree,n,index,roster)&&!ambiguous&&links.get(d.url)===n?d.url:null;
  if(!link&&!d.retirement)issue(n,'リンク未確認');
  linksByName.set(n,retiredOffice(n)?null:link);
  const mismatch=Object.hasOwn(live,n)&&(!meta||meta.id!==d.library_file_id||meta.version!==d.version||
    (meta.sha256!==undefined&&meta.sha256!==d.sha256));
  const bad=ambiguous||!d.library_file_id||d.file!==filename(n)||!num(d.version)||!/^[a-f0-9]{64}$/.test(d.sha256)||mismatch;
  let r=d,why=busy?'更新中':bad?'版・取得未確認':null;
  if(!why&&(rebuild||!ok(d)||(!hints(d)&&d.pending&&dir))){
   const restored=recover(d,dir);
   if(restored)r=restored;
   else if(rebuild||!ok(d))why='再集計未確定';
  }
  if(!why&&!ok(r))why='集計不明';
  if(!why&&r===d&&dir&&d.pending&&!hints(d))why='台帳再取得が必要';
  if(why)issue(n,why);
  // Validate the source as archived, then remove only this recipient from
  // live work. Other recipients may have the very same letter and job.
  if(!why&&retiredOffice(n)){
   archiveKeys.push(...r.pendingKeys);
   closed.push({name:n,count:r.pending,reason:'部門廃止により処理済み'});
   r={...r,pending:0,pendingKeys:[],cases:0,unchecked:0,progress:[],attention:undefined};
  }
  const trusted=!why&&hints(r);
  const missing=!why&&r.pending>0&&!trusted;
  if(missing)issue(n,'期限・返信指定の再集計が必要');
  counts.push([n,...(why?[null,null,null]:[r.pending,r.cases,r.unchecked]),why]);
  const jobs=why?[]:unique([...r.pendingKeys.map(job),...r.progress.map(p=>p.job)]);
  // A new letter for one job must not invalidate every broadcast in this inbox.
  const cases=new Map(jobs.map(j=>[j,[]]));
  if(!why){
   r.pendingKeys.forEach((key,i)=>{
    const h=trusted?r.attention.items[i]:null;
    cases.get(job(key)).push([key,h,clock(h?.[3],now)]);
   });
   for(const p of r.progress)cases.get(p.job).push([p,clock(deadline(p.next_step),now)]);
  }
  const old=previous?.owners.get(n);
  for(const [j,entries] of cases){
   const value=JSON.stringify(entries);
   cases.set(j,value);
   if(old?.get(j)!==value){changes.add(j);affected.add(n)}
  }
  for(const j of old?.keys()||[])if(!cases.has(j)){changes.add(j);affected.add(n)}
  owners.set(n,cases);
  const sig=JSON.stringify([link,why,missing,counts.at(-1)]);
  fingerprints.set(n,sig);
  if(previous?.fingerprints.get(n)!==sig)affected.add(n);
  if(why)continue;
  for(const j of jobs){if(!byCase.has(j))byCase.set(j,new Set());byCase.get(j).add(n)}
  keys.push(...r.pendingKeys);
  data.push(trusted?r:{...r,attention:undefined});
 }
 for(const [n,js] of previous?.owners||[])if(!owners.has(n)){if(!omitted.has(n))affected.add(n);for(const j of js.keys())changes.add(j)}
 for(const old of previous?.evaluated.values()||[])
  for(const h of old.holds)if(changes.has(h[1])&&owners.has(h[4]))affected.add(h[4]);
 for(const j of changes)for(const n of byCase.get(j)||[])affected.add(n);
 for(const r of data)for(const p of r.progress)if(changes.has(p.job)&&owners.has(p.assignee))affected.add(p.assignee);
 const ranked=[],blocked=[],evaluated=new Map();
 for(const r of data){
  let entry=previous?.evaluated.get(r.name);
  if(!entry||affected.has(r.name)){
   const paused=new Set(),holds=[],candidates=[];
   const candidate=(j,reason,score,t)=>{
    const c=clock(t,now);
    if(c>=2){score+=c===3?200:100;reason=(c===3?'期限到来':'24時間以内')+'・'+reason}
    candidates.push({job:j,reason,score,due:t||null});
   };
   for(const p of r.progress){
    const {job:j,state,assignee,next_step,hold_reason,resume_when}=p;
    if(['凍結','本人判断待ち','保留','確認待ち','情報不足'].includes(state)){
     paused.add(j);
     holds.push([r.name,j,state,hold_reason||'理由未確認',assignee||r.name,resume_when||'条件未確認',next_step]);
    }else if(['進行中','未着手'].includes(state)&&(!assignee||assignee===r.name)){
     candidate(j,next_step||state,20,deadline(next_step));
    }else holds.push([r.name,j,state,hold_reason||'要確認',assignee,resume_when,next_step]);
   }
   if(!retiredOffice(r.name)){
    r.pendingKeys.forEach((key,i)=>{
     const j=job(key);
     if(paused.has(j)&&r.progress.some(p=>p.job===j&&p.state==='凍結'))return;
     const [sender,urgent=0,reply=0,due,unknown]=r.attention?.items[i]??[];
     const impact=byCase.get(j)?.size||1;
     const reasons=[paused.has(j)?'新着確認のみ・保留維持':null,urgent?'緊急指定':null,reply?'要回答（'+sender+'）':null,unknown?'期限要確認':null,
      impact>1?impact+'担当に関連':null].filter(Boolean);
     candidate(key,reasons.join('・')||'未受領の内容確認',1+urgent*80+reply*45+Math.min(impact-1,12),due);
    });
    candidates.sort((a,b)=>b.score-a.score||(a.due??Infinity)-(b.due??Infinity)||a.job.localeCompare(b.job));
   }
   entry={holds,best:retiredOffice(r.name)?null:candidates[0]};
  }
  evaluated.set(r.name,entry);
  if(entry.best)ranked.push({name:r.name,url:linksByName.get(r.name),...entry.best});
  blocked.push(...entry.holds);
 }
 ranked.sort((a,b)=>b.score-a.score||(a.due??Infinity)-(b.due??Infinity)||a.name.localeCompare(b.name,'ja'));
 const complete=data.length+omitted.size===ds.length;
 const total={deliveries:keys.length,letters:unique(keys).length,cases:unique(keys.map(job)).length};
 const physical=keys.concat(archiveKeys);
 const inconsistent=complete&&(physical.length!==index.pending||unique(physical).length!==index.uniquePending||unique(physical.map(job)).length!==index.cases);
 if(inconsistent)issue('全体','索引と内訳不一致。最新版で再集計');
 const report={asOf:index.recorded,checked:new Date(now).toISOString(),priority:ranked,holds:blocked,closed,
  columns:['担当','未受領便','未受領案件','状態未確認案件','注記'],counts,
  total:complete&&!inconsistent?total:null,confirmed:data.length&&!inconsistent?total:null,warnings,
  review:previous?[...affected]:['初回'],changedCases:previous?[...changes]:[]};
 attachSenderOverview(index,report);
 attachPreparation(index,report);
 return {report,links:linksByName,cache:{fingerprints,owners,evaluated}};
}
const cell=x=>String(x??'未確認').replace(/\s+/gu,' ').trim()
 .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
 .replace(/[\\|`*_\[\]~]/g,'\\$&');
const localTime=t=>new Date(new Date(t).getTime()+32400000).toISOString().slice(5,16).replace('T',' ');
const link=(name,url)=>/^https:\/\/chatgpt\.com\/c\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(url)
 ?'['+cell(name)+']('+url+')':cell(name)+'（リンク未確認）';

export function formatOverview({report:r,links},inbox){
 const out=[];
 if(inbox?.pending){
  out.push('**'+cell(inbox.owner)+'宛ての未受領 '+inbox.pending+'便**','');
  for(const m of inbox.letters)out.push('- '+cell(m.key)+'　'+cell(m.sender)+'「'+cell(m.subject.replace(/^件名[\s：:]+/u,''))+'」');
  out.push('');
 }
 const t=r.total||r.confirmed;
 const totals=t?'延べ'+t.deliveries+'便、重複を除くと'+t.letters+'便・'+t.cases+'案件':'集計未確認';
 out.push('**'+localTime(r.checked)+'（日本時間）　未受領'+(r.total?'':t?'（確認分のみ）':'（全体未確定）')+'**　'+totals,'');
 if(r.senderPreparation){
  const {activeCount,readyCount,remaining}=r.senderPreparation;
  out.push('**部署別採番の移行準備**　'+activeCount+'部署中'+readyCount+'部署が準備済みです。現在は従来の採番方式です。','',
   remaining.length?'未移行の'+remaining.length+'部署　'+remaining.map(cell).join('、'):'未移行の部署はありません。','');
 }
 // One linked row per department, including zeroes. Null is never a zero.
 const rows=new Map(r.counts.map(c=>[c[0],c]));
 if(rows.size!==r.counts.length)throw Error('ambiguous department');
 out.push('### 優先順位と全担当の件数','',
  '|順位|担当|便|案件|状態未確認|優先する案件と理由|','|---:|---|---:|---:|---:|---|');
 function row(name,rank,reason){
  const [,letters,jobs,unknown,why]=rows.get(name);
  rows.delete(name);
  out.push('|'+[rank,link(name,links.get(name)),cell(letters),cell(jobs),cell(unknown),cell(why||reason)].join('|')+'|');
 }
 for(const [i,p] of r.priority.entries()){
  row(p.name,i+1,p.job+' '+p.reason+(p.due?'（期限 '+localTime(p.due)+'）':''));
 }
 for(const item of r.closed??[])rows.delete(item.name);
 for(const name of rows.keys())row(name,'—','—');
 for(const item of r.closed??[])out.push('','廃止済み　'+cell(item.name)+'　'+item.count+'便を処理済み扱い（未処理0便・受領履歴は保持）');
 out.push('','便・案件は未受領分です。状態未確認は停滞や完了を意味しません。');
 if(r.unreceived){
  out.push('','### 未受領の便と宛先','');
  for(const {key,sender,recipient} of r.unreceived)out.push('- '+cell(recipient)+'　'+cell(key)+'（'+cell(sender)+' 発）');
  if(!r.unreceived.length)out.push('該当なし');
  out.push('','未配達は別に'+r.undelivered.length+'宛先です。受領後の業務完了は別途確認します。');
  for(const {key,sender,recipient} of r.undelivered)out.push('- 未配達　'+cell(recipient)+'　'+cell(key)+'（'+cell(sender)+' 発）');
 }
 const groups=new Map();
 for(const [name,job,state,reason,next,resume,step] of r.holds){
  const key=JSON.stringify([name,state,reason,next,resume,step]);
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(job);
 }
 out.push('','### 保留中の案件と再開条件','');
 if(!groups.size)out.push(r.total?'該当なし':'確認できた範囲では該当なし');
 for(const [key,jobs] of groups){
  const [name,state,why,who,when,step]=JSON.parse(key);
  out.push('- **'+cell(state)+'**　'+cell(name)+' '+jobs.map(cell).join('、')+'　'+cell(why)+
   ' ／ 次担当 '+cell(who)+' ／ 再開条件 '+cell(when)+(step?' ／ '+cell(step):''));
 }
 const warnings=r.warnings.filter(([,msg])=>msg!=='リンク未確認');
 if(warnings.length)out.push('','**要確認**','',...warnings.map(([n,w])=>'- '+cell(n)+'　'+cell(w)));
 return out.join('\n');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const args=process.argv.slice(2);
 const markdown=args.at(-1)==='--markdown';
 if(markdown)args.pop();
 const [idx,org,old,at,dir,meta,flag]=args,get=p=>JSON.parse(readFileSync(p,'utf8'));
 if(idx==='retirement'){
  assert(dir===undefined||dir==='ThreadDeck'||dir===monitor,'unknown retirement');
  const p=(dir===monitor?auxiliaryPlan:retirementPlan)(get(org),readFileSync(old,'utf8'),at);
  console.log(JSON.stringify({notice:p.notice,target:p.index.org_version}));
  process.exit(0);
 }
 if(idx==='batch'){
  const p=batchPlan(get(org),readFileSync(old,'utf8'),get(at));
  const preview={kind:'batch',groups:p.groups,lines:p.lines,target:p.index.org_version,sha256:p.index.org_sha256};
  writeFileSync(dir,JSON.stringify(preview)+'\n',{flag:'wx',mode:0o600});
  process.exit(0);
 }
 if(idx==='sync-appendix'){
  const [source,before,after,version,expected,owner,target]=process.argv.slice(3);
  const result=syncAppendix(get(source),readFileSync(before,'utf8'),readFileSync(after,'utf8'),Number(version),expected,owner);
  writeFileSync(target,JSON.stringify(result)+'\n',{flag:'wx',mode:0o600});
  process.exit(0);
 }
 let tree;
 try{tree=readFileSync(org,'utf8')}catch{tree=null}
 const opts={dir:dir&&dir!=='-'?dir:undefined,live:meta&&meta!=='-'?get(meta):{},rebuild:flag==='--rebuild'};
 let previous;
 if(old&&old!=='-')previous=overview(get(old),tree,{now:Date.parse(at)}).cache;
 const view=overview(get(idx),tree,{...opts,previous});
 console.log(markdown?formatOverview(view):JSON.stringify(view.report));
}
