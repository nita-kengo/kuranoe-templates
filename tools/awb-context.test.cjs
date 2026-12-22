'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {mkdtempSync,rmSync,readFileSync,writeFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {prepare,lookup,persist,reopen}=require('./awb-context.cjs');
const scope={project:'p',owner:'a',work:'task',epoch:'1'},now=100000;
const ref='release.json',revision='a'.repeat(64);
const row={key:'result',kind:'finding',body:'previous result',reference:ref,revision,created:now,expires:now+600000,expected:null};
const entry=prepare({scope,now,previous:null,changes:[row]});
const get=(opt={})=>lookup({scope,now, ...entry,key:row.key,source:{reference:ref,revision,observed:now},...opt});
test('finding only when existing source observation is current',()=>{
 assert.equal(get().status,'reuse');assert.equal(get().body,row.body);
 for(const source of [null,{revision:'b'.repeat(64),reference:ref,observed:now},{revision,reference:'other',observed:now},{revision,reference:ref,observed:now-1}]){
  const r=get({source});assert.equal(r.status,'recheck');assert.equal(r.body,undefined);
 }
 assert.equal(get({now:now+60001}).status,'recheck');
 assert.equal(get({now:row.expires}).status,'miss');
 assert.equal(get({now:now-1}).status,'miss');
});
test('scope across owners, work, epoch and byte mismatch denied',()=>{
 for(const k of Object.keys(scope))assert.equal(get({scope:{...scope,[k]:'another'}}).status,'miss');
 assert.equal(get({digest:'0'.repeat(64)}).status,'miss');
 assert.equal(get({bytes:Buffer.from('changed')}).status,'miss');
});
test('parent and entry CAS; newer memo, deletion and expiry',()=>{
 assert.throws(()=>prepare({scope,now:now+1,previous:entry,changes:[{...row,created:now+1}]}),/stale entry/);
 const updated=prepare({scope,now:now+1,previous:entry,changes:[{...row,kind:'memo',body:'remember',created:now+1,expected:get().entryDigest}]});
 const r=get({...updated,now:now+1});assert.equal(r.status,'reminder');assert.equal(r.body,'remember');assert.equal(r.advisory,true);
 const removed=prepare({scope,now:now+2,previous:updated,changes:[{key:row.key,remove:true,expected:r.entryDigest}]});
 assert.equal(get({...removed,now:now+2}).status,'miss');
 assert.equal(get({...prepare({scope,now:row.expires,previous:entry}),now:row.expires}).status,'miss');
});
test('immutable artifact reopened after process boundary; same bytes are idempotent',t=>{
 const d=mkdtempSync(join(tmpdir(),'awb-ctx-'));t.after(()=>rmSync(d,{recursive:true,force:true}));
 const saved=persist(d,entry,scope);assert.deepEqual(saved,persist(d,entry,scope));
 const restored=reopen(saved.path,saved.digest,scope);assert.equal(get(restored).status,'reuse');
 const child=execFileSync(process.execPath,['-e',`const m=require(process.argv[1]);const p=JSON.parse(process.argv[2]);const r=m.reopen(p.path,p.digest,p.scope);process.stdout.write(JSON.stringify(m.lookup({...r,scope:p.scope,now:p.now,key:p.key,source:p.source})))`,
  require.resolve('./awb-context.cjs'),JSON.stringify({...saved,scope,now,key:row.key,source:{reference:ref,revision,observed:now}})],{encoding:'utf8'});
 assert.equal(JSON.parse(child).status,'reuse');
 assert.equal(readFileSync(saved.path).equals(entry.bytes),true);
 writeFileSync(saved.path,'damaged');assert.throws(()=>reopen(saved.path,saved.digest,scope),/digest/);
 assert.throws(()=>persist(d,entry,scope));
});
test('bounds and malformed input fail closed; no hidden data fields retained',()=>{
 for(const r of [{...row,body:'a'.repeat(241)},{...row,expires:now+86400001},{...row,kind:'unknown'},{...row,revision:'x'}])
  assert.throws(()=>prepare({scope,now,previous:null,changes:[r]}));
 assert.throws(()=>prepare({scope,now,previous:entry,changes:[row,row]}),/duplicate/);
 const r=prepare({scope,now,previous:null,changes:[{...row,irrelevant:'secret'}]});
 assert.equal(r.bytes.includes('secret'),false);
});

test('content-addressed reference reuses pinned bytes without a fresh mutable source observation',()=>{
 const reference='sha256:'+revision;
 const pinned=prepare({scope,now,previous:null,changes:[{...row,reference}]});
 assert.equal(get({...pinned,now:now+90000,source:{reference,revision}}).status,'reuse');
 assert.equal(get({...pinned,now:now+90000,source:{reference,revision:'b'.repeat(64)}}).status,'recheck');
 assert.throws(()=>prepare({scope,now:now-1,previous:entry}),/clock regression/);
 const refreshed=prepare({scope,now:row.expires,previous:entry,changes:[{...row,created:row.expires,expires:row.expires+100000}]});
 assert.equal(get({...refreshed,now:row.expires,source:{reference:ref,revision,observed:row.expires}}).status,'reuse');
});
