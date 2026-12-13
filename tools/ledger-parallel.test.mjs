import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {replica,openReplica} from './ledger-parallel.mjs';
import {audit} from './direct-ledger.mjs';
import {filename,hash,init,bind} from './work-ledger.mjs';
import {render,directoryDigest} from './workspace.mjs';
import {overview} from './ledger-overview.mjs';
const [lead,board,app,office]=['開発統括','取締役会','WalkHeading','業務改善室'];
const owners=[lead,board,app,office];
const url=i=>'https://chatgpt.com/c/00000000-0000-0000-0000-'+String(i).padStart(12,'0');
const binding=who=>({who,ownerId:who,url:url(owners.indexOf(who)+1)});
const record=(job='DEV-900')=>({action:'record',data:{records:[{job,event:'test-'+job,kind:'記録',state:'進行中',text:'試験',expected:null}]}});
function make(t){
 const dir=mkdtempSync(join(tmpdir(),'check-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const deps=owners.map((name,i)=>{
  const file=filename(name);init(join(dir,file),name);
  return {name,url:url(i+1),file,library_file_id:name,version:1};
 });
 const tree=render(deps.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n',{departments:deps});
 const actor=n=>bind(n,join(dir,filename(n)));
 const items=[];
 for(const [i,n] of [lead,app,lead].entries()){
  const sender=actor(n),key=sender.send({caseId:'DEV-701',number:i+1,to:[board,office],subject:'同報',body:'原文'+i});
  for(const to of [board,office])sender.deliver(key,to,join(dir,filename(to)));
  items.push({key,digest:sender.read(key).digest,summary:'便別 '+i});
 }
 for(const d of deps)d.sha256=hash(readFileSync(join(dir,d.file)));
 const ix=audit({mode:'direct',cutover:{at:'t'},departments:deps,org_version:'1',org_sha256:hash(tree),
  org_directory_sha256:directoryDigest(tree,deps)},dir);
 const pin=replica(ix,tree,dir);
 t.after(()=>rmSync(pin.root,{recursive:true,force:true}));
 const receive={action:'receiveMany',data:{items,records:record().data.records}};
 return {pin,ix,tree,dir,receive,...openReplica(pin)};
}
const exec=promisify(execFile);
test('三部署が同時予約・独立プロセスで確定。共通索引の更新なし。二重集計・月別履歴と旧形式への復元',async t=>{
 const x=make(t),before=x.collect({verify:true});
 const jobs=[board,office,app].map((name,i)=>{
  const b=binding(name),req=i===2?record():x.receive;
  const ticket=x.prepare(b,req);
  assert.equal(x.reserve(b,ticket,req).locks,1);
  return [b,ticket,req];
 });
 assert.equal(x.collect().status,'busy');
 const child="import {openReplica} from './ledger-parallel.mjs';const [pin,...args]=JSON.parse(process.argv[1]);console.log(JSON.stringify(openReplica(pin).finish(...args)))";
 const results=await Promise.all(jobs.map(args=>exec(process.execPath,['--experimental-sqlite','--input-type=module','-e',child,JSON.stringify([x.pin,...args])],{cwd:import.meta.dirname})));
 assert(results.every(r=>JSON.parse(r.stdout).status==='verified'));
 const {index,dir,changed,stamp}=x.collect({verify:true,previous:before.stamp});
 assert.equal(index.pending,0);assert.equal(index.received,6);
 assert.equal(overview(index,x.tree).report.total.letters,0);
 assert.deepEqual(index.nextNumbers,x.ix.nextNumbers);
 assert.deepEqual(changed,[board,app,office]);assert.deepEqual(x.collect({previous:stamp}).changed,[]);
 for(const name of [board,office]){
  const cx=new DatabaseSync(join(dir,filename(name)),{readOnly:true});
  const history=cx.prepare('select key,receipt from history where recipient=? order by seq').all(name);
  assert.deepEqual(history.map(h=>[h.key,h.receipt]),x.receive.data.items.map(i=>[i.key,i.summary]));cx.close();
 }
 assert.equal(readdirSync(join(x.pin.root,'shared')).filter(n=>n.startsWith('v')).length,1);
 assert.deepEqual(audit(x.ix,x.dir).departments,x.ix.departments);
 assert.deepEqual(audit(index,dir).departments,index.departments);
});
test('同部署競合・別部署代理・原文の改変と同一送信者の抜取りを拒否、保存後は再受領しない',t=>{
 const x=make(t),b=binding(board),req=x.receive;
 const skip=structuredClone(req);skip.data.items.splice(1,1);
 assert.throws(()=>x.prepare(b,skip),/unordered/);
 const modified=structuredClone(req);modified.data.items[2].digest='b'.repeat(64);
 assert.throws(()=>x.prepare(b,modified),/stale letter/);
 const first=x.prepare(b,req),second=x.prepare(b,req);
 x.reserve(b,first,req);
 assert.throws(()=>x.reserve(b,second,req),/stale/);
 assert.throws(()=>x.finish(binding(office),first,req),/wrong plan/);
 assert.throws(()=>x.finish(b,first,modified),/wrong plan/);
 assert.equal(x.finish(b,first,req,{stopAfter:1}).status,'interrupted');
 const resumed=openReplica(x.pin);
 assert.equal(resumed.finish(b,first,req).saved,0);
 assert.equal(resumed.finish(b,first,req).saved,0);
 const {index}=resumed.collect({verify:true});
 assert.equal(index.pending,3);assert.equal(index.uniquePending,3);assert.equal(index.received,3);
 assert.throws(()=>resumed.prepare(b,req));
});
test('同報は共通採番と関係部署だけを予約し、送信控え後に停止。独立部署の記録を維持して残りの宛先のみ再開',t=>{
 const x=make(t),b=binding(lead),q={action:'send',data:{caseId:'DEV-701',number:4,to:[board,office],subject:'試験',body:'原文'}};
 const ticket=x.prepare(b,q);assert.equal(x.reserve(b,ticket,q).locks,4);
 assert.equal(x.finish(b,ticket,q,{stopAfter:1}).saved,1);
 assert.throws(()=>x.prepare(binding(board),x.receive),/busy/);
 const a=binding(app),r=record(),other=x.prepare(a,r);
 x.reserve(a,other,r);x.finish(a,other,r);
 assert.equal(x.collect().status,'busy');
 assert.equal(openReplica(x.pin).finish(b,ticket,q).saved,2);
 const {index,dir}=x.collect({verify:true});
 assert.equal(index.nextNumbers['DEV-701'],5);
 assert.equal(index.pending,8);assert.equal(index.uniquePending,4);
 assert.equal(index.departments[2].progress[0].job,'DEV-900');
 for(const n of [board,office])assert.equal(bind(n,join(dir,filename(n))).read('DEV-701/4').original,bind(lead,join(dir,filename(lead))).read('DEV-701/4').original);
 assert.throws(()=>x.prepare(b,q),/number conflict/);
});
test('同報の部分予約を撤回。別担当の予約を解除せず、古い集計や改変した保存用実体で進めない',t=>{
 const x=make(t),b=binding(lead),q={action:'send',data:{caseId:'DEV-701',number:4,to:[board,office],subject:'試験',body:'原文'}};
 const ticket=x.prepare(b,q),a=binding(office),other=x.prepare(a,x.receive);
 x.reserve(a,other,x.receive);
 assert.throws(()=>x.reserve(b,ticket,q),/stale/);
 assert.deepEqual(x.collect().owners,[office]);
 x.finish(a,other,x.receive);
 const fresh=x.prepare(b,q);x.reserve(b,fresh,q);
 writeFileSync(join(x.pin.root,fresh.folder,'stage',filename(board)),'bad');
 assert.throws(()=>x.finish(b,fresh,q),/unverified/);
 const stale=structuredClone(x.ix);stale.pending++;
 assert.throws(()=>replica(stale,x.tree,x.dir),/audit mismatch/);
 assert.throws(()=>openReplica({...x.pin,epoch:'c'.repeat(64)}));
});
test('同報予約途中の停止は同一の準備資料で取得済み部分だけ解除し、全予約後の解除を阻止',t=>{
 const x=make(t),b=binding(lead),req={action:'send',data:{caseId:'DEV-701',number:4,to:[board,office],subject:'試験',body:'原文'}};
 const ticket=x.prepare(b,req);
 assert.equal(x.reserve(b,ticket,req,{stopAfter:2}).status,'interrupted');
 assert.throws(()=>x.finish(b,ticket,req),/missing/);
 assert.throws(()=>x.abandonPartial(binding(office),ticket,req),/wrong plan/);
 assert.equal(openReplica(x.pin).abandonPartial(b,ticket,req).released,2);
 assert.equal(x.collect({verify:true}).index.pending,6);
 const fresh=x.prepare(b,req);x.reserve(b,fresh,req);
 assert.throws(()=>x.abandonPartial(b,fresh,req),/not a partial/);
 assert.equal(x.finish(b,fresh,req).saved,3);
});
