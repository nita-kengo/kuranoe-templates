// Local office worker. Uses authenticated storage callbacks, never credentials.
// A private pipe can carry only these typed storage operations. No shell
// commands, source code, or tool names from storage replies are interpreted.
import {execFileSync} from 'node:child_process';
import {readFileSync,realpathSync} from 'node:fs';
import {resolve,basename} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createInterface} from 'node:readline';
import files from './ledger-files.cjs';
import host from './ledger-host.cjs';
import writer from './ledger-writer.cjs';
const need=(x,msg)=>{if(!x)throw Error(msg)};
const fingerprint=(path,id,version)=>{
 need(typeof path==='string'&&resolve(path)===path&&realpathSync(path)===path,'invalid local path');
 // Check any existing attributes without modifying them. Missing/unsupported
 // alone requires independent provenance. Denial, conflict or other errors stop.
 const script=`import os,sys,stat,hashlib,json,errno
p,i,v=json.load(sys.stdin)
fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
with os.fdopen(fd,'rb') as f:
 a=os.fstat(fd)
 if not stat.S_ISREG(a.st_mode) or a.st_nlink!=1: raise ValueError()
 pair=[]
 if i is not None:
  for k,value in [('user.library-file-id',i),('user.library-file-version',str(v))]:
   try:
    if os.getxattr(fd,k)!=value.encode(): raise ValueError()
    pair.append(True)
   except OSError as e:
    if e.errno not in (errno.ENODATA,getattr(errno,'ENOATTR',-1),errno.ENOTSUP,errno.EOPNOTSUPP): raise
    pair.append(False)
 h=hashlib.sha256()
 while (b:=f.read(1048576)): h.update(b)
 z=os.fstat(fd)
 if (a.st_size,a.st_mtime_ns,a.st_ctime_ns)!=(z.st_size,z.st_mtime_ns,z.st_ctime_ns): raise ValueError()
 print(json.dumps(dict(sha256=h.hexdigest(),size_bytes=z.st_size,inode=str(z.st_dev)+'/'+str(z.st_ino),attrs=len(pair)==2 and all(pair))))`;
 return JSON.parse(execFileSync('python3',['-I','-c',script],{input:JSON.stringify([path,id??null,version??null]),stdio:'pipe'}));
};
export function office({lookup,materialize,materializeFixed,stage,materializeStage,update,replaceFile,auditPath}){
 need(resolve(auditPath)===auditPath&&typeof lookup==='function'&&typeof materialize==='function','missing provider');
 const proved=new WeakSet(),used=new Set(),uploads=new WeakMap(),methods=new Set();
 const read=async id=>{
  const before=await lookup(id),row=files.targetRow(before,id);
  const raw=await materialize(row.file_id),r=files.batch([id],raw,before)[0],p=r.workspace_path,v=r.current_version_number;
  need(row.name===basename(p)&&!used.has(p),'wrong or reused original');used.add(p);
  const print=fingerprint(p,id,v);
  const match=(f,x)=>{need(x.size_bytes===undefined||x.size_bytes===f.size_bytes,'size mismatch');
   need(x.sha256===undefined||x.sha256===f.sha256,'digest mismatch')};
  match(print,r);
  // A digest on the materialization receipt itself is not independent.
  // Either the registry attests these exact bytes, or a fresh download must
  // be requested by FIXED id alone, not by translating the backing id again.
  if(typeof row.sha256==='string'&&row.sha256===print.sha256)methods.add('registry_digest');
  else if(print.attrs&&r.local_metadata_applied!==false)methods.add('attributes');
  else{
   need(typeof materializeFixed==='function','independent fixed-ID read unavailable');
   const second=files.batch([id],await materializeFixed(id),before)[0],p2=second.workspace_path;
   need(!used.has(p2)&&basename(p2)===row.name,'reused or wrong fixed-ID original');used.add(p2);
   const other=fingerprint(p2,id,v);match(other,second);
   need(other.inode!==print.inode&&other.size_bytes===print.size_bytes&&other.sha256===print.sha256,'independent copies disagree');
   methods.add('independent_fixed_and_backing');
  }
  const after=await lookup(id),latest=files.batch([id],raw,after)[0],again=fingerprint(p,id,v);
  need(latest.current_version_number===v&&again.inode===print.inode&&again.sha256===print.sha256,'original moved');match(again,latest);
  const result=Object.freeze({workspace_path:p,library_file_id:id,current_version_number:v,status:'succeeded',
   local_metadata_applied:print.attrs&&r.local_metadata_applied!==false,sha256:again.sha256});
  proved.add(result);return result;
 };
 const staged = [stage, materializeStage, update].every(fn => typeof fn === 'function');
 const direct = typeof replaceFile === 'function';
 need(!(staged && direct), 'select one versioned connection');
 const writable = direct || staged;
 const replace = direct
  ? files.fileReplacement({lookup, fingerprint, replaceFile})
  : staged && files.replacement({lookup, stage, materializeStage, update, fingerprint});
 const api={exec_command:async({cmd})=>{try{return {exit_code:0,output:execFileSync('/bin/sh',['-c',cmd],{encoding:'utf8',stdio:'pipe'})}}
  catch{return {exit_code:1,output:'local verification failed'}}},ledgerVerifyById:true,
  verifyFilesRead:r=>proved.has(r),verifyFilesUpload:async(p,r)=>{
   const s=uploads.get(r);need(s?.p===p&&fingerprint(p).sha256===s.hash,'upload changed');
   uploads.delete(r);
  },
  mcp__codex_apps__library_replace_library_file:async req=>{
   need(writable,'no conditional update');const sum=fingerprint(req.file).sha256;
   const r=await replace(req);uploads.set(r,{p:req.file,hash:sum});return {structuredContent:r};
  }};
 const h=host(api,read,writer,import.meta.dirname,auditPath);
 return {check:async input=>({...await h.checkAccess(input),status:'checked_read_only',writeAvailable:false,proof:[...methods]}),
  receive:async input=>{
   need(writable&&input.request?.action==='receiveMany','owner receive only');
   await h.checkAccess(input);return h.runWhenFree(input);
  }};
}
// One invocation per check or owner-authorized receive. Keep this process
// running between replies. If interrupted after a write, reconcile separately.
export async function dialogue({mode,input,auditPath,exchange}){
 need(['check','receive','receive-file','receive-upload','receive-managed-upload'].includes(mode),'unsupported mode');
 let seq=0;
 const rpc=kind=>async args=>{
  const n=++seq,reply=await exchange({seq:n,kind,args});
  need(reply?.seq===n&&reply.ok===true&&reply.result,'storage response unavailable');
  return reply.result;
 };
 const callbacks = {auditPath, lookup:rpc('lookup'), materialize:rpc('by_backing_id'), materializeFixed:rpc('by_fixed_id')};
 if (mode === 'receive') {
  Object.assign(callbacks, {stage:rpc('stage_private'), materializeStage:rpc('read_staged'), update:rpc('conditional_update')});
 } else if (mode === 'receive-file') {
  callbacks.replaceFile = rpc('replace_file');
 } else if (mode === 'receive-managed-upload') {
  const upload = rpc('managed_upload');
  callbacks.replaceFile = ({file, library_file_id, expected_current_version}) => upload({operations:[{
   operation:'upload', container_path:file, library_file_id, expected_current_version, overwrite:true
  }]});
 } else if (mode === 'receive-upload') {
  const upload = rpc('replace_upload');
  callbacks.replaceFile = ({file, library_file_id, expected_current_version}) => upload({uploads:[{
   purpose:'replace_library_file', local_path:file, library_file_id, expected_current_version
  }]});
 }
 const ledger = office(callbacks);
 return mode === 'check' ? ledger.check(input) : ledger.receive(input);
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const lines=createInterface({input:process.stdin,terminal:false});
 try{
  const [, ,mode,inputFile,auditPath]=process.argv;
  const input=JSON.parse(readFileSync(inputFile)),it=lines[Symbol.asyncIterator]();
  const out=await dialogue({mode,input,auditPath,exchange:async msg=>{
   process.stdout.write(JSON.stringify(msg)+'\n');
   const line=await it.next();need(!line.done,'private pipe closed');return JSON.parse(line.value);
  }});
  console.log(JSON.stringify({done:true,result:{status:out.status,pending:out.pending,versions:mode==='check'?out.versions:undefined,
   writeAvailable:out.writeAvailable,proof:out.proof,operation:out.operation}}));
 }catch(e){console.log(JSON.stringify({done:true,result:{status:'unconfirmed',reason:e.receiptCode||'check provider, original and operation log'}}));process.exitCode=1}
 finally{lines.close()}
}
