// For the authorized browser host only. No cookies, network API or page code.
// Send one exact approved message. A recorded click must never be retried blindly.
function chatPost(browser,existingTab,defaultRecheck) {
 const directory=typeof directoryText!=='undefined'?directoryText:require('./directory-text.cjs');
 const jobs=new Map(),locks=new Set();
 function posted(snapshot,body,includeLegacy=true){
  const request=directory.parse(body);
  const candidates=[body];
  if(includeLegacy&&body===directory.reply)candidates.push('完了せり');
  if(includeLegacy&&request&&!request.legacy)candidates.push(body.split('\n')[0]);
  return history(snapshot).some(row=>{
   if(candidates.some(candidate=>exact(row,candidate)))return true;
   const paragraphs=row.split('\n').map(line=>line.replace(/^- (?:generic|paragraph|text): /u,''));
   return candidates.includes(paragraphs.join('\n'));
  });
 }
 function verifiedPair(p,kind){
  const f=p.facts;
  return p.policy==='R16'&&p.direction===kind&&f?.allowed===true&&f.identityChecked===true&&
   f.historyClear===true&&f.url===p.url&&f.source===p.source&&f.title===p.title&&
   /^DEV-033\/[1-9]\d*$/.test(f.key)&&p.key===f.key+':'+(kind==='response'?'board-response':kind+'-to-board');
 }
 const pattern=/^https:\/\/chatgpt\.com\/g\/(g-p-[0-9a-f]{32})(?:-[a-z0-9-]+)?\/c\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
 function validate(permit) {
  const {key,url,title,body,authorized,source,waitMs=180000}=permit;
  const request=directory.parse(body);
  const pair=request&&!request.legacy&&body===directory.request(request.name,request.initial);
  if(pair&&(!verifiedPair(permit,request.initial?'appointment':'handover')||
     permit.facts.requester!==request.name||request.initial&&(!permit.delivered||permit.purpose!=='appointment')))
   throw Error('invalid directory permit');
  if(body===directory.reply&&(!verifiedPair(permit,'response')||!permit.published||permit.purpose!=='response'))
   throw Error('invalid response permit');
  const m=pattern.exec(url),a=pattern.exec(source);
  if(!m||!a||a[1]!==m[1]||a[2]===m[2]||authorized!==true||!key||
     ![pair?request.name:body,title].every(x=>typeof x==='string'&&x&&x===x.trim()&&!/[\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(x))||
     !Number.isSafeInteger(waitMs)||waitMs<100||waitMs>300000)throw Error('invalid permit');
  return {m,a,fingerprint:JSON.stringify([source,url,title,body])};
 }
 // Predecessor recovery must recheck its pending operation before each
 // browser action. A direct submit cannot perform those ledger checks.
 const reserved=p=>p?.policy==='R17'||p?.purpose==='predecessor'||
  typeof p?.key==='string'&&p.key.startsWith('predecessor:')||
  typeof p?.body==='string'&&p.body.includes('の未確定送信について、前任スレで原要求と予約・全宛先の記録を照合してください。');
 // The bundled host injects the same deny list as the installed Node host.
 // Standalone browser transfers still reject explicit automatic task markers.
 const originCheck=typeof taskOrigin!=='undefined'?taskOrigin:
  typeof module!=='undefined'&&typeof module.require==='function'?module.require('./task-origin.cjs'):null;
 const reservedRelay=p=>p?.purpose==='task-relay'||p?.kind==='scheduled'||p?.origin?.kind==='scheduled'||
  p?.automatic===true||p?.automation===true||p?.auxiliary===true||p?.generated===true||p?.generatedByTask===true||
  p?.name==='システム障害・利用制限監視室'||originCheck?.isAuxiliary(p?.name,p?.url,p)||
  originCheck?.isAuxiliary(p?.owner,p?.source,p?.origin,p?.taskRegistry)||
  typeof p?.key==='string'&&p.key.startsWith('relay:')||
  typeof p?.body==='string'&&p.body.startsWith('【自動連絡');
 function submit(permit,{recheck=defaultRecheck}={}) {
  if(reservedRelay(permit))throw Error('invalid permit: use verified task relay');
  if(reserved(permit))throw Error('use verified predecessor steps');
  const {key,url,title,body,authorized,source,waitMs=180000}=permit;
  const {m,fingerprint}=validate(permit);
  const response=body===directory.reply;
  if(response&&typeof recheck!=='function')throw Error('directory recheck required');
  if(jobs.has(key)){
   const old=jobs.get(key);
   if(old.fingerprint!==fingerprint)throw Error('key conflict');
   return old.ticket;
  }
  if(locks.has(m[2]))throw Error('destination busy');
  locks.add(m[2]);
  const events=[],start=Date.now(),ticket={events},log=state=>{
   events.push([state,Date.now()-start]);ticket.state=state;return state;
  };
  let cancelled=false;
  ticket.cancel=()=>{cancelled=true};
  jobs.set(key,{fingerprint,ticket});
  ticket.done=(async()=>{
   let clicked=false;
   try{
    log('opening');
    const tab=existingTab??await browser.tabs.new();ticket.tab=tab;
    if(!existingTab)await tab.goto(url);
    const p=tab.playwright,box=p.getByRole('textbox',{name:'Work with ChatGPT',exact:true});
    const stop=p.getByRole('button',{name:'Stop',exact:true}),send=p.getByRole('button',{name:'Send',exact:true});
    const same=async()=>{
     const v=pattern.exec(await tab.url());
     return v?.[1]===m[1]&&v[2]===m[2]&&await tab.title()===title;
    };
    if(existingTab&&!await same())return log('wrong_target');
    // A board response follows the same destination through transient locks.
    // Wait only before the single click. A changed draft never becomes ours.
    if(response){
     const ready=async filled=>{
      const expected=filled?body:'';
      while(!cancelled){
       if(!await same())return 'wrong_target';
       if(posted(await p.domSnapshot(),body))return 'already_visible';
       const busy=await stop.isVisible();
       const visible=await box.isVisible();
       if(visible&&(await box.innerText({timeoutMs:4000})).trim()!==expected)
        return filled?'review_draft':'draft';
       if(!busy&&visible&&await box.isEnabled()&&(!filled||await send.isVisible()&&await send.isEnabled())){
        if(!await recheck(permit))return 'review';
        if(!await same())return 'wrong_target';
        if(posted(await p.domSnapshot(),body))return 'already_visible';
        if(cancelled)return 'cancelled';
        if(await stop.isVisible()||!await box.isVisible()||!await box.isEnabled())continue;
        if((await box.innerText({timeoutMs:4000})).trim()!==expected)return 'review_draft';
        if(filled&&(!await send.isVisible()||!await send.isEnabled()))continue;
        if(!await same())return 'wrong_target';
        return cancelled?'cancelled':null;
       }
       if(ticket.state!=='waiting')log('waiting');
       const start=Date.now();
       try{
        if(busy)await stop.waitFor({state:'hidden',timeoutMs:8000});
        else if(!visible)await box.waitFor({state:'visible',timeoutMs:8000});
        else await new Promise(resolve=>setTimeout(resolve,2000));
       }catch(e){
        if(Date.now()-start<7975||!/(?:timeout|timed out|time limit|タイムアウト)/i.test(String(e)))throw e;
       }
       ticket.slices=(ticket.slices??0)+1;
      }
      return 'cancelled';
     };
     const before=await ready(false);
     if(before)return log(before);
     log('ready');
     await box.fill(body,{timeoutMs:5000});
     const after=await ready(true);
     if(after)return log(after);
    }else{
     await box.waitFor({state:'visible',timeoutMs:25000});
     if(!await same())return log('wrong_target');
     if(posted(await p.domSnapshot(),body))return log('already_visible');
     if(await stop.isVisible()){
      log('waiting');
      // Some hosts end a single UI wait after about 15 seconds. Only
      // resume an elapsed slice with a still-busy, verified destination.
      const deadline=Date.now()+waitMs;
      while(true){
       const start=Date.now(),slice=Math.min(8000,deadline-start);
       if(slice<=0){ticket.reason='deadline';return log('wait_stopped')}
       try{await stop.waitFor({state:'hidden',timeoutMs:slice});break}
       catch(e){
        const elapsed=Date.now()-start;
        if(elapsed<slice-25||!/(?:timeout|timed out|time limit|タイムアウト)/i.test(String(e))){
         ticket.reason='wait_error';return log('wait_stopped');
        }
        if(!await same())return log('wrong_target');
        if(Date.now()>=deadline){ticket.reason='deadline';return log('wait_stopped')}
        if(!await stop.isVisible())break;
        ticket.slices=(ticket.slices??0)+1;
       }
      }
     }
     if(!await same()||await stop.isVisible()||!await box.isEnabled())return log('not_ready');
     if((await box.innerText({timeoutMs:4000})).trim())return log('draft');
     if(posted(await p.domSnapshot(),body))return log('already_visible');
     log('ready');
     await box.fill(body,{timeoutMs:5000});
     await send.waitFor({state:'visible',timeoutMs:6000});
     if(!await same()||await stop.isVisible()||!await send.isEnabled()||
        (await box.innerText({timeoutMs:3000})).trim()!==body)return log('review_draft');
    }
    clicked=true;log('sending');
    await send.click({timeoutMs:5000});
    try{await p.getByText(body,{exact:true}).waitFor({state:'visible',timeoutMs:20000})}catch{}
    if(!await same()||!posted(await p.domSnapshot(),body,false))return log('uncertain');
    return log('posted');
   }catch{return log(clicked?'uncertain':ticket.state==='waiting'?'wait_stopped':'review')}
   finally{locks.delete(m[2])}
  })();
  return ticket;
 }
 // Require a separate, live host permit for the exact proposed destination
 // and line. An envelope, a title, or a successful delivery alone never posts.
 function handoverPermit({status,key,post},permit){
  if(reservedRelay(permit)||reservedRelay(post)||status!=='delivered'||!/^DEV-033\/[1-9]\d*$/.test(key)||!post||
     post.key!==key+':handover-to-board'||directory.parse(post.body)?.initial!==false||
     !['source','url','body'].every(field=>post[field]===permit?.[field])||permit?.authorized!==true)
   throw Error('invalid handover permit');
  return {...permit,key:post.key};
 }
 submit.handover=(receipt,permit)=>submit(handoverPermit(receipt,permit));
 submit.reservedRecovery=reserved;
 // Pure checks shared with the split host. No browser access or submission.
 submit.validate=(permit,receipt)=>{
  if(reservedRelay(permit))throw Error('invalid permit: use verified task relay');
  const input=receipt?handoverPermit(receipt,permit):permit;
  const {m,a,fingerprint}=validate(input);
  return {key:input.key,fingerprint,project:a[1],from:a[2],to:m[2]};
 };
 submit.sameTarget=(url,actual)=>{
  const m=pattern.exec(url),v=pattern.exec(actual);
  return !!(m&&v&&v[1]===m[1]&&v[2]===m[2]);
 };
 // The visible window can slide after a click. Match a unique, whole user
 // turn, never a quoted reply, the composer, or the number of visible rows.
 const opened=new Map(),used=new Set();
 function history(snapshot){
  const blocks=snapshot.split(/^\s*- heading "(?:You said:|あなた:|あなた：|あなたの発言:)"[^\n]*\n/mu).slice(1);
  return blocks.map(block=>block.split(/^\s*- heading "(?:ChatGPT said:|ChatGPT:|ChatGPT：|ChatGPT の発言:)"/mu)[0]
   .split('\n').map(l=>l.trim().replace(/ \[ref=[^\]]+\]/g,''))
   .filter(l=>/^- (?:generic|paragraph|text): .+/u.test(l)).join('\n'));
 }
 function mark(rows){
  // A consistency check, never a credential. Ignore changing UI handles.
  let h=14695981039346656037n;
  for(const c of JSON.stringify(rows))h=BigInt.asUintN(64,(h^BigInt(c.codePointAt(0)))*1099511628211n);
  return {count:rows.length,digest:h.toString(16).padStart(16,'0')};
 }
 const exact=(row,body)=>['generic','paragraph','text'].some(k=>
  row==='- '+k+': '+body||row==='- '+k+': '+JSON.stringify(body));
 // Called only from the Node host. In a separated host the same authorization
 // and durable state machine run via task-relay.cjs, never from a UI permit.
 submit.relayTarget=(url,actual)=>{
  const id=/^https:\/\/chatgpt\.com\/c\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(url)?.[1];
  return !!id&&(actual===url||pattern.exec(actual)?.[2]===id);
 };
 submit.relay=async host=>{
  const fail=reason=>({status:'stopped',reason,retry:false});
  if(typeof require!=='function'||!host||Object.hasOwn(host,'event'))return fail('split_host_required');
  let issued=false;
  try{
   const relay=require('./task-relay.cjs');
   const next=(type,token,screen)=>relay({...host,event:{type,token,screen}});
   const a=await relay(host);
   if(a.status!=='browser'||a.action!=='inspect')return a;
   const {url,body}=a;
   const tab=existingTab??await browser.tabs.new();
   if(!existingTab)await tab.goto(url);
   const p=tab.playwright,box=p.getByRole('textbox',{name:'Work with ChatGPT',exact:true});
   const stop=p.getByRole('button',{name:'Stop',exact:true}),send=p.getByRole('button',{name:'Send',exact:true});
   const title=await tab.title();
   const same=async()=>submit.relayTarget(url,await tab.url())&&await tab.title()===title;
   if(!await same())return fail('wrong_target');
   await box.waitFor({state:'visible',timeoutMs:25000});
   const observe=async proof=>{
    if(!await same())return {complete:false};
    const rows=history(await p.domSnapshot());
    const screen={tab:tab.id,title,url:await tab.url(),users:rows.length,matches:rows.filter(r=>exact(r,body)).length,
     complete:rows.length>0&&rows.every(Boolean)&&await same(),lastUser:exact(rows.at(-1),body)?body:null};
    if(!proof&&screen.complete){
     const draft=await box.innerText({timeoutMs:4000});
     Object.assign(screen,{draft:draft===''||draft===body?draft:null,busy:await stop.isVisible(),
      enabled:await box.isEnabled(),sendEnabled:draft===body&&await send.isEnabled()});
    }
    return screen;
   };
   const first=await observe(false);
   const b=await next('observed',a.token,first);
   if(b.status!=='browser'||b.action!=='fill')return b;
   const ready=async draft=>{
    const v=await observe(false);
    return v.complete&&v.users===first.users&&v.matches===0&&!v.busy&&v.enabled&&v.draft===draft&&
      (!draft||v.sendEnabled)&&await same();
   };
   if(!await ready(''))return fail('changed');
   await box.fill(body,{timeoutMs:5000});
   await send.waitFor({state:'visible',timeoutMs:6000});
   const c=await next('filled',b.token,await observe(false));
   if(c.status!=='browser'||c.action!=='click_once')return c;
   if(!await ready(body))return fail('changed');
   issued=true;
   await send.click({timeoutMs:5000});
   try{await p.getByText(body,{exact:true}).waitFor({state:'visible',timeoutMs:15000})}catch{}
   return await next('verify',c.token,await observe(true));
  }catch{return issued?{status:'uncertain',retry:false,readOnly:true}:fail('unavailable')}
 };
 submit.series=async task=>{
  const {kind,token,source,url,body,run,number,baseline}=task;
  const id=/^https:\/\/chatgpt\.com\/c\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(url)?.[1];
  const fail=reason=>({type:'error',reason,token});
  if(!id||reservedRelay(task)||source!=='業務改善室'||!task.name||task.name==='ThreadDeck'||typeof body!=='string'||!/^次 \/\/ [0-9]{8}-[0-9]{6}-[0-9A-F]{8}$/u.test(body)||
     !run||!token||!Number.isSafeInteger(number)||number<1||
     !['open','send','history'].includes(kind)||used.has(token))return fail('invalid');
  used.add(token);
  const key=JSON.stringify([run,number,url]);
  let clicked=false;
  try{
   const tab=opened.get(key)??existingTab??await browser.tabs.new();
   if(!opened.has(key)&&!existingTab)await tab.goto(url);
   const p=tab.playwright,box=p.getByRole('textbox',{name:'Work with ChatGPT',exact:true});
   const same=async()=>{
    const current=await tab.url();
    return current===url||new RegExp('^https://chatgpt[.]com/g/g-p-[a-f0-9]{32}(?:-[a-z0-9-]+)?/c/'+id+'$').test(current);
   };
   const stop=p.getByRole('button',{name:'Stop',exact:true}),send=p.getByRole('button',{name:'Send',exact:true});
   // During a turn the composer may be hidden entirely. A disabled or
   // missing composer alone is not proof of a running turn.
   const busy=async()=>{
    if(!await stop.isVisible())return null;
    if(!await same())return fail('wrong_target');
    opened.delete(key);
    return {...fail('busy'),notExecuted:true};
   };
   try{await box.waitFor({state:'visible',timeoutMs:25000})}
   catch(e){
    if(e?.code==='BROWSER_RESET'||kind==='history')throw e;
    return await busy()??fail('transport');
   }
   if(!await same())return fail('wrong_target');
   const rows=()=>p.domSnapshot().then(history);
   const occurrences=rs=>rs.filter(row=>exact(row,body)).length;
   const proof=async()=>{
    const after=await rows();
    if(!await same())return fail('wrong_target');
    const matches=occurrences(after);
    if(matches>1)return fail('duplicate');
    if(matches!==1)return null;
    opened.delete(key);
    return {type:'posted',before:baseline.digest,body,matches,token};
   };
   if(kind==='history'){
    try{return await proof()??fail('history')}
    catch(e){
     if(e?.code==='BROWSER_RESET')throw e;
     return fail(await same()?'history':'wrong_target');
    }
   }
   const running=await busy();
   if(running)return running;
   if(!await box.isEnabled())return fail('disabled');
   if((await box.innerText({timeoutMs:4000})).trim())return fail('draft');
   const before=await rows();
   if(!before.length||!before.every(Boolean))return fail('history');
   if(occurrences(before))return fail('duplicate');
   if(kind==='open'){
    opened.set(key,tab);
    return {type:'ready',baseline:mark(before),token};
   }
   if(!baseline||mark(before).digest!==baseline.digest)return fail('history');
   const started=await busy();
   if(started)return started;
   if(!await same())return fail('wrong_target');
   if(!await box.isEnabled()||(await box.innerText({timeoutMs:4000})).trim())return fail('draft');
   await box.fill(body,{timeoutMs:5000});
   await send.waitFor({state:'visible',timeoutMs:6000});
   if(!await same()||await stop.isVisible()||!await send.isEnabled()||
      (await box.innerText({timeoutMs:3000})).trim()!==body)return fail('draft');
   const finalRows=await rows();
   if(occurrences(finalRows))return fail('duplicate');
   if(mark(finalRows).digest!==baseline.digest||!await same())return fail('history');
   clicked=true;
   await send.click({timeoutMs:5000});
   let confirmed=await proof();
   if(!confirmed){
    // A timeout here only means the UI has not confirmed delivery yet.
    try{await p.getByText(body,{exact:true}).waitFor({state:'visible',timeoutMs:15000})}
    catch(e){if(e?.code==='BROWSER_RESET')throw e}
    confirmed=await proof();
   }
   return confirmed??{type:'uncertain',token};
  }catch(e){
   if(e?.code==='BROWSER_RESET')throw e;
   return clicked?{type:'lost',token}:fail('transport');
  }
 };
 return submit;
}
module.exports=chatPost;
