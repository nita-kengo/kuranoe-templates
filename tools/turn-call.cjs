// Work host only. Code and settings come from the verified checkout and
// the caller. No envelope, display result or checkpoint is a write permit.
module.exports=function shortEntry({tools,store,load,open,flow,repo,revision}){
 const slot='kuranoe.turn';
 const copy=x=>JSON.parse(JSON.stringify(x));
 const same=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
 let turn,session,state,busy=false;
 function save(){
  store(slot,copy(state));
 }
 function inspect(view,first=false){
  const {status,pending,letters,jobs,cursor,command,alerts,...rest}=view;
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
  if(state.compact&&out.status==='checked'){
   if(state.brief&&state.command==='other'&&flow){
    delete out.letters;
    Object.assign(out,flow.inbox(state,view));
   }
   if(out.jobs?.length>=4){
    const columns=[...new Set(out.jobs.flatMap(row=>Object.keys(row)))];
    const rows=out.jobs.map(row=>columns.map(c=>row[c]??null));
    if(JSON.stringify([columns,rows]).length<JSON.stringify(out.jobs).length){
     out.jobColumns=columns;out.jobRows=rows;delete out.jobs;
    }
   }
   if(!first&&state.command==='overview'&&state.shownOverview&&typeof out.overview==='string'&&
      state.shownOverview===out.overview&&!out.incomplete?.length&&!out.alerts){
    delete out.overview;out.sameOverview=true;
   }
   // Only a full prior response explicitly shown in this turn qualifies.
   if(first&&out.overview)state.shownOverview=out.overview;
  }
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
  turn=await open({tools,repo,revision,privateDir,binding,origin,transferHelper});
  session=await turn.begin(message,context,undefined,state.seen);
  if(!session.version||!session.proof().cursor||state.version&&session.version!==state.version||
     state.command&&state.command!==session.view.command)throw Error('適用版・分類の不一致');
  state.version=session.version;
  state.command=session.view.command;
 }
 async function run(step,data){
  if(busy)throw Error('同時操作禁止');
  busy=true;
  let writing=false,active=false;
  try{
   if(step==='begin'){
    turn=session=state=null;active=true;
    const [input,{binding,origin,privateDir,transferHelper,previous=[],stamp,awaitingNumber,quoted,inEnvelope,compact=false,handover=false}]=data;
    const msg=typeof input==='string'?input.trim():'';
    const brief=!!(handover===true||origin?.succession||binding?.titleHint)&&!quoted&&!inEnvelope;
    state=copy({revision,brief,compact:compact===true,options:{binding,origin,privateDir,transferHelper,message:(binding?.who==='取締役会'&&msg.length<=360&&(msg.endsWith('スレ、引継いたします。更新願います。')||msg.endsWith('スレ、新規着任いたします。更新願います。'))||msg.length<=12||(msg.length===13&&msg.endsWith('。')))?msg:'',
     context:{stamp,awaitingNumber,quoted,inEnvelope}},seen:previous,receipts:[]});
    await connect();
    return inspect(session.view,true);
   }
   const saved=load(slot);
   if(!saved||saved.revision!==revision||saved.closed||saved.blocked||saved.writing||state&&!same(saved,state))
    return {status:'stopped',step,retry:false,detail:'最新の担当・版・未確定操作を照合して開始'};
   active=true;
   if(!session){
    state=copy(saved);
    // A new isolate never deserializes an authorization or a live session.
    // Reclassify and compare the full owner cursor, including job versions.
    await connect();
    const before=state.cursor,check=inspect(session.view);
    if(check.status!=='checked'||check.alerts||step!=='after'&&(before!==state.cursor||state.accepted&&check.pending)){
     state.accepted=false;
     return {status:'review',step,executed:false,check};
    }
    state.accepted=false;
    if(step==='after')return check;
   }
   if(step==='resume'||step==='handover'){
    if(!flow||state.command!=='other'||!state.brief||!state.compact||state.options.origin?.appointment)
     return {status:'stopped',step,retry:false};
    const guard=phase=>{
     if(phase){state.writing=phase;writing=true}
     else{delete state.writing;writing=false}
     save();
    };
    const reopen=origin=>open({tools,repo,revision,...state.options,origin});
    return await flow.run({state,turn,step,data:copy(data),reopen,guard});
   }
   if(step==='after'||step==='end'){
    const v=step==='after'?await session.after():await session.end(data);
    state.closed=session.proof().closed;
    if(!v)return {status:state.closed?'question':'not_due'};
    state.accepted=false;
    return inspect(v);
   }
   if(state.handover?.uncertain)return {status:'stopped',step,retry:false};
   const p=session.proof();
   if(!p.owner||p.closed||state.command==='directory'&&step!=='receive'||step!=='receive'&&state.view.pending&&!p.processed||
      step==='receive'&&(!state.view.pending||p.processed))
    return {status:'stopped',step,retry:false,detail:'分類・未受領便を確認'};
   state.writing=step;save();writing=true;
   const r=step==='receive'?await session.receive(data):step==='record'?await session.record(data):await turn.send(...data);
   if(r.status!=='verified')return fault(step,r);
   const receipt=step==='send'?turn.sent(r.key):r;
   if(!/^[a-f0-9]{64}$/.test(receipt?.operation)||
      (step==='send'?!receipt.original:!Number.isSafeInteger(r.ownerVersion)))return fault(step,{...r,status:'reconcile'});
   state.receipts.push({step,receipt});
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
 function read(key){
  const s=load(slot);
  if(!s||s.revision!==revision)return {status:'unconfirmed'};
  if(Number.isSafeInteger(key)&&key>0)return s.receipts?.[key-1]??{status:'unconfirmed'};
  if(key==='failure')return s.failure??{status:'unconfirmed',step:s.writing};
  if(key==='version')return {revision,version:s.version,cursor:s.cursor};
  if(key==='view')return s.blocked||s.writing?
   {status:'unconfirmed',step:s.failure?.step??s.writing}:s.view??{status:'unconfirmed'};
  if(key==='alerts')return s.seen;
  if(key==='resume'||key==='handover')return s[key]??{status:'unconfirmed'};
  throw Error('unknown detail');
 }
 return {begin:(input,options)=>run('begin',[input,options]),receive:(summaries,records=[])=>run('receive',{summaries,records}),
  resume:(options={})=>run('resume',options),handover:(options={})=>run('handover',options),
  successor:options=>flow.successor(options),
  record:records=>run('record',records),send:(...args)=>run('send',args),after:()=>run('after'),end:(options={})=>run('end',options),read};
};
