import test from 'node:test';
import assert from 'node:assert/strict';
import {join,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {execSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import connect from './ledger-host.cjs';
import writer from './ledger-writer.cjs';
import turn from './turn.cjs';
import directory from './directory-text.cjs';
import {audit} from './direct-ledger.mjs';
import {hash,init,filename,bind,jobVersion} from './work-ledger.mjs';
import {render,directoryDigest,folder,rejectConflict} from './workspace.mjs';
import {hydrate} from './ledger-lanes.mjs';
import {preflight} from './save-check.mjs';
const [lead,board,app,office]=['開発統括','取締役会','WalkHeading','業務改善室'];
const owners=[lead,board,app,office];
const record=job=>({action:'record',data:{records:[{job,event:'test-'+job,kind:'記録',state:'進行中',text:'試験',expected:null}]}});
const send={action:'send',data:{caseId:'DEV-700',number:1,to:[board,office],subject:'同報',body:'原文'}};
const read=p=>JSON.parse(readFileSync(p,'utf8'));
async function setup(t,seedHistory,section=''){
 const dir=mkdtempSync(join(tmpdir(),'lanes-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const deps=owners.map((name,i)=>{
  const file=filename(name);init(join(dir,file),name);
  return {name,url:'https://chatgpt.com/c/00000000-0000-0000-0000-'+String(i+1).padStart(12,'0'),file,library_file_id:name,version:1};
 });
 const tree=render(section+deps.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n',{departments:deps});
 const items=[];
 for(let i=1;i<=3;i++){
  const actor=bind(lead,join(dir,filename(lead))),key=actor.send({caseId:'DEV-701',number:i,to:[board,office],subject:'同報',body:'原文'+i});
  for(const to of [board,office])actor.deliver(key,to,join(dir,filename(to)));
  items.push({key,digest:actor.read(key).digest,summary:'便別 '+i});
 }
 seedHistory?.(dir,items);
 for(const d of deps)d.sha256=hash(readFileSync(join(dir,d.file)));
 const ix=audit({mode:'direct',cutover:{at:'t'},departments:deps,org_version:'1',org_sha256:hash(tree),
  org_directory_sha256:directoryDigest(tree,deps)},dir);
 const index=join(dir,'Kuranoe-Work-Index.json'),org=join(dir,'Kuranoe-Organization-Tree.md');
 writeFileSync(index,JSON.stringify(ix));writeFileSync(org,tree);
 const map=new Map(),writes=[],reads=[],events=[];
 function insert(id,path,version=1){map.set(id,{id,path,version,backing:id+version,sha256:hash(readFileSync(path))})}
 insert('idx',index);insert('org',org);
 for(const d of deps)insert(d.name,join(dir,d.file));
 const user=who=>({who,url:deps.find(r=>r.name===who).url,ownerId:who,pins:{idx:'idx',org:'org'},pending:true});
 const service={compactTurn:true,ledgerVerifyById:true,
  exec_command:async({cmd})=>{try{return {output:execSync(cmd,{encoding:'utf8',stdio:'pipe'}),exit_code:0}}
   catch(e){return {exit_code:1,output:String(e.stderr)}}},
  mcp__codex_apps__library_search:async()=>{events.push('versions');return {structuredContent:{results:[...map.values()].map(r=>({
   library_file_id:r.id,file_id:r.backing,version_id:service.noVersion===r.id?null:String(r.version),name:basename(r.path)}))}}},
  mcp__codex_apps__library_replace_library_file:async req=>{
   const {library_file_id:id,expected_current_version:v}=req;
   if(service.race===id){
    service.race=null;
    const r=map.get(id);insert(id,r.path,r.version+1);
   }
   if(v!==map.get(id).version||service.fail===id)return {isError:true,structuredContent:{}};
   if((id===board||id===office)&&service.requireOutbox)assert(bind(lead,map.get(lead).path).read('DEV-700/1'));
   insert(id,req.file,v+1);writes.push(id);events.push('save:'+id);
   if(service.ackOnly===id)service.badRead=id;
   if(service.wrongBytes===id){
    const different=join(mkdtempSync(join(dir,'altered-')),basename(req.file));writeFileSync(different,'not the submitted ledger');
    map.set(id,{...map.get(id),path:different});
   }
   if(service.loseAt===writes.length)throw Error('response lost');
   if(id===service.lose)throw Error('receipt lost');
   return {structuredContent:{library_file_id:id,current_version_number:v+1,xattrs:[]}};
  }};
 const reader=async id=>{
  reads.push(id);events.push('read:'+id);const r=map.get(id);
  if(service.badRead===id)throw Error('readback unavailable');
  return {status:'succeeded',library_file_id:id,current_version_number:r.version,workspace_path:r.path,backing:r.backing,local_metadata_applied:true};
 };
 reader.many=async ids=>{events.push('batch');return Promise.all(ids.map(reader))};
 const as=origin=>connect(service,reader,writer,import.meta.dirname,join(dir,'log'),undefined,origin);
 const host=as();
 const op=mode=>({...user(lead),mode,expected:map.get('idx').version,count:2});
 const seed=await host.laneAdmin(op('seed'));
 const ids=seed.files.map((p,i)=>{insert('seq'+i,p,0);return 'seq'+i});
 await host.laneAdmin({...op('activate'),ids});
 assert.deepEqual(writes.splice(0),['idx']);
 const snapshot=()=>host.laneSnapshot(user(lead)),rollback=()=>host.laneAdmin(op('rollback'));
 const apply=(who,request)=>host.runWhenFree({...user(who),request});
 events.length=reads.length=0;
 return {dir,items,map,host,writes,reads,user,service,as,snapshot,rollback,apply,op,events,mail:turn.outbox(host,user(lead))};
}
test('独立した二部署が各3便を受領・記録。版の一括照合は変更部署だけ再取得し、切戻しで履歴を維持',async t=>{
 const x=await setup(t);
 await x.snapshot();x.reads.length=0;
 await x.snapshot();assert.deepEqual(x.reads,['idx','org']);
 const results=await Promise.all([board,office].map(n=>x.apply(n,{action:'receiveMany',data:{items:x.items,records:record('DEV-892').data.records}})));
 assert(results.every(r=>r.status==='verified'));assert.deepEqual(x.writes.sort(),[board,office].sort());
 x.reads.length=0;
 const snap=await x.snapshot();
 assert.equal(read(snap.path).pending,0);assert.deepEqual(x.reads.sort(),['idx','org',board,office].sort());
 const view=await x.host.inspectTurn({...x.user(board),purpose:'resume'});
 assert.equal(read(view.path).pending,0);
 const list=await x.host.inspectTurn({...x.user(board),purpose:'overview'});
 assert(read(list.path).overview);
 await assert.rejects(x.apply(board,{action:'receiveMany',data:{items:x.items}}));
 const exp=await x.host.laneAdmin(x.op('export'));
 assert.equal(read(join(exp.dir,'Kuranoe-Work-Index.json')).received,6);
 await x.rollback();assert.equal(read(x.map.get('idx').path).received,6);
 assert.equal((await x.apply(app,record('DEV-562'))).status,'verified');
});
test('交代の最終点検は完了後の受領を全月から順序どおり抽出し、別案件・未受領・古い版を区別する',async t=>{
 const job='DEV-701',x=await setup(t,(dir,items)=>{
  const owner=bind(board,join(dir,filename(board)));
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2024,0,10)});
  try{
   const receive=({key,summary,digest})=>owner.receive(key,summary,digest);
   receive(items[0]);
   owner.record({...record(job).data.records[0],state:'完了'});
   receive(items[1]);
   owner.record(record('DEV-702').data.records[0]);
  }finally{t.mock.timers.reset()}
 });
 const inspect=async(who=board,purpose='resume')=>read((await x.host.inspectTurn({...x.user(who),purpose})).path);
 const first=await inspect();
 assert.equal(first.resume.predecessor,null);
 const version=first.jobs.find(j=>j.job===job).version;
 const row=key=>({key,job,assignee:board,version});
 assert.deepEqual(first.resume.receiptReview,[row('DEV-701/2')]);
 assert.deepEqual(first.resume.finished,[]);
 assert.equal(first.pending,1);
 assert.deepEqual((await inspect(office)).resume.receiptReview,[]);
 assert.equal((await inspect(board,'check')).resume,undefined);
 assert.equal(x.writes.length,0);
 await x.apply(board,{action:'receiveMany',data:{items:[x.items[2]]}});
 const second=await inspect();
 assert.equal(second.jobs.some(j=>j.job===job),false);
 assert.deepEqual(second.resume.receiptReview,[row('DEV-701/2'),row('DEV-701/3')]);
 assert.deepEqual(second.resume.finished,[]);
 const update=record(job),decision=update.data.records[0];
 Object.assign(decision,{event:'review-after-receipt',state:'完了'});
 await assert.rejects(x.apply(board,update));
 assert.deepEqual((await inspect()).resume.receiptReview,second.resume.receiptReview);
 decision.expected=second.resume.receiptReview[0].version;
 assert.equal((await x.apply(board,update)).status,'verified');
 const final=await inspect();
 assert.deepEqual(final.resume.receiptReview,[]);
 assert.deepEqual(final.resume.finished,[job]);
});
test('交代の完了根拠は自部署の最新結果に限り、担当替え・結果なし・古い完了行を除く',async t=>{
 const x=await setup(t,dir=>{
  const path=join(dir,filename(board)),owner=bind(board,path);
  const finish=(job,assignee=board)=>owner.record({...record(job).data.records[0],state:'完了',assignee});
  finish('DEV-710');
  finish('DEV-711',office);
  finish('DEV-712');
  owner.record({...record('DEV-712').data.records[0],event:'reopened'});
  const db=new DatabaseSync(path);
  try{
   db.exec("UPDATE jobs SET state='完了' WHERE job='DEV-712'");
   db.prepare("INSERT INTO jobs(job,state,assignee) VALUES('DEV-713','完了',?)").run(board);
  }finally{db.close()}
 });
 const result=read((await x.host.inspectTurn({...x.user(board),purpose:'resume'})).path);
 assert.deepEqual(result.resume.finished,['DEV-710']);
 assert.deepEqual(result.resume.receiptReview,[]);
 assert.equal(x.writes.length,0);
});
test('送信控え先行・先頭宛先の停止・後続の保存・別部署の記録・不足分の照合再開',async t=>{
 const x=await setup(t);x.service.requireOutbox=true;x.service.fail=board;
 const a=await x.apply(lead,send);assert.equal(a.status,'reconcile');assert.equal(x.writes.length,3);
 assert.deepEqual(x.writes.slice(1),[lead,office]);
 const saved=x.map.get(office);
 assert.equal((await x.host.observeReservation(x.user(lead))).phase,'reserved');
 assert.equal((await x.host.sequence({...x.user(app),caseId:'DEV-700'})).status,'reconcile');
 assert.equal((await x.host.sequence({...x.user(app),caseId:'DEV-701'})).number,4);
 const s=await x.snapshot();assert.equal(s.pending[0].id,a.operation);
 await assert.rejects(x.rollback());
 assert.equal((await x.apply(app,record('DEV-991'))).status,'verified');
 assert.equal((await x.apply(app,send)).status,'reconcile');
 x.service.fail=null;
 const resume=request=>x.host.resumeOwn({...x.user(lead),request,expected:a.operation});
 await assert.rejects(resume({...send,data:{...send.data,body:'改変'}}));
 const r=await resume(send);assert.equal(r.status,'verified');assert.equal(r.delivery.key,'DEV-700/1');
 assert.equal(x.map.get(office),saved);assert.equal(x.writes.filter(id=>id===lead).length,1);
 assert.equal((await resume(send)).status,'verified');
 assert.equal((await x.host.observeReservation(x.user(lead))).phase,'clear');
 assert.equal((await x.host.syncDirectory(x.user(lead))).status,'current');
 assert.equal((await x.host.syncDirectory({...x.user(board),publish:true})).status,'current');
 assert.equal(x.writes.includes('idx'),false);assert.equal(read((await x.snapshot()).path).nextNumbers['DEV-700'],2);
 await x.rollback();
});
test('応答喪失と旧版の照合。誤った担当・旧版書込・版偽装・本文破損を拒否',async t=>{
 const x=await setup(t);x.service.lose=lead;
 const a=await x.apply(lead,send);assert.equal(a.status,'reconcile');
 assert.equal(x.writes.length,2);x.service.lose=null;
 const base=x.map.get('idx'),tree=x.map.get('org'),ix=read(base.path);
 assert.equal(preflight({...x.user(lead),base,tree,request:send}).status,'lanes');
 assert(!ix.departments.some(d=>Number.isSafeInteger(d.version)));
 await assert.rejects(x.host.runWhenFree({...x.user(lead),ownerId:app,request:send}));
 const r=await x.host.resumeOwn({...x.user(lead),expected:a.operation,request:send});
 assert.equal(r.status,'verified');assert.equal(x.writes.filter(n=>n===lead).length,1);
 const d=ix.departments[0],live=x.map.get(lead);
 assert.throws(()=>hydrate(ix,d,{...live,version:live.version+1}));
 const raw=readFileSync(live.path);raw[72]^=1;const changed=join(x.dir,basename(live.path));writeFileSync(changed,raw);
 assert.throws(()=>hydrate(ix,d,{...live,path:changed,sha256:hash(raw)}));
});
test('自部署保存の応答喪失は記録を再実行せず照合。旧版から再保存しない',async t=>{
 const x=await setup(t),request=record('DEV-911');x.service.lose=lead;
 const a=await x.apply(lead,request);assert.equal(a.status,'reconcile');
 const retry={...x.user(lead),expected:a.operation,request};
 await assert.rejects(x.host.resumeOwn({...retry,request:record('DEV-999')}));
 assert.equal((await x.host.resumeOwn(retry)).status,'verified');
 assert.deepEqual(x.writes,[lead]);
});
test('別案件への同時発便。対象が異なれば双方が完了し、同じ便番号を二重に発行しない',async t=>{
 const x=await setup(t);
 const to=(caseId,who)=>({...send,data:{...send.data,caseId,to:[who]}});
 const a=to('DEV-700',board),b=to('DEV-775',office);
 const results=await Promise.all([x.apply(lead,a),x.apply(app,b)]);
 assert(results.every(r=>r.status==='verified'));
 assert.equal(x.writes.length,8);
 assert(!x.writes.includes('idx'));
 await assert.rejects(x.apply(app,a));
 const snap=await x.snapshot();
 assert.equal(snap.pending.length,0);assert.equal(read(snap.path).letters,5);
 await x.rollback();
});

test('版番号欠落時に該当ファイルだけを再読し、確定前にも再検証。欠落を0と推定しない',async t=>{
 const x=await setup(t);
 await x.snapshot();
 x.service.noVersion='seq0';
 x.reads.length=0;
 const result=await x.snapshot();
 assert.equal(result.fetched,1);
 assert.deepEqual(x.reads,['idx','org','seq0','seq0']);
 x.service.noVersion=board;
 assert.equal((await x.apply(lead,send)).status,'verified');
 const changed=await x.snapshot();
 assert.equal(changed.fetched,4);
 assert.equal(read(changed.path).nextNumbers['DEV-700'],2);
 const bad=x.map.get(board);
 x.map.set(board,{...bad,version:0});
 await assert.rejects(x.snapshot());
});

const sample=['DEV-701/3','確認結果','確認した原文を保持し、次回の処理に引き継ぎます。'];
async function trial(t,compact,to){
 const x=await setup(t),[parent,subject,body]=sample,caseId='DEV-701';
 const start=Date.now();
 let request,result;
 if(compact){
  request=[parent,to,subject,body];
  result=await x.mail.send(...request);
  assert.deepEqual(result,{status:'verified',key:'DEV-701/4'});
 }else{
  const seq=await x.host.sequence({...x.user(lead),caseId});
  const plan={action:'send',data:{caseId,number:seq.number,to,subject,body,parents:[parent]}};
  request=[caseId,plan];
  const r=await x.apply(lead,plan);
  assert.equal(r.status,'verified');
  result=[seq,{status:r.status,attempt:r.attempt,delivery:r.delivery,operation:r.operation,indexVersion:r.done.version,
   ownerVersion:r.versions[lead].version}];
 }
 const elapsedMs=Date.now()-start,receipt=compact?x.mail.sent(result.key):result[1].delivery;
 const chars=obj=>Array.from(JSON.stringify(obj)).length;
 const {reads,writes,events}=x;
 const metrics={compact,recipients:to.length,inputChars:chars(request),outputChars:chars(result),files:reads.length,
  batches:events.filter(e=>e==='batch').length,versions:events.filter(e=>e==='versions').length,saves:writes.length,elapsedMs};
 assert.equal(writes.length,to.length+3);
 assert(!writes.includes('idx'));
 const seen=events.indexOf('read:'+lead,events.indexOf('save:'+lead)+1);
 assert(seen>0);
 for(const name of to){
  assert(events.indexOf('save:'+name)>seen);
  assert.equal(receipt.original,bind(name,x.map.get(name).path).read(receipt.key).original);
 }
 if(compact){
  const a=receipt.stats;
  assert.equal(a.save.count,writes.length);assert.equal(a.readback.count,writes.length);
  assert.equal(a.fetch.count+a.readback.count,reads.length);
  assert.equal(a.wait.count,0);assert(a.versions.count&&a.verify.count);
  metrics.phases=a;
 }
 assert.equal((await x.snapshot()).pending.length,0);
 return metrics;
}
test('便45 同じ返信の番号照会から確定までの入出力文字数、取得・版照合・保存・再読・待機を比較',async t=>{
 for(const to of [[board],[board,office]]){
  const before=await trial(t,false,to),after=await trial(t,true,to);
  console.log('dispatch-comparison '+JSON.stringify([before,after]));
  assert(after.inputChars<before.inputChars&&after.outputChars<before.outputChars);
  assert.equal(before.files-after.files,4);assert.equal(before.saves,after.saves);
 }
});
test('便45 不正な番号・本人宛・未知の親便・別部署の保存先を拒否。並び替えた同報も二重に出さない',async t=>{
 const x=await setup(t),[ref,sub,body]=sample;
 for(const args of [['DEV-701/90',board],['DEV-701/0',board],[ref,lead],[ref,[board,board]],[ref,[]]])
  await assert.rejects(x.mail.send(...args,sub,body));
 const invalid=await x.mail.send(ref,'非登録',sub,body);
 assert.equal(invalid.status,'invalid_input');assert.equal(invalid.executed,false);
 assert.equal(invalid.diagnostic,'recipient_not_registered');assert.deepEqual(invalid.invalidRecipients,['非登録']);
 await assert.rejects(x.host.dispatch({...x.user(lead),ownerId:board,draft:send.data}));
 await assert.rejects(x.host.dispatch({...x.user(lead),draft:send.data}));
 assert.deepEqual(x.writes,[]);
 const r=await x.mail.send(ref,[board,office],sub,body);
 assert.equal(r.status,'verified');
 assert.equal((await x.mail.send(ref,[office,board],sub,body)).status,'already_sent');
 assert.equal(x.writes.length,5);
});
test('便45 保存応答は再読証明を代替しない。控えの再読不能時は未配信、原要求からのみ再開',async t=>{
 const x=await setup(t);x.service.ackOnly=lead;
 const r=await x.mail.send('DEV-700',board,'報告','本文');
 assert.equal(r.status,'reconcile');assert.equal(r.retry,false);
 assert.equal(x.writes.length,2);assert(!x.writes.includes(board));
 const request=read(join(x.dir,'send-'+r.operation+'.json'));
 x.service.badRead=null;
 const fixed=await x.host.resumeOwn({...x.user(lead),expected:r.operation,request});
 assert.equal(fixed.status,'verified');assert.equal(x.writes.filter(n=>n===lead).length,1);
 assert.equal(x.writes.filter(n=>n===board).length,1);
});
test('便45 予約・控え・宛先・確定の各応答喪失で番号の付け直しと再配信を防止',async t=>{
 for(const at of [1,2,3,4]){
  const x=await setup(t);x.service.loseAt=at;
  const args=['DEV-700',board,'送信','失われた応答'];
  const a=await x.mail.send(...args);
  assert.equal(a.status,'reconcile');assert.equal(x.writes.length,at);
  const req=read(join(x.dir,'send-'+a.operation+'.json'));
  const again=await x.mail.send(...args);
  assert.equal(again.status,at===4?'already_sent':'reconcile');
  assert.equal(x.writes.length,at);
  const res=await x.host.resumeOwn({...x.user(lead),request:req,expected:a.operation});
  assert.equal(res.status,'verified');assert.equal(x.writes.length,4);
  assert.equal((await x.snapshot()).pending.length,0);
 }
});
test('便45 宛先の版競合時に他宛先を保持。予約未確定時は別の内容で再開しない',async t=>{
 const x=await setup(t);x.service.race=board;
 const r=await x.mail.send('DEV-700',[board,office],'結果','報告本文');
 assert.equal(r.status,'reconcile');
 assert(!x.writes.includes(board));assert(x.writes.includes(office));
 const req=read(join(x.dir,'send-'+r.operation+'.json'));
 await assert.rejects(x.host.resumeOwn({...x.user(lead),request:{...req,data:{...req.data,body:'改変'}},expected:r.operation}));
 assert.equal(x.writes.filter(n=>n===office).length,1);
});
test('便45 正しい版の保存応答でも現物の相違を拒否し、控えの次へ進まない',async t=>{
 const x=await setup(t);x.service.wrongBytes=lead;
 const r=await x.mail.send('DEV-700',board,'保存','応答の版は一致');
 assert.equal(r.status,'reconcile');assert.equal(x.writes.length,2);
 assert(!x.writes.includes(board));
});
test('便45 未使用採番の版が検索で欠けても固定IDから再検証し、同報で別宛先への取り違えなし',async t=>{
 const x=await setup(t);
 x.service.noVersion=(await import('./ledger-lanes.mjs')).sequence({...x.user(lead),caseId:'DEV-701',base:x.map.get('idx'),tree:x.map.get('org')}).id;
 const r=await x.mail.send('DEV-701/3',[board,office],'確認','原文');
 assert.equal(r.status,'verified');
 const receipt=x.mail.sent(r.key);
 assert.deepEqual(receipt.stamps.map(a=>a[0]),[lead,board,office]);
 assert.equal(receipt.stats.readback.count,5);assert(receipt.stats.fetch.count>6);
 assert.equal(x.writes.includes(app),false);
 assert.equal((await x.snapshot()).pending.length,0);
});
test('便45 同一案件・同一版の同時予約は片方だけ確定、同一宛先に1件',async t=>{
 const x=await setup(t),args=['DEV-700',office,'競合','同時送信'];
 const results=await Promise.all([x.mail.send(...args),x.mail.send(...args)]);
 assert.equal(results.filter(r=>r.status==='verified').length,1);
 assert.equal(x.writes.length,4);
 assert.equal(x.writes.filter(n=>n===office).length,1);
 assert.equal((await x.snapshot()).pending.length,0);
});

// Same disposable direct ledgers, transfer metadata, operations and replies.
// The generated host expression only contains committed runtime sources.
import {copyFileSync,mkdirSync,readdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
async function callFixture(t,mode){
 const x=await setup(t),binding=x.user(mode==='normal'?app:office);
 const repo=join(x.dir,'repo'),dir=join(repo,'tools'),privateDir=join(x.dir,'private');
 mkdirSync(dir,{recursive:true});
 for(const n of readdirSync(import.meta.dirname).filter(n=>['PROJECT-RULES.md','WORK-LEDGER.md'].includes(n)||
   /\.(py|mjs|cjs)$/.test(n)&&!n.endsWith('.test.mjs')))copyFileSync(join(import.meta.dirname,n),join(dir,n));
 copyFileSync(join(import.meta.dirname,'../COMMON-DEVELOPMENT.md'),join(repo,'COMMON-DEVELOPMENT.md'));
 const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8'}).trim();
 git('init','-q','-b','main');git('add','tools','COMMON-DEVELOPMENT.md');
 git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture');
 git('remote','add','origin','.');
 const stamp=execFileSync(process.execPath,[join(dir,'project-policy.cjs'),'stamp'],{encoding:'utf8'}).trim();
 const tools={...x.service,mcp__codex_apps__library_prepare_materialize:async({items,destination})=>{
  const transfers=items.map(({library_file_id:id})=>{
   const r=x.map.get(id),name=basename(r.path),path=join(destination.directory,name);
   copyFileSync(r.path,path);
   execFileSync('python3',['-c',"import os,sys; p,i,v=sys.argv[1:];os.chmod(p,0o600);os.setxattr(p,'user.library-file-id',i.encode());os.setxattr(p,'user.library-file-version',v.encode())",path,id,String(r.version)]);
   return {library_file_id:id,current_version_number:r.version,file_id:r.backing,file_name:name,workspace_path:path};
  });
  return {structuredContent:{transfers}};
 }};
 // Include real unchanged jobs on every boundary, plus three originals on receipt.
 const seed=Array.from({length:4},(_,i)=>({...record('DEV-'+(900+i)).data.records[0],
  next:'機器の確認後に再開',hold:'端末待ち',resume:'試験結果の到着',state:'確認待ち'}));
 assert.equal((await x.apply(binding.who,{action:'record',data:{records:seed}})).status,'verified');
 x.writes.length=0;
 const cache=new Map(),store=(k,v)=>cache.set(k,structuredClone(v)),load=k=>structuredClone(cache.get(k));
 const settings={privateDir,binding,stamp,origin:{kind:'manual',designatedOwner:binding.who,conversationUrl:binding.url}};
 const cmd='git -C '+repo+' fetch -q origin main && git -C '+repo+' show FETCH_HEAD:tools/turn-bundle.py | python3 -I - '+repo;
 const make=async()=>{
  const r=await tools.exec_command({cmd});assert.equal(r.exit_code,0);
  store('K',r.output);return reopen();
 };
 const reopen=()=>Function('tools','store','load','return '+load('K'))(tools,store,load);
 const summaries=Object.fromEntries(x.items.map(item=>[item.key,item.summary]));
 return {x,settings,repo,tools,make,reopen,summaries,store,load,cache};
}
test('便47 短い入口で3便の原文、別呼出しからの一括受領・進捗・返信、保存証跡、終了確認を維持',async t=>{
 const f=await callFixture(t,'new'),{settings,x,summaries}=f,k=await f.make();
 const first=await k.begin('２',settings);
 assert.equal(first.status,'checked',JSON.stringify(first));assert.equal(first.pending,3);assert.ok(first.detail.includes('登録順'));
 assert.deepEqual(first.letters.map(l=>l.original),x.items.map(i=>bind(office,x.map.get(office).path).read(i.key).original));
 const again=f.reopen();
 const waiting={...record('DEV-925').data.records[0],state:'確認待ち'};
 const badReceipt=await again.receive(summaries,[waiting]);
 assert.equal(badReceipt.status,'invalid_input');assert.equal(badReceipt.executed,false);
 assert.deepEqual(badReceipt.errors.map(e=>e.field),['hold','resume']);
 assert.equal(x.writes.length,0);
 const receipt=await again.receive(summaries);
 assert.equal(receipt.status,'verified',JSON.stringify(receipt));assert.equal(receipt.proof,1);
 assert.equal(again.read(1).receipt.ownerVersion,x.map.get(office).version);
 assert.equal((await k.receive(summaries)).status,'stopped');
 const more=f.reopen();assert.equal((await more.after()).pending,0);
 const writesBefore=x.writes.length,badRecord=await more.record([waiting]);
 assert.equal(badRecord.status,'invalid_input');assert.equal(badRecord.executed,false);
 assert.equal(x.writes.length,writesBefore);
 const saved=await more.record([{...waiting,hold:'端末の確認待ち',resume:'実測の到着時'}]);
 assert.equal(saved.status,'verified',JSON.stringify(saved));
 const sent=await more.send('DEV-701/3',lead,sample[1],sample[2]);
 assert.equal(sent.status,'verified',JSON.stringify(sent));assert.equal(sent.key,'DEV-701/4');
 assert.equal(sent.original,bind(lead,x.map.get(lead).path).read(sent.key).original);
 assert.equal(more.read(sent.proof).receipt.rechecked,true);
 const end=await more.end();assert.equal(end.pending,0);assert.equal(end.jobs.length,1);
 assert.equal(end.jobs[0].job,'DEV-925');assert.equal((await f.reopen().receive(summaries)).status,'stopped');
 assert.equal(x.writes.length,6);
});
test('便47 設定印・番号選択・一覧・別担当・再起動・直前の新着は未確認のまま書き込まない',async t=>{
 const f=await callFixture(t,'normal'),{x,settings}=f,k=await f.make();
 assert.equal((await k.begin('２',{...settings,stamp:'a'.repeat(64)})).status,'unconfirmed');
 assert.equal((await k.record([])).status,'stopped');
 assert.equal((await k.begin('２',{...settings,binding:{...settings.binding,ownerId:board}})).status,'unconfirmed');
 for(const [word,options,command] of [['２',{awaitingNumber:true},'selection'],['1',{},'other'],['次',{quoted:true},'other'],
  ['２。',{awaitingNumber:true},'selection'],['一覧。',{},'overview'],['次。',{inEnvelope:true},'other'],['次。。',{},'other']]){
  const s=await k.begin(word,{...settings,...options});assert.equal(s.command,command);
  assert.equal((await k.send('DEV-701',board,'不可','不可')).status,'stopped');
  assert.equal((await k.record(record('DEV-950').data.records)).status,'stopped');
  assert.equal((await k.receive({})).status,'stopped');
  const end=await k.end();assert.equal(end.pending,0);if(command==='overview')assert.ok(end.overview);
 }
 assert.equal(x.writes.length,0);
 assert.equal((await k.begin('次',settings)).pending,0);
 const mail=await x.mail.send('DEV-701',app,'追加','新着原文');
 assert.equal(mail.status,'verified');
 const changed=await f.reopen().record(record('DEV-960').data.records);
 assert.equal(changed.status,'review');assert.equal(changed.executed,false);
 assert.equal(changed.check.pending,1);assert.match(changed.check.letters[0].original,/新着原文/);
 assert.equal(x.writes.length,4);
 f.cache.clear();const fresh=await f.make();
 assert.equal((await fresh.receive({[mail.key]:'確認'})).status,'stopped');
 const view=await fresh.begin('　次。 ',settings);assert.equal(view.command,'next');assert.deepEqual(view.letters,changed.check.letters);
 assert.equal((await fresh.receive({[mail.key]:'確認'})).status,'verified');
 const late=await x.mail.send('DEV-701',app,'追加2','最後の新着');
 const latest=await fresh.end();assert.equal(latest.letters[0].key,late.key);
 assert.equal((await fresh.receive({[late.key]:'再確認'})).status,'verified');
 assert.equal((await fresh.end()).pending,0);
});
test('便47 受領先の保存応答喪失と送達途中の失敗を区別し証拠を保持、再送しない',async t=>{
 for(const mode of ['receive','send']){
  const f=await callFixture(t,mode==='send'?'normal':'new'),{x,settings}=f,k=await f.make();
  assert.equal((await k.begin('次',settings)).status,'checked');
  x.service.loseAt=mode==='send'?3:1;
  const run=target=>mode==='send'?target.send('DEV-721',office,'試験','応答喪失'):target.receive(f.summaries);
  const result=await run(k);
  assert.equal(result.status,'reconcile');assert.equal(result.retry,false);
  assert.equal(result.pending,undefined);assert.match(result.operation,/^[a-f0-9]{64}$/);
  const detail=k.read('failure');assert.equal(detail.step,mode);assert.match(detail.recovery,/再送禁止/);
  const before=x.writes.slice();assert.equal(before.length,x.service.loseAt);
  assert.equal((await run(f.reopen())).status,'stopped');assert.deepEqual(x.writes,before);
 }
});
test('便47 受領確認後に再読が失敗しても成功や0件を表示しない',async()=>{
 const {default:entry}=await import('./turn-call.cjs');
 let state;
 const receipt={status:'verified',ownerVersion:2,operation:'a'.repeat(64)};
 const session={version:'v',view:{status:'checked',command:'next',pending:1,letters:[{key:'DEV-701/3',original:'本文'}],jobs:[]},
  proof:()=>({owner:true,cursor:'c',closed:false}),receive:async()=>receipt,after:async()=>{throw Error('private transfer')}};
 const k=entry({revision:'x',open:async()=>({begin:async()=>session}),store:(key,s)=>state=s,load:()=>state});
 assert.equal((await k.begin('次',{})).pending,1);
 const r=await k.receive({'DEV-701/3':'確認'});
 assert.equal(r.status,'partial');assert.equal(r.committed,true);assert.equal(r.pending,undefined);
 assert.equal(k.read(1).receipt.operation,receipt.operation);
 assert.equal(k.read('view').status,'unconfirmed');assert(!JSON.stringify(k.read('failure')).includes('private transfer'));
 assert.equal((await k.receive({})).status,'stopped');
});

test('便49 監視は毎回観測し確定した不変ファイルだけ取得を省く。欠落・競合・別担当・保存失敗を分離',async t=>{
 const x=await setup(t),observe=()=>x.host.observeReservation(x.user(lead));
 const first=await observe();assert.equal(first.phase,'clear');
 assert.equal(x.reads.length,9);x.reads.length=0;
 assert.deepEqual(await observe(),first);
 assert.deepEqual(x.reads,['idx','org','idx']);
 await x.apply(app,record('DEV-915'));x.reads.length=0;
 assert.deepEqual(await observe(),first);assert.deepEqual(x.reads,['idx','org',app,'idx']);
 x.service.noVersion=board;x.reads.length=0;
 assert.deepEqual(await observe(),first);assert.deepEqual(x.reads,['idx','org',board,'idx']);
 delete x.service.noVersion;
 await assert.rejects(x.host.observeReservation(x.user(office)));
 x.reads.length=0;assert.equal((await observe()).phase,'clear');
 assert.equal(x.reads.length,9);
 x.service.loseAt=x.writes.length+1;
 const partial=await x.mail.send('DEV-700',board,'監視','原文');
 assert.equal(partial.status,'reconcile');
 assert.equal((await observe()).phase,'reserved');x.reads.length=0;
 assert.equal((await observe()).phase,'reserved');assert.equal(x.reads.length,9);
});
test('便49 集計の再利用は登録・所有者・版・本文一致で、未受領列は常に再計算',async t=>{
 const x=await setup(t),initial=await x.snapshot(),again=await x.snapshot();
 assert.equal(initial.reused,0);assert(again.reused>0&&again.reused<=2);
 assert.deepEqual({...read(again.path),recorded:0},{...read(initial.path),recorded:0});
 await x.apply(app,record('DEV-916'));
 const changed=await x.snapshot();assert.equal(changed.reused,again.reused-1);
 assert.equal(read(changed.path).departments.find(d=>d.name===app).progress[0].job,'DEV-916');
 const other=await x.host.laneSnapshot(x.user(office));assert.equal(other.reused,0);
 const prev=await x.snapshot();assert.equal(prev.reused,0);
 const frozen=Date.now;const now=frozen();
 let elapsed;
 try{
  Date.now=()=>now+61000;
  elapsed=await x.snapshot();
 }finally{Date.now=frozen}
 assert.equal(elapsed.reused,0);
 const file=x.map.get(lead).path,before=readFileSync(file);
 try{
  writeFileSync(file,Buffer.from('broken'));await assert.rejects(x.snapshot());
 }finally{writeFileSync(file,before)}
 assert.equal((await x.snapshot()).reused,0);
});
test('便49 不変の空受信でも月別照合を実行。新着・取得不能・別の設定印で短絡しない',async t=>{
 const f=await callFixture(t,'normal'),{settings,tools,x}=f,exec=tools.exec_command;
 let queries=0,hits=0,broken=false;
 tools.exec_command=async a=>{
  const r=await exec(a);
  if(a.cmd.includes('turn-view.mjs')&&a.cmd.includes(' reuse ')){
   queries++;
   if(broken)return {exit_code:1,output:''};
   if(r.output.includes('"same":true'))hits++;
  }
  return r;
 };
 const k=await f.make();
 const first=await k.begin('２',{...settings,compact:true});
 assert.equal(first.jobRows.length,4);assert.equal(k.read('view').jobs.length,4);
 const last=await k.end();assert.equal(last.pending,0);assert(queries>0);assert.equal(hits,1);
 const fresh=await k.begin('２',settings);assert.equal(fresh.jobs.length,4);assert.equal(hits,1);
 const sent=await x.mail.send('DEV-701',app,'途中','照合対象');
 assert.equal((await k.end()).letters[0].key,sent.key);
 assert.equal((await k.receive({[sent.key]:'確認'})).status,'verified');
 assert.equal((await k.end()).pending,0);
 assert.equal((await k.begin('次',{...settings,stamp:'0'.repeat(64)})).status,'unconfirmed');
 const s=await k.begin('次',settings);assert.equal(s.pending,0);
 broken=true;tools.mcp__codex_apps__library_prepare_materialize=async()=>{throw Error('offline')};
 const stableHits=hits;
 const failed=await f.reopen().end();
 assert.equal(failed.status,'unconfirmed');assert.equal(failed.pending,undefined);
 assert.equal(hits,stableHits);
});
test('便64 分が進んでも一覧の業務内容が同じなら最新の時刻だけを添える。再接続時も照合は2回',async t=>{
 const f=await callFixture(t,'normal'),{settings,x,tools}=f,k=await f.make();
 const opt={...settings,compact:true},exec=tools.exec_command;
 let clock='2026-01-01T14:59:59.000Z',checks=0;
 const stub=join(x.dir,'clock.cjs');
 writeFileSync(stub,"Date.now=()=>Date.parse(process.env.SAMPLE_CLOCK)");
 tools.exec_command=async a=>{
  if(!a.cmd.includes('turn-view.mjs'))return exec(a);
  const r=await exec({...a,cmd:"SAMPLE_CLOCK="+clock+" NODE_OPTIONS='--require="+stub+"' "+a.cmd});
  if(!r.exit_code){
   const v=JSON.parse(r.output);
   if((typeof v==='string'?read(v):v?.inline)?.overviewChecked)checks++;
  }
  return r;
 };
 const start=await k.begin('一覧',opt);
 assert.equal(start.status,'checked');assert.ok(start.overview.includes('全担当'));
 assert.equal(k.read('view').overviewChecked,clock);assert.equal(start.overviewChecked,undefined);assert.equal(start.overviewDigest,undefined);
 clock='2026-01-01T15:00:00.000Z';
 const end=await f.reopen().end();
 assert.equal(end.sameOverview,true);assert.equal(end.overview,undefined);assert.equal(end.overviewChecked,clock);
 assert.match(k.read('view').overview,/01-02 00:00/);
 assert.equal(checks,2);assert.equal(x.writes.length,0);
 assert.equal((await f.reopen().end()).status,'stopped');
 // A letter arriving between the two reads must be visible after reconnect.
 const next=await k.begin('一覧',opt);assert.ok(next.overview);
 const sent=await x.mail.send('DEV-701',app,'追加','回答期限　2026-01-02 00:02');
 assert.equal(sent.status,'verified');
 const last=await f.reopen().end();assert.equal(last.pending,1);assert(!last.sameOverview);
 assert.match(last.overview,/追加/);assert.equal(x.writes.length,4);
 assert.equal(checks,4);
 const before=await k.begin('一覧',opt);assert.match(before.overview,/24時間以内/);
 clock='2026-01-01T15:02:00.000Z';
 const due=await k.end();assert.match(due.overview,/期限到来/);assert(!due.sameOverview);
 assert.equal(checks,6);
 await k.begin('一覧',opt);
 clock='2026-01-01T15:01:59.000Z';
 const fallback=await f.reopen().end();
 assert.ok(fallback.overview);assert(!fallback.sameOverview);
 await k.begin('一覧',opt);
 tools.mcp__codex_apps__library_prepare_materialize=async()=>{throw Error('offline')};
 const fail=await f.reopen().end();
 assert.equal(fail.status,'unconfirmed');assert(!fail.sameOverview);
});

import {generateKeyPairSync} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {handoverRequest} from './work-ledger.mjs';
import {acquisitionSink,attest,boardWorker} from './handover-auto.mjs';

async function automatic(t){
 const x=await setup(t),{host,user,map,dir}=x;
 const keys=generateKeyPairSync('ed25519'),project='g-p-'+'a'.repeat(32),at=Date.now();
 const db=new DatabaseSync(join(dir,'board.sqlite'));t.after(()=>db.close());
 const packets=new Map(),binding=user(board),box=turn.outbox(host,binding);
 const grant={enabled:true,publicKey:keys.publicKey,scope:'app-v1',ownerId:app,from:user(app).url,previous:'ナビ1'};
 const issuer={privateKey:keys.privateKey,who:app,scope:grant.scope,ownerId:app,project};
 const target=i=>'https://chatgpt.com/c/00000000-0000-0000-0000-'+String(100+i).padStart(12,'0');
 const config={db,project,binding,grantFor:n=>n===app?grant:null,now:()=>at,read:async id=>map.get(id),
  packetFor:k=>packets.get(k),turn:{send:box.send,syncDirectory:plan=>host.syncDirectory({...binding,...plan})}};
 const start=()=>boardWorker(config);
 async function send(i,{pending=false,parent}={}){
  const previous='ナビ'+i,successor='ナビ'+(i+1),from=grant.from,url=target(i);
  const link=pending?{status:'pending',url:null}:{status:'matched',url};
  const index=read(map.get('idx').path),tree=readFileSync(map.get('org').path,'utf8');
  const number=(await host.sequence({...user(app),caseId:'DEV-033'})).number;
  const data=handoverRequest({owner:app,number,previous,successor,from,link,parent:parent?.key}).data;
  const receipt=await x.apply(app,{action:'send',data});
  assert.equal(receipt.status,'verified');
  const d=receipt.delivery;
  if(pending)return {...d,sender:app,recipient:board,paired:d.original};
  const observation={project,prior:[],complete:true,
   rows:[{name:successor,href:url.replace('/c/','/g/'+project+'/c/')}],
   opened:{name:successor,userMatched:true,href:url}};
  const observed={at,previous,successor,from,observation,declaration:parent,confirmedTitle:successor,sameResponsibility:true};
  const proof=attest(issuer,index,tree,observed,d,at);
  packets.set(d.key,proof);
  return {d,proof,observed,index,tree};
 }
 return {...x,config,issuer,grant,at,send,start,target};
}
test('DEV-033 配信確定でのみ起動。署名、期限、権限、重複、正式受領との分離',async t=>{
 const x=await automatic(t),{d,proof,observed,index,tree}=await x.send(1);
 const origin=x.writes.length,k=d.key,win=x.start();
 assert.throws(()=>attest(x.issuer,index,tree,{...observed,sameResponsibility:false},d,x.at));
 const ok=proof.signature;
 proof.signature='0'.repeat(128);
 assert.equal((await win.signal(k)).status,'review');
 proof.signature=ok;x.grant.enabled=false;
 assert.equal((await win.signal(k)).status,'review');
 x.grant.enabled=true;
 assert.equal((await boardWorker({...x.config,now:()=>x.at+300001}).signal(k)).status,'review');
 let result;
 const sink=acquisitionSink({issuer:x.issuer,source:async()=>({index,tree,observed,delivery:d}),now:()=>x.at,
  putOnce:async(key,packet)=>{x.config.packetFor=async()=>packet;return packet},
  signal:async key=>{result=await x.start().signal(key)}});
 const signal=r=>turn.signal(sink,app,r);
 await signal({...d,rechecked:false});await signal({...d,state:'pending'});
 await turn.signal(assert.fail,board,d);
 assert.equal(x.writes.length,origin);assert.equal(result,undefined);
 await signal(d);
 assert.equal(result?.status,'published');
 assert.equal((await x.start().signal(k)).status,'duplicate');
 assert.equal(read(x.map.get('idx').path).departments.find(d=>d.name===app).url,x.target(1));
 assert.equal(hydrate(read(x.map.get('idx').path),read(x.map.get('idx').path).departments.find(d=>d.name===board),x.map.get(board)).row.pendingKeys.includes(k),true);
});
test('DEV-033 URL補足の元便と両原文、通知後の応答喪失を再照合',async t=>{
 const x=await automatic(t),parent=await x.send(1,{pending:true});
 await turn.signal(assert.fail,app,parent);
 const {d}=await x.send(1,{parent});
 const real=x.config.turn.send;
 let sends=0;
 x.config.turn.send=async(...args)=>{sends++;await real(...args);throw Error('lost')};
 assert.equal((await x.start().signal(d.key)).status,'review');
 assert.equal((await x.start().resume(d.key)).status,'published');
 assert.equal(sends,1);
});
test('DEV-033 連続交代をまとめ、遅着した旧届を拒否。並行通知でも一回だけ発便',async t=>{
 const x=await automatic(t),a=await x.send(1),b=await x.send(2);
 const w=x.start(),k=b.d.key;
 assert.equal((await w.signal(a.d.key)).status,'review');
 const results=await Promise.all([w.signal(k),x.start().signal(k)]);
 assert.deepEqual(results.map(r=>r.status).sort(),['duplicate','published']);
 assert.equal(read(x.map.get('idx').path).departments.find(d=>d.name===app).url,x.target(2));
 assert.equal(x.map.get('org').version,2);
});
test('DEV-033 署名発行元・照合先・競合を検査し、別の予約や承認に流用しない',async t=>{
 const x=await automatic(t),{d,proof}=await x.send(1);
 for(const patch of [{scope:'other'},{ownerId:lead},{previous:'旧'},{from:'wrong'},
   {publicKey:generateKeyPairSync('ed25519').publicKey}]){
  const worker=boardWorker({...x.config,grantFor:()=>({...x.grant,...patch})});
  assert.equal((await worker.signal(d.key)).status,'review');
 }
 const n=x.writes.length;
 const wrong={...proof,claim:{...proof.claim,who:board}};
 assert.equal((await boardWorker({...x.config,packetFor:()=>wrong}).signal(d.key)).status,'review');
 assert.equal(x.writes.length,n);
 const sync=x.config.turn.syncDirectory;
 x.config.turn.syncDirectory=async opts=>sync({...opts,directoryId:'0'.repeat(64)});
 assert.equal((await x.start().signal(d.key)).status,'review');
 assert.equal(x.map.get('org').version,1);
 assert(!read(x.map.get('idx').path).operation);
 x.config.turn.syncDirectory=sync;
 x.map.get('idx').version++; // different CAS baseline, even with identical content
 assert.equal((await x.start().resume(d.key)).status,'review');
 assert.equal(x.map.get('org').version,1);
});
for(const stop of [1,2,3])test('DEV-033 予約・公開・索引確定の応答喪失から復旧 '+stop,async t=>{
 const x=await automatic(t),{d}=await x.send(1);
 const sync=x.config.turn.syncDirectory;
 x.config.turn.syncDirectory=async plan=>{
  x.service.loseAt=x.writes.length+stop;
  return sync(plan);
 };
 assert.equal((await x.start().signal(d.key)).status,'review');
 x.config.turn.syncDirectory=sync;
 x.service.loseAt=undefined;
 assert.equal((await x.start().resume(d.key)).status,'published');
 assert.equal(x.map.get('org').version,2);
 assert.equal(x.writes.filter(n=>n==='org').length,1);
 assert.equal(x.writes.filter(n=>n==='idx').length,2);
 assert.equal((await x.start().resume(d.key)).status,'duplicate');
});

test('DEV-049 手動の本人指定と別部署の整合した一式を照合し、読取・受領前に停止',async t=>{
 const f=await callFixture(t,'new'),{x,settings}=f,k=await f.make();
 const other=x.user(board);
 for(const o of [{binding:other},{origin:undefined},{origin:{kind:'manual',designatedOwner:office,conversationUrl:other.url}},
   {origin:{kind:'scheduled',designatedOwner:office}},{binding:{...other,origin:{kind:'manual',designatedOwner:board}}}]){
  const r=await k.begin('２',{...settings,...o});
  assert.equal(r.status,'unconfirmed');assert.match(r.diagnostic,/発言元/);
  assert.equal(r.letters,undefined);
 }
 assert.equal(x.writes.length,0);
 const ok=await k.begin('２',settings);
 assert.equal(ok.pending,3);
});
test('定期実行では所有者・実行会話・固定先の一致にかかわらず台帳更新を禁止',async t=>{
 const {as,user,reads,writes}=await setup(t);
 const self=user(office),other=user(board),request=record('DEV-980');
 const source={kind:'manual',designatedOwner:office},manual=as(source);
 source.designatedOwner=board;
 await assert.rejects(manual.inspectTurn(other),/発言元/);
 await assert.rejects(manual.runWhenFree({...other,request}),/発言元/);
 await assert.rejects(manual.resumeOwn({...other,request}),/発言元/);
 await assert.rejects(manual.dispatch({...other,draft:send.data}),/発言元/);
 for(const who of ['システム管理部門','システム障害・利用制限監視室'])
  await assert.rejects(as().runWhenFree({...self,who,request,origin:source}),/発言元/);
 const plan={taskId:'monitor',owner:office,targetUrl:self.url,ownerId:office};
 const run={taskId:plan.taskId,runId:'run1',owner:office,conversationUrl:self.url};
 const scheduled=(p={},r={})=>as({kind:'scheduled',plan:{...plan,...p},run:{...run,...r}});
 for(const instance of [scheduled({owner:board}),scheduled({targetUrl:other.url}),scheduled({ownerId:board}),
    scheduled({}, {taskId:'else'}),scheduled({}, {owner:board}),scheduled({}, {runId:''}),
    scheduled({}, {conversationUrl:other.url}),scheduled({}, {conversationUrl:undefined})])
  await assert.rejects(instance.runWhenFree({...self,request}),/発言元/);
 const host=scheduled();
 await assert.rejects(host.inspectTurn({...self,purpose:'next'}),/発言元/);
 for(const action of ['receive','receiveMany'])
  await assert.rejects(host.runWhenFree({...self,request:{action}}),/発言元/);
 assert.deepEqual([reads,writes],[[],[]]);
 await assert.rejects(host.runWhenFree({...self,request}));
 assert.deepEqual([reads,writes],[[],[]]);
});
test('DEV-049 フォルダは現行一意の矛盾だけを検出し、担当を付与しない',async t=>{
 const {map,user}=await setup(t),cwd='/workspace/scratch/example/child',other=user(board),self=user(office);
 const ix=read(map.get('idx').path),tree=readFileSync(map.get('org').path,'utf8');
 const item=b=>({owner:b.who,workspace:folder(cwd),url:b.url,registered:b.url,source:'registry',event:'test',at:'t'});
 const roster=render(tree,{...ix,urlIdPairs:[item(self)]});
 assert.throws(()=>rejectConflict(roster,other,cwd),/conflicts/);
 assert.throws(()=>rejectConflict(roster,{...self,url:other.url},cwd),/conflicts/);
 assert.equal(rejectConflict(roster,self,cwd),undefined);
 assert.equal(rejectConflict(roster,other,'/workspace/scratch/unknown'),undefined);
 assert.equal(rejectConflict(render(roster,{...ix,urlIdPairs:[item(other)]}),other,cwd),undefined);
});

function verifiedMove(binding){
 const project='g-p-'+'b'.repeat(32),previous='【担当】12',successor='◯【担当】13';
 const conversationUrl='https://chatgpt.com/c/00000000-0000-0000-0000-000000000013';
 const scoped=url=>'https://chatgpt.com/g/'+project+'/c/'+url.split('/').at(-1);
 const rows=[{name:previous,href:scoped(binding.url)},{name:successor,href:scoped(conversationUrl)}];
 const observation={project,complete:true,rows,prior:[],opened:{...rows[1],userMatched:true}};
 const pair={project,previous,successor,confirmedTitle:successor,observation};
 const origin={kind:'manual',designatedOwner:binding.who,conversationUrl,
  succession:{from:binding.url,ownerId:binding.ownerId,...pair}};
 const request=handoverRequest({owner:binding.who,from:binding.url,number:1,previous,successor,
  link:{status:'matched',url:conversationUrl}});
 return {origin,request,link:{...pair,mode:'start',number:1}};
}
test('DEV-033 交代中の新旧照合は通常交代届の下見と一致する一便だけを許可',async t=>{
 const f=await callFixture(t,'new'),{settings,x,repo,tools}=f;
 const {binding,privateDir}=settings,{origin,link,request}=verifiedMove(binding);
 const k=await f.make();
 const r=await k.begin('設定しました',{...settings,origin});
 assert.equal(r.status,'checked');assert.equal(r.pending,3);assert.equal(r.command,'other');
 const revision=execFileSync('git',['-C',repo,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
 const open=()=>turn({tools,repo,privateDir,binding,origin,revision});
 const h=await open();
 assert.equal((await h.inspect('resume')).resume.who,binding.who);
 assert.equal((await h.sequence('DEV-033')).number,1);
 await assert.rejects(h.apply(request),/交代届/);
 await assert.rejects(h.sequence('DEV-701'));
 await assert.rejects(h.send('DEV-033',board,'別件','依頼'));
 await assert.rejects(h.inspect('next'));
 await assert.rejects(h.previewHandover({...link,previous:'別名'}));
 const preview=await h.previewHandover(link);
 assert.equal(preview.status,'matched');assert.deepEqual(preview.request,request);
 const changed=structuredClone(request);changed.data.body+='追記';
 await assert.rejects(h.apply(changed),/交代届/);
 await assert.rejects(h.apply(request),/交代届/);
 assert.equal(x.writes.length,0);
 const exact=await h.previewHandover(link);
 const result=await h.apply(exact.request);
 assert.equal(result.status,'verified');assert.equal(result.delivery.key,'DEV-033/1');
 assert.equal(result.delivery.state,'delivered');assert.equal(result.delivery.rechecked,true);
 assert.equal(result.delivery.original.split('\n').slice(4).join('\n'),request.data.body);
 assert.equal(x.writes.length,4);assert.deepEqual(x.writes.slice(1,3),[binding.who,board]);
 assert.equal((await h.inspect('check')).pending,3);
 await assert.rejects(h.apply(request),/交代届/);
 const old=await (await open()).previewHandover({...link,number:2});
 assert.equal(old.status,'existing');assert.equal(old.request,null);
 assert.equal(x.writes.length,4);
});
test('DEV-033 交代届の発言元・登録・本人確認・原文を独立に照合。通常操作と復旧には転用不可',async t=>{
 const x=await setup(t),binding=x.user(lead),s=verifiedMove(binding);
 const {origin,request}=s;
 const host=x.as(origin);
 for(const invalid of [record('DEV-033'),{action:'receiveMany',data:{items:x.items}},send]){
  await assert.rejects(host.runWhenFree({...binding,request:invalid}));
 }
 for(const edit of [
  a=>a.origin.kind='scheduled',a=>a.origin.designatedOwner=board,a=>a.origin.conversationUrl=binding.url,
  a=>a.origin.conversationUrl=x.user(board).url,a=>a.origin.succession.from=x.user(board).url,
  a=>a.origin.succession.ownerId=app,a=>a.origin.succession.confirmedTitle='別の名前',
  a=>a.origin.succession.project='g-p-'+'c'.repeat(32),a=>a.origin.succession.observation.rows.shift(),
  a=>a.origin.succession.observation.rows[0].name='旧名の差異',
  a=>a.origin.succession.observation.rows.push(a.origin.succession.observation.rows[1]),
  a=>a.origin.succession.observation.complete=false,a=>a.origin.succession.observation.opened.userMatched=false,
  a=>a.origin.succession.observation.opened.href=a.origin.succession.observation.rows[0].href,
  a=>a.origin.succession.observation.prior.push(a.origin.conversationUrl),a=>a.request.data.number++,
  a=>a.request.data.to.push(app),a=>a.request.data.body+='追記',a=>a.request.data.subject='別件',
  a=>a.request.data.parents=['DEV-033/1'],a=>a.request.data.caseId='DEV-701'
 ]){
  const bad=structuredClone(s);edit(bad);
  await assert.rejects(x.as(bad.origin).runWhenFree({...binding,request:bad.request}));
 }
 await assert.rejects(host.runWhenFree({...binding,pending:false,request}));
 await assert.rejects(host.resumeOwn({...binding,request},'a'.repeat(64)));
 await assert.rejects(host.dispatch({...binding,draft:request.data}));
 await assert.rejects(host({...binding,phase:'lane'}));
 await assert.rejects(host.syncDirectory(binding));
 await assert.rejects(host.sequence({...binding,caseId:'DEV-701'}));
 await assert.rejects(host.inspectTurn({...binding,purpose:'board'}));
 assert.equal(x.writes.length,0);
});

const currentStamp=()=>execFileSync(process.execPath,[join(import.meta.dirname,'project-policy.cjs'),'stamp'],{encoding:'utf8'}).trim();
const asOffice=origin=>({kind:'manual',designatedOwner:origin.designatedOwner,conversationUrl:origin.conversationUrl,acting:true});
async function recoveryFixture(t,{request=send,fault={lose:board}}={}){
 const x=await setup(t),binding=x.user(lead),{origin}=verifiedMove(binding);
 Object.assign(x.service,fault);
 const sent=await x.apply(lead,request);
 assert.equal(sent.status,'reconcile');
 for(const key of Object.keys(fault))delete x.service[key];
 const inspect={...binding,stamp:currentStamp(),mode:'inspect'};
 const finish={...inspect,mode:'finish',operation:sent.operation};
 const reviewed={...origin,succession:{...origin.succession,expectedOffice:null}};
 const host=x.as(reviewed);
 return {x,host,origin,reviewed,inspect,finish};
}
test('後継の復旧：親便・同報の原文と予約を照合し、全宛先の保存後に採番だけを一度確定',async t=>{
 const request={action:'send',data:{...send.data,caseId:'DEV-701',number:4,to:[office,board],
  parents:['DEV-701/3','DEV-701/1'],body:'先頭行\n次の行'}};
 const {x,host,origin,inspect,finish}=await recoveryFixture(t,{request});
 const {operation}=finish,prior=x.writes.splice(0);
 const h=x.as(origin);
 await assert.rejects(h.successorRecovery(finish),/invalid recovery/);
 const view=await h.successorRecovery(inspect);
 assert.deepEqual(view,{status:'checked',expectedOffice:null,previous:origin.succession.previous,
  predecessor:inspect.url,pending:[{key:'DEV-701/4',operation,delivered:true}]});
 await assert.rejects(host.takeOffice(inspect),/resolve pending send/);
 assert.deepEqual(x.writes,[]);
 const before=x.map.get(prior[0]),result=await host.successorRecovery(finish);
 assert.deepEqual(result,{status:'verified',key:'DEV-701/4',operation,version:before.version+1});
 assert.deepEqual(x.writes,[before.id]);
 const after=read(x.map.get(before.id).path).body;
 assert.equal(after.completed['DEV-701'],operation);
 assert.equal(after.next['DEV-701'],5);assert(!after.pending['DEV-701']);
 assert.deepEqual((await host.successorRecovery(inspect)).pending,[]);
 await assert.rejects(host.successorRecovery(finish));
 assert.deepEqual(x.writes,[before.id]);
 assert.equal((await host.takeOffice(inspect)).status,'verified');
 await assert.rejects(host.successorRecovery(inspect));
});
test('後継の復旧：他部署の予約は非表示。控えなし・一部未配達は照合のみで追送しない',async t=>{
 for(const fail of [lead,board]){
  const {x,host,inspect,finish}=await recoveryFixture(t,{fault:{fail}});
  x.service.lose=app;
  const foreign=await x.apply(app,{action:'send',data:{...send.data,caseId:'DEV-777'}});
  assert.equal(foreign.status,'reconcile');
  x.writes.length=0;x.service.lose=null;
  const view=await host.successorRecovery(inspect);
  assert.deepEqual(view.pending,[{key:'DEV-700/1',operation:finish.operation,delivered:false,
   ...(fail===board?{resumable:true,missing:[board]}:{reason:'unproven'})}]);
  await assert.rejects(host.successorRecovery({...finish,operation:foreign.operation}));
  await assert.rejects(host.successorRecovery(finish));
  await assert.rejects(host.resumeOwn({...x.user(lead),request:send,expected:finish.operation}));
  assert.equal((await x.snapshot()).pending.length,2);
  assert.deepEqual(x.writes,[]);
 }
});
test('後継の復旧：本人の指定・表示・同一部署・着任版・保護を毎回再検証',async t=>{
 const {x,host,reviewed,inspect,finish}=await recoveryFixture(t);
 x.writes.length=0;
 for(const adjust of [
  a=>a.kind='scheduled',a=>a.acting=true,a=>a.designatedOwner=app,a=>a.test=true,a=>a.revoked=true,
  a=>a.succession.expectedOffice='1'.repeat(64),a=>a.succession.ownerId=app,
  a=>a.succession.confirmedTitle='未指定',a=>a.succession.observation.opened.userMatched=false,
  a=>a.succession.observation.opened.quoted=true,a=>a.succession.observation.complete=false
 ]){
  const bad=structuredClone(reviewed);adjust(bad);
  await assert.rejects(x.as(bad).successorRecovery(finish));
 }
 await assert.rejects(x.host.successorRecovery(inspect));
 for(const extra of [{stamp:'1'.repeat(64)},{pending:false},{ownerId:app},{operation:'1'.repeat(64)},{mode:'send'}])
  await assert.rejects(host.successorRecovery({...finish,...extra}));
 assert.deepEqual(x.writes,[]);
 const freeze=record('DEV-700'),job=freeze.data.records[0];job.state='凍結';
 const db=new DatabaseSync(x.map.get(lead).path,{readOnly:true});
 try{job.expected=jobVersion(db.prepare('SELECT * FROM jobs WHERE job=?').get('DEV-700'))}finally{db.close()}
 assert.equal((await x.apply(lead,freeze)).status,'verified');
 assert.equal((await host.successorRecovery(inspect)).pending[0].protected,true);
 await assert.rejects(host.successorRecovery(finish));
 assert.deepEqual(x.writes,[lead]);
});
test('後継の復旧：保存結果不明時は再実行せず、確認済みの採番だけを読み直せる',async t=>{
 const {x,host,inspect,finish}=await recoveryFixture(t);
 const counter=x.writes[0];x.writes.length=0;x.service.lose=counter;
 const saved=await host.successorRecovery(finish);
 assert.equal(saved.status,'reconcile');assert.equal(saved.retry,false);
 assert.deepEqual((await host.successorRecovery(inspect)).pending,[]);
 await assert.rejects(host.successorRecovery(finish));
 assert.deepEqual(x.writes,[counter]);
});
test('後継の復旧：配達済みでも操作IDの変化と採番競合は上書きしない',async t=>{
 const {x,host,inspect,finish}=await recoveryFixture(t);
 const id=x.writes[0],r=x.map.get(id),body=read(r.path).body;
 x.writes.length=0;
 const operation='b'.repeat(64);body.pending['DEV-700'].id=operation;
 const path=join(mkdtempSync(join(x.dir,'different-')),basename(r.path));
 writeFileSync(path,JSON.stringify({body,digest:hash(JSON.stringify(body))}));
 x.map.set(id,{...r,path,sha256:hash(readFileSync(path))});
 assert.equal((await host.successorRecovery(inspect)).pending[0].delivered,false);
 await assert.rejects(host.successorRecovery(finish));
 await assert.rejects(host.successorRecovery({...finish,operation}));
 x.map.set(id,r);x.service.race=id;
 const race=await host.successorRecovery(finish);
 assert.equal(race.status,'reconcile');assert.equal(race.retry,false);
 assert.deepEqual(x.writes,[]);
});
test('後継の復旧：交代先の公開前に再び交代するとき直近の着任を照合し、退任者を使わない',async t=>{
 const x=await setup(t),binding=x.user(lead),first=verifiedMove(binding);
 const inspect={...binding,stamp:currentStamp(),mode:'inspect'};
 const active=await x.as(first.origin).takeOffice(inspect);
 assert.equal(active.status,'verified');
 x.service.lose=board;
 const sent=await x.as(asOffice(first.origin)).runWhenFree({...binding,request:send});
 assert.equal(sent.status,'reconcile');x.service.lose=null;x.writes.length=0;
 const next=JSON.parse(JSON.stringify(first.origin).replaceAll('000000000013','000000000014').replaceAll('◯【担当】13','◯【担当】14'));
 delete next.succession.previous;next.succession.observation.rows.shift();
 const view=await x.as(next).successorRecovery(inspect);
 assert.equal(view.expectedOffice,active.operation);assert.equal(view.predecessor,first.origin.conversationUrl);
 assert.equal(view.previous,first.origin.succession.successor);assert.equal(view.pending[0].delivered,true);
 const finish={...inspect,mode:'finish',operation:sent.operation};
 next.succession.expectedOffice=null;
 await assert.rejects(x.as(next).successorRecovery(finish));
 next.succession.expectedOffice=active.operation;
 assert.equal((await x.as(next).successorRecovery(finish)).status,'verified');
 assert.equal(x.writes.length,1);assert.match(x.writes[0],/^seq/);
});
test('DEV-033 正式着任と同時に旧スレ停止。未掲載でも全件受領・記録・返信と通常発便、届出後も継続',async t=>{
 const f=await callFixture(t,'new'),{settings,x,repo,tools}=f;
 const {binding,privateDir,stamp}=settings,{origin,link}=verifiedMove(binding);
 const revision=execFileSync('git',['-C',repo,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
 const entry=await turn({tools,repo,privateDir,binding,origin,revision});
 const work={...settings,origin:asOffice(origin)};
 const before=await f.make();
 assert.equal((await before.begin('次',work)).status,'unconfirmed');
 const saved=await entry.takeOffice(stamp);
 assert.equal(saved.status,'verified');assert.equal(saved.notice,null);
 assert.equal(saved.repositories.status,'directory_unverified');
 assert.equal((await entry.takeOffice(stamp)).status,'active');
 assert.deepEqual(x.writes,[office]);
 const old=x.as(settings.origin);
 await assert.rejects(old.inspectTurn({...binding,purpose:'next'}));
 await assert.rejects(old.runWhenFree({...binding,request:record('DEV-951')}));
 await assert.rejects(old.runWhenFree({...binding,request:{action:'receiveMany',data:{items:x.items}}}));
 await assert.rejects(old.dispatch({...binding,draft:{caseId:'DEV-701',to:[lead],subject:'禁止',body:'旧スレ'}}));
 assert.deepEqual(x.writes,[office]);
 const k=await f.make();
 const view=await k.begin('次。',work);
 assert.equal(view.command,'next');assert.equal(view.pending,3);
 const result=await k.receive(f.summaries,record('DEV-951').data.records);
 assert.equal(result.status,'verified');
 const more=f.reopen();assert.equal((await more.after()).pending,0);
 const reply=await more.send('DEV-701/1',lead,'受領報告','3件を確認');
 assert.equal(reply.status,'verified');
 assert.equal((await more.end()).pending,0);
 assert.equal((await k.begin('引継ぎ確認',work)).command,'other');
 assert.equal((await k.record(record('DEV-952').data.records)).status,'stopped');
 const preview=await entry.previewHandover(link);
 const notice=await entry.apply(preview.request);
 assert.equal(notice.delivery.key,'DEV-033/1');assert.equal(notice.delivery.rechecked,true);
 assert.equal((await entry.previewHandover({...link,number:2})).status,'existing');
 const active=x.as(work.origin);
 await assert.rejects(active.dispatch({...binding,draft:{caseId:'DEV-033',to:[board],subject:'通常交代届　偽装',body:'不可'}}));
 assert.equal((await active.dispatch({...binding,draft:{caseId:'DEV-961',to:[app],subject:'依頼',body:'新規'}})).status,'verified');
 assert.equal((await x.mail.send('DEV-702',office,'追加','新しい受信')).status,'verified');
 await assert.rejects(old.runWhenFree({...binding,request:record('DEV-952')}));
 assert.equal((await active.runWhenFree({...binding,request:record('DEV-952')})).status,'verified');
 assert.equal((await active.inspectTurn({...binding,purpose:'next'})).fetched,3);
 assert.equal(x.writes.includes('idx')||x.writes.includes('org'),false);
});
test('DEV-033 既存届から二重送信なく着任。保存応答消失、他スレ、再委譲、古い設定を拒否',async t=>{
 const x=await setup(t),binding=x.user(lead),{origin,request}=verifiedMove(binding);
 const h=x.as(origin),args={...binding,stamp:currentStamp()};
 await assert.rejects(h.takeOffice({...args,stamp:'1'.repeat(64)}));
 await assert.rejects(x.host.takeOffice(args));
 const orig=structuredClone(origin);
 orig.succession.observation.opened.userMatched=false;
 await assert.rejects(x.as(orig).takeOffice(args));
 await assert.rejects(x.as(asOffice(origin)).runWhenFree({...binding,request:record('DEV-915')}));
 assert.equal(x.writes.length,0);
 assert.equal((await h.runWhenFree({...binding,request})).status,'verified');
 const count=x.writes.length;
 x.service.lose=lead;
 const lost=await h.takeOffice(args);assert.equal(lost.status,'reconcile');
 x.service.lose=null;
 const got=await h.takeOffice(args);assert.equal(got.status,'active');assert.equal(got.operation,lost.operation);
 assert.equal(x.writes.length,count+1);
 const other=JSON.parse(JSON.stringify(origin).replaceAll('000000000013','000000000015'));
 await assert.rejects(x.as(other).takeOffice(args));
 await assert.rejects(x.as(asOffice(other)).runWhenFree({...binding,request:record('DEV-916')}));
 await assert.rejects(x.apply(lead,record('DEV-916')));
 await assert.rejects(x.rollback());
 assert.equal(x.writes.length,count+1);
 assert.equal((await x.as(asOffice(origin)).runWhenFree({...binding,request:record('DEV-915')})).status,'verified');
});
test('DEV-033 送信途中の採番予約があるときは交代で上書きしない',async t=>{
 const x=await setup(t),binding=x.user(lead),{origin}=verifiedMove(binding);
 x.service.fail=board;
 assert.equal((await x.apply(lead,send)).status,'reconcile');
 const n=x.writes.length;
 await assert.rejects(x.as(origin).takeOffice({...binding,stamp:currentStamp()}));
 assert.equal(x.writes.length,n);
});
import {handoverPlan} from './ledger-overview.mjs';
test('取締役会の現任後継は開発統括の独立通知を受領後、自身の交代だけを公開できる',async t=>{
 const x=await setup(t),binding=x.user(board),{origin,request}=verifiedMove(binding);
 const next=x.as(origin),office=asOffice(origin),chair=x.as(office);
 assert.equal((await next.takeOffice({...binding,stamp:currentStamp()})).status,'verified');
 const d=(await next.runWhenFree({...binding,request})).delivery;
 const change={name:board,from:binding.url,to:origin.conversationUrl,key:d.key,date:'2026-12-15'};
 const plan=handoverPlan(read(x.map.get('idx').path),readFileSync(x.map.get('org').path,'utf8'),change);
 const sent=await x.mail.send('DEV-033',board,'交代の事前通知',plan.notice);
 assert.equal(sent.status,'verified');
 const handover={change,notice:sent.key},input={...binding,publish:true,handover};
 await assert.rejects(chair.syncDirectory(binding));
 await assert.rejects(chair.syncDirectory({...input,handover:{...handover,kind:'retirement'}}));
 await assert.rejects(chair.syncDirectory(input));
 const item={key:sent.key,digest:bind(board,x.map.get(board).path).read(sent.key).digest,summary:'独立通知'};
 assert.equal((await chair.runWhenFree({...binding,request:{action:'receive',data:item}})).status,'verified');
 const fake={...office,conversationUrl:change.to.replace(/13$/,'14')};
 await assert.rejects(x.as(fake).syncDirectory({...input,handover:{...handover,change:{...change,to:fake.conversationUrl}}}));
 for(const flag of ['stopped','test','revoked'])await assert.rejects(x.as({...office,[flag]:true}).syncDirectory(input));
 await assert.rejects(chair.syncDirectory({...input,publish:'true'}));
 assert.equal((await chair.syncDirectory(input)).status,'verified');
 assert.equal(readFileSync(x.map.get('org').path,'utf8'),plan.tree);
 await assert.rejects(chair.syncDirectory(input));
});
test('DEV-033 旧版競合時の権限不変、公開後は新URLによる通常経路だけを使用',async t=>{
 const x=await setup(t),binding=x.user(office),{origin,request}=verifiedMove(binding);
 const host=x.as(origin),args={...binding,stamp:currentStamp()},fresh=asOffice(origin);
 x.service.fail=office;
 assert.equal((await host.takeOffice(args)).status,'reconcile');
 assert.deepEqual(x.writes,[]);
 x.service.fail=null;
 await assert.rejects(x.as(fresh).runWhenFree({...binding,request:record('DEV-919')}));
 assert.equal((await x.apply(office,record('DEV-918'))).status,'verified');
 assert.equal((await host.takeOffice(args)).status,'verified');
 const d=(await host.runWhenFree({...binding,request})).delivery;
 const ix=x.map.get('idx'),org=x.map.get('org'),to=origin.conversationUrl;
 const plan=handoverPlan(read(ix.path),readFileSync(org.path,'utf8'),{name:office,from:binding.url,to,key:d.key,date:'2026-12-14'});
 for(const [v,body] of [[org,plan.tree],[ix,JSON.stringify(plan.index)]]){
  v.path=join(mkdtempSync(join(x.dir,'published-')),basename(v.path));writeFileSync(v.path,body);v.version++;v.sha256=hash(body);v.backing=v.id+v.version;
 }
 await assert.rejects(x.as(fresh).runWhenFree({...binding,request:record('DEV-919')}));
 await assert.rejects(x.apply(office,record('DEV-919')));
 const regular=x.as({kind:'manual',designatedOwner:office,conversationUrl:to});
 assert.equal((await regular.runWhenFree({...binding,url:to,pending:false,request:record('DEV-919')})).status,'verified');
});
test('DEV-033 旧届の公開待ちでも次の担当に一度だけ交代し、新しい宛先だけを届ける',async t=>{
 const x=await setup(t),binding=x.user(lead),prev=verifiedMove(binding);
 const owner=x.as(prev.origin),args={...binding,stamp:currentStamp()};
 const first=await owner.takeOffice(args);
 const d=(await owner.runWhenFree({...binding,request:prev.request})).delivery;
 const ix=x.map.get('idx'),org=x.map.get('org');
 const plan=handoverPlan(read(ix.path),readFileSync(org.path,'utf8'),{name:lead,from:binding.url,to:null,key:d.key,date:'2026-12-14'});
 for(const [v,body] of [[org,plan.tree],[ix,JSON.stringify(plan.index)]]){
  v.path=join(mkdtempSync(join(x.dir,'pending-')),basename(v.path));writeFileSync(v.path,body);v.version++;v.sha256=hash(body);v.backing=v.id+v.version;
 }
 const origin=JSON.parse(JSON.stringify(prev.origin).replaceAll('000000000013','000000000014').replaceAll('◯【担当】13','◯【担当】14'));
 const h=origin.succession;delete h.previous;delete h.from;h.observation.rows.shift();
 await assert.rejects(x.as(origin).takeOffice(args));
 h.expectedOffice=first.operation;
 const host=x.as(origin);
 assert.equal((await host.takeOffice(args)).status,'verified');
 assert.equal((await host.takeOffice(args)).status,'active');
 const snapshot=await x.as(asOffice(origin)).inspectTurn({...binding,purpose:'resume'});
 assert.equal(read(snapshot.path).resume.predecessor,prev.origin.conversationUrl);
 const request=handoverRequest({owner:lead,number:2,successor:h.successor,link:{status:'matched',url:origin.conversationUrl}});
 const sent=await host.runWhenFree({...binding,request});
 assert.equal(sent.delivery.key,'DEV-033/2');
 for(const old of [binding.url,prev.origin.conversationUrl,'【担当】13'])assert(!sent.delivery.original.includes(old));
 await assert.rejects(x.as(asOffice(prev.origin)).runWhenFree({...binding,request:record('DEV-919')}));
 assert.equal((await x.as(asOffice(origin)).runWhenFree({...binding,request:record('DEV-919')})).status,'verified');
});
test('組織図の即時更新は先着の一般便を保留し交代届・着任届のみを受領。通常の次は元の順序',async t=>{
 const f=await callFixture(t,'new'),{settings,x}=f,k=await f.make();
 const binding=x.user(board),origin={kind:'manual',designatedOwner:board,conversationUrl:binding.url};
 const v=verifiedMove(x.user(lead));
 const d=(await x.as(v.origin).runWhenFree({...x.user(lead),request:v.request})).delivery;
 assert.match(d.boardAction,/スレ、引継いたします。更新願います。/);
 const post=await x.mail.send('DEV-799',board,'着任届　専用スレ','新設の着任届');
 assert.match(post.boardAction,/専用スレスレ、新規着任いたします。更新願います。/);
 const general=await x.mail.send('DEV-799',board,'相談','件名　着任届　別件');
 assert(!general.boardAction);
 const ix=x.map.get('idx'),org=x.map.get('org');
 const plan=handoverPlan(read(ix.path),readFileSync(org.path,'utf8'),{name:lead,from:x.user(lead).url,to:null,key:d.key,date:'2026-12-14'});
 for(const [entry,body] of [[org,plan.tree],[ix,JSON.stringify(plan.index)]]){
  entry.path=join(mkdtempSync(join(x.dir,'pending-')),basename(entry.path));writeFileSync(entry.path,body);entry.version++;entry.sha256=hash(body);entry.backing=entry.id+entry.version;
 }
 const s={...settings,binding,origin},name=v.origin.succession.successor;
 const first=await k.begin(name+'スレ、引継いたします。更新願います。',s);
 assert.equal(first.command,'directory',JSON.stringify(first));
 assert.equal(first.requester,name);assert.equal(first.pending,2);assert.equal(first.deferred,4);
 assert.deepEqual(first.letters.map(r=>r.key),[d.key,post.key]);
 assert(!first.jobs?.length);
 assert.equal((await k.record(record('DEV-899').data.records)).status,'stopped');
 assert.equal((await k.receive({[d.key]:'交代',[post.key]:'着任'})).status,'verified');
 const end=await k.end();assert.equal(end.pending,0);assert.equal(end.deferred,4);
 const again=await k.begin(directory.request(name,true),s);
 assert.equal(again.command,'directory');
 assert.equal(again.pending,0);assert.equal(again.requester,name);
 const check=[{owner:lead,key:d.key,reviewer:board}];
 assert.deepEqual(first.linkChecks,check);
 assert.deepEqual(again.linkChecks,check);
 assert.deepEqual((await k.begin('次',s)).linkChecks,check);
 assert.deepEqual((await k.begin('2',s)).linkChecks,check);
 const regular=await k.begin('次',s);
 assert.deepEqual(regular.letters.map(r=>r.key),[...x.items.map(i=>i.key),general.key]);
});

import {registrationPlan} from './ledger-overview.mjs';
async function founderSetup(t,section='',who='〇新規支援担当1'){
 const x=await setup(t,undefined,section),ownerId='libfile_founder',project='g-p-'+'e'.repeat(32);
 const url=x.user(app).url.slice(0,-1)+'9',href=url.replace('/c/','/g/'+project+'/c/');
 const file=join(x.dir,filename(who));init(file,who);
 const sha256=hash(readFileSync(file));
 x.map.set(ownerId,{id:ownerId,path:file,version:0,sha256,backing:ownerId+'0'});
 const binding={who,url,ownerId,pins:x.user(lead).pins};
 const observation={project,complete:true,prior:[],rows:[{name:who,href}],
  opened:{name:who,href,userMatched:true,author:'user',source:'original',formalName:who,roleAssigned:true}};
 const role='支援機器を設計する';
 const origin={kind:'manual',designatedOwner:who,conversationUrl:url,appointment:{
  project,role,parent:lead,ownerId,sha256,confirmedTitle:who,roleAssigned:true,stamp:currentStamp(),observation}};
 return {x,origin,binding,host:x.as(origin),project,role,sha256};
}
test('研究部会は登録部署のない現行区分に新設届を発行・掲載でき、区分の欠落や重複は拒否',async t=>{
 const label='研究部会（共通窓口なし）',section='- '+label+'\n';
 const {x,origin,binding,project,role,sha256}=await founderSetup(t,section,'◎【研究部会】架空の研究2');
 const {who:name,url,ownerId:id}=binding;
 origin.appointment.parent='研究部会';
 const d=await x.as(origin).dispatch({...binding,announce:true});
 assert.equal(d.status,'verified');
 const change={name,parent:'研究部会',url,id,version:0,sha256,key:d.delivery.key,date:'2026-12-20',appointment:{role,project}};
 const ix=read(x.map.get('idx').path),tree=readFileSync(x.map.get('org').path,'utf8');
 const plan=registrationPlan(ix,tree,change);
 assert(plan.tree.includes(section+'  - ['+name+']('+url+')'));
 assert.deepEqual(plan.index.departments.slice(ix.departments.length).map(d=>d.name),[name]);
 assert.throws(()=>registrationPlan(ix,tree,{...change,parent:'不明'}));
 const pre=await turn.outbox(x.host,x.user(board)).send(d.delivery.key,lead,'新設の事前通知',plan.notice);
 const item={key:d.delivery.key,digest:d.delivery.digest,summary:'研究部会の着任'};
 assert.equal((await x.apply(board,{action:'receiveMany',data:{items:[item],directoryOnly:true}})).status,'verified');
 const publication={...x.user(board),publish:true,handover:{kind:'appointment',change,notice:pre.key}};
 assert.equal((await x.host.syncDirectory(publication)).status,'verified');
 assert.equal(read(x.map.get('idx').path).departments.at(-1).library_file_id,id);
 for(const group of ['',section+section]){
  const y=await founderSetup(t,group);
  y.origin.appointment.parent=label;
  await assert.rejects(y.x.as(y.origin).dispatch({...y.binding,announce:true}));
 }
});
test('新規着任は未掲載の新設元から予約・控え・取締役会へ直接配達。再発行せず受領と事前通知後に同じ台帳で公開',async t=>{
 const {x,host,binding,project,role,sha256}=await founderSetup(t);
 const {who:name,url,ownerId:id}=binding;
 const result=await host.dispatch({...binding,announce:true});
 assert.equal(result.status,'verified');const d=result.delivery;
 assert(d.rechecked&&d.original.includes('送信元　'+name)&&d.original.includes('現行直通URL　'+url));
 assert(d.boardAction.includes(directory.request(name,true)));
 const entry=n=>x.map.get(n),own=()=>bind(name,entry(id).path);
 assert.equal(own().read(d.key).original,bind(board,entry(board).path).read(d.key).original);
 assert.equal((await host.dispatch({...binding,announce:true})).status,'already_sent');
 assert.equal(entry(id).version,1);assert.equal(read(entry('idx').path).departments.length,4);
 await assert.rejects(host.inspectTurn({...binding,purpose:'next'}));
 const change={name,parent:lead,url,id,version:0,sha256,key:d.key,date:'2026-12-15',appointment:{role,project}};
 const plan=registrationPlan(read(entry('idx').path),readFileSync(entry('org').path,'utf8'),change);
 const out=turn.outbox(x.host,x.user(board));
 const pre=await out.send(d.key,lead,'新設の事前通知',plan.notice);
 assert.equal(pre.status,'verified');
 const publication={...x.user(board),publish:true,handover:{kind:'appointment',change,notice:pre.key}};
 await assert.rejects(x.host.syncDirectory(publication));
 const item={key:d.key,digest:d.digest,summary:'着任'};
 assert.equal((await x.apply(board,{action:'receiveMany',data:{items:[item],directoryOnly:true}})).status,'verified');
 await assert.rejects(x.apply(board,{action:'receiveMany',data:{items:[item],directoryOnly:true}}));
 assert.equal((await x.host.syncDirectory(publication)).status,'verified');
 const ix=read(entry('idx').path);assert.equal(ix.org_sha256,hash(readFileSync(entry('org').path)));
 assert.equal(ix.departments.at(-1).library_file_id,id);assert.equal(own().read(d.key).original,d.original);
 await assert.rejects(host.dispatch({...binding,announce:true}));
 const answer=await out.send(d.key,name,'通常連絡','登録後の宛先確認');
 assert.equal(answer.status,'verified');
 const route=turn.outbox(x.host,binding);
 assert.equal((await route.send('DEV-910',lead,'初回挨拶','担当範囲の共有')).status,'verified');
 assert.equal(own().read(answer.key).sender,board);
});
test('新規着任の指定不足、転記、別プロジェクト、複数候補、台帳差異、先行の任意便を拒否',async t=>{
 const {x,origin,binding,host}=await founderSetup(t);
 for(const change of [
  a=>a.confirmedTitle+='別',a=>a.roleAssigned=false,a=>a.role='',a=>a.stamp='0'.repeat(64),
  a=>a.ownerId='libfile_other',a=>a.sha256='c'.repeat(64),a=>a.parent='未登録',
  a=>a.observation.opened.author='assistant',a=>a.observation.opened.source='quoted',
  a=>a.observation.rows.push(a.observation.rows[0]),a=>a.observation.complete=false,
  a=>a.observation.rows[0].href=binding.url,a=>a.observation.project='g-p-'+'f'.repeat(32)
 ]){
  const o=structuredClone(origin);change(o.appointment);
  await assert.rejects(x.as(o).dispatch({...binding,announce:true}));
 }
 await assert.rejects(host.dispatch({...binding,draft:{caseId:'DEV-033',to:[board],subject:'別件',body:'自由送信'}}));
 await assert.rejects(x.as({...origin,kind:'scheduled'}).dispatch({...binding,announce:true}));
 await assert.rejects(host.dispatch({...binding,url:x.user(board).url,announce:true}));
 assert.deepEqual(x.writes,[]);
});

test('依頼済みの空台帳の新設では照合通知の発信担当と、新規着任者を分ける',async t=>{
 const x=await setup(t),name='〇新設機器1';
 const prior=await x.mail.send('DEV-033',board,'新設照合','新設照合　'+name+'　開発統括　DEV-033/67　資料');
 assert.equal(prior.status,'verified');
 assert(prior.boardAction.includes(directory.request(name,true)));
 assert(!prior.boardAction.includes('引継'));
});

async function pendingDeclaration(t,change=()=>{}){
 const x=await setup(t),binding=x.user(app),{origin}=verifiedMove(binding);
 const {previous,successor}=origin.succession;
 const req=handoverRequest({owner:app,from:binding.url,previous,successor,number:1,link:{status:'pending',url:null}});
 change(req.data,origin);
 const sent=await x.apply(app,req);
 assert.equal(sent.status,'verified');
 const key=sent.delivery.key;
 assert.equal(key,'DEV-033/1');
 return {x,origin,key,args:{...binding,stamp:currentStamp()}};
}
test('DEV-033 受領済みのURL確認中の旧届から本人照合済みの後継だけに交代。再送・再受領なし',async t=>{
 const {x,origin,key,args}=await pendingDeclaration(t);
 const original=bind(board,x.map.get(board).path).read(key);
 assert.equal((await x.apply(board,{action:'receiveMany',data:{items:[...x.items,{key,digest:original.digest,summary:'直通先を確認中'}]}})).status,'verified');
 const ix=x.map.get('idx'),org=x.map.get('org');
 const plan=handoverPlan(read(ix.path),readFileSync(org.path,'utf8'),{name:app,from:args.url,to:null,key,date:'2026-12-14'});
 for(const [v,body] of [[org,plan.tree],[ix,JSON.stringify(plan.index)]]){
  v.path=join(mkdtempSync(join(x.dir,'pending-')),basename(v.path));writeFileSync(v.path,body);v.version++;v.sha256=hash(body);v.backing=v.id+v.version;
 }
 const before=x.writes.length;
 const bad=structuredClone(origin);bad.succession.observation.opened.userMatched=false;
 await assert.rejects(x.as(bad).takeOffice(args));
 const host=x.as(origin),result=await host.takeOffice(args);
 assert.equal(result.status,'verified');assert.equal(result.notice,key);
 assert.equal((await host.takeOffice(args)).status,'active');
 assert.deepEqual(x.writes.slice(before),[app]);
 assert.deepEqual(bind(board,x.map.get(board).path).read(key),original);
 await assert.rejects(x.apply(app,record('DEV-955')));
 assert.equal((await x.as(asOffice(origin)).runWhenFree({...args,request:record('DEV-955')})).status,'verified');
});
test('DEV-033 旧名を再取得しなくても確認中の旧届の登録URLと両原文を照合できる',async t=>{
 const {x,origin,args,key}=await pendingDeclaration(t);
 const h=origin.succession;
 delete h.previous;h.observation.rows.shift();h.expectedOffice=null;
 const result=await x.as(origin).takeOffice(args);
 assert.equal(result.status,'verified');assert.equal(result.notice,key);
});
test('DEV-033 URL確認中と異なる確定先、追記、旧URL違いは区別し交代を拒否',async t=>{
 for(const edit of [
  data=>data.body=data.body.replace(/後継URL確認中　.+$/,'後継直通URL　https://chatgpt.com/c/00000000-0000-0000-0000-000000000099'),
  data=>data.body+='追記',
  data=>data.body=data.body.replace(/登録済み旧URL　.+/,'登録済み旧URL　https://chatgpt.com/c/00000000-0000-0000-0000-000000000099'),
  data=>data.body=data.body.replace('旧スレ　【担当】12','旧スレ　【別担当】12')
 ]){
  const {x,origin,args}=await pendingDeclaration(t,edit),n=x.writes.length;
  await assert.rejects(x.as(origin).takeOffice(args));
  assert.equal(x.writes.length,n);
 }
});
test('DEV-033 URL確認中の旧届に補足があれば同じ直通先の配達済み原文だけを認める',async t=>{
 for(const conflict of [true,false]){
  const {x,origin,args,key}=await pendingDeclaration(t);
  const {previous,successor}=origin.succession;
  const url=conflict?origin.conversationUrl.replace(/13$/,'99'):origin.conversationUrl;
  const req=handoverRequest({owner:app,from:args.url,previous,successor,number:2,link:{status:'matched',url},parent:key});
  assert.equal((await x.apply(app,req)).status,'verified');
  const n=x.writes.length,host=x.as(origin);
  if(conflict){
   await assert.rejects(host.takeOffice(args));assert.equal(x.writes.length,n);
  }else{
   assert.equal((await host.takeOffice(args)).notice,key);
   assert.deepEqual(x.writes.slice(n),[app]);
  }
 }
});

test('DEV-033 交代一括入口は再接続でも同じ原文を一度だけ届け、公開を別に検査する',async t=>{
 const f=await callFixture(t,'new'),{settings,x}=f,k=await f.make();
 const {succession,...origin}=verifiedMove(settings.binding).origin;
 const z=k.successor({binding:settings.binding,origin,...succession});
 assert.equal(z.status,'candidate');
 const opts={...settings,binding:z.binding,origin:z.origin,compact:true,handover:true};
 const first=await k.begin('設定しました',opts);
 assert.equal(first.status,'checked',JSON.stringify(first).slice(0,300));
 assert.equal(first.headers.length,3);assert.equal(first.letters,undefined);
 const ready=await k.handover();
 assert.equal(ready.status,'preview',JSON.stringify(ready).slice(0,450));
 assert.equal(ready.summary.current,false);assert.equal(ready.summary.sameInbox,true);
 assert.ok(ready.summary.jobs.length>=4);
 const same=await k.resume();assert.equal(same.jobs,undefined);assert.equal(same.sameInbox,true);
 assert.equal(k.read('resume').letters.length,3);
 assert.equal(x.writes.length,0);
 const act={mode:'execute',activate:true,origin:z.origin,deliver:true,reviewed:ready.request};
 assert.equal((await k.handover({...act,reviewed:{}})).reason,'approval');
 assert.equal(x.writes.length,0);
 const moved=await f.reopen().handover(act);
 assert.equal(moved.status,'delivered',JSON.stringify(moved).slice(0,650));
 assert.equal(moved.key,'DEV-033/1');assert.equal(moved.stamps.length,2);
 assert.equal(moved.post.body,directory.request(succession.successor));
 const writes=x.writes.length;
 assert.notEqual((await f.reopen().handover(act)).status,'delivered');assert.equal(x.writes.length,writes);
 assert.equal((await f.reopen().end()).pending,3);
 const ix=x.map.get('idx'),org=x.map.get('org'),to=origin.conversationUrl;
 const plan=handoverPlan(read(ix.path),readFileSync(org.path,'utf8'),{name:office,from:settings.binding.url,to,key:moved.key,date:'2026-12-14'});
 for(const [v,body] of [[org,plan.tree],[ix,JSON.stringify(plan.index)]]){
  v.path=join(mkdtempSync(join(x.dir,'published-')),basename(v.path));writeFileSync(v.path,body);v.version++;v.sha256=hash(body);v.backing=v.id+v.version;
 }
 const connected=f.reopen();
 assert.equal((await connected.begin('確認',{...opts,binding:{...settings.binding,url:to,pending:false},origin})).status,'checked');
 const resume=await connected.resume({key:moved.key});
 assert.equal(resume.publication,'confirmed');
 assert.equal(connected.read('resume').resume.predecessor,settings.binding.url);
 assert.equal((await connected.resume({key:'DEV-033/2'})).publication,'unconfirmed');
 assert.equal(resume.current,true,JSON.stringify(resume).slice(0,500));assert.equal(resume.notice.key,moved.key);
 assert.equal((await connected.end()).pending,3);assert.equal(x.writes.length,writes);
 const help=await connected.begin('コマンド',{...opts,binding:{...settings.binding,url:to,pending:false},origin});
 assert.equal(help.detail.split('\n')[0],succession.successor+'です。');
 assert.equal(help.pending,3);assert.equal(help.currentRole,undefined);
 await connected.end();assert.equal(x.writes.length,writes);
 // The notice was already published. Lose the entire host session and
 // reconnect normally, without a special command or the board's reply.
 const current={...settings,binding:{...settings.binding,url:to,pending:false},origin};
 const start=await f.reopen().begin('作業状況を確認',current);
 assert.equal(start.handoverDue,true);
 const audit=start.followUp;
 assert.equal(audit.status,'review',JSON.stringify(start).slice(0,1100));
 assert.equal(audit.waiting.length,4);assert.equal(audit.unreceived.length,3);
 assert.equal(start.canAskCommand,false);
 const review={checkpoint:audit.checkpoint,predecessor:audit.predecessor,instructions:'前任の本人依頼照合済み',
  operations:'送信保存照合済み',independent:'台帳確認のみでリポジトリの作業なし',artifacts:'実物と試験結果を照合',remaining:[],additional:[],
  findings:audit.refs.map(ref=>({ref,reason:'対象外',evidence:'中断した依頼の範囲外と確認'}))};
 assert.equal((await f.reopen().completeHandover({...review,remaining:['未完']})).reason,'evidence');
 assert.equal(x.writes.length,writes);
 const done=await f.reopen().completeHandover(review);
 assert.equal(done.followUp?.status,'verified',JSON.stringify(done).slice(0,1000));
 assert.equal(done.canAskCommand,false);
 assert.equal(x.writes.length,writes+1);
 const final=await f.reopen().end();
 assert.equal(final.pending,3);assert.equal(final.canAskCommand,true,JSON.stringify(final).slice(0,800));
 const ordinary=await f.reopen().begin('状況',current);
 assert.equal(ordinary.handoverDue,undefined);assert.equal(ordinary.followUp,undefined);
 assert.equal(ordinary.pending,3);assert.equal(x.writes.length,writes+1);

});

test('順次進行の短い入口で数値一覧を保存し、準備中は開始前だけ再取得。固定後の再集計なし',async t=>{
 const f=await callFixture(t,'new'),{settings,x}=f,k=await f.make();
 const first=await k.begin('１。 // 保存する一覧のための長めのコメント',settings);
 assert.equal(first.command,'overview',JSON.stringify(first).slice(0,200));
 assert(first.savedOne?.complete,JSON.stringify(first.savedOne));assert.equal(first.savedOne.count,4);
 assert.match(first.overview,/4部署中0部署が準備済み/);
 assert.match(first.overview,/未移行の4部署　開発統括、取締役会、WalkHeading、業務改善室/);
 const end=await k.end();assert.equal(end.status,'checked');
 const info=await k.begin('--?//説明が必要',settings);assert.equal(info.command,'help');assert.match(info.detail,/順次進行、/);
 assert.equal((await k.series()).status,'stopped');await k.end();
 const begin=await k.begin('順次進行、　// 20261215-090000-12345678',settings);
 assert.equal(begin.command,'series',JSON.stringify(begin).slice(0,200));
 assert.equal(begin.series.source,'1');assert(begin.series.checked>=end.savedOne.at);assert.equal(begin.series.total,3);
 const reads=x.reads.length;
 const action=await f.reopen().series();
 assert.equal(action.task.name,board);
 assert.match(action.task.body,/^次 \/\/ \d{8}-\d{6}-[A-F0-9]{8}$/);
 const r=await f.reopen().series({type:'error',token:action.task.token,reason:'draft'});
 assert.equal(r.status,'stopped');assert.equal(r.remaining,3);
 assert.equal(x.reads.length,reads);assert.deepEqual(x.writes,[]);
 assert.equal((await f.reopen().end()).pending,3);
});
test('順次進行は初回だけ一覧を補い、一般部署と説明では動かない',async t=>{
 const f=await callFixture(t,'new'),k=await f.make();
 const a=await k.begin('順次進行。',f.settings);
 assert.equal(a.series?.source,'1',JSON.stringify(a).slice(0,180));
 assert.equal(a.series.total,3);const task=(await k.series()).task;
 assert.equal((await k.series({type:'error',reason:'cancel',token:task.token})).remaining,3);
 await k.end();
 const g=await callFixture(t,'normal'),other=await g.make();
 const b=await other.begin('順次進行',g.settings);
 assert.equal(b.command,'other');assert.equal(b.series,undefined);
 assert.equal((await other.series()).status,'stopped');await other.end();
 const h=await other.begin('コマンド',g.settings);
 assert.equal(h.command,'help');assert.doesNotMatch(h.detail,/順次進行|「１。」/);await other.end();
 assert.deepEqual(g.x.writes,[]);
});

test('便59 通常相談の全文を内部だけで照合し、他の便を受けず新着のみを表示',async t=>{
 const f=await callFixture(t,'new'),{settings,x}=f,k=await f.make();
 const a=await k.begin('進捗の相談です',settings);
 assert.equal(a.pending,3);assert.equal(a.letters,undefined);assert.equal(a.headers.length,3);
 const full=k.read('view').letters;assert.equal(full.length,3);
 const before=JSON.stringify(full.map(({key,original})=>({key,original}))).length;
 console.log('headers-comparison',JSON.stringify({original:before,headers:JSON.stringify(a.headers).length}));
 assert.equal((await k.issue({ref:'DEV-700',to:board,body:'本文',subject:'件名'})).status,'stopped');
 assert.equal(x.writes.length,0);
 await x.mail.send('DEV-701',office,'新着','4件目');
 const end=await k.end();assert.equal(end.pending,4);assert.equal(end.headers.length,1);
 assert.equal(k.read('view').letters.length,4);
});
const issueDraft=(to=board)=>({authorized:true,ref:'DEV-986',to,subject:'報告',body:'検証結果',
 progress:{event:'issuance-986',kind:'経過',job:'DEV-986',state:'進行中',text:'配達を確認',decision:'確認済'}});
test('DEV-016 宛先表示名の不一致は書込み前に判明し、同一発言で正式宛名へ訂正できる',async t=>{
 const f=await callFixture(t,'new'),{x,settings}=f,k=await f.make();
 const {pending:unused,...registered}=settings.binding;
 await k.begin('この内容で送ってください',{...settings,binding:registered});
 const original=issueDraft([board,'WalkHeading（歩行ナビ）']);
 const n=x.writes.length;
 const rejected=await k.issue(original);
 assert.equal(rejected.status,'invalid_input',JSON.stringify(rejected));
 assert.equal(rejected.executed,false);
 assert.equal(rejected.diagnostic,'recipient_not_registered');
 assert.deepEqual(rejected.invalidRecipients,['WalkHeading（歩行ナビ）']);
 assert(rejected.workGuard?.cues.some(c=>c.code==='input_rejected'));
 assert.equal(rejected.usageNotice?.support,'使用');
 assert.equal(x.writes.length,n);
 const result=await k.issue({...original,to:[board,app]});
 assert.equal(result.status,'verified',JSON.stringify(result));
 assert.equal(result.delivery,'verified');
 assert.equal(x.writes.filter(v=>v===board).length,1);
 assert.equal(x.writes.filter(v=>v===app).length,1);
 assert.equal((await k.end()).status,'checked');
});
test('便60 明示発便は全宛先の配達後にだけ記録。未受領は保持し再開時の再発便を防ぐ',async t=>{
 for(const [mode,to] of [['normal',board],['new',[board,app]]]){
  const f=await callFixture(t,mode),{settings,x,tools}=f,k=await f.make(),draft=issueDraft(to);
  const clock=Date.now(),sizes=[],prepare=tools.mcp__codex_apps__library_prepare_materialize;
  tools.mcp__codex_apps__library_prepare_materialize=req=>{sizes.push(req.items.length);return prepare(req)};
  x.events.length=0;
  const first=await k.begin('この内容で送ってください',settings);
  const r=await k.issue(draft);
  assert.equal(r.status,'verified',JSON.stringify(r));assert.equal(r.delivery,'verified');assert.equal(r.progress,'verified');
  assert.equal(r.check.pending,first.pending);assert(!r.original);assert.equal(x.writes.at(-1),settings.binding.who);
  const receipt=k.read(r.proof).receipt;
  assert.equal(receipt.stamps.length,Array.isArray(to)?3:2);
  assert.equal(receipt.stats.save.count,receipt.stamps.length+3);
  assert.equal(receipt.stats.save.count,receipt.stats.readback.count);
  assert.equal((await k.end()).pending,first.pending);
  console.log('issue-comparison',JSON.stringify({recipients:receipt.stamps.length-1,elapsed:Date.now()-clock,
   input:JSON.stringify(draft).length,output:JSON.stringify(r).length,bodies:sizes.reduce((a,b)=>a+b,0),
   versions:x.events.filter(x=>x==='versions').length,stats:receipt.stats}));
  const n=x.writes.length;
  const later=await f.make();await later.begin('同じ操作の確認',settings);
  const again=await later.issue({...draft,recover:receipt.operation});
  assert.equal(again.status,'verified',JSON.stringify(again));assert.equal(x.writes.length,n);
  await later.end();
 }
});
test('便60 応答喪失後は同じ操作を明示して不足部分だけ確認。進捗は早期記録しない',async t=>{
 for(const loss of [3,5]){
  const f=await callFixture(t,'normal'),{x,settings}=f,k=await f.make();
  await k.begin('次',settings);
  const d=issueDraft();x.service.loseAt=loss;
  const out=await k.issue(d);
  assert.equal(out.status,loss===3?'reconcile':'partial',JSON.stringify(out));
  assert.equal(out.delivery,loss===3?undefined:'verified');assert.equal(x.writes.length,loss);
  delete x.service.loseAt;
  const back=await f.make();await back.begin('次',settings);
  const resumed=await back.issue({...d,recover:out.operation});
  assert.equal(resumed.status,'verified',JSON.stringify(resumed));
  assert.equal(x.writes.length,5);assert.equal(x.writes.filter(y=>y===board).length,1);
  await back.end();
 }
});
test('便59 引継ぎ中の版照会、実体ID不一致時の再取得と再照合',async t=>{
 const f=await callFixture(t,'new'),{settings,x,tools}=f;
 const o=verifiedMove(settings.binding).origin;
 const caller=x.as(o),input={...settings.binding,purpose:'check'};
 const first=await caller.inspectTurn(input),again=await caller.inspectTurn(input);
 assert.equal(first.fetched,3);assert.equal(again.fetched,0);
 x.map.get(office).backing='new-backing';
 assert.equal((await caller.inspectTurn(input)).fetched,1);
 x.service.noVersion='idx';
 assert.equal((await caller.inspectTurn(input)).fetched,1);
 delete x.service.noVersion;
 const bad=structuredClone(o);bad.succession.observation.opened.userMatched=false;
 await assert.rejects(x.as(bad).inspectTurn(input));
 assert.equal(x.writes.length,0);
 console.log('transition-comparison',{first:first.fetched,repeated:again.fetched});
});
test('便60 凍結、別担当、引用、原要求変更、配達中の競合は保留',async t=>{
 const f=await callFixture(t,'normal'),{x,settings}=f,k=await f.make(),d=issueDraft();
 const protectedRecord=record(d.ref);protectedRecord.data.records[0].state='凍結';
 await x.apply(app,protectedRecord);
 const count=x.writes.length;
 await k.begin('次',{...settings,quoted:true});
 assert.equal((await k.issue(d)).status,'stopped');
 await k.begin('次',settings);
 assert.equal((await k.issue(d)).status,'protected');
 assert.equal(x.writes.length,count);
 const b=await f.make();await b.begin('次',settings);
 x.service.race=board;
 const req={...d,ref:'DEV-982',progress:{...d.progress,job:'DEV-982'}};
 const partial=await b.issue(req);assert.equal(partial.status,'reconcile');
 const n=x.writes.length;assert.equal(n,count+2);
 const again=await f.make();await again.begin('次',settings);
 const conflict=await again.issue({...req,recover:partial.operation,body:'異なる内容'});
 assert.notEqual(conflict.status,'verified');assert.equal(x.writes.length,n);
});

function standingFacts(key,owner,requester,project,requesterUrl,boardUrl,reply=false){
 const scoped=url=>url.replace('/c/','/g/'+project+'/c/');
 return {owner,key,requester,project,source:scoped(reply?boardUrl:requesterUrl),url:scoped(reply?requesterUrl:boardUrl),
  title:reply?requester:board,identityChecked:true,historyClear:true,allowed:true};
}
test('R16 新設は配達後だけ。取締役会は受領・公開した当該依頼だけに返す',async t=>{
 const {x,host,binding,project,role,sha256}=await founderSetup(t);
 const {who:name,url,ownerId:id}=binding,chair=x.user(board),stamp=currentStamp();
 const get=facts=>host.directoryPermit({...binding,stamp,facts});
 await assert.rejects(get(standingFacts('DEV-033/1',name,name,project,url,chair.url)));
 const d=(await host.dispatch({...binding,announce:true})).delivery;
 const facts=standingFacts(d.key,name,name,project,url,chair.url),writes=x.writes.length;
 const permit=(await get(facts)).permit;
 assert.equal(permit.body,directory.request(name,true));
 assert.equal(permit.direction,'appointment');assert.equal(permit.policy,'R16');assert.equal(permit.authorized,true);
 assert.deepEqual((await get(facts)).permit,permit);
 for(const bad of [{body:'任意文'},{historyClear:false},{allowed:false},{identityChecked:false},{key:'DEV-099/1'},
  {requester:'別名'},{url:facts.source},{source:facts.url},{project:'g-p-'+'a'.repeat(32)}])
  await assert.rejects(get({...facts,...bad}));
 assert.equal(x.writes.length,writes);
 const b=x.as({kind:'manual',designatedOwner:board,conversationUrl:chair.url});
 const response=standingFacts(d.key,name,name,project,url,chair.url,true);
 const ask=(request=permit.body,extra={})=>b.directoryPermit({...chair,stamp,request,facts:{...response,...extra}});
 await assert.rejects(ask());
 const change={name,parent:lead,url,id,version:0,sha256,key:d.key,date:'2026-12-15',appointment:{role,project}};
 const plan=registrationPlan(read(x.map.get('idx').path),readFileSync(x.map.get('org').path,'utf8'),change);
 const pre=await turn.outbox(x.host,chair).send(d.key,lead,'新設の事前通知',plan.notice);
 const item={key:d.key,digest:d.digest,summary:'着任'};
 assert.equal((await x.apply(board,{action:'receiveMany',data:{items:[item],directoryOnly:true}})).status,'verified');
 await assert.rejects(ask());await assert.rejects(get(facts));
 assert.equal((await x.host.syncDirectory({...chair,publish:true,handover:{kind:'appointment',change,notice:pre.key}})).status,'verified');
 const reply=(await ask()).permit;
 assert.equal(reply.body,'更新完了せり');assert.equal(reply.url,facts.source);assert(reply.published&&reply.authorized);
 assert.equal(reply.source,facts.url);assert.notEqual(reply.key,permit.key);
 assert.deepEqual((await ask(permit.body.split('\n')[0])).permit,reply);
 await assert.rejects(ask(permit.body+'追記'));
 await assert.rejects(ask(permit.body.replace('1回','2回')));
 await assert.rejects(ask('引用'+permit.body));await assert.rejects(ask('完了せり'));
 await assert.rejects(ask(permit.body,{url:facts.url}));await assert.rejects(get(facts));
});
test('R16 後継の本人指定と交代届の両原文を照合し、宛先違い・停止・権限のない呼出しを拒否',async t=>{
 const f=await callFixture(t,'new'),{x,settings}=f;
 const {binding,stamp}=settings,{origin,request}=verifiedMove(binding),h=origin.succession;
 const grant=x.as(origin),work={...settings,origin:asOffice(origin)};
 const args={...binding,stamp};
 const office=await grant.takeOffice(args);
 const k=await f.make();
 const facts=standingFacts('DEV-033/1',binding.who,h.successor,h.project,origin.conversationUrl,x.user(board).url);
 assert.equal((await k.begin('引継ぎ',work)).status,'checked');
 assert.equal((await k.directoryPermit(facts)).status,'stopped');
 const d=(await grant.runWhenFree({...binding,request})).delivery;
 assert.equal((await k.begin('引継ぎ',work)).status,'checked');
 const gate=await k.directoryPermit(facts);
 assert.equal(gate.status,'ready');const p=gate.permit;
 assert.equal(p.body,directory.request(h.successor));
 assert.equal(p.key,d.key+':handover-to-board');
 const delivery={...d,status:'delivered',office,post:p};
 assert.equal((await k.postStep({permit:{...p,body:'変更'},delivery})).status,'stopped');
 const view=await x.as(work.origin).inspectTurn({...binding,purpose:'resume'});
 assert.deepEqual(read(view.path).resume.unconfirmed,['DEV-033']);
 const ui=await k.postStep({permit:p,delivery});assert.equal(ui.action,'inspect',JSON.stringify(ui));
 for(const item of [{...facts,owner:lead},{...facts,url:facts.source}])
  assert.equal((await k.directoryPermit(item)).status,'stopped');
 for(const flags of [{quoted:true},{inEnvelope:true},{awaitingNumber:true},{origin:{...work.origin,revoked:true}}]){
  await k.begin('引継ぎ',{...work,...flags});
  assert.equal((await k.directoryPermit(facts)).status,'stopped');
 }
});
test('R16 取締役会の共通入口で受領直後の旧URLは拒否し、正本反映後に同一の後継へだけ返信',async t=>{
 const f=await callFixture(t,'new'),{settings,x}=f;
 const b=x.user(board),binding=settings.binding,{origin,request}=verifiedMove(binding),h=origin.succession;
 const host=x.as(origin),stamp=settings.stamp;
 await host.takeOffice({...binding,stamp});
 const d=(await host.runWhenFree({...binding,request})).delivery;
 const facts=standingFacts(d.key,binding.who,h.successor,h.project,origin.conversationUrl,b.url,true);
 const k=await f.make(),line=directory.request(h.successor);
 const boardSettings={...settings,binding:b,origin:{kind:'manual',designatedOwner:board,conversationUrl:b.url}};
 assert.equal((await k.begin(line,boardSettings)).command,'directory');
 assert.equal((await k.directoryPermit(facts)).status,'stopped');
 assert.equal((await k.receive({[d.key]:'引継ぎ'})).status,'verified');
 assert.equal((await k.directoryPermit(facts)).status,'stopped');
 const ix=x.map.get('idx'),org=x.map.get('org');
 const plan=handoverPlan(read(ix.path),readFileSync(org.path,'utf8'),{name:binding.who,from:binding.url,to:origin.conversationUrl,key:d.key,date:'2026-12-15'});
 for(const [v,body] of [[org,plan.tree],[ix,JSON.stringify(plan.index)]]){
  v.path=join(mkdtempSync(join(x.dir,'published-')),basename(v.path));writeFileSync(v.path,body);
  v.version++;v.sha256=hash(body);v.backing=v.id+v.version;
 }
 const gate=await k.directoryPermit(facts);
 assert.equal(gate.status,'ready',JSON.stringify(gate));assert.equal(gate.permit.body,'更新完了せり');
 const open=await k.postStep({permit:gate.permit});assert.equal(open.action,'inspect',JSON.stringify(open));
 assert.equal(open.url,facts.url);
 await k.begin(line.replace('引継','新規着任'),boardSettings);
 assert.equal((await k.directoryPermit(facts)).status,'stopped');
 await k.begin(line,{...boardSettings,quoted:true});
 assert.equal((await k.directoryPermit(facts)).status,'stopped');
});

test('廃止先を含む依頼は採番前に拒否し、別件の確認を続けられる',async t=>{
 const f=await callFixture(t,'normal'),{settings,x}=f,k=await f.make();
 assert.equal((await k.begin('台帳確認',settings)).status,'checked');
 const n=x.reads.length;
 for(const to of ['ThreadDeck','threaddeck',['取締役会','ThreadDeck'],['ThreadDeck','業務改善室']]){
  const r=await k.issue({authorized:true,ref:'DEV-866',to,subject:'単体試験',body:'試験'});
  assert.equal(r.diagnostic,'retired_recipient');assert.equal(r.status,'stopped');
  assert.equal((await k.send('DEV-866',to,'単体試験','試験')).diagnostic,'retired_recipient');
 }
 assert.equal(x.reads.length,n);assert.deepEqual(x.writes,[]);
 assert.equal((await k.end()).status,'checked');
});

test('DEV-048/61: normal read and owner save only, office-only reporting',async t=>{
 const x=await setup(t);
 const scope=who=>({...x.user(who),pending:false});
 const origin=who=>({kind:'manual',designatedOwner:who,conversationUrl:scope(who).url});
 const host=x.as(origin(lead)),period={from:'2026-12-15',to:'2026-12-15'};
 const {columns}=await import('./efficiency.mjs');
 const row={nonce:'b'.repeat(32),day:period.to,op:'overview',values:columns.map((_,i)=>+(i===0))};
 let pending=[row];x.service.effort={take(){const r=pending;pending=[];return r}};
 const checked=await host.inspectTurn({...scope(lead),purpose:'check'});
 assert.equal(read(checked.path).status,'checked');assert.deepEqual(x.writes,[]);
 assert.deepEqual(x.reads.slice().sort(),[lead,'idx','org'].sort());
 const officeHost=x.as(origin(office));
 const before=x.reads.length;
 for(const [h,b] of [[host,lead],[host,office],[x.host,office],[x.as({...origin(office),test:true}),office]])
  await assert.rejects(h.efficiency({...scope(b),period}));
 assert.equal(x.reads.length,before);
 const a=await officeHost.efficiency({...scope(office),period});
 assert(a.rows.every(r=>r[1]===null));assert.deepEqual(x.writes,[]);
 pending=[{...row,op:'other',nonce:'e'.repeat(32),awb:{revision:'a'.repeat(40),task:'development',model:'sol',outcome:'unhelpful',issue:'missed_check',comment:'proposal',extraReads:0,extraCalls:0}}];
 const saved=await host.runWhenFree({...scope(lead),request:record('DEV-997')});
 assert.equal(saved.status,'verified');assert.deepEqual(x.writes,[lead]);
 const report=await officeHost.efficiency({...scope(office),period});
 assert.deepEqual(report.rows.find(r=>r[0]===lead)[1].map(r=>r.slice(0,2)).sort(),[['other',1],['overview',1]]);
 assert(report.rows.filter(r=>r[0]!==lead).every(r=>r[1]===null));
 assert(!JSON.stringify(report).includes('DEV-997'));assert.deepEqual(x.writes,[lead]);
 assert.equal(report.awb.confirmed,1);assert.equal(report.awb.byRevision[0].observations,1);
 assert.deepEqual(report.awb.byRevision[0].improvementCandidates,[{task:'development',issue:'missed_check',count:1}]);
 await assert.rejects(officeHost.efficiency({...scope(office),ownerId:lead,period}));
 x.service.effort={take(){throw Error('broken')}};
 assert.equal((await host.runWhenFree({...scope(lead),request:record('DEV-998')})).status,'verified');
 assert.deepEqual(x.writes,[lead,lead]);
});

const replyDecision=i=>({ref:'DEV-701/'+i,to:lead,subject:'試験結果 '+i,body:'判断済みの原文 '+i,
 progress:{event:'batch-result-'+i,kind:'結果',job:'DEV-701/'+i,state:'完了',text:'確認 '+i}});
test('便71 原文を見て受領した便だけを登録順に返信し、配達後に進捗を確定する',async t=>{
 for(const batch of [false,true]){
  const f=await callFixture(t,'new'),{x,settings,summaries}=f,k=await f.make();
  const ds=[replyDecision(1),replyDecision(3)];
  await k.begin('次',settings);
  assert.equal((await k.replyMany(ds)).status,'stopped');
  assert.equal((await k.receive(summaries)).status,'verified');
  const b=f.reopen();
  assert.equal((await b.after()).pending,0);
  for(const bad of [{to:app},{ref:'DEV-701/4'},{progress:null},{authorized:true},{to:'ThreadDeck'}])
   assert.equal((await b.replyMany([ds[0],{...ds[1],...bad}])).status,'stopped');
  assert.equal((await b.replyMany([ds[0],ds[0]])).status,'stopped');
  assert.equal(x.writes.length,1);
  const start=Date.now();
  const rs=batch?await b.replyMany([...ds].reverse()):[await b.issue(ds[0]),await b.issue(ds[1])];
  if(batch)assert.equal(rs.status,'verified',JSON.stringify(rs));
  const sequence=batch?rs.sent:rs;
  assert.deepEqual(sequence.map(r=>r.key),['DEV-701/4','DEV-701/5'],JSON.stringify(rs));
  for(const [i,item] of sequence.entries()){
   const {receipt:r}=b.read(item.proof);
   assert(r.rechecked&&r.progress==='verified'&&r.original.endsWith(ds[i].body));
   assert.equal(r.stamps.length,2);
  }
  assert.equal(x.writes.length,11);
  console.log('reply-comparison',JSON.stringify({batch,calls:batch?1:2,ms:Date.now()-start,
    input:JSON.stringify(ds).length,output:JSON.stringify(rs).length,writes:x.writes.length-1}));
  assert.equal((await b.replyMany(ds)).status,'stopped');
  assert.equal((await b.end()).pending,0);
 }
});
test('便71 途中応答喪失で中断し、確認済みの先行便を再送しない',async t=>{
 const f=await callFixture(t,'new'),{x,settings,summaries}=f,k=await f.make();
 await k.begin('次',settings);
 await k.receive(summaries);
 x.service.loseAt=9;
 const ds=[1,2,3].map(replyDecision),out=await k.replyMany(ds);
 assert.equal(out.status,'interrupted',JSON.stringify(out));
 assert.equal(out.at,'DEV-701/2');assert.equal(out.sent.length,1);
 assert.equal(out.result.status,'reconcile');assert.equal(x.writes.length,9);
 assert.equal((await k.replyMany(ds)).status,'stopped');
 delete x.service.loseAt;
 const back=f.reopen();await back.begin('次',settings);
 const recovered=await back.issue({...ds[1],recover:out.result.operation});
 assert.equal(recovered.status,'verified',JSON.stringify(recovered));
 assert.equal(x.writes.length,11);assert.equal(x.writes.filter(y=>y===lead).length,2);
 assert.equal((await back.replyMany(ds)).status,'stopped');
 await back.end();
});

async function resumeFixture(t,fault={fail:board},request=send){
 const f=await recoveryFixture(t,{request,fault}),[counter]=f.x.writes.splice(0);
 const resume={...f.finish,mode:'resume'};
 return {...f,resume,counter};
}
test('後継の残部再開：受領済みの同報先と控えを保持し、未配達先に親便付き原文を一度だけ保存',async t=>{
 const parents=['DEV-701/3','DEV-701/1'],key='DEV-701/4';
 const request={action:'send',data:{...send.data,caseId:'DEV-701',number:4,to:[office,board],parents,body:'先頭行\n次の行'}};
 const {x,host,inspect,finish,resume,counter}=await resumeFixture(t,{fail:board},request);
 const sender=x.map.get(lead),original=bind(lead,sender.path).read(key);
 const item={key,digest:original.digest,summary:'受領済みの同報'};
 assert.equal((await x.apply(office,{action:'receiveMany',data:{items:[...x.items,item]}})).status,'verified');
 const saved=x.map.get(office);
 x.writes.length=0;
 assert.deepEqual((await host.successorRecovery(inspect)).pending,
  [{key,operation:resume.operation,delivered:false,resumable:true,missing:[board]}]);
 await assert.rejects(host.successorRecovery(finish));
 assert.deepEqual(x.writes,[]);
 const result=await host.successorRecovery(resume);
 assert.equal(result.status,'verified');assert.equal(result.key,key);assert.equal(result.operation,resume.operation);
 assert.equal(x.map.get(office),saved);assert.equal(x.map.get(lead),sender);
 assert.deepEqual(bind(board,x.map.get(board).path).read(key),original);
 const dest=new DatabaseSync(x.map.get(board).path,{readOnly:true}),prior=new DatabaseSync(saved.path,{readOnly:true});
 try{
  assert.deepEqual(dest.prepare('SELECT parent FROM edges WHERE key=? ORDER BY parent').all(key).map(r=>r.parent),[...parents].sort());
  assert.equal(dest.prepare('SELECT count(*) AS n FROM inbox WHERE key=? AND recipient=?').get(key,board).n,1);
  assert.equal(prior.prepare('SELECT count(*) AS n FROM inbox WHERE key=?').get(key).n,0);
  const history=prior.prepare('SELECT event,receipt,month FROM history WHERE key=? AND recipient=?').all(key,office);
  assert.equal(history.length,1);assert.equal(history[0].event,'ack:'+key);
  assert.equal(history[0].receipt,item.summary);assert.match(history[0].month,/^\d{4}-\d{2}$/);
 }finally{dest.close();prior.close()}
 const after=read(x.map.get(counter).path).body;
 assert.equal(after.completed['DEV-701'],resume.operation);assert.equal(after.next['DEV-701'],5);assert(!after.pending['DEV-701']);
 assert.deepEqual((await host.successorRecovery(inspect)).pending,[]);
 await assert.rejects(host.successorRecovery(resume));
 await assert.rejects(host.successorRecovery(finish));
 assert.deepEqual(x.writes,[board,counter]);
});
test('後継の残部再開：控えの応答喪失後、未保存の全宛先だけを照合して再開',async t=>{
 const {x,host,inspect,resume,counter}=await resumeFixture(t,{lose:lead});
 const saved=x.map.get(lead);
 assert.deepEqual((await host.successorRecovery(inspect)).pending,
  [{key:'DEV-700/1',operation:resume.operation,delivered:false,resumable:true,missing:[board,office]}]);
 assert.equal((await host.successorRecovery(resume)).status,'verified');
 assert.equal(x.map.get(lead),saved);
 assert.equal(x.writes.at(-1),counter);assert.deepEqual(x.writes.slice(0,-1).sort(),[board,office].sort());
 for(const to of [board,office])
  assert.deepEqual(bind(to,x.map.get(to).path).read('DEV-700/1'),bind(lead,saved.path).read('DEV-700/1'));
});
test('後継の残部再開：本人指定・同一担当・着任版・操作ID・保護状態と保存済み控えが必須',async t=>{
 const {x,host,origin,reviewed,inspect,resume}=await resumeFixture(t);
 await assert.rejects(x.host.successorRecovery(resume));
 await assert.rejects(x.as(origin).successorRecovery(resume));
 for(const adjust of [a=>a.designatedOwner=app,a=>a.kind='scheduled',a=>a.succession.ownerId=app,
  a=>a.succession.expectedOffice='a'.repeat(64),a=>a.succession.observation.opened.userMatched=false,
  a=>a.succession.observation.opened.quoted=true]){
  const bad=structuredClone(reviewed);adjust(bad);
  await assert.rejects(x.as(bad).successorRecovery(resume));
 }
 for(const extra of [{operation:'b'.repeat(64)},{operation:undefined},{stamp:'c'.repeat(64)},{ownerId:app}])
  await assert.rejects(host.successorRecovery({...resume,...extra}));
 assert.deepEqual(x.writes,[]);
 const hold=record('DEV-700'),job=hold.data.records[0],db=new DatabaseSync(x.map.get(lead).path,{readOnly:true});
 try{job.expected=jobVersion(db.prepare('SELECT * FROM jobs WHERE job=?').get(job.job))}finally{db.close()}
 Object.assign(job,{state:'本人判断待ち',hold:'確認中',resume:'本人判断後'});
 assert.equal((await x.apply(lead,hold)).status,'verified');
 const [pending]=(await host.successorRecovery(inspect)).pending;
 assert.equal(pending.protected,true);assert(!pending.resumable);
 await assert.rejects(host.successorRecovery(resume));
 assert.deepEqual(x.writes,[lead]);
 const missing=await resumeFixture(t,{fail:lead});
 await assert.rejects(missing.host.successorRecovery(missing.resume));
 assert.deepEqual(missing.x.writes,[]);
});
test('後継の残部再開：同報先の取得失敗を未配達と解釈せず、未配達先にも書かない',async t=>{
 const {x,host,inspect,resume}=await resumeFixture(t);
 x.service.badRead=office;
 const [pending]=(await host.successorRecovery(inspect)).pending;
 assert.equal(pending.delivered,false);assert(!pending.resumable);
 await assert.rejects(host.successorRecovery(resume));
 assert.deepEqual(x.writes,[]);
});
test('後継の残部再開：未配達先の保存競合では採番せず、採番競合でも配達を再実行しない',async t=>{
 for(const first of [true,false]){
  const {x,host,resume,counter}=await resumeFixture(t);
  x.service.race=first?board:counter;
  const result=await host.successorRecovery(resume);
  assert.equal(result.status,'reconcile');assert.equal(result.retry,false);
  assert.deepEqual(x.writes,first?[]:[board]);
  assert.equal(read(x.map.get(counter).path).body.pending['DEV-700'].id,resume.operation);
 }
});
test('後継の残部再開：配達途中に既存同報先の版が進んだら、元の照合結果で採番しない',async t=>{
 const {x,host,resume,counter}=await resumeFixture(t);
 const save=x.service.mcp__codex_apps__library_replace_library_file;
 x.service.mcp__codex_apps__library_replace_library_file=async req=>{
  const result=await save(req);
  if(req.library_file_id===board){
   const r=x.map.get(office);
   x.map.set(office,{...r,version:r.version+1,backing:office+(r.version+1)});
  }
  return result;
 };
 const result=await host.successorRecovery(resume);
 assert.equal(result.status,'reconcile');assert.equal(result.retry,false);
 assert.deepEqual(x.writes,[board]);
 assert.equal(read(x.map.get(counter).path).body.pending['DEV-700'].id,resume.operation);
});
test('後継の残部再開：途中応答喪失後は自動再試行せず、保存済みの宛先を再送せずに照合',async t=>{
 for(const step of ['delivery','counter']){
  const {x,host,inspect,finish,resume,counter}=await resumeFixture(t);
  x.service.lose=step==='delivery'?board:counter;
  const result=await host.successorRecovery(resume);
  assert.equal(result.status,'reconcile');assert.equal(result.retry,false);
  delete x.service.lose;
  const view=await host.successorRecovery(inspect);
  if(step==='delivery'){
   assert.deepEqual(x.writes,[board]);
   assert.deepEqual(view.pending,[{key:'DEV-700/1',operation:resume.operation,delivered:true}]);
   await assert.rejects(host.successorRecovery(resume));
   assert.equal((await host.successorRecovery(finish)).status,'verified');
  }else assert.deepEqual(view.pending,[]);
  await assert.rejects(host.successorRecovery(resume));
  assert.deepEqual(x.writes,[board,counter]);
 }
});
test('後継の残部再開：原文のない受領記録や同じ便番号の別の原文を未配達と扱わない',async t=>{
 const {x,host,inspect,resume}=await resumeFixture(t);
 const index=x.map.get('idx'),base=x.map.get(board);
 for(const kind of ['ack','conflict']){
  // Synthetic baseline with a valid anchor, so a bad hash cannot explain the refusal.
  const dir=mkdtempSync(join(x.dir,'archive-')),path=join(dir,basename(base.path));
  writeFileSync(path,readFileSync(base.path));
  if(kind==='ack'){
   const db=new DatabaseSync(path);
   try{db.prepare('INSERT INTO journal VALUES(?,?,?,?,?,?)').run('ack:DEV-700/1','DEV-700','受領','受領済み','owner','2026-12-01')}
   finally{db.close()}
  }else bind(board,path).send({...send.data,to:[office],body:'異なる原文'});
  const ix=read(index.path),row=ix.departments.find(d=>d.name===board);
  row.anchor.sha256=hash(readFileSync(path));
  const idx=join(dir,basename(index.path));writeFileSync(idx,JSON.stringify(ix));
  x.map.set('idx',{...index,path:idx,sha256:hash(readFileSync(idx))});
  x.map.set(board,{...base,path,sha256:row.anchor.sha256});
  hydrate(ix,row,x.map.get(board));
  assert.deepEqual((await host.successorRecovery(inspect)).pending,
   [{key:'DEV-700/1',operation:resume.operation,delivered:false,reason:'unproven'}]);
  await assert.rejects(host.successorRecovery(resume));
  assert.deepEqual(x.writes,[]);
 }
});
test('後継の残部再開：同報途中で応答が途絶えたら停止し、次の照合で残った一部署だけに配達',async t=>{
 const {x,host,inspect,resume,counter}=await resumeFixture(t,{lose:lead});
 x.service.loseAt=1;
 const result=await host.successorRecovery(resume);
 assert.equal(result.status,'reconcile');assert.equal(result.retry,false);
 assert.equal(x.writes.length,1);
 const [first]=x.writes,remaining=send.data.to.filter(n=>n!==first);
 assert.equal(remaining.length,1);
 const saved=x.map.get(first);
 delete x.service.loseAt;
 assert.deepEqual((await host.successorRecovery(inspect)).pending,
  [{key:'DEV-700/1',operation:resume.operation,delivered:false,resumable:true,missing:remaining}]);
 assert.equal((await host.successorRecovery(resume)).status,'verified');
 assert.equal(x.map.get(first),saved);
 assert.deepEqual(x.writes,[first,...remaining,counter]);
});

test('現任の次は一回だけ自台帳を準備し、旧番号の配達と受領を維持する',async t=>{
 const f=await callFixture(t,'normal'),{x,settings}=f,k=await f.make();
 delete settings.binding.pending;
 for(const [word,flags] of [['次',{quoted:true}],['二',{awaitingNumber:true}],['一覧',{}],['次の説明',{}],['次',{inEnvelope:true}]]){
  const view=await k.begin(word,{...settings,...flags});
  assert.equal(view.status,'checked');assert.equal(view.senderStage,undefined);await k.end();
 }
 assert.deepEqual(x.writes,[]);
 const first=await k.begin('次 // 20261216-001122-12345678',settings);
 assert.equal(first.senderStage?.status,'verified',JSON.stringify(first).slice(0,300));
 assert.equal(first.pending,0);assert.deepEqual(x.writes,[app]);
 assert.equal((await f.reopen().end()).pending,0);
 const mail=await x.mail.send('DEV-701',app,'移行中','一部署のみ準備');
 assert.equal(mail.status,'verified');assert.equal(mail.key,'DEV-701/4');
 const again=f.reopen(),v=await again.begin('次。',settings);
 assert.equal(v.senderStage?.status,'ready');assert.equal(v.pending,1);
 assert.equal((await again.receive({[mail.key]:'旧番号を受領'})).status,'verified');
 assert.equal((await again.end()).pending,0);
 assert.equal(x.writes.filter(i=>i===app).length,3); // stage, delivery, receipt
 assert.equal(read(x.map.get('idx').path).lanes.schema,1);
 const audit=await again.begin('一覧',settings);
 assert.deepEqual(audit.senderPreparation,{activeCount:4,readyCount:1,remaining:[lead,board,office]});
 assert.equal((await again.end()).pending,0);
 assert.equal(x.writes.filter(i=>i===app).length,3);
});
test('業務改善室の順次進行で自部署だけ準備し、未移行の空の宛先も含む。試験は送信前に打ち切る',async t=>{
 const f=await callFixture(t,'new'),{x,settings}=f,k=await f.make();
 delete settings.binding.pending;
 const start=await k.begin('順次進行',settings);
 assert.equal(start.senderStage?.status,'verified',JSON.stringify(start).slice(0,400));
 assert.equal(start.series?.source,'1');assert.equal(start.series?.total,3);
 assert.deepEqual(x.writes,[office]);assert.equal(start.pending,3);
 const task=await k.series();
 assert.equal(task.task.name,board);
 assert.equal((await k.series({type:'error',reason:'cancel',token:task.task.token})).remaining,3);
 assert.equal((await k.end()).pending,3);
 assert.deepEqual(x.writes,[office]);
});

test('長い受信原文をまとめて読み、出力制限があるホストでも全文を受領できる',async t=>{
 const f=await callFixture(t,'normal'),{x,settings,tools}=f;
 delete settings.binding.pending;
 const body='あ😀e\u0301\n'.repeat(6000);
 const mail=await x.mail.send('DEV-701',app,'長い原文',body);
 assert.equal(mail.status,'verified');
 const original=bind(app,x.map.get(app).path).read(mail.key).original;
 const exec=tools.exec_command, chunks=[];
 let shortHost=false, cutCommand;
 tools.exec_command=async args=>{
  const out=await exec(args);
  if(args.cmd.startsWith('python3 -I -c ')&&args.cmd.includes('/response.json')){
   chunks.push(args.cmd);
   if(shortHost&&!cutCommand&&/ [1-9]\d* 16384$/.test(args.cmd)){
    cutCommand=args.cmd;return {...out,output:'truncated'};
   }
  }
  return out;
 };
 const k=await f.make();
 const first=await k.begin('次',settings);
 assert.equal(first.status,'checked');
 assert.equal(first.letters.find(r=>r.key===mail.key).original,original);
 assert.ok(chunks.length>0);
 const largeRead=chunks.find(cmd=>cmd.endsWith(' 0 16384'));
 assert.ok(largeRead);
 await k.end();
 chunks.length=0;shortHost=true;
 const second=await k.begin('次',settings);
 assert.ok(cutCommand);
 assert.equal(second.letters.find(r=>r.key===mail.key).original,original);
 const retry=chunks[chunks.indexOf(cutCommand)+1];
 assert.equal(retry,cutCommand.replace(/ 16384$/,' 4096'));
 assert.equal((await k.receive({[mail.key]:'全文を確認'})).status,'verified');
 assert.equal((await k.end()).pending,0);
});
test('便87 短縮入口は再接続時も現任と原本を照合し、承認済み範囲の資料のみ返す',async t=>{
 const f=await callFixture(t,'new'),k=await f.make();
 const settings={...f.settings,binding:{...f.settings.binding,pending:false}};
 assert.equal((await k.begin('次',settings)).status,'checked');
 assert.equal((await k.receive(f.summaries)).status,'verified');
 assert.equal((await k.end()).status,'checked');
 assert.equal((await k.begin('この便の控えを照合',settings)).status,'checked');
 const keys=f.x.items.map(x=>x.key);
 const before=f.x.writes.slice();
 const output=await k.evidence(keys);
 assert.equal(output.status,'checked',JSON.stringify(output));
 assert.equal(output.count,3);
 assert.equal(output.same,false);
 const entries=read(output.path).entries;
 assert.deepEqual(entries.map(r=>r.key),keys);
 assert(entries.every(r=>r.received&&!r.sentCopy&&hash(r.original)===r.digest));
 const reconnected=f.reopen();
 assert.deepEqual(await reconnected.evidence(keys),{...output,same:true});
 assert.deepEqual(f.x.writes,before);
 await reconnected.end();
 assert.equal((await reconnected.evidence(keys)).status,'stopped');
 const retired={...f.settings,origin:{...f.settings.origin,conversationUrl:'https://chatgpt.com/c/10000000-0000-0000-0000-000000000001',acting:true},binding:{...f.settings.binding,pending:true}};
 const host=f.x.as(retired.origin);
 await assert.rejects(host.inspectTurn({...retired.binding,purpose:'evidence',stamp:retired.stamp,evidenceKeys:keys}));
});

test('省力入口は終端の再接続で最新の一回を使い、新着を隠さない',async t=>{
 const f=await callFixture(t,'normal'),opts={...f.settings,binding:{...f.settings.binding,pending:false},compact:true};
 const k=await f.make(),exec=f.tools.exec_command;
 let checks=0;
 f.tools.exec_command=async req=>{
  if(req.cmd.includes('turn-view.mjs')&&/ (check|reuse|inline) /.test(req.cmd))checks++;
  return exec(req);
 };
 assert.equal((await k.begin('状況',opts)).pending,0);
 const start=checks;
 const ended=await f.reopen().end();
 assert.equal(ended.status,'checked');assert.equal(ended.pending,0);
 assert.equal(checks-start,1);
 assert.equal((await f.reopen().end()).status,'stopped');
 const a=await f.make();
 const first=await a.begin('次',opts);
 assert.equal(first.waiting.length,4);
 assert.equal(first.remaining,4);
 assert.equal(first.jobs,undefined);
 assert.equal(a.jobs(['DEV-900']).jobs[0].hold,'端末待ち');
 assert.equal(a.jobs(['DEV-900','missing']).status,'unconfirmed');
 const sent=await f.x.mail.send('DEV-701',app,'途中','照合対象');
 const late=await f.reopen().end();
 assert.equal(late.status,'review');assert.equal(late.check.letters[0].key,sent.key);
});

test('開発CIを同じコミットごとに集約し未確認・不合格を成功にせず本文を返さない',async t=>{
 const {default:entry}=await import('./turn-call.cjs');
 const repo='nita-kengo/test',head='1'.repeat(40),event='push';
 const tasks=[1,2].map(run=>({repo,head,event,workflow:10+run,run}));
 let runs=0,jobs=0,partial=false,changed=false;
 const tools={
  mcp__codex_apps__github_fetch_commit_workflow_runs:async()=>{
   runs++;
   return {structuredContent:{has_more:partial,workflow_runs:tasks.map(t=>({id:t.run,workflow_id:t.workflow,head_sha:head,status:'completed',conclusion:'success'}))}};
  },
  mcp__codex_apps__github_fetch_workflow_run_jobs:async({run_id})=>{
   jobs++;
   return {structuredContent:{jobs:[{id:40+run_id,run_id,head_sha:changed?'2'.repeat(40):head,name:'secret',
     status:'completed',conclusion:run_id===1?'success':'failure'}]}};
  }
 };
 const ctx={revision:head,view:{status:'checked'},options:{origin:{kind:'manual'}}};
 const k=entry({tools,revision:head,load:()=>ctx});
 const r=await k.ci(tasks);
 assert.equal(r.status,'review');assert.equal(runs,1);assert.equal(jobs,2);
 assert.equal(r.results[0].status,'passed');assert.deepEqual(r.results[1].jobs,[[42,'failure']]);
 assert(!JSON.stringify(r).includes('secret'));
 changed=true;assert.equal((await k.ci(tasks)).status,'unconfirmed');
 partial=true;assert.equal((await k.ci(tasks)).status,'unconfirmed');assert.equal(jobs,4);
 assert.equal((await k.ci([tasks[0],tasks[0]])).status,'unconfirmed');assert.equal(runs,3);
 partial=false;changed=false;
 const target={repo,head,event,workflow:11};
 assert.equal((await k.build(target)).status,'passed');assert.equal(jobs,5);
 assert.equal((await k.build({...target,workflow:30},{waitMs:0})).status,'waiting');
 tasks[1].workflow=11;
 assert.equal((await k.build(target)).status,'unconfirmed');assert.equal(jobs,5);
 assert.equal((await k.build(tasks[0])).status,'unconfirmed');assert.equal(runs,6);
 ctx.closed=true;
 assert.equal((await k.ci(tasks)).status,'unconfirmed');assert.equal(runs,6);
});

test('成功直後の成果物照合は指定名を一度だけ取得し、別版・期限切れ・重複を採用しない',async()=>{
 const {default:entry}=await import('./turn-call.cjs');
 const head='1'.repeat(40),repo='nita-kengo/test',target={repo,head,event:'push',workflow:15},opts={artifactName:'app-debug'};
 const file={id:8,name:'app-debug',size_in_bytes:70,expired:false,workflow_run:{id:3,head_sha:head},url:'private'};
 let files=[file],outcome='success',calls=[0,0,0];
 const tools={
  mcp__codex_apps__github_fetch_commit_workflow_runs:async()=>{
   calls[0]++;return {structuredContent:{workflow_runs:[{id:3,workflow_id:15,status:'completed',conclusion:outcome}]}};
  },
  mcp__codex_apps__github_fetch_workflow_run_jobs:async()=>{
   calls[1]++;return {structuredContent:{jobs:[{id:4,status:'completed',conclusion:outcome}]}};
  },
  mcp__codex_apps__github_fetch_workflow_run_artifacts:async a=>{
   calls[2]++;assert.deepEqual(a,{repo_full_name:repo,run_id:3,name:'app-debug'});return {structuredContent:{artifacts:files}};
  }
 };
 const ctx={revision:head,view:{status:'checked'},options:{origin:{kind:'manual'}}};
 const k=entry({tools,revision:head,load:()=>ctx});
 assert.deepEqual(await k.build(target,opts),{status:'passed',results:[{run:3,status:'passed',jobs:1,artifact:{id:8,bytes:70}}]});
 assert.deepEqual(calls,[1,1,1]);
 outcome='failure';assert.equal((await k.build(target,opts)).status,'review');assert.equal(calls[2],1);outcome='success';
 assert.equal((await k.ci([{...target,run:3}],opts)).status,'passed');
 for(const set of [[],[file,{...file,id:9}],...[{expired:true},{expires_at:'2000-01-01'},{name:'other'},
  {workflow_run:{id:5,head_sha:head}},{workflow_run:{id:3,head_sha:'0'.repeat(40)}},{size_in_bytes:0},{digest:'bad'}].map(d=>[{...file,...d}])]){
  files=set;const result=await k.build(target,opts);
  assert.equal(result.status,'unconfirmed');assert.equal(result.results[0].stage,'artifact');
 }
});

test('便94 compact next real projection retains originals across host reconnect',async t=>{
 const f=await callFixture(t,'new'),k=await f.make();
 const first=await k.begin('次',{...f.settings,compact:true});
 assert.equal(first.letters.length,3);
 assert.equal(first.inboxVersions.length,3);
 const again=f.reopen();
 assert.deepEqual(again.read("view").letters,first.letters);
 const unchanged=await f.reopen().after();
 assert.equal(unchanged.sameInbox,true);assert.equal(unchanged.letters,undefined);
 assert.equal(f.x.writes.length,0);
 const accepted=await again.receive(f.summaries);
 assert.equal(accepted.status,'verified');
 const after=accepted.check??await f.reopen().after();
 assert.equal(after.pending,0);
 assert.deepEqual(after.removedMail,first.letters.map(l=>l.key));
});

test('AWB-032 bundled owner queue and normal read share inspections, never business writes',async t=>{
 const f=await callFixture(t,'normal'),k=await f.make(),opt={...f.settings,binding:{...f.settings.binding,pending:false},compact:true};
 const staged=await k.begin("次",opt);assert.equal(staged.workAdvice,undefined);
 assert.equal(staged.senderStage.status,"verified");await k.end();f.x.writes.length=0;
 const a=await k.begin('次',opt);
 assert.equal(a.status,'checked');
 assert.equal(a.workAdvice?.action,'explain_wait',JSON.stringify(a.workAdvice));
 assert.equal(a.workAdvice.readOnly,true);
 assert.equal(k.workFeedback().byModel.unknown,1);
 assert.equal((await k.end()).pending,0);
 const b=await k.begin('確認待ち事項の確認',opt);
 assert.equal(b.command,'other');
 const r=await k.workRead({readRequired:true,job:a.workAdvice.job,
  model:{family:'sol',source:'runtime',current:true}});
 assert.equal(r.view.status,'checked');
 assert.equal(r.advice?.action,'explain_wait',JSON.stringify(r.advice));
 const report=f.reopen().workFeedback({actual:'explain_wait',outcome:'none',issue:'none'});
 assert.equal(report.byModel.sol,1);
 assert.equal(report.metrics.extraReads.total,0);
 assert.equal(JSON.stringify(report).includes(a.workAdvice.job),false);
 assert.equal((await f.reopen().end()).pending,0);
 assert.equal(f.x.writes.length,0);
});

test('DEV-048/102: ordinary bundled startup, same owner write, no additional report or transfer',async t=>{
 const f=await callFixture(t,'normal'),k=await f.make(),opt={...f.settings,binding:{...f.settings.binding,pending:false},compact:true};
 const sha=execFileSync('git',['-C',f.repo,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
 const who=f.settings.binding.who;
 const x=f.x,scope={...x.user(office),pending:false},host=x.as({kind:'manual',designatedOwner:office,conversationUrl:scope.url});
 const day=new Date(Date.now()+32400000).toISOString().slice(0,10);
 const report=async()=>host.efficiency({...scope,period:{from:day,to:day},runtimeRevision:sha});
 const first=await k.begin('通常開発',opt);
 assert.equal(first.status,'checked');
 assert.equal(f.load('kuranoe.effort.v1')[0].started,sha);
 assert.equal((await f.reopen().end()).status,'checked');
 assert.deepEqual(x.writes,[]);
 const before=await report();
 assert.equal(before.rollout.eligible,owners.length);
 assert(before.startupReview.noEvidence.includes(who));
 assert.deepEqual(before.startupReview.activityWithoutStart,[]);
 assert.deepEqual(before.rollout.byRevision,[{revision:sha,confirmed:0,unconfirmed:owners.length}]);
 const next=await f.reopen().begin('次',opt);
 assert.equal(next.status,'checked');
 x.writes.length=0;
 const saved=await f.reopen().record(record('DEV-995').data.records);
 assert.equal(saved.status,'verified');
 assert.deepEqual(x.writes,[who]);
 const n=x.reads.length;
 const after=await report();
 assert.deepEqual(after.rollout.byRevision,[{revision:sha,confirmed:1,unconfirmed:owners.length-1}]);
 assert.equal(after.rollout.current,sha);
 assert(!after.startupReview.noEvidence.includes(who));
 assert(!after.startupReview.activityWithoutStart.includes(who));
 assert.deepEqual(x.writes,[who]);
 assert.deepEqual(x.reads.slice(n).sort(),[...owners,'idx','org'].sort());
 assert(!JSON.stringify(after.rollout).includes(who));
});

test('取締役会の現任後継は配達済みの交代届・対象版と現任の権限で自己承認し、自身の交代だけを公開できる',async t=>{
 const x=await setup(t),binding=x.user(board),{origin,request}=verifiedMove(binding);
 const next=x.as(origin),office=asOffice(origin),chair=x.as(office);
 assert.equal((await next.takeOffice({...binding,stamp:currentStamp()})).status,'verified');
 const d=(await next.runWhenFree({...binding,request})).delivery;
 const change={name:board,from:binding.url,to:origin.conversationUrl,key:d.key,date:'2026-12-15'};
 const plan=handoverPlan(read(x.map.get('idx').path),readFileSync(x.map.get('org').path,'utf8'),change);
 const handover={change,notice:'self:'+plan.index.org_sha256},input={...binding,publish:true,handover};
 await assert.rejects(chair.syncDirectory({...input,handover:{change,notice:'self:'+'0'.repeat(64)}}));
 await assert.rejects(x.host.syncDirectory(input));
 for(const flag of ['stopped','test','revoked'])await assert.rejects(x.as({...office,[flag]:true}).syncDirectory(input));
 assert.equal((await chair.syncDirectory(input)).status,'verified');
 assert.equal(readFileSync(x.map.get('org').path,'utf8'),plan.tree);
 await assert.rejects(chair.syncDirectory(input));
});
