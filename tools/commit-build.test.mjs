import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,mkdirSync,copyFileSync,writeFileSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import entry from './turn-call.cjs';

test('指定したソースだけを反映し、競合・不明時には再送せず、実際のpushのビルドを待つ',async t=>{
 const work=mkdtempSync(join(tmpdir(),'build-'));
 t.after(()=>rmSync(work,{recursive:true,force:true}));
 const git=(...args)=>execFileSync('git',['-C',work,...args],{encoding:'utf8'}).trim();
 git('init','-q','-b','main');mkdirSync(work+'/tools/development',{recursive:true});
 for(const ext of ['cjs','py'])copyFileSync(import.meta.dirname+'/development/commit-build.'+ext,work+'/tools/development/commit-build.'+ext);
 const write=(file,value)=>writeFileSync(work+'/'+file,value);
 write('Main.kt','old');write('Other.kt','clean');git('add','.');
 git('-c','user.name=test','-c','user.email=test@example.org','commit','-qm','mock');
 const base=git('rev-parse','HEAD'),head='a'.repeat(40),repo='nita-kengo/test',owner='test';
 const request={repo,repositoryId:13,branch:'main',checkout:work,paths:['Main.kt'],message:'Update',base,workflow:8};
 const state={revision:base,view:{status:'checked'},command:'other',options:{binding:{who:owner},origin:{kind:'manual'}}};
 const item={id:13,repo,status:'verified',who:owner,visibility:'private',branch:'main',pushPermission:true};
 const open=async()=>({inspect:async()=>({status:'checked',resume:{current:true,url:'registered'},repositories:{items:[item]}})});
 let current=base,writes=0,runs=0,mode='normal',tree;
 const ok=structuredContent=>({structuredContent});
 const tools={
  exec_command:async({cmd})=>{
   const r=spawnSync('/bin/bash',['-c',cmd],{encoding:'utf8'});
   return {exit_code:r.status,output:r.stdout};
  },
  mcp__codex_apps__github_fetch_commit:async()=>ok({commit:{sha:current}}),
  mcp__codex_apps__github_create_tree:async a=>{
   assert.equal(a.base_tree_sha,git('rev-parse',base+'^{tree}'));
   assert.deepEqual(a.tree_elements.map(e=>[e.path,e.content]),[['Main.kt','new'],['New.kt','added']]);
   return ok({sha:mode==='other-tree'?head:tree});
  },
  mcp__codex_apps__github_create_commit:async a=>{
   assert.equal(a.parent_sha,base);assert.equal(a.tree_sha,tree);return ok({sha:head});
  },
  mcp__codex_apps__github_update_ref:async a=>{
   writes++;assert.equal(a.force,false);assert.equal(a.expected_sha,base);assert.equal(a.sha,head);
   if(mode!=='conflict')current=head;
   if(mode!=='normal')throw Error('unknown');return ok({success:true});
  },
  mcp__codex_apps__github_fetch_commit_workflow_runs:async a=>{
   runs++;assert.equal(a.commit_sha,head);
   return ok({workflow_runs:[{id:10,workflow_id:8,status:'completed',conclusion:'success'}]});
  },
  mcp__codex_apps__github_fetch_workflow_run_jobs:async()=>ok({jobs:[{id:11,status:'completed',conclusion:'success'}]})
 };
 const k=entry({tools,repo:work,revision:base,load:()=>structuredClone(state),open});
 const start=(extra={},allow=true)=>k.commitBuild({...request,...extra},async(phase,q)=>{tree=q.tree;return allow||phase!=='push'});
 assert.equal((await start()).status,'unchanged');
 write('Main.kt','new');write('New.kt','added');write('Other.kt','private');git('add','Other.kt');
 const index=git('write-tree');request.paths.push('New.kt');
 symlinkSync('Other.kt',work+'/Link.kt');
 for(const p of ['Link.kt','../test.kt','.env','missing.kt','tools/../Main.kt'])assert.equal((await start({paths:[p]})).stage,'prepare');
 assert.equal((await start({repositoryId:14})).stage,'scope');
 assert.equal((await start({},false)).stage,'authorization');
 mode='other-tree';assert.equal((await start()).stage,'tree');assert.equal(writes,0);
 mode='conflict';assert.equal((await start()).stage,'push');assert.equal(writes,1);assert.equal(runs,0);
 mode='lost';const result=await start();assert.equal(result.status,'passed',JSON.stringify(result));
 assert.equal(result.head,head);assert.equal(writes,2);assert.equal(runs,1);
 assert.equal((await start()).stage,'base');assert.equal(writes,2);
 mode='normal';current=base;assert.equal((await start()).status,'passed');assert.equal(writes,3);
 assert.equal(git('write-tree'),index);
 state.closed=true;assert.equal((await start()).stage,'session');
});
