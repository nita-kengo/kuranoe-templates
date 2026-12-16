import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,basename} from 'node:path';
import {counterName} from './ledger-lanes.mjs';
import {hash,init,filename} from './work-ledger.mjs';
import {render,directoryDigest} from './workspace.mjs';
import policy from './project-policy.cjs';
const mod={exports:{}};
Function('module',readFileSync(join(import.meta.dirname,'sender-cutover-host.cjs'),'utf8'))(mod);
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'cutover-host-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const db=new Map(),reads=[],writes=[],backups=new Map(),epoch='a'.repeat(64);
 const save=(id,file,bytes,v=0)=>{
  const path=join(mkdtempSync(join(dir,'snapshot-')),file);
  writeFileSync(path,bytes);
  const r={id,path,version:v,sha256:hash(bytes)};db.set(id,r);return r;
 };
 const departments=['開発統括','業務改善室'].map((name,i)=>{
  const id='d'+i,file=filename(name),path=join(dir,file);
  init(path,name);const r=save(id,file,readFileSync(path));backups.set(id,r);
  return {name,library_file_id:id,file,anchor:{version:0,sha256:r.sha256},
   url:'https://chatgpt.com/c/00000000-0000-0000-0000-00000000000'+i};
 });
 const text=render(departments.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n',{departments});
 const tree=save('org','Kuranoe-Organization-Tree.md',text,1);
 const counters=[0,1].map(slot=>{
  const body={epoch,slot,revision:0,next:{},pending:{}};
  const {id,version,sha256}=save('c'+slot,counterName(epoch,slot),JSON.stringify({body,digest:hash(JSON.stringify(body))}));
  return {id,version,sha256};
 });
 const index={mode:'direct',cutover:{at:'test'},departments,org_version:'1',org_sha256:tree.sha256,
  org_directory_sha256:directoryDigest(text,departments),lanes:{schema:1,epoch,counters}};
 save('idx','Kuranoe-Work-Index.json',JSON.stringify(index));
 const f={authenticated:true,publishing:false,writesStopped:true,legacyStopped:true,clientsReady:true,
  directoryLegacyOnly:true,backupsVerified:true,epoch,token:'b'.repeat(64),expiresAt:Date.now()+90000,
  prior:[],assignments:[{id:'d0',code:'統'},{id:'d1',code:'改'}]};
 const scope=i=>{
  const {name:who,library_file_id:ownerId,url}=departments[i];
  return {binding:{who,ownerId,url,pins:{idx:'idx',org:'org'}},stamp:policy.current().stamp,
   origin:{kind:'manual',designatedOwner:who,conversationUrl:url}};
 };
 const io={codeDir:import.meta.dirname,
  exec:async({cmd})=>({exit_code:0,output:execFileSync('/bin/sh',['-c',cmd],{encoding:'utf8',stdio:'pipe'})}),
  read:async id=>{reads.push(id);return db.get(id)},
  current:async required=>({rows:required.map(({id})=>({id,version:db.get(id).version,file:basename(db.get(id).path)}))}),
  fence:async()=>f,authorize:async a=>a.scope.binding.who===a.who,
  backup:async id=>backups.get(id),
  replaceLane:async(plan,remote,guards,op)=>{
   assert.equal(op,plan.operation);assert.equal(plan.request.library_file_id,remote.id);
   assert.equal(new Set([remote,...guards].map(x=>x.id)).size,db.size);
   for(const r of [remote,...guards])assert.deepEqual(db.get(r.id),r);
   writes.push(remote.id);
   return save(remote.id,basename(remote.path),readFileSync(plan.request.file),remote.version+1);
  }};
 return {f,io,db,reads,writes,call:(action,i=0)=>mod.exports(io,scope(i),{action}),scope};
}
test('本人指定の所有部署だけで準備・移行・切替・読取・切戻し。メタデータにないハッシュは固定IDから再取得',async t=>{
 const a=fixture(t);
 assert.equal((await a.call('inspect')).status,'checked');
 assert.deepEqual(a.writes,[]);assert(a.reads.filter(x=>x==='idx').length>=2);
 for(const [action,i] of [['prepare'],['migrate',1],['migrate'],['activate'],['pause'],['restore'],['restore',1],['rollback']]){
  const r=await a.call(action,i);assert.equal(r.status,'verified',action);
 }
 assert.deepEqual(a.writes,['idx','d1','d0','idx','idx','d0','d1','idx']);
 assert.equal((await a.call('inspect')).phase,'legacy');
});
test('公開中、旧版、認証なし、別の所有者、対象の注入を保存前に拒否',async t=>{
 const a=fixture(t);
 for(const [k,v] of [['publishing',true],['authenticated',false],['writesStopped',false],['expiresAt',0]]){
  const old=a.f[k];a.f[k]=v;assert.equal((await a.call('prepare')).status,'stopped');a.f[k]=old;
 }
 assert.equal((await a.call('prepare',1)).status,'stopped');
 assert.equal((await mod.exports(a.io,a.scope(0),{action:'prepare',target:'d1'})).status,'stopped');
 assert.equal((await mod.exports({...a.io,fence:null},a.scope(0),{action:'prepare'})).status,'stopped');
 const current=a.io.current;
 a.io.current=async required=>{
  const data=await current(required);data.rows[0].version++;return data;
 };
 assert.equal((await a.call('prepare')).status,'stopped');
 a.io.current=current;a.io.authorize=async()=>false;
 assert.equal((await a.call('prepare')).status,'stopped');
 assert.deepEqual(a.writes,[]);
});
test('保存応答喪失、独立した再読の不一致は再実行しない',async t=>{
 for(const lose of [true,false]){
  const a=fixture(t),save=a.io.replaceLane;
  a.io.replaceLane=async(...args)=>{
   const r=await save(...args);
   if(lose)throw Error('unknown');
   a.db.set(r.id,{...r,sha256:'a'.repeat(64)});return r;
  };
  const result=await a.call('prepare');
  assert.equal(result.status,'reconcile');assert.equal(result.retry,false);
  assert.deepEqual(a.writes,['idx']);
 }
});
