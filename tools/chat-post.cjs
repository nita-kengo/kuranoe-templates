// For the authorized browser host only. No cookies, network API or page code.
// Send one exact approved line. A recorded click must never be retried blindly.
function chatPost(browser,existingTab) {
 const jobs=new Map(),locks=new Set();
 function posted(snapshot,body) {
  return snapshot.split('heading "You said:"').slice(1).some(s=>
   s.split('heading "ChatGPT said:"')[0].split('\n').some(l=>
    ['- generic: '+body,'- paragraph: '+body,'- generic: '+JSON.stringify(body)].includes(l.trim())));
 }
 function submit({key,url,title,body,authorized,source,waitMs=180000}) {
  const pattern=/^https:\/\/chatgpt\.com\/g\/(g-p-[0-9a-f]{32})(?:-[a-z0-9-]+)?\/c\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
  const m=pattern.exec(url),a=pattern.exec(source);
  if(!m||!a||a[1]!==m[1]||a[2]===m[2]||authorized!==true||!key||
     ![body,title].every(x=>typeof x==='string'&&x&&x===x.trim()&&!/[\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(x))||
     !Number.isSafeInteger(waitMs)||waitMs<100||waitMs>300000)throw Error('invalid permit');
  const fingerprint=JSON.stringify([source,url,title,body]);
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
    clicked=true;log('sending');
    await send.click({timeoutMs:5000});
    await p.getByText(body,{exact:true}).waitFor({state:'visible',timeoutMs:20000});
    if(!await same()||!posted(await p.domSnapshot(),body))return log('uncertain');
    return log('posted');
   }catch{return log(clicked?'uncertain':ticket.state==='waiting'?'wait_stopped':'review')}
   finally{locks.delete(m[2])}
  })();
  return ticket;
 }
 // Require a separate, live host permit for the exact proposed destination
 // and line. An envelope, a title, or a successful delivery alone never posts.
 submit.handover=({status,key,post},permit)=>{
  if(status!=='delivered'||!/^DEV-033\/[1-9]\d*$/.test(key)||!post||
     post.key!==key+':handover-to-board'||!post.body?.endsWith('スレ、引継いたします。更新願います。')||
     !['source','url','body'].every(field=>post[field]===permit?.[field])||permit?.authorized!==true)
   throw Error('invalid handover permit');
  return submit({key:post.key,url:post.url,source:post.source,body:post.body,title:permit.title,authorized:true});
 };
 return submit;
}
module.exports=chatPost;
