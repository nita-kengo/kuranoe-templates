import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync,mkdtempSync,rmSync,copyFileSync,readFileSync,writeFileSync,chmodSync} from 'node:fs';
import {basename,join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {init,filename,hash,bind,inspect} from './work-ledger.mjs';
import {senderSchema} from './sender-delivery.mjs';
import {migrateMail} from './sender-migration.mjs';
import {validate} from './ledger-lanes.mjs';
import {render,directoryDigest} from './workspace.mjs';
import channel from './sender-channel.cjs';
import {senderMockExec} from './sender-channel-fixture.test.mjs';
import {fileURLToPath} from 'node:url';
import policy from './project-policy.cjs';
import writer from './ledger-writer.cjs';

const [owner,x,y,other]=['開発統括','取締役会','業務改善室','システム管理部門'];
const job='DEV-048',project='g-p-'+'f'.repeat(32);
const main={mode:'send',draft:{caseId:job,to:[x],subject:'一般連絡',body:'架空の試験'}};
const url=i=>'https://chatgpt.com/c/00000000-0000-0000-0000-'+String(i).padStart(12,'0');
function dbAt(p,fn){
 const db=new DatabaseSync(p);
 try{return fn(db)}finally{db.close()}
}
function setup(t,opt={}){
 const dir=mkdtempSync(join(tmpdir(),'sender-adapter-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const session=senderMockExec(undefined,opt.pty);t.after(session.close);
 const map=new Map(),saved=[],reads=[],approvals=[];
 const add=(id,path,version=1)=>map.set(id,{id,path,version,sha256:hash(readFileSync(path))});
 const names=[owner,x,y,other],codes=['統','役','改','管'];
 const departments=names.map((name,i)=>{
  const file=filename(name),p=join(dir,file),id='ledger-'+i;
  init(p,name);
  if(name!==opt.old)dbAt(p,db=>{
   migrateMail(db);db.exec(senderSchema);
   if(opt.office&&name===owner){
    db.exec('CREATE TABLE lane_office(id INTEGER PRIMARY KEY,body TEXT NOT NULL)');
    db.prepare('INSERT INTO lane_office VALUES(1,?)').run(JSON.stringify(opt.office));
   }
  });
  if(name===opt.protected)bind(name,p).record({event:'blocked',job,kind:'確認',text:'架空',state:'凍結'});
  add(id,p);
  return {name,file,library_file_id:id,url:url(i+1),anchor:{version:1,sha256:map.get(id).sha256}};
 });
 const org=render(departments.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n',{departments});
 const assignments=departments.map((d,i)=>({id:d.library_file_id,code:codes[i]}));
 const ix={mode:'direct',cutover:{at:'t'},org_version:'1',org_sha256:hash(org),org_directory_sha256:directoryDigest(org,departments),
  departments,org_project:project,lanes:{schema:2,epoch:'a'.repeat(64),counters:[{id:'counter1'},{id:'counter2'}]},
  senderMode:{schema:1,phase:'active',assignments,prior:structuredClone(assignments)}};
 opt.index?.(ix);
 const tree=join(dir,'Kuranoe-Organization-Tree.md'),index=join(dir,'Kuranoe-Work-Index.json');
 writeFileSync(tree,org);writeFileSync(index,JSON.stringify(ix));add('tree',tree);add('idx',index);
 const scope={binding:{who:owner,ownerId:'ledger-0',url:url(1),pins:{org:'tree',idx:'idx'}},
  origin:{kind:'manual',designatedOwner:owner,conversationUrl:url(1)},stamp:policy.current().stamp,expiresAt:Date.now()+60000};
 const io={exec:session.exec_command,writeStdin:session.write_stdin,codeDir:dirname(fileURLToPath(import.meta.url)),
  read:async id=>{reads.push(id);return {...map.get(id)}},
  authorize:async f=>{approvals.push(f);return !io.denied&&(!io.denyPhase||io.denyPhase!==f.phase)},
  current:async required=>({required,rows:required.map(({id})=>{
   const r=map.get(id);return {...r,file:basename(r.path)};
  })}),
  replaceLane:async(plan,remote,guards,operation)=>{
   if(io.conflict===remote.id)map.get('idx').version++;
   return writer({read:io.read,verify:()=>validate({plan,remote}),latest:()=>io.current([remote,...guards]),
    log:()=>{},mark:()=>{},tools:{mcp__codex_apps__library_replace_library_file:async req=>{
     const {library_file_id:id,expected_current_version:v}=req;
     assert.equal(v,map.get(id).version);
     const target=join(mkdtempSync(join(dir,'save-')),basename(req.file));
     copyFileSync(req.file,target);chmodSync(target,0o600);add(id,target,v+1);saved.push(id);
     if(io.lose===id){io.lose=null;throw Error('missing acknowledgment')}
     return {structuredContent:{library_file_id:id,current_version_number:v+1}};
    }}},{phase:'lane',remote,intent:{id:operation,action:'send'}});
  }
 };
 const transition=()=>{
  const successor='担当2',href='https://chatgpt.com/g/'+project+'/c/'+url(11).split('/').at(-1);
  const observation={project,complete:true,prior:[url(1)],rows:[{name:successor,href}],opened:{name:successor,href,userMatched:true}};
  return {...scope,binding:{...scope.binding,pending:true},origin:{...scope.origin,conversationUrl:url(11),succession:{
   project,ownerId:scope.binding.ownerId,successor,confirmedTitle:successor,expectedOffice:null,observation}}};
 };
 return {map,io,scope,ix,transition,reads,saved,approvals,call:(input=main,auth=scope)=>channel(io,auth,input)};
}

test('V8・Node間の双方向処理。多宛先、個別の読戻し、重複防止',async t=>{
 const f=setup(t),input={mode:'send',draft:{...main.draft,to:[x,y],body:'架空の試験\n"\'$(echo test)\n'+'あ'.repeat(8000)}};
 const r=await f.call(input);
 assert.equal(r.status,'verified',JSON.stringify({r,reads:f.reads,phases:f.approvals.map(m=>m.phase)}));
 assert.equal(r.key,job+'/統1');
 assert.deepEqual(f.saved,['ledger-0','ledger-1','ledger-2','ledger-0']);
 assert.deepEqual(new Set(f.reads),new Set(['idx','tree','ledger-0','ledger-1','ledger-2']));
 assert.equal(f.approvals.every(a=>a.operation===r.operation),true);
 assert.deepEqual(inspect(f.map.get('ledger-1').path,x).pending.map(v=>v.key),[r.key]);
 assert.equal((await f.call(input)).status,'already_sent');
 assert.equal(f.saved.length,4);
});
test('Linux PTY はエコーを止める。コマンド文字列に本人情報と原文を含めない',
 {skip:process.platform!=='linux'||!existsSync('/usr/bin/script')},async t=>{
 const f=setup(t,{pty:true}),exec=f.io.exec;
 let command;
 f.io.exec=options=>{command=options.cmd;return exec(options)};
 const result=await f.call({...main,draft:{...main.draft,body:'長い本文\n'.repeat(1000)}});
 assert.equal(result.status,'verified');
 assert(!command.includes('長い本文')&&!command.includes(f.scope.origin.conversationUrl));
});
test('期限切れ、本人不一致、承認なし、保護中、版進行と未移行は失敗する',async t=>{
 const f=setup(t);
 for(const bad of [{expiresAt:0},{stamp:'stale'},{origin:{...f.scope.origin,designatedOwner:x}}]){
  assert.equal((await f.call(main,{...f.scope,...bad})).status,'stopped');
 }
 assert.equal(f.reads.length,0);
 f.io.denied=true;
 assert.equal((await f.call()).status,'reconcile');
 f.io.denied=false;
 f.io.conflict='ledger-0';
 assert.equal((await f.call()).status,'reconcile');
 assert.equal(f.saved.length,0);
 for(const options of [{old:x},{protected:owner},{index:i=>i.lanes.schema=1}]){
  const g=setup(t,options);
  assert.notEqual((await g.call()).status,'verified');
  assert.equal(g.saved.length,0);
 }
});
function receipt(f){
 const {operation,request}=f.approvals[0],{ownerId}=f.scope.binding;
 return {...f.scope,origin:{...f.scope.origin,senderReceipt:{owner,ownerId,conversationUrl:url(1),operation,request}}};
}
test('現任は同じ会話の控えと原要求を照合し、未配達先だけを復旧する',async t=>{
 const f=setup(t),progress={event:'event',job,kind:'進捗',text:'送信済み',state:'完了',expected:null};
 const first={...main,draft:{...main.draft,to:[x,y]},progress};
 f.io.lose='ledger-1';
 const r=await f.call(first);
 assert.equal(r.status,'reconcile');
 assert.deepEqual(f.saved,['ledger-0','ledger-1']);
 const input={mode:'resume',operation:r.operation},scope=receipt(f);
 assert.equal((await f.call(input)).status,'stopped');
 for(const bad of [a=>a.owner=x,a=>a.ownerId='ledger-1',a=>a.operation='c'.repeat(64),
  a=>a.conversationUrl=url(2),a=>a.request.draft.body='相違',a=>a.request.progress.text='相違']){
  const scope2=structuredClone(scope);
  bad(scope2.origin.senderReceipt);
  assert.equal((await f.call(input,scope2)).status,'stopped');
 }
 assert.deepEqual((await f.call({...input,mode:'inspect'},scope)).missing,[y]);
 assert.equal((await f.call({...input,mode:'finish'},scope)).status,'reconcile');
 assert.deepEqual(f.saved,['ledger-0','ledger-1']);
 const done=await f.call(input,scope);
 assert.equal(done.status,'verified');assert(!done.deferred);
 assert.deepEqual(f.saved,['ledger-0','ledger-1','ledger-2','ledger-0']);
 assert.equal((await f.call(input,scope)).status,'verified');
 assert.equal(f.saved.length,4);
});
test('未登録の初回不明は同じ会話の控えがあっても再採番しない',async t=>{
 const f=setup(t);
 f.io.denyPhase='reserve';
 const r=await f.call();
 f.io.denyPhase=null;
 assert.equal(r.status,'reconcile');
 assert.equal((await f.call({mode:'resume',operation:r.operation},receipt(f))).status,'stopped');
 assert.equal(f.saved.length,0);
});
test('後継の復旧は原操作に限定し、進捗保留を明示する',async t=>{
 const f=setup(t);
 f.io.lose='ledger-0';
 const r=await f.call({...main,progress:{event:'event',job,kind:'進捗',text:'送信済み',state:'完了',expected:null}});
 const next=f.transition();
 const done=await f.call({mode:'resume',operation:r.operation},next);
 assert.equal(done.status,'verified');
 assert.equal(done.deferred.status,'waiting');
 assert.deepEqual(f.saved,['ledger-0','ledger-1','ledger-0']);
});
test('定期実行は一致した実行情報でも送信・進捗・復旧を許さない',async t=>{
 const f=setup(t),scope={...f.scope,origin:{kind:'scheduled',
  plan:{taskId:'task',owner,targetUrl:url(1),ownerId:'ledger-0'},
  run:{taskId:'task',runId:'run',owner,conversationUrl:url(1)}}};
 for(const edit of [o=>o.plan.taskId='bad',o=>o.plan.owner=x,o=>o.run.owner=x,o=>o.plan.ownerId='bad',
  o=>o.run.taskId='bad',o=>o.run.runId=' ',o=>o.plan.targetUrl=url(2),o=>o.run.conversationUrl=url(2),
  o=>o.acting=true,o=>o.revoked=true,o=>o.quoted=true,o=>o.stopped=true]){
  const edited=structuredClone(scope);edit(edited.origin);
  assert.equal((await f.call(main,edited)).status,'stopped');
 }
 assert.equal((await f.call({...main,progress:{}},scope)).status,'stopped');
 assert.equal((await f.call({mode:'inspect',operation:'a'.repeat(64)},scope)).status,'stopped');
 assert.equal(f.reads.length,0);
 assert.equal((await f.call(main,scope)).status,'stopped');
 assert.equal(f.reads.length,0);assert.equal(f.saved.length,0);
});
test('通信途絶と重複フレームでは保存を再実行しない',async t=>{
 for(const mode of ['lost','repeat']){
  const f=setup(t),send=f.io.writeStdin;
  let first=true;
  f.io.writeStdin=async options=>{
   if(first&&f.saved.length){first=false;
    if(mode==='lost')throw Error('response lost');
    const result=await send(options),msg=JSON.parse(result.output);
    msg.seq--;
    return {...result,output:JSON.stringify(msg)+'\n'};
   }
   return send(options);
  };
  const r=await f.call();
  assert.equal(r.status,'reconcile');assert.equal(r.retry,false);
  assert.deepEqual(f.saved,['ledger-0']);
 }
});
test('別原文、別の保存先、ガード欠落を偽装した通信では保存しない',async t=>{
 for(const kind of ['draft','path','guards']){
  const f=setup(t),write=f.io.writeStdin;
  let changed=false;
  f.io.writeStdin=async options=>{
   const out=await write(options);
   if(!out.output||changed)return out;
   const frame=JSON.parse(out.output);
   if(kind==='draft'&&frame.kind==='authorize')frame.args[0].request.draft.body='偽装';
   else if(kind==='path'&&frame.kind==='replaceLane')frame.args[0].request.file=frame.args[1].path;
   else if(kind==='guards'&&frame.kind==='replaceLane')frame.args[2].pop();
   else return out;
   changed=true;
   return {...out,output:JSON.stringify(frame)+'\n'};
  };
  const r=await f.call();
  assert(changed);assert.notEqual(r.status,'verified');assert.equal(f.saved.length,0);
 }
});
test('V8側の期限切れは初回保存後に配達を止め、再送を禁じる',async t=>{
 const {runInNewContext}=await import('node:vm');
 const f=setup(t),module={exports:{}};
 const source=readFileSync(join(f.io.codeDir,'sender-channel.cjs'),'utf8');
 runInNewContext(source,{module,Date:{now:()=>f.saved.length?f.scope.expiresAt:Date.now()}});
 const r=await module.exports(f.io,f.scope,main);
 assert.equal(r.status,'reconcile');assert.equal(r.retry,false);
 assert.deepEqual(f.saved,['ledger-0']);
});
