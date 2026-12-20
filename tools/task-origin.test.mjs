import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import source from './task-origin.cjs';
import {currentRows} from './workspace.mjs';
const id=n=>'aaaaaaaa-1111-2222-3333-'+String(n).padStart(12,'0');
const url=n=>'https://chatgpt.com/c/'+id(n);
function fixture(){
 const tree='- [試験室]('+url(1)+')\n',owner='試験室',ownerId='ledger-test',taskId='task-test';
 const index={mode:'direct',cutover:{at:1},org_sha256:createHash('sha256').update(tree).digest('hex'),
  departments:[{name:owner,library_file_id:ownerId,url:url(1)}]};
 const data={index,tree,owner,ownerId,taskId,automation:{id:taskId,is_enabled:true,conversation_id:id(2)}};
 index.taskRegistry=source.capture(data);
 const origin={kind:'scheduled',plan:index.taskRegistry.tasks[0],run:{taskId,runId:'run-1',conversationUrl:url(2)}};
 return {data,origin,index,tree};
}
test('登録の作成・再生成時に親を保持し、旧通知先も部署扱いしない',()=>{
 const x=fixture(),a=x.data.automation;
 a.conversation_id=id(3);
 x.index.taskRegistry=source.capture(x.data);
 assert.equal(x.index.taskRegistry.tasks.length,1);
 for(const n of [2,3])assert.ok(source.isAuxiliary('',url(n),{},x.index.taskRegistry));
 assert.throws(()=>source.resolveParent(x));
 x.origin.plan=x.index.taskRegistry.tasks[0];
 x.origin.run.conversationUrl=url(4); // 実行元は通知の表示先と別。
 assert.equal(source.resolveParent(x).url,url(1));
 assert.equal(source.isAuxiliary('試験室',url(1),{},x.index.taskRegistry),false);
 assert.equal(source.isAuxiliary('監視を検討する',url(4)),false);
});
test('再利用された通知先、別の親、無効タスク、正規の会話を登録しない',()=>{
 for(const mutate of [x=>x.data.automation.is_enabled=false,x=>x.data.automation.id='other',
  x=>x.data.automation.conversation_id=id(1),x=>x.data.ownerId='other',
  x=>x.data.taskId=x.data.automation.id='other',x=>x.index.operation={key:'busy'}]){
  const x=fixture();mutate(x);assert.throws(()=>source.capture(x.data));
 }
});
test('実行元と予約・正本の照合不成立時には宛先を一切返さない',()=>{
 for(const mutate of [x=>x.origin.kind='manual',x=>x.origin.run.ownerId='other',x=>x.origin.run.taskId='other',
  x=>delete x.origin.run.runId,x=>x.origin.run.stopped=true,x=>x.origin.run.conversationUrl=url(1),
  x=>x.index.departments[0].frozen=true,x=>x.tree+=' drift',x=>x.index.taskRegistry.tasks=[]]){
  const x=fixture();mutate(x);assert.throws(()=>source.resolveParent(x));
 }
});

test('手動付属運用は独立登録と巡回を拒み、タスク権限を付与しない',()=>{
 const name='◎【研究部会】段階的推論エンジン運用1';
 const x=fixture();
 assert.equal(source.isManualOperation(name),true);
 assert.equal(source.isAuxiliary(name,url(7)),true);
 assert.equal(source.isAuxiliary('任意の付属運用',url(8),{kind:'manual-operation'}),true);
 assert.equal(source.isAuxiliary('段階的推論エンジン開発2',url(9)),false);
 assert.equal(source.isManualOperation('試験室',{kind:'scheduled'}),false);
 assert.deepEqual(currentRows(x.tree+'  - 付属運用（独立部署外）：['+name+']('+url(7)+')\n'),[[x.data.owner,url(1)]]);
 x.origin.kind='manual-operation';
 assert.throws(()=>source.resolveParent(x));
});
