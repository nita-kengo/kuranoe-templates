// Test-only substitute for the executor's process sessions. No Library calls.
// Use pipes for the worker. A non-tty command goes to the ordinary test host.
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
export function senderMockExec(fallback,pty=false){
 const sessions=new Map();
 let next=1;
 function close(){
  for(const {child} of sessions.values())child.kill();
  sessions.clear();
 }
 function receive(s){
  return new Promise((resolve,reject)=>{
   assert(!s.wait);
   const timer=setTimeout(()=>{s.child.kill();reject(Error('mock worker timeout'))},15000);
   s.wait=()=>{
    if(s.exit===undefined&&(!s.text.endsWith('\n')||s.text.startsWith('{"kind":"done",')))return;
    clearTimeout(timer);
    const result={output:s.text};
    if(s.exit===undefined)result.session_id=s.id;
    else{result.exit_code=s.exit;sessions.delete(s.id)}
    s.text='';s.wait=null;resolve(result);
   };
   s.wait();
  });
 }
 async function exec_command(options){
  if(!options.tty)return fallback(options);
  const [command,...args]=pty?['/usr/bin/script','-qefc',options.cmd,'/dev/null']:['/bin/sh','-c',options.cmd];
  const child=spawn(command,args,{stdio:['pipe','pipe','pipe']});
  const s={child,id:next++,text:''};
  sessions.set(s.id,s);
  child.stdout.setEncoding('utf8').on('data',chunk=>{s.text+=chunk;s.wait?.()});
  child.stderr.resume();
  child.on('close',code=>{s.exit=code??1;s.wait?.()});
  child.stdin.on('error',()=>{});
  return receive(s);
 }
 async function write_stdin({session_id,chars}){
  const s=sessions.get(session_id);
  assert(s);
  if(chars&&s.exit===undefined)s.child.stdin.write(chars);
  return receive(s);
 }
 return {exec_command,write_stdin,close};
}
