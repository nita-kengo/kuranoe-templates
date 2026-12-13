import test from 'node:test';
import assert from 'node:assert/strict';
import {join,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {execSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import connect from './ledger-host.cjs';
import writer from './ledger-writer.cjs';
import turn from './turn.cjs';
import {audit} from './direct-ledger.mjs';
import {hash,init,filename,bind} from './work-ledger.mjs';
import {render,directoryDigest} from './workspace.mjs';
import {hydrate} from './ledger-lanes.mjs';
import {preflight} from './save-check.mjs';
const [lead,board,app,office]=['開発統括','取締役会','WalkHeading','業務改善室'];
const owners=[lead,board,app,office];
const record=job=>({action:'record',data:{records:[{job,event:'test-'+job,kind:'記録',state:'進行中',text:'試験',expected:null}]}});
const send={action:'send',data:{caseId:'DEV-700',number:1,to:[board,office],subject:'同報',body:'原文'}};
const read=p=>JSON.parse(readFileSync(p,'utf8'));
async function setup(t){
 const dir=mkdtempSync(join(tmpdir(),'lanes-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const deps=owners.map((name,i)=>{
  const file=filename(name);init(join(dir,file),name);
  return {name,url:'https://chatgpt.com/c/00000000-0000-0000-0000-'+String(i+1).padStart(12,'0'),file,library_file_id:name,version:1};
 });
 const tree=render(deps.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n',{departments:deps});
 const items=[];
 for(let i=1;i<=3;i++){
  const actor=bind(lead,join(dir,filename(lead))),key=actor.send({caseId:'DEV-701',number:i,to:[board,office],subject:'同報',body:'原文'+i});
  for(const to of [board,office])actor.deliver(key,to,join(dir,filename(to)));
  items.push({key,digest:actor.read(key).digest,summary:'便別 '+i});
 }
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
 const host=connect(service,reader,writer,import.meta.dirname,join(dir,'log'));
 const op=mode=>({...user(lead),mode,expected:map.get('idx').version,count:2});
 const seed=await host.laneAdmin(op('seed'));
 const ids=seed.files.map((p,i)=>{insert('seq'+i,p,0);return 'seq'+i});
 await host.laneAdmin({...op('activate'),ids});
 assert.deepEqual(writes.splice(0),['idx']);
 const snapshot=()=>host.laneSnapshot(user(lead)),rollback=()=>host.laneAdmin(op('rollback'));
 const apply=(who,request)=>host.runWhenFree({...user(who),request});
 events.length=reads.length=0;
 return {dir,items,map,host,writes,reads,user,service,snapshot,rollback,apply,op,events,mail:turn.outbox(host,user(lead))};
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
 for(const args of [['DEV-701/90',board],['DEV-701/0',board],[ref,lead],[ref,[board,board]],[ref,'非登録'],[ref,[]]])
  await assert.rejects(x.mail.send(...args,sub,body));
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
