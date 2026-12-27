import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const who='開発統括',url='https://chatgpt.com/c/00000000-0000-0000-0000-000000000003';
const origin={kind:'manual',conversationUrl:url,designatedOwner:who};
const binding={who,url,ownerId:'fixture'};
const options={origin,binding,stamp:'0'.repeat(64),privateDir:'/tmp/test'};
const model=family=>({family,source:'runtime',current:true});
const row={job:'SENSITIVE-1',state:'進行中',assignee:who,next:'test step',hold:null,resume:null,version:'a'.repeat(64)};
const waiting={...row,job:'SENSITIVE-2',state:'本人判断待ち',hold:'approval',resume:'decision'};
function fixture({command='other',mutate=()=>{},change=()=>{},broken=false,readError=false}={}){
 const slots=new Map(),calls={start:0,full:0,end:0,loads:0};
 const revision='c'.repeat(40),store=(k,v)=>slots.set(k,structuredClone(v)),load=k=>structuredClone(slots.get(k));
 const base={status:'checked',cursor:'b'.repeat(64),letters:[],pending:0,inboxVersions:[1,2,3],
  alerts:{status:'checked',count:10,fresh:[]}};
 const full={...structuredClone(base),jobs:[row,waiting].map(r=>({...r})),closed:[]};
 const initial={...structuredClone(command==='next'?full:base),command};
 mutate(initial);
 const open=async()=>({revision,async begin(){
  calls.start++;
  return {version:'1',view:initial,proof:()=>({cursor:initial.cursor,owner:command==='next'}),
   workView:()=>initial,end:async()=>{calls.end++;return initial}};
 },async inspect(kind){
  assert.equal(kind,'next');calls.full++;if(readError)throw Error('original failure');
  change(full);return full;
 }});

 // Exercise the same closure as the packaged V8 entry with a counted engine.
 const fn=Function('module','require','loadWorkbench',readFileSync(new URL('turn-call.cjs',import.meta.url),'utf8')+'\nreturn module.exports;')({},require,()=>{
  calls.loads++;if(broken)throw Error('offline');return require('./workbench-engine.cjs');
 });
 return {k:fn({open,revision,store,load}),full,calls,load};
}
const work={readRequired:true,job:row.job,assess:r=>({version:r.version,next:r.next,readOnlyStep:true,blockedPeer:true})};
test('AWB-032 owner snapshot drives advice independent of recommendation; private observations',async()=>{
 for(const [observation,need,tag] of [
  [model('astra'),true,'astra'],[model('6.3'),true,'other'],[model('sol'),false,'sol'],
  [model('instant'),false,'instant'],[model('6.2'),false,'other'],
  [{...model('astra'),source:'recommendation'},false,'unknown'],[undefined,false,'unknown']]){
  const {k,calls}=fixture({command:'next'});
  const v=await k.begin('次',{...options,modelTask:'critical',work:{model:observation,need}});
  assert.equal(v.modelRecommendation.model,'Astra 6.3 high');
  assert.equal(v.workAdvice.signal,'independent');assert.equal(v.workAdvice.readOnly,true);
  assert.equal(k.workFeedback().byModel[tag],1);
  assert.equal(k.workFeedback({actual:'continue',outcome:'helpful',issue:'none',text:'NO'}).status,'invalid');
  assert(!JSON.stringify(k.workFeedback()).includes('SENSITIVE'));
  assert.equal((await k.end()).status,'checked');
  assert.equal(calls.full,0);assert.equal(calls.end,1);
 }
});
test('AWB-032 no progression engine on switch to Astra, stale epoch, mismatched versions, alerts, hold or stop',async()=>{
 for(const [mutate,workOpt,expected='checked'] of [
  [()=>{},{model:model('astra')}],[()=>{},{model:{...model('6.3'),source:'user'}}],
  [()=>{},{stop:true}],[()=>{},{current:()=>Object.freeze({})}],
  [v=>v.handoverDue=true],[v=>v.alerts.fresh.push({})],[v=>delete v.alerts],
  [v=>v.alerts.status='unconfirmed',{},'unconfirmed'],[v=>v.incomplete=['x'],{},'incomplete'],[v=>v.jobs[0].state='凍結'],
  [v=>{v.letters=[{key:'T/1',original:'mail'}];v.pending=1}]]){
  const {k,calls,load}=fixture({command:'next',mutate});
  const v=await k.begin('次',{...options,work:workOpt});
  assert.equal(v.status,expected);assert.equal(v.workAdvice,undefined);
  assert.equal(calls.loads,0);
  if(v.workGuard&&!load('kuranoe.turn').blocked)assert.equal(k.workFeedback().observations,1);
  else assert.equal(k.workFeedback().status,'unavailable');
 }
 for(const change of [v=>v.inboxVersions[1]++,v=>v.alerts.fresh.push({}),v=>v.jobs.push({...row}),
   v=>v.pending++,v=>v.jobs[0].assignee='other',v=>v.closed.push('x')]){
  const {k,full,calls}=fixture({change});
  await k.begin('work',options);
  const r=await k.workRead(work);assert.equal(r.view,full);assert.equal(r.advice,undefined);
  assert.equal(calls.loads,0);assert.equal(calls.full,1);
 }
});
test('AWB-032 read once, no implicit load, host exceptions propagate, advice failure is isolated',async()=>{
 for(const opt of [{},{broken:true},{readError:true}]){
  const {k,calls,full}=fixture(opt);await k.begin('実装',options);
  assert.equal(calls.full,0);assert.equal(calls.loads,0);
  assert.equal((await k.workRead({job:row.job})).status,'stopped');
  if(opt.readError)await assert.rejects(k.workRead(work),/original failure/);
  else{
   const r=await k.workRead(work);assert.equal(r.view,full);
   assert.equal(r.advice?.action,opt.broken?undefined:'continue');
   if(!opt.broken){
    assert.equal(k.workFeedback().observations,1);
    assert.equal((await k.workRead(work)).status,'stopped');
   }
  }
  assert.equal(calls.full,1);assert.equal((await k.end()).status,'checked');
 }
});
test('AWB-032 approval or task changes never become an execution instruction',async()=>{
 const {k,full}=fixture();await k.begin('作業',options);
 const r=await k.workRead({...work,assess:x=>({version:'wrong',next:x.next,readOnlyStep:true,blockedPeer:false})});
 assert.equal(r.view,full);assert.equal(r.advice.action,'review');
 const q=fixture();await q.k.begin('作業',options);
 let token=Object.freeze({});
 const a=await q.k.workRead({...work,current:()=>token,assess:x=>{token=Object.freeze({});return work.assess(x)}});
 assert.equal(a.advice,undefined);assert.equal(q.k.workFeedback().status,'unavailable');
});

test('AWB approved report comments grouped by exact wording, replay and conflict',async()=>{
 const {default:wb}=await import('./workbench-engine.cjs');
 const report={observations:1,comment:{kind:'proposal',text:'表示を短くする'}};
 const rows=[{receipt:'private-1',report},{receipt:'private-2',report},{receipt:'private-1',report},
  {receipt:'private-3',report:{...report,comment:{kind:'proposal',text:'https://secret'}}}];
 const r=wb.feedback.reviewComments(rows);
 assert.equal(r.reviewed,2);assert.equal(r.rejected,1);
 assert.deepEqual(r.comments,[{kind:'proposal',text:'表示を短くする',count:2}]);
 assert(!JSON.stringify(r).includes('private-'));
 assert.throws(()=>wb.feedback.reviewComments([...rows,{receipt:'private-1',report:{...report,comment:{kind:'friction',text:'別内容'}}}]),/conflicting/);
});
