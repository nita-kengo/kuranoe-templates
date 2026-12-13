// Private title override for one registered conversation. Never grants authority.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {sameDirectory} from './workspace.mjs';
import {nextName} from './role.mjs';
const sha=s=>createHash('sha256').update(s).digest('hex');
export function scope(tree,index,who,url){
 const hits=index.departments.filter(d=>d.name===who||d.url===url);
 const d=hits[0];
 assert(hits.length===1&&d.name===who&&d.url===url&&d.library_file_id&&who!=='ThreadDeck'&&
  !index.operation&&!d.handoverPending&&index.org_sha256===sha(tree)&&sameDirectory(index,tree),'registration mismatch');
 return sha(JSON.stringify([who,url,d.library_file_id]));
}
export function notice(key,name,prior=null){
 const next=nextName(name);
 assert(/^[a-f0-9]{64}$/.test(key)&&next,'check title');
 if(prior){
  check(key,prior);
  if(prior.previous===name)return prior;
 }
 const body={key,previous:name,successor:next,revision:(prior?.revision??0)+1,parent:prior?.digest??null};
 return {...body,digest:sha(JSON.stringify(body))};
}
export function check(key,record){
 const {previous,successor,revision,parent,digest}=record;
 assert(record.key===key&&successor&&nextName(previous)===successor&&Number.isSafeInteger(revision)&&revision>0&&
  (revision===1?parent===null:/^[a-f0-9]{64}$/.test(parent))&&
  digest===sha(JSON.stringify({key,previous,successor,revision,parent})),'invalid notice');
 return {previous,successor};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [cmd,org,idx,who,url,source,title]=process.argv.slice(2);
 const read=f=>JSON.parse(readFileSync(f,'utf8'));
 const key=scope(readFileSync(org,'utf8'),read(idx),who,url),file='Kuranoe-Title-'+key+'.json';
 if(cmd==='name')console.log(file);
 else if(cmd==='hint')console.log(JSON.stringify(check(key,read(source))));
 else if(cmd==='notify'){
  const old=source==='-'?null:read(source),record=notice(key,title,old);
  if(record!==old)writeFileSync(file,JSON.stringify(record)+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify({...check(key,record),file:record===old?null:resolve(file)}));
 }else throw Error('name | hint | notify');
}
