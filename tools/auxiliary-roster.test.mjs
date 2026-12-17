import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {bind,filename,hash,init} from './work-ledger.mjs';
import {summary,totals} from './direct-ledger.mjs';
import {auxiliaryPlan,batchPlan,directoryProposal,formatOverview,handoverPlan,overview,
 preparationSnapshot,registrationPlan,verifyPublishedLinks} from './ledger-overview.mjs';
import {readSenderOverview} from './sender-overview.mjs';
import {directoryDigest,render,split} from './workspace.mjs';

const owner='システム管理部門',monitor='システム障害・利用制限監視室',lead='開発統括',board='取締役会';
const key='DEV-033/3',date='2026-12-17';
const cid=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const url=n=>'https://chatgpt.com/c/'+cid(n);
function fixture(names=[lead,owner,monitor,board]){
 const departments=names.map((name,i)=>({name,url:url(i+1),file:filename(name),library_file_id:'libfile_test'+i,
  version:1,sha256:hash(name),incoming:0,received:0,sent:0,pending:0,pendingKeys:[],cases:0,unchecked:0,progress:[]}));
 const base='# 組織図\n'+departments.map((d,i)=>(i===2?'  ':'')+'- ['+d.name+']('+d.url+')').join('\n')+'\n\n## 更新履歴\n\n旧記録\n';
 const tree=render(base,{departments});
 const ix=totals({mode:'direct',cutover:{at:'t'},org_version:'2',org_sha256:hash(tree),
  org_directory_sha256:directoryDigest(tree,departments),departments});
 return {tree,ix};
}
function pending(d,keys){
 Object.assign(d,{pendingKeys:keys,pending:keys.length,incoming:keys.length,cases:new Set(keys.map(k=>k.split('/')[0])).size});
}
test('監視室の旧台帳を完了扱いせずに移行し、部署の後継と旧記録を照合できる',()=>{
 const {tree,ix}=fixture(),d=ix.departments[2];
 pending(d,['DEV-001/1']);
 totals(ix);
 const before=structuredClone(ix);
 const plan=auxiliaryPlan(ix,tree,key);
 assert.deepEqual(ix,before);
 assert.deepEqual(directoryProposal(ix,tree,{kind:'retirement',change:{name:monitor,key},notice:'DEV-033/4'}),plan);
 assert.equal(plan.index.org_version,'3');
 assert.equal(plan.index.pending,1);
 assert.deepEqual(plan.index.departments[2],{...d,retirement:{key,date}});
 assert.equal(plan.notice,['付属機能移行照合',monitor,owner,key,3,ix.org_sha256,hash(plan.tree)].join('　'));
 const [roster,history]=split(plan.tree).base.split('## 更新履歴');
 assert(!roster.includes(monitor)&&!roster.includes(d.url));
 for(const text of [owner,monitor,d.url,'旧記録',key])assert(history.includes(text));
 assert(verifyPublishedLinks(plan.index,plan.tree));
 const view=overview(plan.index,plan.tree);
 assert.deepEqual(view.report.total,{deliveries:0,letters:0,cases:0});
 assert.deepEqual(view.report.closed,[]);
 assert(!formatOverview(view).includes(monitor));
 assert.throws(()=>auxiliaryPlan(plan.index,plan.tree,key));
 assert.throws(()=>auxiliaryPlan(ix,tree,'DEV-017/3'));
 assert.throws(()=>auxiliaryPlan(ix,tree+'改変',key));
 const {tree:other,ix:wrong}=fixture([owner,lead,monitor,board]);
 assert.throws(()=>auxiliaryPlan(wrong,other,key),/monitor parent/);
 const next=handoverPlan(plan.index,plan.tree,{name:owner,from:url(2),to:url(12),key:'DEV-033/5',date});
 assert(verifyPublishedLinks(next.index,next.tree));
 assert.equal(overview(next.index,next.tree).links.get(owner),url(12));
});

test('移行前でも自動スレの未受領、保留、移行準備を除外し、正規部署の同報分は残す',()=>{
 const {tree,ix}=fixture(),d=ix.departments[2];
 pending(d,['DEV-001/1','DEV-002/2']);
 d.progress.push({state:'保留',job:'DEV-002',assignee:monitor});
 pending(ix.departments[1],['DEV-001/1']);
 totals(ix);
 ix.lanes={schema:1,epoch:'test'};
 ix.senderPreparation=preparationSnapshot(ix,[true,true,null,false]);
 const live=Object.defineProperty({},monitor,{get(){throw Error('monitor fetched')}});
 const view=overview(ix,tree,{live});
 assert.deepEqual(view.report.total,{deliveries:1,letters:1,cases:1});
 assert.deepEqual(view.report.counts.map(x=>x[0]),[lead,owner,board]);
 assert.deepEqual(view.report.priority.map(p=>p.name),[owner]);
 assert.deepEqual(view.report.holds,[]);
 assert.deepEqual(view.report.senderPreparation,{activeCount:3,readyCount:2,remaining:[board]});
 assert.equal(view.links.get(monitor),null);
 assert(verifyPublishedLinks(ix,tree,view.links));
 assert(!formatOverview(view).includes(monitor));
 assert(!view.cache.owners.has(monitor));
});

test('タスク情報、現・旧通知先、実行元から新設と交代を拒否し、一覧のキャッシュからも外す',()=>{
 const {tree,ix}=fixture([lead,owner,board]);
 const previous=overview(ix,tree).cache;
 const change={name:owner,from:url(2),to:url(5),key,date};
 const reg={name:monitor,parent:owner,url:url(6),id:'libfile_new',version:0,sha256:hash('test'),key,date};
 assert.throws(()=>registrationPlan(ix,tree,reg),/automatic thread/);
 assert.throws(()=>handoverPlan(ix,tree,{...change,automatic:true}));
 ix.taskRegistry={schema:1,tasks:[{taskId:'task',owner,ownerId:ix.departments[1].library_file_id,
  notificationId:cid(5),previousNotificationIds:[cid(6),cid(3)]}]};
 assert.throws(()=>registrationPlan(ix,tree,{...reg,name:'セキュリティ部門'}),/automatic thread/);
 assert.throws(()=>handoverPlan(ix,tree,change));
 assert.throws(()=>batchPlan(ix,tree,[{name:owner,from:url(2),to:url(5),date,
  steps:[{key,previous:'旧',successor:'新'}]}]));
 ix.departments[0].generated=true;
 const view=overview(ix,tree,{previous});
 assert.deepEqual(view.report.counts.map(x=>x[0]),[owner]);
 assert.deepEqual([...view.cache.owners.keys()],[owner]);
 assert(!view.report.review.includes(lead)&&!view.report.review.includes(board));
 assert(verifyPublishedLinks(ix,tree,view.links));
 const old=fixture();
 assert.throws(()=>handoverPlan(old.ix,old.tree,{...change,name:monitor,from:url(3)}));
});

test('同報の履歴照合と送信元集計で自動スレだけを除外。正規部署の欠測は未確認',t=>{
 const dir=mkdtempSync(join(tmpdir(),'auxiliary-receipts-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const names=['A','B','C'],codes={A:'A',B:'B',C:'C'},file=n=>join(dir,filename(n));
 const {tree,ix}=fixture(names);
 for(const n of names)init(file(n),n);
 const sender=bind('A',file('A'),names);
 const letter=sender.send({caseId:'DEV-001',number:1,to:['B','C'],subject:'同報',body:'架空'});
 for(const recipient of ['B','C'])sender.deliver(letter,recipient,file(recipient));
 ix.departments=ix.departments.map(d=>summary(d,dir,true));
 ix.taskRegistry={schema:1,tasks:[{taskId:'task',owner:'A',ownerId:ix.departments[0].library_file_id,
  notificationId:cid(7),previousNotificationIds:[cid(3)]}]};
 const rows=ix.departments.map(d=>({id:d.library_file_id,version:d.version,sha256:d.sha256,path:file(d.name)}));
 totals(ix);
 const full=readSenderOverview(ix,rows,codes);
 assert.deepEqual(full.counts,[['A',0,0],['B',1,1]]);
 assert.deepEqual(full.unreceived,[{key:letter,sender:'A',recipient:'B'}]);
 assert.deepEqual(overview({...ix,senderOverview:full},tree).report.total,full.total);
 rows[2]=null;
 assert.equal(readSenderOverview(ix,rows,codes).status,'unconfirmed');
 const d=ix.departments[2];
 pending(d,[]);d.auxiliarySkipped=true;
 totals(ix);
 const projection=readSenderOverview(ix,rows,codes);
 assert.equal(projection.status,'checked');
 assert.deepEqual(projection.counts,full.counts);
 assert.deepEqual(projection.unreceived,full.unreceived);
 assert.deepEqual(projection.undelivered,[]);
 assert.deepEqual(overview({...ix,senderOverview:projection},tree).report.total,full.total);
 rows[1]=null;
 assert.equal(readSenderOverview(ix,rows,codes).status,'unconfirmed');
});
