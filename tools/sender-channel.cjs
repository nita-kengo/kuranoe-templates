// V8 host side. The verified code directory and every callback are supplied
// by the host. The shell only receives the path to the installed worker.
// The user request and all receipts travel on the private session after
// the worker has disabled echo. A lost session must never trigger a retry.
module.exports=async function senderChannel({exec,writeStdin,codeDir,read,current,replaceLane,authorize},scope,input){
 const need=ok=>{if(!ok)throw Error('invalid sender channel')};
 const quote=s=>"'"+s.replace(/'/g,"'\\''")+"'";
 const json=JSON.stringify,clone=x=>JSON.parse(json(x));
 const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?
  Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
 const same=(a,b)=>json(canonical(a))===json(canonical(b));
 const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
 let session,id,seq=0,operation,key,wrote=false,failed=false,scopeSent=false;
 const interrupted=()=>({status:wrote?'reconcile':'stopped',retry:false,...(operation?{operation}:{}),...(key?{key}:{})});
 const receipts=new Map(),targets=new Map(),attempts=new Set();
 let request,grant;
 const valid=r=>{
  const prior=receipts.get(r?.id);
  need(prior&&['id','path','version','sha256','backing'].every(k=>r[k]===prior[k]));
 };
 const remember=(expected,r)=>{
  need(r?.id===expected&&typeof r.path==='string'&&r.path&&hex(r.sha256)&&Number.isSafeInteger(r.version)&&r.version>=0);
  receipts.set(expected,clone(r));
  return r;
 };
 const alive=()=>need(Number.isSafeInteger(scope?.expiresAt)&&scope.expiresAt>Date.now());
 async function invoke({kind,args}){
  alive();
  need(Array.isArray(args));
  if(!scopeSent){
   need(kind==='ready'&&seq===1&&args.length===0);
   scopeSent=true;return {scope,input};
  }
  const b=scope.binding;
  const ticket=grant;grant=undefined;
  if(kind==='read'){
   need(args.length===1&&[b.pins.idx,b.pins.org,b.ownerId,...targets.values()].includes(args[0]));
   return remember(args[0],await read(args[0]));
  }
  need(!failed);
  if(kind==='authorize'){
   const [a]=args;
   need(args.length===1&&json(a.scope)===json(scope)&&json(a.input)===json(input)&&hex(a.operation)&&
    a.request?.owner===b.who&&a.request.ownerId===b.ownerId&&(!input.operation||a.operation===input.operation));
   if(input.mode==='send'){
    need(same(a.request.draft,{parents:[],...input.draft})&&same(a.request.progress,input.progress??null));
   }else if(scope.origin.senderReceipt)need(same(a.request,scope.origin.senderReceipt.request));
   operation??=a.operation;request??=a.request;
   need(operation===a.operation&&json(request)===json(a.request));
   if(a.key!==undefined){key??=a.key;need(key===a.key)}
   const ok=await authorize(clone(a))===true;
   alive();
   if(!ok){failed=true;return false}
   if(a.phase==='authorize'){
    const names=request.draft.to,ids=request.recipientIds;
    need(Array.isArray(ids)&&ids.length===names.length&&new Set([...ids,b.ownerId,b.pins.idx,b.pins.org]).size===3+ids.length);
    names.forEach((n,i)=>targets.set(n,ids[i]));
   }
   if(a.target)grant=a;
   return true;
  }
  if(kind==='current'){
   need(args.length===1&&Array.isArray(args[0]));
   args[0].forEach(valid);
   const {rows}=await current(args[0]);
   return {rows};
  }
  need(kind==='replaceLane'&&args.length===4&&ticket&&input.mode!=='inspect');
  const [plan,remote,guards,op]=args,{phase,target}=ticket;
  const destination=phase==='deliver';
  need(op===operation&&ticket.operation===op&&ticket.key&&ticket.key===key&&remote.owner===target&&
   (destination?input.mode!=='finish'&&targets.get(target)===remote.id:
    target===b.who&&remote.id===b.ownerId&&(phase==='confirm'||phase==='reserve'&&input.mode==='send')));
  valid(remote);guards.forEach(valid);
  const expected=[b.pins.idx,b.pins.org,...(destination?[b.ownerId]:phase==='confirm'?[...targets.values()]:[])];
  need(json(guards.map(g=>g.id))===json(expected));
  const p=plan.request,cut=remote.path.lastIndexOf('/'),parent=remote.path.slice(0,cut+1);
  need(plan.phase==='lane'&&plan.action==='send'&&plan.before===remote.sha256&&hex(plan.after)&&
   p.library_file_id===remote.id&&p.expected_current_version===remote.version&&
   p.file.startsWith(parent)&&/^sender-[A-Za-z0-9]{6}\/$/.test(p.file.slice(parent.length,p.file.lastIndexOf('/')+1))&&
   p.file.slice(p.file.lastIndexOf('/')+1)===remote.path.slice(cut+1));
  const marker=json([phase,remote.id]);
  need(!attempts.has(marker));attempts.add(marker);
  alive();wrote=true;
  const saved=await replaceLane(plan,remote,guards,operation);
  need(saved.version===remote.version+1&&saved.sha256===plan.after&&saved.path!==p.file);
  return remember(remote.id,saved);
 }
 const options={yield_time_ms:250,max_output_tokens:100000};
 const exchange=chars=>writeStdin({...options,session_id:session,chars});
 try{
  scope=clone(scope);input=clone(input);alive();
  need([exec,writeStdin,read,current,replaceLane,authorize].every(fn=>typeof fn==='function')&&typeof codeDir==='string'&&codeDir);
  const cmd='exec node --experimental-sqlite --disable-warning=ExperimentalWarning '+quote(codeDir+'/sender-channel.mjs');
  let reply=await exec({...options,cmd,tty:true});
  session=reply.session_id;
  need(Number.isSafeInteger(session));
  for(;;){
   let line=reply.output;
   const until=Date.now()+15000;
   while(!line.trim()||!line.endsWith('\n')){
    need(reply.session_id===session&&Date.now()<until);
    reply=await exchange('\n');line+=reply.output;
   }
   need(!line.trim().includes('\n'));
   const msg=JSON.parse(line);
   id??=msg.id;
   need(hex(id)&&msg.id===id&&msg.seq===++seq);
   if(msg.kind==='done'){
    if(reply.session_id===session){
     reply=await exchange('');
     need(!reply.output);
    }
    need(reply.exit_code===0&&scopeSent);
    session=undefined;
    const r=msg.result;
    need(['verified','already_sent','checked','reconcile','stopped'].includes(r.status)&&
     (!r.operation||r.operation===operation)&&(!key||r.key===key));
    if(failed&&r.status!=='reconcile')return interrupted();
    if(r.status==='verified'||r.status==='already_sent'||r.status==='checked')
     need(operation&&operation===r.operation&&r.key&&(wrote||input.mode!=='send'||r.status==='already_sent'));
    return r;
   }
   need(reply.session_id===session);
   const answer={kind:'reply',id,seq,ok:false};
   try{answer.value=await invoke(msg);answer.ok=true}
   catch{failed=true}
   reply=await exchange(json(answer)+'\n');
  }
 }catch{
  if(Number.isSafeInteger(session)){
   try{await exchange('{"kind":"abort"}\n')}catch{}
  }
  return interrupted();
 }
};
