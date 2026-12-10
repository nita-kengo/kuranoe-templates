// Host entry point. Supply the platform's own read-by-ID helper as readFile.
// codeDir must contain the verified save-check.mjs and its dependencies.
// The connector, read helper and private log are trusted host configuration.
module.exports=function connect(tools,readFile,writer,codeDir,auditPath){
 const shell=async cmd=>{
  const r=await tools.exec_command({cmd,max_output_tokens:2048});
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
 const read=async id=>{
  const r=await readFile(id);
  const path=r.workspace_path;
  if(!path||r.status!=='succeeded'||r.library_file_id!==id||!r.local_metadata_applied)throw Error('missing read receipt');
  const sha256=(await shell('sha256sum -- '+quote(path))).slice(0,64);
  return {id,path,version:r.current_version_number,sha256};
 };
 const latest=async s=>{
  const required=[s.reservation||s.base,s.tree,s.remote];
  if(s.handover&&['tree','reserve'].includes(s.phase))required.push(s.handover.evidence);
  if(s.phase==='reserve'&&s.repair)required.push(s.repair.actual);
  if(s.phase==='ledger'&&s.slot>0)required.push(s.versions[s.who]);
  if(['finish','cancel'].includes(s.phase))required.push(...Object.values(s.versions));
  const names=[...new Set(required.map(r=>r.path.split('/').pop()))],rows=[];
  for(let i=0;i<names.length;i+=5){
   const res=await tools.mcp__codex_apps__library_search({search_query:names.slice(i,i+5).map(n=>({q:'"'+n+'"',search_title_only:true})),result_format:'metadata_only',top_k:20});
   const raw=res.structuredContent?.structuredContent??res.structuredContent??JSON.parse(res.content[0].text);
   for(const r of raw.results)if(names.slice(i,i+5).includes(r.name)&&/^(0|[1-9]\d*)$/.test(String(r.version_id)))
    rows.push({id:r.library_file_id,version:Number(r.version_id),file:r.name});
  }
  return {required,rows};
 };
 const mark=(path,body)=>python(`p,id,attrs=json.load(sys.stdin)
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
 return plan=>writer({tools,verify,read,latest,mark,log},plan);
};
