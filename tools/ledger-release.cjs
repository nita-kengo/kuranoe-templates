// The host loads a reviewed copy. No settings, ledgers or prompts go to CI.
const need=(condition,message)=>{if(!condition)throw Error(message)};
const tasks=[
 ['publisher','HOURLY','org_version','org_sha256','org_directory_sha256','独立点検'],['risk','DAILY'],['lab','X-UNSCHEDULED'],
 ['service','HOURLY'],['backup','DAILY','ledger-backup.py','ledger-runtime.mjs','--experimental-sqlite'],
 ['paused','HOURLY'],['signal','X-UNSCHEDULED','ledger-alert.py','review','ledger-watch-host.cjs'],
 ['poll','HOURLY','ledger-alert.py','review','ledger-watch-host.cjs'],['workspace','HOURLY']
];
const io=['task-origin.cjs','task-relay.cjs','設置元','親固定ID','通知先会話ID','代表通知'];
const required=tasks.map(([role,freq,...api])=>({role,freq,api:role==='paused'?api:[...api,...io]}));
function settings(snapshot,live){
 need(Array.isArray(snapshot)&&snapshot.length===required.length&&Array.isArray(live),'missing settings');
 need(new Set(snapshot.map(s=>s.id)).size===snapshot.length,'duplicate settings');
 for(const [i,{role,freq,api}] of required.entries()){
  const s=snapshot[i],hits=live.filter(t=>t.id===s.id),a=hits[0];
  need(s.id&&hits.length===1&&a.is_enabled===(role!=='paused'),'state '+role);
  need(['title','prompt','schedule','thread_mode','timing_mode','default_timezone','is_enabled'].every(k=>k in s&&s[k]===a[k]),'drift '+role);
  need(a.schedule.includes(freq==='X-UNSCHEDULED'?freq+':1':'FREQ='+freq)&&api.every(token=>a.prompt.includes(token)),'interface '+role);
  if(freq==='X-UNSCHEDULED'){
   const triggers=s.triggers_submitted,p=triggers?.[0]?.params;
   need(triggers?.length===1&&triggers[0].connector_type==='github'&&triggers[0].webhook_name==='pull_request'&&
     p.enable_comments&&p.repository&&Number.isSafeInteger(p.pull_request_number)&&a.prompt.includes(p.repository)&&
     a.prompt.includes('#'+p.pull_request_number),'saved trigger '+role);
  }
 }
 need(!live.some(t=>t.is_enabled&&(t.id==='Automation_22d308ff80308191908bbca61aa6771e'||t.title?.includes('組織図と台帳索引の同期を点検する'))),'retired directory check');
 need(!live.some(t=>t.title?.includes('ThreadDeck')&&t.is_enabled),'frozen integration');
 return required.map(r=>r.role);
}
const matrix=['22.12.0','22.x','24.x'];
const repository='nita-kengo/kuranoe-templates',branch='dev048-ledger-compat';
async function promote({git,base,head,readSettings,verifyOnly=false}){
 need([base,head].every(s=>/^[0-9a-f]{40}$/.test(s))&&head!==base,'invalid revision');
 const query={repo_full_name:repository};
 const checkRefs=async()=>{
  const ref=async commit_sha=>(await git('fetch_commit',{...query,commit_sha})).commit.sha;
  need(await ref('main')===base&&await ref(branch)===head,'stale revision');
 };
 await checkRefs();
 const compare=await git('compare_commits',{...query,base,head});
 need(compare.files?.length&&compare.files.every(f=>/^(tools\/|\.github\/workflows\/ledger-check\.yml$|(?:AGENTS|COMMON-DEVELOPMENT|BACKUP-RESTORE|START-HERE)\.md$|shared-changes\.json$)/.test(f.filename)),'unrelated change');
 const runs=await git('fetch_commit_workflow_runs',{...query,commit_sha:head,event:'push'});
 const selected=(runs.workflow_runs||runs.runs).filter(r=>r.name==='Ledger compatibility'&&r.workflow_id===448755042);
 need(selected.length===1&&selected[0].status==='completed'&&selected[0].conclusion==='success','no single successful run');
 const run_id=selected[0].id;
 const {jobs}=await git('fetch_workflow_run_jobs',{...query,run_id});
 need(jobs.length===matrix.length&&matrix.every(version=>jobs.some(j=>j.name==='isolated ('+version+')'&&
  j.status==='completed'&&j.conclusion==='success'&&j.steps?.some(s=>s.name.includes('ledger-runtime.mjs')&&s.conclusion==='success'))),'missing or failed runtime');
 const {snapshot,live}=await readSettings();
 const checked=settings(snapshot,live);
 const issues=await git('search_issues',{repository_full_name:repository,query:'"次回更新で確認" is:issue is:open'});
 need(issues.issues?.length===0,'pending review');
 await checkRefs();
 if(!verifyOnly){
  const saved=await git('update_ref',{repository_full_name:repository,branch_name:'main',expected_sha:base,sha:head,force:false});
  need(saved.success&&(await git('fetch_commit',{...query,commit_sha:'main'})).commit.sha===head,'unconfirmed release');
 }
 return {run_id,checked:checked.length,runtimes:matrix.length,version:head,verifiedOnly:verifyOnly};
}
module.exports={required,settings,promote,matrix};
