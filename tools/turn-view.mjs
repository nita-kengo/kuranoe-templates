// Render only explicitly requested owner data. The cursor acknowledges a view,
// never a receipt. A lost cursor can only cause a full read-only response.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdirSync,renameSync,mkdtempSync,existsSync,rmdirSync} from 'node:fs';
import {join,basename} from 'node:path';
import {pathToFileURL} from 'node:url';
import {hash,filename,jobVersion} from './work-ledger.mjs';
import {overview,formatOverview} from './ledger-overview.mjs';
import {checkOriginals} from './inbox-check.mjs';

const get=p=>JSON.parse(readFileSync(p,'utf8'));
const hex=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
function directory({privateDir,who,url,ownerId,pins}){
 assert(privateDir?.startsWith('/')&&who&&url&&ownerId&&pins?.idx&&pins?.org);
 const p=join(privateDir,'views',hash(JSON.stringify([who,url,ownerId,pins.idx,pins.org])));
 mkdirSync(p,{mode:0o700,recursive:true});return p;
}
export function cached(s){
 const d=directory(s),file=join(d,'latest.json');
 if(!existsSync(file))return null;
 try{
  const saved=get(file),rs=saved.rows;
  assert(saved.digest===hash(JSON.stringify(rs)));
  const ids=[s.pins.idx,s.pins.org,s.ownerId],names=['Kuranoe-Work-Index.json','Kuranoe-Organization-Tree.md',filename(s.who)];
  assert(rs.length===ids.length&&rs.every((r,i)=>r.id===ids[i]&&basename(r.path)===names[i]&&hex(r.sha256)&&Number.isSafeInteger(r.version)));
  if(!s.latest)return rs;
  return rs.map(r=>{
   try{
    const unchanged=!refreshOne(r,s.latest);
    return unchanged&&hash(readFileSync(r.path))===r.sha256?r:null;
   }catch{return null}
  });
 }catch{return null}
}
function refreshOne(r,latest){
 const hits=latest.filter(x=>x.library_file_id===r.id);
 return hits.length!==1||hits[0].name!==basename(r.path)||!/^(0|[1-9][0-9]*)$/.test(String(hits[0].version_id))||Number(hits[0].version_id)!==r.version;
}
export async function view(s){
 assert(['next','check','overview'].includes(s.purpose));
 const d=directory(s),{base,tree,ledger}=s,stamp=[base,tree,ledger];
 await checkOriginals(s);
 // Read only verified local bytes; use the same file for all rows in this view.
 const cx=new DatabaseSync(ledger.path,{readOnly:true});
 try{
  cx.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
  const letters=cx.prepare('select m.key,m.job,m.sender,m.subject,m.original,m.digest from inbox m join mail x using(key) where m.recipient=? order by x.rowid').all(s.who);
  for(const r of letters)assert(hash(r.original)===r.digest);
  const jobs=s.purpose==='next'?cx.prepare("select * from jobs where state<>'完了' or job in (select job from inbox) order by job").all().map(r=>({
   job:r.job,state:r.state,assignee:r.assignee,next:r.next_step,hold:r.hold_reason,resume:r.resume_when,version:jobVersion(r)
  })):[];
  const history={purpose:s.purpose,letters:s.purpose==='overview'?{}:Object.fromEntries(letters.map(l=>[l.key,l.digest])),jobs:Object.fromEntries(jobs.map(j=>[j.job,hash(JSON.stringify(j))]))};
  const content=JSON.stringify(history),cursor=hash(content);
  let prior;
  if(hex(s.cursor)){
   try{const raw=readFileSync(join(d,s.cursor+'.json'),'utf8');if(hash(raw)===s.cursor)prior=JSON.parse(raw)}catch{}
  }
  const tmp=mkdtempSync(join(d,'view-'));
  writeFileSync(join(tmp,'cursor'),content,{mode:0o600});
  renameSync(join(tmp,'cursor'),join(d,cursor+'.json'));
  writeFileSync(join(tmp,'latest'),JSON.stringify({rows:stamp,digest:hash(JSON.stringify(stamp))}),{mode:0o600});
  renameSync(join(tmp,'latest'),join(d,'latest.json'));
  rmdirSync(tmp);
  const result={status:'checked',pending:letters.length,cursor,letters:letters.filter(l=>prior?.letters[l.key]!==l.digest)};
  if(s.purpose==='next'){
   result.jobs=jobs.filter(j=>prior?.jobs[j.job]!==history.jobs[j.job]);
   result.closed=Object.keys(prior?.jobs??{}).filter(k=>!Object.hasOwn(history.jobs,k));
  }
  if(s.purpose==='overview'){
   const current=overview(get(base.path),readFileSync(tree.path,'utf8'),{stamp:{idx:base,org:tree}});
   result.overview=formatOverview(current,{owner:s.who,pending:letters.length,letters});
   result.letters=[];
  }
  return result;
 }finally{cx.close()}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const s=get(0);
 if(process.argv[2]==='cache')console.log(JSON.stringify(cached(s)));
 else{
  const value=await view(s),dir=directory(s),out=join(mkdtempSync(join(dir,'result-')),'response.json');
  writeFileSync(out,JSON.stringify(value),{mode:0o600});console.log(JSON.stringify(out));
 }
}
