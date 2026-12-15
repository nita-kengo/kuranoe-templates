import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,cpSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {bind,hash,filename,init,inspect,migrate} from './work-ledger.mjs';
const scratch=t=>{const p=mkdtempSync(join(tmpdir(),'case-'));t.after(()=>rmSync(p,{recursive:true,force:true}));return p};
const a='開発統括',b='業務改善室',c='取締役会';
const org=[a,b,c].map((s,i)=>'- ['+s+'](https://chatgpt.com/c/a-'+i+')').join('\n');
const snap={created:'2026-12-01T08:00:00Z',modified:'2026-12-20T08:00:00Z',documentId:'example',revisionId:'a',tabId:'t.0',
 paragraphs:['案内','案件 DEV-503 ／ 便 01 ／ 未処理','送信元　総合スレ','宛先　業務改善室、取締役会','件名　確認','原文',
 '案件 DEV-503 ／ 便 02 ／ 未処理','送信元　総合スレ','宛先　業務改善室','件名　追加','便01への返信',
 '案件 DEV-503 ／ 便 01・02 ／ 業務改善室受領','受領要約　受領済み']};
test('途中再開・再実行・同報・一括受領・差分・切戻し',t=>{
 const dir=scratch(t),original=join(dir,'old'),restore=join(dir,'restore');
 assert.throws(()=>migrate(snap,org,original,{stopAfter:2}),/interrupted/);
 const r=migrate(snap,org,original);
 assert.deepEqual([r.letters,r.received,r.pending,r.references],[2,2,1,1]);
 cpSync(original,restore,{recursive:true});
 const sum=d=>[a,b,c].map(x=>hash(readFileSync(join(d,filename(x)))));
 const before=sum(original);
 assert.deepEqual(migrate(snap,org,original),r);assert.deepEqual(sum(original),before);
 const diff={...snap,revisionId:'b',paragraphs:[...snap.paragraphs,'案件 DEV-503 ／ 便 01 ／ 取締役会受領','受領要約　確認']};
 const n=migrate(diff,org,original); assert.equal(n.pending,0);
 assert.throws(()=>migrate(snap,org,original),/non-append/);
 assert.deepEqual(migrate(snap,org,restore,{verifyOnly:true}),r);
 assert.deepEqual(migrate(diff,org,restore),n);
 assert.deepEqual(sum(original),sum(restore));
});
test('不明な宛先・同一番号の衝突・受領のない月を推測しない',t=>{
 const d=scratch(t);
 assert.throws(()=>migrate({...snap,paragraphs:snap.paragraphs.map(l=>l.replace('取締役会','不明'))},org,d),/未確定/);
 assert.throws(()=>migrate({...snap,paragraphs:snap.paragraphs.concat(snap.paragraphs.slice(1,6))},org,d),/未確定/);
 const jan={...snap,modified:'2027-01-12T03:01:00Z'};
 assert.throws(()=>migrate(jan,org,d),/月別/);
 assert.equal(migrate({...jan,boundaries:[{through:12,month:'2026-12'}]},org,d).pending,1);
});
test('配信は受信欄のみ。宛先、受領者、原文、追記の一致を検証',t=>{
 const dir=scratch(t),p=n=>join(dir,filename(n));
 for(const n of [a,b,c,'WalkHeading','ThreadDeck'])init(p(n),n);
 const sender=bind(a,p(a)),receiver=bind(b,p(b)),third=bind(c,p(c));
 const msg={caseId:'DEV-888',number:1,subject:'問い',body:'本文',to:[b,c,b]};
 const k=sender.send(msg);
 assert.throws(()=>sender.send({...msg,body:'改変'}),/conflicting/);
 assert.throws(()=>sender.deliver(k,c,p(b)),/owner mismatch/);
 assert.throws(()=>sender.deliver(k,'WalkHeading',p('WalkHeading')),/outgoing/);
 assert.throws(()=>sender.deliver(k,'ThreadDeck',p('ThreadDeck')),/廃止済み・再配信不可/);
 assert.throws(()=>bind('ThreadDeck',p('ThreadDeck')).send(msg));
 const frozen=hash(readFileSync(p('ThreadDeck')));
 const value={event:'z',job:'DEV-888',kind:'直接指示',text:'確認',state:'進行中',next:'次の作業'};
 receiver.record(value);
 const first=inspect(p(b),b).jobs;
 const dig=sender.deliver(k,b,p(b));sender.deliver(k,b,p(b));
 assert.deepEqual(inspect(p(b),b).jobs,first);
 assert.equal(inspect(p(b),b).pending.length,1);
 assert.throws(()=>bind(a,p(b)).record(value),/owner mismatch/);
 assert.throws(()=>bind(a,p(b)).receive(k,'代理',dig),/owner mismatch/);
 assert.throws(()=>third.receive(k,'未配信',dig),/wrong owner/);
 assert.throws(()=>receiver.receive(k,'差異','x'),/stale/);
 assert.equal(receiver.receive(k,'確認済',dig),true);
 assert.equal(receiver.receive(k,'確認済',dig),false);
 sender.deliver(k,b,p(b));sender.deliver(k,c,p(c));
 assert.equal(inspect(p(b),b).pending.length,0);
 assert.equal(inspect(p(c),c).pending.length,1);
 assert.equal(hash(readFileSync(p('ThreadDeck'))),frozen);
});
