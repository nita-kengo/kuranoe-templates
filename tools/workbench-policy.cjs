'use strict';
// Read existing trusted model metadata; never fetch model information.
// Does not load the engine, change models, or grant any operation permission.
module.exports=function select({family='unknown',source='unknown',current=false,need=false,ready=false,stop=false}={}){
 if(stop===true)return {use:false,reason:'stopped'};
 const known=current===true&&['runtime','user'].includes(source)&&['astra','6.3','other'].includes(family);
 const high=known&&['astra','6.3'].includes(family);
 if(high&&need!==true)return {use:false,reason:'high_model_no_need'};
 if(ready!==true)return {use:false,reason:'unavailable_use_existing_workflow'};
 return {use:true,reason:high?'high_model_needed':known?'default_use':'unknown_model_default_use'};
};

// The host supplies an observation for this call only, never a recommendation.
// Keep the preflight free of engine initialization and data access.
function classify(model){
 const known=model?.current===true&&['user','runtime'].includes(model.source);
 const family=known&&['astra','6.3','other','sol','instant','6.2'].includes(model.family)?model.family:'unknown';
 return {family:['sol','instant','6.2'].includes(family)?'other':family,
  source:known?model.source:'unknown',current:known,
  feedback:['6.2','6.3'].includes(family)?'other':family};
}
function clear(v,lead){
 const a=v?.alerts;
 return v?.status==='checked'&&/^[0-9a-f]{64}$/.test(v.cursor)&&v.pending===0&&
  Array.isArray(v.letters)&&v.letters.length===0&&!v.handoverDue&&!v.acting&&!v.deferred&&
  !v.same&&!v.incomplete?.length&&!v.unconfirmed?.length&&!v.directoryWork?.length&&
  (!v.senderStage||v.senderStage.status==='ready')&&
  (a===undefined?!lead:a?.status==='checked'&&Number.isSafeInteger(a.count)&&a.count>=0&&
   Array.isArray(a.fresh)&&!a.fresh.length);
}
function supported(s){
 const {binding:b,origin:o,context:c}=s.options;
 return o.kind==='manual'&&o.designatedOwner===b.who&&o.conversationUrl===b.url&&!o.acting&&
  !o.revoked&&!o.stopped&&!o.automatic&&!o.generated&&!o.test&&!o.appointment&&o.succession===undefined&&
  !s.taskNotice&&!s.brief&&!s.reviewing&&!s.handover&&!s.recovery&&!s.priority&&
  !b.pending&&!b.titleHint&&!c.quoted&&!c.awaitingNumber&&!c.inEnvelope&&!c.stop&&!c.readOnly&&
  !s.writing&&!s.blocked&&!s.closed&&['next','other'].includes(s.command)&&
  /^[a-f0-9]{40}$/.test(s.revision)&&clear({...s.view,cursor:s.cursor},b.who==='開発統括');
}
module.exports.supported=supported;
module.exports.preflight=function(s,options={}){
 const model=classify(options.model);
 const choice=module.exports({...model,need:options.need,ready:supported(s),stop:options.stop});
 return {...choice,model:model.feedback};
};
// Advisory eligibility is deliberately separate from the operational
// preflight. A verified owner may inspect risks even when a write or a
// continuation would be unsafe. Never interpret mail or other free text.
module.exports.guardEligible=function(s){
 const {binding:b,origin:o,context:c}=s?.options??{};
 return !!(b&&o&&c&&o.kind==='manual'&&o.designatedOwner===b.who&&o.conversationUrl===b.url&&
  !o.acting&&!o.revoked&&!o.stopped&&!o.automatic&&!o.generated&&!o.test&&!o.appointment&&
  o.succession===undefined&&!b.pending&&!b.titleHint&&!s.taskNotice&&!s.brief&&
  !c.quoted&&!c.awaitingNumber&&!c.inEnvelope&&!c.stop&&!c.readOnly&&
  ['next','other'].includes(s.command)&&/^[a-f0-9]{40}$/.test(s.revision)&&
  s.view?.status==='checked'&&/^[a-f0-9]{64}$/.test(s.cursor));
};
// Bounded, typed signals from the existing reader/operation result only.
// No new read, write, tool, permission, or automatic next action.
module.exports.guard=function(s,{receipt=false,uncertain=false,checkUnconfirmed=false,inputRejected=false,recheck=false}={}){
 if(!module.exports.guardEligible(s))return [];
 const v=s.view, signals=[];
 const add=(code,text,critical=false)=>signals.push({code,text,critical});
 if(uncertain||s.writing)
  add('operation_uncertain','未確定の操作は再実行せず、原本・控え・予約を照合。',true);
 if(checkUnconfirmed||s.blocked||(s.options.binding.who==='開発統括'&&!v.alerts)||v.incomplete?.length||v.unconfirmed?.length||v.handoverDue||v.deferred||
    v.directoryWork?.length||v.alerts?.fresh?.length||
    (v.alerts&&v.alerts.status!=='checked')||(v.senderStage&&v.senderStage.status!=='ready'))
  add('evidence_gap','未確認部分を確定扱いせず照合。依存しない確認済み工程は継続。',true);
 if(Number.isSafeInteger(v.pending)&&v.pending>0)
  add('pending',s.command==='next'?'宛先・受領履歴を照合し登録順に処理。受領と完了を区別。':
   '未受領便を案内。処理指示または優先受領条件の範囲だけで受領。');
 if(receipt)
  add('receipt_confirmed','受領済みは再受領せず、完了記録と残工程を別に確認。');
 if(inputRejected)
  add('input_rejected','未実行の入力不備を修正。処理済みとはせず、原要求と照合。');
 if(recheck)
  add('changed_evidence','照合結果が変化。旧判断を流用せず新しい証跡で再判断。',true);
 return signals;
};

// Never use the advice to select authority, act on a job or resolve a hold.
module.exports.target=function(s,v,job){
 const owner=s.options.binding.who;
 if(!clear(v,owner==='開発統括')||!Array.isArray(v.jobs)||!Array.isArray(v.closed)||v.closed.length||
    v.inboxVersions?.length!==3||!Array.isArray(v.inboxVersions)||
    !v.inboxVersions.every(n=>Number.isSafeInteger(n)&&n>=0)||
    !Array.isArray(s.view.inboxVersions)||s.view.inboxVersions.length!==3||
    !v.inboxVersions.every((n,i)=>n===s.view.inboxVersions[i]))return;
 const rows=v.jobs.filter(j=>j.assignee===owner&&j.state!=='完了');
 if(!rows.length||rows.some(j=>!j.job||j.state==='状態未確認'||!/^[a-f0-9]{64}$/.test(j.version))||
    new Set(rows.map(j=>j.job)).size!==rows.length)return;
 const waiting=j=>['確認待ち','保留','本人判断待ち'].includes(j.state)&&j.hold?.trim()&&j.resume?.trim();
 const open=j=>j.state==='進行中'&&j.hold===null&&j.resume===null&&j.next?.trim();
 const mixed=j=>j.state==='進行中'&&j.hold?.trim()&&j.resume?.trim()&&j.next?.trim();
 // Automatic mode examines the first actionable row for *read-only review*
 // or the first waiting row if the entire owner queue is waiting.
 const j=job===undefined&&s.command==='next'?
  rows.find(open)??rows.find(mixed)??(rows.every(waiting)?rows[0]:undefined):rows.find(j=>j.job===job);
 if(!j||!open(j)&&!mixed(j)&&!waiting(j)||v.jobs.filter(x=>x.job===j.job).length!==1)return;
 return {job:j.job,owner,waiting:!!waiting(j),mixed:!!mixed(j),blockedPeer:rows.some(x=>x!==j&&waiting(x))};
};

// view is already verified by the existing reader. No client, location,
// credentials or mutable business object enters the engine.
module.exports.observe=async function(s,v,options,decision,loadEngine,live,started){
 const target=module.exports.target(s,v,options.job);
 const before=Date.now();
 if(!decision.use||!target||!live()||before<started||before-started>=60000||
    s.command==='other'&&!target.waiting&&typeof options.assess!=='function')return;
 const {share,ledger,feedback,version}=loadEngine();
 if(version!=='0.3.1-pilot1')return;
 const token=Object.freeze({}),current=()=>live()?token:null;
 const row=v.jobs.find(j=>j.job===target.job);
 const snapshot={status:'checked',pending:0,letters:[],closed:[],cursor:v.cursor,
  inboxVersions:[...v.inboxVersions],jobs:[{job:row.job,assignee:row.assignee,version:row.version,
   state:row.state,next:row.next,hold:row.hold,resume:row.resume}]};
 const start={status:'checked',pending:0,letters:[],cursor:s.cursor,command:s.command};
 // Mixed rows require an explicit version-bound assessment; being active
 // or needing support does not imply that the next step bypasses its hold.
 const assess=target.mixed?(typeof options.assess==='function'?options.assess:()=>null):
  s.command==='next'?r=>({version:r.version,next:r.next,readOnlyStep:true,
  blockedPeer:target.blockedPeer}):target.waiting?()=>null:options.assess;
 let kind;
 const {advice}=await share({read:()=>snapshot,current,clock:Date.now,
  project:value=>kind=ledger(start,value,{...target,assess})});
 const elapsed=Date.now()-started;
 if(!live()||elapsed<before-started||elapsed>=60000)return;
 const id=Array.from({length:4},()=>Math.floor(Math.random()*4294967296).toString(16).padStart(8,'0')).join('');
 const observation=feedback.clean({id,task:s.command==='next'?'ledger':'development',
  state:kind??'review',model:decision.model,advice:advice.action,actual:'unknown',outcome:'unknown',
  issue:'unknown',extraReads:0,extraCalls:0,cueChars:0,materialChars:null,manualInterventions:null,elapsedMs:null});
 return {advice:{...advice,job:target.job,readOnly:true},observation};
};
