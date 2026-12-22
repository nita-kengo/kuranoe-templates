'use strict';
// AWB 0.3.2 candidate. Pure advisor: no I/O, secrets, tools, timers, writes or model switch.
// Host supplies existing, independently checked observations for ONE current work segment.
// IDs are local opaque attempt identifiers, not business identifiers, and never returned.
const tiers=['instant','sol','astra-medium','astra-high'];
const blockers=['none','permission','network','missing-data','external-wait','program-error','unknown'];
const challenges=['contradiction','reasoning','design','missed-constraint','diagnosis'];
const resultKinds=['progress','stalled','regression','unknown'];
const sourceKinds=['runtime','user'];
const known=m=>m?.current===true&&sourceKinds.includes(m.source)&&tiers.includes(m.tier);
const available=m=>known(m)?m.tier:'unknown';
// A confirmed family is sufficient for a lower-tier recommendation. Do not
// infer which Astra effort level is currently selected.
const isAstra=m=>m?.current===true&&sourceKinds.includes(m.source)&&
 (['astra','6.3'].includes(m.family)||['astra-medium','astra-high'].includes(m.tier))&&
 (!m.family||['astra','6.3'].includes(m.family))&&
 (!m.tier||['astra-medium','astra-high'].includes(m.tier));
const consensus=x=>isAstra(x.model)&&x.stage?.current===true&&x.stage?.status==='completed'&&
 x.stage.completionVerified===true&&x.stage.nextRisk==='routine'&&x.stage.blocker==='none'&&
 x.stage.checkpointReady===true&&x.modelLocked===false&&x.pending===0&&x.unresolved===false&&
 x.nextVerified===true&&x.vote?.current===true&&x.vote?.scope===x.stage.scope&&x.vote?.choice==='sol';
function reportComment(entry){
 if(!entry||entry.reviewed!==true||!['helpful','friction','proposal'].includes(entry.kind)||
    typeof entry.text!=='string'||!entry.text.trim()||entry.text.trim()!==entry.text||
    [...entry.text].length>80||/[\x00-\x1f\x7f\u2028\u2029@]|https?:|libfile_|\d{7}/iu.test(entry.text))
   return null;
 return {kind:entry.kind,text:entry.text};
}

const label=t=>({'instant':'Instant','sol':'Sol medium','astra-medium':'Astra 6.3 medium','astra-high':'Astra 6.3 high','unknown':'未確認'})[t];
// Display only confirmed family/tier. No recommendation is a model fact.
// The common host returns this once after actual support has been delivered.
function declaration({model,engineUsed}={}){
 const trusted=model?.current===true&&sourceKinds.includes(model.source);
 const family=trusted&&({instant:'Instant',sol:'Sol',astra:'Astra','6.2':'6.2','6.3':'6.3',other:'モデル不明'})[model.family];
 const tier=known(model)&&({'instant':'Instant','sol':'Sol','astra-medium':'Astra','astra-high':'Astra'})[model.tier];
 const name=tier||family||'モデル不明';
 const support=engineUsed===true?'使用':engineUsed===false?'未使用':'未確認';
 return Object.freeze({model:name,modelSource:trusted&&(tier||family)?model.source:'unknown',support,
    text:name+'｜AWB'+support,required:engineUsed===true,placement:'after-role-before-content'});
}
// Generic task assistance is independent of all ledger access. It uses
// already known status only; when Astra is already selected it is opt-in.
function taskAssist(input={}){
 const m=input.model;
 const high=m?.current===true&&sourceKinds.includes(m.source)&&
   (['astra','6.3'].includes(m.family)||['astra-medium','astra-high'].includes(m.tier));
 if(input.manual===false||input.stopped===true||high&&input.need!==true&&!consensus(input))
   return {action:'silent',reason:'not_needed_or_stopped',advisory:true};
 const advice=evaluate(input);
 if(advice.action==='silent'||advice.reason==='evidence_unconfirmed')return advice;
 return {...advice,usageNotice:declaration({model:m,engineUsed:true})};
}
const response=(action,reason,extra={})=>Object.freeze({action,reason,advisory:true,...extra});
function evaluate(input={}){
 const {model,stage,attempts=[],lastAdvice,manual=true,stopped=false,modelLocked=false}=input;
 if(!manual||stopped)return response('silent','noninteractive_or_stopped');
 if(!stage||stage.current!==true||!['routine','complex','critical'].includes(stage.risk)||
    !['active','completed'].includes(stage.status)||!blockers.includes(stage.blocker)||
    typeof stage.checkpointReady!=='boolean'||typeof stage.scope!=='string'||!stage.scope)
   return response('review','evidence_unconfirmed');
 if(stage.blocker!=='none')return response('review','external_or_unconfirmed_blocker');
 if(isAstra(model)&&stage.status==='completed'){
  if(!consensus(input))return response('continue','no_verified_consensus');
  if(lastAdvice?.scope===stage.scope&&lastAdvice?.to==='sol')return response('continue','already_recommended');
  return response('recommend-down','verified_joint_decision',{target:'Sol medium',tier:'sol',
   from:known(model)?model.tier:'astra',requiresUserSwitch:true,
   continuation:{label:'切替完了・続行',message:'推奨モデルに切替済み。切替待ちの元の依頼を未完了工程から続行してください。'},
   metrics:{extraReads:0,extraCalls:0,actualTokens:null,quotaDelta:null}});
 }
 // A family's baseline is enough to recognize ordinary Sol work, but not
 // to assert an effort level for Astra.
 if(!known(model)&&model?.current===true&&sourceKinds.includes(model.source)&&model.family==='sol'&&model.tier===undefined)
  return evaluate({...input,model:{...model,tier:'sol'}});
 if(!known(model))return response('review','model_unconfirmed');
 if(modelLocked)return response('continue','user_model_preference');
 const rank=tiers.indexOf(model.tier);
 // Only pre-existing results for the same segment and model count. Conflict,
 // replay, stale data, or unknown outcomes never create a capability signal.
 if(!Array.isArray(attempts)||attempts.length>16)return response('review','evidence_unconfirmed');
 const seen=new Map(),valid=[];
 for(const a of attempts){
   if(!a||a.scope!==stage.scope||a.tier!==model.tier||a.verified!==true)continue;
   if(typeof a.id!=='string'||!a.id||typeof a.strategy!=='string'||!a.strategy||
      !resultKinds.includes(a.result)||!blockers.includes(a.blocker)||
      (a.challenge!==null&&!challenges.includes(a.challenge)))
     return response('review','evidence_unconfirmed');
   const key=JSON.stringify([a.strategy,a.result,a.blocker,a.challenge]);
   if(seen.has(a.id)){if(seen.get(a.id)!==key)return response('review','conflicting_evidence');continue;}
   seen.set(a.id,key);valid.push(a);
 }
 const tail=[];
 for(const a of valid){
   if(a.result==='progress'||a.blocker!=='none'||a.result==='unknown'){tail.length=0;continue;}
   if(a.challenge!==null)tail.push(a);
 }
 const diverse=new Set(tail.map(a=>a.strategy)).size;
 const last=valid.at(-1);
 // The host confirms a finished hard phase and a genuinely routine next
 // step, rather than downgrading the model on a mere verbal success claim.
 let target,reason;
 if(stage.status==='completed'){
   return response('continue','no_verified_transition');
 }else if(stage.risk==='critical'&&stage.requiresAdvancedReview===true&&rank<3){
   target='astra-high';reason='verified_high_consequence_review';
 }else if(last&&last.blocker!=='none'){
   return response('review','external_or_unconfirmed_blocker');
 }else if(diverse>=2&&rank<3){
   target=rank===0?'sol':rank===1?'astra-medium':'astra-high';
   reason='distinct_verified_attempts_without_progress';
 }else if(diverse>=2){
   return response('review','highest_tier_stalled');
 }else return response('continue','insufficient_capability_evidence');
 // Advice is deduplicated in the caller's existing checkpoint, not stored
 // separately. Changed stage/model means a new decision.
 if(lastAdvice?.scope===stage.scope&&lastAdvice?.from===model.tier&&lastAdvice?.to===target)
   return response('continue','already_recommended');
 if(!stage.checkpointReady)return response('review','checkpoint_before_switch',{candidate:label(target)});
 return response(tiers.indexOf(target)>rank?'recommend-up':'recommend-down',reason,{
   target:label(target),tier:target,from:model.tier,requiresUserSwitch:true,
   continuation:{label:'切替完了・続行',message:'推奨モデルに切替済み。切替待ちの元の依頼を未完了工程から続行してください。'},
   metrics:{extraReads:0,extraCalls:0,actualTokens:null,quotaDelta:null}
 });
}
module.exports={evaluate,taskAssist,declaration,isAstra,reportComment,version:'0.4.0-alpha.8'};
