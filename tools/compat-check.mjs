// Pure selection and disposable local checks. Never read operational files here.
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync,execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {checkHandover,checkBase} from './handover-check.mjs';
import gate from './ledger-release.cjs';
const dir=import.meta.dirname;
const text=name=>readFileSync(join(dir,name),'utf8');
const known=readdirSync(dir).filter(p=>/\.test\.(?:mjs|cjs)$/.test(p)).sort();
const groups=[
 {roles:gate.required.map(r=>r.role),files:['task-origin.cjs','directory-text.cjs','task-relay.cjs','efficiency.mjs','series.mjs','handover-flow.cjs','handover-check.mjs','chat-post.cjs','chat-step.cjs','rename.mjs','role.mjs','repository-directory.cjs','handover-link.mjs','handover-auto.mjs','project-policy.cjs','record-input.cjs','workbench-policy.cjs','workbench-engine.cjs','model-assist.cjs','awb-context.cjs','reuse-check.cjs','turn-call.cjs','turn.cjs','turn-view.mjs','owner-evidence.mjs','turn-bundle.py','program-pack.py','work-start.cjs','programs.py','ledger-read.py'],all:true},
 {roles:['signal','poll'],files:['ledger-watch.cjs','ledger-watch-host.cjs'],tests:['ledger-watch','save-check','ledger-alert']},
 {roles:['directory','publisher'],files:['ledger-overview.mjs','workspace.mjs'],tests:['handover','inbox-check','ledger-overview','save-check']},
 {roles:['risk','service','lab','signal','poll'],files:['ledger-host.cjs','ledger-bridge.cjs','ledger-writer.cjs','save-check.mjs'],tests:['handover','save-check','direct-ledger','ledger-alert','ledger-watch','ledger-lanes']},
 {roles:['directory','publisher'],files:['ledger-host.cjs','ledger-bridge.cjs','ledger-writer.cjs','save-check.mjs'],tests:['handover','save-check']},
 {roles:['backup'],files:['ledger-backup.py'],tests:['save-check','ledger-runtime','sender-backup']},
 {roles:['directory','publisher','risk','service','lab','signal','poll'],files:['ledger-alert.py','ledger-alert-host.cjs'],tests:['ledger-alert','save-check','inbox-check']},
 {roles:['signal','poll','directory','publisher','risk','service','lab'],files:['inbox-check.mjs','overview-check.mjs','ledger-files.cjs','ledger-files-session.mjs'],tests:['inbox-check','handover','ledger-overview','thread-inbox-overview','save-check']},
 {roles:gate.required.map(r=>r.role),files:['sender-shape.mjs','sender-stage.mjs','sender-id.mjs','sender-channel.cjs','sender-directory.mjs','sender-cutover-host.cjs','sender-channel.mjs','sender-cutover.mjs','sender-benchmark.mjs','sender-adapter.mjs','sender-migration.mjs','sender-delivery.mjs','sender-overview.mjs','ledger-runtime.mjs','work-ledger.mjs','direct-ledger.mjs','ledger-lanes.mjs','ledger-parallel.mjs','ledger-delta.mjs','thread-inbox.mjs','workspace.mjs','ledger-release.cjs','reuse-ci.cjs','compat-check.mjs'],all:true}
];
export function plan(paths){
 const tests=new Set(['compat-check.test.mjs','ledger-runtime.test.mjs']),roles=new Set();
 let all=!paths.length;
 for(const path of paths){
  const match=groups.filter(g=>g.files.some(f=>'tools/'+f===path));
  if(!match.length||match.some(g=>g.all)){all=true;break}
  for(const g of match){
   for(const n of g.roles)roles.add(n);
   for(const t of g.tests)tests.add(t+'.test.mjs');
  }
 }
 return {all,roles:all?gate.required.map(x=>x.role):[...roles].sort(),tests:all?known:[...tests].sort()};
}
export function contracts(){
 checkHandover();checkBase();
 const names=new Set(gate.required.map(r=>r.role));
 const files=new Set(groups.flatMap(g=>g.files));
 for(const g of groups){
  for(const r of g.roles)assert(names.has(r),r);
  for(const t of g.tests||[])assert(known.includes(t+'.test.mjs'),t);
 }
 for(const r of names)assert(groups.some(g=>g.roles.includes(r)),r);
 for(const file of files){
  assert(existsSync(join(dir,file)),file);
  for(const [,dep] of text(file).matchAll(/(?:from\s*|import\s*\(\s*|require\(\s*)['"]\.\/([^'"]+)['"]/g))
    assert(files.has(dep),'unregistered dependency '+dep);
 }
 for(const file of readdirSync(dir).filter(f=>/^(?:ledger-|sender-|direct-ledger|work-ledger|thread-inbox|workspace|save-check|overview-check|inbox-check)/.test(f)&&/\.(?:mjs|cjs|py)$/.test(f)&&!f.endsWith('.test.mjs')))
  assert(files.has(file),'register '+file);
 const flow=text('../.github/workflows/ledger-check.yml');
 for(const v of gate.matrix)assert(flow.includes("'"+v+"'"),v);
 for(const s of ['ledger-runtime.mjs','--experimental-sqlite','dev048-ledger-compat'])assert(flow.includes(s),s);
 for(const file of ['WORK-LEDGER.md','../COMMON-DEVELOPMENT.md','../START-HERE.md'])
  for(const api of ['ledger-bridge.cjs','ledger-alert-host.cjs'])assert(text(file).includes(api),file+' '+api);
 assert(text('../BACKUP-RESTORE.md').includes('22.12'));
 JSON.parse(text('../shared-changes.json'));
}
function changes(){
 const {BASE_SHA:base,HEAD_SHA:head}=process.env;
 if(![base,head].every(v=>/^[0-9a-f]{40}$/.test(v))||base===head)return [];
 try{
  if(execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()!==head)return [];
  return execFileSync('git',['diff','--no-renames','--name-only','-z',base,head],{encoding:'utf8'}).split('\0').filter(Boolean);
 }catch{return []}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 contracts();
 const p=plan(process.argv[2]==='--ci'?changes():[]);
 console.log(JSON.stringify(p));
 const r=spawnSync(process.execPath,['--experimental-sqlite','--disable-warning=ExperimentalWarning','--test',...p.tests.map(f=>join(dir,f))],{stdio:'inherit'});
 process.exitCode=r.status??1;
}
