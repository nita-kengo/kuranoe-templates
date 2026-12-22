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
  let cloud,source,checkCloud;
  if(q.cloud!==undefined)need(typeof q.cloud==='boolean');
  if(q.cloud){
   stage='cloud-policy';
   const repo=target.repo,head=target.head,id=artifact.id;
   need(/^nita-kengo\/[A-Za-z0-9_-]+$/.test(repo)&&/^[a-f0-9]{40}$/.test(head)&&
    [id,run].every(n=>Number.isSafeInteger(n)&&n>0));
   const refs=async()=>{
    const result={};
    for(const name of new Set([gateway,repo])){
     const m=await gh('get_repo',{repository_full_name:name});
     need(m.visibility==='private'&&m.archived===false&&m.default_branch==='main'&&m.repository_full_name===name);
     const revision=(await gh('fetch_commit',{repo_full_name:name,commit_sha:'main'})).commit.sha;
     need(/^[a-f0-9]{40}$/.test(revision));
     result[name]={id:Number(m.id),private:true,archived:m.archived,default_branch:m.default_branch,full_name:name,head:revision};
    }
    need(result[gateway].id===1481365195&&result[gateway].head===ref&&result[repo].id===a.repositoryId);
    return result;
   };
   const pins=await refs(),p=JSON.parse(policy)[a.package];
   need(p?.repo===repo&&p.id===a.repositoryId&&!p.hold&&!p.holdCodes?.includes(a.code)&&
    !p.retired?.includes(a.version)&&!p.retiredCodes?.includes(a.code)&&a.code>(p.deliveredThrough??0));
   checkCloud=async()=>need(JSON.stringify(await refs())===JSON.stringify(pins));
   const main=pins[repo].head;
   const branch='handoff/cloud-'+id+'-'+main.slice(0,12)+'-'+sha256.slice(0,16);
   const path='.github/workflows/approved-handoff.yml';
   const content=`name: Approved APK evidence
on:
  push:
    branches: ['${branch}']
    paths: ['${path}']
permissions:
  actions: read
  contents: read
jobs:
  evidence:
    runs-on: ubuntu-24.04
    timeout-minutes: 6
    steps:
      - name: Inspect signed artifact without checkout
        shell: bash
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          set -euo pipefail
          r='repos/${repo}'
          gh api "$r/actions/runs/${run}" | jq -e '.head_sha=="${head}" and .conclusion=="success"'
          gh api "$r/actions/artifacts/${id}" | jq -e '.workflow_run.id==${run} and .expired==false'
          gh api "$r/actions/artifacts/${id}/zip" > build.zip
          python3 - <<'PY'
          import zipfile,shutil
          with zipfile.ZipFile('build.zip') as z:
              e, = [x for x in z.infolist() if x.filename.lower().endswith('.apk')]
              if not 0 < e.file_size <= 1024**3: raise ValueError()
              with z.open(e) as src,open('app.apk','xb') as out: shutil.copyfileobj(src,out)
          PY
          echo '${sha256}  app.apk' | sha256sum -c -
          sdk=$(find "$ANDROID_HOME/build-tools" -maxdepth 1 -type d -name '[0-9]*' | sort -V | tail -1)
          "$sdk/apksigner" verify --print-certs app.apk > proof
          "$sdk/aapt" dump badging app.apk > badging
          head -1 badging > package
          gh api "$r/git/commits/${head}" --jq '[.sha,.tree.sha]' > tree
          gh api "$r/compare/${head}...${main}?per_page=1" --jq '[.status,.base_commit.sha,.merge_base_commit.sha]' > ancestry
          gh api "$r/git/ref/heads/main" --jq .object.sha > headsha
          sha256sum app.apk | cut -d' ' -f1 > digest
          for i in proof package tree ancestry headsha digest; do echo "EVIDENCE-$i=$(base64 -w0 "$i")"; done
`;
   stage='cloud-workflow';
   const found=await gh('search_branches',{owner:'nita-kengo',repo_name:repo.split('/')[1],query:branch});
   const base={repository_full_name:repo};
   need(!found.cursor||found.branches.some(b=>b.branch===branch));
   if(!found.branches.some(b=>b.branch===branch)){
    await allow('cloud-workflow');await checkCloud();
    need((await gh('create_branch',{...base,branch_name:branch,sha:main})).branch===branch);
   }
   const query={repo_full_name:repo};
   let revision=(await gh('fetch_commit',{...query,commit_sha:branch})).commit.sha;
   if(revision===main){
    await allow('cloud-workflow');await checkCloud();
    revision=(await gh('create_file',{...base,branch,path,content,message:'Inspect approved artifact '+id})).commit_sha;
   }
   need(/^[a-f0-9]{40}$/.test(revision)&&(await gh('fetch_file',{...base,ref:revision,path})).content===content);
   stage='cloud-evidence';
   const cmp=await gh('compare_commits',{...query,base:main,head:revision});
   need(cmp.files?.length===1&&cmp.files[0].filename===path&&cmp.files[0].status==='added');
   const runs=(await gh('fetch_commit_workflow_runs',{...query,commit_sha:revision,event:'push'})).workflow_runs
    .filter(x=>x.name==='Approved APK evidence');
   if(!runs.length||runs.length===1&&runs[0].status!=='completed')return {status:'pending',stage,revision};
   need(runs.length===1&&runs[0].conclusion==='success');
   const jobs=(await gh('fetch_workflow_run_jobs',{...query,run_id:runs[0].id})).jobs;
   need(jobs.length===1&&jobs[0].name==='evidence'&&jobs[0].conclusion==='success');
   const log=(await gh('fetch_workflow_job_logs',{...query,job_id:jobs[0].id})).content;
   const ev={};
   for(const [,key,value] of log.matchAll(/^\S+ EVIDENCE-(\w+)=([A-Za-z0-9+/]+=*)\r?$/gm)){
    need(!Object.hasOwn(ev,key)&&value.length<=16384);ev[key]=value;
   }
   need(Object.keys(ev).length===6);
   cloud={pins,ev,raw:await read('approved/'+sha256+'-'+route+'.json')};
   source=[];
   if(a.schema===1){
    const inputs=Object.values(a.inputs);need(inputs.length===6);
    for(const {path} of inputs){
     need(typeof path==='string'&&path.split('/').every(s=>s&&s!=='.'&&s!=='..'));
     const data=(await gh('fetch_file',{...base,ref:head,path})).content;
     need(typeof data==='string');source.push(data);
    }
   }
  }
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
  for(const [i,data] of (source??[]).entries()){
   const dst=quote(dir+'/input-'+i);
   for(const chunk of data.match(/[\s\S]{1,12000}/gu)??[])await shell('printf %s '+quote(chunk)+' >> '+dst);
  }
  const input={dir,name,cloud,approval:a,url:file.download_url,metadata:{size:f.size_in_bytes,digest:f.digest},
    'source_gate.py':gate,'release_policy.json':policy};
  need(await shell('python3 -I -c '+quote(worker)+" <<'APK_INPUT'\n"+JSON.stringify(input)+"\nAPK_INPUT")==='verified');
  stage='authorization';await allow('save');if(checkCloud)await checkCloud();need(await current()===ref&&live());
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
