import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,execSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,copyFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import start from './work-start.cjs';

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
  mcp__codex_apps__github_fetch_commit_workflow_runs:async()=>({structuredContent:{workflow_runs:[{
   id:1,workflow_id:448755042,head_sha:revision,head_branch:'main',name:'Ledger compatibility',status:'completed',conclusion:'success'}]}}),
  mcp__codex_apps__github_fetch_workflow_run_artifacts:async({name})=>({structuredContent:{artifacts:[{
   id:7,name,expired:false,digest:mixed?'sha256:'+'0'.repeat(64):digest,workflow_run:{head_sha:revision}}]}}),
  mcp__codex_apps__github_download_workflow_artifact:async()=>({structuredContent:{file_uri:{file_id:'fixture',download_url:'host:fixture'}}})
 };
 const transfer=async()=>artifact;
 const run=()=>start({tools,store,load,revision,cache,transfer});
 const first=await run();assert.equal(first.fetched,1);assert(first.installed);
 const warm=await run();assert.equal(warm.fetched,0);assert(!warm.installed);assert.equal(warm.codeDir,first.codeDir);
 writeFileSync(join(first.codeDir,'chat-post.cjs'),'corrupt');
 const repair=await run();assert.equal(repair.fetched,0);assert(repair.installed);
 assert.notEqual(repair.codeDir,first.codeDir);
 assert.equal(readFileSync(join(repair.codeDir,'chat-post.cjs'),'utf8'),readFileSync(join(dir,'tools/chat-post.cjs'),'utf8'));
 console.log('program-sync',JSON.stringify({files:first.files,first:first.fetched,repeat:warm.fetched,repair:repair.fetched}));
 const k=Function('tools','store','load','return '+load('K'))(tools,store,load);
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
  assert.equal(packages,result===null||result==='unavailable'?1:0);
 }
});
