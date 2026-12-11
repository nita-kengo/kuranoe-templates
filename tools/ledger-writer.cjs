// Host-side adapter. The host supplies its authenticated connectors, the
// verified tools directory, fresh reads and private audit/metadata callbacks.
// Never accept a destination or upload path override from the caller.
module.exports=async function save({tools,verify,read,latest,log,mark},plan){
 const s=JSON.parse(JSON.stringify(plan));
 const phase=s.phase,remote=s.remote;
 let attempted=false;
 try{
  const observed=await latest(s);
  for(const r of observed.required){
   const hits=observed.rows.filter(x=>x.id===r.id);
   if(phase==='reserve'&&r.id===s.base.id&&hits.length===1&&hits[0].version>r.version&&
      hits[0].file===r.path.split('/').pop()){
    const e=Error('index advanced before write');
    e.code='INDEX_ADVANCED';throw e;
   }
   if(hits.length!==1||hits[0].version!==r.version||hits[0].file!==r.path.split('/').pop())throw Error('latest metadata mismatch');
  }
  const v=await verify(s);
  const req=Object.freeze({...v.request});
  if(v.phase!==phase||v.action!==s.intent.action||req.library_file_id!==remote.id||
    req.expected_current_version!==remote.version||req.file.split('/').pop()!==remote.path.split('/').pop()||
    !/^[a-f0-9]{64}$/.test(v.after)||v.before===v.after)throw Error('final request mismatch');
  tools.trace?.write(phase,'requested_unknown');
  attempted=true;
  const result=await tools.mcp__codex_apps__library_replace_library_file(req);
  const body=result.structuredContent?.structuredContent??result.structuredContent??JSON.parse(result.content[0].text);
  if(result.isError||body.library_file_id!==req.library_file_id||body.current_version_number!==req.expected_current_version+1)
   throw Error('write not confirmed');
  tools.trace?.write(phase,'confirmed_unverified');
  await mark(req.file,body);
  const got=await read(req.library_file_id);
  if(got.id!==req.library_file_id||got.version!==body.current_version_number||got.sha256!==v.after||
     got.path.split('/').pop()!==req.file.split('/').pop())throw Error('readback mismatch');
  tools.trace?.write(phase,'verified');
  await log({phase,operation:s.intent.id,action:v.action,id:got.id,version:got.version,before:v.before,after:v.after,status:'verified'});
  return got;
 }catch(e){
  await log({phase,operation:s.intent.id,status:attempted?'unconfirmed':'stopped',reason:String(e.message).split('\n')[0].slice(0,160)});
  if(attempted){const failure=Error(e.message);failure.unconfirmed=true;throw failure}
  throw e;
 }
};
