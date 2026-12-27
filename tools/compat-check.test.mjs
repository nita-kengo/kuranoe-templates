import assert from 'node:assert/strict';
import test from 'node:test';
import {plan,contracts} from './compat-check.mjs';
import gate from './ledger-release.cjs';
const {required,matrix,promote,settings}=gate;
test('導線と依存ファイルを照合し、既知の小変更だけ試験を絞る',()=>{
 contracts();
 const awb=plan(['tools/awb-context.cjs']);
 assert(awb.all&&awb.tests.includes('awb-context.test.cjs')&&awb.tests.includes('model-assist.test.cjs'));
 const partial=plan(['tools/ledger-alert.py']);
 assert.equal(partial.all,false);assert.ok(partial.tests.includes('ledger-alert.test.mjs'));
 assert.ok(partial.roles.includes('poll')&&partial.roles.includes('signal'));
 assert.ok(!partial.tests.includes('handover.test.mjs'));
 const group=plan(['tools/ledger-bridge.cjs','tools/ledger-backup.py']);
 assert(group.tests.includes('sender-backup.test.mjs'));
 for(const role of ['publisher','backup','lab','risk','service','poll','signal'])assert.ok(group.roles.includes(role));
 for(const p of [[],['tools/new.cjs'],['tools/ledger-backup.py','tools/direct-ledger.mjs'],['tools/WORK-LEDGER.md']]){
  const all=plan(p);assert.ok(all.all&&all.tests.includes('save-check.test.mjs')&&all.tests.includes('handover.test.mjs'));
 }
});
function setup(){
 const base='1'.repeat(40),head='2'.repeat(40);
 const snapshot=required.map(({role,freq,api},i)=>({
  title:role,prompt:api.join(' ')+' test/sample #4',id:String(i),is_enabled:role!=='paused',
  thread_mode:'existing_chat',timing_mode:'test',default_timezone:'Asia/Tokyo',
  schedule:freq==='X-UNSCHEDULED'?freq+':1':'FREQ='+freq,
  triggers_submitted:[{connector_type:'github',webhook_name:'pull_request',params:{repository:'test/sample',pull_request_number:4,enable_comments:true}}]
 }));
 const live=structuredClone(snapshot);
 const run={name:'Ledger compatibility',workflow_id:448755042,status:'completed',conclusion:'success',id:9};
 const jobs=matrix.map(v=>({name:'isolated ('+v+')',status:'completed',conclusion:'success',steps:[{name:'ledger-runtime.mjs',conclusion:'success'}]}));
 const state={snapshot,live,run,jobs,changes:[],base,head,main:base,review:[]};
 const git=async (op,a)=>{
  switch(op){
   case 'fetch_commit':return {commit:{sha:a.commit_sha==='main'?state.main:head}};
   case 'compare_commits':return {files:[{filename:'tools/ledger-host.cjs'}]};
   case 'fetch_commit_workflow_runs':assert.equal(a.commit_sha,head);return {workflow_runs:[run]};
   case 'fetch_workflow_run_jobs':assert.equal(a.run_id,run.id);return {jobs};
   case 'search_issues':return {issues:state.review};
   case 'update_ref':
    assert.equal(a.expected_sha,base);assert.equal(a.force,false);assert.equal(a.sha,head);
    state.changes.push(a);state.main=head;return {success:true};
   default:throw Error(op);
  }
 };
 state.args={git,base,head,readSettings:async()=>({snapshot,live})};
 return state;
}
test('設定の差分、無効化、復元控えの欠落、両側の同一の不備を拒否',()=>{
 const {snapshot,live}=setup();
 assert.equal(settings(snapshot,live).length,9);
 for(const key of ['prompt','schedule','thread_mode','title','is_enabled']){
  const changed=structuredClone(live);changed[0][key]=null;
  assert.throws(()=>settings(snapshot,changed));
 }
 assert.throws(()=>settings(snapshot.slice(1),live));
 assert.throws(()=>settings(snapshot,[...live,{title:'ThreadDeck',is_enabled:true}]));
 assert.equal(settings(snapshot,[...live,{id:'Automation_22d308ff80308191908bbca61aa6771e',is_enabled:false}]).length,9);
 assert.throws(()=>settings(snapshot,[...live,{id:'Automation_22d308ff80308191908bbca61aa6771e',is_enabled:true}]));
 assert.throws(()=>settings(snapshot,[...live,{title:'組織図と台帳索引の同期を点検する',is_enabled:true}]));
 const missing=structuredClone(snapshot);missing[0].prompt=missing[0].prompt.replace('org_sha256','');
 assert.throws(()=>settings(missing,missing));
 snapshot[2].prompt=live[2].prompt='old';assert.throws(()=>settings(snapshot,live));
});
test('全環境の合格と最新設定・直前の版がそろう場合だけ反映',async()=>{
 const s=setup();await promote({...s.args,verifyOnly:true});assert.equal(s.changes.length,0);
 await promote(s.args);assert.equal(s.changes.length,1);
});
test('未実行・失敗・環境不足・別の実行・設定ずれ・競合は反映しない',async()=>{
 for(const mutate of [s=>s.jobs.pop(),s=>s.jobs[0].conclusion='failure',s=>s.run.status='queued',
   s=>s.run.workflow_id++,s=>s.live.pop(),s=>s.live.find(t=>t.title==='paused').is_enabled=true,s=>s.review.push({}),
   s=>s.args.readSettings=async()=>{s.main='3'.repeat(40);return s}]){
  const s=setup();mutate(s);await assert.rejects(promote(s.args));assert.deepEqual(s.changes,[]);
 }
});
test('本番の再試験省略には同一の変更範囲・検証元・単一の合格が必要',async()=>{
 const {prior}=await import('./reuse-ci.cjs').then(m=>m.default);
 const {base,head}=setup(),repo='nita-kengo/kuranoe-templates';
 const env={GITHUB_REPOSITORY:repo,GITHUB_EVENT_NAME:'push',GITHUB_REF:'refs/heads/main',BASE_SHA:base,HEAD_SHA:head,GH_TOKEN:'test'};
 const row={head_sha:head,head_branch:'dev048-ledger-compat',event:'push',workflow_id:448755042,
  name:'Ledger compatibility',repository:{full_name:repo},head_repository:{full_name:repo},
  status:'completed',conclusion:'success',id:11};
 const get=(diff={},n=1)=>async url=>({ok:true,json:()=>url.includes('/jobs?')?
  {total_count:3,jobs:matrix.map(v=>({name:'isolated ('+v+')',conclusion:'success',run_id:11,head_sha:head,
   steps:[{name:'ledger-runtime.mjs from '+base,conclusion:'success'}]}))}:{workflow_runs:[{...row,...diff}],total_count:n}});
 assert.equal(await prior(env,get()),11);
 assert.equal(await prior({...env,BASE_SHA:'4'.repeat(40)},get()),undefined);
 for(const diff of [{name:'other'},{conclusion:'failure'},{head_sha:base},{head_branch:'main'},
  {head_repository:null},{status:'queued'},{event:'pull_request'},{workflow_id:1}])assert.equal(await prior(env,get(diff)),undefined);
 assert.equal(await prior(env,get({},2)),undefined);
 assert.equal(await prior(env,async()=>{throw Error()}),undefined);
 assert.equal(await prior({...env,GITHUB_REF:'refs/heads/dev048-ledger-compat'},get()),undefined);
});
