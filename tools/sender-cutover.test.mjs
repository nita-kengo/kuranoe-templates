import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,copyFileSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,basename} from 'node:path';
import {planCutover,verifyCutover,stagedLedger,readState} from './sender-cutover.mjs';
import {counterName,registry,sequence,seal,observe,targets,routes,collect,migrate} from './ledger-lanes.mjs';
import {auxiliaryPlan} from './ledger-overview.mjs';
import {filename,hash,init,bind,inspect,inspectArchive} from './work-ledger.mjs';
import {senderRequest,senderSchema} from './sender-delivery.mjs';
import {migrateMail} from './sender-migration.mjs';
import {render,directoryDigest} from './workspace.mjs';
import policy from './project-policy.cjs';
const M='システム障害・利用制限監視室',S='システム管理部門';
const [A,B,T]=['開発統括','業務改善室','ThreadDeck'],epoch='a'.repeat(64),job='DEV-048';
const parse=p=>JSON.parse(readFileSync(p));
const proof=(id,path,version=1)=>({id,path,version,sha256:hash(readFileSync(path))});
function example(t){
 const dir=mkdtempSync(join(tmpdir(),'cutover-test-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const files=new Map(),pins={idx:'index',org:'tree'};
 const save=r=>{files.set(r.id,r);return r};
 const put=(id,file,raw,version=1)=>{
  const path=join(mkdtempSync(join(dir,'raw-')),file);
  writeFileSync(path,raw);
  return save(proof(id,path,version));
 };
 const names=[A,B,T],deps=names.map((name,i)=>{
  const file=filename(name),path=join(dir,file);init(path,name);
  return {name,url:'https://chatgpt.com/c/00000000-0000-0000-0000-00000000000'+i,
   file,library_file_id:'ledger-'+i,...(name===T?{retirement:{date:'2026-12-15',key:'DEV-033/10'}}:{})};
 });
 const id=name=>deps[names.indexOf(name)].library_file_id;
 const sample=new DatabaseSync(join(dir,filename(A)));
 sample.exec("CREATE TABLE efficiency_daily(day TEXT,op TEXT,counts TEXT,PRIMARY KEY(day,op)) WITHOUT ROWID; INSERT INTO efficiency_daily VALUES('2026-12-01','inspect','{}')");
 sample.close();
 const op=n=>bind(n,join(dir,filename(n)));
 op(A).send({caseId:job,number:17,to:[B],subject:'旧便',body:'架空'});
 op(A).deliver(job+'/17',B,join(dir,filename(B)));
 const key=job+'/17';op(B).receive(key,'旧受領',op(B).read(key).digest);
 const backups=deps.map(d=>{
  const {version,sha256}=save(proof(d.library_file_id,join(dir,d.file)));
  d.anchor={version,sha256};return files.get(d.library_file_id);
 });
 const text=render(deps.slice(0,2).map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\nThreadDeck（廃止・2026年12月15日）\n',{departments:deps});
 const tree=put('tree','Kuranoe-Organization-Tree.md',text);
 const slot=parseInt(hash(job).slice(0,8),16)%2;
 const writeCounter=(i,body)=>{
  const raw=JSON.stringify({body,digest:hash(JSON.stringify(body))});
  return put('c'+i,counterName(epoch,i),raw,body.revision+1);
 };
 const counters=[0,1].map(i=>{
  const {id,version,sha256}=writeCounter(i,{epoch,slot:i,next:i===slot?{[job]:18}:{},pending:{},revision:0});
  return {id,version,sha256};
 });
 const ix={mode:'direct',cutover:{at:'test'},org_version:'1',org_sha256:tree.sha256,departments:deps,
  org_directory_sha256:directoryDigest(text,deps),lanes:{schema:1,epoch,counters}};
 put('index','Kuranoe-Work-Index.json',JSON.stringify(ix));
 const assignments=deps.map((d,i)=>({id:d.library_file_id,code:['統','改','棄'][i]}));
 const fence={epoch,assignments,prior:[],token:'b'.repeat(64),expiresAt:Date.now()+60000,
  backupsVerified:true,writesStopped:true,legacyStopped:true,clientsReady:true,directoryLegacyOnly:true};
 const io={fence:async()=>fence,authorize:async()=>true,current:async receipts=>({rows:receipts.map(({id})=>{
  const r=files.get(id);return {...r,file:basename(r.path)};
 })})};
 function scope(action,who=A){
  const url=deps[names.indexOf(who)].url;
  return {who,ownerId:id(who),url,pins,base:files.get('index'),tree:files.get('tree'),action,stamp:policy.current().stamp,
   rows:deps.map(d=>files.get(d.library_file_id)),counters:counters.map(c=>files.get(c.id)),
   source:{kind:'manual',designatedOwner:who,conversationUrl:url},backup:backups[names.indexOf(who)]};
 }
 const plan=(action,who=A)=>planCutover(io,scope(action,who));
 const apply=async(action,who=A)=>{
  const s=scope(action,who),p=await planCutover(io,s);
  const {request,after}=await verifyCutover(io,s,p);
  const r=put(request.library_file_id,basename(request.file),readFileSync(request.file),request.expected_current_version+1);
  assert.equal(r.sha256,after);return r;
 };
 const pending=()=>{
  const {body}=parse(files.get('c'+slot).path);body.revision++;
  body.pending[job]={number:18,who:A,id:'f'.repeat(64),at:'2026-12-16'};
  writeCounter(slot,body);
 };
 const start=async()=>{await apply('prepare');await apply('migrate',A);await apply('migrate',B);await apply('activate')};
 // Generate a sealed, self-consistent partial delivery without a real host.
 function pendingSender(confirmed=false){
  const r=files.get(id(A)),path=join(mkdtempSync(join(dir,'new-')),basename(r.path));
  copyFileSync(r.path,path);chmodSync(path,0o600);
  const {operation,request}=senderRequest({owner:A,ownerId:id(A),epoch,code:'統',recipientIds:[id(B)],
   draft:{caseId:job,to:[B],subject:'連絡',body:'本文'}});
  const db=new DatabaseSync(path),key=job+'/統1',original='案件 DEV-048 ／ 便 統1 ／ 未処理\n送信元　'+A+'\n宛先　'+B+'\n件名　連絡\n本文';
  try{
   db.prepare('INSERT INTO mail VALUES(?,?,?,?,?,?,?,?)').run(key,job,1,A,'件名　連絡',original,hash(original),'direct');
   db.prepare("INSERT INTO route VALUES(?,?,'out')").run(key,B);
   db.prepare("INSERT INTO sender_delivery VALUES(?,?,?,?,?,?,'pending',?,NULL)").run(operation,job,'統',1,key,JSON.stringify(request),new Date().toISOString());
   if(confirmed)db.prepare("UPDATE sender_delivery SET phase='confirmed',confirmed=created").run();
  }finally{db.close()}
  if(confirmed){
   const b=files.get(id(B)),dest=join(mkdtempSync(join(dir,'delivery-')),basename(b.path));
   copyFileSync(b.path,dest);chmodSync(dest,0o600);bind(A,path).deliver(key,B,dest);
   seal(dest,{owner:B,id:b.id,epoch,operation,previous:b.sha256,version:b.version+1,pairs:[]});
   save(proof(b.id,dest,b.version+1));
  }
  seal(path,{owner:A,id:r.id,epoch,operation,previous:r.sha256,version:r.version+1,pairs:[]});
  save(proof(r.id,path,r.version+1));
 }
 // Build a pre-rule fixture, including one undischarged original. No live
 // API is allowed to create the old monitor database or address it now.
 function addMonitor(staged){
  for(const name of [M,S]){
   const n=names.length,file=filename(name),path=join(dir,file);
   init(path,name===M?'旧資料':name);
   if(name===M){
    const db=new DatabaseSync(path);
    try{
     if(staged){migrateMail(db);db.exec(senderSchema)}
     db.prepare('UPDATE identity SET id=?,owner=?').run(hash(M).slice(0,16),M);
    }finally{db.close()}
   }
   const entry={name,file,library_file_id:'ledger-'+n,url:deps[0].url.slice(0,-1)+n};
   deps.push(entry);names.push(name);assignments.push({id:entry.library_file_id,code:name===M?'監':'管'});
  }
  const original=['案件 '+job+' ／ 便 16 ／ 未処理','送信元　'+A,'宛先　'+M,'件名　旧未受領','架空'].join('\n');
  for(const name of [A,M]){
   const db=new DatabaseSync(join(dir,filename(name)));
   try{
    db.prepare("INSERT INTO mail VALUES(?,?,?,?,?,?,?,'direct')").run(job+'/16',job,16,A,'件名　旧未受領',original,hash(original));
    db.prepare('INSERT INTO route VALUES(?,?,?)').run(job+'/16',M,name===A?'out':'in');
   }finally{db.close()}
  }
  for(const [i,d] of deps.entries()){
   const r=save(proof(d.library_file_id,join(dir,d.file)));
   backups[i]=r;d.anchor={version:r.version,sha256:r.sha256};
  }
  const row=n=>'- ['+n+']('+deps[names.indexOf(n)].url+')';
  const old=render([row(A),row(B),row(S),'  '+row(M),'','## 更新履歴','','ThreadDeck（廃止・2026年12月15日）',''].join('\n'),ix);
  const plan=auxiliaryPlan({...ix,org_sha256:hash(old),org_directory_sha256:directoryDigest(old,deps)},old,'DEV-033/11');
  put('tree',basename(tree.path),plan.tree,2);
  put('index','Kuranoe-Work-Index.json',JSON.stringify(plan.index),2);
 }
 function addOwner(modern){
  const name='追加部門',id='ledger-3',file=filename(name),path=join(dir,file);
  init(path,name);
  if(modern){
   const db=new DatabaseSync(path);
   try{migrateMail(db);db.exec(senderSchema)}finally{db.close()}
  }
  const {version,sha256}=save(proof(id,path,0)),base=files.get('index');
  const next=parse(base.path);
  deps.push({name,library_file_id:id,file,anchor:{version,sha256},appointed:true,
   url:'https://chatgpt.com/c/00000000-0000-0000-0000-000000000003'});
  names.push(name);next.departments=deps;
  const roster=render(deps.filter(d=>!d.retirement).map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\nThreadDeck（廃止・2026年12月15日）\n',next);
  next.org_sha256=put('tree',basename(tree.path),roster,2).sha256;
  next.org_directory_sha256=directoryDigest(roster,deps);next.org_version='2';
  assignments.push({id,code:'追'});
  next.senderMode.assignments=next.senderMode.prior=assignments;
  put('index',basename(base.path),JSON.stringify(next),base.version+1);
 }
 function revise(name,mutate){
  const r=files.get(id(name)),path=join(mkdtempSync(join(dir,'owner-')),basename(r.path));
  copyFileSync(r.path,path);chmodSync(path,0o600);
  mutate(path);
  const version=r.version+1,operation=hash(name+version);
  seal(path,{owner:name,id:r.id,epoch,operation,previous:r.sha256,version,pairs:[]});
  return save(proof(r.id,path,version));
 }
 const stage=name=>revise(name,path=>{
  const db=new DatabaseSync(path);
  try{assert(migrateMail(db).changed);db.exec(senderSchema)}finally{db.close()}
 });
 function legacyMail(){
  const key=job+'/18';
  const sent=revise(A,path=>bind(A,path).send({caseId:job,number:18,to:[B],subject:'準備中',body:'架空'}));
  revise(B,path=>{
   bind(A,sent.path).deliver(key,B,path);
   const op=bind(B,path);
   assert(op.receive(key,'旧方式で受領',op.read(key).digest));
  });
  const {body}=parse(files.get('c'+slot).path);body.revision++;body.next[job]=19;
  writeCounter(slot,body);
 }
 return {apply,scope,plan,io,fence,backups,pending,start,pendingSender,addOwner,stage,legacyMail,revise,addMonitor};

}
test('所有部署単位の封印と直後の読戻し。旧便、月別受領、廃止台帳を維持しDEV-033のみ旧採番',async t=>{
 const f=example(t);
 assert.equal((await f.plan('inspect')).phase,'legacy');
 await f.apply('prepare');
 await assert.rejects(f.plan('activate'));
 await f.apply('migrate',B);await assert.rejects(f.plan('migrate',B));
 await assert.rejects(f.plan('migrate',T));
 await f.apply('migrate',A);await f.apply('activate');
 const s=f.scope('inspect'),ix=registry(s);
 assert.equal(ix.lanes.schema,2);
 assert.equal((await f.plan('inspect')).reversible,true);
 assert.deepEqual(s.rows[2],f.backups[2]);
 assert.deepEqual(observe(ix,[...s.rows,...s.counters]).pending,[]);
 assert.deepEqual(sequence({...s,caseId:job}),{status:'sender_required'});
 assert(sequence({...s,caseId:'DEV-033'}).id);
 const month=new Date(Date.now()+32400000).toISOString().slice(0,7);
 assert.equal(inspect(s.rows[1].path,B,month).history[0].key,job+'/17');
 await f.apply('pause');await f.apply('resume');await f.apply('pause');
 await assert.rejects(f.plan('rollback'));
 await f.apply('restore',A);await assert.rejects(f.plan('resume'));
 await f.apply('restore',B);await f.apply('rollback');
 assert.equal((await f.plan('inspect')).phase,'legacy');
 assert.deepEqual(parse(f.scope('inspect').base.path).senderPrior,f.fence.assignments);
 f.fence.assignments[0].code='新';
 await assert.rejects(f.plan('prepare'),/immutable/);
});
test('旧予約・新予約、順序違反、権限・設定・停止証跡の不足なら候補を出さない',async t=>{
 const f=example(t);
 for(const action of ['activate','pause','rollback','restore','resume','migrate'])await assert.rejects(f.plan(action));
 await assert.rejects(f.plan('prepare',B));
 for(const k of ['legacyStopped','writesStopped','clientsReady','backupsVerified','directoryLegacyOnly']){
  f.fence[k]=false;await assert.rejects(f.plan('prepare'));f.fence[k]=true;
 }
 const s=f.scope('prepare');
 await assert.rejects(planCutover(f.io,{...s,stamp:'old'}));
 await assert.rejects(planCutover(f.io,{...s,source:{...s.source,conversationUrl:s.url+'x'}}));
 await assert.rejects(planCutover({...f.io,authorize:async()=>false},s));
 await assert.rejects(planCutover({...f.io,current:async()=>({rows:[]})},s));
 f.pending();assert.equal((await f.plan('inspect')).legacyPending,1);
 await assert.rejects(f.plan('prepare'));
 const g=example(t);await g.start();g.pendingSender();
 const status=await g.plan('inspect');
 assert.equal(status.senderPending,1);assert(!status.reversible);await assert.rejects(g.plan('pause'));
});
test('移行途中の停止・再照合、旧版・所有者・封印・バックアップ・部署コードの不一致を拒否',async t=>{
 const f=example(t);await f.apply('prepare');
 const s=f.scope('migrate'),p=await f.plan('migrate');
 for(const k of ['id','sha256','version']){
  const bad=structuredClone(s);bad.rows[0][k]=k==='version'?9:'wrong';
  await assert.rejects(planCutover(f.io,bad));
 }
 await assert.rejects(planCutover(f.io,{...s,ownerId:s.rows[1].id}));
 await assert.rejects(verifyCutover(f.io,s,{...p,operation:'c'.repeat(64)}));
 f.fence.assignments[0].code='改';await assert.rejects(f.plan('migrate'));f.fence.assignments[0].code='統';
 const staged=await f.apply('migrate');
 await assert.rejects(verifyCutover(f.io,s,p));
 await f.apply('pause');const restore=f.scope('restore');
 await assert.rejects(planCutover(f.io,{...restore,backup:f.backups[1]}));
 await f.apply('restore');await f.apply('rollback');
 assert.equal(sha(staged.path),staged.sha256);
 for(const x of f.backups)assert.equal(sha(x.path),x.sha256);
 function sha(p){return hash(readFileSync(p))}
});

test('確定済みの新便があれば書込停止・再開のみ。旧バックアップで履歴を巻き戻さない',async t=>{
 const f=example(t);await f.start();f.pendingSender(true);
 const status=await f.plan('inspect');
 assert.equal(status.senderPending,0);assert(!status.reversible);
 await f.apply('pause');await assert.rejects(f.plan('restore'));await assert.rejects(f.plan('rollback'));
 await f.apply('resume');assert.equal((await f.plan('inspect')).phase,'active');
});

test('提案と直前検証の間に停止証明が失効・変更された場合は保存しない',async t=>{
 const f=example(t),s=f.scope('prepare'),p=await f.plan('prepare');
 for(const patch of [{writesStopped:false},{legacyStopped:false},{expiresAt:0},{token:'f'.repeat(64)},{clientsReady:false}]){
  let calls=0;
  const io={...f.io,fence:async()=>({...f.fence,...(++calls===1?{}:patch)})};
  await assert.rejects(verifyCutover(io,s,p));
 }
 chmodSync(p.request.file,0o600);writeFileSync(p.request.file,'{}');
 await assert.rejects(verifyCutover(f.io,s,p),/changed candidate/);
 assert.equal((await f.plan('inspect')).phase,'legacy');
});

test('切替後の新設は固定コードと移行済みDBを要求。追加部署がある間も点検と一時停止ができる',async t=>{
 const f=example(t);await f.start();f.addOwner(true);
 assert.equal((await f.plan('inspect')).reversible,false);
 await f.apply('pause');await assert.rejects(f.plan('restore'));await f.apply('resume');
 const g=example(t);await g.start();g.addOwner(false);
 await assert.rejects(g.plan('inspect'),/new owner not migrated/);
});

test('旧索引に新旧台帳が混在する間も旧採番と受領を維持し、現役だけを登録順に集計する',async t=>{
 const f=example(t),s=f.scope('inspect');
 const progress=async()=>{
  const {activeCount,readyCount,remaining}=await f.plan('inspect');
  return [activeCount,readyCount,remaining];
 };
 f.fence.legacyStopped=f.fence.writesStopped=false;
 assert.deepEqual(await progress(),[2,0,[A,B]]);
 assert(!stagedLedger(s.rows[0].path));
 const a=f.stage(A);assert(stagedLedger(a.path));
 assert.equal(readState(a,epoch).digest,readState(s.rows[0],epoch).digest);
 assert.deepEqual(await progress(),[2,1,[B]]);
 f.legacyMail();
 const mixed=f.scope('inspect');
 assert.deepEqual(mixed.base,s.base);
 assert.deepEqual(sequence({...mixed,caseId:job,counter:mixed.counters[parseInt(hash(job).slice(0,8),16)%2]}),{number:19});
 assert.deepEqual(await progress(),[2,1,[B]]);
 f.fence.legacyStopped=f.fence.writesStopped=true;
 await assert.rejects(f.plan('prepare'),/partial/);
 f.stage(B);assert.deepEqual(await progress(),[2,2,[]]);
 const before=f.scope('inspect').rows;
 for(const k of ['legacyStopped','writesStopped','clientsReady','backupsVerified','directoryLegacyOnly']){
  f.fence[k]=false;await assert.rejects(f.plan('prepare'));f.fence[k]=true;
 }
 await f.apply('prepare');await assert.rejects(f.plan('migrate'));
 f.fence.legacyStopped=false;await assert.rejects(f.plan('activate'));f.fence.legacyStopped=true;
 await f.apply('activate');await f.apply('pause');
 await assert.rejects(f.plan('restore'));await f.apply('rollback');
 const after=f.scope('inspect');
 assert.deepEqual(after.rows,before);
 assert.equal(registry(after).lanes.schema,1);
 assert.deepEqual(await progress(),[2,2,[]]);
 await f.apply('prepare');await f.apply('activate');f.pendingSender(true);
 assert.equal((await f.plan('inspect')).reversible,false);
 await f.apply('pause');await assert.rejects(f.plan('rollback'));
});
test('事前移行の途中・新便・進捗の断片・不正な構造を旧方式で受け入れない',async t=>{
 for(const sql of ['DROP TABLE sender_deferred_progress','DROP INDEX sender_unconfirmed',
  'DROP INDEX mail_job_sender_seq', "INSERT INTO sender_deferred_progress VALUES('x','2026-12-16')",
  "UPDATE mail SET key='DEV-048/統17'"]){
  const f=example(t);f.stage(A);
  const r=f.revise(A,p=>{
   const db=new DatabaseSync(p);
   try{db.exec('PRAGMA foreign_keys=OFF;'+sql)}finally{db.close()}
  });
  assert.throws(()=>stagedLedger(r.path));
  await assert.rejects(f.plan('inspect'));
 }
 const f=example(t);f.stage(A);f.stage(B);f.pendingSender();
 assert.throws(()=>stagedLedger(f.scope('inspect').rows[0].path),/sender records/);
 await assert.rejects(f.plan('inspect'));await assert.rejects(f.plan('prepare'));
});

test('監視室は未受領の旧便を保全し、一覧ではDB未取得、採番切替と復元では原本不変',async t=>{
 for(const staged of [false,true]){
  const f=example(t);
  f.addMonitor(staged);
  const archive=f.backups[3],key=job+'/16';
  const verify=()=>{
   assert.equal(hash(readFileSync(archive.path)),archive.sha256);
   assert.deepEqual(inspectArchive(archive.path,M).pending.map(r=>r.key),[key]);
  };
  verify();
  const snapshot=()=>{
   const s=f.scope('inspect'),ids=routes(s).ids;
   assert.deepEqual(ids,['ledger-0','ledger-1','ledger-2','ledger-4']);
   const rows=s.rows.filter(r=>ids.includes(r.id));
   const result=parse(collect({...s,rows}).path);
   assert(result.departments[3].auxiliarySkipped);
   assert.equal(result.departments[4].name,S);
   assert.equal(result.pending,0);
   return result;
  };
  assert.deepEqual(snapshot().senderPreparation.remaining,[A,B,S]);
  assert.deepEqual((await f.plan('inspect')).remaining,[A,B,S]);
  const s=f.scope('inspect'),draft={caseId:job,to:[B,M],subject:'連絡',body:'架空'};
  assert.throws(()=>targets({...s,draft}),/自動生成/);
  assert.throws(()=>routes({...s,request:{action:'send',data:{...draft,number:18}}}),/自動生成/);
  assert.throws(()=>registry(f.scope('inspect',M)),/自動生成/);
  assert.throws(()=>registry({...s,source:{kind:'scheduled',conversationUrl:s.url}}),/自動生成/);
  assert.throws(()=>bind(A,s.rows[0].path).deliver(key,M,archive.path),/自動生成/);
  await f.apply('prepare');
  await assert.rejects(f.plan('migrate',M));
  for(const name of [A,B,S])await f.apply('migrate',name);
  await f.apply('activate');
  assert.equal(snapshot().senderOverview.status,'checked');
  const active=f.scope('inspect');
  const {dir}=migrate({...active,mode:'export',expected:active.base.version});
  const backup=parse(join(dir,'Kuranoe-Work-Index.json'));
  assert.deepEqual(backup.departments[3].pendingKeys,[key]);
  assert.equal(backup.pending,1);
  assert.equal(backup.received,1);
  assert.equal(backup.nextNumbers[job],18);
  assert.equal(hash(readFileSync(join(dir,filename(M)))),archive.sha256);
  await f.apply('pause');
  for(const name of [A,B,S])await f.apply('restore',name);
  await f.apply('rollback');
  verify();
 }
});
