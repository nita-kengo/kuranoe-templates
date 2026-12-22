// handover-reviewed 2e3e3d43542e601cd08e8717ef1ce822e77e170a7b6e307a8c7c09c314b8b1c4
// Loaded from the same verified commit as turn-call. Every observation comes
// from the host. Nothing here accepts a task, a receipt or a chat as a permit.
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const copy=x=>JSON.parse(JSON.stringify(x));
// The private bundle injects the same committed classifier as Node uses.
const {isAuxiliary}=typeof taskOrigin==='undefined'?require('./task-origin.cjs'):taskOrigin;
const directory=typeof directoryText==='undefined'?require('./directory-text.cjs'):directoryText;
function taskContext(info){
 const {binding:b,origin,taskRegistry}=info,h=origin?.succession??info,o=h.observation;
 const task=(url,metadata)=>isAuxiliary(b?.who,url,metadata,taskRegistry);
 return task(b?.url,b)||task(origin?.conversationUrl,origin)||task(origin?.conversationUrl,info)||
  h!==info&&task(h.from,h)||o&&(task(o.conversationUrl,o)||o.opened&&task(o.opened.href,o.opened)||
   Array.isArray(o.rows)&&o.rows.some(r=>r?.name===h.successor&&task(r.href,r)));
}
const stop=(reason,extra={})=>({status:'review',reason,retry:false,...extra});
const validOperation=id=>/^[0-9a-f]{64}$/.test(id);
const direct=/^https:\/\/chatgpt\.com\/c\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;

// Reduce the project list only after checking for duplicates and redirects.
// verifySuccession in the ledger still checks the actual directory and history.
function successorEvidence(info){
 const {binding,origin,project,successor,confirmedTitle,observation:o}=info;
 if(taskContext(info))return stop('auxiliary');
 if(!binding?.who||!binding.ownerId||origin?.kind!=='manual'||origin.designatedOwner!==binding.who||
    origin.appointment||origin.succession||origin.acting||!successor||confirmedTitle!==successor||
    !/^g-p-[0-9a-f]{32}$/.test(project)||o?.project!==project||o.complete!==true||o.available===false||
    !Array.isArray(o.prior)||!o.prior.every(x=>typeof x==='string'&&direct.test(x))||
    !Array.isArray(o.rows)||!o.rows.every(r=>typeof r?.name==='string'&&r.name.trim()===r.name&&r.name&&
    !/[\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(r.name)&&typeof r.href==='string'))
  return stop('identity');
 const id=direct.exec(origin.conversationUrl)?.[1],opened=o.opened;
 const scoped=new RegExp('^https://chatgpt[.]com/g/'+project+'(?:-[a-z0-9-]+)?/c/'+id+'$');
 const hits=o.rows.filter(r=>r.name===successor||r.href.includes('/c/'+id));
 if(hits.some(r=>isAuxiliary(binding.who,r.href,r)))return stop('auxiliary');
 if(!id||hits.length!==1||hits[0].name!==successor||!scoped.test(hits[0].href)||origin.conversationUrl===binding.url||
    opened?.userMatched!==true||opened.name!==successor||opened.quoted||opened.forwarded||
    (opened.href!==origin.conversationUrl&&!scoped.test(opened.href))||o.prior.includes(origin.conversationUrl))
  return stop('conversation');
 const observation={project,complete:true,prior:o.prior,rows:[{name:successor,href:hits[0].href}],
  opened:{name:successor,href:opened.href,userMatched:true}};
 const succession={ownerId:binding.ownerId,project,successor,confirmedTitle,observation};
 return copy({status:'candidate',binding:{who:binding.who,url:binding.url,ownerId:binding.ownerId,pins:binding.pins,pending:true},
  origin:{kind:'manual',designatedOwner:binding.who,conversationUrl:origin.conversationUrl,succession}});
}

// Display only. Equality includes the unabridged original, order and sender.
function inbox(state,{pending,letters},full=false){
 if(!Array.isArray(letters)||pending!==letters.length||!Number.isSafeInteger(pending)||
    new Set(letters.map(l=>l.key)).size!==pending)throw Error('受信結果の欠落');
 const all=letters.map(row=>{
  const {key,sender,subject,original}=row;
  if(!key||!original||!full&&(!sender||!subject))throw Error('受信原文の欠落');
  return copy(row);
 });
 if(same(state.shownMail,all))return {sameInbox:true};
 const before=state.shownMail;
 state.shownMail=all;
 const format=full?({key,original,summary})=>({key,original,...(summary===undefined?{}:{summary})}):({key,sender,subject})=>[key,sender,subject];
 const field=full?'letters':'headers';
 if(!before)return {[field]:all.map(format)};
 const prior=new Map(before.map(l=>[l.key,l]));
 const delta=all.filter(l=>!same(l,prior.get(l.key)));
 const keys=new Set(all.map(l=>l.key)),removed=before.filter(l=>!keys.has(l.key));
 const order=before.filter(l=>keys.has(l.key)).map(l=>l.key);
 const ids=all.map(l=>l.key);
 return {[field]:delta.map(format),...(removed.length?{removedMail:removed.map(l=>l.key)}:{}),
  ...(!same(order.concat(delta.filter(l=>!prior.has(l.key)).map(l=>l.key)),ids)?{mailOrder:ids}:{})};

}
function display(state,v){
 const {jobs,resume,alerts,repositories}=v;
 if(v.status!=='checked'||resume?.who!==state.options.binding.who||!Array.isArray(jobs)||
    !Array.isArray(resume.unconfirmed)||!Array.isArray(resume.frozenJobs)||
    !Array.isArray(resume.versions)||resume.versions.length!==3||!resume.versions.every(Number.isSafeInteger)||
    !v.cursor||!repositories||v.incomplete?.length||resume.busy||
    (state.options.binding.who==='開発統括'&&(!alerts||alerts.status!=='checked'||!Array.isArray(alerts.fresh))))
  throw Error('再照合が必要');
 const old=state.resume;
 const out={status:'checked',pending:v.pending,...inbox(state,v),versions:resume.versions,
  current:resume.current,remaining:jobs.length+resume.unconfirmed.length};
 const prev=new Map((old?.jobs??[]).map(j=>[j.job,j]));
 const changed=jobs.filter(j=>!same(j,prev.get(j.job)));
 for(const j of jobs)prev.delete(j.job);
 if(changed.length)out.jobs=changed.map(({version,...j})=>Object.fromEntries(Object.entries(j).filter(([,v])=>v!=null)));
 if(prev.size)out.removed=[...prev.keys()];
 for(const k of ['unconfirmed','frozenJobs','frozen','url','notice','linkCheck','reviewerUrl'])
  if(!same(old?.resume[k],resume[k]))out[k]=resume[k];
 if(!same(old?.repositories,repositories))out.repositories=repositories;
 if(alerts?.fresh.length){out.alerts=alerts;state.seen.push(...alerts.fresh)}
 state.resume=copy(v);
 return out;
}
function receiptOk(r,d,who){
 const a=r.delivery;
 return r.status==='verified'&&validOperation(r.operation)&&a?.state==='delivered'&&a.rechecked===true&&
  a.key==='DEV-033/'+d.number&&a.stamps?.length===2&&[who,d.to[0]].every(n=>a.stamps.some(([name,v])=>n===name&&Number.isSafeInteger(v)))&&
  a.original===['案件 DEV-033 ／ 便 '+String(d.number).padStart(2,'0')+' ／ 未処理','送信元　'+who,
   '宛先　'+d.to[0],'件名　'+d.subject,d.body].join('\n');
}
// Only a proposal for the separate, authorized UI host. No automatic post.
function notification(origin,reviewerUrl,key){
 const {project,successor}=origin.succession;
 const scoped=u=>u.replace('/c/','/g/'+project+'/c/');
 if(origin.designatedOwner==='取締役会'||!direct.test(reviewerUrl)||reviewerUrl===origin.conversationUrl)return null;
 return {key:key+':handover-to-board',source:scoped(origin.conversationUrl),url:scoped(reviewerUrl),
  body:directory.request(successor)};
}
async function run({state,turn,step,data,reopen,guard}){
 const {binding,origin,context}=state.options,h=origin?.succession;
 if(taskContext(state.options))return stop('auxiliary');
 if(step==='completeHandover')return complete({state,turn,data,guard});
 if(step==='resume'){
  const view=await readReview(turn,state),out=display(state,view);
  if(data.key!==undefined)out.publication=/^DEV-033\/[1-9]\d*$/.test(data.key)&&
    view.resume.current===true&&view.resume.url==='registered'&&view.resume.noticeForCurrent===data.key?
    'confirmed':'unconfirmed';
  const key=data.key===undefined?view.resume.noticeForCurrent:data.key;
  if(out.publication==='confirmed')out.notice=view.resume.notice;
  return {...out,...followUp(state,view,key)};
 }
 if(!h||origin.kind!=='manual'||!binding.pending||binding.ownerId!==h.ownerId||binding.who!==origin.designatedOwner||
    !h.successor||h.successor!==h.confirmedTitle||!direct.test(origin.conversationUrl)||
    h.observation?.opened?.userMatched!==true||h.observation.opened.quoted||h.observation.opened.forwarded)
  return stop('confirmation');
 const opt=state.handover,execute=data.mode==='execute';
 if(data.mode!==undefined&&!execute&&data.mode!=='preview')return stop('mode');
 if(opt?.delivery||opt?.uncertain)return stop('reconcile',{key:opt.delivery?.key,operation:opt.operation});
 if(execute&&(!opt||!same(origin,data.origin)||data.activate!==true||
    (data.deliver!==undefined&&typeof data.deliver!=='boolean')||
    (data.deliver===true&&(!opt.request||!same(opt.request,data.reviewed)))))return stop('approval');
 const {project,previous,successor,confirmedTitle,observation}=h;
 const {succession,...directOrigin}=origin;
 if(successorEvidence({binding,origin:directOrigin,project,successor,confirmedTitle,observation}).status!=='candidate')return stop('identity');
 const fields={mode:'start',project,...(previous===undefined?{}:{previous}),successor,confirmedTitle,observation};
 // Never borrow a newer predecessor when the host already supplied a fence.
 const t=execute?await reopen({...origin,succession:{...h,expectedOffice:opt.expectedOffice}}):turn;
 const seq=await t.sequence('DEV-033');
 if(!Number.isSafeInteger(seq.number)||seq.number<1)return stop('sequence',
  seq.owner===binding.who?{operation:seq.operation,inspect:'successorRecovery'}:{});
 const {snapshot,preview:p}=await t.prepareHandover({...fields,number:seq.number},state.seen);
 const summary=display(state,snapshot),r=snapshot.resume;
 const target=binding.who==='取締役会'?'開発統括':'取締役会';
 if(r.frozen||r.linkCheck?.reviewer!==target||!direct.test(r.reviewerUrl)||isAuxiliary(target,r.reviewerUrl,r,state.options.taskRegistry)||summary.alerts||
    !(r.expectedOffice===null||validOperation(r.expectedOffice))||
    (h.expectedOffice!==undefined&&h.expectedOffice!==r.expectedOffice))
  return stop('registration',{summary});
 const existing=p.status==='existing'&&/^DEV-033\/[1-9]\d*$/.test(p.key)&&p.request===null;
 const d=p.request?.data;
 if(!existing&&!(p.status==='matched'&&p.url===origin.conversationUrl&&p.request?.action==='send'&&
    d?.caseId==='DEV-033'&&d.number===seq.number&&same(d.to,[target])))return stop('declaration',{summary});
 const proposal=copy({expectedOffice:r.expectedOffice,request:p.request,key:p.key,reviewerUrl:r.reviewerUrl,
  cursor:snapshot.cursor,versions:r.versions});
 if(!execute){
  state.handover=proposal;
  return {status:existing?'existing':'preview',summary,...(existing?{key:p.key}:{request:p.request})};
 }
 if(!same(opt,proposal))return stop('changed',{summary});
 guard('takeOffice');
 const office=await t.takeOffice(context.stamp);
 if(!['verified','active'].includes(office.status)||!validOperation(office.operation)){
  state.handover={...proposal,uncertain:true,operation:office.operation};
  guard(null);return stop('office',{summary,operation:office.operation,diagnostic:office.diagnostic?.code});
 }
 guard(null);
 const proof={status:office.status,operation:office.operation,version:office.version};
 if(office.currentRole)proof.currentRole=office.currentRole;
 state.handover={...proposal,office:proof};
 const out={status:'active',office:proof,summary,canAskCommand:false};
 if(!same(office.repositories,snapshot.repositories))out.repositories=office.repositories;
 if(existing)return {...out,notice:'existing',key:p.key,retry:false};
 if(!data.deliver)return {...out,notice:'unsent'};
 // A change, race, lost reply or new mail forces review, never another send.
 const fresh=await t.prepareHandover({...fields,number:seq.number},state.seen);
 const post=display(state,fresh.snapshot),next=fresh.snapshot.resume;
 if(!same(fresh.preview.request,p.request)||fresh.preview.status!=='matched'||next.expectedOffice!==office.operation||
    next.reviewerUrl!==proposal.reviewerUrl||fresh.snapshot.cursor!==proposal.cursor||post.alerts||
    !same(next.versions,[r.versions[0],r.versions[1],office.version]))
  return stop('office-active-review',{office:proof,summary:post});
 guard('send');
 const result=await t.apply(fresh.preview.request);
 if(!receiptOk(result,d,binding.who)){
  state.handover.uncertain=true;state.handover.operation=result.operation;
  guard(null);return stop('reconcile',{office:proof,operation:result.operation,key:result.key,diagnostic:result.diagnostic?.code});
 }
 const {delivery,operation}=result;
 state.handover={...state.handover,delivery,operation};
 guard(null);
 return {...out,status:'delivered',summary:post,key:delivery.key,original:delivery.original,stamps:delivery.stamps,
  post:notification(origin,next.reviewerUrl,delivery.key)};
}
module.exports={inbox,run,successor:successorEvidence};

// The host supplies evidence of the previous conversation and actual outputs.
// No text in an envelope or a job is ever interpreted as an instruction here.
const readReview=(turn,state)=>turn.inspect('resume',undefined,state.seen,undefined,undefined,undefined,true);
const present=x=>typeof x==='string'&&x.trim().length>0;
function currentOwner(state){
 const {origin:o,binding:b,context:c}=state.options;
 return o?.kind==='manual'&&!taskContext(state.options)&&o.designatedOwner===b.who&&o.conversationUrl===b.url&&direct.test(b.url)&&
  !b.pending&&!o.acting&&!o.succession&&!o.appointment&&!o.stopped&&!o.revoked&&!o.test&&
  !c.quoted&&!c.inEnvelope&&!c.awaitingNumber&&!state.handover?.uncertain;
}
function followUp(state,v,key,ending=false){
 const r=v.resume,prior=state.follow;
 delete state.follow;
 const no={canAskCommand:false};
 if(!/^DEV-033\/[1-9]\d*$/.test(key)||r.current!==true||r.url!=='registered'||r.noticeForCurrent!==key||
    r.frozen||!validOperation(r.expectedOffice)||!validOperation(r.noticeDigest)||
    !direct.test(r.predecessor)||isAuxiliary(r.who,r.predecessor,r,state.options.taskRegistry)||r.predecessor===state.options.origin.conversationUrl||
    ![r.receiptReview,r.finished,r.reservations].every(Array.isArray)||typeof r.reviewed!=='boolean'||
    prior&&prior.operation!==r.expectedOffice)return {...no,followUp:{status:'recheck'}};
 const active=[],waiting=[],protectedJobs=[],other=[],unknown=[...r.unconfirmed];
 const locked=new Set([...r.frozenJobs,...v.jobs.filter(j=>['凍結','本人判断待ち'].includes(j.state)).map(j=>j.job)]);
 for(const j of v.jobs){
  if(j.state==='完了')continue;
  if(j.assignee&&j.assignee!==r.who)other.push(j.job);
  else if(locked.has(j.job)||locked.has(j.job.split('/')[0]))protectedJobs.push(j.job);
  else if(!j.assignee||j.state==='状態未確認')unknown.push(j.job);
  else if(['確認待ち','保留'].includes(j.state)&&j.hold&&j.resume)waiting.push(j.job);
  else active.push(j.job);
 }
 // Use the full owner view, not display deltas. A disappeared or reassigned
 // action needs an actual owner completion record before it can be closed.
 const required=[...new Set([...(prior?.required??[]),...active])];
 const missing=required.filter(id=>!active.includes(id)&&!r.finished.includes(id));
 const receipts=r.receiptReview.map(x=>x.key);
 const refs=[...new Set([...(prior?.refs??[]),...required,...unknown,...waiting,...protectedJobs,
  ...receipts.map(k=>'receipt:'+k)])];
 const repository=v.repositories.status;
 const checkpoint={operation:r.expectedOffice,key,notice:r.noticeDigest,versions:r.versions,cursor:v.cursor,repository};
 const blocked=active.length||missing.length||r.reservations.length||v.alerts?.fresh.length;
 const covered=Array.isArray(r.reviewedRefs)&&refs.every(k=>r.reviewedRefs.includes(k)||r.finished.includes(k));
 const rechecked=prior?.rechecked&&same(prior.checkpoint,checkpoint)&&same(prior.refs,refs);
 const verified=!!(r.reviewed&&(covered||rechecked)&&currentOwner(state)&&!blocked);
 const status=active.length?'continue':blocked?'recheck':verified?'verified':'review';
 const ready=!!(ending&&verified&&prior?.verified&&same(prior.checkpoint,checkpoint));
 state.follow=copy({operation:r.expectedOffice,required,refs,checkpoint,verified,rechecked:!!rechecked});
 return {canAskCommand:ready,followUp:{status,checkpoint,predecessor:r.predecessor,active,missing,unknown,
  waiting,protectedJobs,other,receipts,reservations:r.reservations,unreceived:v.letters.map(l=>l.key),refs}};
}
async function complete({state,turn,data,guard}){
 const old=state.follow;
 if(!currentOwner(state)||!old||!same(old.checkpoint,data?.checkpoint))return stop('checkpoint');
 const v=await readReview(turn,state),out=display(state,v);
 const {key,operation}=old.checkpoint,plan=followUp(state,v,key),f=plan.followUp;
 const result={...out,...plan};
 const reject=reason=>stop(reason,{summary:result,canAskCommand:false});
 if(!same(old.checkpoint,f.checkpoint)||!same(old.refs,f.refs))return reject('changed');
 if(f.status==='verified')return result;
 if(f.status!=='review'||state.command==='next'&&v.pending)return reject('unfinished');
 const {predecessor,instructions,operations,artifacts,findings,remaining,additional,independent}=data;
 if(!['verified','unregistered'].includes(f.checkpoint.repository)&&!present(independent))return reject('repository');
 if(predecessor!==f.predecessor||![instructions,operations,artifacts].every(present)||
    !Array.isArray(remaining)||remaining.length||!Array.isArray(additional)||
    !additional.every(k=>v.resume.finished.includes(k))||!Array.isArray(findings)||findings.length!==f.refs.length)
  return reject('evidence');
 for(const ref of f.refs){
  const found=findings.filter(x=>x?.ref===ref);
  if(found.length!==1||!present(found[0].evidence))return reject('evidence');
  const {job,reason}=found[0];
  // A job that has work left may not be dismissed as informational. Waiting
  // rows outside the interrupted work and protected rows retain their state.
  if(old.required.includes(ref)&&!v.resume.finished.includes(ref))return reject('unfinished');
  if(job!==undefined?!v.resume.finished.includes(job):
     !v.resume.finished.includes(ref)&&!['対象外','情報のみ'].includes(reason))return reject('evidence');
 }
 // If the marker was already saved and new work arrived before end,
 // require evidence for the new scope too. Never replay the saved write.
 if(v.resume.reviewed){
  state.follow.rechecked=true;
  return {...out,...followUp(state,v,key)};
 }
 // One private, version-fenced review record. No arbitrary record fields,
 // no changes to source jobs and no mail acceptance, release or retransmit.
 const event='handover-review-'+operation;
 const record={event,job:'DEV-033/'+event,kind:'引継ぎ点検',expected:null,state:'完了',
  text:JSON.stringify({key,instructions,operations,artifacts,additional,independent,
   findings:findings.map(({ref,job,reason,evidence})=>({ref,job,reason,evidence}))}),
  decision:v.resume.versions.join('/')};
 guard('completeHandover');
 const saved=await turn.review(v).commit({records:[record]});
 if(saved.status!=='verified'||saved.ownerVersion!==v.resume.versions[2]+1){
  state.handover={uncertain:true,operation:saved.operation};
  guard(null);return stop('reconcile',{operation:saved.operation,canAskCommand:false});
 }
 const after=await readReview(turn,state),summary=display(state,after);
 const check=followUp(state,after,key);
 guard(null);
 if(!after.resume.finished.includes(record.job)||after.resume.versions[2]!==saved.ownerVersion||
    check.followUp.status!=='verified'||!same(after.resume.versions.slice(0,2),v.resume.versions.slice(0,2))){
  delete state.follow;return stop('recheck',{summary,canAskCommand:false});
 }
 return {...summary,...check};
}
module.exports.finish=async function finish(state,turn){
 if(!currentOwner(state)||!state.follow)return {canAskCommand:false};
 const v=await readReview(turn,state),summary=display(state,v);
 const result=followUp(state,v,state.follow.checkpoint.key,true);
 return {...result,...(summary.alerts||!summary.sameInbox?{recheck:summary,canAskCommand:false}:{})};
};


// Cumulative project pages only. No title inference and no raw user text
// in the result. Re-read from page one after reconnect or title correction.
module.exports.discover=async function discover(adapter,info){
 const {project,confirmedTitle:target,origin,prior}=info;
 if(taskContext(info))return stop('auxiliary');
 if(!/^g-p-[a-f0-9]{32}$/.test(project)||!target||target!==info.successor||!Array.isArray(prior)||
    origin.kind!=='manual'||origin.designatedOwner!==info.binding?.who)return stop('identity');
 let rows=[];
 for(let page=0;page<100;page++){
  const r=await adapter.list(project);
  if(isAuxiliary(info.binding.who,r?.conversationUrl,r)||Array.isArray(r?.rows)&&
     r.rows.some(x=>x?.name===target&&isAuxiliary(info.binding.who,x.href,x)))return stop('auxiliary');
  if(r?.project!==project||!Array.isArray(r.rows)||r.rows.length<=rows.length||r.rows.length>10000||
     rows.some((x,i)=>r.rows[i].name!==x.name||r.rows[i].href!==x.href))return stop('changed');
  rows=r.rows.map(({name,href})=>({name,href}));
  if(r.complete===true){
   const found=rows.filter(x=>x.name===target);
   if(found.length!==1||!direct.test(origin.conversationUrl))return stop('title');
   const id=direct.exec(origin.conversationUrl)[1],link=found[0].href;
   if(!new RegExp('^https://chatgpt[.]com/g/'+project+'(?:-[a-z0-9-]+)?/c/'+id+'$').test(link)||
      rows.filter(x=>typeof x.href==='string'&&x.href.includes('/c/'+id)).length!==1||prior.includes(origin.conversationUrl))
     return stop('conversation');
   const opened=await adapter.open(link,target);
   return successorEvidence({...info,observation:{project,prior,complete:true,rows,opened}});
  }
  if(r.complete!==false||r.more!==true)break;
  await adapter.more(project);
 }
 return stop('incomplete');
};

// The old binding is never promoted. Re-open with the independently observed
// conversation, and require its specific verified notice at the new office.
module.exports.publication=async function publication({turn,state,reopen,key,limit=3,delay=3000,sleep}){
 const {binding,origin}=state.options;
 if(taskContext(state.options))return stop('auxiliary');
 if(!/^DEV-033\/[1-9]\d*$/.test(key)||!Number.isSafeInteger(limit)||limit<1||limit>6||
    !Number.isSafeInteger(delay)||delay<1000||delay>30000||origin.kind!=='manual'||
    origin.designatedOwner!==binding.who||!direct.test(origin.conversationUrl)||origin.appointment||
    state.handover?.uncertain||state.handover?.delivery&&state.handover.delivery.key!==key)return stop('verification');
 const ready={kind:'manual',designatedOwner:origin.designatedOwner,conversationUrl:origin.conversationUrl};
 const inspect=async()=>{
  const active=await reopen(ready,{who:binding.who,url:ready.conversationUrl,ownerId:binding.ownerId,pins:binding.pins});
  const v=await readReview(active,state);
  const out=display(state,v);
  return out.current&&v.resume.noticeForCurrent===key&&v.resume.url==='registered'&&!out.alerts&&!v.resume.frozen?
   {...out,key,publication:'confirmed',...followUp(state,v,key)}:stop('notice',{key});
 };
 if(origin.conversationUrl===binding.url&&!origin.acting&&!origin.succession)return inspect();
 const stamp=state.resume?.resume?.versions;
 if(!stamp||!state.handover?.delivery||!state.handover.office)return stop('resume',{key});
 for(let i=0;i<limit;i++){
  if(i)await sleep(delay);
  const change=await turn.changed(stamp);
  if(change==='unknown')return stop('unconfirmed',{key});
  if(change==='changed'){
   try{return await inspect()}catch{return stop('recheck',{key})}
  }
 }
 return {status:'waiting',key,attempts:limit,retry:false,canAskCommand:false};
};

// Only choose a new connection. checkOffice must verify the installed holder
// against the live sealed database again, both on begin and on dispatch.
module.exports.businessOrigin=function(state,data){
 const {binding:b,origin:o,context:c,message}=state.options;
 if(!state.brief||state.command!=='other'||data.authorized!==true||state.handover?.uncertain||
    taskContext(state.options)||o.kind!=='manual'||o.designatedOwner!==b.who||!direct.test(o.conversationUrl)||
    o.appointment||o.test||o.stopped||o.revoked||c.readOnly||c.stop||c.quoted||c.inEnvelope||c.awaitingNumber||
    b.titleHint||directory.isReply(message)||/^(通常交代届|後継URL補足|組織図の事前通知)/u.test(data.subject)||
    /^(?:一括)?交代照合　/m.test(data.body))return;
 if(!o.succession)return currentOwner(state)||o.acting===true&&b.pending===true&&b.url!==o.conversationUrl?o:undefined;
 if(o.acting||!b.pending||b.url===o.conversationUrl||o.succession.ownerId!==b.ownerId||
    o.succession.from&&o.succession.from!==b.url)return;
 const {succession,...source}=o;
 return {...source,acting:true};
};
