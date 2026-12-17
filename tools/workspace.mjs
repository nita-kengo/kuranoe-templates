import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {aliases} from './thread-inbox.mjs';
import taskOrigin from './task-origin.cjs';
const {isAuxiliary}=taskOrigin;
const digest=s=>createHash('sha256').update(s).digest('hex');
const marker='## 作業フォルダ照合（DEV-049）';
const intro=marker+'\n\n先頭から、状態、当時の担当名、会話ID、作業フォルダの照合値、確認方法、初回記録、引継ぎ先の内部名。未登録は省略。同じ会話の複数値は併存。旧記録は引継ぎ用。\n\n~~~jsonl\n';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const valid=k=>typeof k==='string'&&/^[0-9a-f]{64}$/.test(k);
const cid=url=>url?.match(/^https:\/\/chatgpt\.com\/(?:g\/g-[^/]+\/)?c\/([a-f0-9-]+)$/)?.[1];
const url=id=>'https://chatgpt.com/c/'+id;
export function folder(cwd=process.cwd()){
 const id=/^\/workspace\/scratch\/([a-z0-9_-]+)(?:\/|$)/i.exec(cwd)?.[1];
 return id?digest('kuranoe-workspace-v1:'+id):null;
}
export function split(tree){
 const [base,tail,...extra]=tree.split(intro);
 assert(!extra.length&&!base.includes(marker),'invalid directory');
 if(tail===undefined)return {base,rows:[]};
 const lines=tail.trimEnd().split('\n');
 assert.equal(lines.pop(),'~~~');
 const rows=lines.filter(Boolean).map(s=>JSON.parse(s));
 for(const r of rows)assert(Array.isArray(r)&&r.length===7&&['現行','旧','保留'].includes(r[0])&&r[1]&&uuid.test(r[2])&&valid(r[3])&&['registry','direct'].includes(r[4])&&r[5]&&r[6]);
 return {base,rows};
}
// Only roster entries can identify a current conversation. Never parse a
// past declaration as proof that a later cutover has or has not happened.
const roster=t=>t.split(/^## +(?:更新履歴|変更履歴|履歴)\s*$/m,1)[0];
const links=t=>Array.from(roster(t).matchAll(/^\s*-\s+\[([^\]\n]+)\]\((https:\/\/chatgpt\.com\/[^)\s]+)\)/gm),m=>[m[1],cid(m[2])]);
// Keep the entire roster and its approved name/URL binding, excluding ONLY
// the validated DEV-049 appendix. Whitespace at EOF is normalized by render().
export function directoryDigest(tree,departments){
 const {base}=split(tree);
 const pairs=departments.map(d=>d.retirement?[d.name,d.url,d.retirement]:d.handoverPending?[d.name,d.url,d.handoverPending.key,d.handoverPending.template]:[d.name,d.url]).sort(([a],[b])=>a<b?-1:a>b?1:0);
 return digest(JSON.stringify([base.trimEnd(),pairs]));
}
export function sameDirectory(index,tree){
 try{
  return !!tree && valid(index.org_directory_sha256) &&
   directoryDigest(tree,index.departments)===index.org_directory_sha256;
 }catch{return false}
}
// Prior to structured pending markers, two retired conversation IDs still
// appeared as live URLs. Deny those IDs alone, independent of owner or wording.
const retired=new Set([
 'b553008bb586c543b2686708d820d23392eacce867d9b38e7ccfa85d68283386',
 '0e6a3694713613a1120f68a870679230c36d93498ed45d03af990686e94f4967'
]);
export const retiredUrl=u=>retired.has(digest(cid(u)??''))||isAuxiliary(null,u);
const norm=s=>s.normalize('NFKC').replace(/^[★●◎■]/,'').replace(/\s/g,'').toLowerCase();
const labels=new Map();
for(const [name,list] of Object.entries(aliases))for(const label of [name,...list]){
 const key=norm(label);
 labels.set(key,labels.has(key)&&labels.get(key)!==name?null:name);
}
const canonicalLabel=label=>{
 const key=norm(label.split('（')[0]);
 return labels.has(key)?labels.get(key):label;
};
export function currentRows(tree){
 const base=roster(split(tree).base);
 const rows=links(base).map(([label,id])=>[canonicalLabel(label),uuid.test(id)?url(id):null]);
 for(const [,name] of base.matchAll(/^\s*-\s+([^\n]+?)（後継URL確認中）/gm))rows.push([name,null]);
 return rows;
}
export function waitingForBoard(tree,owner,index,rows=currentRows(tree)){
 const found=rows.filter(([name])=>name===owner);
 if(found.length!==1)return true;
 const u=found[0][1];
 if(!u||retiredUrl(u)||isAuxiliary(owner,u)||rows.filter(r=>r[1]===u).length!==1)return true;
 if(!index)return false;
 const hits=index.departments.filter(d=>d.name===owner||d.url===u);
 return hits.length!==1||hits[0].name!==owner||hits[0].url!==u||!!hits[0].handoverPending||
  !!hits[0].retirement||isAuxiliary(owner,u,hits[0],index.taskRegistry);
}
const confirmedPair=r=>r.event&&r.at&&valid(r.workspace)&&['direct','registry'].includes(r.source)&&cid(r.url)&&r.url===r.registered;
// Keep historical evidence, but neither infer nor veto another owner's
// appointment from a generated thread that happened to use this workspace.
function generatedIds(rows,index){
 const registry=index?.taskRegistry,ids=new Set();
 for(const r of rows)if(isAuxiliary(r[1],url(r[2]),null,registry)||isAuxiliary(r[6]))ids.add(r[2]);
 for(const d of index?.departments??[])if(isAuxiliary(d.name,d.url,d,registry))ids.add(cid(d.url));
 for(const r of index?.urlIdPairs??[]){
  if(confirmedPair(r)&&isAuxiliary(r.owner,r.url,r,registry))ids.add(cid(r.url));
 }
 return ids;
}
export function lookup(tree,cwd=process.cwd(),index){
 const key=folder(cwd);
 if(!key)return {status:'id-unavailable'};
 const {rows:history,base}=split(tree),items=links(base);
 const generated=generatedIds(history,index),rows=history.filter(r=>!generated.has(r[2]));
 const hits=rows.filter(r=>r[3]===key);
 if(!hits.length)return {status:'not-observed'};
 if(hits.length!==1||hits[0][0]==='保留')return {status:'ambiguous'};
 const [state,owner,id,,source,,successor]=hits[0];
 if(state==='現行'&&!items.some(x=>x[1]===id)&&!currentRows(base).some(([name,u])=>name===successor&&!u))return {status:'ambiguous'};
 if(waitingForBoard(tree,successor))return {status:'history-only',owner,successor,current:null};
 const matches=items.filter(x=>x[1]===id);
 if(state==='旧'){
  const next=[...new Set(rows.filter(r=>r[0]==='現行'&&r[6]===successor&&items.filter(x=>x[1]===r[2]&&canonicalLabel(x[0])===successor).length===1).map(r=>r[2]))];
  return {status:'history-only',owner,former:url(id),successor,current:next.length===1?url(next[0]):null};
 }
 if(matches.length!==1||canonicalLabel(matches[0][0])!==successor||rows.some(r=>r[0]==='現行'&&((r[2]===id)!==(r[6]===successor))))return {status:'ambiguous'};
 return {status:'unique-'+source,owner:successor,title:matches[0][0],url:url(id)};
}
// Negative evidence only. A matching or unknown folder never grants access.
export function rejectConflict(tree,binding,cwd=process.cwd(),index){
 const {who,url,source,origin}=binding,registry=index?.taskRegistry??binding.taskRegistry;
 assert(!isAuxiliary(who,url,binding,registry)&&
  ![source,origin].some(x=>x&&isAuxiliary(who,x.conversationUrl,x,registry)),'auxiliary conversation');
 const hit=lookup(tree,cwd,index);
 if(hit.status==='unique-direct'||hit.status==='unique-registry')
  assert(hit.owner===who&&hit.url===url,'workspace conflicts with conversation');
}
export function render(tree,index){
 assert(!index.operation,'unconfirmed');
 const {base,rows}=split(tree),items=links(base),deps=index.departments.filter(d=>!d.handoverPending&&!d.retirement);
 const generated=generatedIds(rows,index);
 assert.equal(items.length,deps.length);
 for(const d of deps)assert(cid(d.url)&&items.filter(x=>x[1]===cid(d.url)).length===1);
 for(const r of index.urlIdPairs||[]){
  if(!confirmedPair(r)||generated.has(cid(r.url)))continue;
  const id=cid(r.url),prev=rows.find(x=>x[1]===r.owner&&x[2]===id&&x[3]===r.workspace);
  if(prev){if(r.source==='direct')prev[4]='direct';continue}
  rows.push(['現行',r.owner,id,r.workspace,r.source,r.at,r.owner]);
 }
 for(const r of rows){
  if(generated.has(r[2])){r[0]='旧';continue}
  if(r[1]==='ThreadDeck'&&index.departments.some(d=>d.name===r[1]&&d.retirement)){
   r[0]='旧';r[6]='終了';continue;
  }
  const current=deps.find(d=>d.name===r[6]);
  if(r[0]==='旧')continue;
  if(!items.some(x=>x[1]===r[2]))r[0]='旧';
  else if(!current||cid(current.url)!==r[2]||rows.some(x=>x!==r&&x[3]===r[3]&&x[2]!==r[2]&&!generated.has(x[2])))r[0]='保留';
  else r[0]='現行';
 }
 return base.trimEnd()+'\n\n'+intro+rows.map(r=>JSON.stringify(r)).join('\n')+'\n~~~\n';
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [cmd,path,index,out]=process.argv.slice(2),tree=readFileSync(path,'utf8');
 if(cmd==='lookup')console.log(JSON.stringify(lookup(tree)));
 else if(cmd==='render')writeFileSync(out,render(tree,JSON.parse(readFileSync(index,'utf8'))),{flag:'wx'});
 else throw Error('lookup | render');
}
