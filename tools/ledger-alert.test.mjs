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
