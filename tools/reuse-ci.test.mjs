import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import ci from './reuse-ci.cjs';

const head='a'.repeat(40),base='b'.repeat(40),repo='nita-kengo/kuranoe-templates';
const env={GITHUB_REPOSITORY:repo,GITHUB_EVENT_NAME:'push',GITHUB_REF:'refs/heads/main',
 BASE_SHA:base,HEAD_SHA:head,GH_TOKEN:'fixture'};
const branch='dev048-ledger-compat';
function data(){
 const repository={id:21,full_name:repo};
 const run={head_sha:head,head_branch:branch,event:'push',workflow_id:448755042,
  name:'Ledger compatibility',repository,head_repository:repository,status:'completed',conclusion:'success',id:11};
 const jobs=['22.12.0','22.x','24.x'].map(v=>({name:'isolated ('+v+')',conclusion:'success',run_id:11,head_sha:head,
   steps:[{name:'ledger-runtime.mjs from '+base,conclusion:'success'}]}));
 const pack={id:91,name:'kuranoe-runtime-'+head,expired:false,expires_at:'2099-01-01T00:00:00Z',
  digest:'sha256:'+'3'.repeat(64),workflow_run:{id:11,head_sha:head,head_branch:branch,repository_id:21,head_repository_id:21}};
 const response=[{total_count:1,workflow_runs:[run]},{total_count:3,jobs},{total_count:1,artifacts:[pack]}];
 const urls=[];
 const get=async url=>{
  const i=urls.push(url)-1;
  if(!response[i])throw Error('unavailable');
  return {ok:true,json:()=>response[i]};
 };
 return {urls,get,run,jobs,pack,response};
}
test('DEV-048/102: share exact promotion evidence and pack identity, fail closed for incomplete runs',async()=>{
 const d=data();
 assert.deepEqual(await ci.reuse(env,d.get),{tested:11,pack:91,calls:3});
 assert.match(d.urls[0],/workflows\/448755042\/runs\?branch=dev048-ledger-compat&event=push/);
 assert.match(d.urls[1],/runs\/11\/jobs\?/);
 assert.match(d.urls[2],new RegExp('runs/11/artifacts[?]name=kuranoe-runtime-'+head));
 for(const change of [d=>d.run.head_branch='main',d=>d.run.event='pull_request',d=>d.response[0].total_count++,
  d=>d.jobs[0].steps[0].name='ledger-runtime.mjs from '+head,d=>d.jobs[2].head_sha=base,
  d=>d.jobs.pop(),d=>d.jobs[1].run_id++,d=>d.jobs[1].conclusion='failure',d=>d.response.pop()&&d.response.pop()]){
  const t=data();change(t);
  const r=await ci.reuse(env,t.get);
  assert.equal(r.tested,undefined);assert.equal(r.pack,undefined);assert.ok(r.calls<=2);
 }
});
test('DEV-048/102: invalid artifacts require packaging without repeating passed compatibility tests',async()=>{
 for(const change of [d=>d.response.pop(),d=>d.response[2].total_count++,d=>d.response[2].artifacts.push(d.pack),
   d=>d.pack.expired=true,d=>d.pack.expires_at='2000-01-01T00:00:00Z',d=>d.pack.name+='x',d=>d.pack.digest='wrong',
   d=>d.pack.workflow_run.id++,d=>d.pack.workflow_run.head_sha=base,d=>d.pack.workflow_run.head_branch='main',
   d=>d.pack.workflow_run.repository_id++,d=>d.pack.workflow_run.head_repository_id++,d=>delete d.pack.workflow_run]){
  const t=data();change(t);
  assert.deepEqual(await ci.reuse(env,t.get),{tested:11,pack:undefined,calls:3});
 }
});
test('DEV-048/102: workflow checks every runtime on main and only skips tests on positive evidence',
 {skip:process.platform==='win32'},t=>{
 const source=readFileSync(new URL('../.github/workflows/ledger-check.yml',import.meta.url),'utf8');
 const script=source.split('- name: ledger-runtime.mjs from ')[1].split('run: |')[1].split('        env:')[0];
 const home=mkdtempSync(join(tmpdir(),'runtime-matrix-'));
 t.after(()=>rmSync(home,{recursive:true,force:true}));
 function bin(v){
  const dir=join(home,v);mkdirSync(dir);
  const exe=join(dir,'node');
  writeFileSync(exe,'#!/bin/bash\nif [[ "$1" == -p ]]; then echo '+v+'; exit 0; fi\necho "'+v+' $3"\n[[ "$FAIL" != "'+v+'" ]]\n',{mode:0o700});return exe;
 }
 const minimum=bin('22.12.0'),latest=bin('22.25.0'),current=bin('24.9.0');
 const check=opts=>spawnSync('bash',['-e','-c',script],{encoding:'utf8',env:{
  GITHUB_EVENT_NAME:'push',GITHUB_REF:env.GITHUB_REF,MIN_NODE:minimum,CURRENT_NODE:latest,
  MATRIX_NODE:'24.x',PATH:join(current,'..')+':'+process.env.PATH,...opts}});
 for(const TESTED of ['true','false','']){
  const r=check({TESTED});
  assert.equal(r.status,0,r.stderr);
  assert.equal(r.stdout.match(/tools\/ledger-runtime.mjs/g)?.length,3);
  assert.equal(r.stdout.match(/tools\/compat-check.mjs/g)?.length??0,TESTED==='true'?0:3);
 }
 const failure=check({FAIL:'24.9.0'});
 assert.equal(failure.status,1);
 assert.equal(failure.stdout.match(/tools\/compat-check.mjs/g)?.length,3);
 assert.equal(check({TESTED:'true',MIN_NODE:latest}).status,1);
 const candidate=check({GITHUB_REF:'refs/heads/'+branch});
 assert.equal(candidate.status,0);
 assert.equal(candidate.stdout.match(/tools\/compat-check.mjs/g)?.length,1);
 assert.equal(source.match(/steps\.prior\.outputs\.pack != 'true'/g)?.length,2);
});
