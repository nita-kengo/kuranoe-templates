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

// Independent of SQLite, the index, and any earlier inbox result. Keep this
// snapshot private. Only pass rows previously verified against actual reports.
module.exports.scan=async function scan({tools,previous=[]}){
 const rows=[],cursors=new Set(),ids=new Set(),names=new Set();
 let ambiguous=false;
 const prefix='Kuranoe-Ledger-Alert-';
 const query={search_query:[{q:prefix,search_title_only:true}],result_format:'metadata_only',top_k:50};
 let cursor;
 try{
  do{
   const result=await tools.mcp__codex_apps__library_search({...query,...(cursor?{cursor}:{})});
   if(result?.isError)throw Error();
   const data=result.structuredContent?.structuredContent??result.structuredContent??JSON.parse(result.content[0].text);
   if(!Array.isArray(data?.results)||data.error||data.success===false)throw Error();
   for(const x of data.results){
    if(!x.name?.startsWith(prefix))continue;
    const row={id:x.library_file_id,name:x.name,version:x.version_id??null,modified:x.modified_at};
    rows.push(row);
    if(!row.id||!row.modified||ids.has(row.id)||!/^Kuranoe-Ledger-Alert-[a-f0-9]{24}\.json$/.test(row.name))
     throw Error();
    if(names.has(row.name))ambiguous=true;
    ids.add(row.id);names.add(row.name);
   }
   cursor=data.next_cursor;
   if(cursor&&(typeof cursor!=='string'||cursors.has(cursor)))throw Error();
   if(!cursor&&(data.has_more||data.truncated||data.results.length>=query.top_k))throw Error();
   cursors.add(cursor);
  }while(cursor);
  if(ambiguous)throw Error();
  if(previous.some(r=>!ids.has(r.id)))throw Error();
  const fresh=rows.filter(x=>!previous.some(r=>r.id===x.id&&r.name===x.name&&r.modified===x.modified&&r.version===x.version));
  return {status:'checked',count:rows.length,fresh,rows};
 }catch{
  return {status:'unconfirmed',count:null,fresh:rows,rows};
 }
};
module.exports.atBoundary=async function atBoundary({tools,previous,inspectInbox}){
 const [alerts,inbox]=await Promise.allSettled([
  module.exports.scan({tools,previous}),Promise.resolve().then(inspectInbox)
 ]);
 return {alerts:alerts.status==='fulfilled'?alerts.value:{status:'unconfirmed',count:null},
  inbox:inbox.status==='fulfilled'?inbox.value:{status:'unconfirmed',pending:null}};
};

// Local creation only. Caller supplies trusted parameters and the bridge's
// diagnostic field, never the exception, envelope or transfer descriptor.
module.exports.prepare=async function prepare({tools,codeDir,directory,owner,reason,step,at,diagnostic}){
 const quote=s=>{
  if(typeof s!=='string'||!s||/[\x00-\x1f]/.test(s))throw Error('invalid incident argument');
  return "'"+s.replace(/'/g,"'\\''")+"'";
 };
 if(!codeDir?.startsWith('/')||!directory?.startsWith('/'))throw Error('private paths required');
 const args=['python3','-I',codeDir+'/ledger-alert.py','make',owner,reason,step,directory,'--at',at,'--diagnostic'];
 let input='null';
 try{
  const raw=JSON.stringify(diagnostic);
  if(raw&&raw.length<=2048&&!/[\r\n]/.test(raw))input=raw;
 }catch{}
 const cmd=args.map(quote).join(' ')+" <<'DETAIL'\n"+input+"\nDETAIL";
 const r=await tools.exec_command({cmd,max_output_tokens:256});
 if(r?.exit_code!==0)throw Error('local incident creation unconfirmed');
 const result=JSON.parse(r.output);
 if(result.sent!==false||result.at!==at||typeof result.diagnostic_fallback!=='boolean'||
    !/^Kuranoe-Ledger-Alert-[a-f0-9]{24}\.json$/.test(result.local))throw Error('invalid local receipt');
 return result;
};
