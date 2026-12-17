import test from 'node:test';
import assert from 'node:assert/strict';
import {identity,recover,nextName} from './role.mjs';
import {directoryDigest} from './workspace.mjs';
test('担当指定・履歴なし復元・曖昧時の停止',()=>{
 const tree='試験',cwd='/workspace/scratch/test',owner='担当';
 const departments=[{name:owner,url:'https://chatgpt.com/c/old',library_file_id:'fixture'}];
 const i={departments,org_directory_sha256:directoryDigest(tree,departments)};
 const r=identity(tree,i,owner,'■担当12',cwd);
 assert.deepEqual(recover(tree,i,[JSON.parse(JSON.stringify(r))],cwd),{status:'role-only',owner,title:'■担当12',next:'■担当13'});
 for(const list of [[],[r,r],[{...r,owner:'別'}],[{...r,next:'他'}]])assert.equal(recover(tree,i,list,cwd).status,'check');
 assert.equal(recover(tree,i,[r],cwd+'2').status,'check');
 assert.equal(recover(tree,{...i,operation:{}},[r],cwd).status,'check');
 assert.equal(recover(tree+'x',i,[r],cwd).status,'check');
 assert.equal(identity(tree,i,owner,null,cwd).title,null);
 assert.throws(()=>identity(tree,i,'他',null,cwd));
});
test('初代と不明な末尾',()=>{
 assert.equal(nextName('■担当'),'■担当2');
 for(const x of ['担当01','担当２','担当\n次','担当9007199254740991'])assert.equal(nextName(x),null);
});

import {checkRole} from './role.mjs';
import {createHash} from 'node:crypto';
test('作業のどの時点でも、履歴と登録を先に確認する。合図・URLだけでは着任しない',()=>{
 const cwd='/workspace/scratch/current',owner='業務改善室',url='https://chatgpt.com/c/00000000-0000-0000-0000-000000000005';
 const departments=[{name:owner,url,library_file_id:'office'}],tree='- ['+owner+']('+url+')\n';
 const ix={departments,org_sha256:createHash('sha256').update(tree).digest('hex'),org_directory_sha256:directoryDigest(tree,departments)};
 const record=identity(tree,ix,owner,null,cwd);
 const proof={conversationUrl:url,historyChecked:true,designatedOwner:owner,records:[]};
 const run=(changes={},index=ix)=>checkRole(tree,index,{...proof,...changes},cwd);
 const ok={status:'role-only',owner};
 assert.deepEqual(run(),ok);
 assert.deepEqual(run({designatedOwner:null,records:[record]}),ok);
 for(const item of [{historyChecked:false},{stopped:true},{newChat:true},{quoted:true},{inEnvelope:true},
  {appointment:true},{designatedOwner:null,title:owner,command:'順次進行'},{designatedOwner:'開発統括'},
  {records:[record,record]},{records:[{...record,owner:'別部署'}]},{conversationUrl:url+'x'}])
  assert.equal(run(item).status,'check');
 for(const delta of [{operation:{}},{org_sha256:'invalid'},{departments:[...departments,...departments]},
  {departments:[{...departments[0],handoverPending:true}]}])assert.equal(run({},{...ix,...delta}).status,'check');
});

import {rememberRole,currentRole} from './role.mjs';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,mkdirSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
function example(t){
 const dir=mkdtempSync(join(tmpdir(),'role-current-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const cwd='/workspace/scratch/isolated15',who='担当',ownerId='ledger';
 const url=n=>'https://chatgpt.com/c/00000000-0000-0000-0000-'+String(n).padStart(12,'0');
 const make=n=>{
  const departments=[{name:who,url:url(n),library_file_id:ownerId}],tree='- ['+who+']('+url(n)+')\n';
  const index={departments,org_sha256:createHash('sha256').update(tree).digest('hex'),org_directory_sha256:directoryDigest(tree,departments)};
  return {index,tree};
 };
 const prev=make(14),now=make(15),record=identity(prev.tree,prev.index,who,null,cwd);
 const original=join(dir,'Kuranoe-Role-'+record.workspace+'.json'),file=join(dir,'Kuranoe-Current-Role-'+record.workspace+'.json');
 writeFileSync(original,JSON.stringify(record));
 const origin={kind:'manual',conversationUrl:url(15),designatedOwner:who};
 const s={who,ownerId,url:url(14),source:{...origin,succession:{}},pending:true,ledger:{version:18}};
 const office={who,ownerId,from:url(14),to:url(15),operation:'a'.repeat(64),version:17,successor:'担当15'};
 const observation={historyChecked:true,conversationUrl:url(15),designatedOwner:null,records:[record]};
 const read=(changes={})=>currentRole({...observation,...changes},cwd,dir);
 const save=(changes={},a=office)=>rememberRole({...s,...changes},a,cwd,dir);
 const check=(changes={})=>checkRole(now.tree,now.index,{...observation,...changes},cwd,dir);
 return {file,original,record,save,read,check,origin,office,s,url,now,cwd,dir};
}
test('初回当時の登録先を保持し、着任直後と公開後に同じ担当を復元する',t=>{
 const {file,original,record,save,read,check,origin,office,url}=example(t);
 assert.equal(check().status,'check');
 assert.equal(save().status,'saved');
 const m=statSync(file);
 assert.equal(m.mode&0o777,0o600);
 assert.deepEqual(read(),{status:'role-only',owner:'担当',title:'担当15'});
 assert.deepEqual(check(),{status:'role-only',owner:'担当'});
 assert.equal(save({url:url(15),pending:false,source:origin}).status,'same');
 assert.equal(statSync(file).ino,m.ino);
 assert.equal(read({conversationUrl:url(14)}).status,'check');
 assert.equal(read({conversationUrl:undefined}).status,'candidate');
 assert.equal(readFileSync(original,'utf8'),JSON.stringify(record));
 rmSync(file);assert.equal(read().status,'check');
 assert.equal(save({url:url(15),pending:false,source:origin}).status,'saved');
 assert.equal(JSON.parse(readFileSync(file)).generation,office.version);
});
test('新規・停止・引用・他部署・改変・重複・異なる会話は採用しない',t=>{
 const {file,save,read,check,origin,office,url,record}=example(t);
 assert.equal(save().status,'saved');
 for(const change of [{test:true},{newChat:true},{stopped:true},{quoted:true},{inEnvelope:true},{appointment:true},
  {designatedOwner:'別'},{historyChecked:false},{records:[record,record]},{conversationUrl:url(99)}]){
  assert.equal(read(change).status,'check');assert.equal(check(change).status,'check');
 }
 for(const change of [{who:'他'},{version:19},{ownerId:'別'},{to:url(16)},{operation:'?'}])assert.equal(save({},{...office,...change}).status,'check');
 assert.equal(save({source:{...origin,kind:'scheduled'}}).status,'skipped');
 writeFileSync(file,'{}');
 assert.equal(read().status,'check');assert.equal(save().status,'check');assert.equal(readFileSync(file,'utf8'),'{}');
});
test('新規登録から交代、同時書き込みと古い記録への巻き戻しを防ぐ',t=>{
 const {file,save,read,origin,url}=example(t);
 const start={url:url(14),pending:false,source:{...origin,conversationUrl:url(14)}};
 mkdirSync(file+'.lock');assert.equal(save(start,null).status,'check');rmSync(file+'.lock',{recursive:true});
 assert.equal(save(start,null).status,'saved');
 assert.equal(save().status,'saved');assert.equal(save(start,null).status,'check');
 assert.equal(read().title,'担当15');
});

import {folder,lookup,render,split,rejectConflict,waitingForBoard} from './workspace.mjs';
test('自動生成スレは担当控えの作成・記録・復元に使わない。担当名の一部では判定しない',t=>{
 const {save,read,check,s,now,cwd}=example(t);
 const {tree,index}=now,row=index.departments[0],record=identity(tree,index,row.name,null,cwd);
 assert.equal(save().status,'saved');
 for(const marker of [{kind:'scheduled'},{automatic:true},{generated:true},{taskId:'t',runId:'r'}]){
  assert.equal(save({source:{...s.source,...marker}}).status,'skipped');
  assert.equal(read(marker).status,'check');
  assert.equal(check(marker).status,'check');
  const marked={...index,departments:[{...row,...marker}]};
  assert.throws(()=>identity(tree,marked,row.name,null,cwd));
  assert.equal(recover(tree,marked,[record],cwd).status,'check');
 }
 const taskRegistry={tasks:[{notificationId:row.url.split('/').at(-1)}]};
 assert.equal(recover(tree,{...index,taskRegistry},[record],cwd).status,'check');
 assert.equal(read({conversationUrl:null,taskRegistry}).status,'check');
 assert.equal(save({source:{...s.source,acting:{generated:true}}}).status,'skipped');
 assert.equal(read().status,'role-only');
 assert.equal(identity(tree,index,row.name,'監視タスク確認担当',cwd).owner,row.name);
 const name='利用制限監視室',departments=[{...row,name}],newTree=tree.replace(row.name,name);
 const ordinary={departments,org_directory_sha256:directoryDigest(newTree,departments)};
 assert.equal(identity(newTree,ordinary,name,null,cwd).owner,name);
});
test('監視室の旧照合行は保存し、同じ作業フォルダを使用する正規部署に影響させない',t=>{
 const {cwd,url}=example(t),monitor='システム障害・利用制限監視室';
 const departments=['担当','記録担当'].map((name,i)=>({name,url:url(10+i)}));
 const lines=departments.map(d=>'- ['+d.name+']('+d.url+')\n');
 const urlIdPairs=departments.map(d=>({owner:d.name,url:d.url,registered:d.url,workspace:folder(cwd),event:'e',source:'direct',at:'t'}));
 const before=render(lines.join(''),{departments,urlIdPairs});
 assert.equal(lookup(before,cwd).status,'ambiguous');
 const prior=before.replaceAll('記録担当',monitor).replace(lines[1].replace('記録担当',monitor),'');
 const index={departments:[departments[0],{...departments[1],name:monitor,retirement:{key:'DEV-033/2'}}]};
 const after=render(prior,index);
 const [active,old]=split(after).rows;
 assert.equal(active[0],'現行');
 assert.deepEqual(old,['旧',...split(prior).rows[1].slice(1)]);
 assert.equal(lookup(after,cwd).status,'unique-direct');
 assert.equal(waitingForBoard(after,monitor,index),true);
 assert.throws(()=>rejectConflict(after,{who:'担当',url:url(10),generated:true},cwd));
 assert.throws(()=>rejectConflict(after,{who:'担当',url:url(10),source:{kind:'scheduled'}},cwd));
 const taskRegistry={tasks:[{notificationId:url(15).split('/').at(-1),previousNotificationIds:[url(11).split('/').at(-1)]}]};
 const next={departments,taskRegistry,urlIdPairs};
 assert.equal(lookup(render(before,next),cwd,next).status,'unique-direct');
 assert.equal(split(render(lines.join(''),next)).rows.length,1);
 assert.equal(waitingForBoard(before,'記録担当',next),true);
 const repeated={departments,urlIdPairs:[...urlIdPairs,{...urlIdPairs[1],generated:true}]};
 assert.equal(split(render(lines.join(''),repeated)).rows.length,1);
});
