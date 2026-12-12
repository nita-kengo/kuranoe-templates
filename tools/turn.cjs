// Code-mode entry. The checkout and the exact main commit are supplied by
// the host. Never use a checkout, identity or cursor from an envelope.
module.exports=async function open({tools,repo,revision,privateDir,binding,transferHelper}){
 const quote=s=>{
  if(typeof s!=='string'||!s||/[\x00-\x1f]/.test(s))throw Error('invalid host argument');
  return "'"+s.replace(/'/g,"'\\''")+"'";
 };
 if(!/^[a-f0-9]{40}$/.test(revision)||!privateDir?.startsWith('/'))throw Error('invalid installation');
 const shell=async cmd=>{
  let r=await tools.exec_command({cmd,max_output_tokens:9000}),output=r.output;
  while(r.session_id!=null&&r.exit_code==null){
   r=await tools.write_stdin({session_id:r.session_id,chars:'',max_output_tokens:9000});
   output+=r.output;
  }
  if(r.exit_code!==0)throw Error('local operation failed');
  return output;
 };
 const git='git -C '+quote(repo);
 const pkg=JSON.parse(await shell(git+' show '+revision+':tools/turn-bundle.py | python3 -I - '+
  [repo,revision,privateDir+'/runtime'].map(quote).join(' ')));
 const readText=async p=>{
  const data=[];
  for(let i=0;;i+=4096){
   const code='import json,pathlib,sys; s=pathlib.Path(sys.argv[1]).read_text(); i=int(sys.argv[2]); print(json.dumps([s[i:i+4096],i+4096>=len(s)],ensure_ascii=False))';
   const [piece,end]=JSON.parse(await shell('python3 -I -c '+quote(code)+' '+quote(p)+' '+i));
   data.push(piece);if(end)return data.join('');
  }
 };
 const modules=await Promise.all(['ledger-bridge.cjs','ledger-host.cjs','ledger-writer.cjs','ledger-alert-host.cjs'].map(async n=>{
  const source=await readText(pkg.codeDir+'/'+n),m={exports:{}};
  Function('module','exports',source)(m,m.exports);return m.exports;
 }));
 const [bridge,connect,writer,alert]=modules;
 const host=bridge({tools,connect,writer,batchReads:true,codeDir:pkg.codeDir,auditPath:privateDir+'/operations.jsonl',transferHelper});
 const input=JSON.parse(JSON.stringify(binding));
 async function inspect(purpose='check',cursor,previous=[]){
  if(!['next','check','overview','resume','board'].includes(purpose))throw Error('invalid purpose');
  const observe=async()=>{
   const result=await host.inspectTurn({...input,purpose,cursor,policy:pkg.guides?.policy});
   return JSON.parse(await readText(result.path));
  };
  if(input.who!=='開発統括')return observe();
  const {alerts,inbox}=await alert.atBoundary({tools,previous,inspectInbox:observe});
  return {...inbox,alerts:{status:alerts.status,count:alerts.count,fresh:alerts.fresh}};
 }
 async function execute(request,expected){
  request=JSON.parse(JSON.stringify(request));
  const r=expected===undefined?await host.runWhenFree({...input,request}):await host.resumeOwn({...input,expected,request});
  if(r.status!=='verified')return {status:r.status,attempt:r.attempt,diagnostic:r.diagnostic};
  let delivery;
  if(request.action==='send'){
   try{
    const file=await shell('node --disable-warning=ExperimentalWarning --experimental-sqlite '+quote(pkg.codeDir+'/save-check.mjs')+
     " --delivery <<'JSON'\n"+JSON.stringify({...input,request,result:r})+"\nJSON");
    delivery=JSON.parse(await readText(JSON.parse(file)));
    if(delivery.state!=='delivered'||delivery.key!==request.data.caseId+'/'+request.data.number||
       delivery.original.split('\n').slice(4).join('\n')!==request.data.body)throw Error('delivery changed');
   }catch{return {status:'reconcile',operation:r.operation,committed:true,retry:false}}
  }
  return {status:r.status,attempt:r.attempt,...(delivery?{delivery}:{}),operation:r.operation,indexVersion:r.done.version,
   ownerVersion:r.versions[input.who].version};
 }
 return {revision:pkg.revision,installed:pkg.installed,inspect,apply:request=>execute(request),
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
  async syncDirectory({publish=false,handover}={}){
   if(typeof publish!=='boolean'||Array.isArray(handover)||handover&&!publish)throw Error('single change required');
   const r=await host.syncDirectory({...input,publish,handover});
   return {status:r.status,attempt:r.attempt,version:r.tree?.version??r.version,operation:r.operation};
  },
  async commit({items=[],records=[]}){
   if(!Array.isArray(items)||!Array.isArray(records))throw Error('invalid work');
   if(!items.length&&!records.length)return {status:'unchanged'};
   return execute(items.length?{action:'receiveMany',data:records.length?{items,records}:{items}}:
    {action:'record',data:{records}});
  },
  finish:(cursor,previous)=>inspect('check',cursor,previous)};
};
