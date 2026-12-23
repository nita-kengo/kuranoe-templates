// DEV-048. Node 24 or tested Node 22.12+ with node:sqlite. All paths refer to a private, single-author working copy.
// Callers MUST bind the department from the authenticated context, never a letter.
// Neither delivery nor import invokes a task, changes deployment or sends notifications.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {mkdirSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {aliases,buildIndex,overview} from './thread-inbox.mjs';
import {parseKey} from './sender-id.mjs';
import origin from './task-origin.cjs';
import recordInput from './record-input.cjs';
// Historical evidence remains readable. Only principal departments may act.
export const auxiliaryOffice=(d,registry)=>origin.isAuxiliary(d.name,d.url,d,registry);
export function requireOffice(name,url,metadata,registry){
 assert(!origin.isAuxiliary(name,url,metadata,registry),'自動生成スレは設置元の正規部署で扱ってください');
}
export const hash=s=>createHash('sha256').update(s).digest('hex');
const json=p=>JSON.parse(readFileSync(p,'utf8'));
const stamp=()=>new Date(Date.now()+32400000).toISOString().slice(0,19)+'+09:00';
const schema=`
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS identity (id TEXT PRIMARY KEY, owner TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS jobs (
 job TEXT PRIMARY KEY, state TEXT NOT NULL, decision TEXT, next_step TEXT,
 assignee TEXT, hold_reason TEXT, resume_when TEXT, artifact TEXT, updated TEXT);
CREATE TABLE IF NOT EXISTS journal (
 event TEXT PRIMARY KEY, job TEXT NOT NULL, kind TEXT NOT NULL, original TEXT NOT NULL,
 source TEXT NOT NULL, recorded TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mail (
 key TEXT PRIMARY KEY, job TEXT NOT NULL, seq INTEGER NOT NULL, sender TEXT NOT NULL,
 subject TEXT NOT NULL, original TEXT NOT NULL, digest TEXT NOT NULL, source TEXT NOT NULL,
 UNIQUE(job,seq));
CREATE TABLE IF NOT EXISTS route (
 key TEXT REFERENCES mail, recipient TEXT NOT NULL, direction TEXT CHECK(direction IN ('in','out')),
 PRIMARY KEY(key,recipient,direction));
CREATE TABLE IF NOT EXISTS receipts (
 key TEXT REFERENCES mail, recipient TEXT NOT NULL, event TEXT REFERENCES journal, month TEXT NOT NULL,
 PRIMARY KEY(key,recipient,event));
CREATE TABLE IF NOT EXISTS edges (
 key TEXT REFERENCES mail, parent TEXT, basis TEXT, PRIMARY KEY(key,parent,basis));
CREATE TABLE IF NOT EXISTS checkpoints (source TEXT PRIMARY KEY, digest TEXT NOT NULL, entries INTEGER, month TEXT);
CREATE VIEW IF NOT EXISTS inbox AS
 SELECT m.*,r.recipient FROM route r JOIN mail m USING(key) WHERE direction='in'
 AND NOT EXISTS(SELECT 1 FROM receipts a WHERE a.key=r.key AND a.recipient=r.recipient);
CREATE VIEW IF NOT EXISTS history AS
 SELECT m.*,r.recipient,a.month,j.original AS receipt,j.event FROM route r JOIN mail m USING(key)
 JOIN receipts a ON a.key=r.key AND a.recipient=r.recipient JOIN journal j ON j.event=a.event WHERE direction='in';
CREATE VIEW IF NOT EXISTS sent AS
 SELECT m.*,r.recipient FROM route r JOIN mail m USING(key) WHERE direction='out';
CREATE INDEX IF NOT EXISTS journal_job ON journal(job);
CREATE INDEX IF NOT EXISTS monthly ON receipts(month);
`;
function requireRecordFields(records){
 const error=recordInput.check(records,{nonempty:true});
 if(error)throw Error('記録入力不備 '+error.errors.map(e=>e.index+':'+e.field+':'+e.code).join(','));
}
// Statements are bound to one connection. Do not cache rows or authority.
const prepared=new WeakMap();
export function statement(db,sql){
 let queries=prepared.get(db);
 if(!queries){queries=new Map();prepared.set(db,queries)}
 let stmt=queries.get(sql);
 if(!stmt){stmt=db.prepare(sql);queries.set(sql,stmt)}
 return stmt;
}
const rows=(db,q,...p)=>statement(db,q).all(...p);
const one=(db,q,...p)=>statement(db,q).get(...p);
const run=(db,q,...p)=>statement(db,q).run(...p);
const open=(p,owner,create=false,readOnly=false)=>{
 if(!readOnly)requireOffice(owner);
 if(!create)assert(existsSync(p),'missing ledger');
 const fresh=create&&!existsSync(p);
 const db=new DatabaseSync(p,{readOnly});
 try{
 db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF;');
 if(create){db.exec(schema);run(db,'INSERT OR IGNORE INTO identity VALUES(?,?)',hash(owner).slice(0,16),owner);if(fresh)recordInput.installGuards(db)}
 assert.deepEqual(rows(db,'SELECT id,owner FROM identity').map(x=>[x.id,x.owner]),[[hash(owner).slice(0,16),owner]],'owner mismatch');
 return db;
 }catch(e){db.close();throw e}
};
function tx(db,f){
 db.exec('BEGIN IMMEDIATE');
 try{const v=f();db.exec('COMMIT');return v}
 catch(e){db.exec('ROLLBACK');throw e}
}
export const filename=owner=>'Kuranoe-Work-'+hash(owner).slice(0,16)+'.sqlite';
export function init(path,owner,source){
 requireOffice(owner,source?.conversationUrl??source?.url,source);
 assert(owner?.trim() && !existsSync(path));open(path,owner,true).close();
}
function letter(db,l,dir,to){
 const original=l.lines.join('\n'),digest=hash(original);
 run(db,'INSERT OR IGNORE INTO mail VALUES(?,?,?,?,?,?,?,?)',l.key,l.caseId,l.number,l.sender,
 l.lines.find(s=>/^件名[　：:\s]/.test(s))||'',original,digest,l.source);
 const prev=one(db,'SELECT * FROM mail WHERE key=?',l.key);
 assert(prev && prev.original===original && prev.sender===l.sender,'conflicting letter '+l.key);
 run(db,'INSERT OR IGNORE INTO route VALUES(?,?,?)',l.key,to,dir);
 for(const [key,basis] of l.parents||[])run(db,'INSERT OR IGNORE INTO edges VALUES(?,?,?)',l.key,key,basis);
}
function job(db,k,owner){
 run(db,'INSERT OR IGNORE INTO jobs(job,state,assignee) VALUES(?,?,?)',k,
 owner==='ThreadDeck'?'凍結':'状態未確認',owner);
}
function note(db,id,k,kind,raw,src,when){
 run(db,'INSERT OR IGNORE INTO journal VALUES(?,?,?,?,?,?)',id,k,kind,raw,src,when);
 let v=one(db,'SELECT * FROM journal WHERE event=?',id);
 assert(v.job===k && v.kind===kind && v.original===raw,'event conflict');
}
function verifyMailKey(m){
 const {job,code,number}=parseKey(m.key);
 assert(job===m.job&&number===m.seq,'mail key mismatch');
 if(code===null)return;
 const [head,from,to,subject]=m.original.split('\n',4);
 assert(m.source==='direct'&&job!=='DEV-033'&&head==='案件 '+job+' ／ 便 '+code+number+' ／ 未処理'&&
  from==='送信元　'+m.sender&&subject===m.subject&&to.startsWith('宛先　')&&
  (!m.recipient||to.slice(3).split('、').includes(m.recipient)),'sender envelope mismatch');
}
function verify(db){
 assert.equal(one(db,'PRAGMA integrity_check').integrity_check,'ok');
 assert.equal(rows(db,'PRAGMA foreign_key_check').length,0);
 for(const r of rows(db,'SELECT * FROM mail')){assert.equal(hash(r.original),r.digest);verifyMailKey(r)}
}
// Retirement closes the route only. The signed ledger, receipts and original
// jobs are historical evidence, never acknowledgements by another owner.
export const retiredOffice=name=>name==='ThreadDeck';
export function inspect(path,owner,month){
 requireOffice(owner);
 const result=inspectArchive(path,owner,month);
 if(!retiredOffice(owner))return result;
 return {...result,pending:[],jobs:[],retired:true,closed:result.pending.map(({key})=>({
  key,recipient:owner,reason:'部門廃止により処理済み',date:'2026-12-15'
 }))};
}
// Raw counts are required for cross-ledger audits and restoring old backups.
export function inspectArchive(path,owner,month){
 return scanArchive(path,owner,month);
}
// The summary projection reads the exact transaction that passed verification.
export function scanArchive(path,owner,month,project){
 const db=open(path,owner,false,true);
 try{
  db.exec('PRAGMA query_only=ON; BEGIN');
  verify(db);
  const pending=rows(db,project?
   'SELECT key,sender,subject,original FROM inbox ORDER BY (SELECT m.rowid FROM mail m WHERE m.key=inbox.key)':
   'SELECT key,sender,subject FROM inbox ORDER BY (SELECT m.rowid FROM mail m WHERE m.key=inbox.key)');
  const result={owner,pending,jobs:rows(db,'SELECT * FROM jobs WHERE state<>?', '完了'),
   history:month?rows(db,'SELECT * FROM history WHERE month=?',month):undefined};
  return project?project(db,result):result;
 }
 finally{db.close()}
}
// Bind operator once. Sender can append only the sender's exact envelope to the receiving copy.
// Cross-file and cross-host retries use the immutable outbox as the replay point.
function accept(db,owner,key,summary,expectedDigest,now){
 const msg=one(db,'SELECT * FROM mail JOIN route USING(key) WHERE key=? AND recipient=? AND direction=?',key,owner,'in');
 assert(msg&&msg.digest===expectedDigest&&hash(msg.original)===expectedDigest,'wrong owner or stale letter');
 verifyMailKey(msg);
 if(one(db,'SELECT key FROM receipts WHERE key=? AND recipient=?',key,owner))return false;
 const id='ack:'+key;
 job(db,msg.job,owner);note(db,id,msg.job,'受領',summary,'owner',now);
 run(db,'INSERT INTO receipts VALUES(?,?,?,?)',key,owner,id,now.slice(0,7));
 assert(one(db,'SELECT receipt FROM history WHERE key=?',key).receipt===summary);
 return true;
}
export const jobVersion=row=>row?hash(JSON.stringify(row)):null;
// Project only the latest committed owner job event. This is an owner
// note, not evidence of external truth or permission to take action.
// No parallel note table, write, scan of other departments, or old-note fallback.
export function ownerMemory(db,owner,key,now=Date.now()){
 if(typeof key!=='string'||!key.trim()||key.length>96||
    one(db,'SELECT owner FROM identity WHERE id=?',hash(owner).slice(0,16))?.owner!==owner)return null;
 const job=one(db,'SELECT * FROM jobs WHERE job=? AND assignee=?',key,owner);
 if(!job||!['進行中','保留','確認待ち','本人判断待ち'].includes(job.state))return null;
 const item=one(db,"SELECT event,kind,original,recorded FROM journal WHERE job=? AND source='owner' AND event LIKE 'job:%' ORDER BY rowid DESC LIMIT 1",key);
 if(!item||item.recorded!==job.updated)return null;
 const tagged=['AWB備忘','AWB調査'].includes(item.kind);
 const recorded=Date.parse(item.recorded),limit=(item.kind==='AWB調査'?1:30)*86400000;
 if(!Number.isSafeInteger(now)||!Number.isFinite(recorded)||now<recorded||now-recorded>=limit)return null;
 const r=JSON.parse(item.original);
 const fields=[job.state,job.decision,job.next_step,job.assignee,job.hold_reason,job.resume_when,job.artifact];
 if(JSON.stringify(r.fields)!==JSON.stringify(fields)||typeof r.text!=='string'||!r.text.trim())return null;
 const text=[...r.text],reference=typeof job.artifact==='string'&&job.artifact.trim()&&[...job.artifact].length<=160?job.artifact:null;
 if(tagged&&(text.length>240||!reference))return null;
 // A normal, sealed owner record is already a checkpoint. No additional
 // save or source read. A bounded excerpt is historical, never a new result.
 return {kind:tagged?item.kind:'AWB復旧点',body:text.slice(0,240).join(''),reference,
  ...(!tagged?{truncated:text.length>240,checkpoint:true}:{}),recorded:item.recorded,job:key,
  version:jobVersion(job),event:item.event,trust:'owner_record_only',advisory:true};
}
export function frozenEnded(db,key){
 return !!one(db,"SELECT event FROM journal WHERE job=? AND kind='凍結終了' AND source='owner' LIMIT 1",key);
}
function recordJob(db,owner,data,now){
 const {event,job:k,kind,text,state,decision,next,assignee,hold,resume,artifact}=data;
 const prior=one(db,'SELECT * FROM jobs WHERE job=?',k);
 const closure=recordInput.frozenClosure(prior,data,owner);
 if(frozenEnded(db,k))assert(state==='完了'&&kind!=='凍結終了','frozen closure is final');
 if(kind==='凍結終了')assert(closure&&data.expected===jobVersion(prior),'invalid frozen closure');
 if(['凍結','本人判断待ち'].includes(prior?.state))assert(closure||state===prior.state,'protected job');
 assert(event && k && kind && text && state && owner!=='ThreadDeck');
 assert(['進行中','完了','保留','本人判断待ち','未着手','凍結','確認待ち'].includes(state));
 if(assignee)requireOffice(assignee);
 const fields=[state,decision,next,assignee||owner,hold,resume,artifact].map(x=>x??null);
 if(['保留','本人判断待ち','確認待ち'].includes(state))assert(hold && resume);
 const id='job:'+event,raw=JSON.stringify({text,fields});
 if(one(db,'SELECT event FROM journal WHERE event=?',id)){note(db,id,k,kind,raw,'owner',now);return false}
 job(db,k,owner);note(db,id,k,kind,raw,'owner',now);
 run(db,'UPDATE jobs SET state=?,decision=?,next_step=?,assignee=?,hold_reason=?,resume_when=?,artifact=?,updated=? WHERE job=?',...fields,now,k);return true;
}
// Only an addressed, typed notice qualifies. Mentions in ordinary mail never qualify.
// Issuance belongs to the newly appointed conversation, even before
// publication. The first draft is regenerated from the confirmed facts.
export function appointmentDraft({name,parent,url,id,sha256,appointment}){
 requireOffice(name,url,appointment);requireOffice(parent);
 const {role,project}=appointment;
 const line=s=>typeof s==='string'&&s&&s===s.trim()&&!/[\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(s);
 assert([name,parent,role].every(line)&&!/[、,，\[\]()（）]/u.test(name.replace(/（[^（）]*）/gu,''))&&!/[\[\]]/.test(name));
 assert(!['__proto__','prototype','constructor','ThreadDeck',parent,'取締役会','開発統括'].includes(name));
 assert(/^libfile_[a-zA-Z0-9_-]+$/.test(id)&&/^[a-f0-9]{64}$/.test(sha256)&&/^g-p-[0-9a-f]{32}$/.test(project)&&directLink.test(url));
 return {caseId:'DEV-033',to:['取締役会'],subject:'新設届　'+name,
  body:['正式名　'+name,'上位部署　'+parent,'担当範囲　'+role,'現行直通URL　'+url,
   '所属プロジェクト　'+project,'所有台帳　'+id,'初期版　0','初期ハッシュ　'+sha256].join('\n')};
}
// Only typed directory records can claim a new office. A discussion that
// quotes an automatic thread's name remains ordinary department mail.
function auxiliaryNotice(subject,lines,registry){
 const match=/^(?:通常交代届|交代届|着任届|新設届|新設着任届|後継URL補足)(?:　(.+))?$/u.exec(subject);
 if(!match)return false;
 return origin.isAuxiliary(match[1])||lines.some(line=>{
  const title=/^(?:正式名|上位部署|後継スレ)　(.+)$/u.exec(line)?.[1];
  const url=/^(?:現行直通URL|後継直通URL)　(.+)$/u.exec(line)?.[1];
  return (title||url)&&origin.isAuxiliary(title,url,undefined,registry);
 });
}
export function directoryNotice({original,key,sender}){
 if(origin.isAuxiliary(sender))return false;
 const [id,src,to,subject,...body]=original.split('\n');
 const [job,n]=key.split('/');
 if(auxiliaryNotice(subject?.slice(3),body))return false;
 if(!/^[1-9]\d*$/.test(n)||sender==='取締役会'||sender==='ThreadDeck'||src!=='送信元　'+sender||to!=='宛先　取締役会'||
    id!=='案件 '+job+' ／ 便 '+n.padStart(2,'0')+' ／ 未処理')return false;
 if(/^件名　(?:通常交代届|交代届|着任届|新設届|新設着任届)(?:　\S.*)?$/u.test(subject))return true;
 if(job==='DEV-033'&&/^件名　後継URL補足　DEV-033\/[1-9]\d*$/.test(subject))return true;
 return sender==='開発統括'&&body.some(l=>/^新設照合　[^　]+　[^　]+　[A-Z0-9-]+\/\d+　/.test(l));
}
function acceptMany(db,owner,items,now,directoryOnly=false){
 assert(owner!=='ThreadDeck'&&Array.isArray(items)&&items.length>0);
 if(directoryOnly)assert.equal(owner,'取締役会');
 const pending=directoryOnly?rows(db,'SELECT m.key,m.sender,m.original FROM inbox i JOIN mail m USING(key) WHERE i.recipient=? ORDER BY m.rowid',owner).filter(directoryNotice):
  rows(db,'SELECT key FROM inbox ORDER BY (SELECT m.rowid FROM mail m WHERE m.key=inbox.key) LIMIT ?',items.length);
 assert.deepEqual(items.map(x=>x.key),pending.map(x=>x.key),'stale or unordered batch');
 for(const x of items){
 assert.deepEqual(Object.keys(x).sort(),['digest','key','summary']);
 assert(typeof x.summary==='string'&&x.summary.trim());
 assert(accept(db,owner,x.key,x.summary,x.digest,now),'already received');
 }
 return items.map(x=>x.key);
}
// Human-confirmed titles identify one succession even while its new URL is unknown.
const linkField='後継直通URL　',supplement='後継URL補足　';
const directLink=/^https:\/\/chatgpt\.com\/c\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function handoverClaim(body){
 const lines=body.split('\n').filter(l=>l.startsWith(linkField));
 if(!lines.length)return null; // Historical and unresolved declarations.
 const url=lines[0].slice(linkField.length);
 assert(lines.length===1&&directLink.test(url),'invalid successor link');
 return url;
}
export const bareTitle=t=>t.replace(/^[○◯〇●◎❍■□◆◇★☆]+/u,'');
const continuity='本人指定に基づき、同じ担当・責任範囲・宛名・既存台帳を継承します。';
export function inlineHandover(body,previous,from,successor){
 const all=[...body.matchAll(/「([^「」\n]+)」（旧URL ([^）\s]+)）から「([^「」\n]+)」へ/g)];
 return all.length===1&&body.split('（旧URL').length===2&&all[0][2]===from&&
  bareTitle(all[0][1])===bareTitle(previous)&&all[0][3]===successor;
}
export function newDeclaration(body){
 const lines=body.split('\n');
 if(lines.length!==3||lines[1]!==continuity||!lines[0].startsWith('後継スレ　')||!lines[2].startsWith(linkField))return null;
 const title=lines[0].slice('後継スレ　'.length),url=handoverClaim(body);
 assert(title&&title===title.trim()&&url,'invalid declaration');
 return {title,url};
}
export function handoverRequest({owner,number,from,previous,successor,link,parent,legacy=false,appointed=false}){
 requireOffice(owner,from);requireOffice(successor,link?.url,link);
 assert((Object.hasOwn(aliases,owner)||appointed===true)&&owner!=='ThreadDeck'&&Number.isSafeInteger(number)&&number>0);
 if(link?.status==='matched'&&!legacy&&parent===undefined){
  assert(directLink.test(link.url)&&link.url!==from&&typeof successor==='string'&&successor.trim()===successor&&
   bareTitle(successor)&&!/[\r\n]/.test(successor),'invalid successor');
  return {action:'send',data:{caseId:'DEV-033',number,to:[owner==='取締役会'?'開発統括':'取締役会'],
   subject:'通常交代届　'+successor,body:['後継スレ　'+successor,continuity,linkField+link.url].join('\n')}};
 }
 assert(/^https:\/\/chatgpt\.com\/c\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(from));
 for(const title of [previous,successor])assert(typeof title==='string'&&title.trim()===title&&title&&!/[\r\n]/.test(title));
 assert(previous!==successor);
 const to=[owner==='取締役会'?'開発統括':'取締役会'];
 const parts=['旧スレ　'+previous,'登録済み旧URL　'+from,'後継スレ　'+successor,continuity];
 if(link){
  assert(link.status==='matched'&&typeof link.url==='string'&&directLink.test(link.url)&&link.url!==from||
    link.status==='pending'&&link.url===null,'invalid link status');
  parts.push(link.url?linkField+link.url:'後継URL確認中　届出先で会話一覧を照合してください。');
 }
 if(parent!==undefined){
  assert(/^DEV-033\/[1-9]\d*$/.test(parent)&&Number(parent.slice(8))<number&&link?.url,'invalid supplement');
  return {action:'send',data:{caseId:'DEV-033',number,to,parents:[parent],subject:supplement+parent,
   body:['元の交代届　'+parent,'後継スレ　'+successor,linkField+link.url].join('\n')}};
 }
 return {action:'send',data:{caseId:'DEV-033',number,to,subject:'通常交代届　'+successor,body:parts.join('\n')}};
}
export function bind(owner,path,verifiedNames=[],source) {
 const authorized=()=>requireOffice(owner,source?.conversationUrl??source?.url,source);
 const known=n=>Object.hasOwn(aliases,n)||verifiedNames.includes(n);
 const me=(f,ro=false)=>{if(!ro)authorized();const db=open(path,owner,false,ro);try{return ro?f(db):tx(db,()=>f(db))}finally{db.close()}};
 return Object.freeze({
  read:key=>me(db=>one(db,'SELECT * FROM mail WHERE key=?',key),true),
  record(data){requireRecordFields([data]);return me(db=>{recordInput.installGuards(db);return recordJob(db,owner,data,stamp())})},
  receive(key,summary,expectedDigest){
   assert(owner!=='ThreadDeck'&&summary?.trim()&&expectedDigest);
   return me(db=>accept(db,owner,key,summary,expectedDigest,stamp()));
  },
  receiveMany(items,directoryOnly=false){return me(db=>acceptMany(db,owner,items,stamp(),directoryOnly))},
  batch(items,records){
   assert(owner!=='ThreadDeck'&&Array.isArray(items)&&Array.isArray(records)&&records.length);
   assert(new Set(records.map(r=>r.job)).size===records.length,'one decision per job');
   requireRecordFields(records);
   return me(db=>{
    recordInput.installGuards(db);
    for(const r of records){
     const prior=one(db,'SELECT * FROM jobs WHERE job=?',r.job);
     assert.equal(r.expected,jobVersion(prior),'stale job decision');
     if(['凍結','本人判断待ち'].includes(prior?.state))assert(r.state===prior.state||recordInput.frozenClosure(prior,r,owner),'protected job');
    }
    const now=stamp(),keys=items.length?acceptMany(db,owner,items,now):[];
    for(const r of records)assert(recordJob(db,owner,r,now),'already recorded');
    return keys;
   });
  },
  send({caseId,number,to,subject,body,parents=[]}){
   assert(known(owner)&&owner!=='ThreadDeck'&&/^[A-Z][A-Z0-9-]*-\d+$/.test(caseId)&&Number.isSafeInteger(number)&&number>0);
   assert(Array.isArray(to)&&to.length>0&&to.every(n=>n&&n===n.trim()&&!/[\n\r、,，]/.test(n)));
   assert(subject?.trim()&&!/[\n\r]/.test(subject)&&body?.trim()&&!/^(案件\s|送信元\s|宛先\s|過去ログ参照 )/m.test(body));
   const dest=[...new Set(to)],key=caseId+'/'+number;
   for(const name of dest)requireOffice(name);
   assert(!auxiliaryNotice(subject,body.split('\n'),source?.taskRegistry),'自動生成スレは着任・交代対象外');
   assert(!dest.some(retiredOffice),'ThreadDeck は廃止済み');
   assert(dest.every(t=>known(t)),'unknown recipient');
   const lines=['案件 '+caseId+' ／ 便 '+String(number).padStart(2,'0')+' ／ 未処理','送信元　'+owner,'宛先　'+dest.join('、'),'件名　'+subject,...body.split('\n')];
   assert(parents.every(p=>p.startsWith(caseId+'/')&&Number(p.split('/')[1])<number&&Number(p.split('/')[1])>0));
   return me(db=>{
    if(subject.startsWith(supplement)){
     const parent=subject.slice(supplement.length);
     assert(caseId==='DEV-033'&&/^DEV-033\/[1-9]\d*$/.test(parent));
     assert.deepEqual(to,[owner==='取締役会'?'開発統括':'取締役会']);
     assert.deepEqual(parents,[parent]);
     const prior=one(db,"select * from sent where job='DEV-033' and sender=? and recipient=? and subject like '件名　通常交代届　%' order by seq desc limit 1",owner,to[0]);
     assert(prior?.key===parent&&hash(prior.original)===prior.digest&&!handoverClaim(prior.original),'wrong or reported declaration');
     const title=prior.subject.slice('件名　通常交代届　'.length),url=handoverClaim(body);
     requireOffice(title,url);
     assert(url&&!prior.original.includes(url)&&body===['元の交代届　'+parent,'後継スレ　'+title,linkField+url].join('\n'),'wrong supplement');
     const old=one(db,"select key from sent where job='DEV-033' and sender=? and subject=?",owner,'件名　'+subject);
     assert(!old||old.key===key,'supplement already sent');
    }
    if(subject.startsWith('通常交代届　')){
     const url=handoverClaim(body);
     if(url)assert(!body.includes('登録済み旧URL　'+url)&&!body.includes('後継URL確認中　'),'conflicting successor');
     assert(caseId==='DEV-033'&&subject.slice('通常交代届　'.length).trim(),'successor title required');
     assert.deepEqual(to,[owner==='取締役会'?'開発統括':'取締役会'],'single handover destination');
     const successor=subject.slice('通常交代届　'.length);
     requireOffice(successor,url);
     const previous=one(db,`select key from sent where sender=? and job='DEV-033' and
      (subject=? or (instr(subject,'交代届')>0 and (instr(original,?)>0 or instr(original,?)>0))) limit 1`,
      owner,'件名　'+subject,'「'+successor+'」へ交代','\n後継スレ　'+successor+'\n');
     assert(!previous||previous.key===key,'handover already sent: '+previous?.key);
    }
    assert(![caseId,...parents].some(k=>frozenEnded(db,k)),'frozen closure prevents new send');
    job(db,caseId,owner);
    for(const t of dest)letter(db,{key,caseId,number,sender:owner,source:'direct',lines,parents:parents.map(k=>[k,'明示'])},'out',t);
    return key;
   })
  },
  deliver(key,to,destination){
   authorized();requireOffice(to);
   assert(!retiredOffice(to),'ThreadDeck は廃止済み・再配信不可');
   const msg=me(db=>{
    const m=one(db,'SELECT * FROM sent WHERE key=? AND recipient=? AND sender=?',key,to,owner);
    assert(m && m.source==='direct' && owner!=='ThreadDeck','no live outgoing route');
    return {...m,parents:rows(db,'SELECT * FROM edges WHERE key=?',key).map(r=>[r.parent,r.basis])}
   },true);
   const target=open(destination,to);
   try{return tx(target,()=>{
    assert(hash(msg.original)===msg.digest);
    letter(target,{...msg,number:msg.seq,caseId:msg.job,lines:msg.original.split('\n')},'in',to);
    return msg.digest;
   })}finally{target.close()}
  }
 })
}

function readerOf(r,idx) {
 const s=r.status.match(/^(.+?)受領/);
 if(!s && r.caseId==='DEV-001' && r.number===1 && r.status==='受領・専用スレの処理完了' &&
 idx.receipts.get('DEV-001/1')?.has('WalkHeading'))return 'WalkHeading';
 if(!s)return null;
 const name=idx.normalize(s[1].replace(/で$/,''));
 if(name==='専用スレ'&&['DEV-016/9','DEV-022/13','DEV-022/24'].includes(r.caseId+'/'+r.number))return idx.normalize('BoxNote');
 return name;
}
export function prepare(snapshot,organization,groups=aliases){
 const {paragraphs,tabId,created,modified,documentId}=snapshot;
 assert(tabId && documentId && snapshot.revisionId);
 const month=t=>new Date(Date.parse(t)+32400000).toISOString().slice(0,7);
 // Without explicit historical timestamps, infer a month only within a single calendar month.
 const period=month(modified);
 const monthOf=i=>{
  if(period===month(created))return period;
  const q=snapshot.boundaries?.find(b=>b.through>=i);
  assert(q&&/^\d{4}-(0[1-9]|1[0-2])$/.test(q.month)&&q.month>=month(created)&&q.month<=period,'月を跨ぐ原本には月別の版境界が必要');
  return q.month;
 };
 const doc={...snapshot,paragraphs:paragraphs.map((text,i)=>({text,startIndex:i,endIndex:i+1,tabId}))};
 const idx=buildIndex(doc,groups),report=overview(idx,organization);
 const unresolved=report.review.slice(),byKey=new Map(),owners=new Map(),extras=[];
 for(const r of report.rows)owners.set(r.name,{name:r.name,url:r.url,incoming:[],out:[],events:[],pending:r.keys});
 const source=hash(documentId+'|'+tabId),seen=new Set();
 const bodyStart=idx.records[0]?.start;
 if(!bodyStart || paragraphs.some(s=>s.startsWith('過去ログ参照 ')))unresolved.push('別タブ履歴を確認');
 if(paragraphs.slice(bodyStart).join('\n')!==idx.records.flatMap(r=>r.lines).join('\n'))unresolved.push('本文未収録');
 for(const l of idx.letters){
  let sender=idx.normalize((l.lines.find(t=>/^送信元[\s：:]/.test(t))||'').replace(/^送信元[\s：:]+/,''));
  if(l.key==='DEV-001/1'&&sender==='受信箱を準備した開発スレ'&&
   idx.letters.some(m=>m.key==='DEV-001/2' && m.to.length===1 && m.to[0]==='開発統括' && m.lines.includes('件名　Re: 送り状の往復テスト（便01受領）'))&&
   l.lines.some(s=>s.includes('便02として総合スレ宛て')))sender='開発統括';
  if(l.key==='DEV-027/31'&&sender==='システム管理部門(本人依頼の転送)')sender='システム管理部門';
  if(!owners.has(sender)||!l.to.length||l.to.some(t=>!owners.has(t))||byKey.has(l.key)){
   unresolved.push(l.key+' 送受信先または重複を確認');extras.push(l.lines);continue;
  }
  // A reference is NOT automatically a reply. Preserve the source and distinguish explicit references.
  const refs=new Map();
  for(const line of l.lines.slice(3)){
   for(const m of line.matchAll(/(?:([A-Z][A-Z0-9-]*-\d+)\s*[／/]?\s*)?便\s*(\d+(?:[・、〜～]\s*(?:便)?\d+)*)/g)){
    const c=m[1]||l.caseId,ns=m[2].match(/\d+/g).map(Number);
    if(ns.length===2&&/[〜～]/.test(m[2])&&ns[1]-ns[0]<100)for(let n=ns[0]+1;n<ns[1];n++)ns.push(n);
    for(const n of ns){const p=c+'/'+n;if(!byKey.has(p))continue;
     const basis=/^(への返信|への回答|に対する回答|を受領|への完了報告|の返信)/.test(line.slice(m.index+m[0].length))?'返信・受領明記':'本文参照';
     if(!refs.has(p)||basis!=='本文参照')refs.set(p,basis)
    }
   }
  }
  const msg={...l,sender,source,parents:[...refs]};
  byKey.set(l.key,msg);owners.get(sender).out.push(msg);
  for(const t of new Set(l.to))owners.get(t).incoming.push(msg);
 }
 const occurrences=new Map();
 for(const r of idx.records){
  if(r.status.includes('未処理'))continue;
  const raw=r.lines.join('\n'),id=hash(source+raw),n=occurrences.get(id)||0;
  occurrences.set(id,n+1);
  const event=id+':'+n,who=readerOf(r,idx);
  const deps=new Set();
  for(const number of r.numbers){
   const k=r.caseId+'/'+number,l=byKey.get(k);
   if(!l || (who && (!l.to.includes(who)||!idx.receipts.get(k)?.has(who)))){unresolved.push(k+' 受領先を確認');extras.push(r.lines);continue}
   if(who){deps.add(who);seen.add(k+'|'+who)}
   else for(const t of l.to)deps.add(t);
   deps.add(l.sender);
  }
  for(const t of deps)owners.get(t).events.push({event,raw,r,reader:who,month:monthOf(r.start)});
 }
 for(const [key,people] of idx.receipts)for(const who of people)if(!seen.has(key+'|'+who))unresolved.push('受領照合 '+key);
 return {report,source,period,owners,unresolved,extras,byKey,records:idx.records.length,
  digest:hash(paragraphs.slice(bodyStart).join('\n')),count:paragraphs.length-bodyStart,seen,
  lines:paragraphs.slice(bodyStart)};
}
function checkOwner(db,d,plan){
 verify(db);
 const delivered=rows(db,'SELECT key,recipient,direction FROM route ORDER BY key,recipient,direction');
 const routes=[...d.out.flatMap(l=>[...new Set(l.to)].map(t=>[l.key,t,'out'])),...d.incoming.map(l=>[l.key,d.name,'in'])];
 assert.deepEqual(delivered.map(r=>JSON.stringify([r.key,r.recipient,r.direction])).sort(),routes.map(r=>JSON.stringify(r)).sort(),'route mismatch '+d.name);
 const pending=rows(db,'SELECT key FROM inbox').map(r=>r.key).sort();
 assert.deepEqual(pending,[...d.pending].sort(),'inbox mismatch '+d.name);
 const originals=new Map([...d.out,...d.incoming].map(l=>[l.key,l.lines.join('\n')]));
 assert.equal(originals.size,one(db,'SELECT count(*) AS n FROM mail').n);
 for(const m of rows(db,'SELECT key,original FROM mail'))assert(m.original===originals.get(m.key),'original '+m.key);
 const refSet=new Set([...d.out,...d.incoming].flatMap(l=>l.parents.map(([k,b])=>l.key+'|'+k+'|'+b)));
 assert.deepEqual(new Set(rows(db,'SELECT * FROM edges').map(r=>r.key+'|'+r.parent+'|'+r.basis)),refSet);
 for(const e of d.events){
  assert(one(db,'SELECT original FROM journal WHERE event=?',e.event)?.original===e.raw,'history missing');
  if(e.reader===d.name)for(const n of e.r.numbers){
   assert(one(db,'SELECT month FROM receipts WHERE key=? AND recipient=? AND event=?',e.r.caseId+'/'+n,d.name,e.event)?.month===e.month);
  }
 }
 return {name:d.name,url:d.url,file:filename(d.name),incoming:d.incoming.length,
 received:d.incoming.length-pending.length,pending:pending.length,cases:new Set(pending.map(k=>k.split('/')[0])).size,
 sent:d.out.length,progress:rows(db,"SELECT job,state,next_step,hold_reason,resume_when FROM jobs WHERE state NOT IN ('状態未確認','完了')"),
 unchecked:one(db,"SELECT COUNT(*) n FROM jobs WHERE state='状態未確認'").n};
}
export function migrate(snapshot,org,dir,{verifyOnly=false,stopAfter=Infinity,groups=aliases}={}){
 const p=prepare(snapshot,org,groups);
 if(!verifyOnly)for(const d of p.owners.values())requireOffice(d.name,d.url,d);
 if(p.unresolved.length){
  if(!verifyOnly){mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'review.json'),JSON.stringify({issues:p.unresolved,raw:p.extras,source:snapshot.revisionId}))}
  throw Error('未確定・原本保持 '+p.unresolved.length);
 }
 const summary=[];
 if(!verifyOnly)mkdirSync(dir,{recursive:true});
 for(const d of p.owners.values()){
  const path=join(dir,filename(d.name)),db=open(path,d.name,!verifyOnly,verifyOnly);
  try{
   const old=one(db,'SELECT * FROM checkpoints WHERE source=?',p.source);
   if(old)assert(old.entries<=p.count && old.digest===hash(p.lines.slice(0,old.entries).join('\n')),'non-append source change');
   const offset=snapshot.paragraphs.length-p.count;
   const changed=!old||[...d.out,...d.incoming,...d.events.map(e=>e.r)].some(r=>r.start-offset>=old.entries);
   if(!verifyOnly&&changed)tx(db,()=>{
    // Revisit all routing metadata, but only persist new records.
    for(const [dir,list] of [['out',d.out],['in',d.incoming]])for(const l of list){
     if(old&&l.start-offset<old.entries)continue;
     job(db,l.caseId,d.name);
     for(const t of dir==='in'?[d.name]:new Set(l.to))letter(db,l,dir,t);
    }
    for(const {event,raw,r,reader,month} of d.events){
     if(old&&r.start-offset<old.entries)continue;
     note(db,event,r.caseId,reader?'受領履歴':'経過',raw,p.source,month);
     if(reader)for(const number of r.numbers){
      const k=r.caseId+'/'+number;
      if(reader===d.name || p.byKey.get(k).sender===d.name)
       run(db,'INSERT OR IGNORE INTO receipts VALUES(?,?,?,?)',k,reader,event,month);
     }
    }
    run(db,'INSERT OR REPLACE INTO checkpoints VALUES(?,?,?,?)',p.source,p.digest,p.count,p.period);
    checkOwner(db,d,p);
   });
   if(changed)assert.equal(one(db,'SELECT digest FROM checkpoints WHERE source=?',p.source)?.digest,p.digest);
   summary.push(checkOwner(db,d,p));
  }finally{db.close()}
  if(summary.length===stopAfter)throw Error('interrupted');
 }
 const result={sourceHash:p.digest,month:p.period,records:p.records,letters:p.byKey.size,deliveries:summary.reduce((a,b)=>a+b.incoming,0),
  received:p.seen.size,pending:p.report.deliveries,uniquePending:p.report.letters,cases:p.report.cases,
  references:[...p.byKey.values()].reduce((a,l)=>a+l.parents.length,0),unresolved:p.unresolved.length,departments:summary};
 assert.equal(result.received+result.pending,result.deliveries);
 assert.equal(summary.reduce((s,r)=>s+r.sent,0),result.letters);
 return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [cmd,a,b,c]=process.argv.slice(2);
 if(['import','verify'].includes(cmd))console.log(JSON.stringify(migrate(json(a),readFileSync(b,'utf8'),c,{verifyOnly:cmd==='verify'}),null,2));
 else if(cmd==='inspect')console.log(JSON.stringify(inspect(a,b,c)));
 else throw Error('import|verify snapshot.json org.md directory OR inspect file owner [yyyy-mm]');
}
