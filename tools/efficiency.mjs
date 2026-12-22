// DEV-048/61,102. Only counters and successful public program revisions cross this boundary. No prompts, commands,
// file identifiers, content fingerprints or per-request logs in a ledger.
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,createHash} from 'node:crypto';
import {lstatSync,mkdirSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

export const columns=['calls','ms','files','repeatFiles','repeatCalls','inputChars','inputBytes',
 'outputChars','outputBytes','shellChars','shellSamples','targets','cached','unchanged','notDue',
 'dispatchFetch','dispatchVerifyMs','dispatchSave','dispatchReadback','dispatchWaitMs','dispatches','review','unmeasured'];
const operations=new Set(['next','other','selection','help','overview','overviewEnd','directory','series','send','issue','receive','record','resume','handover','after','postStep','directoryPermit','publication']);
const day=d=>typeof d==='string'&&/^20\d\d-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const revision=r=>typeof r==='string'&&/^[a-f0-9]{40}$/.test(r)&&!/^0+$/.test(r);
const startOps=new Set(['next','other','overview','selection','help','series']);
const ok=n=>Number.isSafeInteger(n)&&n>=0;
const valid=a=>Array.isArray(a)&&a.length===columns.length&&a.every(ok);
const key=s=>createHash('sha256').update(JSON.stringify([s.pins.idx,s.pins.org,s.ownerId,s.who])).digest('hex');
const zeros=()=>columns.map(()=>0);
function sum(a,b){
 assert(valid(a)&&valid(b));
 const c=a.map((v,i)=>v+b[i]);assert(valid(c));return c;
}
const regular=s=>s.source?.kind==='manual'&&s.source.designatedOwner===s.who&&s.source.conversationUrl===s.url&&
 !s.source.succession&&!s.source.acting&&!s.source.appointment&&!s.source.stopped&&!s.source.test&&!s.source.revoked;
function local(s,fn,read=false){
 if(!regular(s)||!s.privateDir||!s.ownerId)return;
 const dir=join(s.privateDir,'efficiency');
 if(!read)mkdirSync(dir,{mode:0o700,recursive:true});
 if(!lstatSync(dir).isDirectory())return;
 const path=join(dir,key(s)+'.sqlite'),stat=lstatSync(path,{throwIfNoEntry:false});
 if(read&&!stat)return;
 if(stat&&(!stat.isFile()||stat.nlink!==1||stat.size>4194304))return;
 const db=new DatabaseSync(path,{readOnly:read});
 try{
  if(read){
   db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
   const id=db.prepare('SELECT id FROM stream').get()?.id;assert(/^[a-f0-9]{32}$/.test(id));
   return fn(db,id);
  }
  chmodSync(path,0o600);
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0; PRAGMA synchronous=OFF; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS stream(id TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS queue(seq INTEGER PRIMARY KEY AUTOINCREMENT, nonce TEXT UNIQUE, day TEXT, op TEXT, counts TEXT)');
  const id=db.prepare('SELECT id FROM stream').get()?.id??randomBytes(16).toString('hex');
  assert(/^[a-f0-9]{32}$/.test(id));
  db.prepare('INSERT OR IGNORE INTO stream VALUES(?)').run(id);
  const v=fn(db,id);db.exec('COMMIT');return v;
 }finally{db.close()}
}
// Called by an existing verified inspection only. A lost cache is permissible.
export function collectSample(s){
 try{
  const ms=s.samples??[s.effort];
  if(!Array.isArray(ms)||!ms.length||ms.length>32||ms.some(m=>!m||typeof m.nonce!=='string'||!/^[0-9a-f]{32}$/.test(m.nonce)||!day(m.day)||
    !operations.has(m.op)||!valid(m.values)||m.values[0]!==1))return false;
  return local(s,(db,id)=>{
   // A verified owner read, never a staging copy, acknowledges a watermark.
   const cx=new DatabaseSync(s.ledger.path,{readOnly:true});
   try{
    cx.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    if(cx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='efficiency_sync'").get()){
     const row=cx.prepare('SELECT seq FROM efficiency_sync WHERE stream=?').get(id);
     if(ok(row?.seq)){
      // Retain a bounded replay window even after confirmation.
      db.prepare('DELETE FROM queue WHERE seq<=?').run(row.seq-128);
     }
    }
   }finally{cx.close()}
   // Upgrade the existing local buffer in its current transaction. Old
   // writers insert by column name, leaving started NULL.
   if(!db.prepare('PRAGMA table_info(queue)').all().some(c=>c.name==='started'))
    db.exec('ALTER TABLE queue ADD COLUMN started TEXT');
   const add=db.prepare('INSERT OR IGNORE INTO queue(nonce,day,op,counts,started) VALUES(?,?,?,?,?)');
   for(const m of ms){
    const observed=revision(m.started)&&startOps.has(m.op)&&!s.source.generated&&!s.source.automatic&&!s.pending;
    add.run(m.nonce,m.day,m.op,JSON.stringify(m.values),observed?m.started:null);
   }
   return true;
  })===true;
 }catch{return false}
}
// Runs inside the normal owner transaction, before sealing. The high-water
// mark and totals commit together. A stale candidate cannot advance either.
export function includeSamples(cx,s){
 if(!regular(s)||!s.privateDir)return;
 try{
  const data=local(s,(db,id)=>({id,rows:db.prepare('SELECT * FROM queue ORDER BY seq LIMIT 2048').all()}),true);
  if(!data?.rows.length)return;
  cx.exec('SAVEPOINT measurement');
  try{
   cx.exec('CREATE TABLE IF NOT EXISTS efficiency_daily(day TEXT, op TEXT, counts TEXT, PRIMARY KEY(day,op)) WITHOUT ROWID; CREATE TABLE IF NOT EXISTS efficiency_sync(stream TEXT PRIMARY KEY,seq INTEGER) WITHOUT ROWID');
   const old=cx.prepare('SELECT seq FROM efficiency_sync WHERE stream=?').get(data.id)?.seq??0;
   let high=old;const groups=new Map(),starts=new Set();
   for(const r of data.rows){
    assert(day(r.day)&&operations.has(r.op)&&ok(r.seq));
    if(r.seq<=old)continue;
    if(revision(r.started)&&startOps.has(r.op))starts.add(r.day+' '+r.started);
    const k=r.day+' '+r.op;
    groups.set(k,sum(groups.get(k)??zeros(),JSON.parse(r.counts)));high=r.seq;
   }
   const get=cx.prepare('SELECT counts FROM efficiency_daily WHERE day=? AND op=?');
   const put=cx.prepare('INSERT OR REPLACE INTO efficiency_daily VALUES(?,?,?)');
   for(const [k,delta] of groups){
    const [d,op]=k.split(' '),row=get.get(d,op);
    put.run(d,op,JSON.stringify(sum(row?JSON.parse(row.counts):zeros(),delta)));
   }
   if(starts.size){
    // Presence, not a call count. Same sealed owner, date and revision
    // collapse even across independent sessions and replays.
    cx.exec('CREATE TABLE IF NOT EXISTS efficiency_start(day TEXT, revision TEXT, PRIMARY KEY(day,revision)) WITHOUT ROWID');
    const putStart=cx.prepare('INSERT OR IGNORE INTO efficiency_start VALUES(?,?)');
    for(const pair of starts)putStart.run(...pair.split(' '));
   }
   cx.prepare('INSERT OR REPLACE INTO efficiency_sync VALUES(?,?)').run(data.id,high);
   cx.exec('RELEASE measurement');
  }catch{cx.exec('ROLLBACK TO measurement; RELEASE measurement')}
 }catch{/* a damaged/locked spool is never a prerequisite for a business write */}
}
export function allowReport(s){
 const {from,to}=s.period??{};
 assert(regular(s)&&s.who==='業務改善室'&&!s.pending&&day(from)&&day(to)&&from<=to&&Date.parse(to)-Date.parse(from)<=30*86400000,'office and up to 31 dates required');
}
// Used only inside the existing office report after verifying the roster,
// owner, revision chain and seal. No row means unconfirmed, never a failure.
export function periodStarts(cx,s){
 allowReport(s);
 if(!cx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='efficiency_start'").get())return [];
 const starts=new Set();
 for(const r of cx.prepare('SELECT day,revision FROM efficiency_start WHERE day BETWEEN ? AND ?').all(s.period.from,s.period.to)){
  assert(day(r.day)&&revision(r.revision),'invalid start observation');
  starts.add(r.revision);
 }
 return [...starts];
}
export function periodTotals(cx,s){
 allowReport(s);
 if(!cx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='efficiency_daily'").get())return null;
 const data=new Map();
 for(const r of cx.prepare('SELECT * FROM efficiency_daily WHERE day BETWEEN ? AND ?').all(s.period.from,s.period.to)){
  assert(day(r.day)&&operations.has(r.op));
  data.set(r.op,sum(data.get(r.op)??zeros(),JSON.parse(r.counts)));
 }
 return data.size?[...data].map(([op,a])=>[op,...a]):null;
}
