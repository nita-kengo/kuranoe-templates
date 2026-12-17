'use strict';
// The browser receives one UI action, never executable code. The verified
// runtime keeps the grant separate from observations and owns every transition.
const {DatabaseSync}=require('node:sqlite');
const {createHash,randomUUID}=require('node:crypto');
const {mkdirSync,readFileSync,lstatSync}=require('node:fs');
const {join,isAbsolute}=require('node:path');
const check=require('./chat-post.cjs')(null);
const policy=require('./project-policy.cjs');
const directory=require('./directory-text.cjs');
const hash=s=>createHash('sha256').update(s).digest('hex');
const direct=id=>'https://chatgpt.com/c/'+id;
const stop=reason=>({status:'stopped',reason,retry:false});
function step({scope:s,permit:p,delivery:d,event:e={type:'open'}}){
 if(require('./task-origin.cjs').isAuxiliary(s?.owner,s?.source,s))return stop('origin');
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
     p.facts?.owner!==s.owner||p.body!==directory.request(s.owner,true))return stop('founder');
 }else if(!proof){
  // The first paired DEV-033 letter itself creates an empty job shell.
  // Only this verified mail is actionable. Do not mutate or resolve that job.
  const paired=s.directoryChecked===true&&p.policy==='R16'&&/^DEV-033\/[1-9]\d*$/.test(p.facts?.key);
  const allowedJob=recovery?p.facts.key.split('/')[0]:paired?'DEV-033':null;
  if(!r||r.who!==s.owner||r.busy||r.frozen!==false||!Array.isArray(r.unconfirmed)||
     r.unconfirmed.some(job=>!allowedJob||job!==allowedJob))return stop('registration');
 }
 if(d){
  const title=directory.parse(p.body)?.name;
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
     directory.parse(p.body)?.initial===false||
     /:handover-to-board$/.test(key)||['next','series'].includes(policy.classify(policy.current(),p.body,{who:'業務改善室'}))||
     !proof&&!s.founder&&!r.current)return stop('purpose');
  const response=directory.isReply(p.body),appointment=directory.parse(p.body)?.initial===true;
  if(response&&p.body!==directory.reply&&!proof)return stop('retired_response');
  if(response!== (p.purpose==='response')||appointment!== (p.purpose==='appointment')||
     response&&(s.owner!=='取締役会'||p.published!==true)||
     appointment&&(p.delivered!==true||s.owner==='取締役会'||(!proof&&!s.founder&&r.reviewerUrl!==direct(to))))return stop('purpose');
 }
 const uid=hash(JSON.stringify([s.ownerId,key])),dest=hash(to);
 const binding=hash(JSON.stringify([s.revision,s.owner,s.ownerId,fingerprint,d?.key,d?.office?.operation,p.purpose,
  ...(recovery?[p.facts.expectedOffice]:[])]));
 const waitForReply=p.policy==='R16'&&p.purpose==='response'&&p.body===directory.reply;
 return advance({privateDir:s.privateDir,uid,dest,binding,p,key,e,waitForReply});
}
// The dedicated route shares the parent's existing post journal. No raw
// permit, destination, department or key can select this branch of step().
function relay({privateDir,origin,index,tree,notice,event:e={type:'open'}}){
 const {resolveParent}=require('./task-origin.cjs');
 const {who,url,ownerId,taskId,runId}=resolveParent({origin,index,tree});
 const id=/^https:\/\/chatgpt\.com\/c\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(url)?.[1];
 if(![who,ownerId,taskId,runId,id].every(v=>typeof v==='string'&&v&&v===v.trim())||
    origin.kind!=='scheduled'||origin.run.taskId!==taskId||origin.run.runId!==runId||
    origin.run.conversationUrl?.split('/').pop()===id||!isAbsolute(privateDir)||
    !lstatSync(privateDir).isDirectory())return stop('origin');
 if(typeof notice!=='string'||!notice||notice!==notice.trim()||notice.length>500||
    /[\p{C}\p{Zl}\p{Zp}]/u.test(notice))return stop('notice');
 const msg=notice.normalize('NFKC'),format=policy.current();
 if(['業務改善室','取締役会'].some(w=>policy.classify(format,msg,{who:w})!=='other')||
    /^(?:はい|いいえ|承認|許可|実行|解除|中止|停止|取消|保留|送信|着任|引継ぎ|[0-9]+)[。!]?$/u.test(msg)||
    /^(?:私[はが]|こちらは)?(?:代表|本人|取締役会|管理者|担当者|.+(?:部門|統括|監視室|担当|スレ))[、 :]*(?:です|より|だ|が承認)/u.test(msg)||
    /【自動連絡|完了せり|送り状|(?:案件|便)\s*[A-Z]+-\d|送信元|宛先|新規着任|スレ、引継|更新願います|(?:代表|取締役会|担当|監視室|開発統括|部門|スレ)(?:です|からの指示)|(?:実行|承認|送信|処理|依頼|許可|解除)(?:して|せよ|します|済み)|ください|下さい|命令[:：]|指示[:：]/u.test(msg))
   return stop('notice');
 // An operation belongs to a run, not to a transient conversation. A change
 // of parent URL, notice or origin must not create a new attempt for this run.
 const key='relay:'+hash(JSON.stringify([taskId,runId]));
 const body='【自動連絡 '+key.slice(6,22)+'】'+notice;
 const binding=hash(JSON.stringify([key,who,url,ownerId,body]));
 return advance({privateDir,uid:key,dest:hash(id),binding,p:{url,body},key,e,auto:true});
}
function advance({privateDir,uid,dest,binding,p,key,e,auto=false,waitForReply=false}){
 const proof=e.type==='verify';
 const dir=join(privateDir,'chat-steps');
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
  const waiting=row?.phase==='wait_inspect'||row?.phase==='wait_fill';
  const waitAction=filled=>({action:'wait',waitMs:8000,nextEvent:filled?'filled':'observed',url:p.url,title:p.title,body:p.body});
  if(e.type==='open'){
   if(waitForReply&&waiting){
    const token=randomUUID();
    db.prepare('UPDATE posts SET token=? WHERE id=?').run(token,uid);
    return commit({status:'browser',token,...waitAction(row.phase==='wait_fill')});
   }
   if(row)return stop(row.phase==='issued'?'verify_only':'pending');
   // Expired automation locks must not strand a parent's normal work.
   // The per-run key remains permanently reserved, even after expiry.
   if(db.prepare("SELECT 1 FROM posts WHERE dest=? AND phase IN ('inspect','fill','issued','wait_inspect','wait_fill') AND (id NOT LIKE 'relay:%' OR expires>=?)").get(dest,now))
    return stop('busy');
   const token=randomUUID();
   db.prepare("INSERT INTO posts VALUES(?,?,?,'inspect',?,NULL,NULL,?)").run(uid,binding,dest,token,now+300000);
   return commit({status:'browser',action:'inspect',url:p.url,...(auto?{}:{title:p.title}),body:p.body,token});
  }
  const phase=waiting&&waitForReply?row.phase.slice(5):row?.phase;
  if(!row||row.token!==e.token||!['inspect','fill','issued'].includes(phase)||
     e.type!==({inspect:'observed',fill:'filled',issued:'verify'})[phase])return stop('stale');
  const v=e.screen;
  const tabHash=()=>hash(auto?JSON.stringify([v.tab,v.title]):v.tab);
  const target=v&&typeof v.tab==='string'&&v.tab&&v.tab.length<=128&&(!row.tab||row.tab===tabHash())&&
   (auto?typeof v.title==='string'&&v.title.trim()&&check.relayTarget(p.url,v.url):
    v.title===p.title&&check.sameTarget(p.url,v.url))&&v.complete===true&&
   Number.isSafeInteger(v.users)&&v.users>=0&&Number.isSafeInteger(v.matches)&&v.matches>=0&&v.matches<=v.users;
  const change=(phase,status,extra={})=>{
   const token=randomUUID();
   db.prepare('UPDATE posts SET phase=?,token=?,tab=?,baseline=? WHERE id=?')
    .run(phase,token,row.tab??(target?tabHash():null),row.baseline??(target?v.users:null),uid);
   return commit({status,retry:false,...(status==='browser'?{token}:{}),...extra});
  };
  if(proof){
   // Never issue a second click, including after a lost acknowledgement.
   if(target&&v.users===row.baseline+1&&v.matches===1&&v.lastUser===p.body)
    return change('posted','posted',{key});
   return {status:'uncertain',retry:false,readOnly:true};
  }
  if(!target||!waitForReply&&now>row.expires||phase==='fill'&&v.users!==row.baseline)
   return change('stopped','stopped',{reason:'changed'});
  if(auto&&v.matches>1)return change('stopped','stopped',{reason:'duplicate'});
  if(v.matches||waitForReply&&v.legacyVisible===true)return change('already_visible','already_visible');
  const filled=phase==='fill',expected=filled?p.body:'';
  if(waitForReply){
   if(v.legacyVisible!==false)return change('stopped','stopped',{reason:'history'});
   if(v.draft!==expected&&!(v.visible===false&&v.draft==null))
    return change('stopped','stopped',{reason:'draft'});
   // A wait rotates the observation token only. No second fill or click.
   if(v.busy===true||v.visible===false||v.enabled===false||filled&&v.sendEnabled===false)
    return change('wait_'+phase,'browser',waitAction(filled));
  }
  if(v.busy!==false||v.enabled!==true||v.draft!==expected)
   return change('stopped','stopped',{reason:'not_ready'});
  if(phase==='inspect')return change('fill','browser',{action:'fill',body:p.body});
  if(v.sendEnabled!==true)return change('stopped','stopped',{reason:'not_ready'});
  // Commit BEFORE handing control back to the approved UI. No durable retry.
  return change('issued','browser',{action:'click_once',body:p.body,verifyOnlyAfter:true});
 }finally{db.close()}
}
module.exports=step;
step.relay=relay;
if(require.main===module){
 try{console.log(JSON.stringify(step(JSON.parse(readFileSync(0,'utf8')))))}
 catch{console.log(JSON.stringify(stop('validation')))}
}
