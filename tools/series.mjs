// Private executor only. No browser connection, mailbox polling or message
// authority here. The caller supplies the origin verified by turn.begin.
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,mkdirSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const office='業務改善室',interval=600000;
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
const cursor=r=>retry(r)?(r.revisits?.[visit(r)-r.queue.length]??r.queue.length):visit(r);
const position=(r,i)=>r.queue[i]?{number:i+1,name:r.queue[i].name}:null;
const monotonic=()=>Number(process.hrtime.bigint()/1000000n);
export function identify(s){
 const a=s.source;
 assert(s.who===office&&a?.kind==='manual'&&a.designatedOwner===office&&a.conversationUrl===s.url&&
  direct.test(s.url)&&s.ownerId&&s.pins?.org&&s.pins.idx&&!a.acting&&!a.appointment&&!a.succession,'業務改善室専用');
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
// Use the same priority-first order as formatOverview, then all unranked rows.
// Incomplete responses replace the cache with an explicit unusable marker.
export function saveOne(s,{report,links},departments){
 const counts=new Map(report.counts.map(([name,count])=>[name,count]));
 const order=[...new Set([...report.priority.map(x=>x.name),...counts.keys()])];
 const excluded=new Set([office,'ThreadDeck',...(report.closed??[]).map(x=>x.name)]);
 for(const d of departments??[])if(d.retirement||d.frozen)excluded.add(d.name);
 const prep=report.senderPreparation;
 const pending=new Set(Array.isArray(prep?.remaining)?prep.remaining:[]);
 const valid=prep===undefined||!!prep&&Array.isArray(prep.remaining)&&pending.size===prep.remaining.length&&
  [...pending].every(n=>counts.has(n)&&(!excluded.has(n)||n===office))&&
  Number.isSafeInteger(prep.readyCount)&&prep.readyCount>=0&&prep.activeCount===prep.readyCount+pending.size;
 const rows=order.map((name,index)=>({name,count:counts.get(name),url:links.get(name)??null,index,
  eligible:!excluded.has(name),needsStage:pending.has(name)}));
 const complete=valid&&!!report.total&&!s.incomplete?.length&&counts.size===report.counts.length&&
  order.length===counts.size&&rows.every(x=>Number.isSafeInteger(x.count)&&x.count>=0)&&
  report.total.deliveries===rows.reduce((a,x)=>a+x.count,0);
 const snap={schema:2,at:report.checked,complete,rows};
 transaction(s,(_,write)=>write('one',snap));
 return {at:snap.at,complete,count:rows.length};
}
function report(r){
 const i=cursor(r);
 return {status:r.status,run:r.run,source:r.source,checked:r.at,total:r.queue.length,sent:r.sent,
  unconfirmed:r.unconfirmed??[],remaining:r.queue.length-handled(r),reason:r.reason??null,resume:position(r,i),
  deferred:(r.revisits??[]).filter(j=>r.busy[j]).map(j=>({...position(r,j),at:r.busy[j].at,reason:'処理中・未送信'})),
  uncertain:!!r.uncertain||!!r.unconfirmed?.length};
}
function stage(r,kind){
 const i=cursor(r),target=r.queue[i];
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
 else r.unconfirmed.push({...row,reason:'投稿未確認・再送禁止'});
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
 if(event.type==='abort'&&!r.pending)return end(r,errorReason(event));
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
   if(!event.fetched&&(event.refresh===true||list.rows.some(x=>x.needsStage)))return {status:'need_list'};
   const queue=list.rows.filter(x=>x.eligible&&x.name!==office&&x.name!=='ThreadDeck'&&(x.count>0||x.needsStage))
    .sort((a,b)=>b.count-a.count||a.index-b.index);
   const urls=queue.filter(x=>x.url).map(x=>x.url);
   const r={run:randomUUID(),revision:s.revision,at:list.at,source:event.fetched?'1':'saved',status:'running',
    queue,sent:[],unconfirmed:[],resets:0,last:old?.last??null,tick:old?.tick??null};
   if(new Set(urls).size!==urls.length||urls.includes(s.url))end(r,'直通先の重複');
   if(!queue.length)end(r,null);
   write('current',r);
   return report(r);
  }
  if(!old||event.run!==old.run||old.revision!==s.revision)return {status:'stale',retry:false};
  const target=old.queue[cursor(old)];
  if(old.status==='running'&&event.type!=='report'&&(target?.name===office||target?.url===s.url)){
   const blocked=end(old,'自スレ宛ての投稿禁止',true);
   write('current',old);return blocked;
  }
  const out=advance(old,event,now,tick);
  write('current',old);
  return out;
 });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const {s,event}=JSON.parse(readFileSync(0,'utf8'));
 console.log(JSON.stringify(step(s,event)));
}
