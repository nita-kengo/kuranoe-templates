// Only an already authorised, scoped push can start a build. Never dispatch twice.
module.exports=async function commitBuild({tools,build,inspect,live,worker,request,permit,owner}){
 let stage='request',head,attempted=false,pushed=false;
 const need=x=>{if(!x)throw Error()};
 const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
 const quote=s=>"'"+s.replace(/'/g,"'\\''")+"'";
 const gh=async(op,args)=>{
  const r=await tools['mcp__codex_apps__github_'+op](args);
  need(r&&!r.isError);
  return r.structuredContent??JSON.parse(r.content[0].text);
 };
 try{
  const q=JSON.parse(JSON.stringify(request));
  const {repo,repositoryId,base,branch,message,workflow,checkout,paths,artifactName}=q;
  const common=repo==='nita-kengo/kuranoe-templates';
  need(live()&&typeof permit==='function'&&typeof repo==='string'&&/^nita-kengo\/[\w-][\w.-]*$/.test(repo)&&
   Number.isSafeInteger(repositoryId)&&repositoryId>0&&sha(base)&&Number.isSafeInteger(workflow)&&workflow>0&&
   typeof checkout==='string'&&typeof branch==='string'&&/^[\w][\w./-]*$/.test(branch)&&!branch.includes('..')&&
   typeof message==='string'&&message.trim()&&message.length<=240&&!/[\x00-\x1f]/.test(message)&&
   (artifactName===undefined||typeof artifactName==='string'&&artifactName.trim()&&artifactName.length<=255&&!/[\x00-\x1f\x7f]/.test(artifactName)));
  if(common)need(owner==='開発統括'&&repositoryId===1478495548&&branch==='dev048-ledger-compat'&&workflow===448755042);
  stage='scope';
  const view=await inspect(),rows=view.repositories?.items?.filter(r=>r.id===repositoryId);
  need(view.status==='checked'&&view.resume?.current===true&&view.resume.url==='registered'&&!view.resume.busy&&
    !view.incomplete?.length&&rows?.length===1);
  const row=rows[0];
  need(row.status==='verified'&&row.repo===repo&&row.who===owner&&row.pushPermission===true&&
    (common||row.visibility==='private'&&row.branch===branch));
  stage='prepare';
  const cmd='python3 -I -c '+quote(worker)+" <<'CHANGE'\n"+JSON.stringify({checkout,base,paths})+"\nCHANGE";
  let r=await tools.exec_command({cmd,max_output_tokens:520000}),raw=r.output;
  while(r.session_id!=null&&r.exit_code==null){
   r=await tools.write_stdin({session_id:r.session_id,chars:'',max_output_tokens:520000});raw+=r.output;
  }
  need(r.exit_code===0);
  const {changes,tree,old}=JSON.parse(raw);
  need(sha(tree)&&sha(old)&&Array.isArray(changes));
  if(tree===old&&!changes.length)return {status:'unchanged',base};
  need(tree!==old&&changes.length);
  const allow=async phase=>need(live()&&await permit(phase,{...JSON.parse(JSON.stringify(q)),owner,scope:row.scope,tree,
    changed:changes.map(x=>x.path)})===true&&live());
  const at=async ref=>(await gh('fetch_commit',{repo_full_name:repo,commit_sha:ref})).commit.sha;
  stage='base';need(await at(branch)===base);
  if(common)need(await at('main')===base);
  stage='authorization';await allow('prepare');
  stage='tree';
  const repository_full_name=repo;
  need((await gh('create_tree',{repository_full_name,base_tree_sha:old,tree_elements:changes})).sha===tree);
  stage='commit';need(live());
  const candidate=await gh('create_commit',{repository_full_name,message,parent_sha:base,tree_sha:tree});
  need(sha(candidate.sha)&&candidate.sha!==base);head=candidate.sha;
  stage='authorization';await allow('push');
  stage='push';attempted=true;
  try{
   const update=await gh('update_ref',{repository_full_name,branch_name:branch,expected_sha:base,sha:head,force:false});
   need(update.success);
  }catch{
   // Resolve a lost response by reading the ref once. Never retry a write.
   need(await at(branch)===head);
  }
  pushed=true;stage='build';need(live());
  const result=await build({repo,head,event:'push',workflow},{artifactName});
  return {status:result.status,stage,head,tree,pushed,changed:changes.length,results:result.results};
 }catch{return {status:'unconfirmed',stage,attempted,pushed,...(head?{head}:{})}}
};
