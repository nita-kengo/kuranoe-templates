// Host integration only. No IDs, names, locations or methods from envelopes.
// Trusted callbacks use the same storage contract as native versioned I/O.
module.exports=function bridge({diagnostics=true,trace,tools,connect,writer,codeDir,auditPath,transferHelper,
 exec=tools?.exec_command,readLatest,replaceVersioned=tools?.mcp__codex_apps__library_replace_library_file}){
 const need=(v,m)=>{if(!v)throw Error(m)};
 const path=p=>typeof p==='string'&&p.startsWith('/')&&!/[\x00-\x1f]/.test(p);
 const quote=s=>"'"+s.replace(/'/g,"'\\''")+"'";
 need([exec,connect,writer,replaceVersioned].every(x=>typeof x==='function'),'missing host or versioned write');
 need(path(codeDir)&&path(auditPath),'private host paths');
 const shell=async cmd=>{
  const r=await exec({cmd,max_output_tokens:2048});
  need(r?.exit_code===0&&typeof r.output==='string','local file verification failed');
  return r.output.trim();
 };
 const unwrap=r=>{
  need(r&&!r.isError,'connector failure');
  const x=r.structuredContent?.structuredContent??r.structuredContent??
    (r.content?.[0]?.text?JSON.parse(r.content[0].text):r);
  need(x&&!x.isError&&x.success!==false&&(!x.status||x.status==='succeeded'),'operation failed');
  return x;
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
  const raw={diagnostics:false,tools,connect,writer,codeDir,auditPath,transferHelper,exec,readLatest,replaceVersioned};
  const run=method=>async input=>{
   const {pins={},ownerId}=input;
   const targets=new Map([[pins.idx,'index'],[pins.org,'tree'],[ownerId,'own_ledger']]);
   const d={code:'unknown',last_ok:'unknown',failed:'unknown',write:'not_requested',
    write_phase:'none',repeat:'unknown',actions:[],tool_release:'2.0.1',hypothesis:'unknown',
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
     d.write_phase=({publishDirectory:'tree',confirmDirectory:'finish',cancel:'finish'})[phase]||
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
    const host=bridge({...raw,trace});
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
  return Object.assign(run('save'),{runWhenFree:run('runWhenFree'),syncDirectory:run('syncDirectory')});
 }
 const custom=readLatest!==undefined;
 if(readLatest===undefined){
  need(typeof tools?.mcp__codex_apps__library_prepare_materialize==='function'&&path(transferHelper),'missing transfer helper');
  readLatest=async id=>{
   const base=await shell("python3 -c "+quote("import sys,tempfile,os;print(tempfile.mkdtemp(prefix='read-',dir=os.path.dirname(sys.argv[1])))")+" "+quote(auditPath));
   need(path(base),'private read directory');
   const q=unwrap(await tools.mcp__codex_apps__library_prepare_materialize({
    items:[{library_file_id:id}],destination:{directory:base}}));
   const transfers=q.result?.transfers??q.transfers;
   need(transfers?.length===1,'ambiguous download');
   const t=transfers[0];
   metadata(t,id);
   // Resolve the mode for every transfer, including post-write readback.
   // Only the official helper handles the opaque transfer descriptor.
   need(/^Kuranoe-(?:Organization-Tree\.md|Work-(?:Index\.json|[a-f0-9]{16}\.sqlite))$/.test(t.file_name),'unexpected filename');
   const p=base+'/'+t.file_name,local=t.workspace_path!=null;
   need(local?t.workspace_path===p:typeof t.download_url==='string'&&t.download_url.length>0,'unexpected download path');
   trace?.start(id,local?'direct':'materialize');
   trace?.ok('fetch');
   trace?.next('transfer','transfer_failed');
   const mode=local?'apply-xattrs':'materialize';
   const got=await shell('python3 '+quote(transferHelper)+' '+mode+' '+quote(p)+
    " <<'TRANSFER'\n"+JSON.stringify(t)+"\nTRANSFER");
   need(got===p,'incomplete download');
   trace?.ok('transfer');
   await trace?.probe(id,p,t.current_version_number,'transfer');
   return {...t,workspace_path:p};
  };
 }
 need(typeof readLatest==='function','missing read method');
 const used=new Set();
 const readFile=async id=>{
  trace?.start(id,custom?'custom':'unknown');
  const r=unwrap(await readLatest(id)),p=r.workspace_path;
  if(custom)trace?.ok('fetch');
  trace?.next('fetch','receipt_missing');
  const version=metadata(r,id);
  need(path(p)&&!used.has(p)&&r.local_metadata_applied!==false,'missing or reused local copy');
  used.add(p);
  // Transfer descriptors may omit status and local_metadata_applied.
  // Only derive a success receipt after checking the actual file attributes.
  if(trace)await trace.probe(id,p,version,'check');
  const proof=await shell('python3 -c '+quote(`import json,os,sys,stat
p,i,v=json.load(sys.stdin)
fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW)
if not stat.S_ISREG(os.fstat(fd).st_mode): raise ValueError()
if os.getxattr(fd,"user.library-file-id").decode()!=i: raise ValueError()
if os.getxattr(fd,"user.library-file-version").decode()!=str(v): raise ValueError()
os.close(fd)
print("checked")`)+" <<'METADATA'\n"+JSON.stringify([p,id,version])+"\nMETADATA");
  need(proof==='checked','missing file identity');
  return {workspace_path:p,library_file_id:id,current_version_number:version,
          status:'succeeded',local_metadata_applied:true};
 };
 const adapter={trace,exec_command:exec,ledgerVerifyById:true,
  mcp__codex_apps__library_replace_library_file:async req=>{
   need(path(req.file)&&req.library_file_id&&Number.isSafeInteger(req.expected_current_version)&&
    req.expected_current_version>=0,'invalid conditional write');
   const result=unwrap(await replaceVersioned(req));
   const body=result.results?result.results.length===1?result.results[0]:null:result;
   need(body&&(!body.status||body.status==='succeeded')&&!body.isError&&body.success!==false,'invalid write response');
   need(metadata(body,req.library_file_id)===req.expected_current_version+1,'unconfirmed version');
   return {structuredContent:body};
  }};
 return connect(adapter,readFile,writer,codeDir,auditPath);
};
