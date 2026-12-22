// DEV-048/61,102. Only counters and successful public program revisions cross this boundary. No prompts, commands,
// file identifiers, content fingerprints or per-request logs in a ledger.
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,createHash} from 'node:crypto';
import {lstatSync,mkdirSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import workbench from './workbench-engine.cjs';
const {validTelemetry}=workbench.feedback;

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
   if(!db.prepare('PRAGMA table_info(queue)').all().some(c=>c.name==='awb'))
    db.exec('ALTER TABLE queue ADD COLUMN awb TEXT');
   const add=db.prepare('INSERT OR IGNORE INTO queue(nonce,day,op,counts,started,awb) VALUES(?,?,?,?,?,?)');
   for(const m of ms){
    const observed=revision(m.started)&&startOps.has(m.op)&&!s.source.generated&&!s.source.automatic&&!s.pending;
    const awb=!s.source.generated&&!s.source.automatic&&!s.pending&&validTelemetry(m.awb)?JSON.stringify(m.awb):null;
    add.run(m.nonce,m.day,m.op,JSON.stringify(m.values),observed?m.started:null,awb);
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
   let high=old;const groups=new Map(),starts=new Set(),awb=new Map();
   for(const r of data.rows){
    assert(day(r.day)&&operations.has(r.op)&&ok(r.seq));
    if(r.seq<=old)continue;
    if(revision(r.started)&&startOps.has(r.op))starts.add(r.day+' '+r.started);
    // Malformed optional telemetry must not block normal metrics or a write.
    if(r.awb)try{
     const a=JSON.parse(r.awb);
     if(validTelemetry(a)){
      const {extraReads,extraCalls,...category}=a,k=JSON.stringify([r.day,category]);
      const d=awb.get(k)??[0,0,0,0,0];
      d[0]++; d[1]+=Number(extraReads!==null);d[2]+=extraReads??0;
      d[3]+=Number(extraCalls!==null);d[4]+=extraCalls??0;awb.set(k,d);
     }
    }catch{}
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
   if(awb.size){
    cx.exec('CREATE TABLE IF NOT EXISTS efficiency_awb(day TEXT, category TEXT, counts TEXT, PRIMARY KEY(day,category)) WITHOUT ROWID');
    const read=cx.prepare('SELECT counts FROM efficiency_awb WHERE day=? AND category=?');
    const put=cx.prepare('INSERT OR REPLACE INTO efficiency_awb VALUES(?,?,?)');
    for(const [key,v] of awb){
     const [d,c]=JSON.parse(key),category=JSON.stringify(c);
     const before=read.get(d,category);
     const totals=plusAwb(before?JSON.parse(before.counts):[0,0,0,0,0],v);
     put.run(d,category,JSON.stringify(totals));
    }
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

// Sealed owner aggregate only, through the already authorized efficiency read.
function plusAwb(a,b){
 const valid=v=>Array.isArray(v)&&v.length===5&&v.every(ok)&&v[1]<=v[0]&&v[3]<=v[0]&&
  (v[1]!==0||v[2]===0)&&(v[3]!==0||v[4]===0);
 assert(valid(a)&&valid(b));const c=a.map((v,i)=>v+b[i]);assert(valid(c));return c;
}
export function periodAwb(cx,s){
 allowReport(s);
 if(!cx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='efficiency_awb'").get())return [];
 const rows=[];
 for(const r of cx.prepare('SELECT category, counts FROM efficiency_awb WHERE day BETWEEN ? AND ?').all(s.period.from,s.period.to)){
  const c=JSON.parse(r.category);
  assert(validTelemetry({...c,extraReads:null,extraCalls:null}));
  rows.push({category:c,counts:plusAwb([0,0,0,0,0],JSON.parse(r.counts))});
 }
 return rows;
}
// Deterministic improvements queue: count observed issues, never infer causes,
// success rates from missing reports, token savings or grant authority.
export function summarizeAwb(groups,eligible,confirmed){
 const byRevision=new Map();
 for(const {category:c,counts:v} of groups){
  assert(validTelemetry({...c,extraReads:null,extraCalls:null}));
  const x=byRevision.get(c.revision)??{revision:c.revision,observations:0,outcomes:{helpful:0,unhelpful:0,unknown:0,none:0},
   byModel:{},comments:{helpful:0,friction:0,proposal:0,none:0},issues:new Map(),extraReads:{observed:0,total:0},extraCalls:{observed:0,total:0}};
  x.observations+=v[0];x.outcomes[c.outcome]+=v[0];x.byModel[c.model]=(x.byModel[c.model]??0)+v[0];x.comments[c.comment]+=v[0];
  x.extraReads.observed+=v[1];x.extraReads.total+=v[2];x.extraCalls.observed+=v[3];x.extraCalls.total+=v[4];
  if(!['none','unknown'].includes(c.issue)){const key=c.task+' '+c.issue;x.issues.set(key,(x.issues.get(key)??0)+v[0])}
  byRevision.set(c.revision,x);
 }
 return {eligible,confirmed,unconfirmed:eligible-confirmed,byRevision:[...byRevision.values()].map(({issues,...x})=>({...x,
  improvementCandidates:[...issues].map(([key,count])=>{const [task,issue]=key.split(' ');return {task,issue,count}})
   .sort((a,b)=>b.count-a.count||a.issue.localeCompare(b.issue)),actualTokens:null,quotaDelta:null}))};
}
