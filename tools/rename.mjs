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
// The caller obtains who from the same registration used for scope().
// Older notices bind the owner through key only. Keep their digest valid.
const withOwner=(body,owner)=>owner===undefined?body:{...body,owner};
export function notice(key,name,prior=null,owner=prior?.owner){
 const next=nextName(name);
 assert(/^[a-f0-9]{64}$/.test(key)&&next,'check title');
 if(prior){
  check(key,prior,owner);
  if(prior.previous===name)return prior;
 }
 const body=withOwner({key,previous:name,successor:next,revision:(prior?.revision??0)+1,parent:prior?.digest??null},owner);
 return {...body,digest:sha(JSON.stringify(body))};
}
export function check(key,record,who){
 const {previous,successor,revision,parent,digest,owner}=record;
 assert(record.key===key&&successor&&nextName(previous)===successor&&Number.isSafeInteger(revision)&&revision>0&&
  (revision===1?parent===null:/^[a-f0-9]{64}$/.test(parent))&&
  digest===sha(JSON.stringify(withOwner({key,previous,successor,revision,parent},owner))),'invalid notice');
 if(owner!==undefined)assert(typeof owner==='string'&&owner.trim()&&(who===undefined||owner===who),'owner mismatch');
 return withOwner({previous,successor},who??owner);
}
// Only the confirmed name from the current conversation is actionable.
// This returns a role, never permissions, a URL or an inbox binding.
export function confirmedRole(key,record,who,confirmedTitle){
 const pair=check(key,record,who);
 assert(who&&pair.owner===who&&confirmedTitle===pair.successor,'check confirmed title');
 return {status:'role-only',owner:pair.owner,title:pair.successor};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [cmd,org,idx,who,url,source,title]=process.argv.slice(2);
 const read=f=>JSON.parse(readFileSync(f,'utf8'));
 const key=scope(readFileSync(org,'utf8'),read(idx),who,url),file='Kuranoe-Title-'+key+'.json';
 if(cmd==='name')console.log(file);
 else if(cmd==='hint')console.log(JSON.stringify(check(key,read(source),who)));
 else if(cmd==='confirm')console.log(JSON.stringify(confirmedRole(key,read(source),who,title)));
 else if(cmd==='notify'){
  const old=source==='-'?null:read(source),record=notice(key,title,old,who);
  if(record!==old)writeFileSync(file,JSON.stringify(record)+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify({...check(key,record,who),file:record===old?null:resolve(file)}));
 }else throw Error('name | hint | confirm | notify');
}
