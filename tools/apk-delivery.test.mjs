import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,execSync} from 'node:child_process';
import {mkdtempSync,rmSync,mkdirSync,copyFileSync} from 'node:fs';
import entry from './turn-call.cjs';

test('APK delivery checks the approval, scope and saved bytes and never retries an uncertain save',async t=>{
 const repo=mkdtempSync('/tmp/hand-');
 t.after(()=>rmSync(repo,{recursive:true,force:true}));
 const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8'}).trim();
 git('init','-q');mkdirSync(repo+'/tools/development',{recursive:true});
 for(const ext of ['cjs','py']){
  const p='tools/development/apk-delivery.'+ext;
  copyFileSync(import.meta.dirname+'/../'+p,repo+'/'+p);
 }
 git('add','.');git('-c','user.name=test','-c','user.email=test@example.org','commit','-qm','mock');
 const revision=git('rev-parse','HEAD'),sha256='b'.repeat(64),head='c'.repeat(40);
 const target={repo:'nita-kengo/test',head,event:'push',workflow:5},app='確認',name=app+'-1.0.apk';
 const data=new Map([['kuranoe.turn',{revision,options:{privateDir:repo,binding:{ownerId:'test'},origin:{kind:'manual'}},view:{status:'checked'}}]]);
 const approval={repository:target.repo,commit:head,route:'direct',apkSha256:sha256,version:'1.0'};
 let count=0,same=true,fail=false,gate=true;
 const ok=structuredContent=>({structuredContent});
 const tools={
  exec_command:async({cmd})=>{
   if(cmd.startsWith('python3 -I - '))return {exit_code:0,output:execSync(cmd,{encoding:'utf8'})};
   if(cmd.startsWith('python3 -I -c'))return {exit_code:gate?0:1,output:'verified'};
   return {exit_code:0,output:cmd.startsWith('mktemp')?repo+'/apk-00000001':cmd.startsWith('sha256sum')&&same?sha256:''};
  },
  mcp__codex_apps__github_fetch_commit_workflow_runs:async()=>ok({workflow_runs:[{id:7,workflow_id:5,status:'completed',conclusion:'success'}]}),
  mcp__codex_apps__github_fetch_workflow_run_jobs:async()=>ok({jobs:[{id:1,status:'completed',conclusion:'success'}]}),
  mcp__codex_apps__github_fetch_workflow_run_artifacts:async()=>ok({artifacts:[{id:2,name:'build',size_in_bytes:23,
   expired:false,workflow_run:{id:7,head_sha:head},digest:'sha256:'+sha256}]}),
  mcp__codex_apps__github_fetch_commit:async()=>ok({commit:{sha:head}}),
  mcp__codex_apps__github_fetch_file:async()=>ok({content:JSON.stringify(approval)}),
  mcp__codex_apps__github_download_workflow_artifact:async()=>ok({file_uri:{download_url:'https://secret'}}),
  mcp__codex_apps__library_create_library_file:async({file})=>{
   count++;assert.equal(file,repo+'/apk-00000001/'+name);if(fail)throw Error('secret');
   return ok({results:[{library_file_id:'libfile_test'}]});
  },
  mcp__codex_apps__library_prepare_materialize:async({destination})=>ok({transfers:[{library_file_id:'libfile_test',file_name:name,
   workspace_path:destination.directory+'/'+name}]})
 };
 const k=entry({repo,revision,tools,load:x=>data.get(x),store:(x,v)=>data.set(x,v)});
 const call=(deliveryId,permit=async()=>true)=>k.apk({target,app,sha256,route:'direct',artifactName:'build',deliveryId},permit);
 const a=await call('first');
 assert.equal(a.status,'saved',JSON.stringify(a));assert.ok(a.link.includes('file_id=libfile_test&account_id=personal'));
 assert.equal((await call('first')).status,'unconfirmed');
 assert.equal((await call('second',async stage=>stage==='start')).stage,'authorization');
 gate=false;assert.equal((await call('second')).stage,'handoff');gate=true;
 approval.commit=revision;assert.equal((await call('second')).stage,'approval');approval.commit=head;
 assert.equal(count,1);same=false;
 const b=await call('second');assert.equal(b.stage,'readback');assert.equal(b.link,undefined);
 fail=true;assert.equal((await call('third')).stage,'save');await call('third');assert.equal(count,3);
 // A read-only, per-artifact workflow is created once and is reusable on resume.
 const gw='nita-kengo/Kuranoe-Gateway';
 const path='.github/workflows/approved-handoff.yml';
 let branch,content,changed=false,finished=false,creates=0;
 const cloudHead='d'.repeat(40);
 Object.assign(approval,{repositoryId:123,package:'example.test',code:1,schema:2});
 const cloudCall=permit=>k.apk({target,app,sha256,route:'direct',cloud:true,artifactName:'build',deliveryId:'cloud'},permit);
 Object.assign(tools,{
  mcp__codex_apps__github_get_repo:async({repository_full_name:r})=>ok({id:r===gw?1481365195:123,repository_full_name:r,
    visibility:'private',archived:false,default_branch:'main'}),
  mcp__codex_apps__github_fetch_file:async({path:p})=>ok({content:p===path?content+(changed?'x':''):
    p.endsWith('/release_policy.json')?JSON.stringify({'example.test':{id:123,repo:target.repo}}):JSON.stringify(approval)}),
  mcp__codex_apps__github_search_branches:async()=>ok({branches:branch?[{branch}]:[]}),
  mcp__codex_apps__github_create_branch:async a=>{creates++;branch=a.branch_name;return ok({branch})},
  mcp__codex_apps__github_create_file:async a=>{content=a.content;return ok({commit_sha:cloudHead})},
  mcp__codex_apps__github_compare_commits:async()=>ok({files:[{filename:path,status:'added'}]}),
  mcp__codex_apps__github_fetch_commit:async({commit_sha})=>ok({commit:{sha:content&&commit_sha===branch?cloudHead:head}}),
  mcp__codex_apps__github_fetch_commit_workflow_runs:async({commit_sha})=>ok({workflow_runs:commit_sha===cloudHead?
    [{id:8,name:'Approved APK evidence',status:finished?'completed':'in_progress',conclusion:'success'}]:
    [{id:7,workflow_id:5,status:'completed',conclusion:'success'}]}),
  mcp__codex_apps__github_fetch_workflow_run_jobs:async()=>ok({jobs:[{name:'evidence',id:1,status:'completed',conclusion:'success'}]}),
  mcp__codex_apps__github_fetch_workflow_job_logs:async()=>ok({content:'incomplete'})
 });
 fail=false;
 assert.equal((await cloudCall(phase=>phase==='start')).stage,'cloud-workflow');
 assert.equal(creates,0);
 assert.equal((await cloudCall(()=>true)).status,'pending');
 assert.match(content,/actions: read/);assert.doesNotMatch(content,/actions\/checkout|secrets\./);
 changed=true;assert.equal((await cloudCall(()=>true)).stage,'cloud-workflow');
 changed=false;finished=true;
 assert.equal((await cloudCall(()=>true)).stage,'cloud-evidence');
 assert.equal(creates,1);assert.equal(count,3);
 data.get('kuranoe.turn').closed=true;assert.equal((await call('fourth')).stage,'session');
});

test('APK ZIP extraction accepts exactly one matching regular APK and verifies the Gateway output',()=>{
 const result=execFileSync('python3',['-I','-c',`import io,runpy,sys,tempfile,zipfile
from pathlib import Path
from unittest.mock import patch
w=runpy.run_path(sys.argv[1])
def archive(names):
 buf=io.BytesIO()
 with zipfile.ZipFile(buf,'w') as z:
  for name in names: z.writestr(name,b'fixture')
 return buf.getvalue()
class Response(io.BytesIO):
 def geturl(self):return 'https://fixture.invalid/'
for mode in ['ok','missing','multi','traversal','wrong-hash','wrong-zip','changed-output']:
 with tempfile.TemporaryDirectory() as folder:
  d=Path(folder)
  payload=archive({'missing':['log'],'multi':['a.apk','b.apk'],'traversal':['../a.apk']}.get(mode,['build/app.apk','notes']))
  import hashlib
  sha=hashlib.sha256(b'fixture').hexdigest()
  args=dict(dir=folder,url='https://fixture.invalid/',name='app-1.apk',
   metadata=dict(size=len(payload),digest='sha256:'+hashlib.sha256(payload).hexdigest()),
   approval=dict(apkSha256=sha,package='test.app',channel='dev',certificateSha256=sha,route='validation',commit='b'*40))
  args['source_gate.py']="import sys,pathlib;pathlib.Path(sys.argv[-1]).write_bytes("+repr(b'changed' if mode=='changed-output' else b'fixture')+");print('VERIFIED "+'b'*40+" "+sha+"')"
  args['release_policy.json']='{}'
  if mode=='wrong-hash':args['approval']['apkSha256']='a'*64
  if mode=='wrong-zip':args['metadata']['digest']='sha256:'+'a'*64
  with patch('urllib.request.urlopen',return_value=Response(payload)):
   try:w['prepare'](args)
   except ValueError:assert mode!='ok',mode
   else:assert mode=='ok',mode
print('ok')`,import.meta.dirname+'/development/apk-delivery.py'],{encoding:'utf8'});
 assert.equal(result.trim(),'ok');
});
