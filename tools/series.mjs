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
export function saveOne(s,{report,links}){
 const counts=new Map(report.counts.map(([name,count])=>[name,count]));
 const order=[...new Set([...report.priority.map(x=>x.name),...counts.keys()])];
 const rows=order.map((name,index)=>({name,count:counts.get(name),url:links.get(name)??null,index}));
 const complete=!!report.total&&!s.incomplete?.length&&counts.size===report.counts.length&&
  order.length===counts.size&&rows.every(x=>Number.isSafeInteger(x.count)&&x.count>=0)&&
  report.total.deliveries===rows.reduce((a,x)=>a+x.count,0);
 const snap={at:report.checked,complete,rows};
 transaction(s,(_,write)=>write('one',snap));
 return {at:snap.at,complete,count:rows.length};
}
function report(r){
 const i=r.sent.length;
 return {status:r.status,run:r.run,source:r.source,checked:r.at,total:r.queue.length,sent:r.sent,
  remaining:r.queue.length-i,reason:r.reason??null,resume:position(r,i),uncertain:!!r.uncertain};
}
function stage(r,kind){
 const target=r.queue[r.sent.length];
 r.pending={kind,token:randomUUID()};
 return {status:'browser',task:{...r.pending,run:r.run,number:r.sent.length+1,source:office,
  name:target.name,url:target.url,body:'次',...(kind==='open'?{}:{baseline:r.baseline})}};
}
function end(r,reason,uncertain=false){
 r.status=reason?'stopped':'completed';r.reason=reason;r.uncertain=uncertain;r.pending=null;return report(r);
}
const waitTime=(r,now,tick)=>r.last==null?0:Math.max(0,r.last+interval-now,r.tick+interval-tick);
function advance(r,event,now,tick){
 if(r.status!=='running'||event.type==='report')return report(r);
 if(event.type==='next'){
  if(r.pending)return {status:'pending',phase:r.pending.kind,token:r.pending.token,...position(r,r.sent.length)};
  if(r.sent.length===r.queue.length)return end(r,null);
  const wait=waitTime(r,now,tick);
  if(wait)return {status:'wait',ms:wait,next:position(r,r.sent.length)};
  const item=r.queue[r.sent.length];
  if(!direct.test(item.url))return end(r,'直通先未確認');
  return stage(r,'open');
 }
 if(event.type==='abort'&&!r.pending)return end(r,errorReason(event));
 const p=r.pending;
 if(!p||event.token!==p.token)return {status:'stale',retry:false};
 const {type}=event;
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
 if(p.kind==='send'&&(type==='uncertain'||type==='lost')){
  if(type==='lost')r.failure='送信エラー';
  return stage(r,'history');
 }
 if(type!=='posted'||event.before!==r.baseline.digest||event.count!==r.baseline.count+1)
  return end(r,p.kind==='history'||type==='posted'?'投稿履歴で成否を判別できず・再送禁止':errorReason(event),
   p.kind==='history'||type==='posted'||p.kind==='send'&&event.reason==='reset_failed');
 const item=r.queue[r.sent.length];
 // A recovered acknowledgement is timed from recovery, never the earlier click.
 r.sent.push({name:item.name,at:timestamp(now),time:p.kind==='history'?'履歴確認時刻':'投稿確認時刻'});
 r.last=now;r.tick=tick;r.pending=null;r.resets=0;delete r.baseline;
 if(r.failure)return end(r,r.failure);
 return advance(r,{type:'next'},now,tick);
}
const validBaseline=x=>x&&Number.isSafeInteger(x.count)&&x.count>=1&&/^[a-f0-9]{16}$/.test(x.digest);
function errorReason(e){
 return ({wrong_target:'宛先不一致',draft:'下書きあり',busy:'処理中',failed:'送信失敗',history:'履歴不足',
  transport:'ブラウザ操作エラー',cancel:'中止',reset_failed:'ブラウザ復旧失敗'})[e.reason]||'操作エラー';
}
export function step(s,event,clock=()=>[Date.now(),monotonic()]){
 return transaction(s,(read,write)=>{
  const old=read('current'),[now,tick]=clock();
  if(event.type==='start'){
   if(old&&(old.status==='running'||old.uncertain))return {status:'blocked',previous:report(old)};
   const list=read('one');
   if(!list?.complete)return {status:event.fetched?'unavailable':'need_list'};
   const queue=list.rows.filter(x=>x.count>0).sort((a,b)=>b.count-a.count||a.index-b.index);
   const urls=queue.filter(x=>x.url).map(x=>x.url);
   const r={run:randomUUID(),revision:s.revision,at:list.at,source:event.fetched?'1':'saved',status:'running',
    queue,sent:[],resets:0,last:old?.last??null,tick:old?.tick??null};
   if(new Set(urls).size!==urls.length)end(r,'直通先の重複');
   if(!queue.length)end(r,null);
   write('current',r);
   return report(r);
  }
  if(!old||event.run!==old.run||old.revision!==s.revision)return {status:'stale',retry:false};
  const out=advance(old,event,now,tick);
  write('current',old);
  return out;
 });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const {s,event}=JSON.parse(readFileSync(0,'utf8'));
 console.log(JSON.stringify(step(s,event)));
}
