import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,copyFileSync,readFileSync,writeFileSync} from 'node:fs';
import {basename,join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {filename,init,hash,bind,inspect} from './work-ledger.mjs';
import {migrateMail} from './sender-migration.mjs';
import {senderSchema} from './sender-delivery.mjs';
import {senderMockExec} from './sender-channel-fixture.test.mjs';
import {counterName} from './ledger-lanes.mjs';
import {directoryDigest,render} from './workspace.mjs';
import connect from './ledger-host.cjs';
import writer from './ledger-writer.cjs';
import turn from './turn.cjs';
import policy from './project-policy.cjs';

const names=['開発統括','取締役会','業務改善室'],[lead,board,office]=names,stamp=policy.current().stamp;
const url=i=>'https://chatgpt.com/c/00000000-0000-0000-0000-'+String(i+1).padStart(12,'0');
function fixture(t,phase='active'){
 const file=mkdtempSync(join(tmpdir(),'isolated-host-')),store=new Map(),writes=[],reads=[];
 t.after(()=>rmSync(file,{recursive:true,force:true}));
 const set=(id,path,version=1)=>{
  const r={id,path,version,sha256:hash(readFileSync(path)),backing:id+version};store.set(id,r);return r;
 };
 const departments=names.map((name,i)=>{
  const path=join(file,filename(name));
  init(path,name);const db=new DatabaseSync(path);
  try{migrateMail(db);db.exec(senderSchema)}finally{db.close()}
  const receipt=set('ledger-'+i,path);
  return {name,file:filename(name),library_file_id:receipt.id,url:url(i),anchor:{version:1,sha256:receipt.sha256}};
 });
 const tree=render(departments.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n',{departments});
 const assignments=departments.map((d,i)=>({id:d.library_file_id,code:['統','役','改'][i]}));
 const epoch='b'.repeat(64),counters=[0,1].map(slot=>{
  const path=join(file,counterName(epoch,slot)),body={epoch,slot,next:{},pending:{},revision:0};
  writeFileSync(path,JSON.stringify({body,digest:hash(JSON.stringify(body))}));
  const {id,version,sha256}=set('counter-'+slot,path,0);
  return {id,version,sha256};
 });
 const index={mode:'direct',org_version:'1',org_sha256:hash(tree),org_directory_sha256:directoryDigest(tree,departments),
  cutover:{at:'t'},departments,lanes:{schema:2,epoch,counters},senderMode:{schema:1,phase,assignments,prior:assignments}};
 const idx=join(file,'Kuranoe-Work-Index.json'),org=join(file,'Kuranoe-Organization-Tree.md');
 writeFileSync(idx,JSON.stringify(index));writeFileSync(org,tree);set('idx',idx);set('tree',org);
 const service=senderMockExec(async({cmd})=>{
  try{return {exit_code:0,output:execFileSync('/bin/sh',['-c',cmd],{encoding:'utf8',stdio:'pipe'})}}
  catch(e){return {exit_code:1,output:String(e.stderr)}}
 });
 t.after(service.close);
 Object.assign(service,{compactTurn:true,ledgerVerifyById:true,
  mcp__codex_apps__library_search:async()=>({structuredContent:{results:[...store.values()].map(r=>({
   library_file_id:r.id,file_id:r.backing,version_id:String(r.version),name:basename(r.path)}))}}),
  mcp__codex_apps__library_replace_library_file:async ({file:src,library_file_id:id,expected_current_version:v})=>{
   assert.equal(store.get(id).version,v);
   const path=join(mkdtempSync(join(file,'server-')),basename(src));copyFileSync(src,path);
   set(id,path,v+1);writes.push(id);
   if(service.lose===writes.length)throw Error('unknown');
   return {structuredContent:{library_file_id:id,current_version_number:v+1,xattrs:[]}};
  }});
 const reader=async id=>{
  reads.push(id);const r=store.get(id);
  return {status:'succeeded',library_file_id:id,current_version_number:r.version,workspace_path:r.path,backing:r.backing,local_metadata_applied:true};
 };
 const actor=(i=0,origin={kind:'manual',designatedOwner:names[i],conversationUrl:url(i)})=>{
  const host=connect(service,reader,writer,import.meta.dirname,join(file,'operations.jsonl'),undefined,origin);
  const binding={who:names[i],url:url(i),ownerId:'ledger-'+i,pins:{idx:'idx',org:'tree'},stamp};
  return {...turn.outbox(host,binding),host,binding};
 };
 return {actor,service,store,writes,reads,path:i=>store.get('ledger-'+i).path};
}
const draft={caseId:'DEV-701',to:[office],subject:'確認',body:'架空の試験'};
const progress={job:'DEV-701',event:'reply-check',kind:'結果',text:'記録',state:'完了'};
test('common send, receive and reply use three saves per delivery, including progress',async t=>{
 const f=fixture(t),a=f.actor(),b=f.actor(2);
 const r=await a.send('DEV-701',office,draft.subject,draft.body,{progress});
 assert.equal(r.status,'verified');assert.equal(r.key,'DEV-701/統1');
 assert.equal(a.sent(r.key).progress,'verified');assert.equal(a.sent(r.key).stamps.length,2);
 assert.deepEqual(f.writes,['ledger-0','ledger-2','ledger-0']);
 assert.equal(inspect(f.path(2),office).pending.length,1);
 const rec=await b.host.runWhenFree({...b.binding,request:{action:'receiveMany',data:{
  items:[{key:r.key,digest:a.sent(r.key).digest,summary:'確認済み'}]}}});
 assert.equal(rec.status,'verified');assert.equal(inspect(f.path(2),office).pending.length,0);
 const reply=await b.send(r.key,lead,'回答','確認しました。',{progress,replies:[[r.key,lead]]});
 assert.equal(reply.key,'DEV-701/改1');assert.equal(reply.status,'verified');
 assert.equal(f.writes.length,7);
 assert.equal(f.reads.some(id=>id.startsWith('counter')||id==='ledger-1'),false);
 assert.equal(bind(lead,f.path(0)).read(reply.key).sender,office);
});
test('scheduled send uses same protocol with an independently pinned origin',async t=>{
 const f=fixture(t),origin={kind:'scheduled',plan:{owner:lead,targetUrl:url(0),taskId:'job-1',ownerId:'ledger-0'},
  run:{owner:lead,conversationUrl:url(0),taskId:'job-1',runId:'run-1'}};
 const a=f.actor(0,origin),request={action:'send',data:draft};
 const bad=f.actor(0,{...origin,run:{...origin.run,conversationUrl:url(2)}});
 await assert.rejects(bad.host.runWhenFree({...a.binding,request}));
 const r=await a.host.runWhenFree({...a.binding,request});
 assert.equal(r.status,'verified');assert.equal(r.delivery.key,'DEV-701/統1');
 assert.equal(f.writes.length,3);
});
test('lost receipt requires explicit recovery matching the persisted issue, never sends a duplicate',async t=>{
 const f=fixture(t),a=f.actor(),call=(recover,body=draft.body)=>a.host.dispatch({...a.binding,draft:{...draft,body},issue:true,progress,recover});
 f.service.lose=2;
 const r=await call();assert.equal(r.status,'reconcile');assert.equal(f.writes.length,2);
 await assert.rejects(call(r.operation,'changed'));assert.equal(f.writes.length,2);
 const next=await call(r.operation);assert.equal(next.status,'verified');
 assert.deepEqual(f.writes,['ledger-0','ledger-2','ledger-0']);
 assert.equal(next.delivery.key,'DEV-701/統1');
});
test('prepared phase fences sends and progress writes',async t=>{
 const f=fixture(t,'prepared'),a=f.actor();
 await assert.rejects(a.host.dispatch({...a.binding,draft}));
 await assert.rejects(a.host.runWhenFree({...a.binding,request:{action:'record',data:{records:[{...progress,expected:null}]}}}));
 assert.deepEqual(f.writes,[]);
});
test('successor recovers only the missing address and returns a verified version',async t=>{
 const f=fixture(t),a=f.actor();
 f.service.lose=2;
 const first=await a.host.dispatch({...a.binding,draft:{...draft,to:[office,board]},issue:true,progress});
 assert.equal(first.status,'reconcile');
 assert.deepEqual(f.writes,['ledger-0','ledger-2']);
 const project='g-p-'+'f'.repeat(32),target=url(10),name=lead+'2',href='https://chatgpt.com/g/'+project+'/c/'+target.split('/').at(-1);
 const observation={project,complete:true,prior:[url(0)],rows:[{name,href}],opened:{name,href,userMatched:true}};
 const succession={project,ownerId:a.binding.ownerId,successor:name,confirmedTitle:name,observation};
 const origin={kind:'manual',designatedOwner:lead,conversationUrl:target,succession};
 const b=f.actor(0,origin),scope={...a.binding,pending:true};
 const v=await b.host.successorRecovery({...scope,mode:'inspect'});
 assert.equal(v.status,'checked');assert.equal(v.pending.length,1);
 assert.equal(v.pending[0].operation,first.operation);assert.deepEqual(v.pending[0].missing,[board]);
 const c=f.actor(0,{...origin,succession:{...succession,expectedOffice:v.expectedOffice}});
 const outcome=await c.host.successorRecovery({...scope,mode:'resume',operation:first.operation});
 assert.equal(outcome.status,'verified');assert.equal(outcome.key,first.key);assert(outcome.version>0);
 assert.deepEqual(f.writes,['ledger-0','ledger-2','ledger-1','ledger-0']);
 assert.equal(outcome.deferred.status,'waiting');
});
