import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,copyFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {bind,hash,filename,init} from './work-ledger.mjs';
import {audit,stage,reconcile,read} from './direct-ledger.mjs';
import {syncAppendix} from './ledger-overview.mjs';
import {render} from './workspace.mjs';
import {check,reload} from './inbox-check.mjs';

const a='開発統括',b='業務改善室',k='DEV-888/1';
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'check-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const path=n=>join(dir,filename(n)),ip=join(dir,'Kuranoe-Work-Index.json'),tp=join(dir,'Kuranoe-Organization-Tree.md');
 const meta={org:{id:'org',version:11},idx:{id:'idx',version:1}};
 let tree='';
 const departments=[a,b].map((name,j)=>{
  const url='https://chatgpt.com/c/00000000-0000-0000-0000-00000000000'+j;
  tree+='- ['+name+']('+url+')\n';
  init(path(name),name);meta[name]={id:name,version:0};
  return {...meta[name],library_file_id:name,name,url,file:filename(name),sha256:hash(readFileSync(path(name)))};
 });
 const base=audit({mode:'direct',cutover:{at:'t'},org_sha256:hash(tree),org_version:'9',departments},dir);
 const latestTree=render(tree,base);
 writeFileSync(tp,latestTree);
 const url=departments[0].url,save=()=>writeFileSync(ip,JSON.stringify(idx));
 let idx=syncAppendix(base,tree,latestTree,11,hash(latestTree),a);
 save();
 let i=0;
 const apply=(actor,req)=>{
  const out=join(dir,'s'+ ++i),u=departments.find(x=>x.name===actor).url;
  const r=stage(idx,dir,actor,u,req,out);
  for(const d of r.operation.changes){copyFileSync(join(out,d.file),path(d.name));meta[d.name].version++}
  idx=reconcile(r,dir,actor,u,r.operation.id,meta).index;
  meta.idx.version++;save();
 };
 const send=()=>apply(b,{action:'send',data:{caseId:'DEV-888',number:1,subject:'連絡',body:'非公開本文',to:[a]}});
 const ack=()=>apply(a,{action:'receive',data:{key:k,digest:bind(a,path(a)).read(k).digest,summary:'確認'}});
 const open=opts=>check(dir,a,url,meta,opts);
 const again=(stamp,latest=Object.values(meta))=>check(dir,a,url,stamp,{latest});
 return {dir,path,ip,tp,url,meta,open,again,send,ack,apply,save,idx:()=>idx};
}

test('未受領0件。毎回台帳を読み、通常出力に案件・原文を含めず、次では残件を返す',async t=>{
 const f=fixture(t);f.send();f.ack();
 const before=readFileSync(f.path(a)),x=await f.open();
 assert.deepEqual(x.report,{owner:a,pending:0});
 assert.deepEqual((await f.again(x.stamp)).report,x.report);
 const raw={results:Object.values(f.meta).map(m=>({library_file_id:m.id,version_id:String(m.version)}))};
 assert.deepEqual((await f.again(x.stamp,raw)).report,x.report);
 const n=await f.open({next:true});
 assert.deepEqual(n.report.jobs,read(f.idx(),f.dir,a,f.url).jobs);
 assert.equal(n.report.jobs[0].job,'DEV-888');
 assert.deepEqual(readFileSync(f.path(a)),before);
});

test('未読0件から新着、受領後の0件、他部署だけの変更、照合欄追記を検出',async t=>{
 const f=fixture(t);const start=await f.open();f.send();
 const changed=await f.again(start.stamp);
 assert.deepEqual(changed.report,{status:'refresh',files:['idx',a]});
 const reloaded=await reload(f.dir,a,f.url,start.stamp,Object.values(f.meta),{idx:f.meta.idx,[a]:f.meta[a]});
 assert.equal(reloaded.report.pending,1);
 const mail=await f.open();
 assert.equal(mail.report.pending,1);
 assert.deepEqual(mail.report.letters,read(f.idx(),f.dir,a,f.url).pending);
 assert.ok(!JSON.stringify(mail.report).includes('非公開本文'));
 f.ack();
 assert.equal((await f.again(mail.stamp)).report.status,'refresh');
 const empty=await f.open();assert.equal(empty.report.pending,0);
 f.apply(b,{action:'record',data:{job:'DEV-999',event:'other',kind:'進捗',text:'作業',state:'進行中'}});
 assert.deepEqual((await f.again(empty.stamp)).report.files,['idx']);
 const refreshed=await reload(f.dir,a,f.url,empty.stamp,Object.values(f.meta),{idx:f.meta.idx});
 assert.equal(refreshed.report.pending,0);
 await assert.rejects(reload(f.dir,a,f.url,empty.stamp,Object.values(f.meta),{}));
 await assert.rejects(reload(f.dir,a,f.url,empty.stamp,Object.values(f.meta),{idx:{id:'idx',version:999}}));
 const fresh=await f.open();f.meta.org.version++;
 assert.deepEqual((await f.again(fresh.stamp)).report.files,['org']);
});

test('不明・重複・旧版・別人・取得失敗・改変・予約中は未確認',async t=>{
 const f=fixture(t),{stamp}=await f.open(),live=Object.values(f.meta);
 for(const invalid of [null,[],live.slice(1),[...live,live[0]],live.map(x=>({...x,version:0})),
   {results:live.map(v=>({library_file_id:v.id,version_id:null}))}])
   await assert.rejects(f.again(stamp,invalid));
 await assert.rejects(check(f.dir,a,f.url+'1',f.meta));
 await assert.rejects(check(f.dir,a,f.url,{...f.meta,[a]:f.meta[b]}));
 const i=f.idx();
 i.operation={changes:[{name:a}]};f.save();
 await assert.rejects(f.open());
 await assert.rejects(f.again(stamp));
 i.operation={};f.save();await assert.rejects(f.open());
 delete i.operation;
 const x=i.departments[0];x.version++;f.save();
 await assert.rejects(f.open());x.version--;f.save();
 writeFileSync(f.tp,readFileSync(f.tp,'utf8').replace(a,'他部署'));
 await assert.rejects(f.open());await assert.rejects(f.again(stamp));
});

test('偽の0件、月別履歴欠損、所有者違いは、版とファイルハッシュが一致しても通さない',async t=>{
 const f=fixture(t);f.send();
 const d=f.idx().departments[0];Object.assign(d,{pendingKeys:[],pending:0,cases:0,received:1});f.save();
 await assert.rejects(f.open(),/inbox changed/);
 const db=new DatabaseSync(f.path(a));
 db.exec("INSERT INTO receipts VALUES('DEV-888/1','開発統括',NULL,'2026-13')");
 db.close();d.sha256=hash(readFileSync(f.path(a)));f.save();
 await assert.rejects(f.open(),/monthly history/);
 copyFileSync(f.path(b),f.path(a));d.sha256=hash(readFileSync(f.path(a)));f.save();
 await assert.rejects(f.open(),/wrong owner/);
});
