// Pure verification of authenticated files materialization and latest-metadata
// responses. No I/O, metadata installation, filename lookup or write authority.
const fail=code=>{const e=Error(code);e.receiptCode=code;throw e};
const need=(v,code)=>{if(!v)fail(code)};
const present=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const token=x=>typeof x==='string'&&x.trim()===x&&x.length>0;
const number=x=>Number.isSafeInteger(x)&&x>=0;
const rev=x=>number(x)?x:typeof x==='string'&&/^(0|[1-9][0-9]*)$/.test(x)&&number(Number(x))?Number(x):null;
function ok(x){
 need(x&&typeof x==='object'&&!Array.isArray(x),'invalid_response');
 for (const field of ['success', 'ok']) {
  if (present(x, field)) need(x[field] === true, 'incomplete_response');
 }
 if (present(x, 'isError')) need(x.isError === false, 'incomplete_response');
 if (present(x, 'local_metadata_applied')) {
  need(typeof x.local_metadata_applied === 'boolean', 'invalid_metadata_flag');
 }
 need(!x.error&&
  (!present(x,'status')||['succeeded','success','ok','completed'].includes(x.status))&&
  !x.has_more&&!x.truncated&&!x.next_cursor&&(!x.warnings||Array.isArray(x.warnings)&&!x.warnings.length),
  'incomplete_response');
 return x;
}
// Keep the item and wrapper status checks. Never select by row order.
function rows(source,keys,single){
 let x=source;
 for(let depth=0;depth<6;depth++){
  if(Array.isArray(x))return x.map(ok);
  ok(x);
  const forms=['structuredContent','result',...keys].filter(k=>present(x,k));
  if(!forms.length&&single&&(present(x,'file_id')||present(x,'library_file_id')))return [x];
  need(forms.length===1,'unrecognized_response');
  x=x[forms[0]];
 }
 fail('unrecognized_response');
}
function targetRow(response,id){
 const data=rows(response,['results','files','items'],false),hits=data.filter(x=>x.library_file_id===id);
 need(hits.length===1&&token(hits[0].file_id)&&data.filter(x=>x.file_id===hits[0].file_id).length===1,'missing_or_ambiguous_mapping');
 return hits[0];
}
function counter(m){
 const numeric=rev(m.version_id),v=m.current_version_number===undefined?numeric:m.current_version_number;
 need((token(m.version_id)||number(m.version_id))&&number(v)&&(numeric===null||v===numeric),'missing_or_conflicting_version_number');
 return v;
}
function equalValue(a,b){return a===undefined||b===undefined||a===b}
function combine(a,b){
 need(equalValue(a,b),'conflicting_metadata');
 return a===undefined?b:a;
}
function identify(id,receiptSet,latest){
 need(token(id),'invalid_fixed_id');
 const meta=rows(latest,['results','files','items'],false);
 const hits=meta.filter(m=>m.library_file_id===id);
 need(hits.length===1,hits.length?'duplicate_fixed_id':'missing_fixed_id');
 const m=hits[0];
 need(token(m.file_id),'missing_backing_id');
 need(meta.filter(x=>x.file_id===m.file_id).length===1,'ambiguous_backing_id');
 const matches=receiptSet.filter(x=>x.file_id===m.file_id);
 need(matches.length===1,matches.length?'duplicate_receipt':'missing_backing_receipt');
 const r=ok(matches[0]);
 need(r.library_file_id===undefined||r.library_file_id===id,'conflicting_fixed_id');
 need((token(r.version_id)||number(r.version_id))&&(token(m.version_id)||number(m.version_id))&&
  String(r.version_id)===String(m.version_id),'version_mismatch');
 const v=counter(m);
 const keys=new Set();
 for(const a of r.xattrs??[]){
  need(a&&typeof a.name==='string'&&!keys.has(a.name),'conflicting_metadata');keys.add(a.name);
  if(a.name==='user.library-file-id')need(a.value===id,'conflicting_fixed_id');
  if(a.name==='user.library-file-version')need(String(a.value)===String(v),'version_mismatch');
 }
 need(r.current_version_number===undefined||r.current_version_number===v,'version_mismatch');
 need(token(r.path)&&r.path.startsWith('/')&&!/[\x00-\x1f]/.test(r.path)&&
  equalValue(r.path,r.workspace_path),'invalid_receipt_path');
 const file_name=combine(combine(m.name,m.file_name),r.file_name);
 const size_bytes=combine(m.size_bytes,r.size_bytes),sha256=combine(m.sha256,r.sha256);
 if(file_name!==undefined)need(token(file_name)&&r.path.split('/').pop()===file_name,'name_mismatch');
 if(size_bytes!==undefined)need(number(size_bytes),'size_mismatch');
 if(sha256!==undefined)need(typeof sha256==='string'&&/^[a-f0-9]{64}$/.test(sha256),'digest_mismatch');
 return {...r,library_file_id:id,current_version_number:v,workspace_path:r.path,file_name,size_bytes,sha256};
}
const receipts=source=>rows(source,['files','results','items'],true);
function batch(fixed,raw,latest){
 const inputs=receipts(raw);
 need(fixed.length===inputs.length&&new Set(fixed).size===fixed.length,'receipt_count');
 const result=fixed.map(id=>identify(id,inputs,latest));
 need(new Set(result.map(r=>r.workspace_path)).size===result.length,'duplicate_path');
 return result;
}
// Host callbacks wrap only real authenticated tools. Fetch the materialization
// using the official backing ID and compare against an independent fresh lookup.
function reader({lookup,materialize}){
 need(typeof lookup==='function'&&typeof materialize==='function','missing_files_connection');
 return async id=>{
  const before=rows(await lookup(id),['results','files','items'],false);
  const matched=before.filter(m=>m.library_file_id===id);
  need(matched.length===1&&token(matched[0].file_id),'missing_or_ambiguous_mapping');
  const raw=await materialize(Object.freeze({...matched[0]}));
  const first=batch([id],raw,before)[0],last=batch([id],raw,await lookup(id))[0];
  need(first.current_version_number===last.current_version_number&&first.file_id===last.file_id&&
   equalValue(first.sha256,last.sha256)&&equalValue(first.size_bytes,last.size_bytes),'version_mismatch');
  return last;
 };
}
// For an environment whose authenticated provider explicitly supports a
// conditional update from a private staged blob. Used only by ledger-writer.
// No uploads to a new Library item and no best-effort CAS emulation.
function replacement({lookup,stage,materializeStage,fingerprint,update}){
 for(const f of [lookup,stage,materializeStage,fingerprint,update])need(typeof f==='function','missing_versioned_connection');
 return async req=>{
  const {file,library_file_id:id,expected_current_version:v}=req;
  need(token(file)&&file.startsWith('/')&&token(id)&&number(v)&&number(v+1),'invalid_conditional_request');
  const name=file.split('/').pop();
  const before=targetRow(await lookup(id),id);
  need(before.name===name&&counter(before)===v,'version_mismatch');
  const source=await fingerprint(file);
  need(/^[a-f0-9]{64}$/.test(source?.sha256)&&number(source.size_bytes),'invalid_fingerprint');
  const blob=ok(await stage(file));
  need(token(blob.file_id)&&blob.file_id!==before.file_id&&blob.file_id!==id&&
   blob.file_name===name&&blob.file_size_bytes===source.size_bytes,'invalid_staged_blob');
  const copies=receipts(await materializeStage(blob.file_id));
  need(copies.length===1&&copies[0].file_id===blob.file_id&&token(copies[0].path)&&
   copies[0].path.startsWith('/')&&copies[0].path!==file,'unverified_staged_blob');
  const reread=await fingerprint(copies[0].path),again=await fingerprint(file);
  for(const x of [reread,again])need(x.sha256===source.sha256&&x.size_bytes===source.size_bytes,'staged_digest_mismatch');
  const live=targetRow(await lookup(id),id);
  need(counter(live)===v&&live.file_id===before.file_id&&live.name===name,'version_mismatch');
  // Exactly one mutation. If its result is incomplete, stop, even if a
  // subsequent lookup might happen to match the intended version.
  const out=rows(await update({operations:[{operation:'update',library_file_id:id,expected_current_version:v,
   file_uri:{file_id:blob.file_id,file_name:name,file_size_bytes:source.size_bytes}}]}),['results'],true);
  need(out.length===1&&out[0].library_file_id===id&&
   number(out[0].current_version_number)&&out[0].current_version_number===v+1&&
   (out[0].version_id===undefined||counter(out[0])===v+1)&&
   (out[0].file_id===undefined||out[0].file_id===blob.file_id),'unconfirmed_write');
  const changed=targetRow(await lookup(id),id);
  need(counter(changed)===v+1&&changed.file_id===blob.file_id&&changed.name===name,'unconfirmed_write');
  return out[0];
 };
}
// The ordinary ledger writer supplies the verified upload copy. This adapter
// is for providers that ingest that file and enforce the version atomically.
function fileReplacement({lookup, fingerprint, replaceFile}) {
 for (const callback of [lookup, fingerprint, replaceFile]) {
  need(typeof callback === 'function', 'missing_versioned_connection');
 }
 return async ({file, library_file_id, expected_current_version}) => {
  need(token(file) && file.startsWith('/') && token(library_file_id) &&
   number(expected_current_version) && number(expected_current_version + 1), 'invalid_conditional_request');
  const name = file.split('/').pop();
  const source = await fingerprint(file);
  need(/^[a-f0-9]{64}$/.test(source?.sha256) && number(source.size_bytes), 'invalid_fingerprint');
  const before = targetRow(await lookup(library_file_id), library_file_id);
  need(before.name === name && counter(before) === expected_current_version, 'version_mismatch');

  const response = await replaceFile(Object.freeze({file, library_file_id, expected_current_version}));
  const result = rows(response, ['results'], true);
  need(result.length === 1, 'unconfirmed_write');
  const receipt = result[0];
  const nextVersion = expected_current_version + 1;
  need(receipt.library_file_id === library_file_id && receipt.current_version_number === nextVersion &&
   (receipt.version_id === undefined || counter(receipt) === nextVersion), 'unconfirmed_write');
  need(receipt.local_metadata_applied !== false, 'local_metadata_unconfirmed');
  const latest = targetRow(await lookup(library_file_id), library_file_id);
  need(latest.name === name && counter(latest) === nextVersion &&
   (receipt.file_id === undefined || receipt.file_id === latest.file_id) &&
   (receipt.version_id === undefined || String(receipt.version_id) === String(latest.version_id)) &&
   (latest.sha256 === undefined || latest.sha256 === source.sha256) &&
   (latest.size_bytes === undefined || latest.size_bytes === source.size_bytes), 'unconfirmed_write');
  const sent = await fingerprint(file);
  need(sent.size_bytes === source.size_bytes && sent.sha256 === source.sha256, 'upload_changed');
  // ledger-writer now re-downloads the target and checks its bytes against
  // the approved plan before allowing the next transaction phase.
  return receipt;
 };
}
module.exports={batch,reader,receipts,replacement,fileReplacement,targetRow,counter};
