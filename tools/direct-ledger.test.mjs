import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,copyFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {bind,hash,filename,init} from './work-ledger.mjs';
import {stage,audit,reconcile,read} from './direct-ledger.mjs';
import {DatabaseSync} from 'node:sqlite';
import {senderSchema} from './sender-delivery.mjs';
import {migrateMail} from './sender-migration.mjs';
import {stagedLedger} from './sender-shape.mjs';
const a='開発統括',b='業務改善室',c='取締役会',z='ThreadDeck';
const msg={action:'send',data:{caseId:'DEV-800',number:1,subject:'題',body:'内容',to:[b,c]}};
function setup(t){
 const dir=mkdtempSync(join(tmpdir(),'direct-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const path=n=>join(dir,filename(n)),live={};
 const departments=[a,b,c,z].map(name=>{
  init(path(name),name);live[name]={id:name,version:0};
  return {name,url:'c/'+name,library_file_id:name,version:0,file:filename(name),sha256:hash(readFileSync(path(name)))};
 });
 const idx=audit({mode:'direct',cutover:{at:'t'},departments},dir);
 let n=0,good=0;
 const prepare=(ix,x,m)=>{const result=stage(ix,dir,x,'c/'+x,m,join(dir,'out'+(++n)));good=n;return result};
 const commit=x=>{copyFileSync(join(dir,'out'+good,filename(x)),path(x));live[x].version++};
 const check=(ix,x)=>reconcile(ix,dir,x,'c/'+x,ix.operation.id,live);
 return {idx,dir,live,prepare,commit,check,path};
}
test('停止中、別担当、凍結、偽の代理受領、宛先の重複は保存しない',t=>{
 const {idx,dir,prepare,path}=setup(t);
 assert.throws(()=>prepare({...idx,mode:'paused'},a,msg));
 assert.throws(()=>stage(idx,dir,a,'c/'+b,msg,join(dir,'x')));
 assert.throws(()=>prepare(idx,z,msg));
 assert.throws(()=>prepare(idx,a,{action:'receive',data:{recipient:b}}));
 assert.throws(()=>prepare(idx,a,{...msg,data:{...msg.data,to:[b,b]}}));
 copyFileSync(path(b),path(c));assert.throws(()=>prepare(idx,a,msg),/stale/);
});
test('予約、送信元先行、同報の中断再開、宛先別の受領と再集計',t=>{
 const {idx,dir,prepare,commit,check,path}=setup(t);
 const r=prepare(idx,a,msg);
 assert.throws(()=>prepare(r,b,msg));assert.throws(()=>check(r,b));
 assert.deepEqual(check(r,a).missing,[a,b,c]);
 commit(a);commit(b);assert.deepEqual(check(r,a).missing,[c]);
 commit(c);const ix=check(r,a).index;
 assert.equal(ix.pending,2);assert.equal(ix.uniquePending,1);
 assert.throws(()=>prepare(ix,a,msg),/number conflict/);
 const key='DEV-800/1',digest=bind(b,path(b)).read(key).digest;
 const ack={action:'receive',data:{key,digest,summary:'確認済み'}};
 assert.throws(()=>prepare(ix,a,ack),/wrong owner/);
 const next=prepare(ix,b,ack);
 commit(b);const n=check(next,b).index;
 assert.equal(read(n,dir,b,'c/'+b).pending.length,0);
 assert.equal(read(n,dir,c,'c/'+c).pending.length,1);
 assert.throws(()=>prepare(n,b,ack),/already received/);
 assert.deepEqual(audit(n,dir).departments,n.departments);
});
test('保存版の衝突・控えより先の着信・異なるファイルIDは検出',t=>{
 const {idx,live,prepare,commit,check}=setup(t);
 const r=prepare(idx,a,msg);
 live[b].id=c;assert.throws(()=>check(r,a));live[b].id=b;
 commit(b);assert.throws(()=>check(r,a),/outbox/);
 commit(a);live[a].version++;assert.throws(()=>check(r,a),/unexpected/);
});
import {cached} from './ledger-delta.mjs';
import {inspect} from './work-ledger.mjs';
test('一括受領14件、順序・競合・ロールバック・再開、差分復元と読取専用',t=>{
 const {dir,idx,prepare,check,commit,path,live}=setup(t);
 let ix=idx;
 for(let number=1;number<=14;number++){
  const s=prepare(ix,a,{action:'send',data:{...msg.data,number,to:[b]}});
  commit(a);commit(b);ix=check(s,a).index;
 }
 const old=readFileSync(path(b)),act=bind(b,path(b));
 const items=read(ix,dir,b,'c/'+b).pending.map(({key},i)=>({key,digest:act.read(key).digest,summary:'内容'+i}));
 const ack=items=>({action:'receiveMany',data:{items}});
 const bad=structuredClone(items);bad[13].digest='bad';
 assert.throws(()=>act.receiveMany(bad),/stale letter/);
 assert.deepEqual(readFileSync(path(b)),old);
 assert.throws(()=>prepare(ix,b,ack(items.toReversed())),/unordered/);
 assert.throws(()=>prepare(ix,b,ack([items[0],items[0]])),/unordered/);
 assert.throws(()=>prepare(ix,b,ack([])));
 assert.throws(()=>prepare(ix,b,ack([{...items[0],owner:a}])));
 const reserved=prepare(ix,b,ack(items));
 assert.throws(()=>prepare(reserved,b,ack(items)),/progress/);
 assert.deepEqual(check(reserved,b).missing,[b]);
 commit(b);const n=check(reserved,b).index;
 assert.equal(n.pending,0);assert.equal(n.received,14);
 assert.equal(check(reserved,b).index.received,14);
 assert.throws(()=>prepare(n,b,ack(items)),/unordered/);
 const month=new Date(Date.now()+32400000).toISOString().slice(0,7);
 const h=inspect(path(b),b,month).history;
 assert.deepEqual(h.map(r=>r.receipt),items.map(r=>r.summary));
 const use=(x,cache)=>cached(x,b,'c/'+b,cache,live[b]);
 const delta=use(n,old);
 assert.equal(delta.mode,'delta');assert.deepEqual(delta.bytes,readFileSync(path(b)));
 assert.equal(use(n,delta.bytes).mode,'hit');
 assert.equal(use(n,null).mode,'full');
 const broken=structuredClone(n);broken.deltas.at(-1).data='broken';
 assert.equal(use(broken,old).mode,'full');
 assert.throws(()=>use(reserved,old),/pending/);
 assert.throws(()=>use(ix,old),/version/);
 assert.deepEqual(audit(n,dir).departments,n.departments);
 assert.deepEqual(readFileSync(path(b)),delta.bytes);
});

test('廃止宛ての単独送信、混在同報、再配信は全件無変更',t=>{
 const {idx,path,prepare}=setup(t);
 const before=[a,b,c,z].map(n=>hash(readFileSync(path(n))));
 const sender=bind(a,path(a));
 for(const to of [[z],[b,z],[z,c],[b,c,z]]){
  const data={...msg.data,to};
  assert.throws(()=>prepare(idx,a,{action:'send',data}),/廃止/);
  assert.throws(()=>sender.send(data),/廃止/);
 }
 assert.throws(()=>sender.deliver('DEV-800/1',z,path(z)),/廃止/);
 assert.deepEqual([a,b,c,z].map(n=>hash(readFileSync(path(n)))),before);
 assert.equal(prepare(idx,a,msg).operation.key,'DEV-800/1');
});
test('準備済み・未移行の双方に旧番号で同報し、返信と受領履歴を移行後も維持する',t=>{
 const {dir,path,prepare,commit,check,live,idx}=setup(t);
 let ix=idx;
 function migrate(owner){
  const db=new DatabaseSync(path(owner));
  try{assert(migrateMail(db).changed);db.exec(senderSchema)}finally{db.close()}
  const row=ix.departments.find(d=>d.name===owner);
  row.version=++live[owner].version;
  row.sha256=hash(readFileSync(path(owner)));
 }
 migrate(a);migrate(b);
 const send=prepare(ix,a,msg);
 for(const n of [a,b,c])commit(n);
 ix=check(send,a).index;
 assert.equal(send.operation.key,'DEV-800/1');
 assert.deepEqual([a,b,c,z].map(n=>stagedLedger(path(n))),[true,true,false,false]);
 for(const n of [b,c]){
  const key=send.operation.key,digest=bind(n,path(n)).read(key).digest;
  const receive=prepare(ix,n,{action:'receive',data:{key,digest,summary:'確認済み'}});
  commit(n);ix=check(receive,n).index;
 }
 const reply=prepare(ix,c,{action:'send',data:{...msg.data,number:2,to:[a],parents:[send.operation.key]}});
 commit(c);commit(a);ix=check(reply,c).index;
 migrate(c);
 assert.deepEqual(read(ix,dir,a,'c/'+a).pending.map(m=>m.key),['DEV-800/2']);
 const result=audit(ix,dir);
 assert.equal(result.received,2);assert.equal(result.pending,1);
 assert.equal(result.senderMode,undefined);assert.deepEqual(result.nextNumbers,{'DEV-800':3});
 migrate(z);
 assert.throws(()=>audit(ix,dir),/retired ledger migrated/);
});
