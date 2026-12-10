import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,copyFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {bind,hash,filename,init} from './work-ledger.mjs';
import {stage,audit,reconcile,read} from './direct-ledger.mjs';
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
