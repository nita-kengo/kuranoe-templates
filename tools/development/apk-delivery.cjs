// Private work-host adapter. No publication, no replacement and no automatic retry.
module.exports=async function deliver({tools,build,live,lock,helper,worker,root,request,permit}){
 let stage='request',dir,id,attempted=false;
 const need=x=>{if(!x)throw Error()};
 const unpack=r=>{
  need(r&&!r.isError);
  const x=r.structuredContent?.structuredContent??r.structuredContent??JSON.parse(r.content[0].text);
  need(x&&!x.error&&x.success!==false);return x;
 };
 const gh=async(op,args)=>unpack(await tools['mcp__codex_apps__github_'+op](args));
 const shell=async cmd=>{
  let r=await tools.exec_command({cmd,max_output_tokens:400,yield_time_ms:30000}),out=r.output;
  while(r.session_id!=null&&r.exit_code==null){
   r=await tools.write_stdin({session_id:r.session_id,chars:'',yield_time_ms:30000,max_output_tokens:400});out+=r.output;
  }
  need(r.exit_code===0);return out.trim();
 };
 const quote=s=>"'"+s.replace(/'/g,"'\\''")+"'";
 try{
  const q=JSON.parse(JSON.stringify(request)),{target,artifactName,app,sha256,route}=q;
  need(live()&&typeof permit==='function'&&/^\/[\w./-]+$/.test(root)&&
    typeof app==='string'&&/^[\p{L}\p{N}._-]{1,64}$/u.test(app)&&!app.startsWith('.')&&
    typeof sha256==='string'&&/^[a-f0-9]{64}$/.test(sha256)&&['direct','validation'].includes(route)&&
    typeof artifactName==='string'&&artifactName.trim()&&target?.repo?.startsWith('nita-kengo/'));
  const allow=async phase=>need(live()&&await permit(phase,JSON.parse(JSON.stringify(q)))===true&&live());
  await allow('start');
  stage='build';
  const result=await build(target,{artifactName});
  if(result.status!=='passed')return {status:result.status,stage,results:result.results};
  const {run,artifact}=result.results[0];
  stage='approval';
  const gateway='nita-kengo/Kuranoe-Gateway';
  const current=async()=> (await gh('fetch_commit',{repo_full_name:gateway,commit_sha:'main'})).commit.sha;
  const ref=await current();need(/^[0-9a-f]{40}$/.test(ref));
  const read=async path=>(await gh('fetch_file',{repository_full_name:gateway,ref,path:'direct-update/'+path})).content;
  const a=JSON.parse(await read('approved/'+sha256+'-'+route+'.json'));
  need(a.repository===target.repo&&a.commit===target.head&&a.route===route&&a.apkSha256===sha256&&
       typeof a.version==='string'&&/^[a-zA-Z0-9._+()-]{1,100}$/.test(a.version));
  const name=app+'-'+a.version+'.apk';
  const [gate,policy]=await Promise.all(['server/source_gate.py','server/release_policy.json'].map(read));
  stage='download';need(live());
  const repo_full_name=target.repo;
  const file=(await gh('download_workflow_artifact',{repo_full_name,artifact_id:artifact.id})).file_uri;
  const page=await gh('fetch_workflow_run_artifacts',{repo_full_name,run_id:run,name:artifactName});
  const f=page.artifacts[0];
  need(page.artifacts.length===1&&!page.has_more&&!page.next_cursor&&!page.next&&
       (page.total_count===undefined||page.total_count===1)&&f.name===artifactName&&f.id===artifact.id&&
       f.workflow_run?.id===run&&f.workflow_run.head_sha===target.head&&f.size_in_bytes===artifact.bytes&&
       f.expired===false&&(f.expires_at==null||Date.parse(f.expires_at)>Date.now())&&/^sha256:[0-9a-f]{64}$/.test(f.digest));
  stage='handoff';
  const path=await shell('mktemp -d '+quote(root+'/apk-XXXXXXXX'));
  need(path.startsWith(root+'/apk-')&&/^[a-zA-Z0-9]{8}$/.test(path.slice(root.length+5)));dir=path;
  const input={dir,name,approval:a,url:file.download_url,metadata:{size:f.size_in_bytes,digest:f.digest},
    'source_gate.py':gate,'release_policy.json':policy};
  need(await shell('python3 -I -c '+quote(worker)+" <<'APK_INPUT'\n"+JSON.stringify(input)+"\nAPK_INPUT")==='verified');
  stage='authorization';await allow('save');need(await current()===ref&&live());
  stage='save';lock();attempted=true;
  const saved=unpack(await tools.mcp__codex_apps__library_create_library_file({file:dir+'/'+name,library_artifact_type:'other'}));
  const one=saved.results?saved.results.length===1&&saved.results[0]:saved;
  need(/^libfile_[a-zA-Z0-9_-]+$/.test(one.library_file_id));id=one.library_file_id;
  stage='readback';
  const back=unpack(await tools.mcp__codex_apps__library_prepare_materialize({
   items:[{library_file_id:id}],destination:{directory:dir+'/check'}}));
  const data=back.result??back,t=data.transfers?.[0];
  const pathBack=dir+'/check/'+name;
  need(data.transfers?.length===1&&t.library_file_id===id&&t.file_name===name&&
       (t.workspace_path===pathBack||t.workspace_path==null&&typeof t.download_url==='string'));
  if(!t.workspace_path){
   need(typeof helper==='string'&&helper.startsWith('/'));
   await shell('mkdir -p '+quote(dir+'/check')+' && python3 '+quote(helper)+' materialize '+quote(pathBack)+
    " <<'TRANSFER'\n"+JSON.stringify(t)+"\nTRANSFER");
  }
  need((await shell('sha256sum -- '+quote(pathBack))).split(' ')[0]===sha256);
  stage='report';need(live());
  return {status:'saved',run,artifactId:artifact.id,id,name,sha256,
   link:'['+name+' を開く](https://chatgpt.com/library?file_id='+id+'&account_id=personal)'};
 }catch{return {status:'unconfirmed',stage,attempted,...(id?{id}:{})}}
 finally{if(dir)try{await shell('rm -rf -- '+quote(dir))}catch{}}
};
