// One short-lived process per dispatch. Only the host holds connector
// credentials. No persisted requests, detached processes or shell data.
import {randomBytes} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {dispatchSender} from './sender-adapter.mjs';

async function serve(){
 const {stdin,stdout}=process;
 // Switch off terminal echo and canonical input limits before asking the
 // host for any data. Non-interactive test harnesses use ordinary pipes.
 if(stdin.isTTY)stdin.setRawMode(true);
 const id=randomBytes(32).toString('hex');
 let seq=0,deadline=Date.now()+15000,buffer='',pending,broken=false;
 const write=message=>new Promise((resolve,reject)=>{
  stdout.write(JSON.stringify({...message,id,seq})+'\n',e=>e?reject(e):resolve());
 });
 function stop(){
  broken=true;
  const p=pending;pending=null;
  if(p){clearTimeout(p.timer);p.reject(Error('closed'))}
 }
 stdin.setEncoding('utf8');
 stdin.on('end',stop).on('error',stop).on('data',chunk=>{
  buffer+=chunk;
  while(buffer.includes('\n')){
   const pos=buffer.indexOf('\n'),line=buffer.slice(0,pos);
   buffer=buffer.slice(pos+1);
   if(!line)continue; // Poll while a response is in transit.
   try{
    const msg=JSON.parse(line);
    if(!pending||msg.kind!=='reply'||msg.id!==id||msg.seq!==seq||typeof msg.ok!=='boolean')return stop();
    const p=pending;pending=null;clearTimeout(p.timer);
    if(!msg.ok)p.reject(Error('host callback refused'));
    else p.resolve(msg.value);
   }catch{return stop()}
  }
 });
 function ask(kind,args){
  if(broken||pending||Date.now()>=deadline)throw Error('closed');
  seq++;
  return new Promise((resolve,reject)=>{
   pending={resolve,reject,timer:setTimeout(stop,Math.min(deadline-Date.now(),120000))};
   write({kind,args}).catch(stop);
  });
 }
 let result={status:'stopped',retry:false};
 try{
  const {scope,input}=await ask('ready',[]);
  if(!Number.isSafeInteger(scope?.expiresAt)||scope.expiresAt<=Date.now())throw Error('expired');
  deadline=scope.expiresAt;
  // dispatchSender reads the registry and directory concurrently. Put
  // every call on one ordered stream with one outstanding callback.
  let tail=Promise.resolve();
  const bridge=kind=>(...args)=>{
   const call=tail.then(()=>ask(kind,args));
   tail=call.catch(()=>{});
   return call;
  };
  const io=Object.fromEntries(['read','current','replaceLane','authorize'].map(k=>[k,bridge(k)]));
  result=await dispatchSender(io,scope,input);
 }catch{}
 stop();
 seq++;
 await write({kind:'done',result});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
 serve().then(()=>process.exit(0),()=>process.exit(1));
