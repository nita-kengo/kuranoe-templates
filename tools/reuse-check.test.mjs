import assert from 'node:assert/strict';
import test from 'node:test';
import evidence from './reuse-check.cjs';
const {dependencies,compare}=evidence;
const now=1000000,one='1'.repeat(64),two='2'.repeat(64);
for(const [kind,fields] of Object.entries(dependencies))test('便49 成功の再確認、依存先単位の変更と停止条件 '+kind,()=>{
 const scope={kind,owner:one,target:one,authority:one,environment:one,policy:one,
  inputs:Object.fromEntries(fields.map(k=>[k,one])),output:one};
 const old={scope,observed:1,until:now+1000,verified:true,success:true,pending:false,uncertain:false,retry:false,due:false,conflict:false};
 const current={...old,observed:now};
 const gate=(a,b)=>compare(a,b,now).reuse;
 assert(gate(old,current));assert(!gate(null,current));assert(!gate(old,null));
 for(const prop of ['success','verified','pending','uncertain','retry','due','conflict']){
  for(const x of [undefined,!current[prop]]){
   assert(!gate(old,{...current,[prop]:x}));assert(!gate({...old,[prop]:x},current));
  }
 }
 for(const k of ['owner','target','authority','environment','policy','output','unexpected'])
  assert(!gate(old,{...current,scope:{...scope,[k]:two}}));
 for(const k of fields)for(const v of [two,'',null,undefined]){
  const inputs={...scope.inputs,[k]:v};assert(!gate(old,{...current,scope:{...scope,inputs}}));
 }
 for(const x of [{until:now},{until:now+1},{observed:now-60000},{observed:now+1}])assert(!gate(old,{...current,...x}));
 assert(!gate({...old,until:now},current));
});
