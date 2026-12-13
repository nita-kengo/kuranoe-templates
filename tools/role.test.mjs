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
