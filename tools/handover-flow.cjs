// handover-reviewed 7a5a1fd750d71447620fa5446ca332dca079effe139b7d2a407b65569bcedb97
// Loaded from the same verified commit as turn-call. Every observation comes
// from the host. Nothing here accepts a task, a receipt or a chat as a permit.
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const copy=x=>JSON.parse(JSON.stringify(x));
const stop=(reason,extra={})=>({status:'review',reason,retry:false,...extra});
const validOperation=id=>/^[0-9a-f]{64}$/.test(id);
const direct=/^https:\/\/chatgpt\.com\/c\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;

// Reduce the project list only after checking for duplicates and redirects.
// verifySuccession in the ledger still checks the actual directory and history.
function successorEvidence({binding,origin,project,successor,confirmedTitle,observation:o}){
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
function inbox(state,{pending,letters}){
 if(!Array.isArray(letters)||pending!==letters.length||!Number.isSafeInteger(pending)||
    new Set(letters.map(l=>l.key)).size!==pending)throw Error('受信結果の欠落');
 const all=letters.map(({key,sender,subject,original})=>{
  if(!key||!sender||!subject||!original)throw Error('受信原文の欠落');
  return {key,sender,subject,original};
 });
 if(same(state.shownMail,all))return {sameInbox:true};
 const before=state.shownMail;
 state.shownMail=all;
 const format=({key,sender,subject})=>[key,sender,subject];
 if(!before)return {headers:all.map(format)};
 const prior=new Map(before.map(l=>[l.key,l]));
 const delta=all.filter(l=>!same(l,prior.get(l.key)));
 const keys=new Set(all.map(l=>l.key)),removed=before.filter(l=>!keys.has(l.key));
 const order=before.filter(l=>keys.has(l.key)).map(l=>l.key);
 const ids=all.map(l=>l.key);
 return {headers:delta.map(format),...(removed.length?{removedMail:removed.map(l=>l.key)}:{}),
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
  body:successor+'スレ、引継いたします。更新願います。'};
}
async function run({state,turn,step,data,reopen,guard}){
 const {binding,origin,context}=state.options,h=origin?.succession;
 if(step==='resume'){
  const view=await turn.inspect('resume',undefined,state.seen),out=display(state,view);
  if(data.key!==undefined)out.publication=/^DEV-033\/[1-9]\d*$/.test(data.key)&&
    view.resume.current===true&&view.resume.url==='registered'&&view.resume.noticeForCurrent===data.key?
    'confirmed':'unconfirmed';
  return out;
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
 if(r.frozen||r.linkCheck?.reviewer!==target||!direct.test(r.reviewerUrl)||summary.alerts||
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
 const out={status:'active',office:proof,summary};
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

// Cumulative project pages only. No title inference and no raw user text
// in the result. Re-read from page one after reconnect or title correction.
module.exports.discover=async function discover(adapter,info){
 const {project,confirmedTitle:target,origin,prior}=info;
 if(!/^g-p-[a-f0-9]{32}$/.test(project)||!target||target!==info.successor||!Array.isArray(prior)||
    origin.kind!=='manual'||origin.designatedOwner!==info.binding?.who)return stop('identity');
 let rows=[];
 for(let page=0;page<100;page++){
  const r=await adapter.list(project);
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
 if(!/^DEV-033\/[1-9]\d*$/.test(key)||!Number.isSafeInteger(limit)||limit<1||limit>6||
    !Number.isSafeInteger(delay)||delay<1000||delay>30000||origin.kind!=='manual'||
    origin.designatedOwner!==binding.who||!direct.test(origin.conversationUrl)||origin.appointment||
    state.handover?.uncertain||state.handover?.delivery&&state.handover.delivery.key!==key)return stop('verification');
 const ready={kind:'manual',designatedOwner:origin.designatedOwner,conversationUrl:origin.conversationUrl};
 const inspect=async()=>{
  const active=await reopen(ready,{who:binding.who,url:ready.conversationUrl,ownerId:binding.ownerId,pins:binding.pins});
  const v=await active.inspect('resume',undefined,state.seen);
  const out=display(state,v);
  return out.current&&v.resume.noticeForCurrent===key&&v.resume.url==='registered'&&!out.alerts&&!out.frozen?
   {...out,key,publication:'confirmed'}:stop('notice',{key});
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
 return {status:'waiting',key,attempts:limit,retry:false};
};
