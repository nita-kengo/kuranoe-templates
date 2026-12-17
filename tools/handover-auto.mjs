// DEV-033/52. Private acquisition host and board worker. No default issuer,
// permission, callback, queue, credentials, browser or scheduled job.
import assert from 'node:assert/strict';
import {randomBytes,sign,verify} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {hash,handoverRequest,handoverClaim} from './work-ledger.mjs';
import {sequence,hydrate} from './ledger-lanes.mjs';
import {batchPlan,verifyPublishedLinks,verifyRoster} from './ledger-overview.mjs';
import {prepareLink} from './handover-link.mjs';
import {directoryStep} from './save-check.mjs';
import taskOrigin from './task-origin.cjs';
const {isAuxiliary}=taskOrigin;

const board='取締役会',lead='開発統括',caseId='DEV-033';
const wire=JSON.stringify,raw=r=>readFileSync(r.path,'utf8');
const seq=k=>{
 assert(typeof k==='string'&&/^DEV-033\/[1-9]\d*$/.test(k)&&Number.isSafeInteger(+k.slice(8)));
 return +k.slice(8);
};
const bytes=p=>Buffer.from('kuranoe/observed-successor/1\n'+wire(p));
const expected=(owner,data)=>['案件 DEV-033 ／ 便 '+String(data.number).padStart(2,'0')+' ／ 未処理',
 '送信元　'+owner,'宛先　'+board,'件名　'+data.subject,data.body].join('\n');
function fresh(at,now){
 assert(Number.isSafeInteger(at)&&Number.isSafeInteger(now)&&now>=at&&now-at<=300000,'expired observation');
}

// Call only on the trusted UI side, from its own completed observation.
// The issuer key is never supplied to a department or serialized in mail.
export function attest(issuer,index,tree,observed,delivery,now=Date.now()){
 const {privateKey,project,scope,who,ownerId}=issuer;
 const {key,original}=delivery,number=seq(key);
 const {previous,successor,from,observation,at,confirmedTitle,declaration,sameResponsibility}=observed;
 assert(!isAuxiliary(who,from,issuer,index.taskRegistry)&&!isAuxiliary(who,observed.conversationUrl,observed,index.taskRegistry)&&
  !isAuxiliary(who,observed.origin?.conversationUrl,observed.origin,index.taskRegistry),'auxiliary conversation');
 assert(privateKey.type==='private'&&privateKey.asymmetricKeyType==='ed25519');
 assert(who!==board&&scope&&sameResponsibility===true&&confirmedTitle===successor);
 assert(delivery.rechecked&&delivery.state==='delivered'&&delivery.digest===hash(original));
 fresh(at,now);
 const parent=declaration?.key??null;
 const result=prepareLink(index,tree,{mode:parent?'supplement':'start',project,owner:who,who,
  ownerId,previous,successor,from,observation,number,confirmedTitle,declaration});
 assert(result.status==='matched'&&result.request&&expected(who,result.request.data)===original);
 const claim={project,scope,who,ownerId,from,previous,successor,to:result.url,key,parent,
  parentHash:parent?hash(declaration.original):null,digest:hash(original),at,nonce:randomBytes(24).toString('hex')};
 return {claim,signature:sign(null,bytes(claim),privateKey).toString('hex')};
}
// Attach at the authenticated acquisition boundary, never to a message.
// The protected observation store binds the original digest and a delivery
// receipt. Only the key crosses the event channel; durable proof goes first.
export function acquisitionSink({issuer,source,putOnce,signal,now=Date.now}){
 assert(!isAuxiliary(issuer.who,issuer.url,issuer),'auxiliary conversation');
 return async key=>{
  seq(key);
  const {index,tree,observed,delivery}=await source(key);
  assert(delivery.key===key);
  const packet=attest(issuer,index,tree,observed,delivery,now());
  const saved=await putOnce(key,packet);
  assert.deepEqual(saved,packet);
  return signal(key);
 };
}
function sql(path,fn){
 const c=new DatabaseSync(path,{readOnly:true});
 try{c.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');return fn(c)}finally{c.close()}
}
function paired(paths,key,sender,to){
 const letters=[sender,to].map((n,i)=>sql(paths.get(n),c=>{
  const msg=c.prepare("select * from mail where key=? and job='DEV-033' and source='direct'").get(key);
  assert(msg&&msg.sender===sender&&msg.seq===seq(key)&&msg.digest===hash(msg.original));
  const routes=c.prepare('select recipient,direction from route where key=?').all(key);
  assert(routes.length===1&&routes[0].recipient===to&&routes[0].direction===(i?'in':'out'));
  return msg.original;
 }));
 assert.equal(letters[0],letters[1]);
 return letters[0];
}
function planMove(p,grant,s){
 const {who,ownerId,from,previous,successor,to,key,parent}=p;
 const {paths,index,tree,number}=s;
 assert(seq(key)<number&&(!parent||seq(parent)<seq(key)),'delivery not committed');
 const d=index.departments.find(d=>d.name===who);
 assert(d?.library_file_id===ownerId&&d.url===from&&from===grant.from);
 const data={owner:who,from,previous,successor,link:{status:'matched',url:to},number:seq(key)};
 const copy=paired(paths,key,who,board);
 assert(copy===expected(who,handoverRequest({...data,parent:parent??undefined}).data)&&hash(copy)===p.digest);
 if(parent){
  const source=paired(paths,parent,who,board);
  assert.equal(hash(source),p.parentHash);
  assert([undefined,{status:'pending',url:null}].some(link=>
   source===expected(who,handoverRequest({...data,number:seq(parent),link}).data)));
  const edges=sql(paths.get(who),c=>c.prepare('select parent from edges where key=?').all(key));
  assert(edges.length===1&&edges[0].parent===parent);
 }
 // Reconstruct the entire uninterrupted chain from the sender, not the event.
 const declarations=sql(paths.get(who),c=>c.prepare(
  "select key,original from sent where job='DEV-033' and sender=? and recipient=? and subject like '件名　通常交代届　%' order by seq desc").all(who,board));
 assert(declarations[0]?.key===(parent||key),'superseded');
 const steps=[];
 let title=successor;
 for(const [i,m] of declarations.entries()){
  const body=paired(paths,m.key,who,board);
  const legacy=body.split('\n')[4]?.startsWith('旧スレ　');
  const old=legacy?body.split('\n')[4].slice('旧スレ　'.length):
   declarations[i+1]?.original.split('\n').find(l=>l.startsWith('後継スレ　'))?.slice('後継スレ　'.length)??grant.previous;
  const reported=handoverClaim(body);
  assert(!isAuxiliary(who,reported,null,index.taskRegistry),'auxiliary conversation');
  assert(!steps.length||reported!==to);
  const opts=reported?[{status:'matched',url:reported}]:[undefined,{status:'pending',url:null}];
  assert(opts.some(link=>body===expected(who,handoverRequest({owner:who,number:seq(m.key),
   from,previous:old,successor:title,link,legacy}).data)),'broken chain');
  steps.unshift({key:m.key,previous:old,successor:title});
  title=old;
  if(title===grant.previous)break;
 }
 assert(title===grant.previous&&steps.at(-1).previous===previous,'wrong predecessor');
 const date=new Date(p.at+9*3600000).toISOString().slice(0,10);
 const preview=batchPlan(index,tree,[{name:who,from,to,date,steps}]);
 return {groups:preview.groups,line:preview.lines.board[0],after:hash(preview.tree),version:Number(index.org_version)+1};
}

// read(id) is an authenticated, versioned materialization supplied by the
// board host. Read only the index, roster, counter and three involved ledgers.
async function evidence(read,binding,p){
 const {pins}=binding;
 const [base,tree]=await Promise.all([read(pins.idx),read(pins.org)]);
 const baseText=raw(base),index=JSON.parse(baseText),text=raw(tree);
 assert(index.lanes&&!index.operation&&hash(baseText)===base.sha256);
 assert(!isAuxiliary(p.who,p.from,p,index.taskRegistry)&&!isAuxiliary(p.who,p.to,p,index.taskRegistry),'auxiliary conversation');
 const input={...binding,base,tree,caseId};
 const {id}=sequence(input);
 const actors=[board,lead,...(p.who===lead?[]:[p.who])];
 const deps=actors.map(n=>index.departments.find(d=>d.name===n));
 assert(deps.every(d=>d&&!d.retirement&&!isAuxiliary(d.name,d.url,d,index.taskRegistry)),'inactive office');
 const [counter,...proofs]=await Promise.all([id,...deps.map(d=>d.library_file_id)].map(k=>read(k)));
 const {number}=sequence({...input,counter});
 assert(number,'pending dispatch');
 const paths=new Map();
 deps.forEach((d,i)=>{hydrate(index,d,proofs[i]);paths.set(d.name,proofs[i].path)});
 return {base,index,tree:text,paths,number,proofs,input};
}
const noticeTitle=k=>'交代事前通知　'+k;
function checkNotice(s,plan,key){
 const hits=sql(s.paths.get(board),c=>c.prepare(
  "select key from sent where sender=? and recipient=? and subject=? and job='DEV-033'").all(board,lead,'件名　'+noticeTitle(key)));
 assert(hits.length===1,'reconcile notification');
 const k=hits[0].key;
 assert(seq(k)>seq(key)&&seq(k)<s.number);
 assert.equal(paired(s.paths,k,board,lead),['案件 DEV-033 ／ 便 '+String(seq(k)).padStart(2,'0')+' ／ 未処理',
  '送信元　'+board,'宛先　'+lead,'件名　'+noticeTitle(key),plan.line].join('\n'));
 return k;
}

// Only the board process holds this object. Grant lookup and revocation are
// outside the sender and payload. Keep the journal private across restarts.
export function boardWorker({db,binding,project,grantFor,packetFor,read,turn,now=Date.now}){
 assert(binding.who===board&&binding.ownerId&&binding.pins.idx&&binding.pins.org);
 assert(!isAuxiliary(board,binding.url,binding)&&
  !isAuxiliary(board,binding.origin?.conversationUrl,binding.origin),'auxiliary conversation');
 db.exec("PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS moves(k TEXT PRIMARY KEY,nonce TEXT UNIQUE NOT NULL,phase TEXT NOT NULL,body TEXT NOT NULL)");
 const get=k=>db.prepare('select * from moves where k=?').get(k);
 const advance=(k,from,to,value)=>{
  const r=db.prepare('update moves set phase=?,body=? where k=? and phase=?').run(to,wire(value),k,from);
  assert(r.changes===1,'concurrent worker');
 };
 function validate(key,packet){
  const {claim:p,signature}=packet;
  assert(!isAuxiliary(p.who,p.from,p,binding.taskRegistry)&&!isAuxiliary(p.who,p.to,p,binding.taskRegistry),'auxiliary conversation');
  const g=grantFor(p.who);
  assert(!isAuxiliary(p.who,p.from,g),'auxiliary conversation');
  assert(g?.enabled===true&&p.who!==board&&p.who!=='ThreadDeck'&&p.key===key&&p.project===project);
  assert(g.scope&&p.scope===g.scope&&p.ownerId===g.ownerId&&g.publicKey.type==='public'&&g.publicKey.asymmetricKeyType==='ed25519');
  assert(/^[a-f0-9]{128}$/.test(signature)&&/^[a-f0-9]{48}$/.test(p.nonce));
  assert(verify(null,bytes(p),g.publicKey,Buffer.from(signature,'hex')),'signature');
  return g;
 }
 async function run(key,recovery){
  seq(key);
  const prev=get(key);
  if(prev?.phase==='published'||prev&&!recovery)return {status:'duplicate'};
  assert(!recovery||prev,'unknown recovery');
  const saved=prev&&JSON.parse(prev.body);
  const packet=saved?.packet??JSON.parse(wire(await packetFor(key)));
  const grant=validate(key,packet),p=packet.claim;
  let entry=saved;
  if(!prev){
   fresh(p.at,now());
   const s=await evidence(read,binding,p),plan=planMove(p,grant,s);
   entry={packet,plan,before:s.base.sha256,version:s.base.version};
   validate(key,packet);fresh(p.at,now());
   const won=db.prepare("insert or ignore into moves values(?,?,'notifying',?)").run(key,p.nonce,wire(entry));
   if(!won.changes)return {status:'duplicate'};
   // Never re-send after a timeout. Recovery finds the same paired notice.
   const result=await turn.send(key,lead,noticeTitle(key),plan.line);
   assert(result.status==='verified');
  }
  if(!entry.directoryId){
   fresh(p.at,now());
   const s=await evidence(read,binding,p);
   assert(entry.before===s.base.sha256&&entry.version===s.base.version,'replan required');
   const plan=planMove(p,validate(key,packet),s);
   assert.deepEqual(plan,entry.plan);
   const h={kind:'batch',groups:plan.groups,notices:{board:checkNotice(s,plan,key)}};
   const ready=directoryStep({...s.input,proofs:s.proofs,publish:true,handover:h});
   assert(ready.phase==='reserve'&&ready.status==='ready');
   entry={...entry,directoryId:ready.id,h};
   advance(key,'notifying','prepared',entry);
  }
  const {pins}=binding;
  const current=async()=>{
   const [a,b]=await Promise.all([read(pins.idx),read(pins.org)]);
   assert(a.id===pins.idx&&b.id===pins.org&&hash(raw(a))===a.sha256&&hash(raw(b))===b.sha256);
   const i=JSON.parse(raw(a));
   assert(!isAuxiliary(p.who,p.from,p,i.taskRegistry)&&!isAuxiliary(p.who,p.to,p,i.taskRegistry),'auxiliary conversation');
   if(i.operation){
    assert(i.operation.id===entry.directoryId,'another transaction');
    return 'resume';
   }
   if(a.sha256===entry.before&&a.version===entry.version)return 'ready';
   assert(a.version===entry.version+2&&b.version===entry.plan.version&&hash(raw(b))===entry.plan.after);
   assert(i.org_sha256===entry.plan.after&&Number(i.org_version)===b.version);
   const d=i.departments.find(x=>x.name===p.who);
   assert(d?.url===p.to&&d.library_file_id===p.ownerId);
   verifyRoster(i,raw(b));verifyPublishedLinks(i,raw(b));
   return 'published';
  };
  const stage=await current();
  if(stage!=='published'){
   validate(key,packet);
   if(stage==='ready')fresh(p.at,now());
   const result=await turn.syncDirectory({publish:true,handover:entry.h,directoryId:entry.directoryId});
   assert(result.status==='verified'&&result.operation===entry.directoryId);
   assert.equal(await current(),'published');
  }
  advance(key,'prepared','published',entry);
  return {status:'published',version:entry.plan.version,operation:entry.directoryId};
 }
 async function safe(k,recovery){
  try{return await run(k,recovery)}catch{return {status:'review'}} // No inferred approval or retry.
 }
 return {signal:k=>safe(k,false),resume:k=>safe(k,true)};
}
