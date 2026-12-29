import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,execSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,copyFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import start from './work-start.cjs';

const repository={id:50,full_name:'nita-kengo/kuranoe-templates'};
const workflow=(id,head_sha,head_branch='main',event='push')=>({
 id,workflow_id:448755042,head_sha,head_branch,event,repository,head_repository:repository,
 name:'Ledger compatibility',status:'completed',conclusion:'success'
});
const archive=(r,digest='sha256:'+'1'.repeat(64))=>({
 id:r.id+6,name:'kuranoe-runtime-'+r.head_sha,expired:false,digest,
 expires_at:'2099-01-01T00:00:00Z',workflow_run:{id:r.id,head_sha:r.head_sha,head_branch:r.head_branch,
  repository_id:repository.id,head_repository_id:repository.id}
});

test('確定版の一括取得と再開。部分取得、改変、別版混在、一覧のページと名前呼出しを検査',async t=>{
 const base=mkdtempSync(join(tmpdir(),'programs-')),dir=join(base,'upstream'),cache=join(base,'objects');
 t.after(()=>rmSync(base,{recursive:true,force:true}));
 const git=(...a)=>execFileSync('git',['-C',dir,...a],{encoding:'utf8'}).trim();
 mkdirSync(join(dir,'tools'),{recursive:true});
 for(const n of ['turn-bundle.py','record-input.cjs','workbench-policy.cjs','workbench-engine.cjs','model-assist.cjs','turn.cjs','turn-call.cjs','handover-flow.cjs','chat-post.cjs','task-origin.cjs','directory-text.cjs','chat-step.cjs','program-pack.py','programs.py','turn-view.mjs','thread-inbox.mjs','ledger-host.cjs','project-policy.cjs','PROJECT-RULES.md','WORK-LEDGER.md']){
  copyFileSync(join(import.meta.dirname,n),join(dir,'tools',n));
 }
 copyFileSync(join(import.meta.dirname,'../COMMON-DEVELOPMENT.md'),join(dir,'COMMON-DEVELOPMENT.md'));
 git('init','-q','-b','main');git('add','.');
 git('-c','user.name=Fixture','-c','user.email=dev@example.invalid','commit','-qm','verified test');
 const revision=git('rev-parse','HEAD'),artifact=join(base,'runtime.zip');
 execFileSync('python3',['-I',join(dir,'tools/program-pack.py'),dir,revision,join(base,'kuranoe.pack')]);
 execFileSync('python3',['-m','zipfile','-c',artifact,join(base,'kuranoe.pack')]);
 const digest='sha256:'+execFileSync('sha256sum',[artifact],{encoding:'utf8'}).slice(0,64);
 const commit={sha:revision};
 const data=new Map(),store=(k,v)=>data.set(k,v),load=k=>data.get(k);
 let mixed=false;
 const tools={
  exec_command:async({cmd,max_output_tokens})=>{
   const output=execSync(cmd,{encoding:'utf8',shell:'/bin/bash',stdio:'pipe'});
   const fits=Buffer.byteLength(output)<=max_output_tokens*4;
   return {exit_code:0,output:fits?output:'Warning: truncated output'};
  },
  mcp__codex_apps__github_fetch_commit:async()=>({structuredContent:{commit}}),
  mcp__codex_apps__github_fetch_commit_workflow_runs:async()=>({structuredContent:{workflow_runs:[workflow(1,revision)]}}),
  mcp__codex_apps__github_fetch_workflow_run_artifacts:async()=>({structuredContent:{artifacts:[
   archive(workflow(1,revision),mixed?'sha256:'+'0'.repeat(64):digest)]}}),
  mcp__codex_apps__github_download_workflow_artifact:async()=>({structuredContent:{file_uri:{file_id:'fixture',download_url:'host:fixture'}}})
 };
 const transfer=async()=>artifact;
 const run=()=>start({tools,store,load,revision,cache,transfer});
 const first=await run();assert.equal(first.fetched,1);assert(first.installed);
 assert.equal(first.procedure.revision,revision);assert.equal(first.procedure.minimumEntry,'work-start-online-v1');
 const warm=await run();assert.equal(warm.fetched,0);assert(!warm.installed);assert.equal(warm.codeDir,first.codeDir);
 writeFileSync(join(first.codeDir,'chat-post.cjs'),'corrupt');
 const repair=await run();assert.equal(repair.fetched,0);assert(repair.installed);
 assert.notEqual(repair.codeDir,first.codeDir);
 assert.equal(readFileSync(join(repair.codeDir,'chat-post.cjs'),'utf8'),readFileSync(join(dir,'tools/chat-post.cjs'),'utf8'));
 console.log('program-sync',JSON.stringify({files:first.files,first:first.fetched,repeat:warm.fetched,repair:repair.fetched}));
 const k=Function('tools','store','load','return '+load('K'))(tools,store,load);
 commit.sha='0'.repeat(40);assert.equal((await k.record([])).status,'stopped');assert.equal((await k.begin('次',{})).status,'stopped');commit.sha=revision;
 assert.equal((await k.programs('chat-post')).total,1);
 assert.equal((await k.programs('',0,2)).next,2);
 assert.match(await k.use('policy',['着任']),/担当/);
 await assert.rejects(k.use('current',[],{}));await assert.rejects(k.use('shell',[]));
 assert.equal(typeof k.chat({}),'function');
 assert.equal(typeof k.postStep,'function');
 assert.equal((await k.postStep({permit:{authorized:true}})).status,'stopped');
 assert.equal(readFileSync(join(repair.codeDir,'chat-step.cjs'),'utf8'),readFileSync(join(dir,'tools/chat-step.cjs'),'utf8'));
 mixed=true;await assert.rejects(start({tools,store,load,revision,transfer,cache:cache+'2'}));
 await assert.rejects(start({tools,store,load,revision:'a'.repeat(40),cache}));
});

test('DEV-048/97 public bootstrap separates authentication, CA, transport and revision drift',async()=>{
 const revision='f'.repeat(40),url='https://github.com/nita-kengo/kuranoe-templates';
 for(const [remote,result,reason] of [[url,'auth',/authentication required/],[url,revision+'\n'+'0'.repeat(40),/refresh main/],
  [url+'.git','unavailable',/no verified package/],['https://example.invalid/private',null,/no verified package/],
  [url,revision+'\n'+revision,/entry incomplete/]]){
  let fetches=0,packages=0;
  const tools={
   mcp__codex_apps__github_fetch_commit:async()=>({structuredContent:{commit:{sha:revision}}}),
   mcp__codex_apps__github_fetch_commit_workflow_runs:async()=>{packages++;return {structuredContent:{workflow_runs:[]}}},
   exec_command:async({cmd})=>{
    let output='no';
    if(cmd.includes('remote get-url'))output=remote;
    if(cmd.includes('fetch -q')){
     fetches++;
     assert.match(cmd,/GIT_SSL_CAINFO="\$SSL_CERT_FILE"/);
     assert.match(cmd,/http.sslVerify=true/);
     assert.match(cmd,/credential.helper= /);
     assert.match(cmd,/GIT_TERMINAL_PROMPT=0/);
     assert.match(cmd,/rev-parse FETCH_HEAD refs\/remotes\/origin\/main/);
     output=result;
    }
    return {exit_code:0,output};
   }};
  await assert.rejects(start({tools,store:()=>{},revision,checkout:'templates'}),reason);
  assert.equal(fetches,result===null?0:1);
  assert.equal(packages,result===null||result==='unavailable'?2:0); // Push, then recovery dispatch.
 }
});

test('DEV-048/102 main first, exact candidate reuse and same-main recovery without duplicate transfers',async()=>{
 const revision='a'.repeat(40),main=workflow(1,revision),candidate=workflow(2,revision,'dev048-ledger-compat'),
  recovery=workflow(3,revision,'main','workflow_dispatch');
 async function probe({runs=[candidate,main],dispatch=[],packs={},summary=false}={}){
  const seen=[],ok=structuredContent=>({structuredContent});
  const tools={
   exec_command:async()=>({exit_code:0,output:'no'}),
   mcp__codex_apps__github_fetch_commit:async()=>ok({commit:{sha:revision}}),
   mcp__codex_apps__github_fetch_commit_workflow_runs:async({event,commit_sha})=>{
    assert.equal(commit_sha,revision);
    seen.push(event);
    const rows=event==='push'?runs:dispatch;
    return ok({workflow_runs:summary?rows.map(({id,workflow_id,conclusion})=>({id,workflow_id,conclusion})):rows});
   },
   mcp__codex_apps__github_fetch_workflow_run_artifacts:async({run_id,name})=>{
    assert.equal(name,'kuranoe-runtime-'+revision);
    seen.push(run_id);
    const rows=packs[run_id]??[];
    return ok({artifacts:summary?rows.map(({id,name})=>({id,name})):rows});
   },
   mcp__codex_apps__github_fetch:async({url})=>{
    const [,id,artifacts]=url.match(/\/runs\/(\d+)(\/artifacts)?$/);
    const result=artifacts?{artifacts:packs[id]}:[...runs,...dispatch].find(r=>r.id===Number(id));
    return ok({content:JSON.stringify(result)});
   },
   mcp__codex_apps__github_download_workflow_artifact:async({artifact_id})=>{
    seen.push('download '+artifact_id);
    // Stop here. Byte validation and real Git extraction use the local pack fixture.
    return ok({});
   }
  };
  await assert.rejects(start({tools,revision,store:()=>{}}),/archive unavailable|no verified package/);
  return seen;
 }
 const valid=[archive(candidate)];
 assert.deepEqual(await probe({packs:{1:[archive(main)],2:valid}}),['push',1,'download 7']);
 assert.deepEqual(await probe({packs:{2:valid},summary:true}),['push',1,2,'download 8']);
 for(const patch of [
  {expired:true},{expires_at:'2001-01-01T00:00:00Z'},{expires_at:'invalid'},{digest:'invalid'},
  {name:'wrong'},{workflow_run:valid[0].workflow_run},
  ...[{head_sha:'b'.repeat(40)},{head_branch:'other'},{repository_id:51},{head_repository_id:51}]
   .map(m=>({workflow_run:{...archive(main).workflow_run,...m}}))
 ]){
  assert.deepEqual(await probe({packs:{1:[{...archive(main),...patch}],2:valid}}),['push',1,2,'download 8']);
 }
 assert.deepEqual(await probe({packs:{1:[],2:[{...archive(candidate),expired:true}],3:[archive(recovery)]},
  dispatch:[recovery]}),['push',1,2,'workflow_dispatch',3,'download 9']);
 assert.deepEqual(await probe({runs:[candidate],packs:{2:[...valid,...valid]},dispatch:[{...recovery,head_branch:'dev048-ledger-compat'}]}),
  ['push',2,'workflow_dispatch']);
 for(const patch of [{head_repository:{...repository,full_name:'other/repo'}},{event:'pull_request'},
  {workflow_id:5},{head_sha:'b'.repeat(40)},{head_branch:'fork'},{status:'queued'},{conclusion:'failure'}]){
  assert.deepEqual(await probe({runs:[{...candidate,...patch}],packs:{2:valid}}),['push','workflow_dispatch']);
 }
});


test('DEV-049/28 missing role preflight distinguishes history, restore and genuine new chat without I/O',async()=>{
 const host=new Proxy({}, {get(){throw Error('unexpected host access')}});
 const pre=(input,roleObservation,other={})=>start.begin(host,input,{roleObservation,...other});
 for(const input of ['次','次。','次 // memo','２','一覧','コマンド','--?'])
  assert.equal((await pre(input,{})).status,'history_required');
 for(const input of ['新しい相談です','「次」','次について相談','12','次\n本文'])
  assert.equal((await pre(input,{})).status,'unassigned');
 assert.equal((await pre('次',{history:'new'})).status,'unassigned');
 for(const other of [{quoted:true},{inEnvelope:true},{stop:true},
  {origin:{kind:'scheduled'}},{origin:{appointment:true}},{origin:{test:true}}])
  assert.equal((await pre('次',{},other)).status,'unassigned');
 assert.equal((await pre('２',{}, {awaitingNumber:true})).status,'unassigned');
 assert.equal((await pre('次',{}, {awaitingNumber:true})).status,'history_required');
 assert.equal((await pre('次',{history:'new',recovery:'role_only'})).status,'history_required');
 const rejected=await pre('次',{history:'existing',recovery:'role_only'},{origin:{kind:'manual',designatedOwner:'別部署'},binding:{who:'開発統括'}});
 assert.equal(rejected.status,'stopped');
 const missing=await pre('次',{history:'existing'});
 assert.equal(missing.status,'recovery_required');assert.equal(missing.canAskRole,false);
 assert.equal(missing.workGuard.cues[0].code,'role_recovery_unchecked');
 const role=await pre('次',{history:'existing',recovery:'role_only',owner:'開発統括'});
 assert.equal(role.status,'recovery_required');assert.equal(role.canAskRole,false);
 assert.equal(role.reason,'role_only_no_write_authority');assert.equal(role.owner,undefined);
 for(const recovery of ['unresolved','conflict']){
  const r=await pre('次',{history:'existing',recovery});
  assert.equal(r.status,'role_unresolved');assert.equal(r.canAskRole,true);assert.equal(r.executed,false);
 }
 assert.equal((await pre('次',{history:'inconclusive'})).canAskRole,false);
});
