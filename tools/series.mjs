// Private executor only. No browser connection, mailbox polling or message
// authority here. The caller supplies the origin verified by turn.begin.
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,mkdirSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import taskOrigin from './task-origin.cjs';
const office='業務改善室',interval=600000;
const auxiliary=row=>!!row&&taskOrigin.isAuxiliary(row.name,row.url,row);
const direct=/^https:\/\/chatgpt\.com\/c\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const sha=s=>createHash('sha256').update(s).digest('hex');
const timestamp=t=>new Date(t+32400000).toISOString().slice(0,19).replace('T',' ')+' JST';
const tagged=t=>'次 // '+new Date(t+32400000).toISOString().slice(0,19).replace(/[-:]/g,'').replace('T','-')+
 '-'+randomUUID().slice(0,8).toUpperCase();
// Keep the original ranking and a bounded second pass. A busy observation
// never consumes a send slot, and cannot enqueue a third visit.
const handled=r=>r.sent.length+(r.unconfirmed?.length??0);
const visit=r=>r.visit??handled(r);
const retry=r=>visit(r)>=r.queue.length;
const cursor=(r,v=visit(r))=>v>=r.queue.length?(r.revisits?.[v-r.queue.length]??r.queue.length):v;
// Store only membership for the exact conversation in this executor's
// private checkpoint. A delivery does not prove that the recipient's work
// finished, and a successor is a different conversation.
const threadKey=row=>direct.test(row?.url)?sha(row.url.split('/').pop()):null;
const targetFailures=new Set(['disabled','history','failed','transport'].map(reason=>errorReason({reason})));
function stopKeys(read,write,r){
 const saved=read('targetStops')??[];
 assert(Array.isArray(saved)&&saved.every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)),'invalid stop history');
 const keys=new Set(saved);
 // Pre-upgrade 'current' retains the generated line and cursor on a
 // target-specific failure. A wait/abort, list error or cancellation must
 // never mark the next (not yet opened) conversation.
 if(r?.status==='stopped'&&targetFailures.has(r.reason)&&!r.uncertain&&
    /^次 \/\/ [0-9]{8}-[0-9]{6}-[0-9A-F]{8}$/u.test(r.body)){
  const row=r.queue[cursor(r)],id=threadKey(row);
  if(id&&!auxiliary(row)&&row.name!==office&&row.name!=='ThreadDeck'&&!keys.has(id)){
   keys.add(id);write('targetStops',[...keys]);
  }
 }
 return keys;
}
function nextRegular(r){
 let v=visit(r);
 while(auxiliary(r.queue[cursor(r,v)]))v++;
 return cursor(r,v);
}
const position=(r,i)=>r.queue[i]?{number:i+1,name:r.queue[i].name}:null;
const monotonic=()=>Number(process.hrtime.bigint()/1000000n);
export function identify(s){
 const a=s.source;
 assert(s.who===office&&a?.kind==='manual'&&a.designatedOwner===office&&a.conversationUrl===s.url&&
  direct.test(s.url)&&s.ownerId&&s.pins?.org&&s.pins.idx&&!a.acting&&!a.appointment&&!a.succession&&
  !taskOrigin.isAuxiliary(s.who,s.url,s)&&!taskOrigin.isAuxiliary(a.designatedOwner,a.conversationUrl,a),'業務改善室専用');
 return sha(JSON.stringify([s.who,s.url,s.ownerId,s.pins.idx,s.pins.org]));
}
function transaction(s,fn){
 const scope=identify(s);
 assert(s.privateDir?.startsWith('/'));
 const dir=join(s.privateDir,'series',scope);
 mkdirSync(dir,{recursive:true,mode:0o700});
 const file=join(dir,'progress.sqlite');
 const db=new DatabaseSync(file);
 try{
  chmodSync(file,0o600);
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS saved (k TEXT PRIMARY KEY, data TEXT NOT NULL, digest TEXT NOT NULL)');
  const read=k=>{
   const row=db.prepare('SELECT * FROM saved WHERE k=?').get(k);
   if(!row)return null;
   if(row.digest!==sha(scope+k+row.data)){if(k==='one')return null;throw Error('progress checksum')}
   return JSON.parse(row.data);
  };
  const write=(k,v)=>{
   const data=JSON.stringify(v);
   db.prepare('INSERT OR REPLACE INTO saved VALUES (?,?,?)').run(k,data,sha(scope+k+data));
   assert.deepEqual(read(k),JSON.parse(data));
  };
  const out=fn(read,write);
  db.exec('COMMIT');return out;
 }finally{db.close()}
}
// The numeric list may predate the task registry. Refresh only a deny
// list from the already verified index, not the frozen order or any inbox.
// Store no task, owner, notification ID or message in this extra checkpoint.
export function excludeTasks(s,departments,registry){
 assert(!taskOrigin.isAuxiliary(s.who,s.url,s,registry),'業務改善室専用');
 const urls=new Set();
 for(const d of departments)if(auxiliary(d)&&direct.test(d.url))urls.add(sha(d.url));
 if(registry)for(const t of taskOrigin.validate(registry).tasks)
  for(const id of [t.notificationId,...(t.previousNotificationIds??[])])
   urls.add(sha('https://chatgpt.com/c/'+id.toLowerCase()));
 if(!urls.size)return;
 transaction(s,(read,write)=>{
  const prior=read('excluded')??[];
  const all=new Set([...prior,...urls]);
  if(all.size!==prior.length)write('excluded',[...all]);
 });
}
// Use the same priority-first order as formatOverview, then all unranked rows.
// Incomplete responses replace the cache with an explicit unusable marker.
export function saveOne(s,{report,links},departments,registry=s.taskRegistry){
 assert(!taskOrigin.isAuxiliary(s.who,s.url,s,registry),'業務改善室専用');
 // Inspect the original rows before reducing them to names. A secondary
 // label for a known auxiliary URL must not restore it as a destination.
 const omitted=new Set(),urls=new Set();
 for(const d of [...(departments??[]),...report.priority]){
  if(!taskOrigin.isAuxiliary(d.name,d.url,d,registry))continue;
  omitted.add(d.name);
  if(d.url)urls.add(d.url);
 }
 for(const [name,url] of links)if(omitted.has(name)||taskOrigin.isAuxiliary(name,url,null,registry)){
  omitted.add(name);
  if(url)urls.add(url);
 }
 const included=name=>!omitted.has(name)&&!urls.has(links.get(name))&&!taskOrigin.isAuxiliary(name,links.get(name));
 const all=new Map(report.counts.map(([name,count])=>[name,count]));
 const order=[...new Set([...report.priority.map(x=>x.name),...all.keys()].filter(included))];
 const excluded=new Set([office,'ThreadDeck',...(report.closed??[]).map(x=>x.name)]);
 for(const d of departments??[])if(d.retirement||d.frozen)excluded.add(d.name);
 const prep=report.senderPreparation;
 const pending=new Set(Array.isArray(prep?.remaining)?prep.remaining:[]);
 const valid=prep===undefined||!!prep&&Array.isArray(prep.remaining)&&pending.size===prep.remaining.length&&
  [...pending].every(n=>!included(n)||all.has(n)&&(!excluded.has(n)||n===office))&&
  Number.isSafeInteger(prep.readyCount)&&prep.readyCount>=0&&prep.activeCount===prep.readyCount+pending.size;
 const rows=order.map((name,index)=>({name,count:all.get(name),url:links.get(name)??null,index,
  eligible:!excluded.has(name),needsStage:pending.has(name)}));
 // Validate the entire snapshot, including any legacy counts, before
 // caching only the regular offices. Never mask missing data with zero.
 const complete=valid&&!!report.total&&!s.incomplete?.length&&all.size===report.counts.length&&
  order.every(name=>all.has(name))&&[...all.values()].every(n=>Number.isSafeInteger(n)&&n>=0)&&
  report.total.deliveries===[...all.values()].reduce((a,n)=>a+n,0);
 const snap={schema:2,at:report.checked,complete,rows};
 transaction(s,(_,write)=>write('one',snap));
 return {at:snap.at,complete,count:rows.length};
}
function report(r){
 // A historical click remains evidence, even when the recipient has
 // since left the roster. Never count an unvisited auxiliary as remaining.
 const acted=new Set([...r.sent,...(r.unconfirmed??[])].map(row=>row.name));
 const total=r.queue.filter(row=>!auxiliary(row)||acted.has(row.name)).length;
 return {status:r.status,run:r.run,source:r.source,checked:r.at,total,sent:r.sent,
  priorStops:r.queue.flatMap((row,i)=>row.priorStop&&!auxiliary(row)?[position(r,i)]:[]),
  unconfirmed:r.unconfirmed??[],remaining:total-handled(r),reason:r.reason??null,resume:position(r,nextRegular(r)),
  deferred:(r.revisits??[]).filter(j=>r.busy[j]&&!auxiliary(r.queue[j])).map(j=>({...position(r,j),at:r.busy[j].at,reason:'処理中・未送信'})),
  uncertain:!!r.uncertain||!!r.unconfirmed?.length};
}
function stage(r,kind){
 const i=cursor(r),target=r.queue[i];
 if(auxiliary(target))return end(r,'監視タスクの付属スレは巡回対象外',kind==='history');
 r.pending={kind,token:randomUUID()};
 return {status:'browser',task:{...r.pending,run:r.run,number:i+1,source:office,
  name:target.name,url:target.url,body:r.body,...(kind==='open'?{}:{baseline:r.baseline})}};
}
function end(r,reason,uncertain=false){
 r.status=reason?'stopped':'completed';r.reason=reason;r.uncertain=uncertain;r.pending=null;return report(r);
}
const waitTime=(r,now,tick)=>r.last==null?0:Math.max(0,r.last+interval-now,r.tick+interval-tick);
function finishTarget(r,now,tick,confirmed){
 const i=cursor(r),item=r.queue[i];
 r.visit=visit(r)+1;
 if(r.busy)delete r.busy[i];
 const row={name:item.name,at:timestamp(now),body:r.body};
 if(confirmed)r.sent.push({...row,time:r.pending.kind==='history'?'履歴確認時刻':'投稿確認時刻'});
 else (r.unconfirmed??=[]).push({...row,reason:'投稿未確認・再送禁止'});
 // An uncertain click consumes its slot and the entire cooldown as well.
 r.last=now;r.tick=tick;r.pending=null;r.resets=0;delete r.baseline;delete r.body;
 return advance(r,{type:'next'},now,tick);
}
function deferTarget(r,now,tick){
 const i=cursor(r);
 if(!retry(r))(r.revisits??=[]).push(i);
 (r.busy??={})[i]={at:timestamp(now),body:r.body};
 r.visit=visit(r)+1;
 r.pending=null;r.resets=0;delete r.baseline;delete r.body;
 return advance(r,{type:'next'},now,tick);
}
function advance(r,event,now,tick){
 if(r.status!=='running'||event.type==='report')return report(r);
 if(event.type==='abort'&&!r.pending)return end(r,errorReason(event));
 // Existing runs retain the original numbering, ordering and cooldown.
 // Skip both the first visit and a deferred visit without opening the chat.
 while(auxiliary(r.queue[cursor(r)])){
  const p=r.pending;
  if(event.type!=='next'&&(!p||event.token!==p.token))return {status:'stale',retry:false};
  if(event.type==='error'&&event.reason!=='busy'&&!(p.kind==='history'&&event.reason==='history'))
   return end(r,errorReason(event),p.kind!=='open');
  if(p&&p.kind!=='open'&&!(p.kind==='send'&&event.notExecuted===true&&
     (event.type==='reset'||event.type==='error'&&event.reason==='busy'))){
   // Do not reopen a removed chat to search its history. A click may
   // already have happened. Retain its proof or reserve the full interval.
   if(event.type==='posted'&&(!validBaseline(r.baseline)||event.before!==r.baseline.digest||event.body!==r.body||event.matches!==1))
    return end(r,'投稿証跡不一致・再送禁止',true);
   return finishTarget(r,now,tick,event.type==='posted');
  }
  r.visit=visit(r)+1;
  r.pending=null;r.resets=0;delete r.baseline;delete r.body;
  event={type:'next'};
 }
 if(event.type==='next'){
  const i=cursor(r);
  if(r.pending)return {status:'pending',phase:r.pending.kind,token:r.pending.token,...position(r,i)};
  if(i===r.queue.length)return end(r,null);
  const wait=waitTime(r,now,tick);
  if(wait)return {status:'wait',ms:wait,next:position(r,i)};
  const item=r.queue[i];
  if(item.name==='ThreadDeck')return end(r,'廃止済みの宛先');
  if(!direct.test(item.url))return end(r,'直通先未確認');
  r.body??=r.busy?.[i]?.body??tagged(now);
  return stage(r,'open');
 }
 const p=r.pending;
 if(!p||event.token!==p.token)return {status:'stale',retry:false};
 const {type}=event;
 if(type==='error'&&event.reason==='busy'){
  if(p.kind==='open'||(p.kind==='send'&&event.notExecuted===true))return deferTarget(r,now,tick);
  if(p.kind==='send')return stage(r,'history');
  if(p.kind==='history')return finishTarget(r,now,tick,false);
 }
 if(type==='reset'){
  // Only the host may attest that the browser call did not run.
  r.resets++;
  if(p.kind==='open'||(p.kind==='send'&&event.notExecuted===true)){
   r.pending=null;delete r.baseline;return advance(r,{type:'next'},now,tick);
  }
  return stage(r,'history');
 }
 if(p.kind==='open'){
  if(type!=='ready'||!validBaseline(event.baseline))return end(r,errorReason(event));
  r.baseline=event.baseline;
  if(waitTime(r,now,tick))return end(r,'時計変動');
  return stage(r,'send');
 }
 if(p.kind==='send'&&(type==='uncertain'||type==='lost'))return stage(r,'history');
 if(p.kind==='history'&&(type==='uncertain'||type==='lost'||type==='error'&&event.reason==='history'))
  return finishTarget(r,now,tick,false);
 if(type!=='posted')return end(r,errorReason(event),p.kind==='history'||event.reason==='reset_failed');
 if(event.before!==r.baseline.digest||event.body!==r.body||event.matches!==1)
  return end(r,'投稿証跡不一致・再送禁止',true);
 return finishTarget(r,now,tick,true);
}
const validBaseline=x=>x&&Number.isSafeInteger(x.count)&&x.count>=1&&/^[a-f0-9]{16}$/.test(x.digest);
function errorReason(e){
 return ({wrong_target:'宛先不一致',draft:'下書きあり',busy:'処理中',disabled:'入力不可・処理中未確認',failed:'送信失敗',history:'履歴不足',duplicate:'同一投稿あり・再送禁止',
  transport:'ブラウザ操作エラー',cancel:'中止',reset_failed:'ブラウザ復旧失敗'})[e.reason]||'操作エラー';
}
export function step(s,event,clock=()=>[Date.now(),monotonic()]){
 return transaction(s,(read,write)=>{
  const old=read('current'),[now,tick]=clock();
  const excluded=new Set(read('excluded')??[]);
  const denied=row=>taskOrigin.isAuxiliary(row.name,row.url,row,s.taskRegistry)||
   (excluded.size>0&&direct.test(row.url)&&excluded.has(sha(row.url)));
  if(old)for(const row of old.queue)if(denied(row))row.auxiliary=true;
  if(event.type==='start'){
   if(old&&(old.status==='running'||old.uncertain))return {status:'blocked',previous:report(old)};
   const list=read('one');
   if(old?.unconfirmed?.length&&list?.at===old.at)return {status:'blocked',previous:report(old),reason:'投稿未確認の一覧・再送禁止'};
   if(old?.revisits?.length&&list?.at===old.at)
    return {status:event.fetched?'unavailable':'need_list'};
   // Old 'one' snapshots cannot distinguish ready departments from zero
   // counts. Never discard 'current' or a prior uncertainty to refresh one.
   if(list?.schema!==2||!list.complete||!Array.isArray(list.rows)||
      !list.rows.every(x=>typeof x.eligible==='boolean'&&typeof x.needsStage==='boolean'))
    return {status:event.fetched?'unavailable':'need_list'};
   const omittedUrls=new Set(list.rows.filter(denied).map(x=>x.url).filter(Boolean));
   const rows=list.rows.filter(x=>!denied(x)&&!omittedUrls.has(x.url));
   if(!event.fetched&&(event.refresh===true||rows.some(x=>x.needsStage)))return {status:'need_list'};
   const stops=stopKeys(read,write,old);
   // Freeze the two groups once, before assigning positions. A prior stop
   // cannot add a target, consume a send interval or schedule a second visit.
   const queue=rows.filter(x=>x.eligible&&x.name!==office&&x.name!=='ThreadDeck'&&(x.count>0||x.needsStage))
    .map(row=>({...row,priorStop:stops.has(threadKey(row))}))
    .sort((a,b)=>Number(a.priorStop)-Number(b.priorStop)||b.count-a.count||a.index-b.index);
   const urls=queue.filter(x=>x.url).map(x=>x.url);
   const r={run:randomUUID(),revision:s.revision,at:list.at,source:event.fetched?'1':'saved',status:'running',
    queue,sent:[],unconfirmed:[],resets:0,last:old?.last??null,tick:old?.tick??null};
   if(new Set(urls).size!==urls.length||urls.includes(s.url))end(r,'直通先の重複');
   if(!queue.length)end(r,null);
   write('current',r);
   return report(r);
  }
  if(!old||event.run!==old.run||old.revision!==s.revision)return {status:'stale',retry:false};
  const target=old.queue[nextRegular(old)];
  if(old.status==='running'&&event.type!=='report'&&(target?.name===office||target?.url===s.url)){
   const blocked=end(old,'自スレ宛ての投稿禁止',true);
   write('current',old);return blocked;
  }
  const running=old.status==='running';
  const out=advance(old,event,now,tick);
  if(running&&old.status==='stopped')stopKeys(read,write,old);
  write('current',old);
  return out;
 });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const {s,event}=JSON.parse(readFileSync(0,'utf8'));
 console.log(JSON.stringify(step(s,event)));
}
