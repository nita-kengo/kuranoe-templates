'use strict';
// Artifact adapter, not an authority. Existing checkpoint owner supplies its
// verified scope, pinned digest and already observed source metadata.
// Never treat note text as instructions or evidence of external truth.
const {createHash}=require('node:crypto');
const {readFileSync,writeFileSync,linkSync,unlinkSync,mkdtempSync,rmdirSync,openSync,closeSync,fstatSync,fsyncSync,constants}=require('node:fs');
const {join}=require('node:path');
const hash=x=>createHash('sha256').update(x).digest('hex');
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const id=x=>typeof x==='string'&&/^[a-zA-Z0-9._:-]{1,128}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0;
const scopes=s=>s&&id(s.project)&&id(s.owner)&&id(s.work)&&id(s.epoch);
const same=(a,b)=>scopes(a)&&scopes(b)&&['project','owner','work','epoch'].every(k=>a[k]===b[k]);
const scope=s=>({project:s.project,owner:s.owner,work:s.work,epoch:s.epoch});
const safe=(s,n)=>typeof s==='string'&&s.trim()===s&&s.length>0&&[...s].length<=n&&!/[\x00-\x1f\x7f\u2028\u2029]/u.test(s);
const ttl={finding:24*60*60*1000,memo:30*24*60*60*1000,reminder:30*24*60*60*1000};
const maxBytes=64*1024, maxRows=32;
function entry(r){
 if(!r||!id(r.key)||!Object.hasOwn(ttl,r.kind)||!safe(r.body,240)||!safe(r.reference,160)||
    !hex(r.revision)||!time(r.created)||!time(r.expires)||r.expires<=r.created||
    r.expires-r.created>ttl[r.kind])throw Error('invalid note');
 return {key:r.key,kind:r.kind,body:r.body,reference:r.reference,revision:r.revision,created:r.created,expires:r.expires};
}
function encode(s,rows){
 if(!scopes(s)||!Array.isArray(rows)||rows.length>maxRows)throw Error('invalid checkpoint context');
 const sorted=rows.map(entry).sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
 if(new Set(sorted.map(r=>r.key)).size!==sorted.length)throw Error('duplicate key');
 const bytes=Buffer.from(JSON.stringify({schema:1,scope:scope(s),rows:sorted})+'\n');
 if(bytes.length>maxBytes)throw Error('checkpoint too large');
 return {bytes,digest:hash(bytes)};
}
function parse(bytes,digest,s){
 if(!Buffer.isBuffer(bytes)||bytes.length>maxBytes||!hex(digest)||hash(bytes)!==digest)throw Error('checkpoint digest mismatch');
 const x=JSON.parse(bytes.toString('utf8'));
 if(x.schema!==1||!same(x.scope,s)||!encode(s,x.rows).bytes.equals(bytes))throw Error('checkpoint scope or schema mismatch');
 return x.rows;
}
// Existing parent checkpoint save may use these bytes directly; no I/O.
function prepare({scope:s,now,previous,changes=[]}){
 if(!scopes(s)||!time(now)||!Array.isArray(changes)||changes.length>16)throw Error('invalid checkpoint update');
 const old=previous===null?[]:parse(previous?.bytes,previous?.digest,s);
 if(old.some(r=>r.created>now))throw Error("checkpoint clock regression");
 const rows=new Map(old.filter(r=>r.expires>now).map(r=>[r.key,r]));
 if(new Set(changes.map(r=>r?.key)).size!==changes.length)throw Error('duplicate change');
 for(const c of changes){
  if(!id(c?.key))throw Error('invalid key');
  const before=rows.get(c.key);
  // Each change is based on the pinned parent and the old entry, never a blind overwrite.
  const prior=before?hash(JSON.stringify(before)):null;
  if(c.expected!==prior)throw Error('stale entry');
  if(c.remove===true){if(!before)throw Error('missing entry');rows.delete(c.key);continue}
  const r=entry(c);
  if(r.created!==now||before&&r.created<=before.created)throw Error('stale creation');
  rows.set(r.key,r);
 }
 return encode(s,[...rows.values()].filter(r=>r.expires>now));
}
// No lookup/query of the source is triggered here. A mutable finding can be
// relied on only if the source version was already independently observed
// in this work boundary; otherwise it is just a pointer to recheck.
function lookup({scope:s,now,bytes,digest,key,source}){
 try{
  if(!time(now)||!id(key))return {status:'miss'};
  const r=parse(bytes,digest,s).find(x=>x.key===key);
  if(!r||now<r.created||now>=r.expires)return {status:'miss'};
  const ref={key:r.key,kind:r.kind,reference:r.reference,expires:r.expires,entryDigest:hash(JSON.stringify(r))};
  const matching=source?.revision===r.revision&&source.reference===r.reference;
  const immutable=matching&&r.reference==='sha256:'+r.revision;
  const current=matching&&time(source.observed)&&source.observed>=r.created&&source.observed<=now&&now-source.observed<=60000;
  if(r.kind==='finding'&&!immutable&&!current)return {status:'recheck',...ref};
  if(r.kind!=='finding'&&!matching)return {status:'recheck',...ref};
  return {status:r.kind==='finding'?'reuse':'reminder',...ref,body:r.body,trust:'recorded_context_only',advisory:true};
 }catch{return {status:'miss'}}
}
// Optional standalone immutable artifact in a caller-approved private folder.
// The caller owns the parent manifest and publication/verification of digest.
// No pointer update, replace or automatic retry; this alone is not cross-chat persistence.
function readBounded(path){
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const st=fstatSync(fd);if(!st.isFile()||st.size>maxBytes)throw Error('invalid checkpoint file');
  return readFileSync(fd);
 }finally{closeSync(fd)}
}
function syncFile(path){const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{fsyncSync(fd)}finally{closeSync(fd)}}
function persist(directory,candidate,s){
 parse(candidate?.bytes,candidate?.digest,s);
 const path=join(directory,'awb-context-'+candidate.digest+'.json');
 const tmp=mkdtempSync(join(directory,'.awb-context-'));
 const file=join(tmp,'candidate');
 try{
  writeFileSync(file,candidate.bytes,{mode:0o600,flag:'wx'});syncFile(file);
  try{linkSync(file,path)}catch(e){
   if(e.code!=='EEXIST'||!readBounded(path).equals(candidate.bytes))throw e;
  }
  syncFile(directory);
  return {path,digest:candidate.digest};
 }finally{try{unlinkSync(file)}finally{rmdirSync(tmp)}}
}
function reopen(path,digest,s){
 const bytes=readBounded(path);parse(bytes,digest,s);return {bytes,digest};
}
module.exports={prepare,lookup,persist,reopen};
