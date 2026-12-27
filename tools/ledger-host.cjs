// Host entry point. Supply the platform's own read-by-ID helper as readFile.
// codeDir must contain the verified save-check.mjs and its dependencies.
// The connector, read helper and private log are trusted host configuration.
module.exports=function connect(tools,readFile,writer,codeDir,auditPath,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),origin){
 // Only the host can install evidence. Never take it from a binding, a
 // request, an envelope, a previous invocation or a workspace match.
 const source=origin===undefined?undefined:JSON.parse(JSON.stringify(origin));
 const transition=source?.succession!==undefined,acting=source?.acting===true;
 const checkSource=({who,url,ownerId,pending,confirmedUrl},action,allowTransition=false)=>{
  const stop=()=>{throw Error('発言元と担当の照合が必要')};
  if(who==='システム障害・利用制限監視室'||(source?.generated||source?.automatic||source?.kind==='scheduled')&&action!=='watch')stop();
  if(source?.appointment){
   if(acting||transition||!['send','directoryPermit'].includes(action)||source.kind!=='manual'||!who||who!==source.designatedOwner||
      !ownerId||ownerId!==source.appointment.ownerId||!url||source.conversationUrl!==url||pending||confirmedUrl)stop();
   return;
  }
  if(acting){
   // This is a request to check a previously installed office, never a grant.
   if(transition||source.kind!=='manual'||!who||who!==source.designatedOwner||!ownerId||
      !source.conversationUrl||!url||source.conversationUrl===url||pending!==true||confirmedUrl!==undefined||
      !['record','send','receive','receiveMany','sequence','inspectTurn','directoryPermit'].includes(action)&&
       !(action==='syncDirectory'&&who==='取締役会'))stop();
   return;
  }
  if(transition){
   // General sends and resumeOwn remain disabled during a transition.
   if(!allowTransition||source.kind!=='manual'||!who||who!==source.designatedOwner||
      !url||(source.succession?.from!==undefined&&url!==source.succession.from)||!ownerId||ownerId!==source.succession.ownerId||
      !source.conversationUrl||source.conversationUrl===url||pending!==true||confirmedUrl!==undefined)stop();
   return;
  }
  if(source===undefined){
   // Retain the existing low-level connectors for unrelated automated jobs.
   if(['システム管理部門','システム障害・利用制限監視室'].includes(who))stop();
   return;
  }
  if(source?.kind==='manual'){
   if(!source.designatedOwner||source.designatedOwner!==who||
      (source.conversationUrl!==undefined&&(!source.conversationUrl||source.conversationUrl!==url)))stop();
   return;
  }
  const {plan,run}=source||{};
  const present=x=>typeof x==='string'&&x.trim().length>0;
  const monitor=who==='開発統括'&&plan?.purpose==='ledger-watch'&&run?.purpose==='ledger-watch'&&action==='watch';
  if(source?.kind!=='scheduled'||!monitor||
     !present(plan?.taskId)||!present(run?.runId)||plan.taskId!==run.taskId||
     !present(who)||plan.owner!==who||run.owner!==who||!present(url)||plan.targetUrl!==url||
     (run.conversationUrl!==url&&(!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(plan.notificationId)||
       run.conversationUrl!=='https://chatgpt.com/c/'+plan.notificationId))||
     !present(ownerId)||plan.ownerId!==ownerId||source.revoked||run.stopped||plan.disabled)stop();
 };

 const shell=async (cmd,max_output_tokens=2048)=>{
  try{tools.effort?.command(cmd)}catch{}
  const r=await tools.exec_command({cmd,max_output_tokens});
  if(r.exit_code!==0)throw Error((r.output||'local check unavailable').slice(0,160));
  return r.output;
 };
 const quote=s=>"'"+s.replace(/'/g,"'\\''")+"'";
 const python=(script,args)=>shell('python3 -c '+quote('import json,os,sys\n'+script)+' <<\'DATA\'\n'+JSON.stringify(args)+'\nDATA');
 const node='node --experimental-sqlite --disable-warning=ExperimentalWarning ';
 const verify=s=>shell(node+quote(codeDir+'/save-check.mjs')+" <<'PLAN'\n"+JSON.stringify(s)+"\nPLAN").then(JSON.parse);
 const log=event=>python(`p,event=json.load(sys.stdin)
fd=os.open(p,os.O_WRONLY|os.O_APPEND|os.O_CREAT|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,"a") as f: print(json.dumps(event,ensure_ascii=False),file=f)`,[auditPath,event]);
 const confirmed=async(id,r)=>{
  const path=r.workspace_path;
  // The alternate reader is installed only by the authenticated files host.
  // A receipt, an input file or a caller-supplied flag cannot enable it.
  const viaProvider=typeof tools.verifyFilesRead==='function'&&tools.verifyFilesRead(r);
  if(!path||r.status!=='succeeded'||r.library_file_id!==id||(!r.local_metadata_applied&&!viaProvider))throw Error('missing read receipt');
  tools.trace?.next('content_hash');
  const sha256=tools.nativeDigest?.(r)??(await shell('sha256sum -- '+quote(path))).slice(0,64);
  if(viaProvider&&sha256!==r.sha256)throw Error('provider bytes changed');
  tools.trace?.ok('content_hash');
  try{tools.effort?.file(id,r.current_version_number,sha256)}catch{}
  return {id,path,version:r.current_version_number,sha256,...(r.backing?{backing:r.backing}:{})};
 };
 const read=async id=>confirmed(id,await readFile(id));
 const group=async ids=>{
  if(ids.length>20)return many(ids);
  if(!ids.length)return [];
  if(!readFile.many){
   const rows=[];
   for(const id of ids)rows.push(await read(id));
   return rows;
  }
  const files=await readFile.many(ids);
  if(files.length!==ids.length)throw Error('incomplete acquisition');
  return Promise.all(files.map((r,i)=>confirmed(ids[i],r)));
 };
 // Only a successful, unambiguous live lookup of the exact immutable versions
 // may replace a pre-write body transfer. Never satisfy a readback this way.
 const metadata=async (required,partial=false)=>{
  const lookup=tools.mcp__codex_apps__library_search;
  if(!tools.compactTurn||!lookup)return null;
  const unique=[...new Map(required.map(r=>[r.id,r])).values()];
  if(!partial&&unique.some(r=>!r.backing))return null;
  if(unique.length>5){
   if(new Set(unique.map(r=>r.path.split('/').pop())).size!==unique.length)return null;
   const chunks=[];
   for(let i=0;i<unique.length;i+=5){
    const page=unique.slice(i,i+5);
    chunks.push(metadata(page,partial).then(rows=>rows??(partial?Array(page.length).fill(null):null)));
   }
   const pages=await Promise.all(chunks);
   return pages.every(Boolean)?pages.flat():null;
  }
  const name=r=>r.path.split('/').pop();
  const valid=x=>x&&!x.isError&&!x.error&&x.success!==false&&x.ok!==false;
  let data;
  try{
   const a=await lookup({search_query:unique.map(r=>({q:'"'+name(r)+'"',search_title_only:true})),result_format:'metadata_only',top_k:20});
   const b=a?.structuredContent??JSON.parse(a.content[0].text);
   data=b?.structuredContent??b;
   if(![a,b,data].every(valid)||!Array.isArray(data.results)||data.next_cursor||data.has_more||data.truncated)return null;
  }catch{return null}
  const rows=[];
  for(const r of unique){
   const hits=data.results.filter(x=>x?.library_file_id===r.id||x?.name===name(r));
   if(hits.length!==1){if(!partial)return null;rows.push(null);continue}
   const x=hits[0];
   if(!valid(x)||!['number','string'].includes(typeof x.version_id)||x.library_file_id!==r.id||x.name!==name(r)||!x.version_id&&x.version_id!==0||
      !/^(0|[1-9]\d*)$/.test(String(x.version_id))||!Number.isSafeInteger(Number(x.version_id))||
      Number(x.version_id)<r.version||!r.sha256||!r.backing||!x.file_id||
      x.metadata?.version_id!=null&&String(x.metadata.version_id)!==String(x.version_id)||
      x.metadata?.file_id!=null&&x.metadata.file_id!==x.file_id||
      Number(x.version_id)===r.version&&x.file_id!==r.backing){
    if(!partial)return null;
    rows.push(null);continue;
   }
   rows.push({id:r.id,version:Number(x.version_id),file:x.name});
  }
  return rows;
 };
 const latest=async s=>{
  const required=[s.reservation||s.base,s.tree,s.remote];
  if(s.intent.action==='syncDirectory'||s.phase==='confirmReservation')required.push(...s.proofs);
  else if(s.handover&&['tree','reserve'].includes(s.phase))required.push(s.handover.evidence);
  if(s.phase==='reserve'&&s.repair)required.push(s.repair.actual);
  if(s.phase==='ledger'&&s.slot>0)required.push(...Object.values(s.versions));
  if(['finish','cancel'].includes(s.phase))required.push(...Object.values(s.versions));
  if(tools.ledgerVerifyById===true){
   if(['reserve','ledger','finish','publishDirectory','confirmDirectory'].includes(s.phase)&&!s.repair&&!s.sync){
    const fresh=await metadata(required);
    if(fresh)return {required,rows:fresh};
   }
   // No name-search dependency. Check each distinct live file immediately
   // before writing. A failed read is never replaced by a cached receipt.
   const seen=new Map((await group([...new Set(required.map(r=>r.id))])).map(r=>[r.id,r])),rows=[];
   for(const r of required){
    const current=seen.get(r.id);
    if(current.version===r.version&&current.sha256!==r.sha256)throw Error('same version changed');
   }
   for(const r of seen.values())rows.push({id:r.id,version:r.version,file:r.path.split('/').pop()});
   return {required,rows};
  }
  const names=[...new Set(required.map(r=>r.path.split('/').pop()))],rows=[];
  for(let i=0;i<names.length;i+=5){
   const res=await tools.mcp__codex_apps__library_search({search_query:names.slice(i,i+5).map(n=>({q:'"'+n+'"',search_title_only:true})),result_format:'metadata_only',top_k:20});
   const raw=res.structuredContent?.structuredContent??res.structuredContent??JSON.parse(res.content[0].text);
   for(const r of raw.results)if(names.slice(i,i+5).includes(r.name)&&/^(0|[1-9]\d*)$/.test(String(r.version_id)))
    rows.push({id:r.library_file_id,version:Number(r.version_id),file:r.name});
  }
  return {required,rows};
 };
 const mark=(path,body)=>tools.verifyFilesUpload?tools.verifyFilesUpload(path,body):python(`p,id,attrs=json.load(sys.stdin)
assert "user.library-file-id" not in os.listxattr(p) or os.getxattr(p,"user.library-file-id").decode()==id
os.chmod(p,0o600)
try:
 x={i["name"]:i["value"] for i in attrs}
 x["user.library-file-id"]=id
 for k,v in x.items():
  os.setxattr(p,k,str(v).encode())
  assert os.getxattr(p,k).decode()==str(v)
finally:
 os.chmod(p,0o400)`,[path,body.library_file_id,body.xattrs??[]]);
 const write=plan=>writer({tools,verify,read,latest,mark,log},plan);
 const save=async plan=>{checkSource(plan,'plan');return write(plan)};
 // Exercise the same read path used immediately before a write, without
 // creating a reservation or invoking any writer, even if a request is given.
 save.checkAccess=async input=>{
  checkSource(input,'checkAccess');
  const {who,url,ownerId,pins}=JSON.parse(JSON.stringify(input));
  if(!who||!url||!ownerId||!pins?.idx||!pins.org||
     new Set([pins.idx,pins.org,ownerId]).size!==3)throw Error('invalid check');
  tools.trace?.next('runtime','runtime_error');
  await shell(node+quote(codeDir+'/ledger-runtime.mjs'));
  tools.trace?.ok('runtime');
  const [base,tree,ledger]=await group([pins.idx,pins.org,ownerId]);
  tools.trace?.next('owner');
  const plan={who,url,ownerId,pins,base,tree,ledger};
  const result=JSON.parse(await shell(node+quote(codeDir+'/inbox-check.mjs')+
   " access <<'CHECK'\n"+JSON.stringify(plan)+"\nCHECK"));
  if(result.status!=='checked'||result.owner!==who)throw Error('access unconfirmed');
  return result;
 };
 // Reuse only final, verified readbacks. A hint never replaces the live
 // metadata query, local byte checks or monthly history at the next boundary.
 const privateDir=auditPath.slice(0,auditPath.lastIndexOf('/'));
 const invoke=(mode,s)=>shell(node+quote(codeDir+'/turn-view.mjs')+' '+mode+" <<'VIEW'\n"+JSON.stringify(s)+"\nVIEW").then(JSON.parse);
 // The planner and all paths are private to this connection. A request never
 // supplies a file name, a prepared write plan or a storage callback.
 const lane=async (mode,s)=>{
  const raw=await shell(node+quote(codeDir+'/ledger-lanes.mjs')+' '+mode+" <<'LANE'\n"+JSON.stringify(s)+"\nLANE",6000);
  const value=JSON.parse(raw);
  if(!value?.file)return value;
  const r=await shell('cat -- '+quote(value.file),60000);
  return JSON.parse(r);
 };
 const many=async ids=>{
  const pages=[];
  for(let i=0;i<ids.length;i+=16)pages.push(group(ids.slice(i,i+16)));
  return (await Promise.all(pages)).flat();
 };
 // Metrics belong to one invocation. Count the files in each acquisition
 // and the calls to other phases. Timings of concurrent calls overlap.
 const timed=async (stats,key,fn,n=1)=>{
  if(!stats)return fn();
  const begin=Date.now();
  try{return await fn()}finally{
   stats[key].count+=n;stats[key].ms+=Date.now()-begin;
  }
 };
 const current=async (required,stats)=>{
  // New files can have a null version in search. Resolve each gap by a
  // fresh fixed-ID read. A missing version is never interpreted as zero.
  const live=await timed(stats,'versions',()=>metadata(required,true));
  const missing=required.filter((r,i)=>live?.[i]?.id!==r.id);
  const fetched=missing.length?await timed(stats,'fetch',()=>many(missing.map(r=>r.id)),missing.length):[];
  const rows=required.map((r,i)=>live?.[i]?.id===r.id?live[i]:fetched.find(x=>x.id===r.id));
  if(required.some((r,i)=>rows[i]?.id!==r.id||rows[i].version!==r.version||rows[i].sha256&&rows[i].sha256!==r.sha256))
   throw Error('inputs changed, read again');
  return {rows:rows.map((r,i)=>({...r,file:required[i].path.split('/').pop()})),required};
 };
 const replaceLane=(plan,remote,guards,id,stats)=>writer({
  tools:stats?{trace:tools.trace,mcp__codex_apps__library_replace_library_file:req=>
   timed(stats,'save',()=>tools.mcp__codex_apps__library_replace_library_file(req))}:tools,
  read:key=>timed(stats,'readback',()=>read(key)),log,mark,
  latest:()=>current([remote,...guards],stats),
  verify:()=>timed(stats,'verify',()=>lane('validate',{plan,remote}))},
  {phase:'lane',remote,intent:{id,action:plan.action}});
 async function runLanes(s,route,expected,prepared,stats){
  const {base,tree,request}=s,{ids,numberId,id,names}=route;
  const rows=prepared??await many(numberId?[...ids,numberId]:ids);
  const counter=numberId?rows.pop():undefined;
  let samples;
  if(!expected)try{samples=tools.effort?.take()}catch{}
  const getPlan=(step,r,expected)=>timed(stats,'verify',()=>lane('build',{...s,rows,counter:r,step,expected,source,privateDir,
   ...(step==='start'&&samples?{samples}:{})}));
  const build=await getPlan('start',counter,expected);
  if(build.status==='pending')return {status:'reconcile',operation:build.operation,key:build.key,owner:build.owner};
  const result=delivery=>({status:'verified',operation:id,attempt:expected?2:1,done:base,
   versions:Object.fromEntries(names.map((n,i)=>[n,rows[i]])),lane:true,...(delivery?{delivery}:{} )});
  const delivered=({key,digest,original,boardAction})=>result({key,digest,original,...(boardAction?{boardAction}:{}),state:'delivered',rechecked:true,stamps:names.map((n,i)=>[n,rows[i].version])});
  if(build.status==='confirmed')return result();
  if(build.status==='complete')return delivered(build);
  if(build.status!=='staged'||build.id!==id)throw Error('invalid stage');
  // Persist the exact numbered request privately before the first write.
  if((prepared||transition)&&numberId&&!expected)await python(`p,req=json.load(sys.stdin)
import tempfile
with tempfile.NamedTemporaryFile(mode="w",dir=os.path.dirname(p),delete=False) as f:
 json.dump(req,f,ensure_ascii=False)
os.replace(f.name,p)`,[privateDir+'/send-'+id+'.json',request]);
  await log({status:'staged',operation:id,phase:'lane',action:request.action});
  const guards=[base,tree];
  try{
   if(numberId){
    const lock=build.claim?await replaceLane(build.claim,counter,[...guards,rows[0]],id,stats):counter;
    guards.push(lock);
   }
   if(build.plans[0])rows[0]=await replaceLane(build.plans[0],rows[0],guards,id,stats);
   if(!numberId)return result();
   // Nothing can reach an inbox before a verified readback of the outbox.
   // Drain every in-flight request, even if another recipient fails.
   const required=[...guards,rows[0]];
   let interrupted=false;
   for(let offset=1;offset<rows.length;offset+=5){
    const done=await Promise.allSettled(rows.slice(offset,offset+5).map(async (r,j)=>{
     const i=offset+j,p=build.plans[i];
     if(p)rows[i]=await replaceLane(p,r,required,id,stats);
    }));
    if(done.some(x=>x.status==='rejected'))interrupted=true;
   }
   if(interrupted)return {status:'reconcile',operation:id,retry:false};
   // The reservation was already read back. Reuse those verified bytes
   // only with a fresh immutable version match. The writer checks again
   // immediately before CAS, including all the recipient versions.
   const lock=guards.at(-1);
   const fresh=prepared?await timed(stats,'versions',()=>metadata([lock])):null;
   const latest=fresh?.[0]?.version===lock.version?lock:await timed(stats,'fetch',()=>read(numberId));
   const checked=await getPlan('finish',latest,id);
   if(checked.status!=='finish'||checked.id!==id)throw Error('incomplete send');
   await replaceLane(checked.advance,latest,[base,tree,...rows],id,stats);
   return delivered(checked);
  }catch(e){
   await log({status:'reconcile',operation:id,phase:'lane',unconfirmed:!!e.unconfirmed});
   return {status:'reconcile',operation:id,retry:false};
  }
 }
 // Authenticated host callbacks stay in the caller. The installed worker
 // cannot choose an arbitrary ID, callback or replacement target.
 async function senderRun(s,plan,mode,files,stats,receipt){
  const {base,tree,pins,who,ownerId,url,stamp,pending,confirmedUrl}=s;
  const {operation,request}=plan;
  if(!source||source.senderReceipt||!request||request.owner!==who||request.ownerId!==ownerId||
    !/^[a-f0-9]{64}$/.test(operation)||!/^[a-f0-9]{64}$/.test(stamp)||
    typeof tools.write_stdin!=='function')return {status:'stopped',retry:false};
  const module={exports:{}};
  Function('module',await shell('cat -- '+quote(codeDir+'/sender-channel.cjs'),16000))(module);
  const original=JSON.stringify(request);
  const draft=request.draft,inputs=new Map([base,tree,...files].map(r=>[r.id,r]));
  const ids=[ownerId,...request.recipientIds],names=[who,...draft.to];
  if(new Set([...ids,pins.idx,pins.org]).size!==ids.length+2||names.length!==ids.length)throw Error('sender scope');
  const binding={who,ownerId,url,pins,pending,confirmedUrl};
  const origin=receipt?{...source,senderReceipt:receipt}:s.scopedOrigin??source;
  const scope={binding,origin,stamp,expiresAt:Date.now()+180000};
  const input=mode==='send'?{mode,draft,...(request.progress?{progress:request.progress}:{})}:{mode,operation};
  const authorize=async a=>{
   if(a.operation!==operation||JSON.stringify(a.request)!==original||Date.now()>=scope.expiresAt)return false;
   if(a.target!==undefined&&(!names.includes(a.target)||mode==='inspect'))return false;
   if(a.target!==undefined&&!(a.phase==='deliver'?a.target!==who&&mode!=='finish':
      a.target===who&&(a.phase==='confirm'||mode==='send'&&a.phase==='reserve')))return false;
   checkSource(binding,transition?'successorRecovery':'send',transition);
   return true;
  };
  const result=await module.exports({
   exec:tools.exec_command,writeStdin:tools.write_stdin,codeDir,authorize,
   read:async id=>{
    if(!inputs.has(id)){
     if(!ids.includes(id))throw Error('outside sender scope');
     inputs.set(id,await timed(stats,'fetch',()=>read(id)));
    }
    return inputs.get(id);
   },
   current:rows=>current(rows,stats),
   replaceLane:async(plan,remote,guards,id)=>{
    if(operation!==id||mode==='inspect'||!ids.includes(remote.id)||Date.now()>=scope.expiresAt)throw Error('sender denied');
    const r=await replaceLane(plan,remote,guards,id,stats);
    inputs.set(r.id,r);return r;
   }
  },scope,input);
  if(result.status==='checked'&&mode==='inspect'&&result.operation===operation&&result.key===plan.key){
   await current([...inputs.values()],stats);
   return {operation,key:result.key,delivered:result.delivered,resumable:result.resumable,missing:result.missing,status:'checked'};
  }
  if(result.status!=='verified'||result.operation!==operation||!result.rechecked||mode==='inspect')
   return {status:result.status==='verified'?'reconcile':result.status,operation,key:result.key,retry:false};
  try{
   const rows=ids.map(id=>inputs.get(id)),ledger=rows[0];
   const proof=await lane('senderProof',{base,tree,pins,who,ownerId,url,ledger,operation,source});
   if(proof.key!==result.key||proof.original!==result.original||plan.key&&plan.key!==proof.key)throw Error('invalid proof');
   const stamps=rows.map((r,i)=>[names[i],r.version]);
   await current([base,tree,...rows],stats);
   if(transition)return {status:'verified',key:proof.key,operation,version:ledger.version,...(result.deferred?{deferred:result.deferred}:{})};
   return {status:'verified',operation,lane:true,versions:Object.fromEntries(names.map((name,i)=>[name,rows[i]])),
    delivery:{...proof,stamps,state:'delivered',rechecked:true},...(request.progress?{progress:'verified',progressVersion:ledger.version}:{})};
  }catch{return {status:'reconcile',key:result.key,operation,retry:false}}
 }
 async function senderDispatch(s,target,stats){
  const {who,url,ownerId,draft,progress,source:origin,recover}=s;
  if(!origin||origin.senderReceipt||origin.kind==='scheduled'&&(s.issue||recover||progress||s.replies)||
     !/^[a-f0-9]{64}$/.test(s.stamp))return {status:'stopped',retry:false};
  const files=await timed(stats,'fetch',()=>many(target.ids),target.ids.length);
  const ledger=files[0],ticket=id=>privateDir+'/sender-'+id+'.json';
  let plan,receipt;
  if(recover){
   if(!s.issue||!/^([a-f0-9]{64})$/.test(recover))throw Error('invalid recovery');
   const saved=JSON.parse(await shell('cat -- '+quote(ticket(recover)),60000));
   if(saved.owner!==who||saved.ownerId!==ownerId||saved.conversationUrl!==origin.conversationUrl||
      saved.operation!==recover||JSON.stringify(saved.draft)!==JSON.stringify(draft)||
      JSON.stringify(saved.progress)!==JSON.stringify(progress))throw Error('different sender request');
   const {request}=saved;
   receipt={owner:who,ownerId,conversationUrl:origin.conversationUrl,operation:recover,request};
   plan={operation:recover,request};
  }else{
   plan=await lane('senderPlan',{...s,ledger});
   if(s.issue){
    const saved={owner:who,ownerId,conversationUrl:origin.conversationUrl,draft,progress,...plan};
    await python(`p,data=json.load(sys.stdin)
try:
 fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
except FileExistsError:
 with os.fdopen(os.open(p,os.O_RDONLY|os.O_NOFOLLOW)) as f:
  if json.load(f)!=data: raise ValueError("conflicting operation")
else:
 with os.fdopen(fd,'w') as f: json.dump(data,f,ensure_ascii=False)`,[ticket(plan.operation),saved]);
   }
  }
  try{return await senderRun(s,plan,recover?'resume':'send',files,stats,receipt)}
  catch{return {status:'reconcile',operation:plan.operation,retry:false}}
 }
 // No new send request, reservation, sender write or delegated receipt.
 save.successorRecovery=async input=>{
  if(!transition||acting)throw Error('verified succession required');
  checkSource(input,'successorRecovery',true);
  const {who,url,ownerId,pins,pending,stamp,mode,operation}=JSON.parse(JSON.stringify(input));
  if(['finish','resume'].includes(mode)?typeof operation!=='string'||!/^[a-f0-9]{64}$/.test(operation)||source.succession?.expectedOffice===undefined:
     mode!=='inspect'||operation!==undefined)throw Error('invalid recovery request');
  await shell(node+quote(codeDir+'/ledger-runtime.mjs'));
  const [base,tree,ledger]=await group([pins.idx,pins.org,ownerId]);
  const s={who,url,ownerId,pins,pending,stamp,mode,operation,source,base,tree,ledger};
  const start=await lane('successorRecovery',s);
  if(start.status!=='counters')throw Error('unchecked recovery');
  const counters=await many(start.ids);
  const chosen=start.scoped?.filter(p=>p.operation===operation)??[];
  if(mode!=='inspect'&&chosen.length){
   if(chosen.length!==1)throw Error('ambiguous pending operation');
   return senderRun(s,chosen[0],mode,[ledger]);
  }
  const targets=await lane('successorRecovery',{...s,counters});
  if(targets.status!=='recipients')throw Error('unchecked outbox');
  let rows;
  try{rows=await many(targets.ids)}
  catch(e){
   if(mode!=='inspect')throw e;
   // Still expose the owner's lock keys, never a claim of delivery.
   rows=[];
  }
  let plan=await lane('successorRecovery',{...s,counters,rows});
  const guards=[base,tree,ledger];
  if(mode==='inspect'){
   if(plan.status!=='checked')throw Error('unable to inspect reservations');
   for(const item of start.scoped??[]){
    const active={...source,succession:{...source.succession,expectedOffice:start.expectedOffice}};
    // The office fence is derived from the same independently verified view.
    const observed=await senderRun({...s,scopedOrigin:active},item,'inspect',[ledger]);
    if(observed.status!=='checked')throw Error('unverified sender reservation');
    const {status,...pending}=observed;
    plan.pending.push(pending);
   }
   await current([...guards,...rows,...counters]);
   return plan;
  }
  const remote=counters[plan.slot];
  if(plan.operation!==operation||!remote||plan.status!==mode||
     (mode==='resume'?!plan.plans?.length:plan.advance?.request?.library_file_id!==remote.id))throw Error('counter proof required');
  const entry={phase:'lane',action:'successorRecovery',operation,key:plan.key};
  await log({...entry,status:'staged'});
  try{
   if(mode==='resume'){
    const todo=new Set();
    for(const p of plan.plans){
     const id=p.request.library_file_id;
     const i=rows.findIndex(r=>r.id===id);
     if(i<0||id===ownerId||todo.has(id))throw Error('recipient scope');
     todo.add(id);
     rows[i]=await replaceLane(p,rows[i],[...guards,remote,...rows.filter((_,j)=>j!==i)],operation);
    }
    // Read ALL destinations again, including those already acknowledged.
    // Never accept a changed version or retry a write on a lost response.
    const fresh=await many(targets.ids);
    if(fresh.length!==rows.length||fresh.some((r,i)=>r.id!==rows[i].id||
       r.version!==rows[i].version||r.sha256!==rows[i].sha256))throw Error('delivery changed');
    const verified=await lane('successorRecovery',{...s,mode:'finish',counters,rows:fresh});
    if(verified.status!=='finish'||verified.key!==plan.key||verified.operation!==operation||
       verified.slot!==plan.slot||verified.advance?.request?.library_file_id!==remote.id)throw Error('delivery unverified');
    rows=fresh;plan=verified;
   }
   const saved=await replaceLane(plan.advance,remote,[...guards,...rows],operation);
   return {status:'verified',key:plan.key,operation,version:saved.version};
  }catch(e){
   await log({...entry,status:'reconcile',unconfirmed:!!e.unconfirmed});
   return {status:'reconcile',key:plan.key,operation,retry:false};
  }
 };
 // Installing the successor changes just the owning ledger, once. A lost
 // acknowledgement is resolved from the same sealed row, never by replay.
 save.takeOffice=async input=>{
  if(!transition||acting)throw Error('verified succession required');
  checkSource(input,'takeOffice',true);
  const {who,url,ownerId,pins,pending,stamp}=JSON.parse(JSON.stringify(input));
  await shell(node+quote(codeDir+'/ledger-runtime.mjs'));
  const [base,tree,ledger]=await group([pins.idx,pins.org,ownerId]);
  const s={who,url,ownerId,pins,pending,stamp,source,base,tree,ledger};
  const start=await lane('takeOffice',s);
  if(start.status==='active'){
   await current([base,tree,ledger]);
   return lane('takeOffice',{...s,confirmOffice:start.operation});
  }
  if(start.status!=='inspect')throw Error('unexpected succession check');
  const counters=await many(start.reviewer?[...start.ids,start.reviewer]:start.ids);
  const paired=start.reviewer?counters.pop():undefined;
  const plan=await lane('takeOffice',{...s,counters,paired});
  if(plan.status!=='prepared')throw Error('office not prepared');
  const {operation,notice}=plan;
  const guards=[base,tree,...counters,...(paired?[paired]:[])];
  await log({phase:'lane',action:'takeOffice',status:'staged',operation});
  try{
   const saved=await replaceLane(plan.plan,ledger,guards,operation);
   const checked=await lane('takeOffice',{...s,ledger:saved,confirmOffice:operation});
   if(checked.status!=='active'||checked.operation!==operation)throw Error('check active office');
   return {status:'verified',operation,version:saved.version,notice,currentRole:checked.currentRole};
  }catch(e){
   await log({status:'reconcile',operation,phase:'lane',action:'takeOffice',unconfirmed:!!e.unconfirmed});
   return {status:'reconcile',operation,retry:false};
  }
 };
 // Normal lane sends combine sequence lookup and preflight. Nothing from
 // an envelope can substitute a file, a reservation or a recovery ticket.
 save.dispatch=async input=>{
  checkSource(input,'send');
  const {who,url,ownerId,pins,draft:provided,pending,confirmedUrl,announce}=JSON.parse(JSON.stringify(input));
  let draft=provided;
  if(Array.isArray(draft?.to)&&draft.to.some(n=>['ThreadDeck','システム障害・利用制限監視室'].includes(n)))return {status:'stopped',diagnostic:'retired_recipient',retry:false};
  if(announce&&(!source?.appointment||draft))throw Error('verified appointment required');
  if(!who||!url||!ownerId||!pins?.idx||!pins.org||(!draft&&!announce)||pending&&confirmedUrl)throw Error('invalid send');
  const started=Date.now();
  const stats=Object.fromEntries(['fetch','versions','verify','save','readback','wait'].map(k=>[k,{ms:0,count:0}]));
  await timed(stats,'verify',()=>shell(node+quote(codeDir+'/ledger-runtime.mjs')));
  const [base,tree]=await timed(stats,'fetch',()=>group([pins.idx,pins.org]),2);
  const {issue,progress,recover}=input;
  if(issue||progress||recover){
   if(issue!==true||announce||source?.kind!=='manual'||source.appointment||transition||!source.conversationUrl||
      recover!==undefined&&!/^[a-f0-9]{64}$/.test(recover))throw Error('explicit issue required');
  }
  const s={who,url,ownerId,pins,base,tree,pending,confirmedUrl,...(source?.appointment||issue?{source}:{}),
   ...(issue?{issue,progress,replies:input.replies}:{})};
  if(announce)draft=await lane('foundingDraft',s);
  const target=await timed(stats,'verify',()=>lane('targets',{...s,draft}));
  if(target.status==='invalid_input'&&target.executed===false){
   // No recipient DB, sequence, reservation, or write has been requested.
   // A prior recovery operation cannot be classified as a new unsent draft.
   if(recover)return {status:'reconcile',operation:recover,retry:false};
   return {...target,retry:false};
  }
  if(input.scheduledOnly&&!target.sender)return {status:'stopped',retry:false};
  if(target.sender){
   const result=await senderDispatch({...s,stamp:input.stamp,draft,source,recover},target,stats);
   stats.elapsedMs=Date.now()-started;
   try{await log({phase:'dispatch',operation:result.operation,status:result.status,stats})}catch{stats.logFailed=true}
   return {...result,stats};
  }
  const ids=[...target.ids,target.numberId];
  const files=await timed(stats,'fetch',()=>many(ids),ids.length);
  let request,route,prior;
  if(recover){
   // Recovery is opt-in and bound to the same issuer, conversation, exact
   // content and immutable numbered operation. No new sequence is allocated.
   const raw=await shell('cat -- '+quote(privateDir+'/issue-'+recover+'.json'),60000);
   const saved=JSON.parse(raw);
   if(saved.ownerId!==ownerId||saved.conversationUrl!==source.conversationUrl||
      JSON.stringify(saved.draft)!==JSON.stringify(draft)||JSON.stringify(saved.progress)!==JSON.stringify(progress))
    throw Error('different original');
   request={action:'send',data:{...draft,number:saved.number}};
   prior=saved.prior;route=await lane('routes',{...s,request});
   if(route.id!==recover)throw Error('different operation');
   // Recovery never borrows a reservation or retries a different draft.
  }else{
   const plan=await timed(stats,'verify',()=>lane('assign',{...s,draft,rows:files.slice(0,-1),counter:files.at(-1)}));
   if(plan.status)return {...plan,retry:false};
   request={action:'send',data:{...draft,number:plan.number}};
   route=plan.route;prior=plan.prior;
   if(issue)await python(`p,data=json.load(sys.stdin)
fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f: json.dump(data,f,ensure_ascii=False)`,
    [privateDir+'/issue-'+route.id+'.json',{ownerId,conversationUrl:source.conversationUrl,draft,progress,prior,number:plan.number}]);
  }
  let result;
  try{result=await runLanes({...s,request},route,recover,files,stats)}
  catch(e){
   if(!issue)throw e;
   return {status:'reconcile',operation:route.id,retry:false};
  }
  if(issue&&result.status==='verified'&&progress){
   // A sender readback and the delivery proof are one-way inputs. Never
   // count staging, the sent copy, or a partial delivery as completion.
   result.progress='review';
   try{
    if(!result.delivery?.rechecked||result.delivery.state!=='delivered'||result.delivery.stamps?.length!==target.ids.length)
     throw Error('missing delivery');
    const ledger=result.versions[who];
    const change=await lane('progressAfter',{...s,request,ledger,prior});
    if(change.status==='verified')result.progress='verified';
    else{
     result.progressOperation=change.route.id;
     const committed=await runLanes({...s,request:change.request},change.route,undefined,[ledger],stats);
     result.progress=committed.status;
     if(committed.status==='verified'){
      result.versions[who]=committed.versions[who];
      result.progressVersion=committed.versions[who].version;
     }
    }
   }catch{result.progress='reconcile'}
  }
  stats.elapsedMs=Date.now()-started;
  // A reporting error must not change a committed result.
  try{await log({phase:'dispatch',operation:result.operation,status:result.status,stats})}
  catch{stats.logFailed=true}
  return {...result,stats};
 };
 // A connection-local hint can only save a read of an immutable input.
 // It never certifies a reservation, a transfer, an end result or a write.
 const hints=tools.observations??new Map();
 const take=(role,s)=>{
  const key=JSON.stringify([role,codeDir,privateDir,s.who,s.url,s.ownerId,s.pins.idx,s.pins.org,
   ...[s.base,s.tree].map(r=>[r.id,r.version,r.backing,r.sha256])]);
  const now=Date.now(),old=hints.get(role);
  hints.delete(role);
  const hit=old?.key===key&&now>=old.at&&now-old.at<60000&&s.base.backing&&s.tree.backing;
  return {prior:hit?old.value:null,keep:value=>{
   if(tools.compactTurn)hints.set(role,{key,at:hit?old.at:now,value});
  }};
 };
 const collectLanes=async s=>{
  const route=await lane('routes',s);
  if(!route)return null;
  const ids=[...route.ids,...route.counters],hint=take('overview',s);
  const file=privateDir+'/lane-cache-'+s.base.sha256+'.json';
  let prior=[];
  try{
   const cached=JSON.parse(await shell('cat -- '+quote(file),30000));
   if(cached.length===ids.length&&cached.every((r,i)=>r.id===ids[i])){
    const live=await metadata(cached,true);
    if(live)prior=cached.map((r,i)=>live[i]?.id===r.id&&live[i].version===r.version?r:null);
   }
  }catch{}
  const missing=ids.filter((id,i)=>!prior[i]),readbacks=await many(missing);
  const all=ids.map((id,i)=>prior[i]??readbacks.find(r=>r.id===id));
  const parts={rows:all.slice(0,route.ids.length),counters:all.slice(route.ids.length)};
  const {memo,...joined}=await lane('collect',{...s,...parts,prior:hint.prior});
  await current([s.base,s.tree,...all]);
  if(memo&&!joined.pending.length)hint.keep(memo);
  if(missing.length)await python("import tempfile\np,rs=json.load(sys.stdin)\nwith tempfile.NamedTemporaryFile(mode='w',dir=os.path.dirname(p),delete=False) as f:json.dump(rs,f)\nos.replace(f.name,p)",[file,all]);
  return {...joined,...parts,fetched:missing.length};
 };
 save.sequence=async input=>{
  checkSource(input,'sequence',input.caseId==='DEV-033');
  const {pins,who,url,ownerId,caseId}=input;
  const [base,tree]=await group([pins.idx,pins.org]);
  const s={base,tree,pins,who,url,ownerId,caseId};
  if(transition)await lane('succession',{...s,pending:true,source});
  if(acting)await lane('verifyOffice',{...s,pending:true,ledger:await read(ownerId),source});
  const v=await lane('sequence',s);
  return v.id?lane('sequence',{...s,counter:await read(v.id)}):v;
 };
 // Read only the pair and the DEV-033 counter. No inbox or write for founders.
 save.directoryPermit=async input=>{
  checkSource(input,'directoryPermit');
  const {who,url,ownerId,pins,pending,confirmedUrl,stamp,request,facts}=input;
  const [base,tree]=await group([pins.idx,pins.org]);
  const s={who,url,ownerId,pins,pending,confirmedUrl,stamp,request,facts,base,tree,source};
  const {ids}=await lane('directoryPermit',s);
  const rows=await many(ids);
  const result=await lane('directoryPermit',{...s,rows});
  await current([base,tree,...rows]);
  return result;
 };
 save.laneSnapshot=async input=>{
  checkSource(input,'laneSnapshot');
  const {pins,who,url,ownerId}=input;
  const [base,tree]=await group([pins.idx,pins.org]);
  const result=await collectLanes({base,tree,pins,who,url,ownerId});
  return result?{...result,base,tree}:{base,tree,path:base.path};
 };
 // Owner-only preparation leaves numbering and delivery on their current
 // route. Reclassify the actual turn and check the live office before any
 // replacement. No request may provide a path, a plan or a second ledger.
 save.stageOwner=async input=>{
  const need=x=>{if(!x)throw Error('invalid owner preparation')};
  const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
  let attempted=false,advanced=false,operation;
  try{
   const b=JSON.parse(JSON.stringify(input));
   const {pins,who,url,ownerId,pending,confirmedUrl,stamp,message}=b;
   checkSource(b,'stageOwner');
   need(source?.kind==='manual'&&source.designatedOwner===who&&source.conversationUrl===url&&
    !transition&&!source.acting&&!source.appointment&&!source.stopped&&!source.revoked&&!source.test&&
    !source.quoted&&!source.inEnvelope&&!source.awaitingNumber&&!source.senderReceipt&&
    !pending&&!b.titleHint&&(!confirmedUrl||confirmedUrl===url)&&hex(stamp)&&message?.stamp===stamp&&
    typeof message.text==='string'&&who&&url&&ownerId&&pins?.idx&&pins.org&&
    new Set([pins.idx,pins.org,ownerId]).size===3);
   const binding={pins,who,url,ownerId,pending,confirmedUrl};
   const route=await invoke('route',{...binding,privateDir,message});
   need(route.plan?.version&&!route.plan.blocked);
   if(route.command!=='next'&&!(route.command==='series'&&who==='業務改善室'))return {status:'skip'};
   need(route.plan.access===(route.command==='next'?'owner':'series'));
   await shell(node+quote(codeDir+'/ledger-runtime.mjs'));
   const ids=[pins.idx,pins.org,ownerId];
   const [base,tree,ledger]=await group(ids);
   const prepare=async payload=>JSON.parse(await shell(node+quote(codeDir+'/sender-stage.mjs')+
    " <<'OWNER'\n"+JSON.stringify({...binding,source,stamp,message,base,tree,...payload})+"\nOWNER",6000));
   const result=await prepare({ledger});
   if(result.status==='skip')return {status:'skip'};
   if(result.status==='deferred')return {status:'deferred',retry:false};
   const latest=async()=>{
    try{return await current([ledger,base,tree])}
    catch(e){
     // Only a proven newer owner version under the unchanged registry
     // is a harmless race. Missing or contradictory evidence stops work.
     if(e.message==='inputs changed, read again'){
      const rows=await group(ids);
      if([base,tree].every((r,i)=>rows[i].version===r.version&&rows[i].sha256===r.sha256)&&
         Number.isSafeInteger(rows[2].version)&&rows[2].version>ledger.version){
       const view=await invoke('view',{...binding,privateDir,source,base:rows[0],tree:rows[1],ledger:rows[2],
        purpose:'next',series:route.command==='series'});
       advanced=typeof view==='string';
      }
     }
     throw e;
    }
   };
   if(result.status==='ready'){await latest();return {status:'ready',version:ledger.version}}
   need(result.status==='staged'&&hex(result.operation)&&typeof tools.mcp__codex_apps__library_replace_library_file==='function');
   operation=result.operation;
   const {plan}=result,p=plan.request,folder=ledger.path.slice(0,ledger.path.lastIndexOf('/')+1);
   need(plan.phase==='lane'&&plan.action==='stageOwner'&&plan.before===ledger.sha256&&hex(plan.after)&&
    p.library_file_id===ownerId&&p.expected_current_version===ledger.version&&
    p.file.startsWith(folder)&&/^sender-stage-[A-Za-z0-9]{6}\/$/.test(p.file.slice(folder.length,p.file.lastIndexOf('/')+1))&&
    p.file.split('/').pop()===ledger.path.split('/').pop());
   const verify=async()=>{
    checkSource(binding,'stageOwner');
    const checked=await lane('validate',{plan,remote:ledger});
    // A lost response must not lead to a second attempt at the same
    // immutable version, even through a freshly opened host connection.
    const lock=await python(`import hashlib
root,data=json.load(sys.stdin)
key=hashlib.sha256(json.dumps([data["id"],data["version"]]).encode()).hexdigest()
p=os.path.join(root,"sender-stage-"+key+".json")
try:
 fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
except FileExistsError: print("unknown")
else:
 with os.fdopen(fd,"w") as f:
  json.dump(data,f); f.flush(); os.fsync(f.fileno())
 print("claimed")`,[privateDir,{id:ownerId,version:ledger.version,operation,before:plan.before,after:plan.after}]);
    attempted=true;need(lock.trim()==='claimed');
    return checked;
   };
   const saved=await writer({tools,read,latest,verify,log,mark},
    {phase:'lane',remote:ledger,intent:{id:operation,action:'stageOwner'}});
   need(saved.id===ownerId&&saved.sha256===plan.after&&saved.version===ledger.version+1);
   const proof=await prepare({ledger:saved,expected:operation,previous:ledger});
   need(proof.status==='ready'&&proof.operation===operation);
   await current([base,tree,saved]);
   return {status:'verified',operation,version:saved.version};
  }catch{
   if(attempted)return {status:'reconcile',operation,retry:false};
   return {status:advanced?'deferred':'stopped',retry:false};
  }
 };
 // The operator supplies an authenticated lease provider when opening
 // this connection. A template, draft, chat, or ledger cannot install one.
 save.senderCutover=async input=>{
  checkSource(input,'senderCutover');
  const {who,url,pins,ownerId,pending,confirmedUrl,stamp,action}=input;
  const gate=tools.senderCutoverGate;
  if(!gate||source?.kind!=='manual'||!source.conversationUrl||source.succession||source.acting||
     source.appointment||source.stopped||source.test||source.revoked||input.titleHint||
     typeof gate.authorize!=='function'||typeof gate.fence!=='function')return {status:'stopped',retry:false};
  const m={exports:{}};
  Function('module',await shell('cat -- '+quote(codeDir+'/sender-cutover-host.cjs'),16000))(m);
  return m.exports({exec:tools.exec_command,codeDir,read,current,replaceLane,
   authorize:data=>gate.authorize(data),fence:data=>gate.fence(data),
   ...(typeof gate.backup==='function'?{backup:(...args)=>gate.backup(...args)}:{})},
   {binding:{who,url,pins,ownerId,pending,confirmedUrl},stamp,origin:source},{action});
 };
 save.laneAdmin=async input=>{
  checkSource(input,'laneAdmin');
  const {pins,who,url,ownerId,mode,expected,ids=[],count=8}=input;
  if(who!=='開発統括'||!['seed','activate','rollback','export'].includes(mode))throw Error('invalid migration');
  const [base,tree]=await group([pins.idx,pins.org]);
  if(base.version!==expected)throw Error('stale index');
  const s={base,tree,pins,who,url,ownerId,mode,expected,count};
  const route=await lane('inventory',s);
  const rows=await many(route.ids),counters=await many(mode==='activate'?ids:route.counters);
  const plan=await lane('migrate',{...s,rows,counters});
  if(['export','seed'].includes(mode)){await current([base,tree,...rows,...counters]);return plan}
  return replaceLane(plan,base,[tree,...rows,...counters],base.sha256);
 };
 const remember=async({who,url,ownerId,pins,tree},base,ledger)=>{
  if(!tools.compactTurn||!base.backing||!tree.backing||!ledger.backing)return;
  // A failed refresh cannot downgrade a completed write or trigger a retry.
  try{await invoke('remember',{privateDir,who,url,ownerId,pins,tree,base,ledger})}catch{}
 };
 save.efficiency=async input=>{
  checkSource(input,'efficiency');
  const {who,url,ownerId,pins,period,pending}=input;
  if(who!=='業務改善室'||source?.kind!=='manual'||source.conversationUrl!==url||pending||
     source.stopped||source.revoked||source.test)throw Error('業務改善室専用');
  const [base,tree,owner]=await group([pins.idx,pins.org,ownerId]);
  const s={who,url,ownerId,pins,period,base,tree,owner,source,runtimeRevision:input.runtimeRevision};
  const {ids}=await lane('efficiency',s);
  const others=await many(ids.filter(id=>id!==ownerId));
  const rows=ids.map(id=>id===ownerId?owner:others.find(r=>r.id===id));
  const out=await lane('efficiency',{...s,rows});
  await current([base,tree,...rows]);
  return out;
 };
 save.inspectTurn=async input=>{
  checkSource(input,'inspectTurn',['check','resume'].includes(input.purpose??'check'));
  const {who,url,ownerId,pins,purpose='check',cursor}=input;
  if(!['check','next','overview','resume','board','evidence'].includes(purpose)||!who||!url||!ownerId||!pins?.idx||!pins.org||
    new Set([pins.idx,pins.org,ownerId]).size!==3)throw Error('invalid inspection');
  const cfg={who,url,ownerId,pins,purpose,cursor,privateDir,policy:input.policy,inline:input.inline===true,local:input.local};
  if(typeof input.memoryJob==='string'&&input.memoryJob.trim()&&input.memoryJob.length<=96&&
     purpose==='next'&&!acting&&!transition&&!input.pending&&input.message===undefined&&
     source?.kind==='manual'&&source.designatedOwner===who&&source.conversationUrl===url&&
     !['appointment','succession','test','stopped','revoked','generated','automatic'].some(k=>source[k]))
    cfg.memoryJob=input.memoryJob;
  if(purpose==='evidence'){
   if(source?.kind!=='manual'||source.designatedOwner!==who||source.conversationUrl!==url||acting||input.pending||source.appointment||
      source.succession||source.test||source.stopped||source.revoked||source.generated||source.automatic||
      input.message!==undefined||cursor||input.link!==undefined)throw Error('現任の本人指定が必要');
   cfg.stamp=input.stamp;
   cfg.evidenceKeys=input.evidenceKeys;
  }
  if(input.finalCheck===true&&purpose==='resume'&&!acting&&!transition&&source?.kind==='manual'&&
     !source.appointment&&source.conversationUrl===url)cfg.finalCheck=true;
  if(!transition){cfg.source=source;cfg.pending=input.pending;cfg.confirmedUrl=input.confirmedUrl}
  if(acting||transition)cfg.officeKey=[source.conversationUrl,source.designatedOwner,acting?'acting':'transition',
   source.succession?.confirmedTitle??null,source.succession?.expectedOffice??null];
  if(input.link!==undefined){
   if(purpose!=='resume'||input.message!==undefined||cursor)throw Error('separate resume inspection required');
   cfg.link=input.link;
  }
  // Route once, on the existing cache lookup. Neither the text nor the
  // transient number-selection state belongs in an audit or cached cursor.
  const route=input.message===undefined?null:await invoke('route',{...cfg,message:input.message});
  if(transition&&route&&['next','overview','directory','series'].includes(route.command))throw Error('handover check only');
  if(route?.command==='series'){
   if(who!=='業務改善室'||source?.kind!=='manual'||source.conversationUrl!==url||
      source.designatedOwner!==who||acting||transition||source.appointment||route.plan?.access!=='series')throw Error('業務改善室専用');
   cfg.series=true;
  }
  if(route?.plan?.blocked)throw Error('正本参照・設定印不一致');
  const label=route?{command:route.command,...(route.plan?{plan:route.plan}:{})}:{};
  if(route)cfg.purpose=route.command==='directory'?'next':['next','overview'].includes(route.command)?route.command:'check';
  if(route?.command==='help'&&route.plan&&!transition&&source?.kind==='manual')cfg.helpGreeting=true;
  // A confirmed manual read can populate the cache. No helper runs on
  // overview, help, classification, previews, scheduled or quoted inputs.
  if(!transition&&!source?.appointment&&source?.kind==='manual'&&source.conversationUrl&&
     route?.plan&&['other','next'].includes(route.command)&&!input.message.options?.quoted&&
     !input.message.options?.inEnvelope&&cfg.local?.titleHint!==true)cfg.refreshRole=true;
  if(cfg.purpose==='check'&&route&&(transition||cfg.local?.titleHint===true))cfg.repositoryCheck=true;
  try{cfg.samples=tools.effort?.take()}catch{}
  const wrap=(r,fetched)=>{
   try{tools.effort?.cached(Math.max(0,3-fetched))}catch{}
   if(typeof r==='string')return {...label,path:r,fetched};
   if(cfg.inline&&['checked','reconcile'].includes(r?.inline?.status))return {...label,inline:r.inline,fetched};
   throw Error('incomplete inspection');
  };
  const ids=[pins.idx,pins.org,ownerId],prior=route?route.prior:await invoke('cache',cfg);
  let cached=[];
  if(prior&&!['overview','board'].includes(cfg.purpose)&&tools.mcp__codex_apps__library_search){
   try{
    const names=prior.map(r=>r.path.split('/').pop());
    const res=await tools.mcp__codex_apps__library_search({search_query:names.map(n=>({q:'"'+n+'"',search_title_only:true})),result_format:'metadata_only',top_k:20});
    if(res.isError)throw Error('metadata unavailable');
    const body=res.structuredContent?.structuredContent??res.structuredContent??JSON.parse(res.content[0].text);
    if([res,res.structuredContent??body,body].some(x=>x.next_cursor||x.has_more||x.error||x.truncated||x.success===false||x.ok===false))throw Error('incomplete metadata');
    const latest=body.results.map(({name,library_file_id,version_id,file_id,metadata,error,ok,success,isError})=>({
     name,library_file_id,version_id,file_id,invalid:!!error||ok===false||success===false||isError===true||
      metadata?.version_id!=null&&String(metadata.version_id)!==String(version_id)||
      metadata?.file_id!=null&&metadata.file_id!==file_id}));
    const reuse=await invoke('reuse',{...cfg,latest,...(acting||transition?{inputsOnly:true}:{})});
    if(reuse?.missing)cached=reuse.rows??[];
    else if(reuse?.required||reuse?.needCatalog)cached=[];
    else return wrap(reuse,0);
   }catch{cached=[]}
  }
  const missing=ids.filter((id,i)=>!cached[i]);
  const fetched=await group(missing),parts=ids.map((id,i)=>cached[i]??fetched.find(r=>r.id===id));
  const render=async([base,tree,ledger])=>{
   const s={...cfg,base,tree,ledger,local:cfg.local?{...cfg.local,reuse:undefined}:undefined};
   if(transition)await lane('succession',{who,url,ownerId,pins,base,tree,source,pending:true,link:cfg.link});
   if(acting&&cfg.purpose!=='next')await lane('verifyOffice',{who,url,ownerId,pins,base,tree,ledger,source,pending:true});
   const show=async data=>{
    let out=await invoke('view',data);
    if(out.needCounters&&cfg.finalCheck){
     data={...data,reviewCounters:await many(out.needCounters)};
     out=await invoke('view',data);
    }
    if(!out.needCatalog)return out;
    // Only the pinned reader supplies the search name. Require a single
    // metadata match and verify the immutable source again in turn-view.
    let catalog=null;
    try{
     const name=out.needCatalog;
     if(!/^Kuranoe-Organization-Repositories-[a-f0-9]{12}\.json$/.test(name))throw Error();
     const res=await tools.mcp__codex_apps__library_search({search_query:[{q:'"'+name+'"',search_title_only:true}],result_format:'metadata_only',top_k:20});
     const b=res.structuredContent?.structuredContent??res.structuredContent??JSON.parse(res.content[0].text);
     if([res,res.structuredContent??b,b].some(x=>x.isError||x.error||x.has_more||x.next_cursor||x.truncated||x.success===false||x.ok===false))throw Error();
     const hits=b.results.filter(x=>x.name===name);
     if(hits.length!==1||!hits[0].library_file_id)throw Error();
     catalog=await read(hits[0].library_file_id);
    }catch{ /* Keep the office and inbox usable with an explicit warning. */ }
    return invoke('view',{...data,catalog});
   };
   const res=await show(s);
   if(typeof res==='string'||res?.inline)return res;
   if(res.lanes){
    const joined=await collectLanes({who,url,ownerId,pins,base,tree});
    return show({...s,projection:joined.path,incomplete:joined.pending});
   }
   if(purpose!=='resume'||!Array.isArray(res.required))throw Error('invalid proof request');
   const proofs=[ledger,...await group(res.required)];
   const current=await read(pins.idx);
   if(current.version!==base.version||current.sha256!==base.sha256)throw Error('reservation changed');
   return show({...s,proofs});
  };
  try{return wrap(await render(parts),missing.length)}
  catch(e){
   if(missing.length===3)throw e;
   return wrap(await render(await group(ids)),missing.length+3);
  }
 };
 const check=s=>shell(node+quote(codeDir+'/save-check.mjs')+" --preflight <<'PLAN'\n"+JSON.stringify(s)+"\nPLAN").then(JSON.parse);
 const copy=async(r,dir)=>{
  tools.trace?.next('copy');
  await shell('cp -- '+quote(r.path)+' '+quote(dir+'/'));
  tools.trace?.ok('copy');
  await tools.trace?.probe(r.id,dir+'/'+r.path.split('/').pop(),r.version,'copy');
 };
 // Bounded, jittered waits only BEFORE a confirmed reservation. An unknown
 // write outcome and our own reservation always require reconciliation.
 save.runWhenFree=async input=>{
  checkSource(input,input.request?.action,input.request?.action==='send');
  const {who,url,ownerId,pins,request,pending,confirmedUrl}=JSON.parse(JSON.stringify(input));
  if(!ownerId||!who||!url||!pins?.idx||!pins.org||!request||pending&&confirmedUrl)throw Error('invalid request');
  if(request.action==='send'&&request.data&&!Object.hasOwn(request.data,'number')&&!transition){
   throw Error('numbered delivery or regular department dispatch required');
  }
  tools.trace?.next('runtime','runtime_error');
  await shell(node+quote(codeDir+'/ledger-runtime.mjs'));
  tools.trace?.ok('runtime');
  if(transition){
   const [base,tree]=await group([pins.idx,pins.org]);
   const s={who,url,ownerId,pins,base,tree,request,pending};
   const route=await lane('succession',{...s,source});
   return runLanes(s,route);
  }
  let route,busy;
  for(let attempt=1;attempt<=6;attempt++){
   if(attempt>1){
    const delay=Math.min(16000,2000*2**(attempt-2))+Math.floor(Math.random()*1000);
    await sleep(delay);
   }
   if(busy&&(await metadata([busy]))?.[0].version===busy.version){
    await log({status:'busy',attempt});continue;
   }
   busy=null;
   const base=await read(pins.idx);
   // While another writer holds the index, acquire only that index. Once it is
   // free the normal full directory, ownership and CAS gates still apply.
   if(acting||tools.compactTurn){
    const queue=JSON.parse(await shell(node+quote(codeDir+'/save-check.mjs')+" --queue <<'Q'\n"+JSON.stringify({who,url,ownerId,pins,base})+"\nQ"));
    if(queue.status==='lanes'){
     const tree=await read(pins.org),s={who,url,ownerId,pins,base,tree,request,pending,confirmedUrl};
     return runLanes(s,await lane('routes',s));
    }
    if(acting)throw Error('office requires lanes');
    if(queue.status==='busy'){busy=base;await log({status:'busy',attempt});continue}
    if(queue.status==='reconcile')return {status:'reconcile',attempt};
   }
   // The queue check binds the owner's pinned ID and rules out a pending
   // reservation. For owner-only writes fetch the two independent inputs together.
   const own=tools.compactTurn&&tools.nativeDigest&&['receive','receiveMany','record'].includes(request.action);
   const [tree,owner]=own?await group([pins.org,ownerId]):[await read(pins.org)];
   const s={who,url,ownerId,pins,request,pending,confirmedUrl,base,tree};
   const result=await check(s);
   if(result.status==='lanes')return runLanes(s,await lane('routes',s));
   if(result.status==='busy'){await log({status:'busy',attempt});continue}
   if(result.status==='reconcile')return {status:'reconcile',attempt};
   if(result.status!=='ready')throw Error('preflight');
   const binding=JSON.stringify(result.targets.map(t=>[t.name,t.id]));
   if(route&&route!==binding)throw Error('registration changed');
   route=binding;
   if(owner&&(result.targets.length!==1||result.targets[0].id!==owner.id))throw Error('owner mismatch');
   const originals=owner?[owner]:await group(result.targets.map(t=>t.id));
   if(originals.some((r,i)=>r.version!==result.targets[i].version)){
    const newer=await read(pins.idx);
    if(newer.version>base.version)continue;
    throw Error('ledger version mismatch');
   }
   const staged=await check({...s,originals});
   if(staged.status!=='staged')throw Error('stale preparation');
   const plan={root:staged.root,who,url,pins,base,tree,intent:{id:staged.id,action:request.action},versions:{}};
   await log({status:'staged',attempt,operation:staged.id,root:plan.root,requestHash:staged.requestHash});
   try{plan.reservation=await write({...plan,phase:'reserve',remote:base})}
   catch(e){if(e.code==='INDEX_ADVANCED'&&!e.unconfirmed)continue;throw e}
   await copy(plan.reservation,plan.root+'/reserved');
   for(const [slot,remote] of originals.entries()){
    const saved=await write({...plan,phase:'ledger',slot,remote});
    plan.versions[result.targets[slot].name]=saved;
    await copy(saved,plan.root+'/fetched');
   }
   const done=await write({...plan,phase:'finish',remote:plan.reservation});
   await remember(s,done,plan.versions[who]);
   return {status:'verified',attempt,operation:staged.id,done,...(request.action==='send'?{reservation:plan.reservation}:{}),versions:plan.versions,root:plan.root};
  }
  return {status:'busy',attempt:6};
 };
 // Explicit recovery reopens every original. Skip saved slots, never re-stage.
 save.resumeOwn=async input=>{
  checkSource(input,input.request?.action);
  const {who,url,ownerId,pins,expected,request}=JSON.parse(JSON.stringify(input));
  if(!/^[0-9a-f]{64}$/.test(expected))throw Error('reservation required');
  const [base,tree]=await group([pins.idx,pins.org]);
  const s={who,url,ownerId,pins,expected,request,base,tree,auditPath};
  if(source?.appointment){
   s.source=source;
   return runLanes(s,await lane('routes',s),expected);
  }
  const split=await check({...s,request:{action:'record',data:{}},detectLanes:true});
  if(split.status==='lanes')return runLanes({...s,pending:input.pending,confirmedUrl:input.confirmedUrl},await lane('routes',s),expected);
  if(acting)throw Error('office requires lanes');
  const inspect=()=>shell(node+quote(codeDir+'/save-check.mjs')+" --recover <<'PLAN'\n"+JSON.stringify(s)+"\nPLAN").then(JSON.parse);
  const {required}=await inspect();
  s.proofs=await group([ownerId,...required]);
  const {root,base:original,intent,saved,names}=await inspect();
  const plan={who,url,pins,base:original,tree,root,intent,reservation:base,versions:{}};
  for(const [slot,remote] of s.proofs.entries()){
   const row=slot<saved?remote:await write({...plan,phase:'ledger',slot,remote});
   plan.versions[names[slot]]=row;
   if(slot>=saved)await copy(row,root+'/fetched');
  }
  const done=await write({...plan,phase:'finish',remote:base});
  return {status:'verified',attempt:2,operation:intent.id,root,done,reservation:base,versions:plan.versions};
 };
 // Bind recovery to one observed reservation and one durable set of file hashes.
 // Reading an unstable snapshot never authorizes a later write.
 const inspectWatch=async (input,allowReuse=false)=>{
  const {who,url,ownerId,pins}=input;
  const base=await read(pins.idx),tree=await read(pins.org);
  const s={who,url,ownerId,pins,base,tree};
  const assess=async()=>JSON.parse(await shell(node+quote(codeDir+'/save-check.mjs')+" --watch <<'PLAN'\n"+JSON.stringify(s)+"\nPLAN"));
  const hint=take('watch',s);
  let view=await assess(),clean=false;
  if(view.status==='evidence'){
   const ids=view.required,old=hint.prior;
   clean=allowReuse&&view.lanes===true;
   if(clean&&old?.length===ids.length&&old.every((r,i)=>r.id===ids[i])){
    const live=await metadata(old,true);
    const cached=old.map((r,i)=>live?.[i]?.version===r.version?r:null);
    const changed=await many(ids.filter((id,i)=>!cached[i]));
    s.proofs=ids.map((id,i)=>cached[i]??changed.find(r=>r.id===id));
    // Always re-evaluate all lanes, journal checks, timers and reservations.
    // Damaged local hints get one fresh read, never a positive verdict.
    try{view=await assess()}catch{
     s.proofs=await many(ids);view=await assess();
    }
   }else{
    s.proofs=await many(ids);view=await assess();
   }
  }
  const latest=await read(pins.idx);
  if(latest.version!==base.version||latest.sha256!==base.sha256)return {view:{status:'changed'}};
  if(clean&&view.phase==='clear'&&!view.key&&s.proofs.every(r=>r.backing))hint.keep(s.proofs);
  return {s,view};
 };
 save.observeReservation=async input=>{checkSource(input,'watch');return (await inspectWatch(input,true)).view};
 save.completeReservation=async input=>{
  checkSource(input,'completeReservation');
  const {view,s}=await inspectWatch(input),e=input.expected;
  if(!e||view.status!=='observation'||view.key!==e.key||view.progress!==e.progress||
   view.phase!==e.phase||!['all_saved','directory_saved'].includes(view.phase))return {status:'changed'};
  const directory=view.phase==='directory_saved';
  const phase=directory?'confirmDirectory':'confirmReservation';
  const intent={action:view.action,id:view.operation};
  const done=await write({...s,phase,intent,expected:e,remote:s.base});
  return {status:'verified',done,tree:s.tree,operation:view.operation};
 };

 save.reportIncident=async(input)=>{
  checkSource(input,'reportIncident');
  const {who,url,ownerId,pins,event}=input;
  const [base,tree,ledger]=await group([pins.idx,pins.org,ownerId]);
  const s={who,url,ownerId,pins,event,base,tree,ledger};
  const number=await save.sequence({...s,caseId:'DEV-048'});
  if(!number.number&&number.status!=='sender_required')return {status:'reconcile'};
  s.number=number.number;
  const out=JSON.parse(await shell(node+quote(codeDir+'/save-check.mjs')+" --watch-report <<'PLAN'\n"+JSON.stringify(s)+"\nPLAN"));
  if(out.status!=='ready')return out;
  return save.runWhenFree({who,url,ownerId,pins,pending:input.pending,request:out.request,stamp:input.stamp});
 };
 // A directory reservation never participates in a mail or DB write.
 // All steps are re-derived from the observed state, including after a crash.
 save.syncDirectory=async input=>{
  checkSource(input,'syncDirectory');
  const {who,url,ownerId,pins,publish=false,handover,directoryId}=JSON.parse(JSON.stringify(input));
  // The newly installed chair may only finish its own verified move.
  if(acting&&(source.stopped||source.test||source.revoked||publish!==true||
     handover?.kind!==undefined||handover?.change?.name!==who||
     handover.change.from!==url||handover.change.to!==source.conversationUrl||
     !handover.notice||directoryId!==undefined))throw Error('verified chair succession only');
  const assess=s=>shell(node+quote(codeDir+'/save-check.mjs')+" --directory <<'PLAN'\n"+JSON.stringify(s)+"\nPLAN").then(JSON.parse);
  tools.trace?.next('runtime','runtime_error');
  await shell(node+quote(codeDir+'/ledger-runtime.mjs'));
  tools.trace?.ok('runtime');
  let busy;
  for(let attempt=1;attempt<=6;attempt++){
   if(attempt>1)await sleep(Math.min(16000,2000*2**(attempt-2))+Math.floor(Math.random()*1000));
   if(busy&&(await metadata([busy]))?.[0].version===busy.version){
    await log({status:'busy',attempt});continue;
   }
   busy=null;
   let [base,tree]=await group([pins.idx,pins.org]),operation;
   const evidence=new Map();
   for(let step=0;step<3;step++){
    const s={who,url,ownerId,pins,publish,handover,directoryId,base,tree,
     ...(acting?{chairSuccessor:source.conversationUrl}:{})};
    let result=await assess(s);
    if(result.status==='busy'){busy=base;await log({status:'busy',attempt});break}
    if(result.status!=='evidence')return {...result,attempt};
    // Immutable proofs are local to this exact reservation. The writer
    // checks all current IDs/versions again immediately before every save.
    const missing=result.required.filter(id=>!evidence.has(id));
    for(const r of await group(missing))evidence.set(r.id,r);
    s.proofs=result.required.map(id=>evidence.get(id));
    result=await assess(s);
    if(result.status==='current')return {...result,attempt};
    if(result.status!=='ready'||operation&&operation!==result.id)throw Error('directory changed');
    const phase=result.phase,intent={action:'syncDirectory',id:result.id};
    const remote=phase==='publishDirectory'?tree:base;
    let saved;
    try{saved=await write({...s,intent,phase,remote})}
    catch(e){if(e.code==='INDEX_ADVANCED'&&!e.unconfirmed&&!operation)break;throw e}
    operation=result.id;
    if(phase==='confirmDirectory')return {status:'verified',attempt,operation,done:saved,tree};
    if(phase==='reserve')base=saved;
    else tree=saved;
   }
  }
  return {status:'busy',attempt:6};
 };
 return save;
};
