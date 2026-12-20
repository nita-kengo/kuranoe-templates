'use strict';
// The immutable deny list contains fingerprints only. It never grants an
// appointment or a posting right. A verified run takes priority over titles.
const retiredMonitor='システム障害・利用制限監視室';
const known=new Set([
 "2c691452a890bb48c5a307b1e597cd94096413bc5576a35a7ad4201f30b61b3f",
 "93de8fc74ef76da8a9ae64dcda653555dd60f88d151b10b37f2e6bd0b8895413",
 "a765a3d962409b45b6bafa569308cb230ce4c270dc50c3deb94108fca298bd5b",
 "0d2ef6d0f2bfbb2e199c4878544710e043d43b83e57e96c7c924e9b429c40477",
 "b84909a55f7b681da1a16a8441094e58c19c585ca715d4d174ff545240c1564a",
 "832f09878ed30e3515379997491e23c32cde9d74b44c5f25828a29e257405e0f",
 "fcfe2034d1f544646716dd8cd1f9ca4455efffb05da49bf8a8ebadde2cccca2a",
 "d7139f0d944d2c47f3bb5cd1cdd53efe53c93df7e5f46464656482726617d4c3",
 "ae3bd88691e826d7a27fbf77f4ab65f1a3f0295c09cc505a92c545e35f7b640f",
 "c5502b16bebb6bc350ee3cc710f8ce4c6bf047a1b7ad29824f0ccc6c0c85cd8b"
]);
// The browser host has no Node crypto. This fallback can only deny.
const fingerprint=s=>{let a=2166136261,b=0x9e3779b9;for(const c of s){a=Math.imul(a^c.charCodeAt(0),16777619);b=Math.imul(b^c.charCodeAt(0),0x85ebca6b)}return (a>>>0).toString(16)+'-'+(b>>>0).toString(16)};
const excluded=new Set(["2bae7c54-663bc008","f4a5ce3d-749963d9","9527d68a-9540b0e","334f51b9-3afdd5d5","c8d87f42-1f12fd6","be5a7768-3944d03c","5d4f7efe-b7a22c8a","74f72ea-e50cd1fe","6338424b-158d2e17","7237e6a9-3f8cd9b5"]);
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const direct=/^https:\/\/chatgpt\.com\/c\/([a-f0-9-]{36})$/;
const conversation=v=>typeof v==='string'?(v.match(/(?:^|\/c\/)([a-f0-9-]{36})(?:[/?#]|$)/i)?.[1]||'').toLowerCase():'';
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const nonempty=x=>typeof x==='string'&&x.length>0&&x.length<=256&&x.trim()===x&&!/[\x00-\x1f]/u.test(x);
const need=v=>{if(!v)throw Error('task origin or current owner unverified')};
// Explicitly approved manual operation desks are not task executions.
const manualOperationNames=new Set(['◎【研究部会】段階的推論エンジン運用1']);
function isManualOperation(name,metadata){
 return manualOperationNames.has(name)||metadata?.kind==='manual-operation';
}
function isAuxiliary(name,url,metadata,registry){
 if(name&&typeof name==='object'){metadata=name;url=name.url;name=name.name}
 const m=metadata||{};
 if(isManualOperation(name,m)||name===retiredMonitor||m.automatic===true||m.generated===true||m.kind==='scheduled'||
    m.kind==='automatic'||m.kind==='generated'||m.auxiliary===true||m.automation===true||
    m.generatedByTask===true||m.origin?.kind==='scheduled'||m.threadMode==='generated'||
    (m.taskId&&m.runId)||m.taskOrigin?.taskId)return true;
 const ids=[url,m.url,m.conversationUrl,m.conversationId,m.conversation_id].map(conversation).filter(Boolean);
 const list=registry?.tasks??m.taskRegistry?.tasks;
 for(const id of ids){
  if(typeof require==='function'?known.has(sha(id)):excluded.has(fingerprint(id)))return true;
  if(Array.isArray(list)&&list.some(x=>[x.notificationId,...(x.previousNotificationIds||[])].some(c=>conversation(c)===id)))return true;
 }
 return false;
}
function active(index,tree,name,id){
 need(index?.mode==='direct'&&index.cutover?.at&&!index.operation&&Array.isArray(index.departments));
 need(typeof tree==='string'&&index.org_sha256===sha(tree));
 const rows=index.departments.filter(d=>d.name===name||d.library_file_id===id);
 need(rows.length===1);
 const d=rows[0];
 need(nonempty(id)&&nonempty(name)&&d.name===name&&d.library_file_id===id&&!d.retirement&&!d.frozen&&!d.handoverPending);
 const match=direct.exec(d.url);
 need(match&&uuid.test(match[1])&&!isAuxiliary(d.name,d.url,d,index.taskRegistry));
 need(index.departments.filter(x=>conversation(x.url)===match[1]).length===1);
 const live=tree.split(/^## (?:更新履歴|変更履歴|履歴)\s*$/m)[0];
 const links=Array.from(live.matchAll(/^\s*-\s+\[([^\]\n]+)\]\((https:\/\/chatgpt\.com\/[^)\s]+)\)/gm));
 const hits=links.filter(x=>x[2]===d.url);
 need(hits.length===1);
 const label=hits[0][1];
 // An alias is acceptable only if the canonical pair is covered by the
 // directory digest. Never guess the owner from a title substring.
 if(label!==name){
  const base=tree.split(/^## 作業フォルダ照合（DEV-049）/m)[0];
  const pairs=index.departments.map(x=>x.retirement?[x.name,x.url,x.retirement]:x.handoverPending?[x.name,x.url,x.handoverPending.key,x.handoverPending.template]:[x.name,x.url]).sort(([a],[b])=>a<b?-1:a>b?1:0);
  need(index.org_directory_sha256===sha(JSON.stringify([base.trimEnd(),pairs])));
 }
 return d;
}
function validate(registry){
 need(registry?.schema===1&&Array.isArray(registry.tasks));
 const ids=new Set(),conversations=new Map();
 for(const t of registry.tasks){
  need(nonempty(t.taskId)&&!ids.has(t.taskId)&&nonempty(t.owner)&&nonempty(t.ownerId)&&uuid.test(t.notificationId)&&!isAuxiliary(t.owner));
  need(t.previousNotificationIds===undefined||Array.isArray(t.previousNotificationIds)&&t.previousNotificationIds.every(i=>uuid.test(i)));
  for(const id of [t.notificationId,...(t.previousNotificationIds||[])]){
   need(!conversations.has(id.toLowerCase())||conversations.get(id.toLowerCase())===t.taskId);
   conversations.set(id.toLowerCase(),t.taskId);
  }
  ids.add(t.taskId);
 }
 return registry;
}
// Only the host's task registration handler supplies 'registration'. No
// notification, inbox item, job text or browser result can set a parent.
function register({index,tree,registration}){
 const {taskId,owner,ownerId,notificationId}=registration;
 const reg=structuredClone(validate(index.taskRegistry??{schema:1,tasks:[]}));
 const d=active(index,tree,owner,ownerId);
 need(uuid.test(notificationId)&&notificationId===notificationId.toLowerCase());
 need(!index.departments.some(x=>!x.retirement&&conversation(x.url)===notificationId&&x.name!==retiredMonitor));
 const prior=reg.tasks.find(t=>t.taskId===taskId);
 if(prior){
  need(prior.owner===owner&&prior.ownerId===ownerId);
  if(prior.notificationId!==notificationId){
   prior.previousNotificationIds=[...new Set([...(prior.previousNotificationIds||[]),prior.notificationId])];
   prior.previousNotificationIds=prior.previousNotificationIds.filter(id=>id!==notificationId);
   prior.notificationId=notificationId;
  }
 }else reg.tasks.push({taskId,owner:d.name,ownerId,notificationId});
 return validate(reg);
}
function resolveParent({origin,index,tree}){
 const {plan:p,run:r}=origin||{};
 need(origin?.kind==='scheduled'&&!origin.revoked&&!origin.stopped&&!origin.acting&&!origin.succession&&!origin.appointment);
 need(p&&r&&nonempty(r.runId)&&p.taskId===r.taskId);
 const t=validate(index.taskRegistry).tasks.find(x=>x.taskId===p.taskId);
 need(t&&!t.disabled&&t.owner===p.owner&&t.ownerId===p.ownerId&&(!r.owner||r.owner===t.owner));
 need(!p.notificationId||p.notificationId===t.notificationId);
 need((!r.ownerId||r.ownerId===t.ownerId)&&(!r.notificationId||r.notificationId===t.notificationId));
 need(!r.stopped&&!r.revoked&&!p.disabled&&!p.revoked);
 const d=active(index,tree,t.owner,t.ownerId);
 const url=r.conversationUrl;
 need(direct.test(url)&&uuid.test(conversation(url))&&!index.departments.some(x=>!x.retirement&&conversation(x.url)===conversation(url)&&x.name!==retiredMonitor));
 need(!index.taskRegistry.tasks.some(x=>x.taskId!==r.taskId&&[x.notificationId,...(x.previousNotificationIds||[])].includes(conversation(url))));
 return {who:t.owner,url:d.url,ownerId:t.ownerId,taskId:t.taskId,runId:r.runId};
}
// A trusted host passes the platform's readback of the saved automation.
// Use this both on creation and when the platform rotates a notification ID.
function capture({index,tree,owner,ownerId,automation,taskId}){
 need(automation?.id===taskId&&automation.is_enabled===true&&nonempty(automation.conversation_id));
 return register({index,tree,registration:{taskId,owner,ownerId,notificationId:automation.conversation_id}});
}
module.exports={isAuxiliary,isManualOperation,register,capture,resolveParent,validate};
if(typeof require==='function'&&require.main===module){
 const {action,...data}=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
 need(action==='capture'||action==='resolveParent');
 console.log(JSON.stringify(module.exports[action](data)));
}
