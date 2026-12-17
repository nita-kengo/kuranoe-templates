import test from 'node:test';
import assert from 'node:assert/strict';
import {filename,hash} from './work-ledger.mjs';
import {directoryDigest} from './workspace.mjs';
import {identify,lookup,prepareLink,verifySuccession} from './handover-link.mjs';
import {attest,boardWorker} from './handover-auto.mjs';

const project='g-p-'+'a'.repeat(32),owner='WalkHeading',ownerId='sample';
const url=n=>'https://chatgpt.com/c/00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const row=(name,n)=>({name,href:url(n).replace('/c/','/g/'+project+'/c/')});
function fixture(){
 const previous='試験1',successor='試験2',from=url(1);
 const departments=[{name:owner,file:filename(owner),url:from,library_file_id:ownerId}];
 const tree='- ['+owner+']('+from+')\n';
 const index={mode:'direct',cutover:{at:'t'},org_sha256:hash(tree),
  org_directory_sha256:directoryDigest(tree,departments),departments};
 const observation={project,prior:[],complete:true,rows:[row(previous,1),row(successor,2)],
  opened:{...row(successor,2),userMatched:true}};
 const input={mode:'start',owner,ownerId,who:owner,from,project,previous,successor,
  confirmedTitle:successor,number:1,prior:[],observation};
 const source={kind:'manual',designatedOwner:owner,conversationUrl:url(2),succession:input};
 const binding={who:owner,url:from,ownerId,source};
 return {tree,index,input,observation,binding};
}
test('自動生成の後継候補では仮の交代届も発行せず、無関係な自動実行は通常交代を妨げない',()=>{
 const {tree,index,input,observation,binding}=fixture();
 observation.rows.push({...row('別スレ',3),automatic:true});
 assert.equal(prepareLink(index,tree,input).status,'matched');
 assert.equal(verifySuccession(index,tree,binding).url,url(2));
 for(const choose of [o=>o,o=>o.rows[1],o=>o.opened]){
  const {input,observation,binding}=fixture();
  choose(observation).automatic=true;
  assert.equal(identify(input,index,tree).reason,'auxiliary');
  assert.deepEqual(prepareLink(index,tree,input),{status:'pending',reason:'auxiliary',request:null,url:null});
  assert.throws(()=>verifySuccession(index,tree,binding));
 }
 const taskRegistry={tasks:[{notificationId:url(4).split('/').at(-1),previousNotificationIds:[url(2).split('/').at(-1)]}]};
 assert.equal(prepareLink({...index,taskRegistry},tree,input).reason,'auxiliary');
 assert.throws(()=>verifySuccession(index,tree,{...binding,source:{...binding.source,automatic:true}}),/auxiliary/);
 assert.throws(()=>prepareLink(index,tree,{...input,origin:{kind:'scheduled'}}),/auxiliary/);
});
test('通知スレは候補の画面を開かず、開いた後に判明した場合も通常の交代処理から外す',async()=>{
 const {tree,index,input,observation}=fixture();
 delete input.observation;
 let attempts=0;
 const browser={list:async()=>observation,open:async()=>{attempts++;return observation.opened}};
 observation.rows[1].generated=true;
 assert.equal((await lookup(index,tree,input,browser)).reason,'auxiliary');
 assert.equal(attempts,0);
 delete observation.rows[1].generated;
 observation.opened.generated=true;
 assert.equal((await lookup(index,tree,input,browser)).reason,'auxiliary');
 assert.equal(attempts,1);
});
test('自動生成スレの観測を署名せず、取締役会の代理処理に使わない',()=>{
 const {index,tree,input}=fixture();
 assert.throws(()=>attest({who:owner},index,tree,{...input,automatic:true},{key:'DEV-033/1'}),/auxiliary/);
 const binding={who:'取締役会',ownerId:'board',pins:{idx:'ix',org:'tree'},origin:{kind:'scheduled'}};
 assert.throws(()=>boardWorker({binding}),/auxiliary/);
});
