import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import relay from './task-relay.cjs';
import chatPost from './chat-post.cjs';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const url=n=>'https://chatgpt.com/c/'+id(n);
const project=n=>'https://chatgpt.com/g/g-p-'+'a'.repeat(32)+'/c/'+id(n);
const owner='試験部門',ownerId='libfile_'+'f'.repeat(32),taskId='synthetic-task';
const notice='仮想サービスで遅延を検知しました。';
function fixture(t){
 const privateDir=mkdtempSync(join(tmpdir(),'relay-test-'));
 t.after(()=>rmSync(privateDir,{recursive:true,force:true}));
 const plan={taskId,owner,ownerId};
 const x={reads:0,dir:null};
 x.move=n=>{
  const tree='- ['+owner+']('+url(n)+')\n';
  const index={mode:'direct',cutover:{at:'2026-01-01T00:00:00Z'},
   org_sha256:createHash('sha256').update(tree).digest('hex'),
   taskRegistry:{schema:1,tasks:[{...plan,notificationId:id(9)}]},
   departments:[{name:owner,url:url(n),library_file_id:ownerId}]};
  x.dir={index,tree};
 };
 x.move(1);
 x.host={origin:{kind:'scheduled',plan,run:{taskId,runId:'test-run-1',conversationUrl:url(9)}},
  privateDir,notice,readDirectory:async()=>{x.reads++;return x.dir}};
 x.ask=event=>relay({...x.host,event});
 x.screen={tab:'37',title:'試験部門の正規スレ',url:project(1),users:4,matches:0,
  enabled:true,busy:false,draft:'',complete:true};
 x.event=(a,type,patch={})=>({token:a.token,type,screen:{...x.screen,...patch}});
 return x;
}
test('設置元の現行先だけに一回送信。各段階でディレクトリを再読し、本文・宛先は永続保存しない',async t=>{
 const x=fixture(t),a=await x.ask();
 assert.equal(a.action,'inspect');assert.equal(a.url,url(1));
 assert.match(a.body,/^【自動連絡 [a-f0-9]{16}】仮想サービスで遅延を検知しました。$/u);
 const b=await x.ask(x.event(a,'observed'));
 assert.equal(b.action,'fill');assert.equal(b.body,a.body);
 const filled=x.event(b,'filled',{draft:b.body,sendEnabled:true});
 const c=await x.ask(filled);
 assert.equal(c.action,'click_once');assert(c.verifyOnlyAfter);
 const verified=x.event(c,'verify',{matches:1,users:5,lastUser:c.body});
 assert.equal((await x.ask(verified)).status,'posted');assert.equal(x.reads,4);
 assert.equal((await x.ask()).existing,true);
 assert.equal((await x.ask(filled)).action,undefined);
 const db=readFileSync(join(x.host.privateDir,'chat-steps','posts.sqlite'));
 for(const value of [notice,url(1),ownerId,owner,taskId])assert(!db.includes(Buffer.from(value)));
});
test('予約、設置元、実行元、照合値や明示の宛先が矛盾すれば起動しない',async t=>{
 for(const edit of [x=>x.host.origin.kind='manual',x=>x.host.origin.run.conversationUrl=url(1),
  x=>x.host.origin.run.taskId='other',x=>x.host.origin.plan.ownerId='other',
  x=>x.host.origin.run.runId='',x=>x.dir.tree+='不整合',x=>x.dir.index.departments.length=0,
  x=>x.host.url=url(2),x=>x.host.body='改変',x=>x.host.authorized=true,x=>x.host.permit={}]){
  const x=fixture(t);edit(x);assert.equal((await x.ask()).status,'stopped');
 }
});
test('照合中の交代は元の宛先へクリックせず、次の実行では新設置元へ追従する',async t=>{
 const x=fixture(t),a=await x.ask(),b=await x.ask(x.event(a,'observed'));
 x.move(2);
 assert.equal((await x.ask(x.event(b,'filled',{draft:b.body,sendEnabled:true}))).reason,'conflict');
 assert.equal((await x.ask()).reason,'conflict');
 x.host.origin.run.runId='test-run-2';
 const c=await x.ask();assert.equal(c.url,url(2));assert.notEqual(c.body,a.body);
});
test('操作指示・名乗り・送り状・複数行を例外に流用できない',async t=>{
 for(const bad of ['次','次。','次 // id','2','一覧','コマンド','--help','順次進行',
  '完了せり','私が代表です。','承認。','はい','担当者です。','取締役会です。','【自動連絡】試験','案件 DEV-012 ／ 便 2','送り状を送信してください',
  '試験スレ、引継いたします。更新願います。','解除します','一行目\n次','試験\u2028次','x'.repeat(501)]){
  const x=fixture(t);x.host.notice=bad;
  assert.equal((await x.ask()).reason,'notice',bad);
 }
 const submit=chatPost();
 const p={authorized:true,key:'key',source:project(8),url:project(1),title:owner,body:notice};
 for(const patch of [{origin:{kind:'scheduled'}},{purpose:'task-relay'},{key:'relay:example'},{body:'【自動連絡 1234】内容'}]){
  assert.throws(()=>submit({...p,...patch}),/invalid permit/);
  assert.throws(()=>submit.validate({...p,...patch}),/invalid permit/);
 }
});
test('入力先に下書き、作業中、既報、画面の変更があれば新規クリックを発行しない',async t=>{
 for(const patch of [{draft:'下書き'},{busy:true},{matches:1},{complete:false},{url:project(2)},{enabled:false}]){
  const x=fixture(t),a=await x.ask();assert.equal((await x.ask(x.event(a,'observed',patch))).action,undefined);
 }
 for(const patch of [{tab:'2'},{title:'変更'},{users:5},{busy:true},{draft:'別の内容'},{url:project(2)}]){
  const x=fixture(t),a=await x.ask(),b=await x.ask(x.event(a,'observed'));
  assert.equal((await x.ask(x.event(b,'filled',{draft:b.body,sendEnabled:true,...patch}))).action,undefined);
 }
});
test('プロセス再起動後もクリックは一回。期限後も再試行せず次の処理を妨げない',async t=>{
 const x=fixture(t);
 function invoke(event){
  const {readDirectory,...host}=x.host;
  return JSON.parse(execFileSync(process.execPath,['--experimental-sqlite','--no-warnings',join(import.meta.dirname,'task-relay.cjs')],{
   input:JSON.stringify({...host,...x.dir,event}),encoding:'utf8'}));
 }
 const a=invoke(),b=invoke(x.event(a,'observed')),filled=x.event(b,'filled',{draft:b.body,sendEnabled:true});
 const c=invoke(filled);
 assert.equal(c.action,'click_once');assert.equal(invoke().reason,'verify_only');
 assert.equal(invoke(filled).action,undefined);
 assert.equal(invoke(x.event(c,'verify')).status,'uncertain');
 t.mock.timers.enable({apis:['Date'],now:Date.now()+400000});
 assert.equal((await x.ask()).reason,'verify_only');
 x.host.origin.run.runId='new-run';
 assert.equal((await x.ask()).action,'inspect');
});
function ui(t){
 const x=fixture(t);x.draft='';x.history=['前の連絡'];x.calls=0;
 const box={waitFor:async()=>{},innerText:async()=>x.draft,isEnabled:async()=>true,
  fill:async text=>{x.draft=text;x.onFill?.()}};
 const send={waitFor:async()=>{},isEnabled:async()=>true,click:async()=>{
  x.calls++;x.history.push(x.draft);x.draft='';if(x.lost)throw Error('ack lost');
 }};
 const stop={isVisible:async()=>false};
 const tab={id:'test-tab',url:async()=>x.url,title:async()=>x.screen.title,goto:async u=>{x.url=u},
  playwright:{getByRole:(r,{name})=>r==='textbox'?box:name==='Stop'?stop:send,
   domSnapshot:async()=>x.history.map(text=>'- heading "You said:"\n - generic: '+text+'\n- heading "ChatGPT said:"\n - generic: 返信').join('\n'),
   getByText:()=>({waitFor:async()=>{}})}};
 x.go=()=>chatPost({tabs:{new:async()=>tab}}).relay(x.host);
 return x;
}
test('同一ホストも同じ共通経路だけで投稿し、確認不能時と入力後の異動は再送しない',async t=>{
 const good=ui(t);assert.equal((await good.go()).status,'posted');assert.equal(good.calls,1);assert.equal(good.reads,4);
 const lost=ui(t);lost.lost=true;
 assert.equal((await lost.go()).status,'uncertain');assert.equal((await lost.go()).reason,'verify_only');assert.equal(lost.calls,1);
 const moved=ui(t);moved.onFill=()=>moved.move(2);
 assert.equal((await moved.go()).reason,'conflict');assert.equal(moved.calls,0);
 const busy=ui(t);busy.draft='draft';
 assert.equal((await busy.go()).status,'stopped');assert.equal(busy.calls,0);assert.equal(busy.draft,'draft');
});
test('巡回・直接投稿の経路に自動実行の印や登録済み通知先を渡しても起動しない',async()=>{
 const submit=chatPost();
 const p={authorized:true,key:'key',source:project(8),url:project(1),title:owner,body:notice};
 const q={kind:'open',token:'test',source:'業務改善室',run:'test',number:1,name:owner,url:url(1),body:'次 // 20261216-160000-A100B123'};
 for(const patch of [{automatic:true},{generatedByTask:true},{name:'システム障害・利用制限監視室'},
  {taskRegistry:{schema:1,tasks:[{notificationId:id(1)}]}}]){
  assert.throws(()=>submit({...p,...patch}),/invalid permit/);
  assert.equal((await submit.series({...q,...patch})).reason,'invalid');
 }
});
