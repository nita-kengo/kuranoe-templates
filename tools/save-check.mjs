// DEV-049. Verify the actual destination and make the exact private upload copy.
// No remote I/O. Only the host writer may use the result, once, immediately.
import taskOrigin from './task-origin.cjs';
import assert from 'node:assert/strict';
import {basename,join,resolve,dirname} from 'node:path';
import {readFileSync,writeFileSync,mkdtempSync,copyFileSync,chmodSync,mkdirSync,rmSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {hydrate,observe,office} from './ledger-lanes.mjs';
import {hash,filename,inspect,inspectArchive,bind,appointmentDraft,handoverClaim,newDeclaration,inlineHandover,bareTitle} from './work-ledger.mjs';
import {reconcile,summary,stage,directoryReservation} from './direct-ledger.mjs';
import {sameDirectory,render,split,rejectConflict} from './workspace.mjs';
import {syncAppendix,handoverPlan,directoryProposal} from './ledger-overview.mjs';
import {checkInitialSchema} from './sender-directory.mjs';
const names={idx:'Kuranoe-Work-Index.json',org:'Kuranoe-Organization-Tree.md'};
const sha=p=>hash(readFileSync(p)),json=p=>JSON.parse(readFileSync(p,'utf8'));
const need=(x,msg)=>{if(!x)throw Error(msg)};
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
function db(path,owner,digest,reader=inspect){
 need(basename(path)===filename(owner)&&sha(path)===digest,'ledger name or hash');
 need(!['-wal','-shm','-journal'].some(s=>existsSync(path+s)),'open database');
 reader(path,owner);
 const cx=new DatabaseSync(path,{readOnly:true});
 try{
  const rows=cx.prepare('select id,owner from identity').all();
  need(rows.length===1&&rows[0].owner===owner&&rows[0].id===hash(owner).slice(0,16),'ledger identity');
 }finally{cx.close()}
}
function live(r,id,version,file,digest){
 need(id&&r?.id===id&&Number.isSafeInteger(version)&&version>=0&&r.version===version,'target id or version');
 need(basename(r.path)===file&&hex(digest)&&sha(r.path)===digest,'target name or hash');
}
function registry(ix,who,url,pins,tree){
 need(ix.mode==='direct'&&ix.cutover?.at&&who!=='ThreadDeck'&&!taskOrigin.isAuxiliary(who,url,undefined,ix.taskRegistry),'mode or owner');
 const ds=ix.departments;
 need(pins.idx&&pins.org&&pins.idx!==pins.org,'fixed targets');
 for(const field of ['name','url','library_file_id','file'])need(ds.length===new Set(ds.map(d=>d[field])).size,'duplicate registration');
 for(const d of ds)need(d.library_file_id&&![pins.idx,pins.org].includes(d.library_file_id)&&d.file===filename(d.name),'protected target');
 need(ds.some(d=>d.name===who&&d.url===url)&&sameDirectory(ix,tree),'owner or directory');
 rejectConflict(tree,{who,url});
}
function operation(ix,op,who,url,intent){
 need(op&&op.owner===who&&op.url===url&&op.action===intent.action&&op.id===intent.id&&
  op.id===hash(JSON.stringify(op.changes))&&['send','receive','receiveMany','record'].includes(op.action),'reservation');
 const dest=op.changes.map(c=>c.name);
 need(dest[0]===who&&new Set(dest).size===dest.length,'owner first');
 need(op.action==='send'?dest.length>1&&op.key&&Number(op.key.split('/')[1])===(ix.nextNumbers[op.key.split('/')[0]]??1):dest.length===1,'operation kind');
 for(const c of op.changes){
  const d=ix.departments.find(d=>d.name===c.name);
  need(d&&d.file===c.file&&d.library_file_id===c.id&&d.version===c.version&&d.sha256===c.before&&hex(c.after)&&c.after!==c.before,'reservation target');
 }
}
function delivery(src,actor,key,dest,before,after){
 // Replay only the permitted append in a disposable copy. Any unrelated byte
 // change, including a receipt, a job edit or a new envelope, fails comparison.
 const tmp=mkdtempSync(join(dirname(after),'check-'));
 try{
  const p=join(tmp,filename(dest));
  copyFileSync(before,p);chmodSync(p,0o600);
  bind(actor,src).deliver(key,dest,p);
  need(sha(p)===sha(after),'not an exact delivery');
 }finally{rmSync(tmp,{recursive:true,force:true})}
}
// Coordinator-only index reconciliation. Never receive or change another DB.
// A single missing version may contain ONLY pre-existing, ordered receipts.
export function receiptProjection(ix,who,oldDir,actual,owner){
 need(who==='開発統括'&&!ix.operation&&owner!==who&&owner!=='ThreadDeck'&&!taskOrigin.isAuxiliary(owner),'recovery role');
 const next=structuredClone(ix),d=next.departments.find(r=>r.name===owner);
 const old=join(oldDir,d.file),fresh=actual.path;
 live(actual,d.library_file_id,d.version+1,d.file,sha(fresh));
 db(old,owner,d.sha256);db(fresh,owner,sha(fresh));
 const prev=summary(d,oldDir,true);
 assert.deepEqual(prev,d);
 const cx=new DatabaseSync(old,{readOnly:true});
 try{
  cx.exec('PRAGMA trusted_schema=OFF;PRAGMA query_only=ON');
  cx.prepare('ATTACH DATABASE ? AS newer').run(fresh);
  const all=q=>cx.prepare(q).all();
  const none=q=>need(!all(q).length,'unrelated changes in receipt recovery');
  for(const t of ['sqlite_master','identity','mail','route','edges','checkpoints','journal','receipts','jobs']){
   none('select * from main.'+t+' except select * from newer.'+t);
   if(!['journal','receipts','jobs'].includes(t))none('select * from newer.'+t+' except select * from main.'+t);
  }
  const added=t=>'select * from newer.'+t+' except select * from main.'+t;
  const receipts=all('select * from newer.receipts where event in (select event from ('+added('receipts')+')) order by rowid');
  need(receipts.length&&receipts.length===all(added('receipts')).length,'missing receipts');
  const notes=all(added('journal')),jobs=new Set();
  need(notes.length===receipts.length,'extra events');
  for(const [i,r] of receipts.entries()){
   const n=notes.find(x=>x.event===r.event),j=r.key.split('/')[0];
   need(r.key===d.pendingKeys[i]&&r.recipient===owner&&r.event==='ack:'+r.key&&n?.kind==='受領'&&n.source==='owner'&&n.job===j&&
    n.original.trim()&&/^\d{4}-(0[1-9]|1[0-2])$/.test(r.month)&&n.recorded.slice(0,7)===r.month,'invalid receipt');
   jobs.add(j);
  }
  for(const j of all(added('jobs')))need(jobs.has(j.job)&&j.assignee===owner&&j.state==='状態未確認'&&
   Object.entries(j).every(([k,v])=>['job','assignee','state'].includes(k)||v===null),'invalid job');
  const after=summary(d,dirname(fresh),true);
  assert.deepEqual(after.pendingKeys,d.pendingKeys.slice(receipts.length));
  need(after.received===d.received+receipts.length,'receipt mismatch');
  Object.assign(d,after,{version:actual.version});
 }finally{cx.close()}
 const keys=next.departments.flatMap(x=>x.pendingKeys);
 next.pending=keys.length;next.uniquePending=new Set(keys).size;next.cases=new Set(keys.map(k=>k.split('/')[0])).size;
 next.received=next.departments.reduce((s,d)=>s+d.received,0);
 need(next.pending+next.received===next.deliveries,'total mismatch');
 return next;
}

// The declaration and the board notice must exist in this office's verified
// ledger. Never treat a pasted message, folder, or input URL as authority.
function checkHandover(s,ix,treeText){
 const h=s.handover,board=s.phase==='tree',owner=board?'取締役会':'開発統括';
 need(h.change.name!=='取締役会','board change requires both ledgers');
 need(s.who===owner&&!s.sync&&!s.repair&&s.intent.action===(board?'tree':'record')&&
      (board||['reserve','ledger','finish'].includes(s.phase)),'handover role');
 const proposal=handoverPlan(ix,board?treeText:readFileSync(h.old,'utf8'),h.change);
 need(s.tree.version===Number(board?ix.org_version:proposal.index.org_version)&&
      (board||treeText===proposal.tree),'handover version or bytes');
 const d=ix.departments.find(x=>x.name===owner),r=h.evidence;
 live(r,d.library_file_id,d.version,d.file,d.sha256);
 db(r.path,owner,d.sha256);
 verifyLetters(owner,h,proposal);
 return proposal;
}
function confirmedLetter(path,owner,key,sender,recipient){
 const cx=new DatabaseSync(path,{readOnly:true});
 try{
  const direction=sender===owner?'out':'in';
  need(owner===sender||owner===recipient,'unrelated ledger');
  const m=cx.prepare("SELECT m.* FROM mail m JOIN route r USING(key) WHERE m.key=? AND m.sender=? AND r.recipient=? AND r.direction=? AND m.source='direct'").get(key,sender,recipient,direction);
  need(m&&hash(m.original)===m.digest,'missing confirmed letter');
  return m.original;
 }finally{cx.close()}
}
function verifyNotice(h,proposal,approval){
 const prefix=['registration','appointment'].includes(h.kind)?'新設照合　':'交代照合　';
 const lines=approval.split('\n').filter(x=>x.startsWith(prefix));
 need(/^DEV-033\/[1-9]\d*$/.test(h.notice)&&Number(h.notice.split('/')[1])>Number(h.change.key.split('/')[1])&&
  lines.length===1&&lines[0]===proposal.notice,'notice mismatch');
}
function checkedDeclaration(raw,key,sender,recipient){
 const parsed=newDeclaration(raw.split('\n').slice(4).join('\n'));
 if(parsed)need(/^DEV-033\/[1-9]\d*$/.test(key)&&recipient===(sender==='取締役会'?'開発統括':'取締役会')&&
  raw.split('\n').slice(0,4).join('\n')===['案件 DEV-033 ／ 便 '+key.slice(8).padStart(2,'0')+' ／ 未処理',
   '送信元　'+sender,'宛先　'+recipient,'件名　通常交代届　'+parsed.title].join('\n'),'invalid declaration header');
 return parsed;
}
function verifyLetters(owner,h,proposal){
 const {name,key,from}=h.change,board='取締役会',lead='開発統括',self=name===board;
 const letter=(k,s,r)=>confirmedLetter(h.evidence.path,owner,k,s,r);
 const declaration=letter(key,name,self?lead:owner===board||name===owner?board:owner);
 need(checkedDeclaration(declaration,key,name,self?lead:owner===board||name===owner?board:owner)||declaration.includes(from),'handover declaration');
 const claim=handoverClaim(declaration);
 need(!claim||h.change.to===null||claim===h.change.to,'successor URL mismatch');
 const approval=letter(h.notice,self?lead:board,self?board:lead);
 verifyNotice(h,proposal,approval);
}
// Match both archived prose and the exact fields from handoverRequest.
// Neither later correspondence nor a caller-supplied list may skip a move.
function currentDeclarations(name,key,proofs){
 const dest=name==='取締役会'?'開発統括':'取締役会';
 const cx=new DatabaseSync(proofs.get(name).path,{readOnly:true});
 try{
  return cx.prepare("SELECT key FROM sent WHERE job='DEV-033' AND sender=? AND recipient=? AND seq>=? AND (subject LIKE '件名　通常交代届　%' OR subject LIKE '%交代届' OR subject LIKE '%スレ着任と連絡先の引き継ぎ') ORDER BY seq")
   .all(name,dest,Number(key.slice(8))).map(x=>x.key);
 }finally{cx.close()}
}
// An independently paired correction can fill a missing link, never override
// another claim or move a newer declaration back to an older conversation.
function checkSuccessor(name,key,body,to,paired,proofs){
 const dest=name==='取締役会'?'開発統括':'取締役会';
 const claim=handoverClaim(body);
 const cx=new DatabaseSync(proofs.get(name).path,{readOnly:true});
 try{
  const rows=cx.prepare("select key from sent where job='DEV-033' and sender=? and recipient=? and subject=?")
   .all(name,dest,'件名　後継URL補足　'+key);
  need(rows.length<=1&&!(claim&&rows.length),'duplicate successor evidence');
  let reported=claim;
  if(rows.length){
   const addition=paired(rows[0].key,name,dest);
   const title=body.split('\n').filter(l=>l.startsWith('後継スレ　'));
   reported=handoverClaim(addition);
   need(title.length===1&&reported&&addition===['元の交代届　'+key,title[0],'後継直通URL　'+reported].join('\n'),'wrong supplement');
  }
  need(!reported||to===null||reported===to,'successor URL mismatch');
 }finally{cx.close()}
}
function checkChain(g,paired,proofs){
 const dest=g.name==='取締役会'?'開発統括':'取締役会';
 assert.deepEqual(currentDeclarations(g.name,g.steps[0].key,proofs),g.steps.map(s=>s.key),'incomplete or superseded chain');
 for(const s of g.steps){
  const body=paired(s.key,g.name,dest);
  const lines=body.split('\n');
  const exact=(label,value)=>{
   const all=lines.filter(l=>l.startsWith(label+'　'));
   return all.length===1&&all[0]===label+'　'+value;
  };
  const old=[...body.matchAll(/「([^「」\n]+)」から「([^「」\n]+)」へ/g)];
  const structured=lines.some(l=>/^(旧スレ|後継スレ|登録済み旧URL)　/.test(l));
  const fresh=newDeclaration(body);
  const prior=lines.filter(l=>l.startsWith('旧スレ　'));
  const same=fresh?fresh.title===s.successor:structured?prior.length===1&&bareTitle(prior[0].slice('旧スレ　'.length))===bareTitle(s.previous)&&exact('後継スレ',s.successor)&&exact('登録済み旧URL',g.from):
   old.length===1&&bareTitle(old[0][1])===bareTitle(s.previous)&&old[0][2]===s.successor&&body.includes(g.from)||
   !old.length&&inlineHandover(body,s.previous,g.from,s.successor);
  need(same,'declaration chain mismatch');
  if(s===g.steps.at(-1))checkSuccessor(g.name,s.key,body,g.to,paired,proofs);
  else need(!g.to||handoverClaim(body)!==g.to,'intermediate URL');
 }
}
function verifyDirectoryProofs(h,proposal,proofs,selfChair=false){
 const board='取締役会',lead='開発統括',reg=h.kind==='registration';
 function paired(k,s,r){
  const a=confirmedLetter(proofs.get(s).path,s,k,s,r);
  const b=confirmedLetter(proofs.get(r).path,r,k,s,r);
  need(a===b,'dispatch and inbox differ');
  checkedDeclaration(a,k,s,r);
  return a.split('\n').slice(4).join('\n');
 }
 function verifyIdentity(change,key){
  if(!change.identity)return;
  const {name,identity,from}=change,dest=name===board?lead:board;
  const raw=confirmedLetter(proofs.get(name).path,name,key,name,dest);
  const body=paired(key,name,dest),title=identity.formalName;
  const lines=body.split('\n').filter(line=>line.startsWith('後継スレ　'));
  need(hash(raw)===identity.declarationHash&&
   (lines.length===1&&lines[0]==='後継スレ　'+title||
    !lines.length&&body.includes(from)&&body.includes('から「'+title+'」へ')),'identity proof mismatch');
  if(selfChair&&name===board)return; // Paired delivery and the active successor are still required.
  const db=new DatabaseSync(proofs.get(dest).path,{readOnly:true});
  try{need(db.prepare('select 1 from receipts where key=? and recipient=?').get(key,dest),'declaration receipt missing')}
  finally{db.close()}
 }
 if(h.kind==='manual-operation'){
  const {name,key,title}=h.change;
  const declaration=paired(key,name,board);
  need(declaration===paired(key,name,lead)&&declaration.includes('正規担当「'+name+'」に直属する手動新設の付属運用専用スレ「'+title+'」'),'parent declaration');
  const cx=new DatabaseSync(proofs.get(board).path,{readOnly:true});
  try{need(cx.prepare('select 1 from receipts where key=? and recipient=?').get(key,board),'missing receipt')}
  finally{cx.close()}
  assert.deepEqual(paired(h.notice,board,lead).split('\n').filter(l=>l.startsWith('付属運用照合　')),[proposal.notice]);
  return;
 }
 if(h.kind==='appointment'){
  const {name,key}=h.change;
  const draft=appointmentDraft(h.change);
  const body=paired(key,name,board);
  const raw=confirmedLetter(proofs.get(name).path,name,key,name,board);
  assert.equal(body,draft.body,'appointment facts');
  assert.equal(raw,['案件 DEV-033 ／ 便 '+key.slice(8).padStart(2,'0')+' ／ 未処理',
    '送信元　'+name,'宛先　'+board,'件名　'+draft.subject,body].join('\n'),'appointment original');
  const cx=new DatabaseSync(proofs.get(board).path,{readOnly:true});
  try{need(cx.prepare('select 1 from history where key=? and recipient=?').get(key,board),'receive appointment first')}
  finally{cx.close()}
  const own=new DatabaseSync(proofs.get(name).path,{readOnly:true});
  try{
   const first=own.prepare('select key from mail order by rowid limit 1').get();
   need(first?.key===key&&!own.prepare("select 1 from route where direction!='out' limit 1").get(),'not the initial dispatch');
  }finally{own.close()}
  verifyNotice(h,proposal,paired(h.notice,board,lead));
  return;
 }
 if(h.kind==='retirement'){
  const key=h.change.key;
  const request=paired(key,lead,board),approval=paired(h.notice,board,lead);
  const auxiliary=h.change.name==='システム障害・利用制限監視室';
  const expected=auxiliary?'付属機能移行　システム障害・利用制限監視室　システム管理部門　2026-12-17':'部門廃止　ThreadDeck　2026-12-15';
  assert.deepEqual(request.split('\n').filter(l=>/^(?:部門廃止|付属機能移行)　/u.test(l)),[expected]);
  assert.deepEqual(approval.split('\n').filter(l=>/^(?:廃止照合|付属機能移行照合)　/u.test(l)),[proposal.notice]);
  const cx=new DatabaseSync(proofs.get(board).path,{readOnly:true});
  try{need(cx.prepare('select 1 from history where key=? and recipient=?').get(key,board),'receive retirement first')}
  finally{cx.close()}
  return;
 }
 if(h.kind==='direct-links'){
  // An independently delivered, version-bound publication notice is mandatory.
  const notice=paired(h.notice,board,lead);
  assert.deepEqual(notice.split('\n').filter(l=>l.startsWith('直通形式照合　')),[proposal.notice],'direct notice mismatch');
 }
 if(h.kind==='repositories'||h.kind==='direct-links'){
  const body=paired(h.change.key,lead,board);
  const line=h.kind==='direct-links'?'直通形式対応　'+h.change.project:'担当リポジトリ掲載　'+proposal.digest;
  assert.deepEqual(body.split('\n').filter(l=>l.startsWith(line.split('　')[0]+'　')),[line]);
  const cx=new DatabaseSync(proofs.get(board).path,{readOnly:true});
  try{need(cx.prepare('select 1 from receipts where key=? and recipient=?').get(h.change.key,board),'receive notice first')}
  finally{cx.close()}
  return;
 }
 if(h.kind==='batch'){
  for(const g of proposal.groups){checkChain(g,paired,proofs);verifyIdentity(g,g.steps.at(-1).key)}
  for(const [side,lines] of Object.entries(proposal.lines)){
   const source=side==='board'?board:lead;
   const body=paired(h.notices[side],source,source===board?lead:board);
   assert.deepEqual(body.split('\n').filter(l=>l.startsWith('一括交代照合　')),lines,'batch notice mismatch');
  }
  return;
 }
 const {name,parent,key,from}=h.change;
 const declaration=reg?paired(key,board,lead):paired(key,name,name===board?lead:board);
 if(reg){
  need(declaration.includes(name)&&declaration.includes(parent)&&declaration.includes('新設'),'registration request');
  const cx=new DatabaseSync(proofs.get(name).path,{readOnly:true});
  try{
   for(const table of ['mail','route','receipts','journal','jobs','edges','checkpoints'])
    need(!cx.prepare('select 1 from '+table+' limit 1').get(),'nonempty new ledger');
  }finally{cx.close()}
 }else{
  verifyIdentity(h.change,key);
  const fresh=newDeclaration(declaration);
  if(fresh){
   need(!h.change.to||fresh.url===h.change.to,'successor URL mismatch');
   assert.deepEqual(currentDeclarations(name,key,proofs),[key],'superseded declaration');
  }else need(declaration.includes(from),'handover declaration');
  checkSuccessor(name,key,declaration,h.change.to,paired,proofs);
 }
 if(selfChair){
  need(!reg&&name===board&&h.notice==='self:'+proposal.index.org_sha256,'chair target changed');
  return;
 }
 const independent=reg||name===board;
 verifyNotice(h,proposal,paired(h.notice,independent?lead:board,independent?board:lead));
}
// Only recognize a published appendix when a byte-exact predecessor and
// the new content can both be reproduced from confirmed observations.
function previousAppendix(ix,text){
 const {rows}=split(text),marker='~~~jsonl\n',start=text.lastIndexOf(marker);
 need(start>=0,'unknown appendix');
 const prefix=text.slice(0,start+marker.length);
 for(let n=rows.length;n>=0;n--){
  const old=prefix+rows.slice(0,n).map(r=>JSON.stringify(r)).join('\n')+'\n~~~\n';
  if(hash(old)===ix.org_sha256)return old;
 }
 throw Error('no verified predecessor');
}
export function directoryStep(s,write=false){
 const {base,tree,pins,who,url,ownerId,publish=false}=s,board='取締役会',lead='開発統括';
 need([board,lead].includes(who)&&(!publish||who===board),'directory role');
 live(base,pins.idx,base.version,names.idx,base.sha256);
 live(tree,pins.org,tree.version,names.org,tree.sha256);
 const raw=json(base.path),{operation:op,...ix}=raw,text=readFileSync(tree.path,'utf8');
 need(!ix.senderMode||ix.senderMode.phase==='active'&&ix.lanes?.schema===2,'migration in progress');
 const row=name=>ix.departments.find(d=>d.name===name);
 need(row(who)?.library_file_id===ownerId&&ownerId&&row(who).url===url,'operator binding');
 if(op&&op.action!=='syncDirectory'){
  operation(ix,op,op.owner,op.url,{action:op.action,id:op.id});
  need(row(op.owner)?.url===op.url,'unknown reservation');
  return {status:op.owner===who?'reconcile':'busy'};
 }
 const v=Number(ix.org_version),before=tree.version===v;
 need(tree.version>=v&&hash(text)===tree.sha256&&(!before||hash(text)===ix.org_sha256),'tree version or hash');
 const old=op?op.old:before?text:previousAppendix(ix,text);
 registry(ix,who,url,pins,old);
 need(hash(old)===ix.org_sha256,'unknown baseline');
 const h=op?op.handover:s.handover??null;
 if(s.chairSuccessor){
  need(ix.lanes&&who===board&&publish&&h&&h.kind===undefined&&h.change.name===board&&
   h.change.from===url&&h.change.to===s.chairSuccessor,'chair move only');
  assert.deepEqual(h,s.handover,'unrelated publication');
 }
 if(!op&&h)need(publish&&before,'synchronize baseline first');
 if(!op&&before&&!publish)return {status:'current',version:v};
 // Fold newly observed workspace hashes only into an authorized directory
 // publication. Keep them in the reservation so a restart reproduces it.
 const fold=ix.lanes&&!op&&!h&&publish&&before,folded=new Map();
 if(fold){
  const required=ix.departments.map(d=>d.library_file_id);
  if(!s.proofs)return {status:'evidence',required};
  need(s.proofs.length===required.length,'missing workspace evidence');
  const seen=new Set((ix.urlIdPairs??[]).map(x=>x.event));
  for(const [i,d] of ix.departments.entries()){
   const {pairs,row}=hydrate(ix,d,s.proofs[i]);folded.set(d.name,row);
   for(const item of pairs)if(!seen.has(item.event)){
    (ix.urlIdPairs??=[]).push(item);seen.add(item.event);
   }
  }
 }
 const target=op?op.target:before?v+1:tree.version;
 let next,expected,proposal;
 if(h){
  need((op?.owner??who)===board&&target===v+1,'unauthorized change');
  proposal=directoryProposal(ix,old,h);
  if(h.kind==='direct-links'&&proposal.status==='current'){
   need(!op&&before,'unexpected reservation');
   return {status:'current',version:v};
  }
  if(['registration','appointment'].includes(h.kind))need(![pins.idx,pins.org].includes(h.change.id),'protected target');
  next=proposal.tree;expected=proposal.index;
 }else{
  next=render(old,ix);
  if(!op&&before&&next===old)return {status:'current',version:v};
  need(next!==old,'empty publication');
  expected=syncAppendix(ix,old,next,target,hash(next),lead);
 }
 need(before?target===v+1:tree.version===target&&text===next,'unrecognized directory change');
 const reservation=directoryReservation(ix,pins,op?base.version-1:base.version,op?.owner??who,old,target,next,h);
 // An automated worker can only continue the precise plan it verified.
 if(s.directoryId!==undefined)need(h&&publish&&reservation.id===s.directoryId,'unexpected directory reservation');
 if(op)assert.deepEqual(op,reservation,'foreign or modified reservation');
 if(op&&before&&who!==board)return {status:'awaiting-board'};
 const offices=h?.kind==='batch'?proposal.groups.map(g=>g.name):[h?.change.name];
 const actors=fold?ix.departments.map(d=>d.name):h?[...new Set([board,lead,...offices])]:[...new Set([who,reservation.owner])];
 const proofRow=name=>row(name)??proposal.index.departments.find(d=>d.name===name);
 const required=actors.map(name=>proofRow(name).library_file_id);
 if(!s.proofs)return {status:'evidence',required};
 need(s.proofs.length===actors.length,'missing proof');
 const confirmed=new Map();
 for(const [i,name] of actors.entries()){
  let d=proofRow(name);const r=s.proofs[i];
  if(ix.lanes&&d.anchor)d=folded.get(name)??hydrate(ix,d,r).row;
  live(r,d.library_file_id,d.version,d.file,d.sha256);
  // An archived task ledger can prove a historical directory entry. It
  // never authenticates a participant in a handover, dispatch or receipt.
  const archived=taskOrigin.isAuxiliary(name,d.url,d,ix.taskRegistry);
  need(!archived||fold||h?.kind==='retirement'&&h.change.name===name,'invalid task evidence');
  db(r.path,name,d.sha256,archived?inspectArchive:inspect);
  if(ix.lanes?.schema===2&&['registration','appointment'].includes(h?.kind)&&name===h.change.name){
   const initial=new DatabaseSync(r.path,{readOnly:true});
   try{
    initial.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    checkInitialSchema(initial,ix);
   }finally{initial.close()}
  }
  confirmed.set(name,r);
 }
 const selfChair=h?.kind===undefined&&h?.change?.name===board&&
  typeof h.notice==='string'&&h.notice.startsWith('self:');
 if(selfChair)need(s.chairSuccessor&&s.directoryId===undefined,'active chair only');
 if(h)verifyDirectoryProofs(h,proposal,confirmed,selfChair);
 if(s.chairSuccessor){
  const r=confirmed.get(board),active=office(r);
  const raw=confirmedLetter(r.path,board,h.change.key,board,lead);
  const declared=checkedDeclaration(raw,h.change.key,board,lead);
  need(active&&active.who===board&&active.ownerId===ownerId&&active.from===url&&
   active.to===s.chairSuccessor&&declared?.url===active.to&&declared.title===active.successor&&
   (!ix.org_project||ix.org_project===active.project),'unconfirmed chair');
  const cx=new DatabaseSync(r.path,{readOnly:true});
  try{if(!selfChair)need(cx.prepare('select 1 from history where key=? and recipient=?').get(h.notice,board),'receive independent notice first')}
  finally{cx.close()}
 }
 if(!op&&h&&!h.kind){
  const later=currentDeclarations(h.change.name,h.change.key,confirmed);
  need(!later.some(k=>k!==h.change.key),'newer declaration requires batch review');
 }
 const phase=!op?'reserve':before?'publishDirectory':'confirmDirectory';
 if(!write)return {status:'ready',phase,id:reservation.id,version:target};
 need(s.phase===phase&&s.intent.id===reservation.id&&s.intent.action==='syncDirectory','wrong sync phase');
 const dest=phase==='publishDirectory'?tree:base;
 live(s.remote,dest.id,dest.version,basename(dest.path),dest.sha256);
 const bytes=dest===tree?next:JSON.stringify(!op?{...ix,operation:reservation}:expected)+'\n';
 const path=join(mkdtempSync(join(dirname(base.path),'verified-')),basename(dest.path));
 writeFileSync(path,bytes,{mode:0o400,flag:'wx'});
 need(sha(path)===hash(bytes)&&hash(bytes)!==dest.sha256,'snapshot changed');
 return {request:{file:path,library_file_id:dest.id,expected_current_version:dest.version},
  before:dest.sha256,after:hash(bytes),phase,action:s.intent.action};
}

// Reduce contention without ever reusing staged bytes after a lost race.
// Only ordinary owner requests. Recovery, tree changes and migrations use
// their separate verified paths. No input from a delivered envelope.
export function queueState({who,url,ownerId,pins,base}){
 live(base,pins.idx,base.version,names.idx,base.sha256);
 const ix=json(base.path),d=ix.departments.find(x=>x.name===who);
 need(ix.mode==='direct'&&ix.cutover?.at&&d?.url===url&&d.library_file_id===ownerId,'owner binding');
 const op=ix.operation;
 if(!op)return {status:ix.lanes?'lanes':'free'};
 if(op.action==='syncDirectory')return {status:'busy'};
 operation(ix,op,op.owner,op.url,{action:op.action,id:op.id});
 need(ix.departments.some(d=>d.name===op.owner&&d.url===op.url),'unknown reservation');
 return {status:op.owner===who?'reconcile':'busy'};
}
// Read-only. Only the original sender may request proofs for its own slots.
export function resumeStep(s){
 const {base,tree,who,url,pins,ownerId,proofs}=s;
 const queue=queueState(s),ix=json(base.path),op=ix.operation;
 if(!op)return null;
 live(tree,pins.org,tree.version,names.org,tree.sha256);
 if(op.action==='syncDirectory')return {phase:'directory',owner:op.owner,action:op.action};
 if(queue.status!=='reconcile'){
  if(!op.changes.some(c=>c.name===who))return null;
  return {phase:'await_owner',owner:op.owner,action:op.action};
 }
 registry(ix,who,url,pins,readFileSync(tree.path,'utf8'));
 need(tree.version===Number(ix.org_version)&&tree.sha256===ix.org_sha256,'directory drift');
 need(op.changes[0].id===ownerId&&!op.changes.some(c=>c.name==='ThreadDeck'||taskOrigin.isAuxiliary(c)),'frozen');
 if(!proofs)return {required:op.changes.slice(1).map(c=>c.id)};
 need(proofs.length===op.changes.length,'missing slots');
 let first=-1,msg;
 for(const [i,c] of op.changes.entries()){
  const r=proofs[i];
  live(r,c.id,r.version,c.file,r.sha256);db(r.path,c.name,r.sha256);
  if(r.version===c.version&&r.sha256===c.before){if(first<0)first=i;continue}
  need(first<0&&r.version===c.version+1&&r.sha256===c.after,'reservation mismatch');
  if(op.action==='send'){
   const x=bind(c.name,r.path).read(op.key);
   need(x.sender===who&&hash(x.original)===x.digest,'bad original');
   if(!i){
    msg=x;need(x.original.split('\n')[2]==='宛先　'+op.changes.slice(1).map(a=>a.name).join('、'),'bad route');
   }else{
    const cx=new DatabaseSync(r.path,{readOnly:true});
    try{need(x.original===msg.original&&x.digest===msg.digest&&cx.prepare('select 1 from inbox where recipient=? and key=?').get(c.name,op.key),'bad delivery')}
    finally{cx.close()}
   }
  }
 }
 return {phase:first<0?'finish':'ledger',operation:op.id,key:op.key,action:op.action,owner:who,
  saved:first<0?proofs.length:first,next:op.changes[first]?.name,original:msg?.original};
}
// Reconstruct only an existing, user-authorized local stage. Never synthesize
// a letter, receipt, decision or reservation from the resume view.
export function recoverOwn(s){
 const {base:reservation,who,url,pins,tree,expected,proofs}=s;
 const state=resumeStep(s);
 const op=json(reservation.path).operation;
 need(op&&op.owner===who&&op.id===expected&&hex(expected)&&op.action===s.request?.action,'unexpected reservation');
 if(!proofs){need(state?.required,'no recovery plan');return state}
 need(state?.operation===expected,'wrong recovery owner');
 const audit=readFileSync(s.auditPath,'utf8').trim().split('\n').map(l=>JSON.parse(l));
 const rows=audit.filter(e=>e.status==='staged'&&e.operation===expected);
 need(rows.length&&rows.at(-1).root&&rows.at(-1).requestHash===hash(JSON.stringify(s.request)),'no original private stage');
 const src=rows.at(-1).root;
 const root=mkdtempSync(join(dirname(reservation.path),'recovery-'));
 for(const d of ['reserved','fetched','stage'])mkdirSync(join(root,d),{mode:0o700});
 for(const name of [names.idx,names.org,...op.changes.map(c=>c.file)]){
  need(basename(name)===name,'invalid source');copyFileSync(join(src,name),join(root,name));
 }
 for(const name of ['reserve.json',...op.changes.map(c=>c.file)])copyFileSync(join(src,'stage',name),join(root,'stage',name));
 if(op.action==='send'){
  const {caseId,number,to,subject,body}=s.request.data;
  const src=bind(who,join(root,'stage',filename(who))).read(op.key);
  need(op.key===caseId+'/'+number&&src.subject==='件名　'+subject&&src.original.split('\n').slice(4).join('\n')===body,'recovery request mismatch');
  assert.deepEqual(op.changes.slice(1).map(c=>c.name),to);
 }
 const path=join(root,names.idx),base={id:pins.idx,version:reservation.version-1,path,sha256:sha(path)};
 const intent={action:op.action,id:expected};
 const check=prepare({root,who,url,pins,base,tree,remote:base,phase:'reserve',intent});
 need(check.after===reservation.sha256&&check.before===base.sha256,'stage not reserved');
 copyFileSync(reservation.path,join(root,'reserved',names.idx));
 const done=op.changes.slice(0,state.saved);
 for(const [i,c] of done.entries())copyFileSync(proofs[i].path,join(root,'fetched',c.file));
 return {root,base,intent,saved:state.saved,names:op.changes.map(c=>c.name)};
}
export function preflight(s){
 const {base,tree,pins,who,url,request}=s;
 live(base,pins.idx,base.version,names.idx,base.sha256);
 live(tree,pins.org,tree.version,names.org,tree.sha256);
 const ix=json(base.path),text=readFileSync(tree.path,'utf8');
 if(ix.operation?.action==='syncDirectory')return {status:'busy'};
 registry(ix,who,url,pins,text);
 need(tree.version>=Number(ix.org_version)&&(tree.version!==Number(ix.org_version)||hash(text)===ix.org_sha256),'tree version');
 const own=ix.departments.find(d=>d.name===who);
 need(own.library_file_id===s.ownerId,'owner registration');
 if(ix.operation){
  const op=ix.operation;
  operation(ix,op,op.owner,op.url,{action:op.action,id:op.id});
  need(ix.departments.some(d=>d.name===op.owner&&d.url===op.url),'unknown reservation');
  return {status:op.owner===who?'reconcile':'busy'};
 }
 if(ix.lanes)return {status:'lanes'};
 const {action,data}=request;
 need(['send','receive','receiveMany','record'].includes(action),'unsupported operation');
 if(action==='send')need(data.number===(ix.nextNumbers[data.caseId]??1),'recheck number and outbox');
 const participants=action==='send'?[who,...data.to]:[who];
 need(participants.length===new Set(participants).size&&!participants.includes('ThreadDeck')&&!participants.some(n=>taskOrigin.isAuxiliary(n)),'invalid participants');
 const targets=participants.map(name=>{
  const d=ix.departments.find(x=>x.name===name);
  need(d&&Number.isSafeInteger(d.version)&&hex(d.sha256),'unknown target');
  return {name,id:d.library_file_id,version:d.version};
 });
 if(!s.originals)return {status:'ready',targets};
 need(s.originals.length===targets.length,'missing target');
 for(const [i,t] of targets.entries()){
  const d=ix.departments.find(x=>x.name===t.name);
  live(s.originals[i],t.id,t.version,d.file,d.sha256);
  db(s.originals[i].path,t.name,d.sha256);
 }
 const root=mkdtempSync(join(dirname(base.path),'reservation-'));
 for(const r of [base,tree,...s.originals])copyFileSync(r.path,join(root,basename(r.path)));
 for(const dir of ['reserved','fetched'])mkdirSync(join(root,dir),{mode:0o700});
 const {operation:op}=stage(ix,root,who,url,request,join(root,'stage'),s.pending?'--handover-pending':s.confirmedUrl);
 return {status:'staged',root,id:op.id,requestHash:hash(JSON.stringify(request))};
}

// A coordinator may confirm only the index of an existing operation whose entire
// write set is already durable. No receipt, dispatch or ledger is regenerated.
export function watchStep(s,write=false){
 const {who,url,ownerId,pins,base,tree}=s;
 need(who==='開発統括','watch role');
 live(base,pins.idx,base.version,names.idx,base.sha256);
 live(tree,pins.org,tree.version,names.org,tree.sha256);
 const ix=json(base.path),op=ix.operation,own=ix.departments.find(d=>d.name===who);
 need(own?.url===url&&own.library_file_id===ownerId,'watch owner');
 const text=readFileSync(tree.path,'utf8');
 const key=op?hash(JSON.stringify([base.version,op.id])):null;
 if(op?.action==='syncDirectory'){
  need(!write,'use directory recovery');
  const state=directoryStep({...s,publish:false});
  if(state.status==='evidence')return state;
  const phase=state.phase==='confirmDirectory'?'directory_saved':'directory_pending';
  return {status:'observation',key,progress:tree.sha256,phase,owner:op.owner,action:op.action,
   operation:op.id,treeTarget:op.target,treeHash:op.after};
 }
 const exactTree=tree.version===Number(ix.org_version)&&tree.sha256===ix.org_sha256;
 if(!exactTree){
  need(!write,'directory drift');
  return {status:'observation',key:key??hash(JSON.stringify(['directory',ix.org_version,ix.org_sha256])),
   progress:tree.sha256,phase:'directory_drift',owner:'取締役会'};
 }
 registry(ix,who,url,pins,text);
 if(op){
  need(ix.departments.some(d=>d.name===op.owner&&d.url===op.url)&&!op.changes.some(c=>c.name==='ThreadDeck'||taskOrigin.isAuxiliary(c)),'unconfirmed owner or frozen target');
  operation(ix,op,op.owner,op.url,{action:op.action,id:op.id});
 }
 if(ix.lanes){
  need(!op&&!write,'lane read only');
  if(!s.proofs)return {status:'evidence',lanes:true,required:[...ix.departments.map(r=>r.library_file_id),...ix.lanes.counters.map(r=>r.id)]};
  const {pending,completed}=observe(ix,s.proofs);
  const oldest=pending[0];
  return {status:'observation',key:oldest?.id??null,progress:hash(JSON.stringify(oldest??[])),
   phase:oldest?'reserved':'clear',owner:oldest?.who??who,operation:oldest?.id,action:oldest?'send':undefined,
   completed,treeTarget:tree.version,treeHash:tree.sha256};
 }
 const changes=op?.changes??ix.departments.map(d=>({id:d.library_file_id,file:d.file,before:d.sha256,version:d.version,name:d.name}));
 if(!s.proofs)return {status:'evidence',required:changes.map(c=>c.id)};
 need(s.proofs.length===changes.length,'missing proofs');
 const states=changes.map((c,i)=>{
  const r=s.proofs[i];
  live(r,c.id,r.version,c.file,r.sha256);
  if(r.version===c.version&&r.sha256===c.before)return 'before';
  if(op&&r.version===c.version+1&&r.sha256===c.after){db(r.path,c.name,c.after);return 'after'}
  return 'mismatch';
 });
 const observations=s.proofs.map(r=>[r.id,r.version,r.sha256]);
 const progress=hash(JSON.stringify(observations));
 if(!op){
  need(!write,'no reservation');
  const drift=changes.filter((_,i)=>states[i]==='mismatch').map(c=>c.name);
  return {status:'observation',key:drift.length?hash(JSON.stringify(['drift',drift])):null,
   progress,phase:drift.length?'ledger_drift':'clear',owners:drift,owner:drift[0]??who,
   lastOperation:ix.lastOperation?.id,treeTarget:tree.version,treeHash:tree.sha256};
 }
 const first=states.indexOf('before'),invalid=states.includes('mismatch')||(first!==-1&&states.slice(first).includes('after'));
 const phase=invalid?'version_conflict':first===-1?'all_saved':first===0?'reserved':'partly_saved';
 const result={status:'observation',key,progress,phase,owner:op.owner,operation:op.id,action:op.action,
  nextOwner:changes[first]?.name};
 if(!write)return result;
 need(phase==='all_saved'&&s.expected?.key===key&&s.expected.progress===progress&&
  s.intent?.id===op.id&&s.intent.action===op.action&&s.phase==='confirmReservation','unproved completion');
 live(s.remote,base.id,base.version,names.idx,base.sha256);
 const dir=mkdtempSync(join(dirname(base.path),'reconcile-'));
 try{
  const versions=Object.create(null);
  for(const [i,c] of changes.entries()){
   copyFileSync(s.proofs[i].path,join(dir,c.file)); versions[c.name]=s.proofs[i];
  }
  const {index,missing}=reconcile(ix,dir,op.owner,op.url,op.id,versions);
  need(!missing.length&&index?.lastOperation?.id===op.id&&!index.operation,'not reconciled');
  const bytes=JSON.stringify(index)+'\n',path=join(mkdtempSync(join(dirname(base.path),'verified-')),names.idx);
  writeFileSync(path,bytes,{mode:0o400,flag:'wx'});
  return {request:{file:path,library_file_id:base.id,expected_current_version:base.version},
   before:base.sha256,after:hash(bytes),phase:s.phase,action:op.action};
 }finally{rmSync(dir,{recursive:true,force:true})}
}

export function watchReport(s){
 const {base,tree,pins,who,url,ownerId,ledger,event}=s,ix=json(base.path);
 live(base,pins.idx,base.version,names.idx,base.sha256);
 live(tree,pins.org,tree.version,names.org,tree.sha256);
 if(ix.operation)return {status:'busy'};
 registry(ix,who,url,pins,readFileSync(tree.path,'utf8'));
 const d=ix.departments.find(d=>d.name===who);
 need(who==='開発統括'&&d.library_file_id===ownerId,'report owner');
 if(ix.lanes)Object.assign(d,hydrate(ix,d,ledger).row);
 live(ledger,ownerId,d.version,d.file,d.sha256);db(ledger.path,who,d.sha256);
 need(Number.isSafeInteger(event.detectedAt)&&['verified','access_restored'].includes(event.closed),'invalid resolution');
 const token=hash(JSON.stringify([event.key,event.detectedAt])).slice(0,24);
 const text=event.closed==='verified'?'実ファイルと確定索引の版・内容、予約の解消を照合しました。':'原本の再取得と索引の整合を確認しました。停止中の業務の完了判定は担当部署で行ってください。';
 const to=[...new Set(['取締役会',...(event.owners??[event.owner])])].filter(n=>n!==who&&n!=='ThreadDeck'&&ix.departments.some(r=>r.name===n&&!taskOrigin.isAuxiliary(r)));
 const subject='共通台帳の点検結果 '+token;
 const body='開発統括です。'+text+' 照合番号 '+token+'。';
 const cx=new DatabaseSync(ledger.path,{readOnly:true});
 try{
  const found=cx.prepare("SELECT m.key,m.original,r.recipient FROM mail m JOIN route r USING(key) WHERE m.sender=? AND m.subject=? AND r.direction='out'").all(who,'件名　'+subject);
  if(found.length){
   need(new Set(found.map(r=>r.key)).size===1&&found.every(r=>r.original.split('\n').slice(4).join('\n')===body),'result conflict');
   assert.deepEqual(found.map(r=>r.recipient).sort(),[...to].sort());
   if(ix.senderMode){
    const record=cx.prepare('SELECT phase FROM sender_delivery WHERE key=?').get(found[0].key);
    if(record&&record.phase!=='confirmed')return {status:'reconcile'};
   }
   return {status:'verified'};
  }
 }finally{cx.close()}
 if(ix.senderMode)return {status:'ready',request:{action:'send',data:{caseId:'DEV-048',to,subject,body}}};
 return {status:'ready',request:{action:'send',data:{caseId:'DEV-048',number:ix.lanes?s.number:ix.nextNumbers['DEV-048']??1,to,subject,body}}};
}

// Only the authenticated host's verified readbacks are passed here, never
// a report or a user-supplied path. No re-delivery and no remote reads.
export function deliveryResult({who,url,pins,ownerId,request,result}){
 const {done,operation:id,versions,attempt,reservation}=result;
 need(result.status==='verified'&&request.action==='send'&&hex(id),'no verified send');
 live(done,pins.idx,reservation.version+1,names.idx,done.sha256);
 live(reservation,pins.idx,reservation.version,names.idx,reservation.sha256);
 const ix=json(done.path),locked=json(reservation.path),op=locked.operation;
 operation(locked,op,who,url,{action:'send',id});
 const {caseId,number,to,subject,body}=request.data,key=caseId+'/'+number;
 need(ix.lastOperation?.id===id&&ix.lastOperation.action==='send'&&ix.lastOperation.owner===who&&
   ix.lastOperation.key===key&&!ix.operation&&op.key===key&&op.changes[0].id===ownerId,'wrong completed send');
 assert.deepEqual(op.changes.map(c=>c.name),[who,...to]);
 const stamps=[];
 for(const c of op.changes){
  const d=ix.departments.find(x=>x.name===c.name),r=versions[c.name];
  need(d&&d.version===r.version&&d.library_file_id===r.id&&d.sha256===r.sha256&&
   r.id===c.id&&r.version===c.version+1&&r.sha256===c.after,'proof mismatch');
  if(c.name!==who)need(d.pendingKeys.includes(key),'missing route');
  stamps.push([c.name,r.version]);
 }
 const src=versions[who];
 live(src,ownerId,src.version,filename(who),src.sha256);
 const msg=bind(who,src.path).read(key);
 const expected=['案件 '+caseId+' ／ 便 '+String(number).padStart(2,'0')+' ／ 未処理','送信元　'+who,
  '宛先　'+to.join('、'),'件名　'+subject,body].join('\n');
 need(msg.sender===who&&msg.original===expected&&hash(expected)===msg.digest,'wrong original');
 // After any contention verify each readback again locally against its route.
 if(attempt>1)for(const name of to){
  const r=versions[name];live(r,r.id,r.version,filename(name),r.sha256);
  const cx=new DatabaseSync(r.path,{readOnly:true});
  try{need(cx.prepare('select original from inbox where key=? and recipient=? and digest=?').get(key,name,msg.digest)?.original===expected,'recheck required')}
  finally{cx.close()}
 }
 return {key,stamps,digest:msg.digest,original:msg.original,state:'delivered',rechecked:attempt>1};
}
export function prepare(s){
 if(s.phase==='confirmReservation')return watchStep(s,true);
 if(s.intent?.action==='syncDirectory')return directoryStep(s,true);
 const {root,who,url,pins,phase,intent,base,tree,remote,slot=0,versions,repair}=s;
 const treeText=readFileSync(tree.path,'utf8'),source=join(root,names.idx);
 live(tree,pins.org,tree.version,names.org,sha(join(root,names.org)));
 live(base,pins.idx,base.version,names.idx,sha(source));
 const ix=json(source);
 need(typeof root==='string'&&resolve(root)===root,'absolute private directory');
 const proposal=s.handover?checkHandover(s,ix,treeText):null;
 registry(proposal&&phase!=='tree'?proposal.index:ix,who,url,pins,treeText);
 need(tree.version>=Number(ix.org_version)&&(tree.version!==Number(ix.org_version)||hash(treeText)===ix.org_sha256),'tree version');
 let id=pins.idx,version=base.version,file=names.idx,before=sha(source),bytes;
 const encode=obj=>Buffer.from(JSON.stringify(obj)+'\n');
 if(phase==='tree'){
  need(who==='取締役会'&&!ix.operation&&intent.action==='tree','tree writer');
  id=pins.org;version=tree.version;file=names.org;before=hash(treeText);
  const next=proposal?proposal.tree:render(treeText,ix);
  if(!proposal)need(split(next).base.trimEnd()===split(treeText).base.trimEnd(),'roster requires separate approval');
  bytes=Buffer.from(next);
 }else if(phase==='reserve'){
  need(!ix.operation,'busy index');
  const candidate=json(join(root,'stage','reserve.json'));
  const {operation:op,...rest}=candidate;
  let expected=proposal?proposal.index:ix;
  if(s.sync){
   expected=syncAppendix(ix,readFileSync(s.sync.old,'utf8'),treeText,tree.version,s.sync.digest,who);
  }
  if(repair)expected=receiptProjection(expected,who,repair.oldDir,repair.actual,repair.owner);
  assert.deepEqual(rest,expected);
  operation(expected,op,who,url,intent);
  for(const c of op.changes){
   const src=join(root,c.file),dst=join(root,'stage',c.file);
   db(src,c.name,c.before);db(dst,c.name,c.after);
   if(c.name!==who)delivery(join(root,'stage',filename(who)),who,op.key,c.name,src,dst);
  }
  bytes=encode(candidate);
 }else{
  const reserved=join(root,'reserved',file);
  live(s.reservation,id,base.version+1,file,sha(reserved));
  const current=json(reserved),op=current.operation;
  registry(current,who,url,pins,treeText);
  if(proposal){
   const {operation:ignored,...rest}=current;
   assert.deepEqual(rest,proposal.index);
  }
  operation(current,op,who,url,intent);
  version++;before=sha(reserved);
  if(phase==='cancel'){
   // An untouched reservation can be released by its owner only. In particular
   // a partially saved outbox must be reconciled, never rolled back implicitly.
   const {operation:ignored,...rest}=current;
   assert.deepEqual(rest,ix);
   for(const c of op.changes){
    const r=versions[c.name];
    live(r,c.id,c.version,c.file,c.before);db(r.path,c.name,c.before);
   }
   bytes=encode(rest);
  }else if(phase==='ledger'){
   const c=op.changes[slot];
   need(c&&Number.isInteger(slot)&&slot>=0,'invalid slot');
   ({id,version,file,before}=c);
   live(remote,id,version,file,before);
   const path=join(root,'stage',file);
   db(remote.path,c.name,before);db(path,c.name,c.after);
   for(const entry of op.changes.slice(0,slot)){
    const r=versions[entry.name];
    live(r,entry.id,entry.version+1,entry.file,entry.after);
    db(r.path,entry.name,entry.after);
   }
   if(slot)delivery(versions[who].path,who,op.key,c.name,remote.path,path);
   bytes=readFileSync(path);
   need(hash(bytes)===c.after,'ledger replaced');
  }else if(phase==='finish'){
   for(const c of op.changes){
    live(versions[c.name],c.id,c.version+1,c.file,c.after);
    db(join(root,'fetched',c.file),c.name,c.after);
   }
   const result=reconcile(current,join(root,'fetched'),who,url,intent.id,versions);
   need(result.index&&!result.missing.length,'incomplete operation');
   bytes=encode(result.index);
  }else throw Error('unsupported save');
 }
 live(remote,id,version,file,before);
 const after=hash(bytes);
 need(after!==before,'empty write');
 const path=join(mkdtempSync(join(root,'verified-')),file);
 writeFileSync(path,bytes,{mode:0o400,flag:'wx'});
 need(sha(path)===after,'snapshot changed');
 return {request:{file:path,library_file_id:id,expected_current_version:version},before,after,phase,action:intent.action};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  if(process.argv[2]==='--delivery'){
   const s=JSON.parse(readFileSync(0,'utf8')),value=deliveryResult(s);
   const file=join(mkdtempSync(join(s.result.root,'delivery-')),'receipt.json');
   writeFileSync(file,JSON.stringify(value),{mode:0o600,flag:'wx'});
   console.log(JSON.stringify(file));process.exit(0);
  }
  const run=process.argv[2]==='--recover'?recoverOwn:process.argv[2]==='--queue'?queueState:process.argv[2]==='--watch-report'?watchReport:process.argv[2]==='--watch'?watchStep:process.argv[2]==='--directory'?directoryStep:process.argv[2]==='--preflight'?preflight:prepare;
  console.log(JSON.stringify(run(JSON.parse(readFileSync(0,'utf8')))));
 }
 catch(e){console.error(e.code||e.message.split('\n')[0]);process.exitCode=1}
}
