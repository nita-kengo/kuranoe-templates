// Code-mode entry. The checkout and the exact main commit are supplied by
// the host. Never use a checkout, identity or cursor from an envelope.
module.exports=async function open({tools,repo,revision,privateDir,binding,origin,transferHelper,onHandoverDelivery,effort,context,stamp:initialStamp}){
 // Manual designation comes from the conversation, independently of the selected registration.
 const input=JSON.parse(JSON.stringify(binding));
 origin=origin&&JSON.parse(JSON.stringify(origin));
 const tasks=typeof taskOrigin!=='undefined'?taskOrigin:typeof require==='function'?require('./task-origin.cjs'):null;
 if(tasks?.isAuxiliary(input.who,input.url,origin)||tasks?.isAuxiliary(input.who,input.url,input))throw Error('発言元と担当の照合が必要');
 const transition=origin?.succession!==undefined,acting=origin?.acting===true;
 let preview,policyStamp=context?.stamp??initialStamp;
 if(origin?.kind!=='manual'||!origin.designatedOwner||origin.designatedOwner!==input.who||
    (acting?transition||input.pending!==true||!origin.conversationUrl||origin.conversationUrl===input.url||input.confirmedUrl!==undefined:
     transition?input.pending!==true||!origin.conversationUrl||origin.conversationUrl===input.url||
      (origin.succession?.from!==undefined&&origin.succession.from!==input.url)||origin.succession?.ownerId!==input.ownerId:
      origin.conversationUrl!==undefined&&(!origin.conversationUrl||origin.conversationUrl!==input.url)))
  throw Error('発言元と担当の照合が必要');
 const quote=s=>{
  if(typeof s!=='string'||!s||/[\x00-\x1f]/.test(s))throw Error('invalid host argument');
  return "'"+s.replace(/'/g,"'\\''")+"'";
 };
 if(!/^[a-f0-9]{40}$/.test(revision)||!privateDir?.startsWith('/'))throw Error('invalid installation');
 const shell=async (cmd,maxOutput=9000)=>{
  let r=await tools.exec_command({cmd,max_output_tokens:maxOutput}),output=r.output;
  while(r.session_id!=null&&r.exit_code==null){
   r=await tools.write_stdin({session_id:r.session_id,chars:'',max_output_tokens:9000});
   output+=r.output;
  }
  if(r.exit_code!==0)throw Error('local operation failed');
  return output;
 };
 const git='git -C '+quote(repo);
 const installAt=cache=>git+' show '+revision+':tools/turn-bundle.py | python3 -I - '+
  [repo,revision,cache].map(quote).join(' ');
 let pkg;
 const shared=repo+'/.git/verified-runtime';
 const install=(args='')=>'if test -d '+quote(shared)+'; then '+installAt(shared)+args+'; else '+installAt(privateDir+'/runtime')+args+'; fi';
 const raw=await shell(install(' entry'),40000);
 try{pkg=JSON.parse(raw)}catch{
  // Small-output hosts still install and verify the identical pinned tree.
  pkg=JSON.parse(await shell(install()));
 }
 if(pkg.revision!==revision)throw Error('incorrect runtime version');
 const readText=async p=>{
  const data=[];
  const code='import json,sys; f=open(sys.argv[1],encoding="utf-8"); f.seek(int(sys.argv[2])); '+
   'part=f.read(int(sys.argv[3])); cursor=str(f.tell()); end=not f.read(1); f.close(); '+
   'print(json.dumps([part,cursor,end],ensure_ascii=False))';
  let cursor='0', limit=16384;
  for(;;){
   const raw=await shell('python3 -I -c '+quote(code)+' '+quote(p)+' '+cursor+' '+limit,limit===4096?9000:24000);
   let frame;
   try{frame=JSON.parse(raw)}catch(err){
    // A host with a smaller output budget can retry this same position.
    if(limit===4096)throw err;
    limit=4096;continue;
   }
   if(!Array.isArray(frame)||frame.length!==3)throw Error('invalid local text frame');
   const [piece,next,end]=frame;
   if(typeof piece!=='string'||typeof next!=='string'||!/^\d+$/.test(next)||typeof end!=='boolean'||
      (!end&&(!piece||next===cursor)))throw Error('invalid local text frame');
   data.push(piece);if(end)return data.join('');
   cursor=next;
  }
 };
 const modules=await Promise.all(['ledger-bridge.cjs','ledger-host.cjs','ledger-writer.cjs','ledger-alert-host.cjs'].map(async (n,i)=>{
  const source=pkg.sources?.[i]??await readText(pkg.codeDir+'/'+n),m={exports:{}};
  Function('module','exports',source)(m,m.exports);return m.exports;
 }));
 const [bridge,connect,writer,alert]=modules;
 const hostFor=source=>bridge({tools,effort,connect,writer,batchReads:true,codeDir:pkg.codeDir,auditPath:privateDir+'/operations.jsonl',origin:source,transferHelper});
 const host=hostFor(origin);
 let checker;
 async function verifyRepositories(selection){
  try{
   if(!checker){
    const m={exports:{}};
    Function('module',await readText(pkg.codeDir+'/repository-directory.cjs'))(m);
    checker=m.exports.check;
   }
   return await checker(tools,selection);
  }catch{return {status:'directory_unverified',items:[]}}
 }
 const titleHint=input.titleHint===true; delete input.titleHint;
 async function inspect(purpose='check',cursor,previous=[],message,memo,link,finalCheck=false,memoryJob){
  if(!['next','check','overview','resume','board'].includes(purpose))throw Error('invalid purpose');
  const observe=async()=>{
   const old=memo?.prior;
   if(memo)delete memo.prior;
   const age=old?Date.now()-old.at:-1;
   const reuse=old&&age>=0&&age<60000?old.token:undefined;
   const result=await host.inspectTurn({...input,purpose,cursor,message,link,finalCheck,...(memoryJob?{memoryJob}:{}),policy:pkg.guides?.policy,inline:true,
    ...(memo?{local:{revision,stamp:memo.stamp,reuse,...(memo.rememberOne?{rememberOne:true}:{}),...(titleHint&&message?{titleHint:true}:{})}}:{})});
   const raw=result.inline??JSON.parse(await readText(result.path));
   if(raw.same&&(!reuse||raw.token!==reuse))throw Error('unconfirmed repeat');
   const value=raw.same?old.value:raw;
   if(value.repositorySelection){
    const sel=value.repositorySelection;
    delete value.repositorySelection;
    if(purpose==='board')value.repositoryDirectory=sel;
    else value.repositories=await verifyRepositories(sel);
   }
   if(memo&&value.status==='checked'&&value.pending===0&&raw.token){
    const token=raw.token;delete value.token;
    memo.prior={token,value,at:raw.same?old.at:Date.now()};
   }
   if(message&&!['next','overview','selection','other','directory','series','help'].includes(result.command))throw Error('command route unavailable');
   return message?{...value,command:result.command,...(result.plan?{plan:result.plan}:{})}:value;
  };
  if(input.who!=='開発統括')return observe();
  const {alerts,inbox}=await alert.atBoundary({tools,previous,inspectInbox:observe});
  return {...inbox,alerts:{status:alerts.status,count:alerts.count,fresh:alerts.fresh}};
 }
 let recordValidator;
 async function checkRecords(records){
  if(Array.isArray(records)&&!records.length)return null;
  if(!recordValidator){
   if(typeof recordInput!=='undefined')recordValidator=recordInput;
   else {
    const m={exports:{}};
    Function('module',await readText(pkg.codeDir+'/record-input.cjs'))(m);
    recordValidator=m.exports;
   }
  }
  return recordValidator.check(records);
 }
 async function allowedClosure(job,record){
  await checkRecords([record]);
  return recordValidator.frozenClosure(job,{...record,expected:record.expected??job.version},input.who);
 }
 async function execute(request,expected){
  request=JSON.parse(JSON.stringify(request));
  // Validate before an authenticated storage operation, not after staging.
  if(['record','receiveMany'].includes(request.action)){
   const records=request.action==='record'?
    (Object.hasOwn(request.data,'records')?request.data.records:[request.data]):request.data.records??[];
   const invalid=await checkRecords(records);
   if(invalid)return invalid;
  }
  if(transition){
   const permit=preview;preview=undefined;
   if(expected!==undefined||!permit||JSON.stringify(request)!==permit)
    throw Error('同じ接続で交代届の宛先と原文を再確認してください');
  }
  const r=expected===undefined?await host.runWhenFree({...input,request}):await host.resumeOwn({...input,expected,request});
  if(r.status!=='verified')return {status:r.status,attempt:r.attempt,diagnostic:r.diagnostic,operation:r.operation,owner:r.owner,key:r.key};
  let delivery;
  if(request.action==='send'&&r.lane)delivery=r.delivery;
  else if(request.action==='send'){
   try{
    const file=await shell('node --disable-warning=ExperimentalWarning --experimental-sqlite '+quote(pkg.codeDir+'/save-check.mjs')+
     " --delivery <<'JSON'\n"+JSON.stringify({...input,request,result:r})+"\nJSON");
    delivery=JSON.parse(await readText(JSON.parse(file)));
    if(delivery.state!=='delivered'||delivery.key!==request.data.caseId+'/'+request.data.number||
       delivery.original.split('\n').slice(4).join('\n')!==request.data.body)throw Error('delivery changed');
   }catch{return {status:'reconcile',operation:r.operation,committed:true,retry:false}}
  }
  if(delivery)await module.exports.signal(onHandoverDelivery,input.who,delivery);
  return {status:r.status,attempt:r.attempt,...(delivery?{delivery}:{}),operation:r.operation,indexVersion:r.done.version,
   ownerVersion:r.versions[input.who].version};
 }
 async function prove(cursor,letters,jobs){
  const p={...input,privateDir,cursor,...(acting?{officeKey:[origin.conversationUrl,origin.designatedOwner,'acting',null,null]}:{}),letters,jobs};
  if((await shell('node --disable-warning=ExperimentalWarning --experimental-sqlite '+quote(pkg.codeDir+'/turn-view.mjs')+
   " proof <<'DATA'\n"+JSON.stringify(p)+"\nDATA")).trim()!=='true')throw Error('inspection not confirmed');
 }
 // Use the single-letter operation. There is no batch, job update, reply or
 // implicit advance to the next letter in this path.
 async function priority(cursor,letter,summary){
  try{await prove(cursor,[letter],[])}catch{return {status:'review'}}
  const {key,digest,original}=letter;
  if(summary===undefined)return {status:'checked',key,digest,original};
  return execute({action:'receive',data:{key,digest,summary}});
 }
 // Keep the unabridged result in the private host, never in a user-authored
 // message. Drop only redundant fields from the display, never from a request.
 function review(snapshot,directoryOnly=false){
  const s=JSON.parse(JSON.stringify(snapshot));
  if(s?.status!=='checked'||Object.hasOwn(s,'overview')||s.board||!Array.isArray(s.letters))throw Error('owner view required');
  const {letters,jobs,cursor,...rest}=s;
  const compact=x=>Object.fromEntries(Object.entries(x).filter(([,v])=>v!=null&&(!Array.isArray(v)||v.length)));
  const view={...compact(rest),letters:letters.map(({key,original,summary})=>({key,original,...(summary===undefined?{}:{summary})}))};
  if(jobs){
   const unknown=jobs.filter(j=>j.state==='状態未確認'&&j.assignee===input.who&&!j.decision&&!j.next&&!j.hold&&!j.resume&&!j.artifact);
   if(unknown.length)view.unconfirmed=unknown.map(j=>j.job);
   view.jobs=jobs.filter(j=>!unknown.includes(j)).map(({version,...j})=>compact(j));
  }
  const proof=(rows,k,id,field,v)=>{
   const hits=(rows||[]).filter(r=>r[k]===id),saved=hits[0]?.[field];
   if(hits.length!==1||!/^[a-f0-9]{64}$/.test(saved)||v!==undefined&&saved!==v)throw Error('reread '+field);
   return saved;
  };
  // Group only for review. Restore the original inbox order before accepting
  // a contiguous, explicitly summarized prefix. No implicit decision or reply.
  const groups=new Map();
  for(const {sender,job,key} of letters){
   const id=JSON.stringify([sender,job]);
   if(!groups.has(id))groups.set(id,{sender,job,keys:[]});
   groups.get(id).keys.push(key);
  }
  function grouped({summaries,records=[]}){
   if(!summaries||typeof summaries!=='object'||Array.isArray(summaries)||
    letters.length!==s.pending||!jobs)throw Error('full next inspection required');
   const count=Object.keys(summaries).length;
   if(!count||count>letters.length)throw Error('empty or unknown selection');
   const items=letters.slice(0,count).map(({key})=>{
    if(!Object.hasOwn(summaries,key)||typeof summaries[key]!=='string'||!summaries[key].trim())
     throw Error('missing earlier summary');
    return {key,summary:summaries[key]};
   });
   if(!Array.isArray(records)||new Set(records.map(r=>r.job)).size!==records.length)
    throw Error('one final decision per job');
   return checkedCommit({items,records});
  }
  async function checkedCommit({items=[],records=[]}){
   const invalid=await checkRecords(records);if(invalid)return invalid;
   const checked=items.map(r=>({...r,digest:proof(letters,'key',r.key,'digest',r.digest)}));
   const decisions=records.map(r=>r.expected===null&&!jobs?.some(j=>j.job===r.job)?r:
    {...r,expected:proof(jobs,'job',r.job,'version',r.expected)});
   // The retained cursor must belong to this owner and match all selected
   // originals and decisions. Storage still verifies their current versions.
   if(checked.length||decisions.some(d=>d.expected!==null)){
    await prove(cursor,letters.filter(x=>checked.some(y=>y.key===x.key)),
     (jobs??[]).filter(x=>decisions.some(y=>y.job===x.job)));
   }
   if(directoryOnly){
    if(input.who!=='取締役会'||records.length||!checked.length)throw Error('取締役会の届出のみ');
    return execute({action:'receiveMany',data:{items:checked,directoryOnly:true}});
   }
   return commit({items:checked,records:decisions});
  }
  return {view,cursor,groups:[...groups.values()],commit:checkedCommit,commitGrouped:grouped};
 }
 async function commit({items=[],records=[]}){
  if(!Array.isArray(items)||!Array.isArray(records))throw Error('invalid work');
  if(!items.length&&!records.length)return {status:'unchanged'};
  return execute(items.length?{action:'receiveMany',data:records.length?{items,records}:{items}}:
   {action:'record',data:{records}});
 }
 // Pass only a bounded classification key, keeping line boundaries and
 // the marker for a possible comment. The original chat stays intact.
 function forMessage(input,{awaitingNumber=false,quoted=false,inEnvelope=false}={},cursor,previous=[],stamp,memo){
  const text=module.exports.commandInput(input,origin?.designatedOwner);
  return inspect('check',cursor,previous,{stamp,text,
   options:{awaitingNumber:!!awaitingNumber,quoted:!!quoted||text==='【自動連絡】',inEnvelope:!!inEnvelope}},memo);
 }
 async function begin(message,{stamp,...context}={},cursor,previous=[],recheck=false){
  if(!pkg.guides||!/^[a-f0-9]{64}$/.test(stamp))throw Error('正本参照・設定印または手順を確認');
  const started=Date.now();
  // A fresh full view is required to accept a contiguous inbox, including
  // previously seen letters. No additional subprocess or routing lookup.
  const memo={stamp,rememberOne:input.who==='業務改善室'&&/^[1１]。?(?:[ \t　]*\/\/[^\r\n\u2028\u2029]*)?$/u.test(module.exports.commandInput(message,input.who))};
  let {plan,...first}=await forMessage(message,context,undefined,previous,stamp,memo);
  if(!plan?.version)throw Error('正本参照・自動処理停止。規則と確定版を照合してください');
  // A reconnection (including end/after) must never initiate a migration.
  // Only a new, authenticated owner command can stage this owner's file.
  if(!recheck&&first.status==='checked'&&first.senderStage?.status==='required'&&
     (first.command==='next'&&plan.access==='owner'||first.command==='series'&&plan.access==='series'&&input.who==='業務改善室')&&
     !transition&&!acting&&!titleHint&&!input.pending&&!origin.appointment&&!origin.stopped&&
     !origin.test&&!origin.revoked&&origin.conversationUrl===input.url&&
     !context.quoted&&!context.inEnvelope&&(!first.alerts||first.alerts.status==='checked')){
   const {quoted=false,inEnvelope=false,awaitingNumber=false}=context;
   const stage=await host.stageOwner({...input,stamp,message:{stamp,
    text:module.exports.commandInput(message,input.who),
    options:{quoted:!!quoted,inEnvelope:!!inEnvelope,awaitingNumber:!!awaitingNumber}}});
   if(!['verified','ready','deferred','skip'].includes(stage?.status)){
    const error=Error('再照合が必要・台帳の事前移行');
    error.stage=stage;throw error;
   }
   // Never let a delivery during staging disappear behind the earlier cursor.
   delete memo.prior;
   const {plan:verified,...fresh}=await forMessage(message,context,undefined,previous,stamp,memo);
   if(fresh.status!=='checked'||fresh.command!==first.command||verified?.version!==plan.version||
      ['verified','ready'].includes(stage.status)&&fresh.senderStage?.status!=='ready')
    throw Error('再照合が必要・移行後の受信欄');
   first={...fresh,senderStage:stage};
  }
  if(first.command==='help'&&first.greeting){
   const lines=plan.detail.split('\n');
   if(lines[0]!==input.who+'です。')throw Error('名乗りの版を確認');
   lines[0]=first.greeting;
   plan.detail=lines.join('\n');
  }
  if(first.status==='checked')policyStamp=stamp;
  const evidenceReady=first.status==='checked'&&(!first.alerts||first.alerts.status==='checked')&&
   ['other','next'].includes(first.command)&&!titleHint&&!context.quoted&&
   !context.inEnvelope&&!context.awaitingNumber&&!context.stop&&!transition&&!acting&&!input.pending&&
   origin.kind==='manual'&&origin.designatedOwner===input.who&&origin.conversationUrl===input.url&&
   !origin.test&&!origin.revoked&&!origin.stopped&&!origin.appointment;
  const active=first.command==='overview'?'overview':['next','directory'].includes(first.command)?'next':'check';
  let seen=[...previous];
  const next=async last=>{
   seen=seen.concat(last.alerts?.fresh||[]);
   if(last.alerts&&last.alerts.status!=='checked')delete memo.prior;
   return inspect(active,undefined,seen,undefined,memo);
  };
  const {priorityOwner,...initial}=first;
  const eligible=priorityOwner===true&&!transition&&!acting&&!titleHint&&!input.pending&&
   !input.confirmedUrl&&origin.conversationUrl===input.url&&!origin.appointment&&
   ![origin,context].some(o=>o.quoted||o.inEnvelope||o.awaitingNumber||o.test||o.stop||o.stopped||o.revoked||o.readOnly);
  return module.exports.session({first:initial,started,next,plan,review,eligible,priority,allowedClosure,
   evidence:evidenceReady?keys=>evidence(keys,stamp):null});
 }
  // A preview is read-only. The sender explicitly reviews and submits
  // its request via apply, subject to the usual lease and delivery checks.
 const prepareHandover=async(link,previous=[])=>{
   preview=undefined;
   if(!link||typeof link!=='object'||Array.isArray(link))throw Error('handover details required');
   const r=await inspect('resume',undefined,previous,undefined,undefined,JSON.parse(JSON.stringify(link)));
   if(r.status!=='checked'||!r.resume?.preview||r.alerts&&r.alerts.status!=='checked')
    return {snapshot:r,preview:{status:'unconfirmed',request:null,alerts:r.alerts}};
   const checked=r.resume.preview;
   if(transition&&checked.status==='matched'&&checked.url===origin.conversationUrl&&checked.request)
    preview=JSON.stringify(checked.request);
   return {snapshot:r,preview:{...checked,alerts:r.alerts,pending:r.pending,repositories:r.repositories}};
  };
 // An isolated browser reset must not require an inbox or a second overview.
 async function seriesStep(event){
  if(input.who!=='業務改善室'||transition||acting||origin.appointment||origin.conversationUrl!==input.url)
   throw Error('業務改善室専用');
  const s={...input,source:origin,privateDir,revision};
  const cmd='node --experimental-sqlite --disable-warning=ExperimentalWarning '+quote(pkg.codeDir+'/series.mjs')+
   " <<'SERIES'\n"+JSON.stringify({s,event})+"\nSERIES";
  return JSON.parse(await shell(cmd,16000));
 }
 async function seriesStart(stamp,refresh=false){
  const first=await seriesStep({type:'start',refresh});
  if(first.status!=='need_list')return first;
  const v=await forMessage('1',{},undefined,[],stamp,{stamp,rememberOne:true});
  if(v.command!=='overview'||v.status!=='checked'||!v.savedOne?.complete||v.incomplete?.length)
   return {status:'stopped',total:null,sent:[],remaining:null,resume:null,reason:'一覧未確認',retry:false};
  return seriesStep({type:'start',fetched:true});
 }
 async function directoryPermit(facts,stamp,request){
  if(transition||origin.stopped||origin.test||origin.revoked||!origin.conversationUrl||
     (!origin.appointment&&!acting&&input.who!=='取締役会'))return {status:'stopped',retry:false};
  try{return await host.directoryPermit({...input,stamp:origin.appointment?.stamp??stamp,request,facts})}
  catch{return {status:'stopped',reason:'directory_evidence',retry:false}}
 }
 // No general resumeOwn, send or office activation during recovery.
 async function successorRecovery(data,stamp){
  const stop=reason=>({status:'stopped',reason,retry:false});
  if(!transition||acting||origin.appointment||origin.stopped||origin.test||origin.revoked||!pkg.guides||
     !/^[0-9a-f]{64}$/.test(stamp)||!data||typeof data!=='object'||Array.isArray(data))return stop('origin');
  const {mode,operation,expectedOffice}=data,h=origin.succession;
  const fields=mode==='inspect'?['mode']:['mode','operation','expectedOffice','authorized'];
  if(mode==='request')fields.push('title','historyClear');
  if(!['inspect','finish','resume','request'].includes(mode)||Object.keys(data).some(k=>!fields.includes(k))||
     fields.some(k=>!Object.hasOwn(data,k)))return stop('request');
  if(mode==='inspect')return host.successorRecovery({...input,mode,stamp});
  if(data.authorized!==true||typeof operation!=='string'||!/^[0-9a-f]{64}$/.test(operation)||
     !(expectedOffice===null||typeof expectedOffice==='string'&&/^[0-9a-f]{64}$/.test(expectedOffice))||
     h.expectedOffice!==undefined&&h.expectedOffice!==expectedOffice)return stop('approval');
  // Preserve the actual source. Fence against the reviewed predecessor,
  // including the initial transition for which expectedOffice is null.
  const scoped=hostFor({...origin,succession:{...h,expectedOffice}});
  if(mode==='finish'||mode==='resume')return scoped.successorRecovery({...input,mode,stamp,operation});
  const view=await scoped.successorRecovery({...input,stamp,mode:'inspect'});
  return module.exports.predecessorPermit(input,origin,view,data);
 }
 async function postStep({permit,delivery,event},seen,stamp,request){
  const standing=permit?.policy==='R16',founder=!!origin.appointment;
  const recovery=permit?.policy==='R17'&&permit.purpose==='predecessor';
  if(!origin.conversationUrl||transition!==recovery||recovery&&(delivery||founder)||founder&&!standing||origin.stopped||origin.test||origin.revoked)
   return {status:'stopped',reason:'origin',retry:false};
  const proof=event?.type==='verify';
  let recoveryPermit;
  if(recovery&&!proof){
   // Never dispatch a mode supplied by the caller of postStep.
   const facts=permit.facts;
   const fresh=await successorRecovery({mode:'request',operation:facts?.operation,expectedOffice:facts?.expectedOffice,
    authorized:permit.authorized,title:permit.title,historyClear:facts?.historyClear},stamp);
   if(fresh.status!=='ready'||JSON.stringify(fresh.permit)!==JSON.stringify(permit))
    return {status:'stopped',reason:'recovery_evidence',retry:false};
   recoveryPermit=fresh.permit;
  }
  if(standing&&!proof){
   const fresh=await directoryPermit(permit.facts,stamp,request);
   if(fresh.status!=='ready'||JSON.stringify(fresh.permit)!==JSON.stringify(permit)||
      (permit.direction==='handover')!==!!delivery)return {status:'stopped',reason:'directory_evidence',retry:false};
  }
  const v=proof||founder?null:await inspect('resume',undefined,seen);
  if(!proof&&!founder&&(v.status!=='checked'||v.incomplete?.length||v.alerts&&(v.alerts.status!=='checked'||v.alerts.fresh?.length)))
   return {status:'stopped',reason:'review',retry:false};
  const scope={owner:input.who,ownerId:input.ownerId,source:origin.conversationUrl,acting,
   revision,privateDir,checked:true,resume:v?.resume,founder,directoryChecked:standing&&!proof,
   ...(recovery?{transition:true,project:origin.succession.project,recoveryPermit}:{})};
  const cmd='node --experimental-sqlite --disable-warning=ExperimentalWarning '+quote(pkg.codeDir+'/chat-step.cjs')+
   " <<'POST'\n"+JSON.stringify({scope,permit,delivery,event})+"\nPOST";
  return JSON.parse(await shell(cmd));
 }
 async function evidence(keys,stamp){
  const r=await host.inspectTurn({...input,purpose:'evidence',stamp,evidenceKeys:keys,inline:true});
  const result=r.inline??JSON.parse(await readText(r.path));
  if(result.status!=='checked'||!result.path||!result.digest)throw Error('原文の再照合が必要');
  return result;
 }
 return {efficiency:period=>host.efficiency({...input,period,runtimeRevision:pkg.revision}),directoryPermit,successorRecovery,postStep,seriesStart,seriesStep,revision:pkg.revision,installed:pkg.installed,inspect,forMessage,begin,review,commit,apply:request=>execute(request),
  ...module.exports.outbox(host,input,onHandoverDelivery,()=>policyStamp),
  async changed(versions){
   const {org,idx}=input.pins;
   const files=['Kuranoe-Work-Index.json','Kuranoe-Organization-Tree.md'];
   const r=await tools.mcp__codex_apps__library_search({search_query:files.map(n=>({q:'"'+n+'"',search_title_only:true})),
    result_format:'metadata_only',top_k:20});
   const body=r?.structuredContent?.structuredContent??r?.structuredContent;
   if(!body||!Array.isArray(body.results)||[r,r.structuredContent,body].some(x=>x.isError||x.error||x.ok===false||
      x.has_more||x.next_cursor||x.truncated||x.success===false))return 'unknown';
   let changed=false;
   for(const [i,id] of [idx,org].entries()){
    const hits=body.results.filter(x=>x.library_file_id===id||x.name===files[i]),x=hits[0];
    if(hits.length!==1||x.library_file_id!==id||x.name!==files[i]||!x.file_id||x.error||x.isError||x.ok===false||
       x.success===false||! /^(0|[1-9]\d*)$/.test(String(x.version_id))||!Number.isSafeInteger(Number(x.version_id))||
       x.metadata?.file_id!=null&&x.metadata.file_id!==x.file_id||
       x.metadata?.version_id!=null&&String(x.metadata.version_id)!==String(x.version_id)||
       !Number.isSafeInteger(versions[i])||Number(x.version_id)<versions[i])return 'unknown';
    if(Number(x.version_id)>versions[i])changed=true;
   }
   return changed?'changed':'same';
  },
  async announceOffice(){
   if(!origin.appointment||acting||transition)throw Error('verified appointment required');
   const r=await host.dispatch({...input,announce:true});
   if(r.status!=='verified')return {status:r.status,operation:r.operation,key:r.key,retry:false};
   if(!r.delivery?.rechecked||r.delivery.state!=='delivered'||!r.delivery.boardAction)
    return {status:'reconcile',operation:r.operation,retry:false};
   return {status:'verified',operation:r.operation,...r.delivery};
  },
  async takeOffice(stamp){
   if(!transition||!pkg.guides||!/^[a-f0-9]{64}$/.test(stamp))throw Error('verified handover only');
   const r=await host.takeOffice({...input,stamp});
   if(!['active','verified'].includes(r.status))return r;
   let repositories;
   try{repositories=(await inspect('resume')).repositories}catch{ /* Office activation is already committed. */ }
   return {...r,repositories:repositories??{status:'directory_unverified',items:[]}};
  },
  async resumeOwn(expected,request){
   if(typeof expected!=='string'||!/^[a-f0-9]{64}$/.test(expected)||!request?.action)throw Error('original operation required');
   return execute(request,expected);
  },
  guide(purpose){
   if(!['common','start','mail','board','recovery'].includes(purpose))throw Error('invalid guide');
   const g=pkg.guides;
   if(!g)return {status:'manual_required',revision};
   return {revision,source:g.source,hash:g.digest,policy:g.policy,sections:[g.common,...(purpose==='common'?[]:[g[purpose]])]};
  },
  prepareHandover,
  async previewHandover(link,previous=[]){return (await prepareHandover(link,previous)).preview},
  snapshot:()=>host.laneSnapshot(input),
  sequence:caseId=>host.sequence({...input,caseId}),
  async previewRetirement(key,name='ThreadDeck'){
   if(!['ThreadDeck','システム障害・利用制限監視室'].includes(name))throw Error('invalid retirement');
   if(input.who!=='取締役会'||acting||transition||!/^DEV-033\/[1-9]\d*$/.test(key))throw Error('board request required');
   const {base,tree,pending}=await host.laneSnapshot(input);
   if(pending?.length)throw Error('unresolved delivery');
   return JSON.parse(await shell('node --experimental-sqlite --disable-warning=ExperimentalWarning '+
    quote(pkg.codeDir+'/ledger-overview.mjs')+' retirement '+quote(base.path)+' '+quote(tree.path)+' '+quote(key)+' '+quote(name)));
  },
  async publishRepositories(key){
   if(input.who!=='取締役会'||acting||transition||!/^DEV-033\/[1-9]\d*$/.test(key))throw Error('board notice required');
   const r=await inspect('board');
   const d=r.repositoryDirectory;
   if(r.status!=='checked'||!d?.catalog||r.incomplete?.length)throw Error('directory unverified');
   if(d.source==='organization')return {status:'current'};
   const status=await verifyRepositories({status:'pending',rows:d.catalog.rows,source:d.source});
   if(status.status!=='verified')return status;
   const handover={kind:'repositories',change:{name:'開発統括',key,catalog:d.catalog}};
   const saved=await host.syncDirectory({...input,publish:true,handover});
   return {status:saved.status,version:saved.tree?.version??saved.version,operation:saved.operation};
  },
  async syncDirectory({publish=false,handover,directoryId}={}){
   if(typeof publish!=='boolean'||Array.isArray(handover)||handover&&!publish)throw Error('verified handover object required');
   const r=await host.syncDirectory({...input,publish,handover,directoryId});
   return {status:r.status,attempt:r.attempt,version:r.tree?.version??r.version,operation:r.operation};
  },
  finish:(cursor,previous)=>inspect('check',cursor,previous)};
};

// The source and the recipient are host and ledger observations, never the
// URLs, sender or body of a received letter. The former holder can be newer
// than the directory entry when two appointments follow each other quickly.
module.exports.predecessorPermit=function predecessorPermit(input,origin,view,data){
 const stop=()=>({status:'stopped',reason:'recovery_evidence',retry:false});
 const h=origin?.succession;
 if(!h||origin.kind!=='manual'||origin.designatedOwner!==input.who||h.ownerId!==input.ownerId||
    !h.successor||h.confirmedTitle!==h.successor||!/^g-p-[a-f0-9]{32}$/.test(h.project)||
    data?.mode!=='request'||data.authorized!==true||data.historyClear!==true||
    view?.status!=='checked'||view.expectedOffice!==data.expectedOffice||!Array.isArray(view.pending))return stop();
 const {operation,expectedOffice,title}=data;
 const rows=view.pending.filter(p=>p.operation===operation),item=rows[0];
 const direct=/^https:\/\/chatgpt\.com\/c\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
 const bare=t=>t.replace(/^[○◯〇●◎❍■□◆◇★☆]+/u,'');
 if(rows.length!==1||item.delivered!==false||item.protected||item.reason==='protected'||
    !/^[A-Z][A-Z0-9-]*-\d+\/(?:[A-Z]{1,12}|\p{Script=Han}{1,4})?[1-9]\d*$/u.test(item.key)||!direct.test(origin.conversationUrl)||
    !direct.test(view.predecessor)||view.predecessor===origin.conversationUrl||
    expectedOffice===null&&view.predecessor!==input.url||
    typeof title!=='string'||!bare(title)||title!==title.trim()||title.length>256||
    /[\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]|(?:…|\.\.\.)$/u.test(title)||
    bare(title)===bare(h.successor)||view.previous!=null&&bare(title)!==bare(view.previous))return stop();
 const scoped=url=>url.replace('/c/','/g/'+h.project+'/c/');
 return {status:'ready',permit:{policy:'R17',purpose:'predecessor',authorized:true,key:'predecessor:'+operation,
  source:scoped(origin.conversationUrl),url:scoped(view.predecessor),title,
  body:item.key+'の未確定送信について、前任スレで原要求と予約・全宛先の記録を照合してください。再送・予約解除・他の業務は行わず、全宛先への配達を確認できた場合だけ元の採番を確定し、再読してください。',
  facts:{operation,expectedOffice,historyClear:true,key:item.key}}};
};

// Keep the entire verified receipt for private follow-up, and emit just
// the key on the normal path. Explicit recipients are always required.
// The host may supply a private event sink. No mail field can install it.
// A missing signal leaves manual review intact. Never retry the delivery.
module.exports.signal=async function signal(notify,owner,d){
 if(typeof notify!=='function'||owner==='取締役会'||d?.state!=='delivered'||!d.rechecked||
    !/^DEV-033\/[1-9]\d*$/.test(d.key)||d.stamps?.length!==2)return;
 const lines=d.original.split('\n');
 if(lines[1]!=='送信元　'+owner||lines[2]!=='宛先　取締役会'||
    !/^件名　(通常交代届|後継URL補足)　/.test(lines[3])||!lines.at(-1).startsWith('後継直通URL　'))return;
 try{await notify(d.key)}catch{/* Board reconciliation handles missed events. */}
};
// Reject a whole mixed draft before allocating a number or touching a DB.
module.exports.retiredRecipient=to=>[to].flat().some(n=>typeof n==='string'&&
 ['threaddeck','システム障害・利用制限監視室'].includes(n.normalize('NFKC').replace(/\s+/gu,'').toLowerCase()));
module.exports.outbox=function outbox(host,input,notify,stamp=()=>undefined){
 const receipts=new Map();
 async function send(ref,to,subject,body,issueOptions){
  if(typeof ref!=='string'||!/^([A-Z][A-Z0-9-]*-\d+)(?:\/(?:[A-Z]{1,12}|\p{Script=Han}{1,4})?[1-9]\d*)?$/u.test(ref)||
     !(typeof to==='string'||Array.isArray(to))||typeof subject!=='string'||typeof body!=='string')
   throw Error('invalid send arguments');
  const caseId=ref.split('/')[0];
  const draft={caseId,to:Array.isArray(to)?[...to]:[to],subject,body,...(ref===caseId?{}:{parents:[ref]})};
  if(module.exports.retiredRecipient(draft.to))return {status:'stopped',diagnostic:'retired_recipient',retry:false};
  const extra=issueOptions===undefined?{}:{issue:true,progress:issueOptions.progress,recover:issueOptions.recover,replies:issueOptions.replies};
  const r=await host.dispatch({...input,draft,...extra,...(stamp()?{stamp:stamp()}:{})});
  if(r.status==='invalid_input'&&r.executed===false&&r.diagnostic==='recipient_not_registered')
   return {status:r.status,executed:false,diagnostic:r.diagnostic,invalidRecipients:r.invalidRecipients,retry:false};
  if(r.status!=='verified')return {status:r.status,key:r.key,operation:r.operation,owner:r.owner,diagnostic:r.diagnostic,retry:false};
  const d=r.delivery;
  if(!d?.rechecked||d.state!=='delivered'||!d.key.startsWith(caseId+'/')||
     d.original.split('\n').slice(2).join('\n')!==['宛先　'+draft.to.join('、'),'件名　'+subject,body].join('\n')||
     d.stamps.length!==draft.to.length+1)
   return {status:'reconcile',operation:r.operation,retry:false};
  receipts.set(d.key,{...d,operation:r.operation,stats:r.stats,...(extra.issue?{
   progress:r.progress??'none',progressOperation:r.progressOperation,progressVersion:r.progressVersion}:{})});
  await module.exports.signal(notify,input.who,d);
  return {status:r.status,key:d.key,...(d.boardAction?{boardAction:d.boardAction}:{})};
 }
 return {send,sent:key=>receipts.get(key)};
};

// Only carry a bounded candidate and the marker into the private classifier.
// Keep the marker: a choice with trailing prose is not a bare numeric reply.
module.exports.commandInput=function commandInput(value,who){
 const text=typeof value==='string'?value.trim():'';
 const short=s=>s.length<=12||s.length===13&&s.endsWith('。');
 if(text.startsWith('【自動連絡'))return '【自動連絡】';
 if(short(text))return text;
 const slash=text.indexOf('//');
 if(slash>=0&&!/[\r\n\u2028\u2029]/u.test(text)){
  const left=text.slice(0,slash).replace(/[ \t　]+$/u,'');
  if(short(left))return left+'//';
 }
 if(who!=='取締役会'||text.length>500)return '';
 const directory=typeof directoryText!=='undefined'?directoryText:
  typeof require==='function'?require('./directory-text.cjs'):null;
 // A standalone entry has no bundled parser. The pinned route still
 // validates the complete message before selecting any directory action.
 if(!directory)return text.includes('いたします。更新願います。')?text:'';
 return directory.parse(text)?text.replace('\r\n','\n'):'';
};

// One session per actual user message. No message body grants permission.
// The private snapshot is never replaced by a displayed, abbreviated copy.
module.exports.session=function session({first,started,next,plan,review,eligible=false,priority,evidence,allowedClosure=()=>false,now=Date.now}){
 const directoryOnly=first.command==='directory'&&plan.access==='directory';
 const canReceive=directoryOnly||first.command==='next'&&plan.access==='owner';
 function select(value){
  if(!directoryOnly)return value;
  const {letters,directoryKeys,linkChecks,...rest}=value;
  if(!Array.isArray(directoryKeys)||!Array.isArray(linkChecks)||letters.length!==value.pending)throw Error('取締役会の全件照合が必要');
  const selected=letters.filter(l=>directoryKeys.includes(l.key));
  if(selected.length!==directoryKeys.length)throw Error('届出を再照合');
  return {...rest,requester:plan.requester,letters:selected,pending:selected.length,deferred:letters.length-selected.length,jobs:[],linkChecks};
 }
 let at=started,current=select(first),closed=false,busy=false,processed=false;
 let priorityDone=false;
 function priorityEligible(){
  return eligible===true&&first.command==='other'&&plan.access==='notify'&&plan.priority===true&&
   typeof priority==='function'&&!closed&&!busy&&!priorityDone&&current.status==='checked'&&
   current.pending>0&&current.letters?.length===current.pending&&!!current.cursor&&
   (!current.alerts||current.alerts.status==='checked');
 }
 async function one(data,receive){
  const names=receive?['key','usefulness','urgency','summary','digest']:['key','usefulness','urgency'];
  if(!priorityEligible()||!data||typeof data!=='object'||Array.isArray(data)||
     Object.keys(data).length!==names.length||
     names.some(k=>!Object.hasOwn(data,k)||typeof data[k]!=='string'||!data[k].trim()))return {status:'stopped'};
  const {key,usefulness,urgency,digest,summary}=data;
  const matches=current.letters.filter(l=>l.key===key);
  if(matches.length!==1||!matches[0].sender||!matches[0].subject||!matches[0].original||
     !/^[a-f0-9]{64}$/.test(matches[0].digest)||receive&&matches[0].digest!==digest)return {status:'review'};
  busy=true;
  try{
   const note=receive?'優先受領　'+summary.trim()+'\n作業への有用性　'+usefulness.trim()+'\n優先する理由　'+urgency.trim():undefined;
   const r=await priority(current.cursor,matches[0],note);
   if(receive){
    priorityDone=true;
    if(r.status!=='verified'&&r.status!=='review')closed=true;
   }
   return r;
  }catch(e){closed=true;throw e}finally{busy=false}
 }
 function ensure(){
  if(closed||busy||current.status!=='checked')throw Error('再照合が必要');
 }
 function view(){
  if(!canReceive)return JSON.parse(JSON.stringify(current));
  return review(current,directoryOnly).view;
 }
 async function refresh(){
  busy=true;at=now();
  try{
   current=select(await next(current));
   if(current.status!=='checked'||(first.command==='overview'&&!current.overview))throw Error('未確認');
   processed=false;
   return view();
  }catch(e){closed=true;throw e}finally{busy=false}
 }
 async function receive({summaries,records=[]}){
  ensure();
  if(!canReceive||directoryOnly&&records.length||processed||!current.pending||Object.keys(summaries||{}).length!==current.pending)
   throw Error('自部署の処理指示と未受領全件の要約が必要');
  for(const record of records){
   const job=current.jobs.find(j=>j.job===record.job);
   if(job&&plan.protected.includes(job.state)&&!await allowedClosure(job,record))throw Error('保護中の案件');
  }
  busy=true;
  try{
   const r=await review(current,directoryOnly).commitGrouped({summaries,records});
   processed=r.status==='verified';
   if(!processed&&r.status!=='invalid_input')closed=true;
   return r;
  }catch(e){closed=true;throw e}finally{busy=false}
 }
 async function after(){
  ensure();
  if(!canReceive||!current.pending)return null;
  if(!processed)throw Error('受領未確認');
  const ms=now()-at;
  return ms>=0&&ms<plan.delay?null:refresh();
 }
 async function end({question=false}={}){
  ensure();
  if(canReceive&&current.pending&&!processed)throw Error('未処理便あり');
  if(question===true&&first.command!=='overview'){
   const more=await after();
   if(more?.pending)return more;
   closed=true;return null;
  }
  const result=await refresh();
  if(!(canReceive&&result.pending))closed=true;
  return result;
 }
 ensure();
 async function record(records){
  ensure();
  if(!canReceive||directoryOnly||current.pending&&!processed||!Array.isArray(records)||!records.length||
     new Set(records.map(r=>r.job)).size!==records.length)throw Error('記録対象を再確認');
  for(const r of records){
   const row=current.jobs.find(x=>x.job===r.job);
   if(row&&plan.protected.includes(row.state)&&!await allowedClosure(row,r))throw Error('保護中の案件');
  }
  busy=true;
  try{
   const result=await review(current).commit({records});
   if(!['verified','invalid_input'].includes(result.status))closed=true;
   return result;
  }catch(e){closed=true;throw e}finally{busy=false}
 }
 return {version:plan.version,detail:plan.detail,view:view(),receive,record,after,end,
  // Private read-only input for the initial queue review, never a write grant.
  workView:()=>canReceive&&!directoryOnly&&!busy&&!processed&&!closed&&current===first&&
   !current.pending?JSON.parse(JSON.stringify(current)):null,
  async evidence(keys){
   ensure();
   if(!evidence||current.alerts&&current.alerts.status!=='checked')throw Error('現任の通常確認が必要');
   busy=true;
   try{return await evidence(keys)}finally{busy=false}
  },
  get priorityEligible(){return priorityEligible()},
  priorityOpen:data=>one(data,false),priorityReceive:data=>one(data,true),
  proof:()=>({cursor:current.cursor,owner:canReceive,processed,closed})};
};
