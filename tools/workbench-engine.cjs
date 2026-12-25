'use strict';
// Adapted from AWB pilot1 (share, ledger and feedback). The verified common
// bundle binds the revision instead of the old standalone host pin. The
// current owner may also inspect a next snapshot. Only fresh alerts block.
const share=((module)=>{
'use strict';
// One host read, one observer, no cache. Caller keeps ownership of the full result.
// A new immutable boundary token is required after any change, including ABA.
// Stateless, three-valued preview only. Full reminder sessions stay separate.
function decision(kind,elapsed){
  if(!Number.isSafeInteger(elapsed)||elapsed<0||elapsed>=60000)return {action:'review'};
  switch(kind){
    case 'runnable':return {action:'continue',signal:'none'};
    case 'independent':return {action:'continue',signal:'independent'};
    case 'waiting':return {action:'explain_wait',signal:'none'};
    default:return {action:'review'};
  }
}
module.exports=async function share({read,current,project,preview,clock}){
  let stamp, t0, last;
  const review={action:'review'};
  try {stamp=current();t0=last=clock()} catch {stamp=null}
  // Host exceptions propagate unchanged. Never retry the host read.
  const view=await read();
  const finish=advice=>({view,advice});
  try {
    function age(){
      const n=clock();
      if(!stamp||typeof stamp!=='object'||!Object.isFrozen(stamp)||stamp!==current()||
         !Number.isSafeInteger(t0)||!Number.isSafeInteger(n)||n<last||n-t0>=60000)
        throw Error('stale');
      last=n;
      return n-t0;
    }
    age();
    const kind=project(view);
    if(!['runnable','independent','waiting'].includes(kind))return finish(review);
    const elapsed=age(), expected=decision(kind,elapsed);
    // No tool call is needed for the stateless deterministic contract.
    // The optional reference is for compatibility verification only.
    const result=preview===undefined?expected:await preview({kind,elapsed});
    age();
    if(result?.action!==expected.action||result?.signal!==expected.signal)return finish(review);
    return finish(expected);
  }catch{return finish(review)}
};

module.exports.decision=decision;

return module.exports;})({});
const ledger=((module)=>{
'use strict';
// Only the verified host provides the binding and plan. No action grants.
module.exports=function ledger(start,v,plan){
 const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
 const text=x=>typeof x==='string'&&x.trim().length>0;
 const clearAlerts=a=>a===undefined||a?.status==='checked'&&Number.isSafeInteger(a.count)&&a.count>=0&&Array.isArray(a.fresh)&&a.fresh.length===0;
 const clear=x=>x?.status==='checked'&&hex(x.cursor)&&x.pending===0&&
   Array.isArray(x.letters)&&!x.letters.length&&!x.handoverDue&&clearAlerts(x.alerts)&&!x.acting&&
   !x.deferred&&!x.same&&!x.incomplete?.length;
 if(!clear(start)||!['other','next'].includes(start.command)||!clear(v)||!Array.isArray(v.closed)||v.closed.length||
   !Array.isArray(v.inboxVersions)||v.inboxVersions.length!==3||
   !v.inboxVersions.every(n=>Number.isSafeInteger(n)&&n>=0)||!Array.isArray(v.jobs)||
   !text(plan?.job)||!text(plan.owner)||typeof plan.assess!=='function')return;
 const found=v.jobs.filter(x=>x?.job===plan.job);
 if(found.length!==1)return;
 const j=found[0];
 if(j.assignee!==plan.owner||!hex(j.version))return;
 const mixed=j.state==='進行中'&&text(j.hold)&&text(j.resume)&&text(j.next);
 if(j.state==='進行中'&&j.hold===null&&j.resume===null&&text(j.next)||mixed){
   // Approval belongs to the currently observed row, not the job name.
   const observed=Object.freeze({job:j.job,assignee:j.assignee,version:j.version,
     state:j.state,next:j.next,hold:j.hold,resume:j.resume,
     versions:Object.freeze([...v.inboxVersions])});
   const a=plan.assess(observed);
   if(!a||a.version!==observed.version||a.next!==observed.next||
      a.readOnlyStep!==true||typeof a.blockedPeer!=='boolean')return;
   if(mixed){
    if(a.independentOfHold!==true||a.hold!==observed.hold||a.resume!==observed.resume)return;
    return 'independent';
   }
   return a.blockedPeer?'independent':'runnable';
 }
 if(['保留','確認待ち','本人判断待ち'].includes(j.state)&&text(j.hold)&&text(j.resume))return 'waiting';
};

return module.exports;})({});
const feedback=((module)=>{
'use strict';
// Only typed anonymous observations. No original text, URL, job or owner name.
const allowed={
 task:['handoff','ledger','verification','recovery','research','development','other'],
 state:['runnable','waiting','independent','done','review','unknown'],
 advice:['continue','explain_wait','report_done','review','none'],
 actual:['continue','explain_wait','report_done','review','unknown'],
 outcome:['helpful','unhelpful','unknown','none'],
 issue:['none','missed_check','extra_cue','wrong_completion','duplicate_action','stale_evidence','blocked_progress','other','unknown'],
 model:['sol','astra','instant','other','unknown']
};
const counts=['extraReads','extraCalls','cueChars','materialChars','manualInterventions','elapsedMs'];
const allowedFields=['id','task','state','advice','actual','outcome','issue','model',...counts];
function clean(x){
 if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!allowedFields.includes(k))||
    typeof x.id!=='string'||!/^[a-f0-9]{32}$/.test(x.id))throw Error('invalid observation');
 const y={id:x.id};
 for(const [k,values] of Object.entries(allowed)){
   if(!values.includes(x[k]))throw Error('unclassified '+k);
   y[k]=x[k];
 }
 for(const k of counts){
   if(x[k]!==null&&(!Number.isSafeInteger(x[k])||x[k]<0||x[k]>100000000))throw Error('invalid metric');
   y[k]=x[k];
 }
 // An unknown result is neither a verified success nor proof of a defect.
 if(y.actual==='unknown'&&(y.outcome==='helpful'||y.outcome==='unhelpful'))throw Error('unknown result');
 if(y.issue!=='none'&&y.issue!=='unknown'&&y.actual==='unknown')throw Error('unverified issue');
 if(y.outcome==='none'&&y.issue!=='none'&&y.issue!=='unknown')throw Error('inconsistent');
 return y;
}
function aggregate(rows){
 if(!Array.isArray(rows)||rows.length>1000)throw Error('limit');
 const seen=new Map(),cases=new Map(),metrics=Object.fromEntries(counts.map(k=>[k,{observed:0,total:0}]));
 const outcomes={helpful:0,unhelpful:0,unknown:0,none:0},byModel={};
 for(const raw of rows){
    const r=clean(raw),serialized=JSON.stringify(r);
    if(seen.has(r.id)){if(seen.get(r.id)!==serialized)throw Error('conflicting observation');continue;}
    seen.set(r.id,serialized);outcomes[r.outcome]++;
    byModel[r.model]=(byModel[r.model]||0)+1;
    for(const k of counts)if(r[k]!==null){metrics[k].observed++;metrics[k].total+=r[k];}
    if(!['none','unknown'].includes(r.issue)){
      const sample={task:r.task,state:r.state,advice:r.advice,actual:r.actual,issue:r.issue};
      const key=JSON.stringify(sample),v=cases.get(key)||{...sample,count:0};
      v.count++;cases.set(key,v);
    }
 }
 return {schema:1,engine:'0.3.1-pilot1',observations:seen.size,outcomes,byModel,metrics,
         regressionCandidates:[...cases.values()],actualTokens:null,quotaDelta:null};
}
// Minimal typed telemetry: no observation IDs, work IDs or free text.
function telemetry(raw,comment,revision){
 const r=clean(raw);
 if(typeof revision!=='string'||!/^[a-f0-9]{40}$/.test(revision)||/^0+$/.test(revision))throw Error('unverified revision');
 const note=comment===undefined?'none':comment;
 if(!['none','helpful','friction','proposal'].includes(note))throw Error('invalid comment kind');
 return {revision,task:r.task,model:r.model,outcome:r.outcome,issue:r.issue,comment:note,
  extraReads:r.extraReads,extraCalls:r.extraCalls};
}
function validTelemetry(x){
 const keys=['revision','task','model','outcome','issue','comment','extraReads','extraCalls'];
 return x&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k))&&
  typeof x.revision==='string'&&/^[a-f0-9]{40}$/.test(x.revision)&&!/^0+$/.test(x.revision)&&
  ['task','model','outcome','issue'].every(k=>allowed[k].includes(x[k]))&&
  ['none','helpful','friction','proposal'].includes(x.comment)&&
  ['extraReads','extraCalls'].every(k=>x[k]===null||Number.isSafeInteger(x[k])&&x[k]>=0&&x[k]<=100000000);
}
// Only already authorized, reviewed single-report comments. Receipt keys
// stay in the caller's scope, used solely to reject replay and conflict.
// Exact wording grouped; no inferred sentiment, auto-promotion or content execution.
function reviewComments(rows){
 if(!Array.isArray(rows)||rows.length>1000)throw Error('report limit');
 const seen=new Map(),groups=new Map();let rejected=0;
 for(const r of rows){
  const note=r?.report?.comment,receipt=r?.receipt;
  if(typeof receipt!=='string'||!receipt.trim()||receipt.length>128||
     r?.report?.observations!==1||!note||!['helpful','friction','proposal'].includes(note.kind)||
     typeof note.text!=='string'||note.text!==note.text.trim()||!note.text||
     [...note.text].length>80||/[\x00-\x1f\x7f\u2028\u2029@]|https?:|libfile_|\d{7}/iu.test(note.text)){rejected++;continue}
  const k=JSON.stringify([note.kind,note.text]);
  if(seen.has(receipt)){if(seen.get(receipt)!==k)throw Error('conflicting report');continue}
  seen.set(receipt,k);
  const v=groups.get(k)??{kind:note.kind,text:note.text,count:0};v.count++;groups.set(k,v);
 }
 return {reviewed:seen.size,rejected,comments:[...groups.values()].sort((a,b)=>b.count-a.count||a.kind.localeCompare(b.kind)),advisory:true};
}
module.exports={clean,aggregate,telemetry,validTelemetry,reviewComments};

return module.exports;})({});

module.exports={share,ledger,feedback,version:'0.3.1-pilot1'};
