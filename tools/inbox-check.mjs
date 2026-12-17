// Private, read-only inbox check. The caller resolves the operator independently.
// Never trust old metadata as the live observation. No receipt authorizes a write.
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync,lstatSync,realpathSync} from 'node:fs';
import {join,resolve,dirname,basename} from 'node:path';
import {pathToFileURL} from 'node:url';
import files from './ledger-files.cjs';
import origin from './task-origin.cjs';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {sameDirectory} from './workspace.mjs';
import {parseKey,senderCodes} from './sender-id.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const get=p=>JSON.parse(readFileSync(p,'utf8'));
const need=(ok,reason)=>{if(!ok)throw Error(reason)};
const names={idx:'Kuranoe-Work-Index.json',org:'Kuranoe-Organization-Tree.md'};
const valid=v=>v&&typeof v.id==='string'&&v.id.length>0&&Number.isSafeInteger(v.version)&&v.version>=0;

// Compare latest metadata by stable file ID, even if an upload temporarily changed the name.
export function refresh(saved,latest){
 if(!Array.isArray(latest)){
  const rows=(latest?.structuredContent?.structuredContent??latest?.structuredContent??latest)?.results;
  need(Array.isArray(rows),'metadata');
  latest=rows.map(x=>({id:x.library_file_id,version:/^(0|[1-9][0-9]*)$/.test(String(x.version_id))?Number(x.version_id):NaN}));
 }
 need(Object.keys(saved).length===3,'receipt count');
 const changed=[];
 for(const [key,v] of Object.entries(saved)){
  need(valid(v),'local receipt');
  const hits=latest.filter(x=>x?.id===v.id);
  need(hits.length===1&&valid(hits[0])&&hits[0].version>=v.version,'missing, ambiguous or older metadata');
  if(hits[0].version!==v.version)changed.push(key);
 }
 return changed;
}

// Reopen the verified local file every time. The history view joins the mail,
// recipient and receipt journal. Do not fetch originals or jobs for an empty inbox.
function verifyHistory(path,d,index){
 need(!['-wal','-shm','-journal'].some(s=>existsSync(path+s)),'not a closed snapshot');
 const db=new DatabaseSync(path,{readOnly:true});
 try{
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
  const ids=db.prepare('SELECT id,owner FROM identity').all();
  need(ids.length===1&&ids[0].owner===d.name&&ids[0].id===sha(d.name).slice(0,16),'wrong owner');
  need(db.prepare('SELECT count(*) n FROM inbox').get().n===d.pending,'inbox changed');
  const mode=index.senderMode;
  if(mode)need(mode.schema===1&&['prepared','active','draining','read-only'].includes(mode.phase),'unknown sender mode');
  const codes=mode&&senderCodes(index.departments,mode.assignments,mode.prior);
  // Keep the numeric archive fast. A nonnumeric key requires the sender's
  // fixed-ID assignment, including for a receipt from a previous month.
  for(const m of db.prepare(`SELECT m.key,m.job,m.seq,m.sender,m.source FROM route r JOIN mail m USING(key)
   WHERE r.direction='in' AND m.key<>m.job||'/'||m.seq`).all()){
   const k=parseKey(m.key);
   need(codes&&Object.hasOwn(codes,m.sender)&&codes[m.sender]===k.code&&m.source==='direct'&&
    m.job!=='DEV-033'&&m.job===k.job&&m.seq===k.number,'sender key mismatch');
  }
  const stats=db.prepare(`SELECT count(*) n,
   count(CASE WHEN r.recipient=? AND m.key IS NOT NULL AND m.seq>0 AND (EXISTS(
    SELECT 1 FROM history h WHERE h.key=r.key AND h.job=m.job AND h.seq=m.seq
      AND h.recipient=r.recipient AND h.month GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]'
      AND substr(h.month,6,2) BETWEEN '01' AND '12') OR EXISTS(
    SELECT 1 FROM inbox i WHERE i.key=r.key AND i.recipient=r.recipient
    )) THEN 1 END) confirmed
   FROM route r LEFT JOIN mail m USING(key) WHERE r.direction='in'`).get(d.name);
  need(stats.n===stats.confirmed&&stats.n===d.incoming&&stats.n===d.received+d.pending,'monthly history mismatch');
 }finally{db.close()}
}

// For the initial observation, receipts come from fresh downloads of the fixed
// project files and the owner's DB. For a repeat, supply the earlier local stamp
// and an independent fresh batch of latest IDs and versions.
export async function check(dir,owner,url,receipts,{latest,next=false,originals}={}){
 const keys=['idx','org',owner],first=latest===undefined;
 need(owner&&url&&new Set(keys).size===3&&keys.every(k=>valid(receipts[k]))&&
  new Set(keys.map(k=>receipts[k].id)).size===3,'incomplete receipts');
 const pinned=Object.fromEntries(keys.map(k=>[k,receipts[k]]));
 if(!first){
  const changed=refresh(pinned,latest);
  if(changed.length)return {report:{status:'refresh',files:changed}};
 }
 const stamp=Object.create(null);
 function load(k,path){
  if(originals){
   need(basename(originals[k].path)===basename(path),'original file name');
   path=originals[k].path;
  }
  const raw=readFileSync(path),sum=sha(raw),v=pinned[k];
  need(first&&v.sha256===undefined||v.sha256===sum,'local copy changed');
  stamp[k]={id:v.id,version:v.version,sha256:sum};
  return raw;
 }
 const raw=JSON.parse(load('idx',join(dir,names.idx)));
 const text=load('org',join(dir,names.org)).toString('utf8');
 let index=raw,tree=text;
 if(raw.operation?.action==='syncDirectory'){
  try{
   const {directoryView}=await import('./ledger-overview.mjs');
   ({index,tree}=directoryView(raw,text,stamp));
  }catch{throw Error('update pending')}
 }
 need(index.mode==='direct'&&index.cutover?.at,'cutover');
 const ds=index.departments,d=ds.find(x=>x.name===owner);
 need(!origin.isAuxiliary(owner,url,d,index.taskRegistry),'自動生成スレは受信対象外');
 need(d&&d.url===url&&/^https:\/\/chatgpt\.com\/c\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(url),'conversation');
 need(sameDirectory(index,tree)&&stamp.org.version>=Number(index.org_version)&&
   (stamp.org.version!==Number(index.org_version)||stamp.org.sha256===index.org_sha256),'directory');
 for(const k of ['url','name','file','library_file_id'])need(ds.filter(x=>x[k]===d[k]).length===1,'ambiguous '+k);
 let verified;
 if(index.lanes){
  const {hydrate}=await import('./ledger-lanes.mjs');
  const path=originals?.[owner].path??join(dir,d.file);
  verified=hydrate(index,d,{...pinned[owner],path,sha256:pinned[owner].sha256??sha(readFileSync(path))}).row;
  Object.assign(d,verified);
  for(const x of ds)if(x.anchor&&x!==d)x.version=x.anchor.version;
 }
 const changes=index.operation?.changes;
 if(index.operation)need(Array.isArray(changes)&&changes.length&&changes.every(c=>c?.name!==owner&&
   ds.some(x=>x.name===c?.name&&x.library_file_id===c.id&&x.file===c.file)),'update pending');
 need(d.file==='Kuranoe-Work-'+sha(owner).slice(0,16)+'.sqlite'&&d.library_file_id===pinned[owner].id&&
  d.version===pinned[owner].version,'ledger version');
 const path=join(dir,d.file);
 load(owner,path);
 need(stamp[owner].sha256===d.sha256,'ledger hash');
 need(Array.isArray(d.pendingKeys)&&d.pending===d.pendingKeys.length&&
  d.cases===new Set(d.pendingKeys.map(x=>x.split('/')[0])).size&&
  Number.isSafeInteger(d.received)&&d.received>=0&&d.incoming===d.pending+d.received,'summary');
 verifyHistory(path,d,index);
 if(d.pending||next){
  const {read}=await import('./direct-ledger.mjs');
  const full=read(index,dir,owner,url,verified);
  const current=full.retired?full.closed:full.pending;
  need(!full.updating&&JSON.stringify(current.map(m=>m.key))===JSON.stringify(d.pendingKeys),'pending keys');
  if(full.retired)return {stamp,report:{owner,pending:0,letters:[],retired:true,closed:full.closed,...(next?{jobs:[]}:{})}};
  return {stamp,report:{owner,pending:d.pending,letters:full.pending,...(next?{jobs:full.jobs}:{})}};
 }
 return {stamp,report:{owner,pending:0}};
}

// The host supplies three independent, freshly verified transfer receipts.
// No staging, local stamp, mail body or writable database is needed here.
export async function checkOriginals({who,url,ownerId,pins,base,tree,ledger}){
 need(base.id===pins.idx&&tree.id===pins.org&&ledger.id===ownerId,'fixed file IDs');
 const originals={idx:base,org:tree,[who]:ledger};
 for(const v of Object.values(originals))need(/^[0-9a-f]{64}$/.test(v.sha256),'missing digest');
 const {report}=await check(dirname(ledger.path),who,url,originals,{originals});
 return {status:'checked',owner:who,pending:report.pending,versions:[base.version,tree.version,ledger.version]};
}

// Standalone diagnostic for hosts that can materialize files and run Node
// but cannot inject exec_command. Never construct a writer or a save receipt.
// The caller supplies the native receipts and a fresh, independent latest list.
export async function inspectLocal({who,url,ownerId,pins,receipts,latest}){
 need(typeof who==='string'&&who,'owner');
 const fixed=[pins.idx,pins.org,ownerId],keys=['index','tree','own_ledger'];
 need(new Set(fixed).size===3&&fixed.every(x=>typeof x==='string'&&x),'fixed file IDs');
 // A native files receipt identifies backing bytes, not the Library item.
 // Use the independent live registry for the crosswalk before opening a path.
 const list=files.receipts(receipts);
 const native=list.some(x=>x&&('path' in x||('file_id' in x&&!('workspace_path' in x))));
 if(native){
  receipts=files.batch(fixed,receipts,latest);
  // batch has already independently verified every version against latest.
  // Preserve its numeric counter for opaque provider revision tokens.
  latest=receipts.map(x=>({id:x.library_file_id,version:x.current_version_number}));
 }else{
  files.receipts(latest); // Check provider status in the original wrappers and rows.
  receipts=list;
 }
 need(receipts.length===3,'three originals');
 const originals=[],evidence={};
 let partial=false;
 for(const [i,id] of fixed.entries()){
  const hits=receipts.filter(x=>x?.library_file_id===id);
  need(hits.length===1,'ambiguous receipt');
  const r=hits[0],path=r.workspace_path,version=r.current_version_number;
  need(!r.isError&&r.success!==false&&(r.status===undefined||r.status==='succeeded')&&
    typeof path==='string'&&path.startsWith('/')&&resolve(path)===path&&
    Number.isSafeInteger(version)&&version>=0,'invalid transfer');
  const f=lstatSync(path);
  need(f.isFile()&&f.nlink===1&&realpathSync(path)===path&&
    (r.file_name===undefined||basename(path)===r.file_name)&&
    (r.size_bytes===undefined||r.size_bytes===f.size),'invalid local original');
  const expected=[names.idx,names.org,'Kuranoe-Work-'+sha(who).slice(0,16)+'.sqlite'][i];
  need(basename(path)===expected,'wrong original');
  const attrs=new Set();
  for(const attr of r.xattrs??[]){
   need(!attrs.has(attr.name),'duplicate attribute');attrs.add(attr.name);
   if(attr.name==='user.library-file-id')need(attr.value===id,'conflicting ID');
   if(attr.name==='user.library-file-version')need(String(attr.value)===String(version),'conflicting version');
  }
  const pair=JSON.parse(execFileSync('python3',['-I',join(import.meta.dirname,'ledger-alert.py'),'probe'],
   {input:JSON.stringify([path,id,version]),encoding:'utf8',stdio:['pipe','pipe','pipe']}));
  for(const label of ['id','version']){
   need(['match','missing','unsupported'].includes(pair[label]),'attribute conflict or error');
   if(pair[label]!=='match')partial=true;
  }
  if(r.local_metadata_applied===false)partial=true;
  evidence[keys[i]]=pair;
  const sum=sha(readFileSync(path));
  need(r.sha256===undefined||r.sha256===sum,'digest mismatch');
  originals.push({id,version,path,sha256:sum});
 }
 const [base,tree,ledger]=originals;
 need(refresh({base,tree,ledger},latest).length===0,'version changed');
 const result=await checkOriginals({who,url,ownerId,pins,base,tree,ledger});
 return {...result,status:partial?'content_only':'checked_read_only',writeAvailable:false,...(native?{identitySource:'provider_mapping'}:{}),evidence};
}

// Reuse unchanged bytes only if the earlier stamp still matches them. The
// changed files must have actual acquisition receipts matching the latest batch.
export async function reload(dir,owner,url,stamp,latest,fetched,next=false){
 const required=refresh(stamp,latest),merged={...stamp};
 need(Object.keys(fetched).length===required.length,'refresh set');
 for(const key of required){
  const v=fetched[key];
  need(valid(v)&&v.id===stamp[key].id&&v.version>stamp[key].version,'wrong replacement');
  merged[key]=v;
 }
 need(refresh(merged,latest).length===0,'version moved during refresh');
 return check(dir,owner,url,merged,{next});
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  if(process.argv.length===3&&process.argv[2]==='local-access'){
   const {checkRuntime}=await import('./ledger-runtime.mjs');
   need((await checkRuntime()).ok,'runtime');
   console.log(JSON.stringify(await inspectLocal(get(0))));
  }else if(process.argv.length===3&&process.argv[2]==='access'){
   console.log(JSON.stringify(await checkOriginals(get(0))));
  }else{
   const args=process.argv.slice(2),next=args.at(-1)==='--next';
   if(next)args.pop();
   const [mode,dir,owner,url,source,target,receipts,output]=args;
   need((mode==='reload'&&args.length===8)||(['open','again'].includes(mode)&&args.length===6),'usage');
   const {stamp,report}=mode==='reload'
    ?await reload(dir,owner,url,get(source),get(target),get(receipts),next)
    :await check(dir,owner,url,get(source),mode==='again'?{next,latest:get(target)}:{next});
   if(mode!=='again')writeFileSync(output||target,JSON.stringify(stamp),{mode:0o600,flag:'wx'});
   if(owner==='開発統括')report.alerts='別途確認必須（ledger-alert-host.cjs の atBoundary）';
   console.log(JSON.stringify(report));
   if(report.status==='refresh')process.exitCode=2;
  }
 }catch(e){
  console.log(JSON.stringify({status:'unconfirmed',reason:e.receiptCode||e.code||'verify input and use full read'}));
  process.exitCode=1;
 }
}
