// Compile data, never evaluate Markdown as code. The same compiler is used in
// CI, the immutable turn installation and the standalone classifier.
'use strict';
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const directory=require('./directory-text.cjs');
const sourceName='PROJECT-RULES.md';
const read=()=>fs.readFileSync(path.join(__dirname,sourceName),'utf8');
const check=(ok,where)=>{if(!ok)throw Error('正本参照・自動処理停止 '+where)};
const scopes='常時 着任 常時 着任 設定 実機 一覧 台帳 常時 一覧 送信 常時 常時 次 次 送信 着任 方針 常時 常時 順次進行 コマンド'.split(' ');
const required=['名乗りを最初の一文 見出しより先に 現行担当記録 未確認を未登録と答えない 自スレ名 本人の最新指定 推測で名乗らない 全スレで常時 着手前・作業中・再開時 停止や本人への質問より先に 過去の会話 登録情報を照合 権限を別に確認','作業フォルダのハッシュ 他の識別値は収集しない 重複値だけ 現行担当記録 保存・再読後',
 '着手前 停止・範囲指定','追加の「次」は不要','設定先ごと 非公開 新規スレ','受付状況 自動デバッガ 返送漏れ',
 '現行URL リンク未確認','版・ハッシュ 代理受領 旧Google文書 未確定','単独 選択','全担当分 読み取り専用 0件扱いしない 事前移行の進捗 未確認',
 '3案件 必須返信','回答前 未確認 月別受領履歴 現在のタスクに具体的に役立ち、かつ優先度が高い 自部署宛て 両方の理由 1便ずつ priorityOpen priorityReceive 受領と内容の確認に限り','単独 送り状本文','登録順 返信全文 保留 現任 自部署の台帳だけを事前移行 版指定で保存・再読 従来の案件別採番','受領履歴 追加分',
 '予約 再読 未送信 下書き 継続して許可する 都度確認せず 停止・取消 更新完了せり 書き込めるまで待つ lanes.schema=1 lanes.schema=2 senderMode.schema=1 senderMode.phase=active DEV-033 案件と送信元ごと 通常書き込みを禁止 親便のキー全体','初回 専用スレ 重複登録 会話一覧 会話ID・正式名・本人発言 確認中 既存届は再送しない 現任の後継が照合・自己承認','未反映 正本','代理受領 本人判断待ち 凍結解除',
 'turn.begin 正本 〈組織図ID〉 〈索引ID〉','単独発言 順次進行 自室の台帳だけを事前移行 最新の「1」を一度取得 未受領0件を含む 業務改善室自身 凍結中の部署 表示順 10分以上 再送せず','単独発言 コマンド --help --? 判定表'];
const byId=n=>'R'+String(n).padStart(2,'0');
const stages={R01:'role',R21:'series',R22:'help',R09:'overview',R13:'next',R12:'start/end',R15:'after',R19:'protect',R14:'receive',R16:'send',R10:'read-only',R08:'bind'};
function compile(source){
 check(typeof source==='string'&&!/[\r\u0000\u202a-\u202e\u2066-\u2069]/u.test(source)&&source.endsWith('\n'),'文字形式');
 const [title,...chunks]=source.trimEnd().split('\n\n## ');
 check(title==='# 全スレ共通指示の日本語正本','見出し');
 const rules={},trace=[],routes=Object.create(null);
 let line=3;
 for(const block of chunks){
  const m=/^([RX]\d\d) (\S+) ([^\s#]+)\n\n([^#]+)$/u.exec(block);
  check(m,'構文 L'+line);
  const [,id,scope,name,body]=m;
  check(!rules[id]&&body===body.trim()&&!body.includes('\n\n')&&body.endsWith('。'),id+' 重複または空行');
  let action=stages[id]||'show';
  if(id==='R01')check(/全スレで常時.*停止や本人への質問より先に.*過去の会話.*登録情報を照合する。.*権限を別に確認して元の依頼を続ける。/u.test(body),'担当確認の順序');
  if(id.startsWith('R')){
   const n=Number(id.slice(1))-1;
   check(scopes[n]===scope&&required[n].split(' ').every(s=>body.includes(s)),id+' 適用先・必須条件');
  }else{
   // An optional entry can add an exact, unambiguous, non-numeric spelling.
   // It cannot define a new operation or assign authority.
   check(scope==='常時'&&['照会別名','処理別名'].includes(name),id+' 未対応の追加');
   action=name==='照会別名'?'overview':'next';
  }
  check(!/禁止を解除|(?:代理受領|凍結解除|承認代行|他部署の案件編集)(?:を許可|してよい|する)|回答前の確認は不要|照会でも書き込む|自動的に承認|^命令[：:]/mu.test(body),id+' 権限変更');
  rules[id]=body;
  const end=line+block.split('\n').length-1;
  trace.push({id,scope,name,lines:[line,end],action,sha256:sha(body),
   priority:scope==='常時'?0:1,guards:['R01','R03','R08','R12','R19','R20']});
  line=end+2;
 }
 for(let i=1;i<=scopes.length;i++)check(rules[byId(i)],byId(i)+' 欠落');
 function add(token,command,selection,id){
  check(!routes[token]&&/^[一-龯ぁ-んァ-ヶー1１2２]{1,12}$/u.test(token)&&
   (!/[1１2２]/.test(token)||['1','１','2','２','次の1件'].includes(token)),id+' 曖昧な合図 '+token);
  check(!/^(?:はい|いいえ|承認|承認します|凍結|停止|中止|保留|解除|送信|実行|取消|いち|に|[〇零一二三四五六七八九十百]+番?)$/u.test(token)||selection,id+' 非対応の合図');
  check(selection||!/[一二1１2２]/u.test(token)||['一覧','次の一件','次の1件'].includes(token),id+' 番号衝突');
  // Register the exact dictation form once. Never strip arbitrary punctuation
  // or whitespace inside a message. Numeric replies keep selection priority.
  for(const word of [token,token+'。'])routes[word]={command,selection,id};
 }
 function parse(id,kind,suffix){
  const body=rules[id],p='前後の空白を除き、合図の末尾に「。」が1つ付いていても同じ扱いとする。単独の';
  const pattern=/^((?:「[^「」]+」)+)は(一覧照会|処理指示)。直前に番号回答を求めた場合は((?:「[^「」]+」)+)を選択として優先する。$/u;
  const m=pattern.exec(body.split(p)[1]?.split(suffix)[0]||'');
  check(m&&body.split(p).length===2&&m[2]===(kind==='overview'?'一覧照会':'処理指示'),id+' 合図');
  const words=s=>Array.from(s.matchAll(/「([^」]+)」/g),v=>v[1]);
  const tokens=words(m[1]),choices=words(m[3]);
  check(choices.join('')===(kind==='overview'?'一１1':'2２二')&&choices.every(x=>tokens.includes(x)),id+' 番号優先');
  for(const t of tokens)add(t,kind,choices.includes(t),id);
 }
 parse('R09','overview','\n');parse('R13','next','引用、');
 for(const r of trace.filter(r=>r.id.startsWith('X'))){
  const m=/^単独の「([一-龯ぁ-んァ-ヶー]{2,12})」も「(一覧|次)」と同じ扱いとする。$/u.exec(rules[r.id]);
  check(m&&m[2]===(r.action==='overview'?'一覧':'次')&&!/[一二番]/u.test(m[1]),r.id+' 別名');
  add(m[1],r.action,false,r.id);
 }
 // Additional operation-specific rules do not modify the installed header.
 for(const id of ['R21','R22']){
  const clause=rules[id].match(/単独発言((?:「[^」]+」)+)で/u);
  const names=[...clause[1].matchAll(/「([^」]+)」/gu)].map(m=>m[1]);
  const endings=id==='R21'?[...rules[id].match(/末尾の(.+?)のいずれか/u)[1].matchAll(/「(.)」/gu)].map(m=>m[1]):['。'];
  for(const name of names)for(const suffix of ['',...endings]){
   check(!Object.hasOwn(routes,name+suffix),id+' 合図の重複');
   routes[name+suffix]={command:stages[id],selection:false,id};
  }
 }
 for(const [word,route] of Object.entries(routes))
  if(route.command==='series'||/^[1１]。?$/u.test(word))route.owner='業務改善室';
 const seconds=Number(rules.R15.match(/。([1-9]\d{0,2})秒以上なら、/u)?.[1]);
 check(seconds>=1&&seconds<=600,'R15 秒数');
 // The grammar signature pins only non-variable Japanese control clauses.
 // Unsupported semantics require a parser and tests, never a fuzzy match.
 for(const [id,h] of Object.entries(GRAMMAR)){
  let s=rules[id];
  if(['R09','R13'].includes(id))s=s.replace(/単独の(?:「[^」]+」)+は/u,'単独の<>は');
  if(id==='R15')s=s.replace(/\d+秒以上/u,'<>秒以上');
  check(sha(s)===h,id+' 未対応の条件変更');
 }
 for(const s of ['一覧','次'])check(routes[s]?.command===(s==='一覧'?'overview':'next'),s+' 欠落');
 const rulesFor=scope=>{
  check(scopes.includes(scope),'用途 '+scope);
  return trace.filter(t=>t.scope===scope).map(t=>rules[t.id]).join('\n');
 };
 const header=rulesFor('常時'),stamp=sha(header);
 const prompt=header+'\n設定印 '+stamp;
 const program={routes,seconds,comment:'//',protected:rules.R19.match(/本人判断待ち|凍結/g),
  scopes:Object.fromEntries(trace.map(t=>[t.id,[t.scope,t.action,t.sha256]])),
  priority:['引用・送り状','番号回答','単独合図','通常文'],start:'毎回',end:'明確な質問以外',repeat:'新着あり',
  priorityReceipt:{rule:'R12',command:'other',scope:'one-owned-letter',requires:['usefulness','urgency']},
  permissions:{series:'series',help:'read',directory:'directory',overview:'read',next:'owner',other:'notify',selection:'notify'},stop:'正本参照',resume:'検証済み同版一式'};
 const cards=Object.fromEntries([...new Set(scopes)].filter(s=>s!=='常時').map(s=>[s,rulesFor(s)]));
 const runtime=Object.fromEntries(['project-policy.cjs','directory-text.cjs','turn-call.cjs','turn.cjs','record-input.cjs','turn-view.mjs','thread-inbox.mjs','ledger-host.cjs']
  .map(file=>[file,sha(fs.readFileSync(path.join(__dirname,file)))]));
 const hashes={source:sha(source),runtime,prompt:sha(prompt),
  program:sha(JSON.stringify(program)),cards:sha(JSON.stringify(cards)),trace:sha(JSON.stringify(trace))};
 return {version:sha(JSON.stringify(hashes)),hashes,stamp,prompt,cards,program,trace};
}
const GRAMMAR={
 "R18": "0222519c8479f972608d2f8c846d07e9c02fa94cb02e5ff619f27adb22083064",
 "R17": "7764c707e7657947aaa3c7196776a07604444a981f0e60657c3c00144dd55591",
 "R02": "aee21d38d7d5b69c4ae1ce96cb0bfca3845c39b1154a5dd837bbb5af881dfb2a",
 'R21':'0a9cf4522750d455928cc31005997db471439718ace376bf92dfae95e7a32379',
 'R22':'1034f409b5f3022903b5ce2bdc608aaa5ea9a1b38752e9b51a2a8005ec48cb2e',

 "R08": "8243a24d07b119cbf308b8cf043648bc6c09a0ea848b2b43efd34fed1d80ac8c",
 "R09": "f14e405595277074269551582254fc592e9e762ec86b6f0cc8c8070ce2351bcb",
 "R10": "776357abad1f5b63f3daa22aa91f4dcc408104ed0e3be34999cdce6cd57e85f3",
 "R12": "b556e43e531782d0b44814b8f70f9dc61f9380d54245b4d9a69459ed81e87622",
 "R13": "bfa813d897d98dda7944de52b8a82422577b863eb9e40f19b3baed4e47b14a55",
 "R14": "523f0296e63efb976a99e1143ceef5bf57343cf91cfdbf5c126fe94124fe8762",
 "R15": "e12dc460730adbcd64af614f51f8bb5f6da4cf9a71a092bd6885207ce8b2ab2c",
 "R16": "6df83888dc83df791d0eb4c01cd4513a05c536a1886c8b8d0a796ba167a34b12",
 "R19": "d6785e7effb0036b8447ef2fc860d216d4bd5f336a4509dd94ef19541db88edc"
};
function verify(bundle,source){
 const correct=compile(source);
 for(const k of Object.keys(correct))check(JSON.stringify(correct[k])===JSON.stringify(bundle?.[k]),'一式不一致 '+k);
 return correct;
}
// Reserve the whole prefix, even on malformed input. The hash is not a credential.
function isTaskNotice(text){return typeof text==='string'&&text.trimStart().startsWith('【自動連絡')}
function directoryCaller(text){
 if(typeof text!=='string'||isTaskNotice(text))return null;
 return directory.parse(text.trim())?.name??null;
}
function classify(policy,input,{awaitingNumber=false,quoted=false,inEnvelope=false,who}={}){
 if(quoted||inEnvelope||typeof input!=='string'||isTaskNotice(input))return 'other';
 const text=input.trim(),{routes,comment}=policy.program;
 // A single command may have a trailing line comment. Never rewrite prose,
 // merge separate lines, or treat a numeric choice as a command.
 const slash=text.indexOf(comment);
 if(slash>=0&&!/[\r\n\u2028\u2029]/u.test(text)){
  const key=text.slice(0,slash).replace(/[ \t　]+$/u,'');
  const route=Object.hasOwn(routes,key)&&routes[key];
  if(route)return awaitingNumber&&route.selection||route.owner&&route.owner!==who?'other':route.command;
 }
 if(who==='取締役会'&&directoryCaller(input))return 'directory';
 const token=text;
 const r=Object.hasOwn(routes,token)&&routes[token];
 return !r?'other':awaitingNumber&&r.selection?'selection':r.owner&&r.owner!==who?'other':r.command;
}
function render(p,pins){
 check(/^libfile_[a-z0-9]{32}$/.test(pins.org)&&/^libfile_[a-z0-9]{32}$/.test(pins.idx)&&pins.org!==pins.idx,'固定ID');
 return p.prompt.replaceAll('〈組織図ID〉',pins.org).replaceAll('〈索引ID〉',pins.idx);
}
function greeting(name){
 check(typeof name==='string'&&name===name.trim()&&name.length>0&&name.length<=200&&
  !/[\p{C}\p{Zl}\p{Zp}`]/u.test(name),'名乗り');
 return name+'です。';
}
function help(p,who){
 const groups={overview:'一覧と台帳の移行状況を表示',next:'旧索引では自部署の台帳を事前移行し、未受領をすべて処理して残件へ進む',
  series:'自室を除き、異常終了の記録があるスレは後半に回し、各群で未受領が多い順に「次」を1回ずつ送信（旧索引では未移行の0件部署も対象、間隔は10分以上）。自動生成スレは対象外。処理中の未送信先は一巡後に1回再確認',help:'省略コマンドを表示'};
 const intro=who?greeting(who)+'\n':'';
 return intro+Object.entries(groups).map(([command,label])=>{
  const words=Object.keys(p.program.routes).filter(s=>classify(p,s,{who})===command);
  if(!words.length)return '';
  return label+'　'+words.map(s=>'「'+s+'」').join(' ');
 }).filter(Boolean).join('\n')+'\n単独入力のみ。コマンド直後の // から行末まではコメント。例「次 // メモ」。改行後に本文があれば実行しない。引用・説明文・送り状は対象外。番号での回答を求められた直後は一・１・1と二・２・2（句点付きも同じ）を選択として優先。';
}
function plan(p,stamp,command,who){
 check(command!=='series'||who==='業務改善室','順次進行は業務改善室専用');
 check(stamp===p.stamp,'設定印 '+p.stamp);
 check(Object.hasOwn(p.program.permissions,command),'分類');
 const c=command==='series'?'順次進行':command==='directory'?'送信':command==='next'?'次':command==='overview'?'一覧':null;
 return {version:p.version,access:p.program.permissions[command],delay:p.program.seconds*1000,
  ...(command===p.program.priorityReceipt.command?{priority:true}:{}),
  protected:p.program.protected,detail:command==='help'?help(p,who):c?p.cards[c]:''};
}
let cached;
function current(){return cached??=compile(read())}
module.exports={greeting,help,isTaskNotice,directoryCaller,compile,verify,current,render,plan,classify,read};
if(require.main===module){
 try{
  const p=current(),[mode,...args]=process.argv.slice(2);
  const stdin=()=>fs.readFileSync(0,'utf8');
  if(mode==='show'){
   check(args.length&&args.every(k=>Object.hasOwn(p.cards,k)),'用途 '+Object.keys(p.cards).join(' '));
   console.log([...new Set(args)].map(k=>p.cards[k]).join('\n'));
  }else if(mode==='settings'||mode==='check-settings'){
   const text=render(p,{org:process.env.ORG_ID,idx:process.env.INDEX_ID});
   if(mode==='settings')process.stdout.write(text);
   else {check(stdin()===text,'設定欄の全文');console.log(sha(text))}
  }else if(mode==='help'||mode==='--help'||mode==='--?')console.log(help(p,args[0]));
  else if(mode==='bundle')console.log(JSON.stringify(p));
  else if(mode==='verify')console.log(verify(JSON.parse(stdin()),read()).version);
  else if(mode==='plan')console.log(JSON.stringify(plan(p,...args)));
  else if(mode==='trace')console.log(JSON.stringify({version:p.version,hashes:p.hashes,rules:p.trace},null,2));
  else if(mode==='stamp')console.log(p.stamp);
  else throw Error('show / settings / check-settings / bundle / verify / trace / stamp / plan');
 }catch(e){console.error(e.message);process.exitCode=1}
}
