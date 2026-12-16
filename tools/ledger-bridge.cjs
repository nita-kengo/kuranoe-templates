// Host integration only. No IDs, names, locations or methods from envelopes.
// Trusted callbacks use the same storage contract as native versioned I/O.
module.exports=function bridge({diagnostics=true,trace,batchReads=true,tools,effort,connect,writer,senderCutoverGate,codeDir,auditPath,origin,transferHelper,
 exec=tools?.exec_command,readLatest,observations,prepareTransfer=tools?.mcp__codex_apps__library_prepare_materialize,replaceVersioned=tools?.mcp__codex_apps__library_replace_library_file}){
 const need=(v,m)=>{if(!v)throw Error(m)};
 const path=p=>typeof p==='string'&&p.startsWith('/')&&!/[\x00-\x1f]/.test(p);
 const quote=s=>"'"+s.replace(/'/g,"'\\''")+"'";
 origin=origin&&JSON.parse(JSON.stringify(origin));
 const caps=module.exports.capabilities({exec,connect,writer,readLatest,prepareTransfer,replaceVersioned});
 need(caps.exec,'missing exec (use inbox-check.mjs local-access)');
 need(caps.connect,'missing connect');
 // A missing writer must never be replaced with a pretend success callback.
 // Keep the read path genuine and reject every mutating entry before I/O.
 const missing=['writer','replaceVersioned'].filter(k=>!caps[k]);
 const restrict=host=>{
  if(!missing.length)return host;
  const blocked=async()=>{throw Error('read only: missing '+missing.join(','))};
  return Object.assign(blocked,{efficiency:input=>host.efficiency(input),sequence:input=>host.sequence(input),dispatch:blocked,takeOffice:blocked,laneAdmin:blocked,senderCutover:blocked,stageOwner:blocked,laneSnapshot:input=>host.laneSnapshot(input),runWhenFree:blocked,resumeOwn:blocked,syncDirectory:blocked,completeReservation:blocked,reportIncident:blocked,observeReservation:input=>host.observeReservation(input),inspectTurn:input=>host.inspectTurn(input),
   successorRecovery:input=>input?.mode==='inspect'?host.successorRecovery({...input,mode:'inspect'}):blocked(),
   checkAccess:async input=>{
    const result=await host.checkAccess(input);
    return {...result,status:'checked_read_only',missing:[...missing]};
   }});
 };
 need(path(codeDir)&&path(auditPath),'private host paths');
 const shell=async (cmd,budget=2048)=>{
  const r=await exec({cmd,max_output_tokens:budget});
  need(r?.exit_code===0&&typeof r.output==='string','local file verification failed');
  return r.output.trim();
 };
 // Validate each provider envelope before using its payload. Optional flags
 // may be absent. A changed type cannot establish success.
 const validateResponse = response => {
  need(response && typeof response === 'object' && !Array.isArray(response), 'operation failed');
  for (const field of ['success', 'ok']) {
   if (Object.hasOwn(response, field)) need(response[field] === true, 'operation failed');
  }
  if (Object.hasOwn(response, 'isError')) need(response.isError === false, 'operation failed');
  if (Object.hasOwn(response, 'status')) need(response.status === 'succeeded', 'operation failed');
  if (Object.hasOwn(response, 'local_metadata_applied')) {
   need(typeof response.local_metadata_applied === 'boolean', 'invalid metadata flag');
  }
  need(!response.error, 'operation failed');
  return response;
 };
 const unwrap = response => {
  let payload = validateResponse(response);
  if (payload.structuredContent != null) {
   payload = validateResponse(payload.structuredContent);
   if (payload.structuredContent != null) payload = validateResponse(payload.structuredContent);
  } else if (payload.content?.[0]?.text) {
   payload = validateResponse(JSON.parse(payload.content[0].text));
  }
  return payload;
 };
 const metadata=(x,id)=>{
  const version=x.current_version_number;
  need(x.library_file_id===id&&Number.isSafeInteger(version)&&version>=0,'unverified id or version');
  const keys=new Set();
  for(const a of x.xattrs??[]){
   need(!keys.has(a.name),'duplicate metadata');keys.add(a.name);
   if(a.name==='user.library-file-id')need(a.value===id,'conflicting file id');
   if(a.name==='user.library-file-version')need(String(a.value)===String(version),'conflicting file version');
  }
  return version;
 };
 // A separate trace per invocation. No shared mutable state between jobs.
 if(diagnostics){
  const observations=new Map();
  const raw={diagnostics:false,batchReads,tools,effort,connect,writer,senderCutoverGate,codeDir,auditPath,origin,transferHelper,exec,readLatest,prepareTransfer,replaceVersioned,observations};
  const run=method=>async input=>{
   const {pins={},ownerId}=input;
   const targets=new Map([[pins.idx,'index'],[pins.org,'tree'],[ownerId,'own_ledger']]);
   const d={code:'unknown',last_ok:'unknown',failed:'unknown',write:'not_requested',
    write_phase:'none',repeat:'unknown',actions:[],tool_release:'2.4.0',hypothesis:'unknown',
    open_questions:['origin','recovery'],evidence:{}};
   const trace={
    ok(stage){d.last_ok=stage;d.failed='unknown';d.code='unknown'},
    next(stage,code='unknown'){d.failed=stage;d.code=code},
    start(id,mode){
     const k=targets.get(id);
     if(k)d.evidence[k]={mode};
     this.next('fetch','transfer_failed');
    },
    async probe(id,p,v,point){
     const k=targets.get(id);
     const cmd='python3 -I '+quote(codeDir+'/ledger-alert.py')+" probe <<'PROOF'\n"+
      JSON.stringify([p,id,v])+"\nPROOF";
     let result;
     try{result=JSON.parse(await shell(cmd))}
     catch{
      // Older bundles can lack the optional reporter. The original mandatory
      // fd-based identity check below still runs and fails closed.
      if(k&&d.evidence[k])d.evidence[k][point]={id:'unknown',version:'unknown'};
      if(point==='check')this.next('attributes');
      return;
     }
     this.observed(id,point,result);
    },
    observed(id,point,result){
     const k=targets.get(id);
     if(k&&d.evidence[k])d.evidence[k][point]=result;
     if(point==='check'){
      for(const key of ['id','version']){
       const status=result[key];
       if(status==='match')continue;
       const subtype=status==='different'?'mismatch':status;
       this.next('attributes',k&&['missing','mismatch','denied','unsupported','error'].includes(subtype)?
        'xattr_'+subtype:'unknown');
       if(!k)d.open_questions.unshift('affected_target');
       if(!d.evidence[k]?.transfer)d.open_questions.push('transfer_state');
       if(result[key+'_errno'])d.errno=result[key+'_errno'];
       throw Error('missing file identity');
      }
      this.ok('attributes');
     }
    },
    write(phase,state){
     d.write_phase=({lane:'ledger',publishDirectory:'tree',confirmDirectory:'finish',confirmReservation:'finish',cancel:'finish'})[phase]||
      (['tree','reserve','ledger','finish'].includes(phase)?phase:'unknown');
     d.write=state;
     if(state==='requested_unknown')this.next(d.write_phase==='tree'?'unknown':d.write_phase,'write_unknown');
     if(state==='confirmed_unverified')this.next('readback','readback_failed');
     if(state==='verified')this.ok('readback');
    },
    finish(){
     if(d.write==='confirmed_unverified'&&['unknown','transfer_failed'].includes(d.code))
      this.next('readback','readback_failed');
     if(d.write==='requested_unknown'||d.write==='confirmed_unverified')d.open_questions.push('write_result');
     d.open_questions=[...new Set(d.open_questions)].sort();
     return d;
    }
   };
   try{
    if(!readLatest&&!path(transferHelper))trace.next('transfer','transfer_failed');
    const host=bridge({...raw,trace,batchReads:batchReads&&method!=='checkAccess'});
    const result=await (method==='save'?host(input):host[method](input));
    if(result.status==='busy'||result.status==='reconcile'){
     trace.next('unknown',result.status==='busy'?'busy_timeout':'unknown');
     return {...result,diagnostic:trace.finish()};
    }
    return result;
   }catch(error){
    if(error instanceof Error&&Object.isExtensible(error))error.diagnostic=trace.finish();
    throw error;
   }
  };
  return Object.assign(run('save'),{efficiency:run('efficiency'),sequence:run('sequence'),directoryPermit:run('directoryPermit'),dispatch:run('dispatch'),takeOffice:run('takeOffice'),successorRecovery:run('successorRecovery'),laneAdmin:run('laneAdmin'),senderCutover:run('senderCutover'),stageOwner:run('stageOwner'),laneSnapshot:run('laneSnapshot'),checkAccess:run('checkAccess'),inspectTurn:run('inspectTurn'),runWhenFree:run('runWhenFree'),resumeOwn:run('resumeOwn'),syncDirectory:run('syncDirectory'),observeReservation:run('observeReservation'),completeReservation:run('completeReservation'),reportIncident:run('reportIncident')});
 }
 // Select private storage before fetching any originals. Only the disposable
 // probe carries a test attribute. Never write identity attributes here.
 const chooseRoot=async()=>shell("python3 -I -c "+quote(`import os,sys,tempfile
for root in dict.fromkeys([os.path.dirname(sys.argv[1]),os.getcwd()]):
 try:
  with tempfile.TemporaryDirectory(prefix='cap-',dir=root) as tmp:
   with tempfile.TemporaryFile(dir=tmp) as f:
    os.setxattr(f.fileno(),'user.kuranoe-check',b'ok')
    if os.getxattr(f.fileno(),'user.kuranoe-check')!=b'ok': continue
  print(tempfile.mkdtemp(prefix='access-',dir=root))
  print(int(all(os.path.isfile(os.path.join(sys.argv[2],x)) for x in ['ledger-read.py','ledger-alert.py','thread-inbox.mjs'])))
  break
 except (OSError,AttributeError):
  continue
else: sys.exit(1)`)+" "+quote(auditPath)+" "+quote(codeDir));
 // Only the authenticated host catalog can supply a helper. No package
 // identifiers or source paths are accepted from an envelope or a ledger.
 const resolveHelper=async root=>{
  if(transferHelper!==undefined){
   need(path(transferHelper),'invalid transfer helper');
   return transferHelper;
  }
  if(typeof tools?.skills__list!=='function')return null;
  const seen=new Set();
  let cursor,source;
  do{
   const page=await tools.skills__list({authority:{kind:'cloud'},cursor});
   const hits=page.skills.filter(x=>x.name==='openai-library:library'&&x.authority?.kind==='cloud');
   need(hits.length<=1,'ambiguous transfer provider');
   if(hits.length){source=hits[0];break}
   cursor=page.next_cursor;
   need(!cursor||!seen.has(cursor),'invalid catalog page');
   seen.add(cursor);
  }while(cursor);
  if(!source)return null;
  const pkg=source.package;
  need(/^skill:\/\/plugin_connector_1p_[a-f0-9]+\/library$/.test(pkg)&&
    source.main_resource===pkg+'/SKILL.md','invalid transfer provider');
  if(typeof tools.skills__installations==='function'){
   const local=await tools.skills__installations({package:pkg});
   const roots=local.installations.filter(x=>path(x.skill_root));
   if(roots.length===1&&!local.next_cursor){
    const h=roots[0].skill_root+'/scripts/library_file_transfer.py';
    if(await shell('if test -r '+quote(h)+'; then printf yes; fi')==='yes')return h;
   }
  }
  if(typeof tools.skills__read!=='function')return null;
  // Cloud-only distribution: install the two unmodified official resources
  // together, outside the repository, in this operation's private directory.
  for(const file of ['library_hosted_apps.py','library_file_transfer.py']){
   const resource=pkg+'/scripts/'+file,parts=[],pages=new Set();
   let cursor;
   do{
    const page=await tools.skills__read({package:pkg,resource,cursor});
    need(page.resource===resource&&typeof page.contents==='string'&&page.contents,'incomplete transfer provider');
    parts.push(page.contents);
    cursor=page.next_cursor;
    need(!cursor||!pages.has(cursor),'invalid resource page');
    pages.add(cursor);
   }while(cursor);
   const content=parts.join(''),dst=root+'/'+file;
   for(let at=0;at<content.length;){
    let end=Math.min(at+12000,content.length);
    if(end<content.length&&/[\ud800-\udbff]/.test(content[end-1]))end--;
    const mode=at?'ab':'xb';
    await shell("python3 -I -c "+quote("import sys,json;open(sys.argv[1],'"+mode+"').write(json.load(sys.stdin).encode())")+
      " "+quote(dst)+" <<'RESOURCE'\n"+JSON.stringify(content.slice(at,end))+"\nRESOURCE");
    at=end;
   }
  }
  return root+'/library_file_transfer.py';
 };
 // These proofs cannot be supplied by a connector or serialized receipt.
 const native=new WeakMap(),digests=new WeakMap();
 const custom=readLatest!==undefined;
 if(readLatest===undefined){
  need(typeof prepareTransfer==='function','missing prepareTransfer or readLatest');
  let setup;
  const fetchMany=async ids=>{
   need(ids.length>0&&ids.length<=20&&new Set(ids).size===ids.length,'invalid batch');
   trace?.next('transfer','transfer_failed');
   setup??=(async()=>{
    const [root,available]=(await chooseRoot()).split('\n');
    need(path(root),'private transfer directory');
    return {root,helper:await resolveHelper(root),combine:batchReads&&available==='1'};
   })();
   const {root,helper,combine}=await setup;
   const base=await shell('mktemp -d '+quote(root+'/read-XXXXXXXX'));
   need(path(base)&&base.startsWith(root+'/'),'private read directory');
   trace?.next('fetch','transfer_failed');
   const q=unwrap(await prepareTransfer({
    items:ids.map(library_file_id=>({library_file_id})),destination:{directory:base}}));
   const body=q.result===undefined?q:unwrap(q.result);
   // Some providers return only one member of a multi-file read. Discard
   // that partial delivery and obtain new independently verified singletons.
   const formats=[body.transfers,body.results,body.library_file_id===undefined?undefined:[body]]
    .filter(x=>x!==undefined);
   need(formats.length===1&&Array.isArray(formats[0]),'ambiguous download');
   if(ids.length>1&&formats[0].length>0&&formats[0].length<ids.length){
    const subset=formats[0].map(r=>unwrap(r).library_file_id);
    need(new Set(subset).size===subset.length&&subset.every(id=>ids.includes(id)),'ambiguous download');
    return Promise.all(ids.map(async id=>(await fetchMany([id]))[0]));
   }
   need(formats[0].length===ids.length,'ambiguous download');
   const rows=formats[0].map(unwrap);
   need(new Set(rows.map(r=>r.file_name)).size===rows.length,'duplicate local filename');
   const checked=ids.map(id=>{
   const hits=rows.filter(r=>r.library_file_id===id);
   need(hits.length===1,'ambiguous download');
   const t=hits[0];
   metadata(t,id);
   // Resolve the mode for every transfer, including post-write readback.
   // Only the official helper handles the opaque transfer descriptor.
   need(/^Kuranoe-(?:Organization-Tree\.md|Organization-Repositories-[a-f0-9]{12}\.json|Work-(?:Index\.json|Seq-[a-f0-9]{12}-(?:[0-9]|1[0-5])\.json|[a-f0-9]{16}\.sqlite))$/.test(t.file_name),'unexpected filename');
   const p=base+'/'+t.file_name,local=t.workspace_path!=null;
   need(local?t.workspace_path===p:typeof t.download_url==='string'&&t.download_url.length>0,'unexpected download path');
   trace?.start(id,local?'direct':'materialize');
   trace?.ok('fetch');
   trace?.next('transfer','transfer_failed');
   need(t.local_metadata_applied!==false,'unconfirmed transfer');
   return {t,id,p,local};
   });
   if(combine){
    const args=[base,helper,checked.map(({id,t})=>[id,t])];
    const out=JSON.parse(await shell('python3 -I '+quote(codeDir+'/ledger-read.py')+
     " <<'FILES'\n"+JSON.stringify(args)+"\nFILES",6000));
    need(Array.isArray(out)&&out.length===checked.length,'incomplete read verification');
    return checked.map(({id,t,p},i)=>{
     const r=out[i];
     if(helper)trace?.observed(id,'transfer',r.transfer);
     trace?.observed(id,'check',r.check);
     need(r.check.id==='match'&&r.check.version==='match'&&/^[0-9a-f]{64}$/.test(r.sha256),'missing file identity');
     const verified={...t,workspace_path:p};
     native.set(verified,r.sha256);return verified;
    });
   }
   return Promise.all(checked.map(async({id,p,t,local})=>{
   // Reject pre-existing conflicting attributes before any official
   // installation. A direct receipt is not proof of local file identity.
   if(local){
    const before=await shell('python3 -I -c '+quote(`import errno,os,json,stat,sys
p,i,v,n=json.load(sys.stdin)
fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
s=os.fstat(fd)
if not stat.S_ISREG(s.st_mode) or s.st_nlink!=1 or (n is not None and s.st_size!=n): sys.exit(1)
for key,expected in [('user.library-file-id',i),('user.library-file-version',str(v))]:
 try:
  if os.getxattr(fd,key)!=expected.encode(): sys.exit(1)
 except OSError as e:
  if e.errno not in (errno.ENODATA,getattr(errno,'ENOATTR',-1)): raise
os.close(fd)
print('ok')`)+" <<'INPUT'\n"+JSON.stringify([p,id,t.current_version_number,t.size_bytes??null])+"\nINPUT");
    need(before==='ok','conflicting local metadata');
   }
   if(helper){
    const mode=local?'apply-xattrs':'materialize';
    const got=await shell('python3 '+quote(helper)+' '+mode+' '+quote(p)+
     " <<'TRANSFER'\n"+JSON.stringify(t)+"\nTRANSFER");
    need(got===p,'incomplete download');
    trace?.ok('transfer');
    await trace?.probe(id,p,t.current_version_number,'transfer');
   }else{
    // A native direct installation still has to pass both mandatory
    // checks below. No hand-built attributes or URL-based transfers.
    need(local,'missing transfer helper');
   }
   return {...t,workspace_path:p};
   }));
  };
  readLatest=async id=>(await fetchMany([id]))[0];
  if(batchReads)readLatest.many=fetchMany;
 }
 need(typeof readLatest==='function','missing read method');
 const used=new Set();
 const confirmRead=async(id,result)=>{
  const r=unwrap(result),p=r.workspace_path;
  if(custom)trace?.ok('fetch');
  trace?.next('fetch','receipt_missing');
  const version=metadata(r,id);
  need(path(p)&&!used.has(p)&&r.local_metadata_applied!==false,'missing or reused local copy');
  used.add(p);
  // Transfer descriptors may omit status and local_metadata_applied.
  // Only derive a success receipt after checking the actual file attributes.
  const digest=native.get(result);
  if(digest){
   need(result===r,'unexpected native wrapper');
   const receipt={workspace_path:p,library_file_id:id,current_version_number:version,
    ...(typeof r.file_id==='string'&&r.file_id?{backing:r.file_id}:{}),status:'succeeded',local_metadata_applied:true};
   digests.set(receipt,digest);return receipt;
  }
  if(trace)await trace.probe(id,p,version,'check');
  const proof=await shell('python3 -c '+quote(`import json,os,sys,stat
p,i,v=json.load(sys.stdin)
fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
if not stat.S_ISREG(os.fstat(fd).st_mode) or os.fstat(fd).st_nlink!=1: raise ValueError()
if os.getxattr(fd,"user.library-file-id").decode()!=i: raise ValueError()
if os.getxattr(fd,"user.library-file-version").decode()!=str(v): raise ValueError()
os.close(fd)
print("checked")`)+" <<'METADATA'\n"+JSON.stringify([p,id,version])+"\nMETADATA");
  need(proof==='checked','missing file identity');
  return {workspace_path:p,library_file_id:id,current_version_number:version,
          ...(!custom&&typeof r.file_id==='string'&&r.file_id?{backing:r.file_id}:{}),
          status:'succeeded',local_metadata_applied:true};
 };
 const readFile=async id=>{
  trace?.start(id,custom?'custom':'unknown');
  return confirmRead(id,await readLatest(id));
 };
 if(batchReads&&!custom)readFile.many=async ids=>{
  if(!readLatest.many)return Promise.all(ids.map(readFile));
  const rows=await readLatest.many(ids);
  return Promise.all(rows.map((r,i)=>confirmRead(ids[i],r)));
 };
 const adapter={trace,effort,observations,senderCutoverGate,write_stdin:tools?.write_stdin,nativeDigest:r=>digests.get(r),exec_command:exec,ledgerVerifyById:true,compactTurn:batchReads&&!custom,
  mcp__codex_apps__library_search:tools?.mcp__codex_apps__library_search,
  mcp__codex_apps__library_replace_library_file:async req=>{
   need(path(req.file)&&req.library_file_id&&Number.isSafeInteger(req.expected_current_version)&&
    req.expected_current_version>=0,'invalid conditional write');
   const result=unwrap(await replaceVersioned(req));
   let body = result;
   if (Object.hasOwn(result, 'results')) {
    need(Array.isArray(result.results) && result.results.length === 1, 'invalid write response');
    body = validateResponse(result.results[0]);
   }
   need(metadata(body,req.library_file_id)===req.expected_current_version+1,'unconfirmed version');
   return {structuredContent:body};
  }};
 return restrict(connect(adapter,readFile,writer,codeDir,auditPath,undefined,origin));
};

// Presence only. Do not call a connector or return private configuration.
module.exports.capabilities=function capabilities({tools,exec=tools?.exec_command,connect,
 writer,readLatest,prepareTransfer=tools?.mcp__codex_apps__library_prepare_materialize,
 replaceVersioned=tools?.mcp__codex_apps__library_replace_library_file}={}){
 const fn=x=>typeof x==='function';
 return {exec:fn(exec),connect:fn(connect),readLatest:fn(readLatest),
  prepareTransfer:fn(prepareTransfer),writer:fn(writer),replaceVersioned:fn(replaceVersioned)};
};
