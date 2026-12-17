// DEV-047. Share a fresh metadata batch and a verified inbox check with each
// overview pass. Only disposable local state is written, never a project file.
import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {hash} from './work-ledger.mjs';
import {refresh,check,reload} from './inbox-check.mjs';
import {overview,formatOverview} from './ledger-overview.mjs';
import tasks from './task-origin.cjs';

const get=p=>JSON.parse(readFileSync(p,'utf8'));
const need=(ok,why)=>{if(!ok)throw Error(why)};
// Store only the previous projection, never raw letters or the index's deltas.
// A stamp is an integrity check on a private local copy, not an authorization.
function pack({owners,fingerprints,evaluated}){
 return {owners:[...owners].map(([n,m])=>[n,[...m]]),fingerprints:[...fingerprints],evaluated:[...evaluated]};
}
function unpack({owners,fingerprints,evaluated}){
 return {owners:new Map(owners.map(([n,m])=>[n,new Map(m)])),fingerprints:new Map(fingerprints),evaluated:new Map(evaluated)};
}
function readSource(dir,file,sum){
 const raw=readFileSync(join(dir,file));
 need(hash(raw)===sum,'input changed');
 return raw.toString('utf8');
}

export async function run(phase,dir,owner,url,input,latest,{changed,now=Date.now()}={}){
 need(phase==='start'||phase==='finish','phase');
 need(!tasks.isAuxiliary(owner,url,input),'automatic thread cannot inspect a department');
 const isState=input?.schema==='overview-1';
 need(phase==='start'||isState&&input.phase==='start','start missing');
 if(isState){
  const {digest,...body}=input;
  need(body.owner===owner&&body.url===url&&hash(JSON.stringify(body))===digest,'invalid state');
 }
 const prior=isState?input.stamp:{idx:input.idx,org:input.org,[owner]:input[owner]};
 const files=refresh(prior,latest);
 if(files.length&&!changed)return {status:'refresh',files};
 const initial=!isState&&Object.values(prior).every(x=>x.sha256===undefined);
 if(!initial)need(Object.values(prior).every(x=>/^[a-f0-9]{64}$/.test(x.sha256)),'invalid stamp');
 const verified=changed?await reload(dir,owner,url,prior,latest,changed):
  await check(dir,owner,url,prior,initial?{}:{latest});
 const {stamp,report:inbox}=verified;
 need(stamp&&inbox.owner===owner,'not verified');
 const idx=JSON.parse(readSource(dir,'Kuranoe-Work-Index.json',stamp.idx.sha256));
 need(!tasks.isAuxiliary(owner,url,idx.departments.find(d=>d.name===owner),idx.taskRegistry),'automatic thread cannot inspect a department');
 const tree=readSource(dir,'Kuranoe-Organization-Tree.md',stamp.org.sha256);
 const previous=isState&&prior.org.sha256===stamp.org.sha256?unpack(input.cache):undefined;
 // Recompute deadline bands even on an exact version hit.
 const view=overview(idx,tree,{now,previous,stamp});
 const state={schema:'overview-1',phase,owner,url,stamp,cache:pack(view.cache)};
 state.digest=hash(JSON.stringify(state));
 const {report:r}=view;
 const output=phase==='start'?JSON.stringify({inbox,review:previous?r.review.length:r.counts.length,warnings:r.warnings}):formatOverview(view,inbox);
 return {status:'ok',state,output,report:r};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  const [phase,dir,owner,url,input,metadata,target,changed,...rest]=process.argv.slice(2);
  need(target&&!rest.length,'usage');
  const result=await run(phase,dir,owner,url,get(input),get(metadata),{changed:changed?get(changed):undefined});
  if(result.status==='refresh'){
   console.log(JSON.stringify(result));process.exitCode=2;
  }else{
   writeFileSync(target,JSON.stringify(result.state),{flag:'wx',mode:0o600});
   console.log(result.output);
  }
 }catch{
  console.log(JSON.stringify({status:'unconfirmed',reason:'最新版と担当を再確認し、通常の一覧照合に戻ってください'}));
  process.exitCode=1;
 }
}
