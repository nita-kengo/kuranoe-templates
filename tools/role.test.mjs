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
