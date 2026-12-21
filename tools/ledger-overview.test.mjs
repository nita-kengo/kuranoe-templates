import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,copyFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {bind,hash,filename,init} from './work-ledger.mjs';
import {stage,audit,reconcile,deadline} from './direct-ledger.mjs';
import {overview,formatOverview,verifyPublishedLinks,preparationSnapshot} from './ledger-overview.mjs';
import {DatabaseSync} from 'node:sqlite';
import {directoryDigest} from './workspace.mjs';
import {inspect} from './work-ledger.mjs';
const a='開発統括',b='業務改善室',c='取締役会',z='ThreadDeck';
const now=Date.parse('2026-01-01T08:30:00+09:00');
function setup(t){
 const dir=mkdtempSync(join(tmpdir(),'view-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 let tree='',seq=0;
 const live={},path=n=>join(dir,filename(n));
 const departments=[a,b,c,z].map((name,i)=>{
  init(path(name),name);live[name]={id:name,version:0};
  const url='https://chatgpt.com/c/00000000-0000-0000-0000-00000000000'+i;
  tree+='- ['+name+']('+url+')\n';
  return {name,url,library_file_id:name,version:0,file:filename(name),sha256:hash(readFileSync(path(name)))};
 });
 const idx=audit({mode:'direct',cutover:{at:'t'},org_sha256:hash(tree),departments},dir);
 const update=(ix,actor,req)=>{
  const out=join(dir,'out'+(++seq)),url=departments.find(x=>x.name===actor).url;
  const reserved=stage(ix,dir,actor,url,req,out);
  for(const {name,file} of reserved.operation.changes){
   copyFileSync(join(out,file),path(name));live[name].version++;
  }
  return {reserved,after:reconcile(reserved,dir,actor,url,reserved.operation.id,live).index};
 };
 const send=(ix,to=[b,c],number=1)=>update(ix,a,{action:'send',data:{caseId:'DEV-888',number,
  to,subject:'要回答',body:'回答期限　2026-01-02 09:00\n本文は集計しない'}});
 return {idx,dir,path,live,tree,send,update};
}
test('従来の採番のまま移行準備数と現役の未移行名を一覧に表示。版・集計が違えば未確認',t=>{
 const {idx,tree}=setup(t);
 idx.lanes={schema:1,epoch:'test'};
 const current=()=>overview(idx,tree,{now});
 assert.equal(current().report.senderPreparation,null);
 assert.throws(()=>preparationSnapshot(idx,[false,true,null,false]));
 idx.senderPreparation=preparationSnapshot(idx,[false,true,false,false]);
 const mixed=current();
 assert.deepEqual(mixed.report.senderPreparation,{activeCount:3,readyCount:1,remaining:[a,c]});
 assert.match(formatOverview(mixed),/3部署中1部署が準備済み/);
 assert.match(formatOverview(mixed),/未移行の2部署　開発統括、取締役会\n/);
 idx.senderPreparation.remaining.reverse();
 assert.equal(current().report.senderPreparation,null);
 idx.senderPreparation=preparationSnapshot(idx,[true,true,true,false]);
 assert.match(formatOverview(current()),/未移行の部署はありません/);
 idx.lanes.epoch='different';
 assert.equal(current().report.senderPreparation,null);
 idx.lanes.schema=2;
 assert.equal(current().report.senderPreparation,undefined);
 assert.doesNotMatch(formatOverview(current()),/移行準備/);
});
test('初回、変更なし、照会中の同報、期限通過、宛先別の受領。原文・差分・生IDを出さない',t=>{
 const {idx,tree,dir,path,send,update,live}=setup(t);
 const first=overview(idx,tree,{now});
 const {reserved,after}=send(idx);
 const during=overview(reserved,tree,{previous:first.cache,now});
 assert.equal(during.report.total,null);
 assert.deepEqual(during.report.counts[1].slice(1,4),[null,null,null]);
 const before=JSON.stringify(after),bytes=readFileSync(path(b));
 const result=overview(after,tree,{previous:first.cache,now,live});
 assert.deepEqual(result.report.total,{letters:1,deliveries:2,cases:1});
 assert.match(result.report.priority[0].reason,/要回答/);
 assert.deepEqual(result.report.counts[3].slice(1,4),[0,0,0]);
 assert.equal(result.report.priority.length,2);
 assert.doesNotMatch(JSON.stringify(result.report),/本文は集計しない|deltas|sha256|urlIdPairs|library_file_id/);
 const same=overview(after,tree,{previous:result.cache,now});
 assert.deepEqual(same.report.review,[]);
 assert.equal(JSON.stringify(after),before);assert.deepEqual(bytes,readFileSync(path(b)));
 const late=overview(after,tree,{previous:same.cache,now:now+90000000});
 assert.deepEqual(late.report.review.sort(),[b,c].sort());
 assert.match(late.report.priority[0].reason,/期限到来/);
 const key='DEV-888/1',digest=bind(b,path(b)).read(key).digest;
 const done=update(after,b,{action:'receiveMany',data:{items:[{key,digest,summary:'確認'}]}}).after;
 const next=overview(done,tree,{now:now+90000000,previous:late.cache});
 assert.ok(next.report.review.includes(c));
 assert.deepEqual(next.report.total,{letters:1,deliveries:1,cases:1});
 assert.deepEqual(next.report.counts[1].slice(1,4),[0,0,1]);
 assert.equal(next.report.holds.length,0);
 assert.deepEqual(audit(done,dir).departments,done.departments);
});
test('版違い、欠損、旧版の再集計、組織図の不一致、同一時点の重複',t=>{
 const {idx,tree,send,dir,live}=setup(t);
 const {after}=send(idx);
 const d=after.departments[1];delete d.attention;
 const warn=overview(after,tree,{now});assert.match(JSON.stringify(warn.report.warnings),/再集計/);
 const fixed=overview(after,tree,{dir,live,now,rebuild:true});
 assert.equal(fixed.report.warnings.length,0);assert.equal(fixed.report.priority.length,2);
 assert.equal(overview(after,tree+'x',{now}).report.priority[0].url,null);
 const unknown=overview(after,tree,{now,live:{[b]:null,[c]:{id:c,version:99}}});
 assert.equal(unknown.report.total,null);assert.equal(unknown.report.counts[1][1],null);
 d.pendingKeys.push(d.pendingKeys[0]);
 assert.equal(overview(after,tree,{now}).report.total,null);
 assert.equal(overview(after,tree,{now,dir}).report.total.letters,1);
 d.sha256='0'.repeat(64);
 assert.equal(overview(after,tree,{now,dir}).report.total,null);
 assert.throws(()=>overview(null,tree));
});
test('本人判断待ち、確認待ち、凍結は自動再開せず、未確認は停滞にしない',t=>{
 const {idx,tree,update}=setup(t);
 let ix=idx;
 for(const [i,state] of ['本人判断待ち','確認待ち','凍結'].entries())
  ix=update(ix,b,{action:'record',data:{event:'x'+i,job:'DEV-70'+i,kind:'test',text:'非公開',state,hold:'理由',resume:'条件'}}).after;
 const {report}=overview(ix,tree,{now});
 assert.deepEqual(report.holds.map(x=>x[2]),['本人判断待ち','確認待ち','凍結']);
 assert.equal(report.priority.length,0);
 assert.equal(deadline('期限 2026-02-30'),null);
 assert.equal(deadline('回答期限　2026-01-01 08:30'),now);
 assert.equal(deadline('期限 2026-01-01 98:30'),null);
});
import {seedOverview} from './direct-ledger.mjs';
import {isOverviewQuery} from './thread-inbox.mjs';
test('移行は同じ確定処理で全版を照合し、台帳や旧索引を変えない',t=>{
 const {idx,tree,dir,path,send,live}=setup(t);
 const {after,reserved}=send(idx);
 for(const d of after.departments)delete d.attention;
 const before=JSON.stringify(after),raw=after.departments.map(d=>readFileSync(path(d.name)));
 const seeded=seedOverview(after,dir,live);
 assert.deepEqual(overview(seeded,tree,{now}).report,overview(after,tree,{dir,now,rebuild:true}).report);
 assert.equal(JSON.stringify(after),before);
 assert.deepEqual(seeded.departments.map(d=>readFileSync(path(d.name))),raw);
 assert.throws(()=>seedOverview(reserved,dir,live));
 assert.throws(()=>seedOverview(after,dir,{...live,[a]:null}));
 assert.throws(()=>seedOverview({...after,received:999},dir,live));
 assert.equal(overview({...after,operation:{}},tree,{now}).report.confirmed,null);
});
test('組織図のURL入れ替え、古いヒント、時刻書式の誤認を検出',t=>{
 const {idx,tree,dir,send}=setup(t);
 const {after}=send(idx);
 const [,x,y]=after.departments;
 [x.url,y.url]=[y.url,x.url];
 x.attention.items[0]=null;
 const r=overview(after,tree,{now}).report;
 assert.ok(r.priority.every(p=>p.url===null));
 assert.ok(r.warnings.some(([name,w])=>name===b&&w.includes('再集計')));
 assert.ok(overview(after,tree,{now,dir}).report.priority.every(p=>p.due===now+88200000));
 assert.equal(deadline('回答期限 2026-01-01 09:00:00'),null);
 assert.equal(deadline('締切 2026-01-01'),Date.parse('2026-01-01T23:59:59+09:00'));
});
test('凍結と受領の境界、保留中に届いた便、別担当への影響',t=>{
 const {idx,tree,send,update}=setup(t);
 let ix=update(idx,b,{action:'record',data:{event:'hold',job:'DEV-888',kind:'test',text:'確認',state:'本人判断待ち',hold:'判断',resume:'指示',assignee:c}}).after;
 const first=overview(ix,tree,{now});
 assert.throws(()=>send(ix,[b,z]),/廃止/);
 const current=send(ix,[b]).after;
 const changed=overview(current,tree,{now,previous:first.cache});
 assert.deepEqual(changed.report.priority.map(p=>p.name),[b]);
 assert.match(changed.report.priority[0].reason,/保留維持/);
 assert.ok(changed.report.review.includes(c));
 assert.equal(changed.report.total.deliveries,1);
 assert.equal(changed.report.counts.find(r=>r[0]===z)[1],0);
 const late=overview(current,tree,{now:now+1800000,previous:changed.cache});
 assert.match(late.report.priority[0].reason,/24時間以内/);
 assert.equal(late.report.holds[0][2],'本人判断待ち');
});
test('業務改善室では全ての一覧合図を利用できる',()=>{
 for(const x of ['一覧',' 一 ','１',' 1 '])assert.ok(isOverviewQuery(x,{who:'業務改善室'}));
 for(const x of ['10','11','次','「一」','一覧にして'])assert.ok(!isOverviewQuery(x));
 assert.ok(!isOverviewQuery('１',{awaitingNumber:true}));
 assert.ok(!isOverviewQuery('一覧',{quoted:true}));
});
test('同じ受信欄の別案件の同報先には変更を伝播させない',t=>{
 const {idx,tree,send,update}=setup(t);
 const first=send(idx).after;
 const mail=update(first,a,{action:'send',data:{caseId:'DEV-889',number:1,to:[b],subject:'追加',body:'報告'}}).after;
 const r=overview(mail,tree,{now,previous:overview(first,tree,{now}).cache});
 assert.deepEqual(r.report.changedCases,['DEV-889']);
 assert.deepEqual(r.report.review,[a,b]); // Sender gains an unchecked job. The unrelated recipient stays out.
 const full=overview(mail,tree,{now});
 for(const k of ['total','priority','counts','holds','warnings'])assert.deepEqual(r.report[k],full.report[k]);
});

import {render,folder} from './workspace.mjs';
import {syncAppendix} from './ledger-overview.mjs';
test('DEV-049 照合欄の追記だけで現行リンクを無効化しない。異なる名前・URL・重複・破損は不可',t=>{
 const {idx,tree,send}=setup(t);
 const ix=send(idx).after;ix.org_version='9';
 const extra=(i,s)=>({event:s,at:'2026-01-01',owner:ix.departments[i].name,
   url:ix.departments[i].url,registered:ix.departments[i].url,source:'registry',workspace:folder('/workspace/scratch/'+s)});
 const first=render(tree,{...ix,urlIdPairs:[extra(0,'one')]});
 const second=render(first,{...ix,urlIdPairs:[extra(1,'two'),extra(0,'new')]});
 const synced=syncAppendix(ix,tree,first,11,hash(first),a);
 assert.equal(ix.org_version,'9');
 assert.equal(synced.org_sha256,hash(first));
 assert.deepEqual(synced.departments,ix.departments);
 const start=overview(synced,first,{now});
 const valid=overview(synced,second,{now,previous:start.cache}).report;
 assert.deepEqual(valid.priority,start.report.priority);
 assert.equal(valid.warnings.length,0);
 assert.deepEqual(valid.review,[]);
 const broken=[second.replace('[業務改善室]','[別の部署]'),second.replace(ix.departments[1].url,ix.departments[2].url),
    '- [業務改善室]('+ix.departments[1].url+')\n'+second,second+'bad',second.replace('registry','invalid')];
 for(const other of broken){
  assert.ok(overview(synced,other,{now}).report.priority.every(p=>p.url===null));
  assert.throws(()=>syncAppendix(synced,first,other,12,hash(other),a));
 }
 const swapped=structuredClone(synced);
 [swapped.departments[1].name,swapped.departments[2].name]=[c,b];
 assert.ok(overview(swapped,second,{now}).report.priority.every(p=>!p.url));
 for(const bad of [b,c])assert.throws(()=>syncAppendix(synced,first,second,12,hash(second),bad));
 assert.throws(()=>syncAppendix({...synced,operation:{}},first,second,12,hash(second),a));
 assert.throws(()=>syncAppendix(synced,first,second,11,hash(second),a));
 assert.throws(()=>syncAppendix(synced,first,second,12,hash(first),a));
 assert.throws(()=>syncAppendix(synced,first,tree,12,hash(tree),a));
 const final=syncAppendix(synced,first,second,12,hash(second),a);
 assert.equal(final.org_directory_sha256,synced.org_directory_sha256);
 assert.notEqual(final.org_sha256,synced.org_sha256);
});

test('廃止前の同報は旧宛先分だけ処理済み。受領済み履歴・原本・他の宛先は維持',t=>{
 const {idx,tree,path,dir}=setup(t);
 const key='DEV-811/1';
 for(const who of [a,b,z]){
  const db=new DatabaseSync(path(who));
  try{
   for(const seq of [1,2,3]){
    if(who===b&&seq!==1)continue;
    const k='DEV-811/'+seq,original='旧便'+seq;
    db.prepare('INSERT INTO mail VALUES(?,?,?,?,?,?,?,?)').run(k,'DEV-811',seq,a,'件名',original,hash(original),'direct');
    for(const dest of who===a?(seq===1?[b,z]:[z]):[who])
     db.prepare('INSERT INTO route VALUES(?,?,?)').run(k,dest,who===a?'out':'in');
   }
   if(who===z){
    db.prepare('INSERT INTO jobs(job,state) VALUES(?,?)').run('DEV-811','凍結');
    db.prepare('INSERT INTO journal VALUES(?,?,?,?,?,?)').run('ack','DEV-811','受領','旧記録','owner','2026-11-01');
    db.prepare('INSERT INTO receipts VALUES(?,?,?,?)').run('DEV-811/3',z,'ack','2026-11');
   }
  }finally{db.close()}
  idx.departments.find(d=>d.name===who).sha256=hash(readFileSync(path(who)));
 }
 const raw=readFileSync(path(z)),source=audit(idx,dir),view=overview(source,tree,{now,dir,rebuild:true});
 const x=inspect(path(z),z,'2026-11');
 assert.equal(x.pending.length,0);assert.deepEqual(x.closed.map(m=>m.key),[key,'DEV-811/2']);
 assert.deepEqual(x.history.map(m=>m.key),['DEV-811/3']);assert.equal(x.jobs.length,0);
 assert.deepEqual(inspect(path(b),b).pending.map(m=>m.key),[key]);
 assert.deepEqual(view.report.total,{letters:1,cases:1,deliveries:1});
 assert.deepEqual(view.report.counts.find(v=>v[0]===z).slice(1,4),[0,0,0]);
 assert.equal(view.report.closed[0].count,2);assert.equal(view.links.get(z),null);
 assert(!view.report.holds.some(h=>h[0]===z));assert.equal(view.report.priority[0].name,b);
 assert.match(formatOverview(view),/廃止済み　ThreadDeck　2便を処理済み扱い/);
 assert.doesNotMatch(formatOverview(view),/\[ThreadDeck\]/);
 source.org_directory_sha256=directoryDigest(tree,source.departments);
 assert.equal(verifyPublishedLinks(source,tree,view.links),true);
 assert.equal(overview({...source,pending:1},tree,{now}).report.total,null);
 const stale=overview(source,tree,{now,live:{[z]:null}});
 assert.equal(stale.report.total,null);assert.equal(stale.report.closed.length,0);
 assert.deepEqual(readFileSync(path(z)),raw);
});

import {manualOperationPlan,directoryProposal} from './ledger-overview.mjs';
test('PRE manual reference only, exact parent, project, user, notice order and URL',t=>{
 const {idx,tree}=setup(t),name='◎【研究部会】段階的推論エンジン開発2',title='◎【研究部会】段階的推論エンジン運用1';
 const d=idx.departments.find(d=>d.name===b),old=tree.replace(b,name);
 d.name=name;d.file=filename(name);
 const project='g-p-'+'1'.repeat(32),url=d.url.slice(0,-1)+'9';
 Object.assign(idx,{org_project:project,org_version:'61',org_sha256:hash(old),org_directory_sha256:directoryDigest(old,idx.departments)});
 const row={title,url,project,userTitle:title,userParent:name,reviewer:c};
 const change={name,key:'DEV-033/110',title,project,ownerId:d.library_file_id,complete:true,matches:[row]};
 const h={kind:'manual-operation',change,notice:'DEV-033/124'};
 const out=manualOperationPlan(idx,old,change);
 assert.deepEqual(directoryProposal(idx,old,h),out);
 assert.equal(out.index.departments,idx.departments);
 assert.equal(out.index.org_version,'62');
 assert(out.tree.includes('['+name+']('+d.url+')\n  - 付属運用（独立部署外）：['+title+']('+url+')'));
 for(const x of [{complete:false},{matches:[]},{matches:[row,row]},{ownerId:'other'},...[
  {url:d.url},{userTitle:'wrong'},{userParent:c},{reviewer:name},{project:'foreign'}
 ].map(p=>({matches:[{...row,...p}]}))])assert.throws(()=>manualOperationPlan(idx,old,{...change,...x}));
 assert.throws(()=>directoryProposal(idx,old,{...h,notice:'DEV-033/109'}));
 assert.throws(()=>manualOperationPlan(out.index,out.tree,change));
});
