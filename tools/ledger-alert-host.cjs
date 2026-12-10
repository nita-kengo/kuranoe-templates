// Called only for a newly persisted, independently re-read signal. Never retry
// an uncertain delivery. The receiving job verifies the private original again.
module.exports=async function notify({tools,codeDir,owner,file,route,created}){
 if(created!==true)return {status:'skipped'};
 const q=s=>"'"+s.replace(/'/g,"'\\''")+"'";
 const command=['python3','-I',codeDir+'/ledger-alert.py','wake',owner,file,route].map(q).join(' ');
 const res=await tools.exec_command({cmd:command,max_output_tokens:256});
 if(res?.exit_code!==0)throw Error('signal or route not verified');
 const {repo_full_name,pr_number,comment}=JSON.parse(res.output);
 if(comment!=='Kuranoe check v1')throw Error('invalid notification');
 const get=async(name,args)=>{
  const a=await tools['mcp__codex_apps__github_'+name](args);
  if(a?.isError)throw Error('notification unavailable');
  return a.structuredContent?.structuredContent??a.structuredContent??JSON.parse(a.content[0].text);
 };
 const {repositories}=await get('search_repositories',{query:'repo:'+repo_full_name});
 if(!repositories?.some(r=>r.name===repo_full_name.split('/')[1]&&r.visibility==='private'))
  throw Error('private route unverified');
 const p={repo_full_name,pr_number};
 const {pull_request:r}=await get('fetch_pr',p);
 if(r?.draft!==true||r.state!=='open'||r.head!=='dev048-notify-only'||r.user?.login!==repo_full_name.split('/')[0])
  throw Error('route unavailable');
 const {id}=await get('add_comment_to_issue',{...p,comment});
 if(!Number.isSafeInteger(id))throw Error('unconfirmed');
 const {comments}=await get('fetch_pr_comments',p);
 if(!comments?.some(c=>c.id===id&&c.body===comment&&c.user?.login===r.user.login))throw Error('unconfirmed');
 return {status:'posted',id};
};
