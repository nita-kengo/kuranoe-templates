// Host-owned bootstrap. Only the official project and its current main may
// supply programs. Never forward packet text, results, credentials or chat
// contents to GitHub. The caller retains the bundle, not a live grant.
module.exports=async function start({tools,store,load,revision,checkout,transfer,cache='kuranoe-objects',slot='K',deferFinalHead=false}){
 store(slot,null);
 const repo='nita-kengo/kuranoe-templates';
 const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
 const path=x=>{if(typeof x!=='string'||!/^[-a-zA-Z0-9_./]+$/.test(x)||x.startsWith('-')||x.split('/').includes('..'))throw Error('invalid host path');return x};
 const gh=async(op,args)=>{
  const r=await tools['mcp__codex_apps__github_'+op](args);
  if(!r||r.isError)throw Error('repository unavailable');
  return r.structuredContent??JSON.parse(r.content[0].text);
 };
 const head=async()=> (await gh('fetch_commit',{repo_full_name:repo,commit_sha:'main'})).commit.sha;
 const run=async(cmd,max_output_tokens=34000)=>{
  let r=await tools.exec_command({cmd,max_output_tokens}),out=r.output;
  while(r.session_id!=null&&r.exit_code==null){
   r=await tools.write_stdin({session_id:r.session_id,chars:'',max_output_tokens});out+=r.output;
  }
  if(r.exit_code!==0)throw Error('local verification failed');
  return out.trim();
 };
 const ref=await head();
 if(!sha(ref)||ref!==revision)throw Error('refresh main');
 let dir,fetched=0;
 // Only the public HTTPS origin is eligible. Other transports stay on
 // the verified connector. Never ask for credentials or echo Git errors.
 if(checkout){
  const d=path(checkout),git='git -C '+d;
  let remote;
  try{remote=await run(git+' remote get-url origin 2>/dev/null')}catch{}
  const url='https://github.com/'+repo;
  if(remote===url||remote===url+'.git'){
   const result=await run([
    'set +x; export LC_ALL=C GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false',
    'unset GIT_SSL_NO_VERIFY GIT_TRACE GIT_TRACE_CURL GIT_CURL_VERBOSE',
    'if [ -n "${SSL_CERT_FILE:-}" ] && [ -f "$SSL_CERT_FILE" ] && [ -r "$SSL_CERT_FILE" ]; then export GIT_SSL_CAINFO="$SSL_CERT_FILE"; fi',
    'if err=$('+git+' -c credential.helper= -c http.extraHeader= -c http.sslVerify=true -c http.followRedirects=false fetch -q --no-tags --no-recurse-submodules origin +refs/heads/main:refs/remotes/origin/main 2>&1); then',
    '  '+git+' rev-parse FETCH_HEAD refs/remotes/origin/main',
    'else case "$err" in *uthentication*|*uthorization*|*Username*|*Password*|*401*|*403*|*"Permission denied"*) echo auth;; *) echo unavailable;; esac; fi'
   ].join('\n'));
   if(result==='auth')throw Error('Git authentication required; stopped');
   if(result!=='unavailable'){
    if(result!==ref+'\n'+ref)throw Error('refresh main');
    dir=d;
   }
  }
 }
 // Cold hosts receive one archive. There is no loop fetching source,
 // no source reconstruction, and no credentials in a Git remote.
 if(!dir){
  dir=path(cache);
  const git='git -C '+dir;
  const usable=async()=>await run('if '+git+' cat-file -e '+ref+'^{commit} 2>/dev/null && '+
   git+' ls-tree -r '+ref+' tools COMMON-DEVELOPMENT.md | cut -f1 | cut -d" " -f3 | '+
   git+' cat-file --batch-check | grep -q " missing$"; then echo no; elif '+git+' cat-file -e '+ref+
   ':tools/turn-bundle.py 2>/dev/null; then echo yes; else echo no; fi')==='yes';
  if(!await usable()){
   const artifact=await verifiedArtifact(gh,repo,ref);
   const {file_uri:file}=await gh('download_workflow_artifact',{repo_full_name:repo,artifact_id:artifact.id});
   if(!file?.file_id||!file.download_url)throw Error('archive unavailable');
   // The host can supply a native, file-only transfer in a restricted network.
   const local=transfer?await transfer(file,artifact.digest):undefined;
   const script=`import hashlib,json,os,pathlib,subprocess,sys,tempfile,urllib.request,zipfile,shutil
x=json.load(sys.stdin)
with tempfile.TemporaryDirectory() as d:
 z=pathlib.Path(d)/'runtime.zip'
 if x.get('path'):
  shutil.copyfile(x['path'],z)
 else:
  if not x['url'].startswith('https://'): raise ValueError('native file transfer required')
  try:
   with urllib.request.urlopen(x['url'],timeout=60) as src,z.open('xb') as dest: shutil.copyfileobj(src,dest)
  except Exception: raise SystemExit('artifact transfer unavailable')
 if hashlib.sha256(z.read_bytes()).hexdigest()!=x['digest']:raise ValueError('archive mismatch')
 with zipfile.ZipFile(z) as archive:
  if archive.namelist()!=['kuranoe.pack'] or archive.getinfo('kuranoe.pack').file_size>67108864: raise ValueError('invalid pack')
  with archive.open('kuranoe.pack') as src,open(d+'/data.pack','xb') as dst:shutil.copyfileobj(src,dst)
 repo=pathlib.Path(x['dir'])
 repo.mkdir(parents=True,mode=0o700,exist_ok=True)
 def git(*args,**opts):return subprocess.check_output(['git','-C',repo,*args],**opts)
 if not (repo/'.git').is_dir():git('init','-q')
 with open(d+'/data.pack','rb') as stream:git('index-pack','--stdin',stdin=stream)
 if git('rev-parse',x['ref']+'^{commit}').decode().strip()!=x['ref']:raise ValueError('commit mismatch')
`;
   await run("python3 -I -c '"+script.replace(/'/g,"'\\''")+"' <<'REQUEST'\n"+
    JSON.stringify({dir,ref,url:local?null:file.download_url,path:local,digest:artifact.digest.slice(7)})+'\nREQUEST');
   if(!await usable())throw Error('missing program files');
   fetched=1;
  }
  await run(git+' update-ref refs/remotes/origin/main '+ref+' && printf "%s\\n" '+ref+' > '+dir+'/.git/FETCH_HEAD');
 }
 const git='git -C '+dir;
 const activate=git+' show '+ref+':tools/turn-bundle.py | python3 -I - '+dir+' '+ref+' '+dir+'/.git/verified-runtime sync';
 // Keep the verification order, but return the manifest and entry in one trip.
 const output=await run('set -o pipefail; '+activate+' && test "$('+git+' rev-parse FETCH_HEAD)" = '+ref+
  ' && '+git+' show '+ref+':tools/turn-bundle.py | python3 -I - '+dir+' online',65536);
 const split=output.indexOf('\n');
 if(split<0)throw Error('entry incomplete');
 const runtime=JSON.parse(output.slice(0,split)),bundle=output.slice(split+1);
 if(runtime.revision!==ref||!runtime.codeDir||!runtime.verified||runtime.procedure?.revision!==ref||
    runtime.procedure.minimumEntry!=='work-start-online-v1'||
    !['ledgerSha256','commonSha256','rulesSha256'].every(k=>/^[a-f0-9]{64}$/.test(runtime.procedure[k])))throw Error('activation failed');
 if(!bundle.startsWith('((module)=>')||!bundle.endsWith('})({})')||!bundle.includes(JSON.stringify(ref))||(!deferFinalHead&&await head()!==ref))
  throw Error('main changed or entry incomplete');
 store(slot,bundle);
 return {revision:ref,repo:dir,fetched,codeDir:runtime.codeDir,installed:runtime.installed,files:runtime.files,procedure:runtime.procedure};
};

// The requested SHA was independently read from main. A promoted push can
// deliberately have no package of its own. Check metadata before downloading
// one archive, and never retry a failed byte/pack check with another archive.
async function verifiedArtifact(gh,repo,ref){
 const q={repo_full_name:repo},name='kuranoe-runtime-'+ref;
 const positive=n=>Number.isSafeInteger(n)&&n>0;
 const raw=async path=>JSON.parse((await gh('fetch',{
  url:'https://api.github.com/repos/'+repo+'/actions/runs/'+path})).content);
 for(const event of ['push','workflow_dispatch']){
  const result=await gh('fetch_commit_workflow_runs',{...q,commit_sha:ref,event});
  const rows=result.workflow_runs??result.runs;
  const runs=[];
  for(const row of rows){
   if(!positive(row?.id)||row.workflow_id!==448755042||row.conclusion!=='success')continue;
   // Some connectors expose only a summary. Read missing provenance from
   // this run's official endpoint; don't invent it from the artifact name.
   const r=row.head_sha&&row.head_branch&&row.event&&row.repository?.id&&row.head_repository?.id?
    row:await raw(row.id);
   if(r.id!==row.id||r.workflow_id!==448755042||r.head_sha!==ref||r.event!==event||
      r.name!=='Ledger compatibility'||r.status!=='completed'||r.conclusion!=='success'||
      r.repository?.full_name!==repo||r.head_repository?.full_name!==repo||
      !positive(r.repository.id)||r.head_repository.id!==r.repository.id)continue;
   if(r.head_branch==='main'||event==='push'&&r.head_branch==='dev048-ledger-compat')runs.push(r);
  }
  runs.sort((a,b)=>Number(b.head_branch==='main')-Number(a.head_branch==='main')||b.id-a.id);
  for(const r of runs){
   let {artifacts}=await gh('fetch_workflow_run_artifacts',{...q,run_id:r.id,name});
   if(!artifacts.length)continue;
   if(artifacts.some(a=>!a.digest||!a.workflow_run?.id||!a.workflow_run?.head_branch||
      !a.workflow_run?.head_sha||!a.workflow_run?.repository_id||!a.workflow_run?.head_repository_id||a.expired===undefined))
    artifacts=(await raw(r.id+'/artifacts')).artifacts;
   const matches=artifacts.filter(a=>a.name===name);
   if(matches.length!==1)continue;
   const a=matches[0],w=a.workflow_run;
   if(!positive(a.id)||a.expired!==false||!/^sha256:[a-f0-9]{64}$/.test(a.digest)||
      a.expires_at!==undefined&&!(Date.parse(a.expires_at)>Date.now())||
      w?.id!==r.id||w.head_sha!==ref||w.head_branch!==r.head_branch||
      w.repository_id!==r.repository.id||w.head_repository_id!==r.head_repository.id)continue;
   return a;
  }
 }
 throw Error('no verified package; regenerate Ledger compatibility on main');
}

// For an already registered, personally designated chat only. Never infer
// a designation or a chat URL from a title, command, registration or cache.
// The existing appointment, succession and scheduled paths remain separate.
const start=module.exports;
// Advisory role recovery before bootstrap. No I/O, owner, binding, permission
// or ledger action can be derived here. Only the actual conversation history
// and the existing read-only role check can supply the observations.
start.rolePreflight=function rolePreflight(input,options={}){
 options=options??{};
 const o=options.origin??{}, obs=options.roleObservation??{};
 const result=(status,reason,code,text,canAsk=false)=>({status,reason,executed:false,
  canAskRole:canAsk,workGuard:{action:'review',readOnly:true,advisory:true,cues:[{code,text}]}});
 if(o.kind&&o.kind!=='manual'||o.automatic||o.generated||o.stopped||o.revoked||o.test||
    o.appointment||o.succession!==undefined||o.acting||options.handover||options.quoted||
    options.inEnvelope||options.stop||options.readOnly||
    options.awaitingNumber&&typeof input==='string'&&/^[一二１２12]。?$/u.test(input.trim()))
  return {status:'unassigned',executed:false,canAskRole:false};
 if(obs.history==='new'){
  if(obs.recovery&&obs.recovery!=='not_attempted')return result('history_required','conflicting_observation','role_history_unchecked',
   '新規と復元試行の観測が矛盾。現行会話の履歴だけを再確認。');
  return {status:'unassigned',executed:false,canAskRole:false};
 }
 // Short forms are hints to review the current chat, never command routing.
 // A genuine new consultation or a quotation must not launch role lookup.
 const short=typeof input==='string'&&
  /^(?:次|次の1件|次の一件|次の送り状|次に進みましょう|2|２|二|一覧|一|1|１|順次進行、?|コマンド|--help|--\?)[。]?(?:[ \t　]*\/\/[^\r\n\u2028\u2029]*)?$/u.test(input.trim());
 if(obs.history!=='existing'){
  if(short||obs.history==='inconclusive')
   return result('history_required','history_not_confirmed','role_history_unchecked',
    '担当未確認。質問・終了より先にこの会話の過去の本人指定と名乗りを確認。単独合図で着任せず、新規相談なら登録照会を起動しない。');
  return {status:'unassigned',executed:false,canAskRole:false};
 }
 if(obs.recovery==='role_only')
  return result('recovery_required','role_only_no_write_authority','role_authority_unchecked',
   '担当のみ照合済み。現行会話・本人指定・固定IDと権限を別に確認して通常入口へ。');
 if(obs.recovery==='unresolved'||obs.recovery==='conflict')
  return result('role_unresolved','recovery_attempted','role_evidence_gap',
   '読取復元を試行済み。未確認・矛盾の不足点だけを確認し、推測で名乗らない。',true);
 return result('recovery_required','recovery_not_attempted','role_recovery_unchecked',
  '既存スレ。role current、初回控え、現行会話、最新組織図・索引を読取照合してから担当質問または終了を判断。');
};
start.begin=async function begin(host,input,options={}){
 const opt=JSON.parse(JSON.stringify(options));
 // Keep only the live scope probe outside JSON. Never serialize the
 // callback or reuse it after a change during bootstrap.
 if(typeof options?.work?.current==='function'&&opt?.work){
  const current=options.work.current;
  try{
   const initial=current();
   opt.work.current=()=>initial===current()?initial:null;
  }catch{opt.work.stop=true}
 }
 const {binding:b,origin:o,privateDir,stamp}=opt??{};
 const present=s=>typeof s==='string'&&s.trim()!==''&&s.trim()===s&&!/[\x00-\x1f]/.test(s);
 if(!present(o?.designatedOwner))return start.rolePreflight(input,opt);
 const ids=[b?.ownerId,b?.pins?.idx,b?.pins?.org];
 const direct=/^https:\/\/chatgpt\.com\/c\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
 if(o.kind!=='manual'||o.designatedOwner!==b?.who||!present(o.conversationUrl)||!direct.test(o.conversationUrl)||o.conversationUrl!==b.url||
    o.stopped||o.revoked||o.test||o.acting||o.appointment||o.succession!==undefined||opt.handover||
    b.pending||b.titleHint||b.confirmedUrl!==undefined&&b.confirmedUrl!==b.url||
    !ids.every(present)||new Set(ids).size!==3||!present(privateDir)||!privateDir.startsWith('/')||
    typeof input!=='string'||typeof stamp!=='string'||!/^[a-f0-9]{64}$/.test(stamp))
  return {status:'stopped',reason:'registration'};
 const {tools,store,load,slot='K'}=host;
 // Capture only the bytes just verified by this invocation. Never evaluate
 // a previously stored entry. Publish the reconnect slot after startup.
 let entry;
 store(slot,null);
 const ready=await start({...host,deferFinalHead:true,store:(key,value)=>{if(key===slot)entry=value}});
 if(!entry)throw Error('missing verified entry');
 const k=Function('tools','store','load','return '+entry)(tools,store,load);
 const runtime=await k.use('runtime');
 if(runtime?.ok!==true)throw Error('runtime unavailable');
 const prior=load('kuranoe.turn');
 const view=await k.begin(input,{...opt,startupReceipt:true});
 if(view.status==='stopped'&&view.detail==='正式mainの再取得が必要')throw Error('main changed');
 store(slot,entry);
 const key='kuranoe.procedure.'+b.ownerId+'.'+b.url;
 if(view.status==='checked'&&JSON.stringify(load(key))!==JSON.stringify(ready.procedure))store(key,ready.procedure);
 const startup=k.startupCheck(view.startup?.token);
 if(startup.status==='checked'&&prior?.startup&&prior.closed===false&&
    prior.options?.binding?.ownerId===b.ownerId&&prior.options?.binding?.url===b.url&&
    !prior.blocked&&!prior.writing){
  view.startupReminder={action:'review',advisory:true,code:'previous_end_unconfirmed',
   text:'前回の終了確認が未確認。確定済み操作を繰り返さず、今回の回答前に終了確認。'};
 }
 return {ready,runtime,k,view,startup};
};
