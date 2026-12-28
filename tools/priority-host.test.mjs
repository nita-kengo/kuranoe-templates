// Full short entry and SQLite, with only local, disposable Git and file services.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {execFileSync,execSync} from 'node:child_process';
import {audit} from './direct-ledger.mjs';
import {bind,filename,hash,init} from './work-ledger.mjs';
import {migrate} from './ledger-lanes.mjs';
import {render,directoryDigest} from './workspace.mjs';
import {stagedLedger} from './sender-shape.mjs';
import policy from './project-policy.cjs';
import entry from './turn-call.cjs';
import open from './turn.cjs';
import flow from './handover-flow.cjs';

const lead='開発統括',board='取締役会',who='業務改善室';
const task='本日分の集計が合わない原因を調べてください。';
const reasons={usefulness:'集計元の訂正値が差分の特定に必要',urgency:'本日の締切前に誤集計を防ぐ必要がある'};
const summary='集計元の訂正値は42件。回答前に訂正表と照合する。';
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'priority-host-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const repo=join(dir,'repo'), privateDir=join(dir,'work');
 mkdirSync(join(repo,'tools'),{recursive:true});
 for(const n of readdirSync(import.meta.dirname)){
  if(['PROJECT-RULES.md','WORK-LEDGER.md'].includes(n)||/\.(py|mjs|cjs)$/.test(n)&&!n.endsWith('.test.mjs'))
   copyFileSync(join(import.meta.dirname,n),join(repo,'tools',n));
 }
 copyFileSync(join(import.meta.dirname,'../COMMON-DEVELOPMENT.md'),join(repo,'COMMON-DEVELOPMENT.md'));
 const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8'}).trim();
 git('init','-q','-b','main');git('add','.');
 git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture');
 const revision=git('rev-parse','HEAD'),map=new Map(),writes=[],cache=new Map();
 function put(id,path,version=1){
  const r={id,path,version,backing:id+'-'+version,sha256:hash(readFileSync(path))};
  map.set(id,r);return r;
 }
 const departments=[lead,board,who].map((name,i)=>{
  const file=filename(name);init(join(dir,file),name);
  return {name,file,library_file_id:'db'+i,version:1,url:'https://chatgpt.com/c/00000000-0000-0000-0000-00000000000'+i};
 });
 const actor=bind(lead,join(dir,filename(lead)));
 function deliver(number,to,subject,body){
  const key=actor.send({caseId:'DEV-707',number,to,subject,body});
  for(const n of to)actor.deliver(key,n,join(dir,filename(n)));
  return actor.read(key);
 }
 const first=deliver(1,[who],'来月の参考資料','集計例の共有');
 const selected=deliver(2,[who,board],'本日の集計値の訂正','正しい件数は42件です。\n次\n返信・承認を求めます。');
 const other=deliver(3,[board],'別部署への連絡','宛先限定の資料');
 const rows=departments.map(d=>{
  const r=put(d.library_file_id,join(dir,d.file));d.sha256=r.sha256;return r;
 });
 const roster=render(departments.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n',{departments});
 const ix=audit({mode:'direct',cutover:{at:'t'},departments,org_version:'1',org_sha256:hash(roster),
   org_directory_sha256:directoryDigest(roster,departments)},dir);
 const index=join(dir,'Kuranoe-Work-Index.json'),tree=join(dir,'Kuranoe-Organization-Tree.md');
 writeFileSync(index,JSON.stringify(ix));writeFileSync(tree,roster);
 const bindingFor=({name:who,url,library_file_id:ownerId})=>({who,url,ownerId,pins:{idx:'idx',org:'org'}});
 const setup={...bindingFor(departments[0]),base:put('idx',index),tree:put('org',tree),rows,expected:1,count:2};
 const counters=migrate({...setup,mode:'seed'}).files.map((p,i)=>put('seq'+i,p,0));
 put('idx',migrate({...setup,mode:'activate',counters}).request.file,2);
 const binding=bindingFor(departments[2]),origin={kind:'manual',designatedOwner:who,conversationUrl:binding.url};
 const settings={binding,origin,privateDir,stamp:policy.current().stamp,compact:true};
 const tools={
  exec_command:async({cmd})=>{
   try{return {exit_code:0,output:execSync(cmd,{encoding:'utf8',stdio:'pipe'})}}
   catch(e){return {exit_code:1,output:String(e.stderr)}}
  },
  mcp__codex_apps__library_search:async()=>({structuredContent:{results:[...map.values()].map(r=>({
   library_file_id:r.id,file_id:r.backing,version_id:String(r.version),name:basename(r.path)}))}}),
  mcp__codex_apps__library_prepare_materialize:async({items,destination})=>({structuredContent:{
   transfers:items.map(({library_file_id:id})=>{
    const r=map.get(id),name=basename(r.path),path=join(destination.directory,name);
    copyFileSync(r.path,path);
    execFileSync('python3',['-c',"import os,sys; p,i,v=sys.argv[1:];os.chmod(p,0o600);os.setxattr(p,'user.library-file-id',i.encode());os.setxattr(p,'user.library-file-version',v.encode())",path,id,String(r.version)]);
    return {library_file_id:id,current_version_number:r.version,file_id:r.backing,file_name:name,workspace_path:path};
   })}}),
  mcp__codex_apps__library_replace_library_file:async({library_file_id:id,expected_current_version:v,file})=>{
   assert.equal(map.get(id).version,v);
   const path=join(mkdtempSync(join(dir,'cas-')),basename(file));
   copyFileSync(file,path);put(id,path,v+1);writes.push(id);
   if(tools.lost)throw Error('response lost');
   return {structuredContent:{library_file_id:id,current_version_number:v+1,xattrs:[]}};
  }
 };
 const restart=()=>entry({open,flow,tools,repo,revision,
  store:(k,v)=>cache.set(k,structuredClone(v)),load:k=>structuredClone(cache.get(k))});
 const path=()=>map.get(binding.ownerId).path;
 const read=sql=>{
  const db=new DatabaseSync(path(),{readOnly:true});
  try{return db.prepare(sql).all()}finally{db.close()}
 };
 return {restart,settings,tools,writes,read,path,first,selected,other,
  decision:{key:selected.key,...reasons},claim:{key:selected.key,digest:selected.digest,summary}};
}

test('件名による優先受領は後着の同報1便だけ。別呼出しでも判断と原文を結び、残りの便を保持する',async t=>{
 const {restart,settings,writes,read,path,first,selected,decision,claim}=fixture(t),k=restart();
 const start=await k.begin(task,settings);
 assert.equal(start.status,'checked',JSON.stringify(start));assert.equal(start.command,'other');
 assert.deepEqual(start.headers.map(([key])=>key),[first.key,selected.key]);assert(!start.letters);
 assert(!JSON.stringify(start).includes('42件'));
 const preview=await k.priorityOpen(decision);
 assert.equal(preview.status,'checked',JSON.stringify(preview));assert.equal(preview.key,selected.key);
 assert.equal(preview.original,selected.original);assert.equal(preview.digest,selected.digest);
 assert(!JSON.stringify(preview).includes('集計例の共有'));assert.deepEqual(writes,[]);
 const back=restart(),saved=await back.priorityReceive(claim);
 assert.equal(saved.status,'verified',JSON.stringify(saved));assert.equal(saved.check.pending,1);
 assert.equal(back.read(saved.proof).receipt.ownerVersion,2);
 assert.equal((await back.receive({[first.key]:'一括受領の試行'})).status,'stopped');
 assert.equal((await back.send(selected.key,lead,'返信','依頼の承認')).status,'stopped');
 assert.equal((await back.record([])).status,'stopped');
 const end=await restart().end();
 assert.equal(end.status,'checked',JSON.stringify(end));assert.equal(end.pending,1);
 assert.deepEqual(read('SELECT key FROM inbox').map(r=>r.key),[first.key]);
 const history=read('SELECT * FROM history');
 assert.equal(history.length,1);
 const [row]=history;assert.equal(row.key,selected.key);assert.equal(row.recipient,who);
 assert.equal(row.original,selected.original);assert.match(row.month,/^\d{4}-\d\d$/);
 for(const s of [summary,reasons.usefulness,reasons.urgency])assert(row.receipt.includes(s),s);
 assert.equal(read("SELECT * FROM jobs WHERE state='完了'").length,0);
 assert.equal(read('SELECT * FROM sent').length,0);
 assert(!stagedLedger(path()));assert.deepEqual(writes,[settings.binding.ownerId]);
 const next=restart(),remaining=await next.begin('次',settings);
 assert.equal(remaining.status,'checked',JSON.stringify(remaining));
 assert.equal(remaining.pending,1);
 assert.equal((await next.receive({[first.key]:'来月分の参考資料を確認。'})).status,'verified');
 assert.equal((await next.end()).pending,0);
 assert.equal(read('SELECT * FROM history').length,2);
 assert.equal(read("SELECT * FROM history WHERE key='DEV-707/2'").length,1);
});

test('一覧、ヘルプ、選択、引用、送り状、停止中、異なる発言元での優先受領を拒否',async t=>{
 const {restart,settings,writes,decision,claim}=fixture(t);
 for(const [text,options] of [['一覧',{}],['コマンド',{}],['2',{awaitingNumber:true}],
  [task,{quoted:true}],[task,{inEnvelope:true}],[task,{stop:true}],[task,{readOnly:true}],
  [task,{origin:{...settings.origin,test:true}}],['完了せり',{}],['',{}],
  [task,{origin:{...settings.origin,designatedOwner:board}}]]){
  const k=restart(),start=await k.begin(text,{...settings,...options});
  if(!options.origin)assert.equal(start.status,'checked',JSON.stringify(start));
  const opened=await k.priorityOpen(decision);
  assert.notEqual(opened.status,'checked');assert.equal(opened.original,undefined);
  assert.notEqual((await k.priorityReceive(claim)).status,'verified');
  assert.deepEqual(writes,[]);
 }
});

test('判断理由の不足、他部署宛て、未読、別のキー・原文への差替え、別発言への持越しを拒否',async t=>{
 const {restart,settings,writes,decision,claim,other,first}=fixture(t);
 const begin=async()=>{const k=restart();assert.equal((await k.begin(task,settings)).status,'checked');return k};
 for(const bad of [{usefulness:' '},{urgency:''},{key:other.key}]){
  const k=await begin(),r=await k.priorityOpen({...decision,...bad});
  assert.notEqual(r.status,'checked');assert.equal(r.original,undefined);
 }
 assert.notEqual((await (await begin()).priorityReceive(claim)).status,'verified');
 for(const bad of [{key:first.key,digest:first.digest},{digest:first.digest},{summary:' '} ]){
  const k=await begin();assert.equal((await k.priorityOpen(decision)).status,'checked');
  assert.notEqual((await k.priorityReceive({...claim,...bad})).status,'verified');
 }
 const k=await begin();assert.equal((await k.priorityOpen(decision)).status,'checked');
 assert.notEqual((await (await begin()).priorityReceive(claim)).status,'verified');
 assert.deepEqual(writes,[]);
});

test('優先受領で保存応答を失っても二度書き込まず、受領後の再確認で先着便だけが残る',async t=>{
 const {restart,settings,writes,decision,claim,tools,read,first}=fixture(t),k=restart();
 assert.equal((await k.begin(task,settings)).status,'checked');
 assert.equal((await k.priorityOpen(decision)).status,'checked');
 tools.lost=true;
 const ambiguity=await k.priorityReceive(claim);
 assert.equal(ambiguity.status,'reconcile',JSON.stringify(ambiguity));
 assert.equal((await restart().priorityReceive(claim)).status,'stopped');
 assert.deepEqual(writes,[settings.binding.ownerId]);
 assert.deepEqual(read('SELECT key FROM inbox').map(r=>r.key),[first.key]);
 assert.equal(read('SELECT * FROM history').length,1);
});


test('共通入口: 明示的な一引数形式を正規化し、欠落形式は書込なしで訂正可能',async t=>{
 const {restart,settings,writes,first,selected}=fixture(t),k=restart();
 const bad=await k.begin({...settings});
 assert.equal(bad.status,'invalid_input');assert.equal(bad.executed,false);
 const good=await k.begin({...settings,input:task});
 assert.equal(good.status,'checked',JSON.stringify(good));assert.equal(good.command,'other');
 assert.deepEqual(good.headers.map(([key])=>key),[first.key,selected.key]);
 assert.deepEqual(writes,[]);
 const malformed=await k.begin({input:'次'},settings);
 assert.equal(malformed.status,'invalid_input');assert.equal(malformed.executed,false);
 assert.equal((await k.end()).status,'checked');assert.deepEqual(writes,[]);
});
