// One independent, versioned checkpoint is shared by the hourly poll and the
// signal handler. The index is never used to claim a notification.
const quietMs=30*60*1000;
const fixes=new Set(['directory_saved','all_saved']);
const reasons={
 reserved:'予約済み。所有部署が保存要求と監査記録を照合する',
 partly_saved:'一部保存済み。所有部署が保存順・実版・監査記録を照合する',
 version_conflict:'予約と実物の版または内容が不一致。所有部署が両方の原本を確認する',
 directory_pending:'組織図は公開前。取締役会が届出と公開段階を確認する',
 directory_drift:'組織図と索引の登録が不一致。取締役会と開発統括が変更根拠を照合する',
 ledger_drift:'索引と部署台帳の登録が不一致。所有部署と開発統括が実版を照合する',
 unavailable:'原本または予約を検証できない。取得経路・版・監査記録を確認する'
};
const empty=()=>({schema:1,observation:null,incidents:[]});
const same=(a,b)=>a?.key===b.key&&a?.progress===b.progress&&a?.phase===b.phase;
function confirmed(e,v){
 if(v.phase!=='clear')return false;
 if(e.action==='syncDirectory')return e.treeHash===v.treeHash&&e.treeTarget===v.treeTarget;
 return typeof e.operation==='string'&&!!e.operation&&
  (e.operation===v.lastOperation||Array.isArray(v.completed)&&v.completed.includes(e.operation));
}
async function tick({save,input,load,commit,signal,report,observeOnly=false,now=Date.now}){
 let {state,version}=await load();
 if(state?.schema!==1||!Array.isArray(state.incidents)||!Number.isSafeInteger(version))throw Error('invalid watch checkpoint');
 const persist=async()=>{
  // Completed notices remain in the sender ledger. Retain a bounded recent
  // history here; unresolved incidents are never discarded.
  const history=state.incidents.filter(e=>e.closed&&e.reported).slice(-24);
  state.incidents=state.incidents.filter(e=>!e.closed||!e.reported||history.includes(e));
  version=await commit(state,version);
 };
 const inspect=async()=>{
  try{return await save.observeReservation(input)}
  catch{return {status:'observation',key:'unavailable',progress:'unavailable',phase:'unavailable',owner:input.who}}
 };
 // An observed recovery still needs review by the task's owning department.
 // The incident owner describes the affected ledger, never a posting target.
 const pending=()=>state.incidents.filter(e=>!e.closed||!e.reported)
  .map(e=>({owner:e.owner,phase:e.phase,reason:e.review??e.reason,notice:e.notice,closed:e.closed??null}));
 const v=await inspect(),at=now();
 if(v.status!=='observation')return observeOnly?{status:'changing',pending:pending()}:{status:'changing'};
 let current=state.observation,detected=false;
 if(!v.key||!same(current,v)){
  const next=v.key?{...v,since:at}:null;
  if(current||next){state.observation=next;await persist()}
  current=next;
 }else if(at-current.since>=quietMs){
  let e=state.incidents.find(x=>x.key===v.key&&!x.closed);
  if(!e){
   e={...v,since:current.since,detectedAt:at,notice:'claimed',reason:reasons[v.phase]??'全対象の確定条件を再照合'};
   state.incidents.push(e);await persist();detected=true;
   try{e.notice=await signal(e)}catch{e.notice='unconfirmed'}
   await persist();
  }
  if(!observeOnly&&fixes.has(v.phase)){
   // Only the expected key/progress can be acted on, even if another
   // reservation appears between observations and the guarded commit.
   let result;
   try{result=await save.completeReservation({...input,expected:v})}
   catch{result={status:'recheck'} }
   if(result.status==='verified'){
    const post=await inspect();
    if(confirmed(e,post)){
     e.closed='verified';e.closedAt=now();state.observation=null;await persist();
    }
   }
  }
 }
 for(const e of state.incidents){
  if(!e.closed&&confirmed(e,v)){
   e.closed='verified';e.closedAt=at;await persist();
  }
  if(!e.closed&&e.key!==v.key&&v.phase==='clear'&&['unavailable','directory_drift','ledger_drift'].includes(e.phase)){
   e.closed='access_restored';e.closedAt=at;await persist();
  }
  if(!e.closed&&v.phase==='clear'&&!confirmed(e,v)&&!e.review){
   e.review='予約は解消済み。元の完了証拠を所有部署の監査記録で照合する';await persist();
  }
  if(!observeOnly&&e.closed&&!e.reported){
   // report is idempotent: check the real outbox for the exact event marker
   // and destinations on each run, including after an unknown response.
   const status=await report(e);
   if(status==='verified'){e.reported=true;await persist()}
  }
 }
 return {status:detected?'detected':state.observation?'observing':'checked',
  pending:pending()};
}
module.exports={empty,tick,quietMs};
