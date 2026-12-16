// Host integration with a disposable baseline, real planners, local CAS and
// independent disk reads. No connector credentials, live ledger or timer.
import test from 'node:test';
import assert from 'node:assert/strict';
import {basename,join} from 'node:path';
import {tmpdir} from 'node:os';
import {execSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,chmodSync,copyFileSync,rmSync} from 'node:fs';
import connect from './ledger-host.cjs';
import writer from './ledger-writer.cjs';
import {audit} from './direct-ledger.mjs';
import {hash,init,filename,bind,inspect} from './work-ledger.mjs';
import {render,directoryDigest} from './workspace.mjs';
import {migrate,hydrate,seal} from './ledger-lanes.mjs';
import policy from './project-policy.cjs';
import {stagedLedger} from './sender-shape.mjs';

const [lead,board,office]=['開発統括','取締役会','業務改善室'];
const stamp=policy.current().stamp;
function fixture(t,who=lead){
 const dir=mkdtempSync(join(tmpdir(),'stage-host-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const map=new Map(),events=[],pins={idx:'idx',org:'org'},flags={};
 const add=(id,path,version=1)=>{
  const r={id,path,version,backing:id+'-'+version,sha256:hash(readFileSync(path))};
  map.set(id,r);return r;
 };
 const ds=[lead,board,office].map((name,i)=>{
  const file=filename(name);
  init(join(dir,file),name);
  return {name,file,version:1,library_file_id:'db'+i,url:'https://chatgpt.com/c/00000000-0000-0000-0000-00000000000'+i};
 });
 const actor=bind(board,join(dir,filename(board)));
 const key=actor.send({caseId:'DEV-471',number:1,subject:'引継ぎ',to:[who],body:'架空の既存受信分'});
 actor.deliver(key,who,join(dir,filename(who)));
 const rows=ds.map(d=>{
  const r=add(d.library_file_id,join(dir,d.file));d.sha256=r.sha256;return r;
 });
 const roster=render(ds.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n',{departments:ds});
 const ix=audit({mode:'direct',cutover:{at:'t'},departments:ds,org_version:'1',org_sha256:hash(roster),
  org_directory_sha256:directoryDigest(roster,ds)},dir);
 const index=join(dir,'Kuranoe-Work-Index.json'),org=join(dir,'Kuranoe-Organization-Tree.md');
 writeFileSync(index,JSON.stringify(ix));writeFileSync(org,roster);
 const owner=name=>{
  const d=ds.find(d=>d.name===name);
  return {who:name,url:d.url,ownerId:d.library_file_id,pins};
 };
 const setup={...owner(lead),base:add('idx',index),tree:add('org',org),rows,expected:1,count:2};
 const counters=migrate({...setup,mode:'seed'}).files.map((path,i)=>add('seq'+i,path,0));
 const activated=migrate({...setup,mode:'activate',counters});
 add('idx',activated.request.file,2);
 const binding=owner(who),{url,ownerId}=binding;
 const origin={kind:'manual',designatedOwner:who,conversationUrl:url};
 const writePaths=[],attempts=[];
 const reader=async id=>{
  events.push('read:'+id);
  const r=map.get(id);
  if(flags.blockRead===id)throw Error('unavailable');
  return {status:'succeeded',library_file_id:id,workspace_path:r.path,current_version_number:r.version,
   backing:r.backing,local_metadata_applied:true};
 };
 reader.many=ids=>Promise.all(ids.map(reader));
 const tools={
  compactTurn:true,ledgerVerifyById:true,verifyFilesUpload:async()=>{},
  nativeDigest:r=>hash(readFileSync(r.workspace_path)),
  exec_command:async({cmd})=>{
   try{
    const output=execSync(cmd,{encoding:'utf8',stdio:'pipe'});
    if(flags.badProof&&cmd.includes('/sender-stage.mjs')&&cmd.includes('"previous":'))
     return {exit_code:0,output:'{"status":"ready","operation":"unrelated"}'};
    return {exit_code:0,output};
   }catch(e){return {exit_code:1,output:String(e.stderr)}}
  },
  mcp__codex_apps__library_search:async({search_query})=>{
   if(flags.advance){
    const r=map.get(flags.advance);flags.advance=null;
    if(r.id===ownerId&&!flags.invalid){
     const path=join(mkdtempSync(join(dir,'concurrent-')),basename(r.path));
     copyFileSync(r.path,path);
     const {epoch}=JSON.parse(readFileSync(map.get('idx').path,'utf8')).lanes;
     seal(path,{owner:who,id:r.id,epoch,version:r.version+1,previous:r.sha256,pairs:[],operation:'a'.repeat(64)});
     add(r.id,path,r.version+1);
    }else add(r.id,r.path,r.version+1);
   }
   const names=search_query.map(x=>JSON.parse(x.q));
   const results=[...map.values()].filter(r=>names.includes(basename(r.path))).map(r=>{
    events.push('version:'+r.id);
    return {library_file_id:r.id,file_id:r.backing,name:basename(r.path),version_id:String(r.version)};
   });
   return {structuredContent:{results}};
  },
  mcp__codex_apps__library_replace_library_file:async request=>{
   const {library_file_id:id,expected_current_version:version,file}=request;
   attempts.push(id);events.push('cas:'+id);
   assert.equal(map.get(id).version,version);
   if(flags.reject)throw Error('ambiguous observation');
   const dst=join(mkdtempSync(join(dir,'received-')),basename(file));
   copyFileSync(file,dst);chmodSync(dst,0o600);writePaths.push(id);
   if(flags.corrupt)writeFileSync(dst,'mismatch');
   add(id,dst,version+1);
   if(flags.noRead)flags.blockRead=id;
   if(flags.lost)throw Error('lost');
   return {structuredContent:{library_file_id:id,current_version_number:version+1}};
  }
 };
 const open=o=>connect(tools,reader,writer,import.meta.dirname,join(dir,'log'),undefined,o);
 const input=(text='次',options={})=>({...binding,stamp,message:{stamp,text,options}});
 const stage=(text,options)=>open(origin).stageOwner(input(text,options));
 return {dir,flags,map,events,key,open,origin,stage,input,binding,ownerId,attempts,writePaths};
}
const draft=n=>({caseId:'DEV-472',to:[board],subject:'架空送信',body:'連絡'+n});

test('本人の次を再分類し、自部署だけを版指定で保存。再読後は新たな接続でも書き直さない',async t=>{
 const f=fixture(t),id=f.ownerId,old=f.map.get(id);
 const result=await f.stage('次 // 20261215-170000-12AB34CD');
 assert.equal(result.status,'verified');
 assert.equal(result.version,old.version+1);
 assert.deepEqual(f.writePaths,[id]);
 assert.deepEqual(new Set(f.events.map(v=>v.split(':')[1])),new Set(['idx','org',id]));
 assert.equal(f.events[f.events.indexOf('cas:'+id)+1],'read:'+id);
 assert.equal(hash(readFileSync(old.path)),old.sha256);
 const r=f.map.get(id),ix=JSON.parse(readFileSync(f.map.get('idx').path,'utf8'));
 hydrate(ix,ix.departments.find(d=>d.library_file_id===id),r);
 assert(stagedLedger(r.path));assert(!stagedLedger(old.path));
 assert.deepEqual(inspect(r.path,lead).pending.map(m=>m.key),[f.key]);
 assert.equal((await f.stage('２。')).status,'ready');
 assert.deepEqual(f.attempts,[id]);
});
test('署名済みの旧台帳を準備後も旧番号が連続し、過去の便を維持する',async t=>{
 const f=fixture(t),host=f.open(f.origin);
 const send=n=>host.dispatch({...f.binding,draft:draft(n)});
 assert.equal((await send(1)).status,'verified');
 assert.equal((await f.stage()).status,'verified');
 assert.equal((await send(2)).status,'verified');
 const self=bind(lead,f.map.get(f.ownerId).path);
 assert(self.read('DEV-472/1').original.includes('連絡1'));
 assert(self.read('DEV-472/2').original.includes('連絡2'));
 assert.equal((await f.stage()).status,'ready');
});
test('順次進行は業務改善室本人だけ。他の合図や引用は読取も保存もしない',async t=>{
 const f=fixture(t);
 for(const [text,options] of [['順次進行'],['2',{awaitingNumber:true}],['次',{quoted:true}],['次',{inEnvelope:true}],
  ['次 // 注釈\n本文'],['次について'],['次。次。'],['一覧'],['コマンド'],['1']]){
  assert.equal((await f.stage(text,options)).status,'skip');
 }
 assert.equal(f.events.length,0);
 const officeHost=fixture(t,office);
 assert.equal((await officeHost.stage('順次進行')).status,'verified');
 assert.deepEqual(officeHost.writePaths,[officeHost.ownerId]);
});
test('未登録、代理、承認欠落、予約、交代中、古い設定印は拒否',async t=>{
 const f=fixture(t),old='0'.repeat(64);
 for(const extra of [{designatedOwner:office},{conversationUrl:undefined},{kind:'scheduled'},{acting:true},
  {appointment:{}},{succession:{}},{revoked:true},{stopped:true},{test:true},{quoted:true},{inEnvelope:true}]){
  assert.equal((await f.open({...f.origin,...extra}).stageOwner(f.input())).status,'stopped');
 }
 for(const extra of [{titleHint:true},{pending:true},{stamp:old,message:{stamp:old,text:'次',options:{}}},
  {stamp:old},{confirmedUrl:'another'},{who:board},{pins:{idx:'org',org:'org'}}]){
  assert.equal((await f.open(f.origin).stageOwner({...f.input(),...extra})).status,'stopped');
 }
 assert.equal((await f.open().stageOwner(f.input())).status,'stopped');
 assert(!f.events.length);
 assert.equal((await f.open(f.origin).stageOwner({...f.input(),ownerId:'db1'})).status,'stopped');
 assert(!f.attempts.length);
});
test('保存前の自部署版進行だけを一時保留とし、索引変更・取得不能は停止する',async t=>{
 for(const [flags,status] of [[{advance:'db0'},'deferred'],[{advance:'db0',invalid:true},'stopped'],
  [{advance:'idx'},'stopped'],[{blockRead:'db0'},'stopped']]){
  const f=fixture(t);Object.assign(f.flags,flags);
  assert.equal((await f.stage()).status,status);
  assert(!f.attempts.length);
 }
});
test('応答喪失、再読不能、食い違う再読と移行証明を未確認で止め、再送しない',async t=>{
 for(const flag of ['lost','noRead','corrupt','badProof','reject']){
  const f=fixture(t);
  f.flags[flag]=true;
  const result=await f.stage();
  assert.equal(result.status,'reconcile',flag);
  assert.equal(result.retry,false);
  f.flags[flag]=false;delete f.flags.blockRead;
  const again=await f.stage();
  assert.equal(again.status,flag==='reject'?'reconcile':flag==='corrupt'?'stopped':'ready',flag);
  assert.deepEqual(f.attempts,[f.ownerId]);
 }
});
