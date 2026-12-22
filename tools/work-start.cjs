// Host-owned bootstrap. Only the official project and its current main may
// supply programs. Never forward packet text, results, credentials or chat
// contents to GitHub. The caller retains the bundle, not a live grant.
module.exports=async function start({tools,store,load,revision,checkout,transfer,cache='kuranoe-objects',slot='K'}){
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
   const q={repo_full_name:repo},name='kuranoe-runtime-'+ref;
   const result=await gh('fetch_commit_workflow_runs',{...q,commit_sha:ref,event:'push'});
   const getRun=async id=>JSON.parse((await gh('fetch',{url:'https://api.github.com/repos/'+repo+'/actions/runs/'+id})).content);
   const results=(result.workflow_runs??result.runs).filter(r=>r.workflow_id===448755042&&Number.isSafeInteger(r.id)&&r.conclusion==='success');
   const full=await Promise.all(results.map(r=>r.head_sha&&r.head_branch?r:getRun(r.id)));
   const runs=full.filter(r=>r.workflow_id===448755042&&r.head_sha===ref&&
     r.name==='Ledger compatibility'&&r.status==='completed'&&r.conclusion==='success'&&
     ['main','dev048-ledger-compat'].includes(r.head_branch));
   const workflow=runs.find(r=>r.head_branch==='main')??runs[0];
   if(!workflow)throw Error('no verified package');
   let {artifacts}=await gh('fetch_workflow_run_artifacts',{...q,run_id:workflow.id,name});
   if(!artifacts.length||!artifacts[0].digest||!artifacts[0].workflow_run)
    artifacts=JSON.parse((await gh('fetch',{url:'https://api.github.com/repos/'+repo+'/actions/runs/'+workflow.id+'/artifacts'})).content).artifacts;
   const a=artifacts.filter(a=>a.name===name&&!a.expired&&a.workflow_run?.head_sha===ref);
   if(a.length!==1||!/^sha256:[a-f0-9]{64}$/.test(a[0].digest))throw Error('unverified artifact');
   const {file_uri:file}=await gh('download_workflow_artifact',{...q,artifact_id:a[0].id});
   if(!file?.file_id||!file.download_url)throw Error('archive unavailable');
   // The host can supply a native, file-only transfer in a restricted network.
   const local=transfer?await transfer(file,a[0].digest):undefined;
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
    JSON.stringify({dir,ref,url:local?null:file.download_url,path:local,digest:a[0].digest.slice(7)})+'\nREQUEST');
   if(!await usable())throw Error('missing program files');
   fetched=1;
  }
  await run(git+' update-ref refs/remotes/origin/main '+ref+' && printf "%s\\n" '+ref+' > '+dir+'/.git/FETCH_HEAD');
 }
 const git='git -C '+dir;
 const activate=git+' show '+ref+':tools/turn-bundle.py | python3 -I - '+dir+' '+ref+' '+dir+'/.git/verified-runtime sync';
 // Keep the verification order, but return the manifest and entry in one trip.
 const output=await run('set -o pipefail; '+activate+' && test "$('+git+' rev-parse FETCH_HEAD)" = '+ref+
  ' && '+git+' show '+ref+':tools/turn-bundle.py | python3 -I - '+dir,65536);
 const split=output.indexOf('\n');
 if(split<0)throw Error('entry incomplete');
 const runtime=JSON.parse(output.slice(0,split)),bundle=output.slice(split+1);
 if(runtime.revision!==ref||!runtime.codeDir||!runtime.verified)throw Error('activation failed');
 if(!bundle.startsWith('((module)=>')||!bundle.endsWith('})({})')||!bundle.includes(JSON.stringify(ref))||await head()!==ref)
  throw Error('main changed or entry incomplete');
 store(slot,bundle);
 return {revision:ref,repo:dir,fetched,codeDir:runtime.codeDir,installed:runtime.installed,files:runtime.files};
};

// For an already registered, personally designated chat only. Never infer
// a designation or a chat URL from a title, command, registration or cache.
// The existing appointment, succession and scheduled paths remain separate.
const start=module.exports;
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
 if(!present(o?.designatedOwner))return {status:'unassigned'};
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
 const ready=await start({...host,store:(key,value)=>{if(key===slot)entry=value}});
 if(!entry)throw Error('missing verified entry');
 const k=Function('tools','store','load','return '+entry)(tools,store,load);
 const runtime=await k.use('runtime');
 if(runtime?.ok!==true)throw Error('runtime unavailable');
 const view=await k.begin(input,opt);
 store(slot,entry);
 return {ready,runtime,k,view};
};
