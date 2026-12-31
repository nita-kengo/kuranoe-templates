import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,execSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,copyFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import start from './work-start.cjs';

const options=()=>({
 binding:{who:'検証室',ownerId:'fixture-ledger',pins:{idx:'fixture-index',org:'fixture-tree'},
  url:'https://chatgpt.com/c/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'},
 origin:{kind:'manual',designatedOwner:'検証室',conversationUrl:'https://chatgpt.com/c/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'},
 stamp:'d'.repeat(64),privateDir:'/fixture',compact:true,quoted:true,previous:[{id:'old'}]
});

test('担当未指定・発言元不一致・専用手順は、Git・予約・台帳・キャッシュに触れない',async()=>{
 const host=new Proxy({},{get(){assert.fail('起動前に停止すべき')}});
 for(const opts of [undefined,null,{}, {binding:options().binding}, {origin:{kind:'manual',confirmedTitle:'検証室'}}])
  assert.equal((await start.begin(host,'次',opts)).status,'history_required');
 for(const opts of [{roleObservation:{history:'new'}},{origin:{kind:'scheduled'}},{quoted:true}])
  assert.equal((await start.begin(host,'次',opts)).status,'unassigned');
 assert.equal((await start.begin(host,'相談です',{})).status,'unassigned');
 assert.equal((await start.begin(host,'次',{roleObservation:{history:'existing',recovery:'not_attempted'}})).status,'recovery_required');
 for(const edit of [
  o=>delete o.binding, o=>delete o.origin.conversationUrl, o=>o.origin.conversationUrl+='1',
  o=>o.origin.conversationUrl=o.binding.url='other',o=>o.handover=true,
  o=>o.origin.designatedOwner='隣室', o=>o.origin.kind='scheduled', o=>o.origin.stopped=true,
  o=>o.origin.revoked=true, o=>o.origin.test=true, o=>o.binding.titleHint=true,
  o=>o.origin.appointment={}, o=>o.origin.succession={}, o=>o.origin.acting=true,
  o=>o.binding.pending=true, o=>delete o.binding.ownerId, o=>delete o.binding.pins,
  o=>o.binding.pins.idx=o.binding.ownerId, o=>o.binding.confirmedUrl='other',
  o=>o.privateDir='relative', o=>delete o.stamp
 ]){
  const opts=options();edit(opts);
  assert.equal((await start.begin(host,'一覧',opts)).status,'stopped');
 }
});

// Standard pack activation and SQLite probe, with a synthetic Git main and no
// external access. Replace only the department boundary with a recording fake.
function fixture(t){
 const cache=mkdtempSync(join(tmpdir(),'startup-'));
 t.after(()=>rmSync(cache,{recursive:true,force:true}));
 const git=(...args)=>execFileSync('git',['-C',cache,...args],{encoding:'utf8'}).trim();
 const dir=join(cache,'tools');mkdirSync(dir);
 for(const name of ['turn-bundle.py','record-input.cjs','workbench-policy.cjs','workbench-engine.cjs','model-assist.cjs','turn-call.cjs','handover-flow.cjs','chat-post.cjs','task-origin.cjs','directory-text.cjs','ledger-runtime.mjs','WORK-LEDGER.md','PROJECT-RULES.md'])
  copyFileSync(join(import.meta.dirname,name),join(dir,name));
 copyFileSync(join(import.meta.dirname,'../COMMON-DEVELOPMENT.md'),join(cache,'COMMON-DEVELOPMENT.md'));
 writeFileSync(join(dir,'turn.cjs'),`
module.exports=async({tools,binding,origin,revision})=>({revision,
 async begin(message,context,cursor,previous){
  tools.inspect({message,context,previous,binding,origin});
  const view={status:'checked',command:'other',pending:0,letters:[]};
  let closed=false;
  return {view,version:'fixture',proof:()=>({cursor:'initial',closed}),
   after:async()=>view,end:async()=>{closed=true;return view}};
 }
});`);
 git('init','-q','-b','main');git('add','.');
 git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture');
 const revision=git('rev-parse','HEAD'),slots=new Map(),calls=[];
 const tools={
  mcp__codex_apps__github_fetch_commit:async({repo_full_name,commit_sha})=>{
   assert.equal(repo_full_name,'nita-kengo/kuranoe-templates');assert.equal(commit_sha,'main');
   calls.push('main');return {structuredContent:{commit:{sha:revision}}};
  },
  exec_command:async({cmd})=>{
   const runtime=cmd.includes('ledger-runtime.mjs');
   calls.push(runtime?'runtime':'shell');
   return {exit_code:0,output:execSync(cmd,{encoding:'utf8',shell:'/bin/bash',stdio:'pipe'})};
  },
  inspect:args=>calls.push(args)
 };
 return {host:{tools,revision,cache,store:(k,v)=>slots.set(k,v),load:k=>slots.get(k)},calls};
}

test('同じ確定版で一括起動。入力・分類・確認済み警報と after/end を保持する',async t=>{
 const {host,calls}=fixture(t);
 const {tools,store,load}=host;
 const input='次',opt=options();
 await start(host); // Both measurements use the warm verified cache.
 calls.length=0;
 const ready=await start(host);
 const k=Function('tools','store','load','return '+load('K'))(tools,store,load);
 const runtime=await k.use('runtime');
 const view=await k.begin(input,opt);
 assert.equal(runtime.ok,true);assert.equal(view.status,'checked');
 const initial=calls.splice(0);
 await k.end();
 calls.length=0;
 const pending=start.begin(host,input,opt);
 opt.binding.who='変更';opt.quoted=false;
 const batch=await pending;
 assert.deepEqual(batch.ready,ready);assert.deepEqual(batch.runtime,runtime);assert.deepEqual(batch.view,view);
 assert.equal(initial.filter(c=>c==='main').length,3);
 assert.deepEqual(calls.filter(c=>c!=='main'),initial.filter(c=>c!=='main'));
 assert.equal(calls.filter(c=>c==='main').length,2);
 assert.equal(calls.at(-3),'runtime');assert.equal(calls.at(-2),'main');
 assert.equal(calls.at(-1).binding.who,'検証室');
 assert.equal(calls.at(-1).message,input);
 assert.equal(calls.at(-1).context.quoted,true);
 assert.deepEqual(calls.at(-1).previous,[{id:'old'}]);
 assert.equal(batch.ready.fetched,0);
 assert.equal((await batch.k.after()).status,'checked');
 assert.equal((await batch.k.end()).status,'checked');
 assert.equal((await batch.k.after()).status,'stopped');
 const before="const ready=await start(host);const k=eval(load('K'));const runtime=await k.use('runtime');const view=await k.begin(input,opt)";
 const after='const {ready,k,runtime,view}=await start.begin(host,input,opt)';
 console.log('startup',JSON.stringify({beforeBytes:Buffer.byteLength(before),afterBytes:Buffer.byteLength(after),
  hostCalls:initial.filter(c=>typeof c==='string').length,departmentCalls:initial.filter(c=>typeof c==='object').length}));
});

test('古い版・起動中のmain更新・実行検査失敗では保存済みの入口や担当処理を使わない',async t=>{
 const {host,calls}=fixture(t);
 const {tools,store,load}=host;
 store('K','old');
 await assert.rejects(start.begin({...host,revision:'a'.repeat(40)},'次',options()),/refresh main/);
 assert.equal(load('K'),null);
 const get=tools.mcp__codex_apps__github_fetch_commit;
 let count=0;
 tools.mcp__codex_apps__github_fetch_commit=async arg=>++count===1?get(arg):{structuredContent:{commit:{sha:'e'.repeat(40)}}};
 await assert.rejects(start.begin(host,'次',options()),/main changed/);
 assert.equal(load('K'),null);assert(!calls.some(c=>typeof c==='object'));
 tools.mcp__codex_apps__github_fetch_commit=get;
 const exec=tools.exec_command;
 tools.exec_command=arg=>arg.cmd.includes('ledger-runtime.mjs')?{exit_code:0,output:'{"ok":false}'}:exec(arg);
 await assert.rejects(start.begin(host,'次',options()),/runtime unavailable/);
 assert.equal(load('K'),null);
 assert(calls.every(c=>typeof c==='string'));assert.equal(load('kuranoe.turn'),undefined);
});

test('verified ordinary start correlates only to this invocation and warns on missed end',async t=>{
 const {host}=fixture(t),opt={...options(),quoted:false};
 const first=await start.begin(host,'通常相談',opt);
 assert.equal(first.startup.status,'checked');
 const second=await start.begin(host,'通常相談',opt);
 assert.equal(second.view.startupReminder.code,'previous_end_unconfirmed');
 assert.equal(second.k.startupCheck(first.view.startup.token).status,'unconfirmed');
 assert.equal((await second.k.end()).status,'checked');
 assert.equal(second.k.startupCheck(second.view.startup.token).closed,true);
 const third=await start.begin(host,'通常相談',opt);
 assert.equal(third.view.startupReminder,undefined);
});
