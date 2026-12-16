// Local maintenance command and CI check. No ledger, account or network access.
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import policy from './project-policy.cjs';
const path=file=>resolve(import.meta.dirname,file);
const read=file=>readFileSync(path(file),'utf8').replaceAll('\r\n','\n');
const code='handover-flow.cjs',test='handover-flow.test.mjs';
const contract=/^\/\/ handover-reviewed [0-9a-f]{64}$/m;
const sections={
 'PROJECT-RULES.md':['R01 ','R02 ','R04 ','R08 ','R12 ','R14 ','R16 ','R17 ','R19 ','R20 ','R10 ','R21 ','R22 '],
 'WORK-LEDGER.md':['自部署台帳の事前移行','送信元別採番の照合','順次進行','DEV-048 便37','廃止部門の送り状','担当リポジトリの照合','組織図と索引の自動同期','担当の引継ぎと検証','取締役会自身のスレ交代',
  '「次」の短い共通入口','新スレの直通URL','権限移行前の未確定送信','分離環境の直接投稿','新設部門の登録','定型往復の継続許可','組織図の即時更新','担当記録と復元','改名通知'],
 'SENDER-MIGRATION.md':['旧索引のまま各部署で事前移行する','ホストからの接続'],
 '../COMMON-DEVELOPMENT.md':['省略コマンドと業務改善室の順次進行','3. 受信箱に記載する運用手順と書式','ThreadDeckの宛先同期','新環境で開発スレと受信箱を立ち上げる','DEV-048　引き継ぎ・組織図点検・送信結果の確認'],
 '../START-HERE.md':['省略コマンドと台帳の事前移行','4. 最初の1往復を試す','新しい部門・アプリを追加するとき','担当を継ぐ場合の最初の確認','DEV-048　複数の変更をまとめる'],
 '../BACKUP-RESTORE.md':['順次進行とヘルプの復元','優先受領の復元確認','部署別台帳の世代保存と切戻し','スレ交代・部門新設の復旧'],
 '../AGENTS.md':['スレ交代手順を改訂するとき']
};
function section(src,name){
 const rows=src.split('\n'),matches=rows.flatMap((r,i)=>/^#{2,4} /.test(r)&&r.replace(/^#+ /,'').startsWith(name)?[i]:[]);
 assert.equal(matches.length,1,'手順節の欠落・重複 '+name);
 const i=matches[0],depth=rows[i].indexOf(' ');
 let j=i+1;
 while(j<rows.length&&!new RegExp('^#{1,'+depth+'} ').test(rows[j]))j++;
 return rows.slice(i,j).join('\n').trimEnd();
}
export function fingerprint(get=read){
 const parts=Object.entries(sections).map(([file,names])=>{
  const src=get(file);return [file,...names.map(n=>section(src,n))];
 });
 return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
const files=[code,test,'turn.cjs','turn-call.cjs','chat-post.cjs','ledger-lanes.mjs',
 'ledger-lanes.test.mjs','chat-post.test.mjs','project-policy.test.mjs','WORK-LEDGER.md'];
function line(get){
 const hits=[...section(get('PROJECT-RULES.md'),'R16 ').matchAll(/交代時は「([^」]+)」/gu)];
 assert.equal(hits.length,1,'R16 交代時の文面を確認');
 const s=hits[0][1];
 // A literal only. Do not let Markdown introduce JS syntax, controls or markup.
 assert(/^スレ、[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー、。]{1,100}$/u.test(s),'定型文を個別に確認');
 assert.equal(policy.directoryCaller('確認用'+s),'確認用','取締役会の受信判定を修正');
 return s;
}
export function checkHandover(get=read){
 const suffix=line(get),stamp='// handover-reviewed '+fingerprint(get);
 for(const file of files)assert(get(file).includes(suffix),'交代文の更新漏れ '+file);
 for(const file of [code,test])assert.equal(get(file).match(contract)?.[0],stamp,'交代手順と実装・試験を再照合 '+file);
 return stamp;
}
// On a revision compare against the existing reviewed files as well. A digest
// update alone is not a program or test change.
export function checkRevision(before,after=read){
 if(!contract.test(before(code))||before(code).match(contract)[0]===after(code).match(contract)?.[0])return;
 const changed=names=>names.some(f=>{
  const clean=s=>s.replace(contract,'').replace(/^\s*\/\/.*$/gm,'').replace(/\s/g,'');
  return clean(before(f))!==clean(after(f));
 });
 assert(changed([code,'turn.cjs','turn-call.cjs','turn-view.mjs','turn-bundle.py','chat-post.cjs','chat-step.cjs','handover-link.mjs',
  'role.mjs','ledger-lanes.mjs','work-ledger.mjs','ledger-host.cjs','project-policy.cjs','ledger-overview.mjs']),'交代処理の実装を更新');
 assert(changed([test,'role.test.mjs','ledger-lanes.test.mjs','chat-post.test.mjs','handover.test.mjs','project-policy.test.mjs']),'交代処理の試験を更新');
}
export function checkBase(){
 const {BASE_SHA:b,HEAD_SHA:h}=process.env;
 if(![b,h].every(x=>/^[0-9a-f]{40}$/.test(x))||b===h||/^0+$/.test(b))return;
 const git=(...args)=>execFileSync('git',args,{cwd:import.meta.dirname,encoding:'utf8',maxBuffer:4*1024*1024});
 assert.equal(git('rev-parse','HEAD').trim(),h,'検査対象の版を確認');
 // Newly installed checker has no prior marker.
 if(!git('ls-tree','--name-only',b,'--',code).trim())return;
 checkRevision(f=>git('show',b+':tools/'+f));
}
function sync(){
 const suffix=line(read),old=read(code).match(/body:successor\+'(スレ、[^'\n]+)'/)?.[1];
 assert(old,'既存文面を確認');
 const pending=new Map(),get=f=>pending.get(f)??read(f);
 for(const f of files)pending.set(f,read(f).replaceAll(old,suffix));
 const stamp='// handover-reviewed '+fingerprint(get);
 for(const f of [code,test])pending.set(f,get(f).replace(contract,stamp));
 checkHandover(get);
 for(const [file,value] of pending)if(value!==read(file))writeFileSync(path(file),value);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 if(process.argv[2]==='--reviewed')sync();
 console.log(checkHandover());
}
