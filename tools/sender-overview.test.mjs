import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {bind,filename,hash,init} from './work-ledger.mjs';
import {summary,totals} from './direct-ledger.mjs';
import {overview,formatOverview} from './ledger-overview.mjs';
import {senderRequest,senderSchema} from './sender-delivery.mjs';
import {migrateMail} from './sender-migration.mjs';
import {readSenderOverview} from './sender-overview.mjs';

const job='DEV-048',old=job+'/17',a=job+'/A17',b=job+'/B17',names=['A','B','X','Y','Z'];
const codes=Object.fromEntries(names.map(n=>[n,n])),id=n=>'id_'+n;
const entry=(sender,recipient)=>({key:job+'/'+sender+'17',sender,recipient});
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'mixed-inbox-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=n=>join(dir,filename(n)),actor=n=>bind(n,file(n),names);
 function update(n,fn){
  const db=new DatabaseSync(file(n));
  try{fn(db)}finally{db.close()}
 }
 const departments=names.map((name,i)=>{
  init(file(name),name);
  return {name,file:filename(name),library_file_id:id(name),version:0,
   url:'https://chatgpt.com/c/00000000-0000-0000-0000-00000000000'+i};
 });
 const tree=departments.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n';
 const ack=(n,key)=>actor(n).receive(key,'架空受領',actor(n).read(key).digest);
 const deliver=(sender,key,recipient)=>actor(sender).deliver(key,recipient,file(recipient));
 actor('A').send({caseId:job,number:17,to:['X'],subject:'旧',body:'旧便'});
 deliver('A',old,'X');ack('X',old);
 update('X',db=>db.exec("UPDATE receipts SET month='2026-11'; UPDATE journal SET recorded='2026-11-30T23:59:00+09:00'"));
 for(const n of names)update(n,db=>{migrateMail(db);db.exec(senderSchema)});
 // Explicitly seed sequence 17. Only the selected letters are relevant
 // to this projection test. Consecutive allocation is tested at dispatch.
 function seed(owner,to,phase){
  const key=job+'/'+owner+'17',subject='新便',body='本文非公開';
  const {operation,request}=senderRequest({owner,ownerId:id(owner),epoch:'test',code:owner,
   draft:{caseId:job,to,subject,body},recipientIds:to.map(id)});
  const original=['案件 '+job+' ／ 便 '+owner+'17 ／ 未処理','送信元　'+owner,'宛先　'+to.join('、'),'件名　'+subject,body].join('\n');
  update(owner,db=>{
   db.prepare('INSERT INTO mail VALUES(?,?,?,?,?,?,?,?)').run(key,job,17,owner,'件名　'+subject,original,hash(original),'direct');
   for(const n of to)db.prepare("INSERT INTO route VALUES(?,?,'out')").run(key,n);
   const when='2026-12-16T00:00:00.000Z';
   db.prepare('INSERT INTO sender_delivery VALUES(?,?,?,?,?,?,?,?,?)').run(operation,job,owner,17,key,JSON.stringify(request),phase,when,phase==='confirmed'?when:null);
  });
 }
 seed('A',['X','Y','Z'],'pending');seed('B',['Y'],'confirmed');
 deliver('A',a,'X');deliver('A',a,'Y');deliver('B',b,'Y');
 function snapshot(){
  const index=totals({mode:'direct',cutover:{at:'test'},org_sha256:hash(tree),
   departments:departments.map(d=>summary(d,dir,true))});
  const rows=index.departments.map(d=>({id:d.library_file_id,version:d.version,sha256:d.sha256,path:file(d.name)}));
  const report=readSenderOverview(index,rows,codes);
  return {index:{...index,senderOverview:report},rows,report};
 }
 return {ack,actor,deliver,file,update,tree,snapshot};
}

test('同じ案件の旧17・A17・B17を混在させ、受領月と登録順、未配達を分ける',t=>{
 const {ack,actor,deliver,file,tree,snapshot}=fixture(t);
 const bytes=()=>names.map(n=>hash(readFileSync(file(n))));
 const before=bytes(),{index,report}=snapshot();
 assert.equal(report.status,'checked');
 assert.deepEqual(report.unreceived,[entry('A','X'),entry('A','Y'),entry('B','Y')]);
 assert.deepEqual(report.counts,[['A',0,0],['B',0,0],['X',1,1],['Y',2,1],['Z',0,0]]);
 assert.deepEqual(report.undelivered,[entry('A','Z')]);
 assert.deepEqual(report.total,{deliveries:3,letters:2,cases:1});
 const view=overview(index,tree);
 assert.deepEqual(view.report.total,report.total);
 assert.deepEqual(view.report.unreceived,report.unreceived);
 const text=formatOverview(view);
 assert.match(text,/DEV-048\/B17/);assert.match(text,/未配達　Z/);
 assert.doesNotMatch(text,/本文非公開|id_A|sha256/);
 assert.deepEqual(snapshot().report,report);
 assert.deepEqual(bytes(),before);
 // Receipt and business completion are independent in both directions.
 actor('Y').record({event:'earlier',job,kind:'前回',text:'前件は完了済み',state:'完了'});
 assert.deepEqual(snapshot().report.unreceived,report.unreceived);
 assert.equal(ack('X',a),true);
 assert.deepEqual(snapshot().report.unreceived,[entry('A','Y'),entry('B','Y')]);
 assert.equal(ack('Y',a),true);
 assert.equal(ack('Y',a),false);
 assert.deepEqual(snapshot().report.unreceived,[entry('B','Y')]);
 deliver('A',a,'Z');
 assert.deepEqual(snapshot().report.unreceived,[entry('B','Y'),entry('A','Z')]);
 assert.deepEqual(snapshot().report.undelivered,[]);
 assert.equal(ack('Y',b),true);assert.equal(ack('Z',a),true);
 assert.deepEqual(snapshot().report.total,{deliveries:0,letters:0,cases:0});
});
test('未確認の宛先は配達済み・未配達・ゼロに分類しない。古い集計も拒否',t=>{
 const {snapshot,tree}=fixture(t),{index,rows}=snapshot();
 const broken=[...rows];broken[4]=null;
 const {senderOverview,...unchecked}=index;
 assert.equal(overview(unchecked,tree).report.total,null);
 for(const bad of [readSenderOverview(index,broken,codes),readSenderOverview(index,rows,{...codes,B:'A'}),
  readSenderOverview(index,rows.map(r=>({...r,version:1})),codes)]){
  assert.equal(bad.status,'unconfirmed');
  assert.equal(bad.total,null);assert.equal(bad.undelivered,null);assert.equal(bad.unreceived,null);
  const r=overview({...index,senderOverview:bad},tree).report;
  assert.equal(r.total,null);assert.equal(r.confirmed,null);assert(r.counts.every(c=>c[1]===null));
 }
 index.senderOverview.unreceived.pop();
 assert.equal(overview(index,tree).report.total,null);
});
for(const [why,owner,sql] of [
 ['完了済みなのに宛先が欠落','A',"UPDATE sender_delivery SET phase='confirmed',confirmed=created"],
 ['月の誤り','X',"UPDATE receipts SET month='2026-10'"],
 ['受領履歴の欠落','X','DELETE FROM receipts'],
 ['未配達先に受領記録の断片','Z',"INSERT INTO journal VALUES('ack:DEV-048/A17','DEV-048','受領','受領','owner','2026-12')"]
])test('不整合を未確認扱いにする　'+why,t=>{
 const {snapshot,update}=fixture(t);
 update(owner,db=>db.exec(sql));
 const {report}=snapshot();
 assert.equal(report.status,'unconfirmed');
 assert.equal(report.total,null);assert.equal(report.undelivered,null);
});
test('単独で原文とハッシュが整合しても送信控えと違う本文は未確認',t=>{
 const {snapshot,update,actor}=fixture(t);
 const original=actor('Y').read(a).original+'別本文';
 update('Y',db=>db.prepare('UPDATE mail SET original=?,digest=? WHERE key=?').run(original,hash(original),a));
 const {report}=snapshot();
 assert.equal(report.status,'unconfirmed');
 assert.equal(report.total,null);assert.equal(report.undelivered,null);
});
test('宛先が別でも旧便の重複番号は同報にまとめない',t=>{
 const {actor,deliver,snapshot}=fixture(t);
 actor('B').send({caseId:job,number:17,to:['Z'],subject:'旧番号衝突',body:'本文'});
 deliver('B',old,'Z');
 const {report}=snapshot();
 assert.equal(report.status,'unconfirmed');
 assert.equal(report.total,null);
});
test('旧移行時に送信側にも保存された月別受領記録は照合のみ。現行分と重複計上しない',t=>{
 const {update,snapshot}=fixture(t);
 for(const n of ['A','X'])update(n,db=>{
  db.exec("UPDATE mail SET source='archive' WHERE key='DEV-048/17'");
  db.exec("DELETE FROM receipts WHERE key='DEV-048/17'; DELETE FROM journal WHERE event='ack:DEV-048/17'");
  db.exec("INSERT INTO journal VALUES('old:0','DEV-048','受領履歴','旧受領記録','archive','2026-11')");
  db.exec("INSERT INTO receipts VALUES('DEV-048/17','X','old:0','2026-11')");
 });
 const {report}=snapshot();
 assert.deepEqual(report.total,{deliveries:3,letters:2,cases:1});
 update('A',db=>db.exec("UPDATE journal SET original='異なる記録' WHERE event='old:0'"));
 assert.equal(snapshot().report.status,'unconfirmed');
});
