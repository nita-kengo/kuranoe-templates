// Only main pushes with exactly the tested push range may reuse a run.
// The workflow sets the runtime step name from GitHub's immutable push.before.
const repo='nita-kengo/kuranoe-templates',branch='dev048-ledger-compat',workflow=448755042;
async function prior(env,request){
 const {GITHUB_REPOSITORY,GITHUB_EVENT_NAME,GITHUB_REF,BASE_SHA:base,HEAD_SHA:head,GH_TOKEN}=env;
 if(GITHUB_REPOSITORY!==repo||GITHUB_EVENT_NAME!=='push'||GITHUB_REF!=='refs/heads/main'||
    !GH_TOKEN||![base,head].every(x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x)&&!/^0+$/.test(x))||base===head)return;
 try{
  const response=await request('https://api.github.com/repos/'+repo+'/actions/workflows/'+workflow+
   '/runs?branch='+branch+'&event=push&head_sha='+head+'&per_page=2',
   {headers:{Authorization:'Bearer '+GH_TOKEN},redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!response.ok)return;
  const {workflow_runs:rows,total_count}=await response.json();
  if(total_count!==1||!Array.isArray(rows)||rows.length!==1)return;
  const r=rows[0];
  if(r.head_sha===head&&r.head_branch===branch&&r.event==='push'&&r.workflow_id===workflow&&
     r.name==='Ledger compatibility'&&r.repository?.full_name===repo&&r.head_repository?.full_name===repo&&
     r.status==='completed'&&r.conclusion==='success'&&Number.isSafeInteger(r.id)&&r.id>0){
   const check=await request('https://api.github.com/repos/'+repo+'/actions/runs/'+r.id+'/jobs?per_page=4',
    {headers:{Authorization:'Bearer '+GH_TOKEN},redirect:'error',signal:AbortSignal.timeout(10000)});
   if(!check.ok)return;
   const {jobs,total_count:count}=await check.json();
   if(count===3&&Array.isArray(jobs)&&jobs.length===3&&['22.12.0','22.x','24.x'].every(v=>
     jobs.some(j=>j.name==='isolated ('+v+')'&&j.conclusion==='success'&&j.run_id===r.id&&j.head_sha===head&&
       j.steps.some(s=>s.name==='ledger-runtime.mjs from '+base&&s.conclusion==='success'))))return r.id;
  }
 }catch{/* Read failures require the normal test suite. */}
}
module.exports={prior};
if(require.main===module)prior(process.env,fetch).then(id=>{
 if(id){
  console.log('Reusing tested push range from run '+id);
  require('node:fs').appendFileSync(process.env.GITHUB_OUTPUT,'tested=true\n');
 }
});
