// DEV-033. Only fingerprints are public. The roster holds the readable copy.
// The connector receives a numeric ID, then the verified owner/name and branch.
const digest='6908e24acb85f4a4a3b5b5b78a5c3d3156ad5f48f72dae4ba933a66d1146da72';
const afterRetirement='43aee5db6eec9b58c876db4ce210ad365bcad46725830027cd66dd636acddf0d';
const identity='4b50d1a37e16fe2c31bb493b63624443254ea968a55147b49be9d4c91bc19551';
const file='Kuranoe-Organization-Repositories-'+digest.slice(0,12)+'.json';
const title='## 担当リポジトリ',end='<!-- /DEV-033 repositories -->';
const need=x=>{if(!x)throw Error('repository directory mismatch')};
const plain=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&!/[\x00-\x1f|<>\[\]\\`]/.test(x);
const exact=(a,b)=>need(JSON.stringify(a)===JSON.stringify(b));
function validate(c,names){
 need(c?.schema===1&&Array.isArray(c.rows)&&c.rows.length&&Array.isArray(c.unresolved));
 exact(c,{schema:1,rows:c.rows,unresolved:c.unresolved});
 const ids=new Map(),repos=new Map(),pairs=new Set(),known=new Set(names);
 for(const row of c.rows){
  const {who,repo,id,branch,visibility,scope}=row;
  exact(row,{who,repo,id,branch,visibility,scope});
  need(plain(who)&&known.has(who)&&plain(scope)&&plain(repo)&&/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repo));
  need(!['.','..'].includes(repo.split('/')[1])&&Number.isSafeInteger(id)&&id>0);
  need(plain(branch)&&/^[a-zA-Z0-9_.\/-]+$/.test(branch)&&!branch.includes('..')&&['private','public'].includes(visibility));
  const k=who+'|'+id,lower=repo.toLowerCase();
  need(!pairs.has(k)&&(!repos.has(lower)||repos.get(lower)===id));
  if(ids.has(id))exact(ids.get(id),[repo,branch,visibility]);
  pairs.add(k);ids.set(id,[repo,branch,visibility]);repos.set(lower,id);
 }
 need(new Set(c.unresolved).size===c.unresolved.length);
 for(const who of c.unresolved)need(plain(who)&&known.has(who)&&!c.rows.some(r=>r.who===who));
 return c;
}
function pinned(c,names,hash,retired=false){
 need(hash(JSON.stringify(c)+'\n')===(retired?afterRetirement:digest));
 return validate(c,names);
}
function block(c){
 const lines=[title,'','担当名はスレ交代後も引き継ぎます。リンク先の閲覧には各リポジトリの権限が必要です。','',
 '| 担当 | 範囲 | GitHub | 固定ID | 既定ブランチ | 公開範囲 |','|---|---|---|---|---|---|'];
 for(const {who,repo,scope,id,branch,visibility} of c.rows)
  lines.push('| '+[who,scope,'['+repo+'](https://github.com/'+repo+')',id,branch,visibility==='private'?'非公開':'公開'].join(' | ')+' |');
 for(const who of c.unresolved)lines.push('| '+who+' | 未確認 | — | — | — | — |');
 return lines.concat(['',end]).join('\n');
}
function section(tree){
 if(!tree.includes(title)&&!tree.includes(end))return null;
 const i=tree.indexOf(title),j=tree.indexOf(end);
 need(i>0&&j>i&&i===tree.lastIndexOf(title)&&j===tree.lastIndexOf(end)&&j<tree.indexOf('\n## 更新履歴\n'));
 return tree.slice(i,j+end.length);
}
function render(tree,c){
 const old=section(tree),anchor='\n## 更新履歴\n';
 need(tree.split(anchor).length===2);
 return old?tree.replace(old,()=>block(c)):tree.replace(anchor,()=>'\n'+block(c)+'\n'+anchor);
}
// Reconstruct and authenticate every displayed cell, including the URL. A
// malformed or conflicting live section cannot fall back to a different file.
function decode(text){
 const rows=[],unresolved=[];
 for(const line of text.split('\n').slice(6,-2)){
  const [who,scope,link,id,branch,v]=line.slice(2,-2).split(' | ');
  if(link==='—')unresolved.push(who);
  else rows.push({who,repo:link.split(']')[0].slice(1),id:Number(id),branch,visibility:v==='公開'?'public':'private',scope});
 }
 const c={schema:1,rows,unresolved};
 need(block(c)===text);
 return c;
}
function select(tree,names,who,hash,read,board=false){
 try{
  const part=section(tree),retired=tree.includes('ThreadDeck（廃止・2026年12月15日）');
  let c,source;
  if(part){
   c=pinned(decode(part),names,hash,retired);source='organization';
  }else{
   need(!retired);
   if(read===undefined)return {needCatalog:file};
   const {id,raw}=read();
   need(hash(id)===identity&&hash(raw)===digest);
   c=pinned(JSON.parse(raw),names,hash);source='supplement';
  }
  need(names.includes(who));
  if(board){need(who==='取締役会');return {source,catalog:c,digest:retired?afterRetirement:digest}}
  if(who==='ThreadDeck'||who==='システム障害・利用制限監視室')return {source,rows:[],status:'retired'};
  const rows=c.rows.filter(r=>r.who===who);
  return {source,rows,status:rows.length?'pending':c.unresolved.includes(who)?'unconfirmed':'unregistered'};
 }catch{return {status:'directory_unverified',rows:[]}}
}
function unpack(r){
 const body=r?.structuredContent?.structuredContent??r?.structuredContent??JSON.parse(r.content[0].text);
 for(const v of [r,r.structuredContent,body])if(v)need(!v.isError&&!v.error&&v.ok!==false&&v.success!==false);
 return body;
}
async function check(tools,selection){
 const {rows,source,status}=selection;
 if(status!=='pending'||!rows?.length)return {status:status||'directory_unverified',source,items:[]};
 const items=[];
 for(const row of rows){
  const {repo,id,branch,visibility}=row,[owner,repo_name]=repo.split('/');
  const item={...row,url:'https://github.com/'+repo,status:'unavailable'};
  items.push(item);
  try{
   const r=unpack(await tools.mcp__codex_apps__github_get_repo({repository_id:id}));
   if(String(r.id)!==String(id)||r.owner?.login!==owner||r.repository_full_name!==repo||r.default_branch!==branch||r.visibility!==visibility){
    item.status='mismatch';continue;
   }
   if(r.archived!==false||r.permissions?.pull!==true){item.status='restricted';continue}
   const branchResult=unpack(await tools.mcp__codex_apps__github_search_branches({owner,repo_name,query:branch,page_size:100}));
   if(branchResult.branches?.some(b=>b.branch===branch)){
    item.status='verified';item.pushPermission=r.permissions.push===true;
   }else item.status='branch_unverified';
  }catch{ /* Never echo a provider error, token or alternate location. */ }
 }
 return {status:items.every(r=>r.status==='verified')?'verified':'unverified',source,items};
}
module.exports={file,digest,validate,pinned,block,section,render,decode,select,check};
