'use strict';
// The browser receives one UI action, never executable code. The verified
// runtime keeps the grant separate from observations and owns every transition.
const {DatabaseSync}=require('node:sqlite');
const {createHash,randomUUID}=require('node:crypto');
const {mkdirSync,readFileSync,lstatSync}=require('node:fs');
const {join,isAbsolute}=require('node:path');
const check=require('./chat-post.cjs')(null);
const policy=require('./project-policy.cjs');
const hash=s=>createHash('sha256').update(s).digest('hex');
const direct=id=>'https://chatgpt.com/c/'+id;
const stop=reason=>({status:'stopped',reason,retry:false});
function step({scope:s,permit:p,delivery:d,event:e={type:'open'}}){
 const gate=check.validate(p,d);
 const {key,from,to,fingerprint}=gate;
 const proof=e.type==='verify';
 if(!s||s.source!==direct(from)||!s.owner||!s.ownerId||!isAbsolute(s.privateDir)||
    !/^[a-f0-9]{40}$/.test(s.revision)||typeof key!=='string'||key.length>256||
    !p.title||!p.body||p.body.length>1000||p.body==='次'||!s.checked)return stop('permit');
 const r=s.resume;
 const recovery=p.policy==='R17'&&p.purpose==='predecessor';
 if(recovery){
  if(!s.transition||s.founder||s.acting||d||gate.project!==s.project||
     !p.facts?.historyClear||key!=='predecessor:'+p.facts.operation||
     !proof&&(JSON.stringify(s.recoveryPermit)!==JSON.stringify(p)||r?.current!==false||
      r.expectedOffice!==p.facts.expectedOffice||r.frozenJobs?.includes(p.facts.key.split('/')[0])))
   return stop('recovery_evidence');
 }else if(s.transition||check.reservedRecovery(p))return stop('recovery_required');
 if(!proof&&p.policy==='R16'&&s.directoryChecked!==true)return stop('directory_evidence');
 if(s.founder){
  if(p.policy!=='R16'||p.direction!=='appointment'||p.purpose!=='appointment'||d||
     p.facts?.owner!==s.owner||p.body!==s.owner+'スレ、新規着任いたします。更新願います。')return stop('founder');
 }else if(!proof){
  // The first paired DEV-033 letter itself creates an empty job shell.
  // Only this verified mail is actionable. Do not mutate or resolve that job.
  const paired=s.directoryChecked===true&&p.policy==='R16'&&/^DEV-033\/[1-9]\d*$/.test(p.facts?.key);
  const allowedJob=recovery?p.facts.key.split('/')[0]:paired?'DEV-033':null;
  if(!r||r.who!==s.owner||r.busy||r.frozen!==false||!Array.isArray(r.unconfirmed)||
     r.unconfirmed.some(job=>!allowedJob||job!==allowedJob))return stop('registration');
 }
 if(d){
  const suffix='スレ、引継いたします。更新願います。';
  const title=p.body.slice(0,-suffix.length);
  if(!title||s.owner==='取締役会'||!['verified','active'].includes(d.office?.status)||
     !/^[a-f0-9]{64}$/.test(d.office.operation)||!Array.isArray(d.stamps)||d.stamps.length!==2||
     ![s.owner,'取締役会'].every(w=>d.stamps.some(([name,n])=>w===name&&Number.isSafeInteger(n)&&n>=0))||
     typeof d.original!=='string'||!d.original.endsWith('後継直通URL　'+s.source))return stop('receipt');
  if(!proof&&(!s.acting||r.current!==false||r.reviewerUrl!==direct(to)||
     r.linkCheck?.reviewer!=='取締役会'||r.notice?.recipient!=='取締役会'||r.notice.key!==d.key||
     r.notice.subject!=='件名　通常交代届　'+title||r.expectedOffice!==d.office.operation||
     r.noticeDigest!==hash(d.original)))return stop('notice');
 }else if(!recovery){
  // A general permit cannot silently downgrade an office or queue operation.
  if(!['direct','response','appointment'].includes(p.purpose)||!p.key||
     /スレ、引継いたします。更新願います。$/u.test(p.body)||
     /:handover-to-board$/.test(key)||['next','series'].includes(policy.classify(policy.current(),p.body,{who:'業務改善室'}))||
     !proof&&!s.founder&&!r.current)return stop('purpose');
  const response=p.body==='完了せり',appointment=p.body.endsWith('スレ、新規着任いたします。更新願います。');
  if(response!== (p.purpose==='response')||appointment!== (p.purpose==='appointment')||
     response&&(s.owner!=='取締役会'||p.published!==true)||
     appointment&&(p.delivered!==true||s.owner==='取締役会'||(!proof&&!s.founder&&r.reviewerUrl!==direct(to))))return stop('purpose');
 }
 const uid=hash(JSON.stringify([s.ownerId,key])),dest=hash(to);
 const binding=hash(JSON.stringify([s.revision,s.owner,s.ownerId,fingerprint,d?.key,d?.office?.operation,p.purpose,
  ...(recovery?[p.facts.expectedOffice]:[])]));
 const dir=join(s.privateDir,'chat-steps');
 mkdirSync(dir,{recursive:true,mode:0o700});
 if(!lstatSync(dir).isDirectory())return stop('directory');
 const db=new DatabaseSync(join(dir,'posts.sqlite'));
 try{
  db.exec(`PRAGMA busy_timeout=2500; PRAGMA synchronous=FULL;
   CREATE TABLE IF NOT EXISTS posts(id TEXT PRIMARY KEY, binding TEXT NOT NULL, dest TEXT NOT NULL,
    phase TEXT NOT NULL, token TEXT NOT NULL, tab TEXT, baseline INTEGER, expires INTEGER NOT NULL);
   BEGIN IMMEDIATE`);
  const row=db.prepare('SELECT * FROM posts WHERE id=?').get(uid);
  const now=Date.now();
  const commit=result=>{db.exec('COMMIT');return result};
  if(row&&row.binding!==binding)return stop('conflict');
  if(row&&['posted','already_visible'].includes(row.phase))return {status:row.phase,existing:true,retry:false};
  if(e.type==='open'){
   if(row)return stop(row.phase==='issued'?'verify_only':'pending');
   if(db.prepare("SELECT 1 FROM posts WHERE dest=? AND phase IN ('inspect','fill','issued')").get(dest))
    return stop('busy');
   const token=randomUUID();
   db.prepare("INSERT INTO posts VALUES(?,?,?,'inspect',?,NULL,NULL,?)").run(uid,binding,dest,token,now+300000);
   return commit({status:'browser',action:'inspect',url:p.url,title:p.title,body:p.body,token});
  }
  if(!row||row.token!==e.token||!['inspect','fill','issued'].includes(row.phase)||
     e.type!==({inspect:'observed',fill:'filled',issued:'verify'})[row.phase])return stop('stale');
  const v=e.screen;
  const target=v&&typeof v.tab==='string'&&v.tab&&v.tab.length<=128&&(!row.tab||row.tab===hash(v.tab))&&
   v.title===p.title&&check.sameTarget(p.url,v.url)&&v.complete===true&&
   Number.isSafeInteger(v.users)&&v.users>=0&&Number.isSafeInteger(v.matches)&&v.matches>=0&&v.matches<=v.users;
  const change=(phase,status,extra={})=>{
   const token=randomUUID();
   db.prepare('UPDATE posts SET phase=?,token=?,tab=?,baseline=? WHERE id=?')
    .run(phase,token,row.tab??(target?hash(v.tab):null),row.baseline??(target?v.users:null),uid);
   return commit({status,retry:false,...(status==='browser'?{token}:{}),...extra});
  };
  if(proof){
   // Never issue a second click, including after a lost acknowledgement.
   if(target&&v.users===row.baseline+1&&v.matches===1&&v.lastUser===p.body)
    return change('posted','posted',{key});
   return {status:'uncertain',retry:false,readOnly:true};
  }
  if(!target||now>row.expires||row.phase==='fill'&&v.users!==row.baseline)
   return change('stopped','stopped',{reason:'changed'});
  if(v.matches)return change('already_visible','already_visible');
  if(v.busy!==false||v.enabled!==true||v.draft!==(row.phase==='inspect'?'':p.body))
   return change('stopped','stopped',{reason:'not_ready'});
  if(row.phase==='inspect')return change('fill','browser',{action:'fill',body:p.body});
  if(v.sendEnabled!==true)return change('stopped','stopped',{reason:'not_ready'});
  // Commit BEFORE handing control back to the approved UI. No durable retry.
  return change('issued','browser',{action:'click_once',body:p.body,verifyOnlyAfter:true});
 }finally{db.close()}
}
module.exports=step;
if(require.main===module){
 try{console.log(JSON.stringify(step(JSON.parse(readFileSync(0,'utf8')))))}
 catch{console.log(JSON.stringify(stop('validation')))}
}
