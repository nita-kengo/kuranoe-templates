// Loaded by the authenticated host. Never accept a plan, target ID, path,
// lease, metadata or callback from the user's action. No retries after CAS.
module.exports=async function cutoverHost(io,scope,input){
 const need=x=>{if(!x)throw Error('unverified cutover')};
 const json=JSON.stringify,clone=x=>JSON.parse(json(x));
 const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
 const file=r=>r.path.split('/').pop();
 const ref=r=>({id:r.id,version:r.version,sha256:r.sha256,file:file(r)});
 const quote=x=>"'"+x.replace(/'/g,"'\\''")+"'";
 let attempted=false,operation;
 try{
  scope=clone(scope);input=clone(input);
  const {binding:b,origin:o,stamp}=scope,{action}=input;
  const owner=['migrate','restore'].includes(action),write=action!=='inspect';
  need(json(Object.keys(input))==='["action"]'&&(owner||b.who==='開発統括'&&
   ['inspect','prepare','activate','pause','resume','rollback'].includes(action)));
  need(hex(stamp)&&o.kind==='manual'&&o.designatedOwner===b.who&&o.conversationUrl===b.url&&
   !o.acting&&!o.stopped&&!o.revoked&&!o.test&&!o.quoted&&!o.inEnvelope&&!o.awaitingNumber&&
   !o.appointment&&!o.succession&&!b.pending&&!b.titleHint&&(!b.confirmedUrl||b.confirmedUrl===b.url));
  const {read,current,replaceLane,exec,codeDir,authorize,fence,backup}=io;
  need([read,current,exec,authorize,fence].every(x=>typeof x==='function')&&
   (!write||typeof replaceLane==='function')&&typeof codeDir==='string'&&codeDir.length>0);
  const args={scope,action};
  let lease;
  const active=()=>need(Number.isSafeInteger(lease.expiresAt)&&lease.expiresAt>Date.now());
  async function checkFence(){
   const f=clone(await fence(clone(args)));
   need(f.authenticated===true&&f.publishing===false&&hex(f.token)&&hex(f.epoch)&&
    (!write||f.legacyStopped===true&&f.writesStopped===true&&f.backupsVerified===true));
   if(lease)need(json({...lease,expiresAt:0})===json({...f,expiresAt:0}));
   lease=f;active();
  }
  async function invoke(mode,s,params={}){
   active();
   const cmd='node --experimental-sqlite --disable-warning=ExperimentalWarning '+quote(codeDir+'/sender-cutover.mjs')+
    ' '+mode+" <<'CUTOVER'\n"+json({s,lease,...params})+"\nCUTOVER";
   const result=await exec({cmd,yield_time_ms:30000,max_output_tokens:50000});
   need(result.exit_code===0&&!result.session_id);active();
   return JSON.parse(result.output);
  }
  async function fetch(id){
   need(typeof id==='string'&&id.trim()===id&&id.length);
   const r=clone(await read(id));
   need(r.id===id&&Number.isSafeInteger(r.version)&&r.version>=0&&hex(r.sha256)&&
    typeof r.path==='string'&&r.path.startsWith('/')&&file(r));
   return {id,version:r.version,sha256:r.sha256,path:r.path,...(r.backing?{backing:r.backing}:{})};
  }
  async function latest(required){
   const {rows}=await current(clone(required));
   need(Array.isArray(rows)&&rows.length===required.length);
   return Promise.all(required.map(async r=>{
    const hits=rows.filter(v=>v.id===r.id),m=hits[0];
    need(hits.length===1&&m.file===file(r)&&m.version===r.version);
    if(m.sha256===undefined||m.sha256===null)need(json(ref(await fetch(r.id)))===json(ref(r)));
    else need(m.sha256===r.sha256);
    return ref(r);
   }));
  }
  await checkFence();
  const [base,tree]=await Promise.all([fetch(b.pins.idx),fetch(b.pins.org)]);
  const s={who:b.who,url:b.url,ownerId:b.ownerId,pins:b.pins,source:o,stamp,action,base,tree};
  const inventory=await invoke('inventory',s);
  const ids=[...inventory.ids,...inventory.counters];
  need(new Set([base.id,tree.id,...ids]).size===ids.length+2&&inventory.ids.includes(b.ownerId));
  const entries=await Promise.all(ids.map(fetch)),all=[base,tree,...entries];
  s.rows=entries.slice(0,inventory.ids.length);s.counters=entries.slice(inventory.ids.length);
  const remote=owner?s.rows.find(r=>r.id===b.ownerId):base;
  const approved=await invoke('intent',s);
  operation=approved.operation;
  need(hex(operation)&&approved.target===remote.id&&approved.who===b.who&&approved.url===b.url&&
   approved.ownerId===b.ownerId&&approved.action===action&&approved.stamp===stamp&&approved.token===lease.token&&
   json(approved.refs)===json(all.map(ref))&&json(approved.assignments)===json(lease.assignments));
  const grant=async()=>need(await authorize(clone({...approved,scope}))===true);
  await grant();
  if(action==='restore'){
   const old=inventory.backup;
   need(old.id===b.ownerId&&hex(old.sha256)&&Number.isSafeInteger(old.version)&&typeof backup==='function');
   s.backup=clone(await backup(old.id,old.version,old.sha256));
   need(s.backup.id===b.ownerId&&s.backup.version===old.version&&s.backup.sha256===old.sha256);
  }
  const plan=await invoke('plan',s,{approved,live:await latest(all)});
  if(!write){
   await checkFence();await latest(all);
   need(!plan.request&&['legacy','prepared','active','read-only'].includes(plan.phase));
   return {status:'checked',...plan};
  }
  const p=plan.request,parent=remote.path.slice(0,remote.path.lastIndexOf('/')+1);
  need(plan.phase==='lane'&&plan.action===action&&plan.operation===operation&&plan.token===lease.token&&
   plan.before===remote.sha256&&hex(plan.after)&&plan.before!==plan.after&&json(plan.guards)===json(approved.refs)&&
   p.library_file_id===remote.id&&p.expected_current_version===remote.version&&p.file.startsWith(parent)&&
   /^cutover-[a-zA-Z0-9]{6}\/$/.test(p.file.slice(parent.length,p.file.lastIndexOf('/')+1))&&
   p.file.slice(p.file.lastIndexOf('/')+1)===file(remote));
  await checkFence();await grant();
  const verified=await invoke('verify',s,{approved,plan,live:await latest(all)});
  need(json(verified)===json(plan));
  await checkFence();await grant();active();
  const guards=all.filter(r=>r.id!==remote.id);
  attempted=true;
  const saved=await replaceLane(clone(plan),clone(remote),clone(guards),operation);
  need(saved.id===remote.id&&saved.version===remote.version+1&&saved.sha256===plan.after&&saved.path!==p.file);
  const got=await fetch(remote.id);
  need(got.version===remote.version+1&&got.sha256===plan.after&&file(got)===file(remote)&&got.path!==p.file);
  if(owner)s.rows[s.rows.indexOf(remote)]=got;else s.base=got;
  await checkFence();
  const result=await invoke('readback',s,{approved,plan,live:await latest([s.base,tree,...s.rows,...s.counters])});
  need(result.status==='verified');
  return {status:'verified',action,operation,phase:result.phase,version:got.version};
 }catch{
  return {status:attempted?'reconcile':'stopped',retry:false,...(hex(operation)?{operation}:{})};
 }
};
