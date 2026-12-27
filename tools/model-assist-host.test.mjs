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
function fixture({command='other',mutate=()=>{},change=()=>{},broken=false,readError=false,drain=false,afterChange=()=>{},endChange=()=>{},receiveResult}={}){
 const slots=new Map(),calls={start:0,full:0,end:0,loads:0};
 const revision='c'.repeat(40),store=(k,v)=>slots.set(k,structuredClone(v)),load=k=>structuredClone(slots.get(k));
 const base={status:'checked',cursor:'b'.repeat(64),letters:[],pending:0,inboxVersions:[1,2,3],
  alerts:{status:'checked',count:10,fresh:[]}};
 const full={...structuredClone(base),jobs:[row,waiting].map(r=>({...r})),closed:[]};
 const initial={...structuredClone(command==='next'?full:base),command};
 mutate(initial);
 const open=async({effort}={})=>({revision,async begin(){
  calls.start++;
  return {version:'1',view:initial,proof:()=>({cursor:initial.cursor,owner:command==='next',closed:calls.end>0}),
   workView:()=>initial,
   receive:async()=>{calls.receive=(calls.receive??0)+1;if(!receiveResult)throw Error('unexpected receive');
    if(receiveResult.status==='verified'){initial.pending=0;initial.letters=[]}
    return receiveResult},
   after:async()=>{calls.after=(calls.after??0)+1;afterChange(initial);return initial},
   end:async()=>{calls.end++;endChange(initial);return initial}};
 },async inspect(kind,_cursor,_previous,_message,_memo,_link,_final,memoryJob){
  if(memoryJob)calls.memoryJob=memoryJob;
  assert.equal(kind,'next');calls.full++;if(drain)effort?.take();if(readError)throw Error('original failure');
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

test('0.3.2 advice and declaration: no extra host reads, no mutation; old recommendation unchanged',async()=>{
 const {k,calls,load}=fixture({command:'next'});
 const current={tier:'sol',source:'user',current:true};
 const s=await k.begin('次',{...options,work:{model:model('sol')}});
 assert.equal(s.modelRecommendation.model,'Sol medium');
 const before=load('kuranoe.turn'),count=structuredClone(calls);
 const stage={scope:'test-case',current:true,risk:'complex',status:'active',blocker:'none',checkpointReady:true};
 const attempts=['a','b'].map(strategy=>({id:strategy,scope:stage.scope,tier:'sol',verified:true,result:'stalled',blocker:'none',challenge:'design',strategy}));
 const d=k.modelAssist({model:current,stage,attempts});
 assert.equal(d.action,'recommend-up');
 assert.equal(k.modelDeclaration(current).support,'使用');
 assert.deepEqual(load('kuranoe.turn'),before);
 assert.deepEqual(calls,count);
 await k.end();
 assert.equal(k.modelAssist({model:current,stage,attempts}).action,'silent');
});
test('0.3.2 fresh alert, pending receipt and unknown actual model are not model-limit evidence',async()=>{
 for(const change of [v=>{v.alerts.fresh=[{}]},v=>{v.pending=1;v.letters=[{key:'test'}]}]){
  const {k}=fixture({command:'next',mutate:change});
  try{await k.begin('次',options)}catch{}
  assert.equal(k.modelAssist({}).action,'silent');
 }
 const {k}=fixture({command:'next'});
 await k.begin('次',options);
 assert.equal(k.modelDeclaration({tier:'astra-high',current:true,source:'recommendation'}).model,'モデル不明');
});
test('0.3.2 mandatory notice on automatic ledger advice and skip',async()=>{
 for(const [family,expect] of [['sol','Sol｜AWB使用'],['astra','Astra｜AWB未使用'],['unknown','モデル不明｜AWB使用']]){
  const {k,calls}=fixture({command:'next'});
  const v=await k.begin('次',{...options,work:{model:model(family)}});
  assert.equal(v.usageNotice?.text,expect);
  assert.equal(v.usageNotice?.required,true);
  assert.equal(calls.full,0);
 }
});
test('0.3.2 normal work start uses existing evidence without second read',async()=>{
 const current={tier:'sol',family:'sol',current:true,source:'user'};
 const taskEvidence={stage:{scope:'candidate-development',current:true,risk:'routine',status:'active',blocker:'none',checkpointReady:false},attempts:[]};
 const {k,calls}=fixture({command:'other'});
 const v=await k.begin('ordinary development',{...options,work:{model:current,taskEvidence}});
 assert.equal(v.workTaskAdvice?.action,'continue');
 assert.equal(k.modelDeclaration(current).text,'Sol｜AWB使用');
 assert.equal(v.usageNotice?.text,'Sol｜AWB使用');
 assert.equal(calls.full,0);
});

test('0.3.2 existing ordinary workRead automatically emits notice only when support used',async()=>{
 const {k,calls}=fixture({command:'other'});
 await k.begin('ordinary development',options);
 const r=await k.workRead({...work,model:model('sol')});
 assert(r.advice);assert.equal(r.usageNotice?.text,'Sol｜AWB使用');assert.equal(calls.full,1);
});

test('0.4 optional report comment preserves observation, existing return, and zero extra reads',async()=>{
 const {k,calls}=fixture({command:'next'});
 await k.begin('次',{...options,work:{model:model('sol')}});
 const before=structuredClone(calls);
 const update={actual:'continue',outcome:'helpful',issue:'none'};
 assert.equal(k.workFeedback({...update,comment:{kind:'proposal',text:'短く表示',reviewed:false}}).status,'invalid');
 const report=k.workFeedback({...update,comment:{kind:'proposal',text:'短く表示',reviewed:true}});
 assert.deepEqual(report.comment,{kind:'proposal',text:'短く表示'});
 assert.equal(report.observations,1);assert.deepEqual(k.workFeedback(),report);
 assert.equal(k.workFeedback({...update,comment:{kind:'proposal',text:'再送',reviewed:true}}).status,'invalid');
 assert.equal(calls.start,before.start);assert.equal(calls.full,before.full);assert.equal(calls.end,before.end);
});
test('0.4 automatic routine recommendation does not bypass Astra consensus',async()=>{
 const {k,calls}=fixture({command:'other'});
 const m=model('astra');
 const v=await k.begin('通常作業',{...options,work:{model:m}});
 assert.equal(v.modelRecommendation,undefined);
 assert.equal(v.usageNotice?.text,'Astra｜AWB未使用');assert.equal(calls.full,0);
 const stage={scope:'case',current:true,status:'completed',risk:'complex',blocker:'none',checkpointReady:true,completionVerified:true,nextRisk:'routine'};
 const x={model:m,stage,modelLocked:false,unresolved:false,nextVerified:true,vote:{scope:'case',current:true,choice:'sol'}};
 assert.equal(k.modelAssist({...x,vote:null}).action,'silent');
 assert.equal(k.modelAssist(x).action,'recommend-down');
});

test('0.4 generic start has one observation, ordinary workRead still eligible',async()=>{
 const {k,calls}=fixture({command:'other'});
 const m=model('sol'), stage={scope:'case',current:true,status:'active',risk:'routine',blocker:'none',checkpointReady:false};
 const result=await k.begin('通常開発',{...options,work:{model:m,taskEvidence:{stage}}});
 assert.equal(result.workTaskAdvice.action,'continue');
 assert.equal(k.workFeedback().observations,1);
 assert.equal(k.workFeedback().outcomes.unknown,1);
 assert.equal(k.workFeedback().byModel.sol,1);
 const reads=await k.workRead({...work,model:m});
 assert(reads.advice);assert.equal(calls.full,1);
 const report=k.workFeedback({actual:'continue',outcome:'helpful',issue:'none',comment:{kind:'helpful',text:'重複照会を回避',reviewed:true}});
 assert.equal(report.observations,1);assert.equal(report.comment.kind,'helpful');
});

test('AWB memo reuses required read, excludes body from feedback and suppresses stale result',async()=>{
 const memory={kind:'AWB備忘',body:'PRIVATE NOTE',reference:'test evidence',job:row.job,version:row.version,trust:'owner_record_only'};
 for(const stale of [false,true]){
  const {k,calls}=fixture({change:v=>{v.memory={...memory,...(stale?{version:'b'.repeat(64)}:{})}}});
  await k.begin('仕事',options);
  const r=await k.workRead({readRequired:true,job:row.job,memory:true,model:model('astra')});
  assert.equal(calls.full,1);assert.equal(calls.memoryJob,row.job);
  assert.equal(r.view.memory,undefined);
  if(stale)assert.equal(r.memory,undefined);
  else{
   assert.deepEqual(r.memory,memory);assert.equal(k.workFeedback().observations,1);
   assert(!JSON.stringify(k.workFeedback()).includes('PRIVATE NOTE'));
   assert.equal((await k.workRead({readRequired:true,job:row.job,memory:true})).status,'stopped');
  }
 }
});

test('AWB final feedback rides an existing sample, no extra read and no comment text',async()=>{
 const {k,calls,load}=fixture();
 const v=await k.begin('仕事',{...options,work:{model:model('sol'),taskEvidence:{stage:{scope:'report',current:true,status:'active',risk:'routine',blocker:'none',checkpointReady:true}}}});
 assert(v.usageNotice);assert.equal(load('kuranoe.effort.v1').length,1);
 const report=k.workFeedback({actual:'review',outcome:'unhelpful',issue:'missed_check',
  comment:{kind:'proposal',text:'PRIVATE COMMENT',reviewed:true}});
 assert.equal(report.comment.text,'PRIVATE COMMENT');
 await k.end();
 const samples=load('kuranoe.effort.v1');
 assert.equal(calls.end,1);assert.equal(calls.full,0);
 assert.equal(samples.filter(x=>x.awb).length,1);
 assert.equal(samples[0].awb.comment,'proposal');
 assert.equal(samples[0].awb.issue,'missed_check');
 assert(!JSON.stringify(samples).includes('PRIVATE COMMENT'));
});

test('AWB ordinary workRead drains start sample, retains actual read for final telemetry',async()=>{
 const {k,calls,load}=fixture({drain:true});
 await k.begin('仕事',options);
 const r=await k.workRead({...work,model:model('sol')});assert(r.advice);
 assert.equal(load('kuranoe.effort.v1').length,1);
 await k.end();
 const rows=load('kuranoe.effort.v1');assert.equal(rows.length,1);
 assert.equal(rows[0].awb.outcome,'unknown');assert.equal(calls.full,1);assert.equal(calls.end,1);
});

test('alpha8 missing evidence or changed scope never counts as actual use',async()=>{
 const stage={scope:'report',current:true,status:'active',risk:'routine',blocker:'none',checkpointReady:true};
 for(const work of [{taskEvidence:{}},{taskEvidence:{stage},current:()=>Object.freeze({})}]){
  const {k,calls}=fixture();
  const r=await k.begin('仕事',{...options,work:{model:model('sol'),...work}});
  assert.equal(r.usageNotice.text,'Sol｜AWB未使用');
  assert.equal(k.workFeedback().status,'unavailable');assert.equal(calls.full,0);
 }
});

test('mandatory notice for ordinary replies, list/help and pending receipts without extra reads',async()=>{
 for(const [command,message] of [['other','相談'],['list','一覧'],['help','コマンド'],['next','次']]){
  const {k,calls}=fixture({command,mutate:v=>{v.pending=1;v.letters=[{key:'T/1',original:'mail'}]}});
  const v=await k.begin(message,{...options,work:{model:model('6.2')}});
  assert.equal(v.usageNotice.text,['next','other'].includes(command)?'6.2｜AWB使用':'6.2｜AWB未使用');
  assert.equal(v.usageNotice.required,true);
  assert.equal(calls.full,0);assert.equal(calls.loads,0);
 }
 const {k}=fixture({command:'other',mutate:v=>{v.alerts.status='unconfirmed'}});
 const v=await k.begin('相談',options);
 assert.equal(v.usageNotice.text,'モデル不明｜AWB使用');assert.equal(v.workGuard.cues[0].code,'evidence_gap');
});

test('AWB mixed hold: review by default, version-bound independent read only, no extra full read',async()=>{
 const mutate=v=>{v.jobs[0]={...v.jobs[0],hold:'external',resume:'after response'}};
 for(const assess of [undefined,r=>({version:r.version,next:r.next,readOnlyStep:true,blockedPeer:true,independentOfHold:true,hold:r.hold,resume:r.resume}),
  r=>({version:'stale',next:r.next,readOnlyStep:true,blockedPeer:true,independentOfHold:true,hold:r.hold,resume:r.resume})]){
  const {k,calls}=fixture({command:'next',mutate});
  const v=await k.begin('次',{...options,work:{need:true,assess}});
  assert.equal(v.usageNotice.support,'使用');
  assert.equal(v.workAdvice.readOnly,true);
  assert.equal(v.workAdvice.action,assess && assess(row).version===row.version?'continue':'review');
  assert.equal(calls.full,0);
  assert.equal(v.jobs[0].hold,'external');
 }
});
test('AWB direct advice persists one anonymous observation and final declaration; new turn resets',async()=>{
 const {k,calls,load}=fixture();
 const m=model('sol'),stage={scope:'case',current:true,status:'active',risk:'routine',blocker:'none',checkpointReady:true};
 await k.begin('ordinary development',{...options,work:{model:m}});
 const before=structuredClone(calls);
 assert.equal(k.modelDeclaration(m).support,'未使用');
 assert.equal(k.modelAssist({model:m,stage}).usageNotice.support,'使用');
 const id=load('kuranoe.turn').workGenericObservation.id;
 k.modelAssist({model:m,stage});
 assert.equal(load('kuranoe.turn').workGenericObservation.id,id);
 assert.equal(k.workFeedback().observations,1);
 for(const key of ['start','full','end'])assert.equal(calls[key],before[key]);
 await k.end();
 assert.equal(k.modelDeclaration(m).support,'使用');
 assert.equal(k.modelAssist({model:m,stage}).action,'silent');
 await k.begin('new work',{...options,work:{model:m}});
 assert.equal(k.modelDeclaration(m).support,'未使用');
});

test('0.4.3 reception guard is advisory only, observed once; real receipt remains separate',async()=>{
 const receipt={status:'verified',operation:'a'.repeat(64),ownerVersion:4};
 const {k,calls,load}=fixture({command:'next',mutate:v=>{v.pending=1;v.letters=[{key:'P/1',original:'mail'}]},receiveResult:receipt});
 const v=await k.begin('次',{...options,work:{model:model('sol')}});
 assert.equal(v.workGuard.cues[0].code,'pending');assert.equal(v.workGuard.readOnly,true);
 assert.equal(v.usageNotice.support,'使用');assert.equal(v.workAdvice,undefined);
 assert.equal(calls.receive,undefined);assert.equal(calls.full,0);
 const id=load('kuranoe.turn').workGenericObservation.id;
 assert.equal((await k.record([{event:'wrong-before-receipt',job:row.job,kind:'経過',text:'test',state:'進行中'}])).status,'stopped');
 assert.equal(calls.receive,undefined);
 // Only the independent, explicit common receive call changes the inbox.
 const result=await k.receive({'P/1':'observed'},[]);
 assert.equal(result.status,'verified');assert.equal(calls.receive,1);
 assert.equal(result.workGuard.cues[0].code,'receipt_confirmed');
 assert.equal(load('kuranoe.turn').workGenericObservation.id,id);
 assert.equal(k.workFeedback().observations,1);
 const end=await k.end();assert.equal(end.workGuard,undefined);assert.equal(calls.full,0);
 assert.equal(k.modelDeclaration(model('sol')).support,'使用');
});
test('0.4.3 generic evidence/operation guards do not authorize continuation or retry',async()=>{
 const {k,calls}=fixture({command:'next',mutate:v=>{v.unconfirmed=['case'];v.pending=1;v.letters=[{key:'P/1',original:'mail'}]}});
 const a=await k.begin('次',{...options,work:{model:model('astra')}});
 assert.deepEqual(a.workGuard.cues.map(x=>x.code),['evidence_gap']);
 assert.equal(a.workAdvice,undefined);assert.equal(calls.full,0);assert.equal(calls.receive,undefined);
 assert(!JSON.stringify(a.workGuard).includes('P/1'));
 const q=fixture({command:'next',mutate:v=>{v.pending=1;v.letters=[{key:'P/1',original:'mail'}]},receiveResult:{status:'reconcile'}});
 await q.k.begin('次',{...options,work:{model:model('sol')}});
 const failure=await q.k.receive({'P/1':'observed'},[]);
 assert.equal(failure.status,'reconcile');assert.equal(failure.retry,false);
 assert(failure.workGuard.cues.some(x=>x.code==='operation_uncertain'));
 assert.equal(q.calls.receive,1);assert.equal(q.k.modelDeclaration(model('sol')).support,'使用');
});
test('0.4.3 new risk surfaced during existing checks; repeats suppressed; routine high-model and stop skip',async()=>{
 const q=fixture({command:'next',afterChange:v=>{v.pending=1;v.letters=[{key:'P/1',original:'mail'}]}});
 const a=await q.k.begin('次',{...options,work:{model:model('sol')}});
 assert.equal(a.workGuard,undefined);
 const id=q.load('kuranoe.turn').workObservation.id;
 const b=await q.k.after();assert.equal(b.workGuard.cues[0].code,'pending');
 assert.equal((await q.k.after()).workGuard,undefined);
 assert.equal(q.load('kuranoe.turn').workObservation.id,id);assert.equal(q.calls.full,0);
 for(const work of [{model:model('astra')},{model:model('sol'),stop:true},{model:model('sol'),current:()=>Object.freeze({})}]){
  const z=fixture({command:'other',mutate:v=>{v.pending=1;v.letters=[{key:'P/1',original:'mail'}]}});
  const r=await z.k.begin('ordinary',{...options,work});
  assert.equal(r.workGuard,undefined);assert.equal(r.usageNotice.support,'未使用');
 }
});
test('0.4.3 ordinary unprocessed inbox remains unmodified and guard can report anonymously',async()=>{
 const {k,calls,load}=fixture({command:'other',mutate:v=>{v.pending=1;v.letters=[{key:'P/1',original:'mail'}]}});
 const r=await k.begin('ordinary',{...options,work:{model:model('sol')}});
 assert.equal(r.workGuard.cues[0].code,'pending');assert.match(r.workGuard.cues[0].text,/優先受領/);
 assert.equal(calls.receive,undefined);
 await k.end();
 assert.equal(calls.full,0);assert.equal(calls.receive,undefined);
 assert.equal(load('kuranoe.effort.v1').filter(x=>x.awb).length,1);
});

test('0.4.3 non-ledger hazards use current typed stage without leaking task scope',async()=>{
 for(const [blocker,code] of [['permission','task_authority'],['network','task_recovery'],
  ['missing-data','task_evidence'],['external-wait','task_wait'],['program-error','task_recovery']]){
  const {k,calls}=fixture();
  const stage={scope:'PRIVATE TASK',current:true,status:'active',risk:'routine',blocker,checkpointReady:true};
  const r=await k.begin('ordinary',{...options,work:{model:model('sol'),taskEvidence:{stage}}});
  assert(r.workGuard.cues.some(x=>x.code===code));assert(!JSON.stringify(r.workGuard).includes('PRIVATE TASK'));
  assert.equal(calls.full,0);assert.equal(k.workFeedback().observations,1);
 }
 const {k}=fixture();
 const r=await k.begin('ordinary',{...options,work:{model:model('sol'),taskEvidence:{stage:{
  scope:'completed',current:true,status:'completed',risk:'routine',blocker:'none',checkpointReady:true}}}});
 assert.equal(r.workGuard.cues[0].code,'task_completion');
});
test('missing ordinary stage is an explicit reminder, not a fabricated observation',async()=>{
 const {k,calls}=fixture();
 const r=await k.begin('ordinary',{...options,work:{model:model('sol')}});
 assert.equal(r.workSupportRequired.reason,'stage_evidence_missing');
 assert.equal(r.usageNotice.support,'未使用');
 const a=k.modelAssist({model:model('sol'),stage:{scope:'checked-phase',current:true,status:'active',
  risk:'routine',blocker:'none',checkpointReady:true}});
 assert.equal(a.usageNotice.support,'使用');
 assert.equal(calls.full,0);
 const high=fixture();
 const h=await high.k.begin('ordinary',{...options,work:{model:model('astra')}});
 assert.equal(h.workSupportRequired,undefined);
});

test('0.4.3 no guard for non-owner, stop, quoted, automatic or read-only scope',async()=>{
 const pending=v=>{v.pending=1;v.letters=[{key:'P/1',original:'mail'}]};
 for(const overrides of [{origin:{...origin,acting:true}},{origin:{...origin,designatedOwner:'other'}},
  {origin:{...origin,automatic:true}},{quoted:true},{readOnly:true},{stop:true}]){
  const {k,calls}=fixture({command:'other',mutate:pending});
  const r=await k.begin('ordinary',{...options,...overrides,work:{model:model('sol')}});
  assert.equal(r.workGuard,undefined);assert.equal(calls.receive,undefined);assert.equal(calls.full,0);
 }
});
test('0.4.3 rejected input is not a write and is handled as an advisory correction',async()=>{
 const {k,calls}=fixture({command:'next'});
 await k.begin('次',{...options,work:{model:model('sol')}});
 const r=await k.record([{job:row.job}]);
 assert.equal(r.status,'invalid_input');assert.equal(r.executed,false);
 assert.equal(r.workGuard.cues[0].code,'input_rejected');assert.equal(calls.full,0);
 assert.equal((await k.record([{job:row.job}])).workGuard,undefined);
});
