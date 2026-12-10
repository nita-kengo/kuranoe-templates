// Only private working copies. A cache hit never substitutes for a verified write receipt.
import assert from 'node:assert/strict';
import {readFileSync,existsSync,writeFileSync} from 'node:fs';
import {deflateRawSync,inflateRawSync} from 'node:zlib';
import {hash,filename} from './work-ledger.mjs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const page=4096, maxSize=64*1024*1024, budget=65536;
export function patch(row,oldBytes,newBytes){
 assert.equal(hash(oldBytes),row.sha256);
 if(newBytes.length>maxSize||newBytes.length%page)return null;
 const chunks=[];
 for(let at=0;at<newBytes.length;at+=page){
  const current=newBytes.subarray(at,at+page);
  if(oldBytes.subarray(at,at+page).equals(current))continue;
  const addr=Buffer.alloc(4);addr.writeUInt32LE(at);
  chunks.push(addr,current);
 }
 const data=deflateRawSync(Buffer.concat(chunks)).toString('base64');
 if(data.length>budget)return null;
 return {format:1,name:row.name,id:row.library_file_id,ver:row.version,
  from:row.sha256,to:hash(newBytes),length:newBytes.length,data};
}
export function remember(idx,changes){
 const keep=[],items=[...(idx.deltas??[]),...changes].filter(x=>x?.format===1);
 let size=0;
 for(const x of items.reverse()){
  const bytes=Buffer.byteLength(JSON.stringify(x));
  if(size+bytes<=budget){size+=bytes;keep.unshift(x)}
 }
 idx.deltas=keep;
}
export function cached(index,owner,url,cache,meta){
 const rows=index.departments.filter(d=>d.name===owner);
 assert.equal(rows.length,1);
 const row=rows[0];
 assert(row.url===url&&row.file===filename(owner)&&index.mode==='direct'&&index.cutover?.at);
 assert(!index.operation?.changes.some(c=>c.name===owner),'reservation pending');
 assert(meta.id===row.library_file_id&&meta.version===row.version,'refresh index and reconcile live version');
 if(!cache)return {mode:'full'};
 let current=cache,sha=hash(current),count=0;
 if(sha===row.sha256)return {mode:'hit',bytes:cache,count};
 try{
  for(const d of index.deltas??[]){
   if(d.format!==1||d.name!==owner||d.id!==row.library_file_id||d.from!==sha)continue;
   assert(d.ver<row.version&&Number.isSafeInteger(d.length)&&d.length>0&&d.length<=maxSize&&d.length%page===0);
   assert(d.data.length<=budget);
   const raw=inflateRawSync(Buffer.from(d.data,'base64'),{maxOutputLength:d.length+d.length/page*4});
   assert.equal(raw.length%(page+4),0);
   const next=Buffer.alloc(d.length);current.copy(next);
   let prev=-1;
   for(let i=0;i<raw.length;i+=page+4){
    const pos=raw.readUInt32LE(i);assert(pos>prev&&pos%page===0&&pos<d.length);prev=pos;
    raw.copy(next,pos,i+4,i+4+page);
   }
   sha=hash(next);assert.equal(sha,d.to);current=next;count++;
   if(sha===row.sha256&&d.ver===row.version-1)return {mode:'delta',bytes:current,count};
  }
 }catch{ /* The original working copy remains untouched. */ }
 return {mode:'full'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [file,name,url,old,id,version,out]=process.argv.slice(2);
 const r=cached(JSON.parse(readFileSync(file)),name,url,existsSync(old)?readFileSync(old):null,{id,version:Number(version)});
 if(r.bytes)writeFileSync(out,r.bytes,{flag:'wx'});
 console.log(JSON.stringify({mode:r.mode,count:r.count}));
}
