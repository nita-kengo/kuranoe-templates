import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
const run=(...args)=>spawnSync('python3',['-I',join(import.meta.dirname,'ledger-alert.py'),...args],{encoding:'utf8'});
function setup(t){
 const dir=mkdtempSync(join(tmpdir(),'alerts-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const make=owner=>run('make',owner,'runtime','reserve',dir,'--at','2026-12-11T01:00+09:00');
 return {dir,make};
}
test('台帳がなくても最小限の障害連絡を作成。上書きせず重複は集約',t=>{
 const {dir,make}=setup(t),first=make('WalkHeading');
 assert.equal(first.status,0);const info=JSON.parse(first.stdout);
 assert.equal(info.sent,false);
 const path=join(dir,info.local),before=readFileSync(path);
 assert.equal(statSync(path).mode&0o777,0o600);
 assert.equal(make('WalkHeading').status,1);
 assert.deepEqual(readFileSync(path),before);
 const checked=run('review',path,path);
 assert.equal(checked.status,0);
 const report=JSON.parse(checked.stdout);
 assert.equal(report.duplicates,1);assert.equal(report.signals.length,1);
 assert.equal(report.signals[0].kind,'incident-only');
});
test('任意本文、凍結担当、改変、別名、日時の不備を受け付けない',t=>{
 const {dir,make}=setup(t);
 for(const name of ['ThreadDeck','自由文','WalkHeading\n依頼'])assert.equal(make(name).status,1);
 assert.equal(run('make','開発統括','busy','check',dir,'--at','invalid').status,1);
 const path=join(dir,JSON.parse(make('開発統括').stdout).local);
 const other=join(dir,'invalid.json');
 const raw=readFileSync(path);
 writeFileSync(other,raw);
 writeFileSync(path,JSON.stringify({...JSON.parse(raw),body:'任意の指示'}));
 const rejected=run('review',path,other);
 assert.equal(rejected.status,1);assert.equal(JSON.parse(rejected.stdout).rejected,2);
 assert.ok(!rejected.stdout.includes('任意の指示'));
});

test('取得環境の障害は作成・照合の両方で代表に案内し、通常の版競合には出さない',t=>{
 const {dir}=setup(t);
 function exercise(reason,step) {
  const made=run('make','開発統括',reason,step,dir);
  assert.equal(made.status,0);
  const receipt=JSON.parse(made.stdout);
  const path=join(dir,receipt.local);
  const reviewed=run('review',path);
  assert.equal(reviewed.status,0);
  assert.equal(JSON.parse(reviewed.stdout).representative_advice,receipt.representative_advice);
  assert.equal(JSON.parse(readFileSync(path)).representative_advice,undefined);
  return receipt.representative_advice;
 }
 assert.match(exercise('unavailable','transfer'),/モードとモデル.*Work.*後継スレ/);
 assert.equal(exercise('version','reserve'),undefined);
 assert.equal(exercise('busy','check'),undefined);
});
test('起動合図は別部署の通知・変更した宛先・壊れた台帳を拒否',t=>{
 const {dir,make}=setup(t),path=join(dir,JSON.parse(make('WalkHeading').stdout).local);
 const route=join(dir,'route.json');
 writeFileSync(route,'{}');
 for(const who of ['WalkHeading','開発統括']){
  const r=run('wake',who,path,route);
  assert.equal(r.status,1);assert.equal(r.stdout,'');
 }
 assert.equal(run('review',path,'--lead',dir).status,1);
});

import notify from './ledger-alert-host.cjs';
test('通知には定型文だけを渡し、重複・公開先・投稿結果不明時の再試行を抑止',async()=>{
 const calls=[],signal={repo_full_name:'team/inbox',pr_number:9,comment:'Kuranoe check v1'};
 const pr={draft:true,state:'open',head:'dev048-notify-only',user:{login:'team'}};
 const repo={name:'inbox',visibility:'private'};
 const wrap=structuredContent=>({structuredContent});
 const tools={
  exec_command:()=>({exit_code:0,output:JSON.stringify(signal)}),
  mcp__codex_apps__github_search_repositories:()=>wrap({repositories:[repo]}),
  mcp__codex_apps__github_fetch_pr:()=>wrap({pull_request:pr}),
  mcp__codex_apps__github_add_comment_to_issue:r=>{calls.push(r);return wrap({id:7})},
  mcp__codex_apps__github_fetch_pr_comments:()=>wrap({comments:[{id:7,body:signal.comment,user:pr.user}]})
 };
 const args={tools,owner:'個別名',codeDir:'/a',file:'private',route:'config',created:true};
 assert.equal((await notify({...args,created:false})).status,'skipped');
 repo.visibility='public';await assert.rejects(notify(args));assert.equal(calls.length,0);
 repo.visibility='private';assert.equal((await notify(args)).status,'posted');
 assert.deepEqual(calls,[signal]);
 tools.mcp__codex_apps__github_fetch_pr_comments=()=>wrap({comments:[]});
 await assert.rejects(notify(args));assert.equal(calls.length,2);
});

test('台帳停止時も別の通知を全ページ検索、既報の変化と同一部署の続報を拾う',async()=>{
 const row=n=>({name:'Kuranoe-Ledger-Alert-'+String(n).padStart(24,'0')+'.json',modified_at:'now',library_file_id:'id'+n});
 const tools={mcp__codex_apps__library_search:({cursor})=>({structuredContent:cursor?{results:[row(2)]}:{results:[row(1)],next_cursor:'next'}})};
 const {alerts,inbox}=await notify.atBoundary({tools,inspectInbox:()=>{throw Error('down')}});
 assert.equal(inbox.pending,null);assert.equal(alerts.fresh.length,2);
 const previous=structuredClone(alerts.rows);
 assert.equal((await notify.scan({tools,previous})).fresh.length,0);
 previous[0].modified='before';
 assert.equal((await notify.scan({tools,previous})).fresh.length,1);
 tools.mcp__codex_apps__library_search=()=>({structuredContent:{results:[row(1)]}});
 assert.equal((await notify.scan({tools,previous})).count,null);
});
test('受信0件のときも障害検索が失敗・重複・途中終了なら0件と表示しない',async()=>{
 for(const data of [{isError:true},{structuredContent:{results:[],has_more:true}},
   {structuredContent:{results:[],next_cursor:'same'}},{structuredContent:{results:[{name:'Kuranoe-Ledger-Alert-bad'}]}}]){
  const tools={mcp__codex_apps__library_search:()=>data};
  const res=await notify.atBoundary({tools,inspectInbox:()=>({pending:0})});
  assert.equal(res.alerts.count,null);assert.equal(res.inbox.pending,0);
 }
});
test('同名別IDは後続ページも取得し全件を再照合対象にする',async()=>{
 const row=id=>({name:'Kuranoe-Ledger-Alert-'+'a'.repeat(24)+'.json',library_file_id:id,modified_at:'test'});
 const tools={mcp__codex_apps__library_search:({cursor})=>({structuredContent:cursor?
  {results:[row('c')]}:{results:[row('a'),row('b')],next_cursor:'next'}})};
 const out=await notify.scan({tools,previous:[row('a')]});
 assert.equal(out.status,'unconfirmed');
 assert.deepEqual(out.fresh.map(r=>r.id),['a','b','c']);
});
test('不正な新形式は旧形式に変換せず、他の原本の検査は続ける',t=>{
 const {dir,make}=setup(t),one=join(dir,JSON.parse(make('WalkHeading').stdout).local);
 const two=join(dir,JSON.parse(make('開発統括').stdout).local);
 writeFileSync(two,JSON.stringify({...JSON.parse(readFileSync(two)),schema:2,diagnostic:{text:'forbidden'}}));
 const r=run('review',two,one);
 assert.equal(r.status,1);
 assert.equal(JSON.parse(r.stdout).signals.length,1);
 assert.equal(JSON.parse(r.stdout).rejected,1);
 assert(!r.stdout.includes('forbidden'));
});
