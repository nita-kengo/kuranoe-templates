'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {evaluate,taskAssist,declaration}=require('./model-assist.cjs');
const model=tier=>({tier,current:true,source:'user'});
const stage={scope:'segment-A',current:true,risk:'complex',status:'active',blocker:'none',checkpointReady:true};
const a=(id,strategy,extra={})=>({id,strategy,scope:stage.scope,tier:'sol',verified:true,result:'stalled',blocker:'none',challenge:'design',...extra});
const good=[a('1','A'),a('2','B')];
const input=(extra={})=>({model:model('sol'),stage,attempts:good,...extra});
const cases=[
 ['normal progress',input({attempts:[...good,a('3','C',{result:'progress'})]}),'continue'],
 ['distinct failed strategies',input(),'recommend-up'],
 ['no evidence',input({attempts:[]}),'continue'],
 ['single attempt',input({attempts:[good[0]]}),'continue'],
 ['same strategy',input({attempts:[good[0],a('2','A')]}),'continue'],
 ['duplicate',input({attempts:[good[0],good[0]]}),'continue'],
 ['conflicting duplicate',input({attempts:[good[0],a('1','B')]}),'review'],
 ['new scope',input({stage:{...stage,scope:'segment-B'}}),'continue'],
 ['unverified',input({attempts:[good[0],a('2','B',{verified:false})]}),'continue'],
 ['wrong tier',input({attempts:[good[0],a('2','B',{tier:'instant'})]}),'continue'],
 ['unknown model',input({model:{tier:'sol',current:false,source:'user'}}),'review'],
 ['recommendation not actual model',input({model:{tier:'sol',current:true,source:'recommendation'}}),'review'],
 ['checkpoint missing',input({stage:{...stage,checkpointReady:false}}),'review'],
 ['user locks model',input({modelLocked:true}),'continue'],
 ['scheduled',input({manual:false}),'silent'],
 ['stop',input({stopped:true}),'silent'],
 ['single recommendation',input({lastAdvice:{scope:stage.scope,from:'sol',to:'astra-medium'}}),'continue'],
 ['unknown blocker',input({stage:{...stage,blocker:'unknown'}}),'review'],
 ['late external failure',input({attempts:[...good,a('3','C',{blocker:'network'})]}),'review'],
 ['no false evidence after unknown',input({attempts:[...good,a('3','C',{result:'unknown'})]}),'continue'],
 ['critical validated review',input({stage:{...stage,risk:'critical',requiresAdvancedReview:true},attempts:[]}),'recommend-up'],
 ['critical not confirmed',input({stage:{...stage,risk:'critical'},attempts:[]}),'continue'],
 ['verified phase without vote',input({model:model('astra-medium'),stage:{...stage,status:'completed',completionVerified:true,nextRisk:'routine'},attempts:[]}),'continue'],
 ['unverified phase done',input({model:model('astra-medium'),stage:{...stage,status:'completed',nextRisk:'routine'},attempts:[]}),'continue'],
 ['highest tier stuck',input({model:model('astra-high'),attempts:good.map(x=>({...x,tier:'astra-high'}))}),'review'],
 ...['permission','network','missing-data','external-wait','program-error'].map(blocker=>[blocker,input({stage:{...stage,blocker}}),'review'])
];
for(const [name,data,expected] of cases)test(name,()=>assert.equal(evaluate(data).action,expected));
test('Sol target Astra medium, no new external calls and unknown usage',()=>{
 const d=evaluate(input());assert.equal(d.tier,'astra-medium');assert.equal(d.metrics.extraCalls,0);
 assert.equal(d.metrics.actualTokens,null);assert.equal(d.metrics.quotaDelta,null);assert.equal(d.requiresUserSwitch,true);
 assert(!JSON.stringify(d).includes('segment-A'));
});
test('declaration separates actual from recommendation',()=>{
 assert.equal(declaration({model:model('sol'),engineUsed:true}).text,'Sol｜AWB使用');
 assert.equal(declaration({model:{tier:'astra-high',current:true,source:'recommendation'}}).text,'モデル不明｜AWB未確認');
 assert.equal(declaration({model:model('astra-medium'),engineUsed:false}).support,'未使用');
});

test('short notice on actual use, unknown model does not invent a name',()=>{
 assert.equal(declaration({model:{family:'sol',current:true,source:'runtime'},engineUsed:true}).text,'Sol｜AWB使用');
 assert.equal(declaration({model:{family:'astra',current:true,source:'recommendation'},engineUsed:true}).text,'モデル不明｜AWB使用');
 assert.equal(declaration({engineUsed:false}).required,true);
 assert.equal(declaration({}).required,true);
 assert.equal(declaration({engineUsed:false}).text,'モデル不明｜AWB未使用');
});
test('generic work no ledger needed; Astra opt-in, Sol normally uses',()=>{
 assert.equal(taskAssist(input()).usageNotice.text,'Sol｜AWB使用');
 assert.equal(taskAssist(input({model:model('astra-medium')})).action,'silent');
 assert.equal(taskAssist(input({model:model('astra-medium'),need:true})).usageNotice.text,'Astra｜AWB使用');
 assert.equal(taskAssist(input({stopped:true})).usageNotice,undefined);
 assert.equal(taskAssist(input({model:undefined})).usageNotice.text,'モデル不明｜AWB使用');
});

test('joint consent required, including family-only Astra; no artificial calls',()=>{
 const x={model:{family:'astra',source:'runtime',current:true},stage:{...stage,status:'completed',completionVerified:true,nextRisk:'routine'},modelLocked:false,pending:0,unresolved:false,nextVerified:true,vote:{scope:stage.scope,current:true,choice:'sol'}};
 assert.equal(taskAssist(x).action,'recommend-down');
 for(const d of [{vote:null},{vote:{...x.vote,choice:'stay'}},{vote:{...x.vote,current:false}},{pending:1},{unresolved:true},{modelLocked:true},{nextVerified:false},{lastAdvice:{scope:stage.scope,to:'sol'}}])
  assert.notEqual(taskAssist({...x,...d}).action,'recommend-down');
 assert.equal(evaluate({...input({}),model:{family:'sol',current:true,source:'runtime'},attempts:[]}).action,'continue');
});

test('0.4.3 standalone task guard covers typed hazards without ledger, permission or model switch',()=>{
 const stage={scope:'private-case',current:true,status:'active',risk:'routine',blocker:'permission',checkpointReady:true};
 const r=taskAssist({model:model('astra-medium'),stage});
 assert.equal(r.action,'review');assert.equal(r.usageNotice.support,'使用');
 assert.equal(r.workGuard.cues[0].code,'task_authority');
 assert.equal(r.workGuard.readOnly,true);assert(!JSON.stringify(r.workGuard).includes('private-case'));
 assert.equal(taskAssist({model:model('astra-medium'),stage,stopped:true}).workGuard,undefined);
 const complete=taskAssist({model:model('sol'),stage:{...stage,blocker:'none',status:'completed'}});
 assert.equal(complete.action,'review');assert.equal(complete.workGuard.cues[0].code,'task_completion');
});
