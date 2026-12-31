// Work host only. Code and settings come from the verified checkout and
// the caller. No envelope, display result or checkpoint is a write permit.
module.exports=function shortEntry({tools,store,load,open,flow,repo,revision,chatPost,enforceMain=false}){
 const directory=typeof directoryText==='undefined'?require('./directory-text.cjs'):directoryText;
 const inputGuard=typeof recordInput==='undefined'?require('./record-input.cjs'):recordInput;
 const slot='kuranoe.turn';
 const copy=x=>JSON.parse(JSON.stringify(x));
 const same=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
 // The host selects one addressed header for a concrete, high-priority
 // dependency. Neither the user's prose nor a letter is a command parser.
 // Advisory only: no classification, write permit or model-switch operation.
 function recommendModel({command='other',message='',task,view={},origin={},context={}}={}){
  if(origin.kind==='scheduled'||origin.generated||origin.automatic||origin.test||origin.stopped||origin.revoked||
     context.quoted||context.inEnvelope||context.stop||context.awaitingNumber||
     /^【自動連絡/u.test(message))return null;
  const ranks={routine:0,development:0,investigation:1,critical:2};
  const names=['Sol medium','Astra 6.3 medium','Astra 6.3 high'];
  const text=typeof message==='string'?message:'';
  let level=Object.hasOwn(ranks,task)?ranks[task]:0;
  if(/(?:全(?:部門|部署|スレ)|共通基盤|共通プログラム|権限管理|採番方式|セキュリティ設計)/u.test(text)&&
     /(?:実装|改修|修正|変更|移行|導入|再設計)/u.test(text))level=2;
  else if(/(?:原因特定|原因を特定|障害調査|重大障害|難航|異常終了|デバッグ|競合の解消)/u.test(text))level=Math.max(level,1);
  if(view.status&&view.status!=='checked'||view.alerts?.fresh?.length||view.incomplete?.length||
     view.directoryWork?.some(x=>x.stage==='照合保留'||x.stage==='通知再照合'))level=Math.max(level,1);
  const resume='推奨モデルに切替済み。切替待ちの元の依頼を未完了工程から続行してください。';
  return {model:names[level],reason:['定型処理・通常開発','複雑な調査・障害対応','影響範囲の広い共通基盤・権限改修'][level],
   continuation:{label:'切替完了・続行',message:resume},continuationRequested:text.trim()===resume,advisory:true};
 }
 // Model observations and callbacks live only for this call, never the reconnect snapshot.
 const policy=typeof workbenchPolicy!=='undefined'?workbenchPolicy:require('./workbench-policy.cjs');
 const engine=()=>typeof loadWorkbench!=='undefined'?loadWorkbench():require('./workbench-engine.cjs');
 // Optional capability advice on existing checkpoints only. No I/O and no
 // changes to model, dispatch, permission, receipt or continuation state.
 const modelAssistModule=()=>typeof loadModelAssist!=='undefined'?loadModelAssist():require('./model-assist.cjs');
 function modelAssist(input={},duringBegin=false){
  try{
   const s=duringBegin?state:load(slot),o=s?.options?.origin,c=s?.options?.context;
   if(busy&&!duringBegin||!s||s.revision!==revision||s.blocked||s.writing||s.closed||state&&!same(s,state)||
      !['next','other'].includes(s.command)||o?.kind!=='manual'||o.generated||o.automatic||o.acting||
      o.test||o.stopped||o.revoked||o.succession||o.appointment||c?.quoted||c?.inEnvelope||
      c?.stop||c?.readOnly||c?.awaitingNumber||s.recovery||s.handover||s.priority||
      s.view?.status!=='checked'||s.view.pending!==0||s.view.incomplete?.length||
      s.view.unconfirmed?.length||s.view.alerts?.fresh?.length||s.view.directoryWork?.length||s.view.handoverDue)
    return {action:'silent',reason:'host_not_eligible',advisory:true};
   const m=modelAssistModule();
   const advice=m.taskAssist({...input,pending:s.view.pending},{guard:!duringBegin});
   if(advice.usageNotice&&observeModelUsage(s,advice)&&!duringBegin){state=s;save()}
   return advice;
  }catch{return {action:'review',reason:'advice_unavailable',advisory:true}}
 }

 function observeModelUsage(s,advice){
  if(s.workObservation||s.workGenericObservation||s.workMemoryUsed||s.modelUsage)return false;
  s.modelUsage=true;
      // One anonymous, locally observed start; the ledger observation wins
      // if the existing required full read later produces richer evidence.
      const detected=advice.usageNotice.model;
      const tag=({'Sol':'sol','Astra':'astra','Instant':'instant','6.2':'other','6.3':'other'})[detected]??'unknown';
      const id=Array.from({length:4},()=>Math.floor(Math.random()*4294967296).toString(16).padStart(8,'0')).join('');
      s.workGenericObservation={id,task:'other',state:'unknown',
       advice:['continue','review','explain_wait','report_done'].includes(advice.action)?advice.action:'review',
       actual:'unknown',outcome:'unknown',issue:'unknown',model:tag,extraReads:0,extraCalls:0,
       cueChars:null,materialChars:null,manualInterventions:null,elapsedMs:null};
  return true;
 }
 // Stored only within the existing per-turn snapshot, and no authority.
 // A scope callback cannot be retained across a reconnect; later guards
 // then require a new independently verified invocation instead.
 function guardStart(s,work,current){
  if(work.stop===true||!current()||!policy.guardEligible(s))return;
  const notice=modelAssistModule().declaration({model:work.model,engineUsed:false});
  s.guardContext={notice,high:['Astra','6.3'].includes(notice.model),need:work.need===true,
   followup:work.current===undefined,seen:[]};
 }
 function guardAdvice(s,out,flags={}){
  try{
   const ctx=s.guardContext;
   if(!ctx)return false;
   const fresh=[...policy.guard(s,flags),...(policy.guardEligible(s)?modelAssistModule().guardStage(flags.stage):[])].filter(x=>(!ctx.high||ctx.need||x.critical)&&!ctx.seen.includes(x.code));
   if(!fresh.length)return false;
   const usageNotice={...ctx.notice,support:'使用',text:ctx.notice.model+'｜AWB使用'};
   const advice={action:'review',readOnly:true,advisory:true,
    cues:fresh.map(({code,text})=>({code,text}))};
   // One observation per turn; never replace an existing human outcome.
   if(observeModelUsage(s,{action:'review',usageNotice})){
    s.workGenericObservation.task=s.command==='next'?'ledger':'other';
    s.workGenericObservation.state='review';
    s.workGenericObservation.cueChars=fresh.reduce((n,x)=>n+[...x.text].length,0);
   }
   s.workGuardObserved=true;
   ctx.seen.push(...fresh.map(x=>x.code));
   out.workGuard=advice;out.usageNotice=usageNotice;
   return true;
  }catch{return false}
 }
 function guardFollowup(step,result){
  const prior=state??load(slot),ctx=prior?.guardContext;
  if(!ctx?.followup||!same(prior,load(slot)))return;
  const receipt=['receive','priorityReceive'].includes(step)&&result.status==='verified'&&
   Number.isSafeInteger(result.proof)&&prior.receipts[result.proof-1]?.step===step;
  const uncertain=['reconcile','partial'].includes(result.status)&&prior.blocked;
  const checkUnconfirmed=result.status==='unconfirmed'&&prior.blocked;
  const checked=result.check?.status==='checked'||(['after','end'].includes(step)&&result.status==='checked');
  const inputRejected=result.status==='invalid_input'&&result.executed===false;
  const recheck=result.status==='review'&&result.executed===false&&checked;
  if(!receipt&&!uncertain&&!checkUnconfirmed&&!checked&&!inputRejected)return;
  const s=copy(prior),addition={};
  if(guardAdvice(s,addition,{receipt,uncertain,checkUnconfirmed,inputRejected,recheck})){
   state=s;
   try{save()}catch{state=prior;return}
   Object.assign(result,addition);
  }
 }
 function modelDeclaration(model){
  try{
   const s=load(slot);
   const matched=s?.revision===revision&&s.view?.status==='checked'&&(!state||same(s,state));
   const used=matched&&!!(s.workObservation||s.modelUsage||s.workMemoryUsed);
   const engineUsed=used?true:matched&&!s.blocked&&!s.writing?false:undefined;
   return modelAssistModule().declaration({model,engineUsed});
  }catch{return {model:'モデル不明',modelSource:'unknown',support:'未確認',text:'モデル不明｜AWB未確認',required:true,placement:'after-role-before-content'}}
 }

 function scopeCheck(options){
  const current=options?.current;
  if(current===undefined)return ()=>true;
  const token=current();
  return ()=>!!token&&typeof token==='object'&&Object.isFrozen(token)&&current()===token;
 }
 async function assist(s,v,options,decision,live,started){
  try{
   const result=await policy.observe(s,v,options,decision,engine,live,started);
   if(!result||!live())return;
   s.workObservation=s.workGenericObservation?{...result.observation,id:s.workGenericObservation.id}:result.observation;
   return result.advice;
  }catch{/* Optional advice never changes an inspection result. */}
 }
 // Replaces exactly one previously required inspect('next') in a normal
 // owner task. It is never run just to decide whether to use support.
 async function workReadImpl(options={}){
  const s=load(slot);
  if(busy||!s||s.revision!==revision||s.command!=='other'||!policy.supported(s)||
     state&&!same(s,state)||s.workObservation||s.workMemoryUsed||options?.readRequired!==true||typeof options?.job!=='string'||!options.job.trim())
   return {status:'stopped'};
  busy=true;
  try{
   const started=Date.now();
   options=Object.freeze({job:options.job,assess:options.assess,model:options.model,
    need:options.need===true||options.memory===true,stop:options.stop,current:options.current,memory:options.memory===true});
   let decision,current;
   try{
    decision=policy.preflight(s,options);
    if(decision.use)current=scopeCheck(options);
   }catch{decision=null}
   const reader=turn??await open({tools,repo,revision,...s.options,effort});
   if(reader.revision!==revision||!same(s,load(slot)))return {status:'stopped'};
   const memoryJob=decision?.use&&options.memory&&options.job.length<=96?options.job:undefined;
   const view=await reader.inspect('next',undefined,s.seen,undefined,undefined,undefined,false,memoryJob);
   const memory=view.memory;
   if(Object.hasOwn(view,'memory'))delete view.memory;
   if(!decision?.use)return {view};
   const saved=copy(s);
   const live=()=>current()&&same(saved,load(slot));
   let matched=false;
   try{matched=memoryJob&&live()&&policy.target(s,view,memoryJob)&&memory?.job===memoryJob&&
    memory.version===view.jobs.find(j=>j.job===memoryJob)?.version&&memory.trust==='owner_record_only'}catch{}
   const advice=await assist(s,view,options,decision,live,started);
   let memo={};
   try{if(matched&&live()&&Date.now()-started>=0&&Date.now()-started<60000)memo={memory,usageNotice:modelAssistModule().declaration({model:options.model,engineUsed:true})}}catch{}
   if(advice&&same(saved,load(slot))){
    state=s;save();
    return {view,advice,...memo,usageNotice:modelAssistModule().declaration({model:options.model,engineUsed:true})};
   }
   if(memo.memory){
    s.workMemoryUsed=true;
    if(!s.workGenericObservation){
     const id=Array.from({length:4},()=>Math.floor(Math.random()*4294967296).toString(16).padStart(8,'0')).join('');
     s.workGenericObservation={id,task:'other',state:'unknown',advice:'review',actual:'unknown',outcome:'unknown',issue:'unknown',
      model:decision.model,extraReads:0,extraCalls:0,cueChars:null,materialChars:null,manualInterventions:null,elapsedMs:null};
    }
    state=s;save()
   }
   return {view,...memo};
  }finally{busy=false}
 }
 // workRead is a genuine required read. Record its existing operation
 // even when the previous sample was drained by that read.
 async function workRead(options={}){
  if(busy)return workReadImpl(options);
  sample={start:Date.now(),seen:new Set(),files:0,repeats:0,cached:0,shell:0,commands:0};
  try{
   const result=await workReadImpl(options);
   try{
    const row=measure('other',{job:options.job},result),saved=load(buffer)??[];
    if(row&&saved.length<32)store(buffer,[...saved,row]);
   }catch{}
   return result;
  }finally{sample=null}
 }
 // Return only an anonymous aggregate. Keep the original observation ID on
 // a human outcome update. No business record, automatic dispatch or new DB.
 function workFeedback(update){
  try{
   const s=load(slot);
   if(busy||s?.revision!==revision||!(s.workObservation||s.workGenericObservation)||s.blocked||s.writing||state&&!same(state,s))
    return {status:'unavailable'};
   const {feedback}=engine();
   const source=s.workFeedbackSource??(s.workObservation?'workObservation':'workGenericObservation');
   if(!s[source])return {status:'unavailable'};
   if(update!==undefined){
    const {comment,...outcome}=update??{};
    if(!fields(outcome,['actual','outcome','issue'])||s.workReported||s.closed)return {status:'invalid'};
    const verified=feedback.clean({...s[source],...outcome});
    const note=comment===undefined?null:modelAssistModule().reportComment(comment);
    if(comment!==undefined&&!note)return {status:'invalid'};
    s[source]=verified;s.workFeedbackSource=source;
    if(note)s.workComment=note;
    s.workReported=true;
    state=s;save();
   }
   const report=feedback.aggregate([s[source]]);
   return s.workComment?{...report,comment:copy(s.workComment)}:report;
  }catch{return {status:'invalid'}}
 }
 function priorityAllowed(){
  const {origin:o,binding:b,context:c}=state.options;
  return session.priorityEligible===true&&state.command==='other'&&!state.brief&&
   !state.handover?.uncertain&&c.priorityBlocked!==true&&!c.stop&&!c.readOnly&&
   !c.quoted&&!c.inEnvelope&&!c.awaitingNumber&&o.kind==='manual'&&!o.test&&!o.acting&&
   !o.revoked&&!o.stopped&&!o.succession&&!o.appointment&&!b.pending&&!b.titleHint&&
   o.designatedOwner===b.who&&o.conversationUrl===b.url;
 }
 const fields=(d,names)=>d&&typeof d==='object'&&!Array.isArray(d)&&Object.keys(d).length===names.length&&
  names.every(n=>Object.hasOwn(d,n)&&typeof d[n]==='string'&&d[n].trim());
 let turn,session,state,busy=false;
 function save(){
  try{store(slot,copy(state))}
  catch(e){
   if(!state.overviewEnd)throw e;
   delete state.overviewEnd;store(slot,copy(state));
  }
 }
 function inspect(view,first=false){
  const {status,pending,letters,jobs,cursor,command,alerts,overviewDigest,...rest}=view;
  if(state.command==='other')delete rest.inboxVersions;
  if(status!=='checked'||!Number.isSafeInteger(pending)||pending<0||!Array.isArray(letters)||
     (state.command==='overview'?!rest.overview:letters.length!==pending)||
     state.command==='next'&&!Array.isArray(jobs))throw Error('受信結果の欠落');
  const old=state.view||{},out={status,pending,...rest};
  if(first){
   out.command=state.command;
   if(session.detail)out.detail=session.detail;
  }
  if(letters.length)out.letters=letters.map(({key,original})=>{
   if(!key||!original)throw Error('受信原文の欠落');
   return {key,original};
  });
  if(jobs){
   const previous=new Map((old.jobs||[]).map(x=>[x.job,x]));
   const changes=jobs.filter(j=>!same(j,previous.get(j.job)));
   for(const j of jobs)previous.delete(j.job);
   out.remaining=jobs.length+(rest.unconfirmed?.length||0);
   if(changes.length)out.jobs=changes;
   if(previous.size)out.removed=[...previous.keys()];
  }
  if(alerts){
   if(alerts.status!=='checked'||!Array.isArray(alerts.fresh)||!Number.isSafeInteger(alerts.count)){
    out.alerts=alerts;out.status='unconfirmed';state.blocked=true;
   }else{
    if(alerts.fresh.length)out.alerts=alerts;
    else if(first||old.alerts?.count!==alerts.count)out.alertCount=alerts.count;
    state.seen.push(...alerts.fresh);
   }
  }
  if(rest.incomplete?.length)out.status='incomplete';
  // This conversion is display-only. Never pass a table back as an
  // inspection, a decision, a proof or an authorization.
  if((state.compact||state.command==='other')&&out.status==='checked'){
   if(state.command==='next'&&flow?.inbox){
    if(first||old.status!=='checked'||!same(old.letters,state.shownMail))delete state.shownMail;
    const delta=flow.inbox(state,view,true);
    delete out.letters;
    if(!delta.letters?.length)delete delta.letters;
    Object.assign(out,delta);
   }
   if(state.command==='other'&&flow){
    delete out.letters;
    Object.assign(out,flow.inbox(state,view));
   }
   if(first&&pending&&priorityAllowed())
    out.priorityReceipt='R12 今の作業に役立ち優先度も高い便のみ、担当判断で priorityOpen({key,usefulness,urgency}) → priorityReceive({key,digest,summary})。受領と確認のみ。';
   // Render a review queue, never decide that work is done or may resume.
   // Only defer details for waiting rows. Keep every condition, in order.
   if(state.compact&&first&&state.command==='next'&&out.jobs?.length>=4&&
      !state.options.binding.pending&&!state.brief&&!state.taskNotice&&!out.alerts&&!out.unconfirmed?.length&&
      !out.handoverDue&&!state.options.origin.acting&&!state.options.origin.succession){
    const touched=new Set(letters.map(l=>l.key.split('/')[0]));
    const wait=[],active=[];
    for(const j of out.jobs){
     if(j.state==='確認待ち'&&j.job&&j.assignee&&j.resume?.trim()&&j.hold?.trim()&&
        !touched.has(j.job.split('/')[0])&&Object.keys(j).every(k=>['job','state','assignee','resume','next','hold'].includes(k)))
      wait.push([j.job,j.assignee,j.resume]);
     else active.push(j);
    }
    if(wait.length>=3){
     out.waiting=wait;
     out.waitingGuide='確認待ち [案件,担当,再開条件]。全条件を照合し、該当・不明は k.jobs([案件]) で詳細確認。';
     if(active.length)out.jobs=active;else delete out.jobs;
    }
   }
   if(out.jobs?.length>=4){
    const columns=[...new Set(out.jobs.flatMap(row=>Object.keys(row)))];
    const rows=out.jobs.map(row=>columns.map(c=>row[c]??null));
    if(JSON.stringify([columns,rows]).length<JSON.stringify(out.jobs).length){
     out.jobColumns=columns;out.jobRows=rows;delete out.jobs;
    }
   }
   // Compare only independently verified views from this turn. The fresh
   // minute is returned separately only if the omitted header would change.
   if(state.command==='overview'&&typeof out.overview==='string'&&out.overview&&!out.alerts&&
      typeof overviewDigest==='string'&&/^[a-f0-9]{64}$/.test(overviewDigest)&&
      typeof out.overviewChecked==='string'&&Number.isFinite(Date.parse(out.overviewChecked))&&
      new Date(out.overviewChecked).toISOString()===out.overviewChecked){
    if(first)state.shownOverview={digest:overviewDigest,checked:out.overviewChecked,pending,alerts:alerts?.count};
    else if(state.shownOverview?.digest===overviewDigest&&state.shownOverview.pending===pending&&
            state.shownOverview.alerts===alerts?.count&&out.overviewChecked>=state.shownOverview.checked){
     delete out.overview;out.sameOverview=true;
    }
   }
  }
  if(state.command==='overview'&&(!out.sameOverview||
     state.shownOverview.checked.slice(0,16)===out.overviewChecked.slice(0,16)))delete out.overviewChecked;
  state.view=copy(view);
  state.cursor=session.proof().cursor;
  state.closed=session.proof().closed;
  return out;
 }
 function fault(step,r){
  state.blocked=true;
  const out={status:r.status||'unconfirmed',step,retry:false,detail:'failure'};
  for(const k of ['key','operation','owner','attempt','committed'])
   if(r[k]!=null)out[k]=r[k];
  if(r.diagnostic)out.diagnostic=r.diagnostic.code??r.diagnostic;
  state.failure={...out,diagnostic:r.diagnostic,recovery:'正本・operations.jsonl・予約・受領履歴と原要求を再照合。再送禁止'};
  return out;
 }
 async function connect(){
  const {binding,origin,privateDir,transferHelper,message,context}=state.options;
  turn=await open({tools,repo,revision,privateDir,binding,origin,transferHelper,effort});
  session=await turn.begin(message,context,undefined,state.seen,!!state.version);
  if(!session.version||!session.proof().cursor||state.version&&session.version!==state.version||
     state.command&&state.command!==session.view.command)throw Error('適用版・分類の不一致');
  state.version=session.version;
  state.command=session.view.command;
 }
 // The host sees UTF-8 payloads at the short-entry boundary, not model tokens.
 // Keep values in a separate disposable slot, never in a business request.
 let sample;
 const buffer='kuranoe.effort.v1';
 const sizes=s=>{
  let n=0,b=0;
  for(const ch of s){const v=ch.codePointAt(0);n++;b+=v<128?1:v<2048?2:v<65536?3:4}
  return [n,b];
 };
 const effort={
  file(id,version,digest){
   if(!sample)return;
   const key=id+'/'+version+'/'+digest;
   sample.files++;if(sample.seen.has(key))sample.repeats++;
   sample.seen.add(key);
  },
  command(cmd){
   if(!sample)return;
   // Count shell invocations up to (but never including) here-doc input.
   const at=cmd.indexOf(' <<');
   sample.shell+=sizes(at<0?cmd:cmd.slice(0,at))[0];sample.commands++;
  },
  cached(n){if(sample)sample.cached+=n},
  take(){
   try{
    if(sample?.carry){
     const rows=sample.carry;delete sample.carry;
     return rows.length?rows:undefined;
    }
    const pending=load(buffer);
    if(!pending?.length)return;
    store(buffer,[]);
    return pending;
   }catch{return}
  }
 };
 // The previous overview finished after its last verified read. Carry just
 // its counters into the next matching read, never its cursor or authority.
 function previousEnd({binding,origin,privateDir,stamp,quoted,inEnvelope,awaitingNumber}){
  try{
   const prior=load(slot),p=prior?.options;
   if(prior?.overviewEnd?.op==='overviewEnd'&&prior.command==='overview'&&prior.closed===true&&
      !prior.blocked&&!prior.writing&&prior.revision===revision&&p.privateDir===privateDir&&
      stamp&&p.context.stamp===stamp&&!quoted&&!inEnvelope&&!awaitingNumber&&
      same(p.binding,binding)&&same(p.origin,origin))return [prior.overviewEnd];
  }catch{}
  return [];
 }
 function measure(step,data,result){
  try{
   const b=state?.options?.binding,o=state?.options?.origin;
   if(step!=='end'&&step!=='efficiency'&&state?.view?.status==='checked'&&
      o?.kind==='manual'&&o.designatedOwner===b?.who&&!o.test&&!o.stopped&&!o.revoked&&o.conversationUrl===b?.url&&!o.acting&&!o.succession&&!o.appointment&&
      !['stopped','reconcile','unconfirmed','partial'].includes(result.status)){
    // Keep the existing metrics vocabulary readable by in-flight clients.
    const op=step==='begin'?state.command:step==='priorityOpen'?'other':
     step==='priorityReceive'?'receive':step;
    const input=step==='begin'?data[0]:JSON.stringify(data??null);
    const output=JSON.stringify(result);
    const proof=result.proof?state.receipts[result.proof-1]?.receipt:null;
    const d=proof?.stats;
    const count=step==='receive'?Object.keys(data.summaries).length:
     step==='record'?data.length:step==='send'?[data[1]].flat().length:
     step==='issue'?[data.to].flat().length:result.pending??1;
    const skip=Number(!!(result.sameInbox||result.sameOverview));
    const duplicate=Number(!!(skip||result.status==='already_sent'||result.status==='not_due'));
    const values=[1,Math.max(0,Date.now()-sample.start),sample.files,sample.repeats,duplicate,
     ...sizes(input),...sizes(output),sample.shell,sample.commands,count,sample.cached,skip,
     Number(result.status==='not_due'),d?.fetch?.count??0,d?.verify?.ms??0,d?.save?.count??0,
     d?.readback?.count??0,d?.wait?.ms??0,Number(!!d),Number(result.status==='review'),Number(!sample.commands)];
    const nonce=Array.from({length:4},()=>Math.floor(Math.random()*4294967296).toString(16).padStart(8,'0')).join('');
    const day=new Date(sample.start+32400000).toISOString().slice(0,10);
    // DEV-048/102. Only a completed, verified ordinary start can attest
    // a revision. Do not accept a revision from a request or count reconnects.
    const c=state.options.context;
    const started=step==='begin'&&['next','other','overview','selection','help','series'].includes(op)&&
     result.status==='checked'&&turn?.revision===revision&&state.revision===revision&&
     /^[a-f0-9]{40}$/.test(revision)&&!/^0+$/.test(revision)&&
     !state.blocked&&!state.writing&&!state.taskNotice&&!state.brief&&!state.reviewing&&
     !b.pending&&!b.titleHint&&!o.generated&&!o.automatic&&!c.quoted&&!c.inEnvelope&&!c.stop&&
     !state.view.handoverDue&&!state.view.incomplete?.length&&!state.view.unconfirmed?.length;
    return {nonce,day,op,values,...(started?{started:revision}:{})};
   }
  }catch{/* unavailable counts do not affect verification, delivery or replay */}
 }
 function overviewEnd(data,result){
  if(state.closed&&result.status==='checked'&&!result.alerts&&!result.incomplete?.length&&
     !state.options.context.quoted&&!state.options.context.inEnvelope&&!state.options.context.awaitingNumber&&
     (result.sameOverview===true||typeof result.overview==='string')){
   const row=measure('overviewEnd',data,result);
   if(row)state.overviewEnd=row;
  }
  return result;
 }
 // Carry one final AWB observation in an already-existing verified sample.
 // Unknown outcomes stay unknown; neither a separate call nor a synthetic
 // measurement is generated. Free-text comments never enter this queue.
 function attachWorkFeedback(){
  try{
   const s=load(slot),o=s?.options?.origin,c=s?.options?.context,b=s?.options?.binding;
   if(!s||s.revision!==revision||s.closed||s.blocked||s.writing||state&&!same(state,s)||
      !['other','next'].includes(s.command)||s.view?.status!=='checked'||(s.view.pending!==0&&!s.workGuardObserved)||
      o?.kind!=='manual'||o.designatedOwner!==b?.who||o.conversationUrl!==b?.url||
      o.generated||o.automatic||o.acting||o.test||o.revoked||o.stopped||o.succession||o.appointment||
      b.pending||b.titleHint||c.quoted||c.inEnvelope||c.stop||c.readOnly||c.awaitingNumber||s.handover||s.recovery||s.priority)return;
   const r=s[s.workFeedbackSource??(s.workObservation?'workObservation':'workGenericObservation')];
   if(!r)return;
   const rows=load(buffer);
   if(!Array.isArray(rows)||!rows.length||rows.some(x=>x.awb))return;
   const awb=engine().feedback.telemetry(r,s.workComment?.kind,revision);
   store(buffer,[...rows.slice(0,-1),{...rows.at(-1),awb}]);
  }catch{/* feedback is optional; the end check must still run */}
 }
 async function currentMain(){
  if(!enforceMain)return true;
  try{
   const r=await tools.mcp__codex_apps__github_fetch_commit({repo_full_name:'nita-kengo/kuranoe-templates',commit_sha:'main'});
   const p=r.structuredContent?.structuredContent??r.structuredContent;
   return !r.isError&&p?.commit?.sha===revision;
  }catch{return false}
 }
 async function run(step,data){
  if(busy)throw Error('同時操作禁止');
  if(!['after','efficiency','evidence'].includes(step)&&!await currentMain())
   return {status:'stopped',step,retry:false,detail:'正式mainの再取得が必要'};
  if(step==='begin')try{store(buffer,[])}catch{}
  if(step==='end')attachWorkFeedback();
  sample={start:Date.now(),seen:new Set(),files:0,repeats:0,cached:0,shell:0,commands:0};
  if(step==='begin')sample.carry=previousEnd(data[1]??{});
  const result=await executeStep(step,data);
  if(step!=='begin')try{guardFollowup(step,result)}catch{}
  try{
   const row=measure(step,data,result);
   if(row){
    if(step==='begin'&&row.started){
     state.startup={revision:row.started,token:row.nonce};
     save();
     if(data[1]?.startupReceipt===true)result.startup=copy(state.startup);
    }
    const saved=load(buffer)??[];
    if(saved.length<32)store(buffer,[...saved,row]);
   }
  }catch{}
  sample=null;
  return result;
 }
 async function executeStep(step,data){
  if(busy)throw Error('同時操作禁止');
  busy=true;
  let writing=false,active=false;
  try{
   if(step==='begin'){
    turn=session=state=null;active=true;
    const [input,{binding,origin,privateDir,transferHelper,previous=[],stamp,awaitingNumber,quoted:wasQuoted,inEnvelope,compact=false,handover=false,stop=false,readOnly=false,modelTask}]=data;
    const msg=typeof input==='string'?input.trim():'';
    const quoted=!!wasQuoted||msg.startsWith('【自動連絡');
    const brief=!!(handover===true||origin?.succession||binding?.titleHint||directory.isReply(msg))&&!quoted&&!inEnvelope;
    const bounded=msg.length<=12||msg.length===13&&msg.endsWith('。')||binding?.who==='取締役会'&&directory.parse(msg);
    const message=open.commandInput?open.commandInput(msg,binding?.who):bounded?msg:'';
    state=copy({revision,taskNotice:msg.startsWith('【自動連絡'),brief,compact:compact===true,options:{binding,origin,privateDir,transferHelper,message,
     context:{stamp,awaitingNumber,quoted,inEnvelope,...(stop?{stop:true}:{}),...(readOnly?{readOnly:true}:{}),
      ...(!msg||/^(?:[0-9０-９]+|[一二]|順次進行)[。．、.,，｡､]?(?:[ \t　]*\/\/[^\n]*)?$/u.test(msg)?{priorityBlocked:true}:{})}},seen:previous,receipts:[]});
    const work=data[1].work??{};
    let current;
    try{current=scopeCheck(work)}catch{current=()=>false}
    await connect();
    const out=inspect(session.view,true);
    // The owner already obtained the full queue. Never invoke a second read.
    if(state.command==='next'&&out.status==='checked'&&session.proof().owner&&turn.revision===revision){
     try{
      const choice=policy.preflight(state,work);
      if(choice.use&&current()){
       const advice=await assist(state,session.workView(),work,choice,current,sample.start);
       if(advice){out.workAdvice=advice;out.usageNotice=modelAssistModule().declaration({model:work.model,engineUsed:true});}
      }
     }catch{/* Keep the official read and the existing follow-up flow. */}
    }
    let eligible=false;
    if(!out.usageNotice&&work.stop!==true&&state.command==='other'&&work.taskEvidence&&out.status==='checked'&&out.pending===0){
     try{eligible=turn.revision===revision&&current()&&policy.supported(state)}catch{}
    }
    if(eligible){
     const advice=modelAssist({...work.taskEvidence,model:work.model,need:work.need},true);
     if(advice.usageNotice){
      out.workTaskAdvice=advice;out.usageNotice=advice.usageNotice;
     }
    }
    // Risk cues do not depend on whether a progression/operation is allowed.
    // No new reads; the existing owner snapshot is the only input.
    try{
     if(turn.revision===revision){
      guardStart(state,work,current);
      guardAdvice(state,out,{stage:work.taskEvidence?.stage});
     }
    }catch{}
    // Always report status, without an additional read or engine invocation.
    if(!out.usageNotice)out.usageNotice=modelAssistModule().declaration({model:work.model,engineUsed:out.status==='checked'?false:undefined});
    // A missing stage must not quietly turn low-model support off. Ask the
    // caller for already known typed stage evidence, not new I/O or invented
    // evidence; a reminder alone is never counted as actual use.
    if(state.command==='other'&&state.guardContext&&!state.guardContext.high&&
       !work.taskEvidence&&out.status==='checked'&&out.pending===0&&
       out.usageNotice.support==='未使用')
     out.workSupportRequired={action:'modelAssist',reason:'stage_evidence_missing',
      advisory:true,extraReads:0,extraCalls:0};
    const recommendation=recommendModel({command:state.command,message:msg,task:modelTask,view:session.view,origin,context:state.options.context});
    if(recommendation&&!(recommendation.model==='Sol medium'&&modelAssistModule().isAstra(work.model)&&out.workTaskAdvice?.action!=='recommend-down'))out.modelRecommendation=recommendation;
    // A published office can outlive the host session that issued its
    // notice. Resume from the verified owner ledger, never from chat text.
    if(flow&&(state.command==='other'||state.command==='next'&&out.handoverDue)&&out.status==='checked'&&!quoted&&!inEnvelope&&!awaitingNumber&&
       (out.handoverDue||state.brief)&&!binding.pending&&!binding.titleHint&&origin?.kind==='manual'&&
       origin.conversationUrl===binding.url&&!origin.acting&&!origin.succession&&!origin.appointment&&
       !origin.test&&!origin.stopped&&!origin.revoked){
     state.reviewing=true;
     const resumed=await flow.run({state,turn,step:'resume',data:{}});
     out.canAskCommand=false;
     out.followUp=resumed.followUp;
     if(resumed.alerts||!resumed.sameInbox)out.recheck=resumed;
    }
    if(state.command==='series'&&out.status==='checked'){
     out.series=await turn.seriesStart(state.options.context.stamp,!!out.senderStage);
     if(out.series.status==='running')state.seriesRun=out.series.run;
    }
    return out;
   }
   const saved=load(slot);
   if(!saved||saved.revision!==revision||saved.closed||saved.blocked||saved.writing||state&&!same(saved,state))
    return {status:'stopped',step,retry:false,detail:'最新の担当・版・未確定操作を照合して開始'};
   if(saved.taskNotice&&!['end','after'].includes(step))return {status:'stopped',step,retry:false};
   // Only a pure input check; no authority or cursor is granted. A corrected
   // request must still pass all the ordinary classification and version gates.
   if(saved.command==='next'&&saved.view?.status==='checked'&&['record','receive'].includes(step)){
    const invalid=inputGuard.check(step==='record'?data:data?.records??[],{nonempty:step==='record'});
    if(invalid)return {...invalid,step};
   }
   if((step==='send'||step==='issue')&&open.retiredRecipient?.(step==='issue'?data.to:data[1]))
    return {status:'stopped',step,retry:false,diagnostic:'retired_recipient',detail:'ThreadDeck は廃止済み。全宛先に未送信'};
   active=true;
   if(step==='efficiency'){
    const {binding:b,origin:o,context:c}=saved.options;
    if(b.who!=='業務改善室'||!c.stamp||o.stopped||o.test||o.revoked||o.kind!=='manual'||o.designatedOwner!==b.who||o.conversationUrl!==b.url||
       b.pending||o.acting||o.succession||o.appointment||c.quoted||c.inEnvelope||c.awaitingNumber||
       saved.command!=='other'||saved.view?.status!=='checked')return {status:'stopped'};
    const verified=await open({tools,repo,revision,...saved.options});
    const current=await verified.begin(saved.options.message,c,undefined,saved.seen);
    if(current.view.status!=='checked'||current.view.command!=='other'||current.version!==saved.version)
     return {status:'stopped'};
    return await verified.efficiency(data);
   }
   if(step==='series'){
    if(!session)state=copy(saved);
    const {binding,origin,privateDir,transferHelper}=state.options;
    if(state.command!=='series'||!state.seriesRun||binding.who!=='業務改善室'||origin?.kind!=='manual'||
       origin.conversationUrl!==binding.url||origin.designatedOwner!==binding.who||data.type==='start')
      return {status:'stopped',reason:'業務改善室の順次進行の開始が必要',retry:false};
    if(!turn)turn=await open({tools,repo,revision,privateDir,binding,origin,transferHelper,effort});
    const out=await turn.seriesStep({...copy(data),run:state.seriesRun});
    if(['completed','stopped'].includes(out.status))state.seriesReport=copy(out);
    return out;
   }
   if(step==='publication'&&!session&&saved.brief&&saved.compact&&saved.command==='other'){
    // Publication itself can retire the old URL. Reopen read-only for the
    // metadata check, never attempt a write or refresh via the retired URL.
    state=copy(saved);
    turn=await open({tools,repo,revision,...state.options});
   }else if(!session){
    state=copy(saved);
    // A new isolate never deserializes an authorization or a live session.
    // Reclassify and compare the full owner cursor, including job versions.
    await connect();
    const before=state.cursor,check=inspect(session.view);
    if(check.status!=='checked'||check.alerts||step!=='after'&&(before!==state.cursor||state.accepted&&check.pending)){
     delete state.priority;
     state.accepted=false;
     return {status:'review',step,executed:false,check};
    }
    state.accepted=false;
    if(step==='after')return check;
    // Reconnecting has already classified this message and performed the
    // full, fresh, read-only overview. Only this end call can consume it.
    // connect() just performed the final independent, live pass. Never
    // skip the initial pass, or reuse a prior turn or an outstanding write.
    if(step==='end'&&state.compact&&['other','next'].includes(state.command)&&
       !data?.question&&!state.brief&&!state.reviewing&&!state.taskNotice&&
       !state.options.origin.acting&&!state.options.origin.succession&&!state.options.binding.pending&&
       !state.options.binding.titleHint&&!state.handover&&!state.recovery&&!state.priority&&
       !state.view.pending&&!state.view.incomplete?.length&&!state.view.handoverDue&&
       !state.view.unconfirmed?.length&&!state.view.deferred&&check.status==='checked'&&
       !check.alerts&&!check.jobs&&!check.jobRows&&!check.removed&&before===state.cursor){
     state.closed=true;
     return check;
    }
    // The reconnect inspection was internal. Diff against the last visible pass.
    if(state.compact&&state.command==='next'&&['after','end'].includes(step)){
     state.view=saved.view;
     state.shownMail=saved.shownMail;
    }
    if(step==='end'&&state.command==='overview'){
     state.closed=true;
     return overviewEnd(data,check);
    }
   }
   if(step==='resume'||step==='handover'||step==='publication'||step==='completeHandover'){
    const following=state.reviewing&&['resume','completeHandover'].includes(step)&&
     (state.command==='other'||state.command==='next'&&session.proof().owner&&
      (!state.view.pending||session.proof().processed));
    if(!flow||!following&&(state.command!=='other'||!state.brief||!state.compact)||state.options.origin?.appointment)
     return {status:'stopped',step,retry:false};
    const guard=phase=>{
     if(phase){state.writing=phase;writing=true}
     else{delete state.writing;writing=false}
     save();
    };
    const reopen=(origin,binding=state.options.binding)=>open({tools,repo,revision,...state.options,binding,origin});
    if(step==='publication')return await flow.publication({state,turn,reopen,key:data.key,limit:data.limit,delay:data.delay,
     sleep:ms=>new Promise(resolve=>setTimeout(resolve,ms))});
    return await flow.run({state,turn,step,data:copy(data),reopen,guard});
   }
   if(step==='after'||step==='end'){
    const closing=step==='end'&&flow&&(state.reviewing||state.command==='other'&&state.brief);
    const v=step==='after'?await session.after():await session.end(closing?{}:data);
    state.closed=session.proof().closed;
    if(!v)return {status:state.closed?'question':'not_due'};
    state.accepted=false;
    const check=inspect(v);
    if(closing){
     const result=await flow.finish(state,turn);
     return {...check,...result,...(check.status!=='checked'||check.alerts||!state.closed?{canAskCommand:false}:{})};
    }
    return step==='end'&&state.command==='overview'?overviewEnd(data,check):check;
   }
   if(step==='evidence'){
    if(state.brief||state.handover?.uncertain||state.taskNotice||state.options.context.stop||
       state.options.origin.acting||state.options.binding.pending||
       !['other','next'].includes(state.command)||state.view?.status!=='checked')return {status:'stopped'};
    return await session.evidence(data);
   }
   if(state.handover?.uncertain)return {status:'stopped',step,retry:false};
   if(step==='priorityOpen'||step==='priorityReceive'){
    const stop={status:'stopped',step,executed:false,retry:false};
    if(!priorityAllowed()||state.view.status!=='checked'||!state.view.pending||
       state.view.incomplete?.length||state.blocked||state.writing||state.closed)return stop;
    if(step==='priorityOpen'){
     delete state.priority;
     if(!fields(data,['key','usefulness','urgency']))return stop;
     const opened=await session.priorityOpen(copy(data));
     if(opened.status!=='checked')return opened;
     const {key,original,digest}=opened;
     if(key!==data.key||!original||!/^[a-f0-9]{64}$/.test(digest)||
        !state.view.letters.some(x=>x.key===key&&x.original===original))return stop;
     state.priority={...copy(data),digest,cursor:state.cursor};
     return {status:'checked',key,digest,original};
    }
    const chosen=state.priority;
    delete state.priority;
    if(!chosen||!fields(data,['key','digest','summary'])||data.key!==chosen.key||
       data.digest!==chosen.digest||chosen.cursor!==state.cursor)return stop;
    const {key,digest,summary}=data,{usefulness,urgency}=chosen;
    state.writing=step;save();writing=true;
    const receipt=await session.priorityReceive({key,digest,usefulness,urgency,summary});
    if(['review','stopped'].includes(receipt.status)&&!receipt.operation){
     delete state.writing;writing=false;
     return {...stop,status:receipt.status};
    }
    if(receipt.status!=='verified')return fault(step,receipt);
    if(!/^[a-f0-9]{64}$/.test(receipt.operation)||!Number.isSafeInteger(receipt.ownerVersion))
     return fault(step,{status:'reconcile',key,operation:receipt.operation});
    // A receipt for information is never evidence for the batch reply route.
    state.receipts.push({step,receipt,key,digest,usefulness,urgency,summary});
    const out={status:'verified',key,proof:state.receipts.length,version:receipt.ownerVersion};
    delete state.writing;writing=false;save();
    try{
     await connect();
     out.check=inspect(session.view);
     if(out.check.status!=='checked'||state.view.letters.some(x=>x.key===key))throw Error('受領後の照合');
    }catch{
     return {...out,...fault(step,{status:'partial',key,committed:true,operation:receipt.operation})};
    }
    return out;
   }
   if(step==='successorRecovery'||step==='postStep'&&(state.options.origin?.succession||data.permit?.policy==='R17')){
    const {origin:o,binding:b,context:c}=state.options,h=o?.succession;
    const stop={status:'stopped',step,retry:false};
    if(!flow||!h||state.command!=='other'||!state.brief||!state.compact||o.kind!=='manual'||o.acting||
       o.test||o.stopped||o.revoked||o.appointment||o.designatedOwner!==b.who||b.pending!==true||
       h.ownerId!==b.ownerId||!c.stamp||c.quoted||c.inEnvelope||c.awaitingNumber||
       state.handover?.office||session.proof().closed||state.view?.status!=='checked'||
       state.view.incomplete?.length||state.view.alerts?.fresh?.length)return stop;
    const {succession,...direct}=o;
    if(flow.successor({...h,binding:b,origin:direct}).status!=='candidate')return stop;
    if(step==='postStep'){
     if(data.permit?.policy!=='R17'||data.permit.purpose!=='predecessor'||!same(data.permit,state.recoveryPermit))return stop;
    }else{
     const {mode,operation,expectedOffice}=data;
     if(mode==='inspect'){
      delete state.recovery;delete state.recoveryPermit;
      const r=await turn.successorRecovery(data,c.stamp);
      if(r.status==='checked')state.recovery=copy({expectedOffice:r.expectedOffice,pending:r.pending});
      return r;
     }
     // The preview restricts scope. The host rechecks the office, original
     // operation and every delivery again against fresh versioned records.
     const hits=state.recovery?.pending.filter(p=>p.operation===operation);
     if(!['request','finish','resume'].includes(mode)||data.authorized!==true||hits?.length!==1||
        (mode==='resume'&&(hits[0].resumable!==true||!hits[0].missing?.length))||
        hits[0].protected||hits[0].delivered!==(mode==='finish')||
        expectedOffice===undefined||expectedOffice!==state.recovery.expectedOffice)return stop;
     delete state.recoveryPermit;
     if(mode==='request'){
      const r=await turn.successorRecovery(data,c.stamp);
      if(r.status==='ready')state.recoveryPermit=copy(r.permit);
      return r;
     }
     delete state.handover;delete state.recovery;
     state.writing=step;save();writing=true;
     const r=await turn.successorRecovery(data,c.stamp);
     if(r.status!=='verified')return fault(step,r);
     if(r.operation!==operation||r.key!==hits[0].key||!Number.isSafeInteger(r.version)||r.version<1)
      return fault(step,{status:'reconcile',operation});
     delete state.writing;writing=false;
     return r;
    }
   }
   if(step==='postStep'||step==='directoryPermit'){
    const {origin,context,message}=state.options;
    const issue=step==='directoryPermit',standing=issue||data.permit?.policy==='R16';
    if(!['other','next','directory'].includes(state.command)||context.quoted||context.inEnvelope||
       context.awaitingNumber||origin.kind!=='manual'||origin.stopped||origin.test||origin.revoked||!origin.conversationUrl||
       !issue&&data.permit?.authorized!==true||state.view?.status!=='checked'||state.view.incomplete?.length||
       standing&&(state.command==='directory'?state.view.pending&&!session.proof().processed||state.view.requester!==(issue?data:data.permit?.facts)?.requester:
         state.command!=='other'||!origin.acting)||
       !issue&&state.command==='directory'&&data.permit.purpose!=='response'||
       state.command==='next'&&state.view.pending&&!session.proof().processed)return {status:'stopped',step,retry:false};
    if(issue)return turn.directoryPermit(data,context.stamp,message);
    return turn.postStep(data,state.seen,context.stamp,message);
   }
   if(step==='publishHandover'){
    const {origin:o,binding:b,context:c}=state.options,change=data.change;
    const stop={status:'review',executed:false,retry:false};
    if(b.who!=='取締役会'||o.designatedOwner!==b.who||o.kind!=='manual'||o.test||o.revoked||o.stopped||
       o.succession||o.appointment||state.taskNotice||state.brief||b.titleHint||state.handover?.uncertain||
       c.stop||c.readOnly||c.quoted||c.awaitingNumber||c.inEnvelope||session.proof().closed||
       !(state.command==='next'||state.command==='other'&&data.authorized===true)||
       !change?.to||!change.key||state.view.pending||state.view.status!=='checked'||state.view.alerts?.fresh?.length||
       (o.acting?change.name!==b.who||change.to!==o.conversationUrl:change.name===b.who||o.conversationUrl!==b.url))return stop;
    const current=await turn.inspect('check');
    const self=data.selfApproval!==undefined;
    if(self&&(!o.acting||typeof data.selfApproval!=='string'||!/^[a-f0-9]{64}$/.test(data.selfApproval)))return stop;
    const matches=current.directoryWork?.filter(w=>w.key===change.key&&w.owner===change.name&&
     (self?w.selfAvailable===true:w.actor===b.who&&w.stage==='両台帳照合・公開・再読'&&w.notice));
    if(current.status!=='checked'||current.pending||current.incomplete?.length||matches?.length!==1)return stop;
    const notice=self?'self:'+data.selfApproval:matches[0].notice;
    state.writing=step;save();writing=true;
    const r=await turn.syncDirectory({publish:true,handover:{change,notice}});
    if(r.status!=='verified')return fault(step,r);
    if(o.acting){
     delete o.acting;delete b.pending;b.url=o.conversationUrl;
    }
    await connect();
    const check=inspect(session.view);
    if(check.status!=='checked'||check.directoryWork?.some(w=>w.key===change.key)||
       !check.directoryReadback||check.directoryReadback.version!==r.version||
       check.directoryReadback.sha256!==(self?data.selfApproval:matches[0].target))return fault(step,{status:'reconcile',operation:r.operation});
    delete state.writing;writing=false;
    return {status:'verified',key:change.key,notice,version:r.version,check};
   }
   if(step==='issue'){
    if(state.brief){
     const origin=flow?.businessOrigin?.(state,data);
     if(!origin||session.proof().closed||state.view?.status!=='checked'||state.view.incomplete?.length||
        state.view.alerts?.fresh?.length)return {status:'stopped',step,retry:false,diagnostic:'business_origin'};
     const options={...state.options,origin};
     const fresh=await open({tools,repo,revision,...options,effort});
     const live=await fresh.begin(options.message,options.context,undefined,state.seen,true);
     if(live.version!==state.version||live.view.command!=='other'||live.view.status!=='checked'||
        live.proof().cursor!==state.cursor||live.proof().closed||live.view.alerts?.fresh?.length||
        live.view.incomplete?.length)return {status:'review',step,retry:false,executed:false};
     turn=fresh;session=live;state.options=options;state.brief=false;
     inspect(live.view);
    }
    const {origin,context,binding}=state.options;
    const {ref,to,subject,body,progress,recover}=data;
    const replies=data[batchProof];
    if(replies&&(state.command!=='next'||state.receipts.some(r=>r.reply===ref)))
     return {status:'stopped',step,retry:false};
    const allowed=state.command==='other'&&data.authorized===true||
     state.command==='next'&&session.proof().owner&&(!state.view.pending||session.proof().processed);
    if(!allowed||context.stop||context.readOnly||origin.revoked||context.quoted||context.inEnvelope||context.awaitingNumber||state.brief||origin.kind!=='manual'||
       !origin.conversationUrl||origin.designatedOwner!==binding.who||origin.succession||origin.appointment||
       origin.stopped||origin.test||!ref||!subject||!body||!to||progress===null||state.view.status!=='checked'||
       state.view.incomplete?.length||state.view.alerts?.fresh?.length||session.proof().closed)
     return {status:'stopped',step,retry:false};
    state.writing=step;save();writing=true;
    const r=await turn.send(ref,to,subject,body,{progress,recover,replies});
    if(r.status==='invalid_input'&&r.executed===false&&r.diagnostic==='recipient_not_registered'&&!recover){
     delete state.writing;writing=false;save();return {...r,step};
    }
    if(r.status!=='verified')return fault(step,r);
    const receipt=turn.sent(r.key);
    if(!receipt?.original||!receipt.rechecked||!(/^[a-f0-9]{64}$/).test(receipt.operation))return fault(step,{status:'reconcile'});
    state.receipts.push({step,receipt,reply:ref});
    delete state.writing;writing=false;
    const out={status:['none','verified'].includes(receipt.progress)?'verified':'partial',
     key:r.key,to,delivery:'verified',progress:receipt.progress,proof:state.receipts.length,
     ...(r.boardAction?{boardAction:r.boardAction}:{})};
    if(out.status==='partial')Object.assign(out,{retry:false,operation:receipt.operation});
    // Refresh even on a progress failure. Update the cursor without
    // acknowledging old or new letters and retain the separate end check.
    save();
    try{
     await connect();
     const check=inspect(session.view);
     if(check.status!=='checked'||check.alerts)out.status='partial';
     out.check=check;
    }catch{
     state.blocked=true;out.status='partial';out.retry=false;out.check={status:'unconfirmed'};
    }
    return out;
   }
   const p=session.proof();
   if(!p.owner||p.closed||state.command==='directory'&&step!=='receive'||step!=='receive'&&state.view.pending&&!p.processed||
      step==='receive'&&(!state.view.pending||p.processed))
    return {status:'stopped',step,retry:false,detail:'分類・未受領便を確認'};
   state.writing=step;save();writing=true;
   const r=step==='receive'?await session.receive(data):step==='record'?await session.record(data):await turn.send(...data);
   if(r.status==='invalid_input'&&r.executed===false){
    delete state.writing;writing=false;return {...r,step};
   }
   if(r.status!=='verified')return fault(step,r);
   const receipt=step==='send'?turn.sent(r.key):r;
   if(!/^[a-f0-9]{64}$/.test(receipt?.operation)||
      (step==='send'?!receipt.original:!Number.isSafeInteger(r.ownerVersion)))return fault(step,{...r,status:'reconcile'});
   // Missing sender metadata disables batch replies for that letter. It must
   // never obscure a confirmed receipt if the subsequent read fails.
   const evidence=step==='receive'?{received:state.view.letters.map(x=>
    [x.key,/^[^\r\n]*\n送信元　([^\r\n]+)/.exec(x.original)?.[1]||''])}:step==='send'?{reply:data[0]}:{};
   state.receipts.push({step,receipt,...evidence});
   const out={status:'verified',proof:state.receipts.length};
   if(step==='send')Object.assign(out,{key:r.key,original:receipt.original,...(r.boardAction?{boardAction:r.boardAction}:{})});
   else Object.assign(out,{version:r.ownerVersion});
   delete state.writing;writing=false;
   if(step==='receive'){
    state.accepted=true;
    const v=await session.after();
    if(v){
     state.accepted=false;out.check=inspect(v);
     if(out.check.status!=='checked')out.status='partial';
    }
   }
   return out;
  }catch(e){
   if(!state)state={revision};
   if(e?.stage&&['stopped','reconcile'].includes(e.stage.status))
    return fault('stageOwner',e.stage);
   // Never serialize transport objects, stack traces or arbitrary errors.
   const safe=/^(発言元|正本参照|保護中|記録対象|受信結果|受信原文|適用版|自部署の処理指示|未処理便あり|受領未確認|再照合が必要)/u;
   const diagnostic=e?.diagnostic??(safe.test(e?.message)?e.message.slice(0,100):'検査または接続を確認');
   return fault(step,{status:writing?'reconcile':step==='receive'&&state.accepted?'partial':'unconfirmed',
    diagnostic,...(step==='receive'&&state.accepted?{committed:true}:{})});
  }finally{
   busy=false;
   if(active&&state)save();
  }
 }
 // One host call, one fully verified issue per decision. Reuse the normal
 // dispatch, audit and recovery path. Never replay or infer the next decision.
 const batchProof=Symbol();
 async function replyMany(decisions){
  const s=load(slot),sent=[],stop={status:'stopped',retry:false};
  if(!s||s.revision!==revision||s.command!=='next'||s.closed||s.writing||s.blocked||
     s.view?.status!=='checked'||!Array.isArray(decisions)||!decisions.length)return stop;
  const parents=s.receipts.flatMap(r=>r.received||[]);
  const order=new Map(parents.map(([key,sender],i)=>[key,{sender,i}]));
  const used=new Set(s.receipts.map(r=>r.reply).filter(Boolean)),events=new Set();
  const items=copy(decisions),plan=[];
  for(const m of items){
   const p=order.get(m?.ref);
   if(!p||used.has(m.ref)||p.sender!==m.to||!p.sender||p.sender===s.options.binding.who||
      open.retiredRecipient?.(m.to)||Object.keys(m).some(k=>!['ref','to','subject','body','progress'].includes(k))||
      ![m.subject,m.body].every(x=>typeof x==='string'&&x.trim())||/[\r\n]/.test(m.subject))return stop;
   const d=m.progress;
   if(!d||![d.event,d.job,d.kind,d.text,d.state].every(x=>typeof x==='string'&&x.trim())||
      events.has(d.event)||d.job.split('/')[0]!==m.ref.split('/')[0]||
      !['進行中','完了','未着手','確認待ち','保留','本人判断待ち'].includes(d.state))return stop;
   events.add(d.event);used.add(m.ref);plan.push(m);
  }
  plan.sort((a,b)=>order.get(a.ref).i-order.get(b.ref).i);
  const keys=plan.map(m=>[m.ref,m.to]);
  for(const m of plan){
   const result=await run('issue',{...m,[batchProof]:keys});
   if(result.status!=='verified'||result.delivery!=='verified'||result.progress!=='verified')
    return {status:'interrupted',sent,at:m.ref,result,retry:false};
   sent.push({ref:m.ref,key:result.key,proof:result.proof});
   const check=result.check;
   if(check?.status!=='checked'||check.pending||check.alerts||check.incomplete?.length)
    return {status:'review',sent,check,retry:false};
  }
  return {status:'verified',sent};
 }
 // Local, invocation-scoped correlation only. It never authorizes an action.
 function startupCheck(token){
  const s=load(slot),a=s?.startup;
  if(!a||s.revision!==revision||a.revision!==revision||s.blocked||s.writing||
     !/^[a-f0-9]{32}$/.test(a.token)||a.token!==token)
   return {status:'unconfirmed',action:'review',code:'startup_unconfirmed',advisory:true};
  return {status:'checked',revision,closed:!!s.closed,advisory:true};
 }
 function read(key){
  const s=load(slot);
  if(!s||s.revision!==revision)return {status:'unconfirmed'};
  if(Number.isSafeInteger(key)&&key>0)return s.receipts?.[key-1]??{status:'unconfirmed'};
  if(key==='failure')return s.failure??{status:'unconfirmed',step:s.writing};
  if(key==='version')return {revision,version:s.version,cursor:s.cursor};
  if(key==='view')return s.blocked||s.writing?
   {status:'unconfirmed',step:s.failure?.step??s.writing}:s.view??{status:'unconfirmed'};
  if(key==='alerts')return s.seen;
  if(key==='series')return s.seriesReport??{status:'unconfirmed'};
  if(key==='resume'||key==='handover')return s[key]??{status:'unconfirmed'};
  throw Error('unknown detail');
 }
 const series=(event={type:'next'})=>run('series',event);
 // Single-host driver. A split browser host can use the same durable one-step
 // protocol and hand back only the result of the browser action.
 async function driveSeries({perform,reconnect,sleep=ms=>new Promise(done=>setTimeout(done,ms))}){
  if(typeof perform!=='function'||typeof reconnect!=='function')throw Error('browser adapter required');
  let next=await series();
  while(next.status==='wait'||next.status==='browser'){
   if(next.status==='wait'){
    try{await sleep(next.ms)}
    catch(e){
     if(e?.code!=='BROWSER_RESET')return series({type:'abort',reason:'transport'});
     try{await reconnect()}catch{return series({type:'abort',reason:'reset_failed'})}
    }
    next=await series();continue;
   }
   const task=next.task;
   let event;
   try{event=await perform(task)}
   catch(e){
    if(e?.code==='BROWSER_RESET'){
     try{await reconnect();event={type:'reset',notExecuted:e.notExecuted===true}}
     catch{event={type:'error',reason:'reset_failed'}}
    }else event={type:task.kind==='send'?'lost':'error',reason:'transport'};
   }
   if(!event?.type)event={type:task.kind==='send'?'lost':'error',reason:'transport'};
   next=await series({...event,token:task.token});
  }
  return next;
 }
 function jobs(keys){
  const view=read('view');
  if(view?.status!=='checked'||!Array.isArray(view.jobs)||!Array.isArray(keys)||
     !keys.length||new Set(keys).size!==keys.length)return {status:'unconfirmed'};
  const selected=view.jobs.filter(j=>keys.includes(j.job));
  return selected.length===keys.length?{status:'checked',jobs:copy(selected)}:{status:'unconfirmed'};
 }
 // Read-only CI observer. Pin explicit commit, event, workflow and run.
 // No discovery from mail, raw logs, user strings or mutation callbacks.
 const ci=(targets,{waitMs=0,artifactName}={})=>observe(targets,waitMs,false,artifactName);
 const build=(target,{waitMs=900000,artifactName}={})=>observe([target],waitMs,true,artifactName);
 async function observe(targets,waitMs,discover,artifactName){
  const positive=x=>Number.isSafeInteger(x)&&x>0;
  const stop={status:'unconfirmed'};
  const current=load(slot);
  if(!current||current.revision!==revision||current.closed||current.writing||current.blocked||
     current.view?.status!=='checked'||current.options?.origin?.kind!=='manual'||current.taskNotice||
     current.options?.context?.stop||current.options?.origin?.stopped||current.options?.origin?.revoked||
     current.options?.origin?.acting||current.options?.binding?.pending||current.options?.origin?.test||
     !Array.isArray(targets)||!targets.length||targets.length>12||
     !Number.isSafeInteger(waitMs)||waitMs<0||waitMs>900000)return stop;
  if(artifactName!==undefined&&(targets.length!==1||typeof artifactName!=='string'||!artifactName.trim()||
     artifactName.length>255||/[\x00-\x1f\x7f]/.test(artifactName)))return stop;
  const requests=copy(targets);
  const groups=new Map(),ids=new Set();
  for(const [i,t] of requests.entries()){
   if(!t||Object.keys(t).sort().join()!==(discover?'event,head,repo,workflow':'event,head,repo,run,workflow')||
      typeof t.repo!=='string'||!/^nita-kengo\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(t.repo)||
      typeof t.head!=='string'||!/^[a-f0-9]{40}$/.test(t.head)||typeof t.event!=='string'||
      !/^[a-z][a-z0-9_]*$/.test(t.event)||!positive(t.workflow)||(!discover&&!positive(t.run))||ids.has(t.run))return stop;
   ids.add(t.run);
   const key=JSON.stringify([t.repo,t.head,t.event]);
   if(!groups.has(key))groups.set(key,[]);
   groups.get(key).push(i);
  }
  const until=Date.now()+waitMs,results=Array(requests.length);
  let remaining=Math.floor(waitMs/30000);
  const get=async(fn,args,key,max)=>{
   const response=await fn(args);
   if(response.isError)throw Error();
   const page=response.structuredContent??JSON.parse(response.content[0].text);
   const rows=page[key];
   if(!Array.isArray(rows)||rows.length>=max||page.has_more||page.next_cursor||page.next||
      page.total_count!==undefined&&page.total_count!==rows.length||
      rows.some(r=>!positive(r?.id))||new Set(rows.map(r=>r.id)).size!==rows.length)throw Error();
   return rows;
  };
  const matches=(r,t)=>['head_sha','run_id','repository_full_name','workflow_id','event'].every((key,i)=>
    r[key]===undefined||r[key]===[t.head,t.run,t.repo,t.workflow,t.event][i]);
  const failure=['failure','timed_out','cancelled','action_required','startup_failure'];
  do{
   const live=load(slot);
   if(!live||live.revision!==revision||live.closed||live.writing||live.blocked||
      !same(current.options,live.options)||current.cursor!==live.cursor)return stop;
   for(const indices of groups.values()){
    const pending=indices.filter(i=>!results[i]||results[i].status==='waiting');
    if(!pending.length)continue;
    const {repo,head,event}=requests[pending[0]];
    let rows;
    try{
     rows=await get(tools.mcp__codex_apps__github_fetch_commit_workflow_runs,
      {repo_full_name:repo,commit_sha:head,event},'workflow_runs',100);
    }catch{return stop}
    if(discover){
     const t=requests[0],found=rows.filter(x=>x.workflow_id===t.workflow);
     if(rows.some(x=>!positive(x.workflow_id))||found.length>1)return stop;
     if(!found.length&&!t.run){results[0]={status:'waiting'};continue}
     if(found.length!==1||t.run&&t.run!==found[0].id)return stop;
     t.run=found[0].id;
    }
    for(const i of pending){
     const t=requests[i],run=t.run,r=rows.find(x=>x.id===run);
     results[i]={run,status:'unconfirmed'};
     if(!r||r.workflow_id!==t.workflow||!matches(r,t)||r.run_attempt!==undefined&&!positive(r.run_attempt))continue;
     if(['queued','in_progress','waiting','requested','pending'].includes(r.status)&&r.conclusion==null){
      results[i]={run,status:'waiting'};continue;
     }
     if(r.status!=='completed'||!['success',...failure].includes(r.conclusion))continue;
     try{
      const list=await get(tools.mcp__codex_apps__github_fetch_workflow_run_jobs,
       {repo_full_name:repo,run_id:run},'jobs',30);
      if(!list.length||list.some(j=>!matches(j,t)||j.run_attempt!==undefined&&!positive(j.run_attempt)||j.status!=='completed'||
          (r.run_attempt!==undefined&&j.run_attempt!==undefined&&j.run_attempt!==r.run_attempt)))continue;
      if(r.conclusion==='success'&&list.every(j=>j.conclusion==='success')){
       const passed={run,status:'passed',jobs:list.length};
       if(artifactName!==undefined){
        results[i]={run,status:'unconfirmed',stage:'artifact'};
        const files=await get(tools.mcp__codex_apps__github_fetch_workflow_run_artifacts,
         {repo_full_name:repo,run_id:run,name:artifactName},'artifacts',30);
        const f=files[0],w=f?.workflow_run;
        if(files.length!==1||f.name!==artifactName||!matches(f,t)||w?.id!==run||w.head_sha!==head||!matches(w,t)||
           f.repository!==undefined&&f.repository?.full_name!==repo||
           f.expired!==false||f.expires_at!=null&&!(Date.parse(f.expires_at)>Date.now())||
           !positive(f.size_in_bytes)||f.digest!=null&&(typeof f.digest!=='string'||!/^sha256:[a-f0-9]{64}$/.test(f.digest)))continue;
        passed.artifact={id:f.id,bytes:f.size_in_bytes};
       }
       results[i]=passed;
      }else results[i]={run,status:'review',conclusion:r.conclusion,
       jobs:list.filter(j=>j.conclusion!=='success').map(j=>[j.id,failure.includes(j.conclusion)?j.conclusion:'other'])};
     }catch{/* Preserve unconfirmed, never infer success from a missing page. */}
    }
   }
   if(!results.some(r=>r.status==='waiting')||remaining--<=0||Date.now()+30000>until)break;
   await new Promise(resolve=>setTimeout(resolve,30000));
  }while(true);
  return {status:results.every(r=>r.status==='passed')?'passed':
   results.some(r=>r.status==='unconfirmed')?'unconfirmed':results.some(r=>r.status==='review')?'review':'waiting',results};
 }
 async function use(name,args=[],data=null){
  if(!/^[a-f0-9]{40}$/.test(revision)||!/^[-a-zA-Z0-9_./]+$/.test(repo)||repo.startsWith('-')||
     !Array.isArray(args)||!args.every(x=>typeof x==='string'&&!/[\x00-\x1f]/.test(x)))throw Error('invalid program call');
  const table={
   policy:['project-policy.cjs','show'],help:['project-policy.cjs','--help'],
   current:['role.mjs','current'],runtime:['ledger-runtime.mjs'],reuse:['reuse-check.cjs']
  };
  if(!Object.hasOwn(table,name)||name==='current'&&data?.historyChecked!==true||
     !['policy','help'].includes(name)&&args.length)throw Error('unsupported operation');
  const [file,...fixed]=table[name],quote=x=>"'"+x.replace(/'/g,"'\\''")+"'";
  const install='git -C '+repo+' show '+revision+':tools/turn-bundle.py | python3 -I - '+repo+' '+revision+
   ' '+repo+'/.git/verified-runtime';
  const cmd='set -eo pipefail; dir=$('+install+" | python3 -I -c 'import sys,json; print(json.load(sys.stdin)[\"codeDir\"])'); "+
   'node --experimental-sqlite --disable-warning=ExperimentalWarning "$dir/'+file+'" '+fixed.concat(args).map(quote).join(' ')+
   " <<'INPUT'\n"+JSON.stringify(data)+"\nINPUT";
  const r=await tools.exec_command({cmd,max_output_tokens:12000});
  if(r.exit_code!==0)throw Error('program not confirmed');
  return ['policy','help'].includes(name)?r.output.trim():JSON.parse(r.output);
 }
 async function adapter(name){
   const cmd='python3 -I - '+repo+' '+revision+" "+name+" <<'SOURCE'\n"+`import subprocess as sp,json,sys,hashlib
def git(*a):return sp.check_output(['git','-C',sys.argv[1],*a])
def blob(ext):
 oid=git('rev-parse',sys.argv[2]+':tools/development/'+sys.argv[3]+'.'+ext).decode().strip()
 data=git('cat-file','blob',oid)
 if hashlib.sha1(b'blob '+str(len(data)).encode()+bytes([0])+data).hexdigest()!=oid:raise ValueError()
 return data.decode()
print(json.dumps([blob('cjs'),blob('py')]))
SOURCE`;
   const r=await tools.exec_command({cmd,max_output_tokens:9000});
   if(r.exit_code!==0)throw Error();
   const [code,worker]=JSON.parse(r.output);
   const deliver=Function('module',code+'\nreturn module.exports')({});
   return {deliver,worker};
 }
 async function commitBuild(request,permit){
  if(!await currentMain())return {status:'unconfirmed',stage:'revision'};
  const snapshot=load(slot),stop={status:'unconfirmed',stage:'session'};
  const live=()=>{
   const a=load(slot),o=a?.options,c=o?.context;
   return snapshot&&a&&a.revision===revision&&!a.closed&&!a.writing&&!a.blocked&&!a.taskNotice&&!a.brief&&
    a.view?.status==='checked'&&['other','next'].includes(a.command)&&o.origin.kind==='manual'&&
    !o.origin.test&&!o.origin.acting&&!o.origin.revoked&&!o.origin.stopped&&!o.binding.pending&&
    !c?.readOnly&&!c?.stop&&!c?.quoted&&!c?.inEnvelope&&!c?.awaitingNumber&&
    snapshot.cursor===a.cursor&&same(snapshot.options,o)&&!busy;
  };
  if(!live()||typeof permit!=='function'||!/^[a-f0-9]{40}$/.test(revision)||!/^[-a-zA-Z0-9_./]+$/.test(repo)||repo.startsWith('-'))return stop;
  try{
   const {deliver,worker}=await adapter('commit-build');
   const inspect=async()=> (await open({tools,repo,revision,...snapshot.options})).inspect('resume');
   return await deliver({tools,build,live,worker,request,permit,inspect,owner:snapshot.options.binding.who});
  }catch{return {status:'unconfirmed',stage:'adapter'}}
 }
 // Fetch the delivery adapter only on explicit handoff, never during inbox checks.
 async function apk(request,permit){
  if(!await currentMain())return {status:'unconfirmed',stage:'revision'};
  const original=load(slot),stop={status:'unconfirmed',stage:'session'};
  const live=()=>{
   const a=load(slot);
   return original&&a&&a.revision===revision&&a.view?.status==='checked'&&!a.closed&&!a.writing&&!a.blocked&&
    !a.taskNotice&&a.options?.origin?.kind==='manual'&&!a.options.origin.acting&&!a.options.origin.test&&
    !a.options.origin.revoked&&!a.options.origin.stopped&&!a.options.context?.stop&&!a.options.binding?.pending&&
    a.cursor===original.cursor&&same(a.options,original.options)&&!busy;
  };
  if(!live()||typeof permit!=='function'||!/^[a-f0-9]{40}$/.test(revision)||!/^[-a-zA-Z0-9_./]+$/.test(repo)||repo.startsWith('-'))return stop;
  if(!/^[a-zA-Z0-9_-]{1,80}$/.test(request?.deliveryId??''))return stop;
  const key='apk.'+original.options.binding.ownerId+'.'+request.deliveryId;
  if(!/^[0-9a-f]{64}$/.test(request?.sha256)||load(key))return {status:'unconfirmed',stage:'request-or-prior-save'};
  const lock=()=>{if(load(key)||!live())throw Error();store(key,{attempted:true})};
  try{
   const {deliver,worker}=await adapter('apk-delivery');
   if(!live())return stop;
   const result=await deliver({tools,build,live,lock,worker,root:original.options.privateDir,
    helper:original.options.transferHelper,request,permit:async(...a)=>await currentMain()&&await permit(...a)});
   if(result.id)store(key,{attempted:true,id:result.id});
   return result;
  }catch{return {status:'unconfirmed',stage:'adapter'}}
 }
 return {startupCheck,modelRecommendation:recommendModel,modelAssist:input=>modelAssist(input),modelDeclaration,workPolicy:input=>policy(input),workRead,workFeedback,use,jobs,ci,build,apk,commitBuild,series,driveSeries,replyMany,evidence:keys=>run('evidence',copy(keys)),efficiency:period=>run('efficiency',copy(period)),publishHandover:data=>run('publishHandover',copy(data)),issue:data=>run('issue',copy(data)),begin:(input,options)=>{
   // A caller may package the exact user message and the normal options
   // in one object. Normalize only that explicit shape, never infer the
   // message, identity, stamp or authority from a previous invocation.
   if(options===undefined&&input&&typeof input==='object'&&!Array.isArray(input)&&Object.hasOwn(input,'input')){
    const {input:message,...rest}=input;input=message;options=rest;
   }
   if(typeof input!=='string'||!options||typeof options!=='object'||Array.isArray(options))
    return Promise.resolve({status:'invalid_input',step:'begin',executed:false,retry:true,diagnostic:'begin_arguments',detail:'本人の発言全文と設定付きの options を渡してください'});
   return run('begin',[input,options]);
  },receive:(summaries,records=[])=>run('receive',{summaries,records}),
  priorityOpen:data=>run('priorityOpen',copy(data??{})),priorityReceive:data=>run('priorityReceive',copy(data??{})),
  resume:(options={})=>run('resume',options),handover:(options={})=>run('handover',options),
  completeHandover:review=>run('completeHandover',review),
  successorRecovery:(data={mode:'inspect'})=>run('successorRecovery',copy(data)),
  successor:options=>flow.successor(options),discover:(adapter,options)=>flow.discover(adapter,options),
  publication:(key,options={})=>run('publication',{...options,key}),
  chat:(browser,tab)=>chatPost(browser,tab,async permit=>{
   const fresh=await run('directoryPermit',copy(permit.facts));
   return fresh.status==='ready'&&same(fresh.permit,permit);
  }),
  directoryPermit:facts=>run('directoryPermit',copy(facts)),postStep:data=>run('postStep',copy(data)),
  programs:async(query='',offset=0,limit=30)=>{
   if(!/^[a-f0-9]{40}$/.test(revision)||!/^[-a-zA-Z0-9_./]+$/.test(repo)||repo.startsWith('-'))throw Error('unverified checkout');
   const payload=JSON.stringify({query,offset,limit});
   const r=await tools.exec_command({cmd:'python3 -I -c "$(git -C '+repo+' show '+revision+
    ':tools/programs.py)" '+repo+' '+revision+" <<'REQUEST'\n"+payload+'\nREQUEST',max_output_tokens:12000});
   if(r.exit_code!==0)throw Error('program list unavailable');
   return JSON.parse(r.output);
  },
  record:records=>run('record',records),send:(...args)=>run('send',args),after:()=>run('after'),end:(options={})=>run('end',options),read};
};
