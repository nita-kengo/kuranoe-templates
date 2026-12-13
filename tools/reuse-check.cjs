// Read-only comparison of two independently verified host observations.
// No envelope, file path or workflow output authorizes a build or a delivery.
'use strict';
const {createHash}=require('node:crypto');
const dependencies={
 build:['source','workflow','toolchain','dependencies','variant','tests','signing','run','attempt'],
 device:['request','run','attempt','app','device','scenario','result','delivery'],
 artifact:['app','version','variant','content','signing','approval','recipient','delivery'],
 brand:['brand','rules','script','targetFiles'],
 review:['scope','specs','markers'],
 reference:['document','parser','scope']
};
const hex=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const keys=(x,list)=>x&&typeof x==='object'&&!Array.isArray(x)&&
 Object.keys(x).length===list.length&&list.every(k=>Object.hasOwn(x,k));
function fingerprint(x){
 if(!Object.hasOwn(dependencies,x?.kind))return;
 const fields=dependencies[x.kind];
 if(!keys(x,['kind','owner','target','authority','environment','policy','inputs','output'])||
    !keys(x.inputs,fields))return;
 const values=[x.owner,x.target,x.authority,x.environment,x.policy,x.output,...fields.map(k=>x.inputs[k])];
 if(!values.every(hex))return;
 return createHash('sha256').update(JSON.stringify([x.kind,...values])).digest('hex');
}
function compare(previous,current,now=Date.now()){
 const blocked={status:'unconfirmed',reuse:false};
 if(!Number.isSafeInteger(now)||now<=0)return blocked;
 const fields=['scope','observed','until','verified','success','pending','uncertain','retry','due','conflict'];
 for(const x of [previous,current]){
  if(!keys(x,fields)||x.verified!==true||!fingerprint(x.scope)||!Number.isSafeInteger(x.observed)||
    !Number.isSafeInteger(x.until)||x.observed<=0||x.observed>now||x.until<=x.observed||
    ['success','pending','uncertain','retry','due','conflict'].some(k=>typeof x[k]!=='boolean'))return blocked;
  if(x.uncertain||x.conflict||x.pending)return {status:'reconcile',reuse:false};
  if(!x.success||x.retry||x.due||x.until<=now)return {status:'recheck',reuse:false};
 }
 // Require a fresh re-read of both dependencies and existing result.
 if(current.observed<previous.observed||now-current.observed>=60000)return blocked;
 if(previous.until!==current.until||fingerprint(previous.scope)!==fingerprint(current.scope))
  return {status:'changed',reuse:false};
 return {status:'same',reuse:true};
}
module.exports={compare,dependencies};
if(require.main===module){
 try{
  const {previous,current}=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
  const r=compare(previous,current);console.log(JSON.stringify(r));
  if(!r.reuse)process.exitCode=2;
 }catch{console.log('{"status":"unconfirmed","reuse":false}');process.exitCode=2}
}
