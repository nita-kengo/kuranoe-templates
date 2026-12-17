'use strict';
// A trusted scheduler supplies the registration and observed run. Re-read the
// pinned directory pair on every transition, including immediately before a
// click. Keep observations, authority and the notification text separate.
const step=require('./chat-step.cjs');
const stop=reason=>({status:'stopped',reason,retry:false});
async function relay(input){
 try{
  if(!input||Object.keys(input).some(k=>!['origin','privateDir','readDirectory','notice','event'].includes(k)))
   return stop('scope');
  const {origin,privateDir,readDirectory,notice,event}=input;
  if(origin?.kind!=='scheduled'||typeof readDirectory!=='function')return stop('origin');
  const bound=structuredClone({origin,privateDir,notice,event});
  const {index,tree}=await readDirectory();
  return step.relay({...bound,index,tree});
 }catch{return stop('unverified')}
}
module.exports=relay;
// Split hosts pass one newly verified pair per invocation. The caller must
// never use the browser observation itself as the source of these facts.
if(require.main===module){
 (async()=>{
  const {index,tree,...input}=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
  console.log(JSON.stringify(await relay({...input,readDirectory:async()=>({index,tree})})));
 })().catch(()=>console.log(JSON.stringify(stop('validation'))));
}
