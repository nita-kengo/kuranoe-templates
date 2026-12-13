import {folder,lookup,sameDirectory} from './workspace.mjs';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const sha=x=>createHash('sha256').update(x).digest('hex');
const valid=s=>typeof s==='string'&&s.length>0&&s===s.trim()&&!/[\p{C}\p{Zl}\p{Zp}`]/u.test(s);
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
 const hit=lookup(tree,cwd);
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
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [cmd,org,idx,...args]=process.argv.slice(2);
 assert(folder());
 const file='Kuranoe-Role-'+folder()+'.json';
 const read=f=>JSON.parse(readFileSync(f,'utf8'));
 if(cmd==='name')console.log(file);
 else{
  const tree=readFileSync(org,'utf8'),index=read(idx);
  if(cmd==='declare'){
   const r=identity(tree,index,...args.slice(0,2));
   if(existsSync(file))assert.deepEqual(read(file),r);
   else writeFileSync(file,JSON.stringify(r)+'\n',{flag:'wx',mode:0o600});
   console.log(resolve(file));
  }else if(cmd==='restore')console.log(JSON.stringify(recover(tree,index,(args.length?args:existsSync(file)?[file]:[]).map(read))));
  else throw Error('name | declare | restore');
 }
}
