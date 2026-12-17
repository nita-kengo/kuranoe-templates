import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,copyFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {bind,hash,filename,init} from './work-ledger.mjs';
import {audit,stage,reconcile,read} from './direct-ledger.mjs';
import {run} from './overview-check.mjs';
import {syncAppendix,formatOverview,overview} from './ledger-overview.mjs';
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


function passes(f){
 const live=()=>Object.values(f.meta).map(({id,version})=>({id,version}));
 const call=(phase,state,opts,latest=live())=>run(phase,f.dir,a,f.url,state,latest,opts);
 const raw=()=>({structuredContent:{structuredContent:{results:live().map(x=>({library_file_id:x.id,version_id:String(x.version)}))}}});
 return {start:(prior=f.meta,opts)=>call('start',prior,opts,raw()),finish:(state,opts,latest)=>call('finish',state,opts,latest)};
}
test('一覧の初回・同版・再利用。未受領0件を含む全担当を1回ずつ表示、元ファイル不変',async t=>{
 const f=fixture(t),{start,finish}=passes(f);
 const inputs=[f.ip,f.tp,f.path(a),f.path(b)],before=inputs.map(p=>readFileSync(p));
 const init=await start();
 const end=await finish(JSON.parse(JSON.stringify(init.state)));
 assert.deepEqual(end.report.review,[]);
 assert.equal((end.output.match(/https:\/\/chatgpt.com\/c\//g)||[]).length,2);
 assert.equal(end.output.split('|0|0|0|').length,3);
 assert.doesNotMatch(end.output,/sha256|library_file_id|urlIdPairs|https:\/\/chatgpt.com\/g\//);
 assert.deepEqual((await start(end.state)).report.review,[]);
 assert.deepEqual(inputs.map(p=>readFileSync(p)),before);
});
test('一覧の回答前の新着は索引と自部署のみ。取得漏れは出力せず、新着は受領しない',async t=>{
 const f=fixture(t),{start,finish}=passes(f),{state}=await start();
 f.send();
 const changed={idx:f.meta.idx,[a]:f.meta[a]};
 assert.deepEqual(await finish(state),{status:'refresh',files:['idx',a]});
 await assert.rejects(finish(state,{changed:{idx:f.meta.idx}}));
 const files=[f.ip,f.path(a),f.path(b)],before=files.map(p=>readFileSync(p));
 const end=await finish(state,{changed});
 assert.deepEqual(end.report.total,{deliveries:1,letters:1,cases:1});
 assert.match(end.output,/開発統括宛ての未受領 1便[\s\S]*業務改善室「連絡」/);
 assert.doesNotMatch(end.output,/非公開本文/);
 assert.deepEqual(files.map(p=>readFileSync(p)),before);
 assert.equal(read(f.idx(),f.dir,a,f.url).pending.length,1);
 f.ack();
 const done=await start(end.state,{changed:{idx:f.meta.idx,[a]:f.meta[a]}});
 assert.equal(done.report.total.letters,0);
});
test('一覧の他部署の進捗は索引のみ。版が同じでも24時間前・期限の通過を再判定する',async t=>{
 const f=fixture(t),{start,finish}=passes(f);
 const due=Date.parse('2026-12-12T10:30:00+09:00');
 const {state}=await start(f.meta,{now:due-90000000});
 f.apply(b,{action:'record',data:{job:'DEV-777',event:'due',kind:'進捗',text:'非公開記録',state:'進行中',next:'締切 2026-12-12 10:30'}});
 assert.deepEqual((await finish(state)).files,['idx']);
 const first=await finish(state,{changed:{idx:f.meta.idx},now:due-90000000});
 assert.doesNotMatch(first.output,/24時間以内|非公開記録/);
 const next=await start(first.state,{now:due-86400000});
 assert.match(next.report.priority[0].reason,/24時間以内/);
 const end=await finish(next.state,{now:due});
 assert.deepEqual(end.report.review,[b]);assert.match(end.output,/期限到来/);
 assert.deepEqual(end.report.priority,overview(f.idx(),readFileSync(f.tp,'utf8'),{now:due}).report.priority);
});
test('一覧の確認不能・改変・古い結果の流用を拒否。組織図改版では全担当を確認する',async t=>{
 const f=fixture(t),{start,finish}=passes(f),{state}=await start();
 await assert.rejects(finish(state,{},[]));
 await assert.rejects(finish(f.meta));
 await assert.rejects(finish({...state,cache:{}}));
 f.meta.org.version++;
 assert.deepEqual((await finish(state)).files,['org']);
 const changed={org:f.meta.org};
 writeFileSync(f.tp,readFileSync(f.tp,'utf8')+'\n');
 const end=await finish(state,{changed});
 assert.deepEqual(end.report.review,['初回']);
 await assert.rejects(finish(end.state));
 writeFileSync(f.tp,readFileSync(f.tp,'utf8').replace(a,'担当不一致'));
 await assert.rejects(finish(state,{changed}));
 writeFileSync(f.ip,readFileSync(f.ip,'utf8')+' ');
 await assert.rejects(finish(state,{changed}));
});
test('未確定数、本人判断待ち、凍結、記号、リンク不明の整形。異なる条件をまとめない',t=>{
 const f=fixture(t);
 const ix=f.idx();
 ix.departments[1].progress=['本人判断待ち','凍結','凍結','凍結'].map((state,i)=>({
  state,job:'DEV-'+(800+i),assignee:a,hold_reason:'理由 | [記号]\n確認',resume_when:i===3?'別の条件':'再開条件A'}));
 const view=overview(ix,'別の組織図',{live:{[a]:null}});
 const md=formatOverview(view);
 assert.match(md,/確認分のみ/);assert.match(md,/リンク未確認/);assert.match(md,/未確認\|未確認\|未確認/);
 assert.match(md,/本人判断待ち/);assert.match(md,/DEV-801、DEV-802/);assert.match(md,/別の条件/);
 assert.doesNotMatch(md,/https:|DEV-802、DEV-803/);assert.ok(md.includes('理由 \\| \\[記号\\] 確認'));
});
test('一覧に新着があっても既受領分の月別履歴を照合する',async t=>{
 const f=fixture(t);f.send();f.ack();
 f.apply(b,{action:'send',data:{caseId:'DEV-889',number:1,subject:'新着',body:'別件',to:[a]}});
 const db=new DatabaseSync(f.path(a));db.exec("UPDATE receipts SET month='2026-13'");db.close();
 f.idx().departments[0].sha256=hash(readFileSync(f.path(a)));f.save();
 await assert.rejects(passes(f).start(),/monthly history/);
});

import {migrateMail} from './sender-migration.mjs';
test('旧1と改1の混在。固定IDと原文を照合し、受領済み0件表示でも誤った記号は拒否',async t=>{
 const f=fixture(t);f.send();f.ack();
 const path=f.path(a),d=f.idx().departments[0],key='DEV-888/改1',op=bind(a,path);
 const save=()=>{d.sha256=hash(readFileSync(path));f.save()};
 const original=['案件 DEV-888 ／ 便 改1 ／ 未処理','送信元　'+b,'宛先　'+a,'件名　連絡','本文'].join('\n');
 const db=new DatabaseSync(path);
 try{
  migrateMail(db);
  db.prepare('INSERT INTO mail VALUES(?,?,?,?,?,?,?,?)').run(key,'DEV-888',1,b,'件名　連絡',original,hash(original),'direct');
  db.prepare("INSERT INTO route VALUES(?,?,'in')").run(key,a);
 }finally{db.close()}
 Object.assign(d,{incoming:2,pending:1,pendingKeys:[key],cases:1});save();
 await assert.rejects(f.open(),/sender key/);
 const mode=f.idx().senderMode={schema:1,phase:'active',assignments:[{id:a,code:'開'},{id:b,code:'改'}]};save();
 assert.deepEqual((await f.open()).report.letters.map(x=>x.key),[key]);
 const change=raw=>{
  const db=new DatabaseSync(path);
  try{db.prepare('UPDATE mail SET original=?,digest=? WHERE key=?').run(raw,hash(raw),key)}
  finally{db.close()}
  save();
 };
 const spoof=original.replace('改1','開1');change(spoof);
 await assert.rejects(f.open(),/sender envelope/);
 assert.throws(()=>op.receive(key,'確認',hash(spoof)),/sender envelope/);
 change(original);
 assert.equal(op.receive(key,'確認',hash(original)),true);
 assert.equal(op.receive(key,'再確認',hash(original)),false);
 Object.assign(d,{received:2,pending:0,pendingKeys:[],cases:0});save();
 const before=readFileSync(path);
 assert.deepEqual((await f.open()).report,{owner:a,pending:0});
 mode.assignments[1].code='試';save();
 await assert.rejects(f.open(),/sender key/);
 assert.deepEqual(readFileSync(path),before);
});

test('evidence returns exact received and own sent originals only to the active office',async t=>{
 const {view}=await import('./turn-view.mjs');
 const {default:policy}=await import('./project-policy.cjs');
 const f=fixture(t);
 const parameters=keys=>{
  const proof=(id,path)=>({...f.meta[id],path,sha256:hash(readFileSync(path))});
  return {purpose:'evidence',privateDir:f.dir,base:proof('idx',f.ip),tree:proof('org',f.tp),
   ledger:proof(a,f.path(a)),pins:{idx:'idx',org:'org'},ownerId:a,who:a,url:f.url,
   source:{kind:'manual',designatedOwner:a,conversationUrl:f.url},
   stamp:policy.current().stamp,evidenceKeys:keys};
 };
 f.send();
 await assert.rejects(view(parameters([k])),/指定便/);
 f.ack();
 f.apply(a,{action:'send',data:{caseId:'DEV-888',number:2,to:[b],subject:'回答',body:'返信の原文',parents:[k]}});
 const second='DEV-888/2',s=parameters([second,k]);
 const first=await view(s);
 const raw=readFileSync(first.path,'utf8'),entries=JSON.parse(raw).entries;
 assert.equal(hash(raw),first.digest);
 assert.deepEqual(entries.map(r=>[r.key,r.received,r.sentCopy,r.parents]),[[k,true,false,[]],[second,false,true,[k]]]);
 for(const r of entries)assert.equal(hash(r.original),r.digest);
 assert.equal(entries[0].original,bind(a,f.path(a)).read(k).original);
 assert.equal(first.same,false);
 assert.deepEqual(await view(s),{...first,same:true});
 await assert.rejects(view({...s,ledger:{...s.ledger,sha256:'0'.repeat(64)}}));
 for(const keys of [[],[k,k],[k,'DEV-888/3'],['../../file'],[null]])await assert.rejects(view(parameters(keys)));
 for(const key of ['ownerId','url','stamp'])await assert.rejects(view({...s,[key]:'wrong'}));
 for(const source of [{}, {...s.source,kind:'scheduled'}, {...s.source,conversationUrl:f.idx().departments[1].url},
  {...s.source,revoked:true},{...s.source,test:true},{...s.source,acting:true}]){
  await assert.rejects(view({...s,source}));
 }
});
