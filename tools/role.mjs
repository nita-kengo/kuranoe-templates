import {folder,lookup,sameDirectory} from './workspace.mjs';
import taskOrigin from './task-origin.cjs';
import {readFileSync,writeFileSync,existsSync,lstatSync,mkdirSync,rmdirSync,renameSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const sha=x=>createHash('sha256').update(x).digest('hex');
const valid=s=>typeof s==='string'&&s.length>0&&s===s.trim()&&!/[\p{C}\p{Zl}\p{Zp}`]/u.test(s);
// A small local projection of the verified office. It never supplies an
// origin, binding, grant or inbox cursor. The original declaration is immutable.
const conversation=x=>typeof x==='string'&&/^https:\/\/chatgpt\.com\/c\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const unknown=()=>({status:'check'});
const {isAuxiliary}=taskOrigin;
const taskObservation=(o,registry=o.taskRegistry)=>isAuxiliary(o.designatedOwner,o.conversationUrl,o,registry)||
 [o.origin,o.acting,o.succession].some(x=>x&&isAuxiliary(o.designatedOwner,x.conversationUrl,x,registry));
const sealed=data=>({...data,digest:sha(JSON.stringify(data))});
function checkedFile(path){
 const stat=lstatSync(path);
 assert(stat.isFile()&&stat.size>0&&stat.size<=8192);
 const {digest,...data}=JSON.parse(readFileSync(path,'utf8'));
 assert.equal(sealed(data).digest,digest);
 return {...data,digest};
}
function paths(cwd,dir){
 const key=folder(cwd);
 assert(key);
 const root=dir??cwd.match(/^\/workspace\/scratch\/[a-z0-9_-]+/i)[0];
 return {key,file:resolve(root,'Kuranoe-Current-Role-'+key+'.json'),
  original:resolve(root,'Kuranoe-Role-'+key+'.json')};
}
function local(file,key,registry){
 const r=checkedFile(file);
 assert(r.schema===2&&r.workspace===key&&valid(r.owner)&&valid(r.ledger)&&conversation(r.url));
 assert(r.title===null||valid(r.title));
 assert(Number.isSafeInteger(r.generation)&&r.generation>=0);
 assert(r.generation?hex(r.operation)&&conversation(r.from)&&r.from!==r.url:r.operation===null&&r.from===null);
 assert(!isAuxiliary(r.owner,r.url,r,registry)&&!(r.from&&isAuxiliary(r.owner,r.from,null,registry)));
 return r;
}
function optional(path,load){
 try{return load(path)}catch(e){if(e.code==='ENOENT')return null;throw e}
}
function matches(initial,r){
 const {digest,...data}=initial;
 return initial.schema===1&&!isAuxiliary(initial.owner,initial.registrationAtStart,initial)&&
  digest===sealed(data).digest&&initial.workspace===r.workspace&&
  initial.owner===r.owner&&initial.ledger===r.ledger&&
  (initial.registrationAtStart===r.url||initial.registrationAtStart===r.from);
}
// No URL is returned. A caller must independently identify the actual chat.
// Without that evidence an existing thread can only get a candidate.
export function currentRole(o={},cwd=process.cwd(),dir){
 try{
  if(o.newChat||o.appointment||o.stopped||o.quoted||o.inEnvelope||o.test||o.historyChecked!==true||taskObservation(o))return unknown();
  const {file,key,original}=paths(cwd,dir),r=local(file,key,o.taskRegistry),initial=optional(original,checkedFile);
  if(initial&&!matches(initial,r)||o.designatedOwner!=null&&o.designatedOwner!==r.owner||
     o.conversationUrl!=null&&o.conversationUrl!==r.url)return unknown();
  if(o.records!==undefined&&(!Array.isArray(o.records)||o.records.length>1||
    o.records.length&&(!matches(o.records[0],r)||initial&&initial.digest!==o.records[0].digest)))return unknown();
  const corroborated=o.conversationUrl===r.url&&(o.designatedOwner===r.owner||initial||o.records?.length);
  return {status:corroborated?'role-only':'candidate',owner:r.owner,title:r.title};
 }catch{return unknown()}
}
// Called only after the ledger reader has verified current bytes, owner,
// office and actual conversation. Concurrent or stale writers fail closed.
export function rememberRole(s,office,cwd=process.cwd(),dir){
 const o=s.source;
 if(!folder(cwd)||dir===undefined&&(!/^libfile_[0-9a-f]{32}$/.test(s.ownerId)||!/^\/workspace\/scratch\/[a-z0-9_-]+$/i.test(cwd))||o?.kind!=='manual'||o.appointment||o.stopped||o.test||!conversation(o.conversationUrl)||
    o.designatedOwner!==s.who||s.who==='ThreadDeck'||taskObservation(o,s.taskRegistry)||isAuxiliary(s.who,s.url,s)||
    office&&isAuxiliary(s.who,office.from,office,s.taskRegistry))return {status:'skipped'};
 try{
  const {file,key,original}=paths(cwd,dir),lock=file+'.lock';
  const url=o.conversationUrl,from=office?.from??null;
  if(office){
   assert(office.who===s.who&&office.ownerId===s.ownerId&&office.to===url&&
    conversation(from)&&from!==url&&hex(office.operation)&&valid(office.successor)&&
    Number.isSafeInteger(office.version)&&office.version>0&&office.version<=s.ledger.version);
   assert(s.url===url||s.pending===true&&(o.acting||o.succession)&&
    (from===s.url||office.retired?.includes(s.url)));
  }else assert(s.url===url&&!s.pending&&!o.acting&&!o.succession);
  const r=sealed({schema:2,workspace:key,owner:s.who,ledger:s.ownerId,url,from,
   title:office?.successor??null,generation:office?.version??0,operation:office?.operation??null});
  const initial=optional(original,checkedFile);
  if(initial){
   assert(matches(initial,r));
   if(!office&&initial.title!==null){assert(valid(initial.title));r.title=initial.title;delete r.digest;r.digest=sha(JSON.stringify(r))}
  }
  const compare=()=>{
   const prior=optional(file,x=>local(x,key,s.taskRegistry));
   if(!prior)return false;
   if(prior.digest===r.digest)return true;
   assert(prior.owner===r.owner&&prior.ledger===r.ledger&&prior.generation<r.generation&&
     (prior.url===r.from||office?.retired?.includes(prior.url)));
   return false;
  };
  if(compare())return {status:'same'};
  mkdirSync(lock,{mode:0o700});
  const tmp=resolve(lock,'new');
  try{
   if(compare())return {status:'same'};
   writeFileSync(tmp,JSON.stringify(r)+'\n',{mode:0o600,flag:'wx'});
   assert.deepEqual(local(tmp,key),r);
   renameSync(tmp,file);
   assert.deepEqual(local(file,key),r);
   return {status:'saved'};
  }finally{rmSync(tmp,{force:true});rmdirSync(lock)}
 }catch{return unknown()}
}

export function nextName(name){
 if(!valid(name))return null;
 const m=/^(.+?)([0-9]+)$/u.exec(name);
 if(!m)return /\p{N}$/u.test(name)?null:name+'2';
 const n=Number(m[2]);
 return !m[2].startsWith('0')&&Number.isSafeInteger(n+1)?m[1]+(n+1):null;
}
export function identity(tree,index,owner,title=null,cwd=process.cwd()){
 const key=folder(cwd),d=index.departments.filter(x=>x.name===owner);
 assert(key&&valid(owner)&&d.length===1&&sameDirectory(index,tree)&&!index.operation,'担当・正本を再確認');
 assert(!d[0].retirement&&!isAuxiliary(owner,d[0].url,d[0],index.taskRegistry),'担当・正本を再確認');
 const hit=lookup(tree,cwd,index);
 assert(hit.status==='not-observed'||(hit.status.startsWith('unique-')&&hit.owner===owner&&hit.url===d[0].url),'重複・旧登録・矛盾');
 assert(title===null||valid(title));
 const data={schema:1,workspace:key,owner,ledger:d[0].library_file_id,registrationAtStart:d[0].url,title,next:title?nextName(title):null};
 return {...data,digest:sha(JSON.stringify(data))};
}
export function recover(tree,index,records,cwd=process.cwd()){
 if(records.length!==1)return {status:'check'};
 const r=records[0];
 try{
  assert.deepEqual(r,identity(tree,index,r.owner,r.title,cwd));
  return {status:'role-only',owner:r.owner,title:r.title,next:r.next};
 }catch{return {status:'check'}}
}
// The host first reviews the current conversation. A matching URL can confirm
// a designation or a verified record, but never assigns a role on its own.
export function checkRole(tree,index,observation,cwd=process.cwd(),dir){
 const unknown={status:'check'};
 if(!observation||observation.test||observation.historyChecked!==true||observation.quoted||observation.inEnvelope||
    observation.stopped||observation.newChat||observation.appointment||taskObservation(observation,index.taskRegistry))return unknown;
 const {conversationUrl,designatedOwner,records}=observation;
 if(!/^https:\/\/chatgpt\.com\/c\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(conversationUrl)||
    !Array.isArray(records)||records.length>1||index.operation||index.org_sha256!==sha(tree))return unknown;
 try{
  const matches=index.departments.filter(d=>d.url===conversationUrl);
  if(matches.length!==1||matches[0].handoverPending||!sameDirectory(index,tree))return unknown;
  const row=matches[0];
  if(!row.library_file_id||index.departments.filter(d=>d.library_file_id===row.library_file_id).length!==1)return unknown;
  if(designatedOwner!==null&&(!valid(designatedOwner)||designatedOwner!==row.name))return unknown;
  if(!records.length&&designatedOwner===null)return unknown;
  if(records.length){
   const verified=recover(tree,index,records,cwd);
   if(verified.status!=='role-only'||verified.owner!==row.name){
    // The declaration may predate publication. Require a confirmed successor
    // in this workspace and an independently observed current URL.
    const now=currentRole({...observation,taskRegistry:index.taskRegistry??observation.taskRegistry},cwd,dir);
    const {file,key}=paths(cwd,dir),r=local(file,key,index.taskRegistry);
    if(now.status!=='role-only'||now.owner!==row.name||!r.generation||
       r.ledger!==row.library_file_id||r.from!==records[0].registrationAtStart)return unknown;
   }
  }
  identity(tree,index,row.name,null,cwd);
  return {status:'role-only',owner:row.name};
 }catch{return unknown}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [cmd,org,idx,...args]=process.argv.slice(2);
 assert(folder());
 const file='Kuranoe-Role-'+folder()+'.json';
 const read=f=>JSON.parse(readFileSync(f,'utf8'));
 if(cmd==='current')console.log(JSON.stringify(currentRole(read(0))));
 else if(cmd==='name')console.log(file);
 else{
  const tree=readFileSync(org,'utf8'),index=read(idx);
  if(cmd==='check')console.log(JSON.stringify(checkRole(tree,index,read(0))));
  else if(cmd==='declare'){
   const r=identity(tree,index,...args.slice(0,2));
   if(existsSync(file))assert.deepEqual(read(file),r);
   else writeFileSync(file,JSON.stringify(r)+'\n',{flag:'wx',mode:0o600});
   console.log(resolve(file));
  }else if(cmd==='restore')console.log(JSON.stringify(recover(tree,index,(args.length?args:existsSync(file)?[file]:[]).map(read))));
  else throw Error('name | current | check | declare | restore');
 }
}
