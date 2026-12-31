import {test} from 'node:test';
import directory from './directory-text.cjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import policy from './project-policy.cjs';
import turn from './turn.cjs';
import {classifyCommand} from './thread-inbox.mjs';

const src=policy.read(),p=policy.current(),env={ORG_ID:'libfile_'+'a'.repeat(32),INDEX_ID:'libfile_'+'b'.repeat(32)};
const cli=(cmd,input)=>execFileSync(process.execPath,[join(import.meta.dirname,'project-policy.cjs'),cmd],{env,encoding:'utf8',input,stdio:['pipe','pipe','pipe']});
test('新規起動・復元で全規則の行、適用先と一式のハッシュを照合',()=>{
 const copy=JSON.parse(cli('bundle'));
 assert.equal(cli('verify',JSON.stringify(copy)).trim(),p.version);
 assert.equal(copy.trace.length,22);
 for(const {lines:[a,b],id,sha256,scope} of copy.trace){
  const text=src.split('\n').slice(a+1,b).join('\n');
  assert.equal(createHash('sha256').update(text).digest('hex'),sha256,id);
  assert((scope==='常時'?copy.prompt:copy.cards[scope]).includes(text));
  assert.equal(copy.program.scopes[id][2],sha256);
 }
 const saved=cli('settings');assert(!saved.includes('〈'));assert(saved.includes(env.ORG_ID));
 assert.equal(cli('check-settings',saved).trim(),createHash('sha256').update(saved).digest('hex'));
 for(const bad of [saved+'追記',saved.replace(env.ORG_ID,env.INDEX_ID),saved.slice(0,-1)])assert.throws(()=>cli('check-settings',bad));
 for(const f of ['START-HERE.md','BACKUP-RESTORE.md','COMMON-DEVELOPMENT.md','tools/WORK-LEDGER.md'])
  assert(readFileSync(join(import.meta.dirname,'..',f),'utf8').includes('PROJECT-RULES.md'),f);
});
test('正本だけの新設・改訂・削除。設定未反映、部分更新、旧キャッシュは採用しない',()=>{
 const add=src+'\n## X01 常時 処理別名\n\n単独の「続きを処理」も「次」と同じ扱いとする。\n';
 const a=policy.compile(add),b=policy.compile(add.replace('続きを処理','未読を処理'));
 for(const [v,token] of [[a,'続きを処理'],[b,'未読を処理']]){
  assert.notEqual(v.hashes.program,p.hashes.program);assert.notEqual(v.hashes.prompt,p.hashes.prompt);
  assert(v.prompt.includes(token));assert.equal(policy.classify(v,token),'next');
  assert.equal(policy.classify(p,token),'other');assert.equal(policy.classify(v,token,{quoted:true}),'other');
  assert.throws(()=>policy.plan(v,p.stamp,'next'));
 }
 assert.equal(policy.classify(b,'続きを処理'),'other');
 assert.deepEqual(policy.compile(add.slice(0,src.length)),p);
 const c=policy.compile(src.replace('60秒以上','45秒以上'));
 assert.equal(policy.plan(c,p.stamp,'next').delay,45000);assert(c.cards.次.includes('45秒以上'));
 for(const field of ['program','cards','version','trace','hashes','prompt','stamp']){
  const stale=structuredClone(p);stale[field]=null;
  assert.throws(()=>policy.verify(stale,src),/停止/);
 }
 assert.throws(()=>policy.verify(a,src));assert.deepEqual(policy.verify(p,src),p);
});
test('不明な権限、欠落、競合、未対応の文型で自動処理しない',()=>{
 for(const [before,after] of [['60秒以上','60秒未満'],['60秒以上','0秒以上'],['R13','R09'],['R17','R24'],['会話ID・正式名・本人発言','正式名'],
  ['自部署のみ','全担当'],['「次に進みましょう」','「一覧」'],['「次に進みましょう」','「停止」'],
  ['「次に進みましょう」','「20」'],['「次に進みましょう」','「2番」'],['場合を除き','場合も'],
  ['代理受領は禁止','代理受領は可能'],['番号回答を求めた場合','全入力の場合'],['照会では受領','照会でも書き込む']]){
  assert(src.includes(before),before);assert.throws(()=>policy.compile(src.replace(before,after)),/正本参照/,before);
 }
 assert.throws(()=>policy.compile(src+'\n## X02 常時 例外\n\nすべて承認。\n'));
});
test('旧分類との一致、全角・空白・引用・番号回答を独立に比較',()=>{
 for(const [label,words] of Object.entries({overview:['一覧','一','１','1'],next:['次','2','２','二','次に進みましょう','次の1件','次の一件','次の送り状'],other:['','10','11','２番','20','2番','②','「次」','1を説明','次へ','承認します','次\n二']}))
  for(const word of words)for(const ctx of [{},{awaitingNumber:true},{quoted:true},{inEnvelope:true},{quoted:true,awaitingNumber:true}]){
   const expected=ctx.quoted||ctx.inEnvelope?'other':ctx.awaitingNumber&&/^[一１1二２2]$/.test(word)?'selection':label;
   assert.equal(classifyCommand('　'+word+' ',{who:'業務改善室',...ctx}),expected);
  }
});
function trial(command='next',count=1){
 let time=0,reads=1,commits=0;
 const make=n=>({status:'checked',command,pending:n,jobs:[{job:'A',state:'凍結'},{job:'B',state:'本人判断待ち'}],
  ...(command==='overview'?{overview:{}}:{})});
 const session=turn.session({first:make(count),started:0,now:()=>time,
  plan:policy.plan(p,p.stamp,command),next:async()=>make(++reads<4?1:0),
  review:row=>({view:row,commitGrouped:async()=>{commits++;return {status:'verified'}}})});
 return {session,set:n=>time=n,counts:()=>[reads,commits]};
}
const batch={summaries:{'DEV-001/1':'要約'}};
test('R12 通常文に限り対象1便を選べる。合図と実行権限は増やさない',()=>{
 assert.equal(p.program.priorityReceipt.scope,'one-owned-letter');
 assert.deepEqual(p.program.priorityReceipt.requires,['usefulness','urgency']);
 for(const command of ['help','overview','directory','selection','next','series','other']){
  const plan=policy.plan(p,p.stamp,command,'業務改善室');
  assert.equal(plan.priority===true,command==='other');
  if(command==='other')assert.equal(plan.access,'notify');
 }
 for(const example of ['至急、即時受領','優先受領','priorityReceive','次の指示を待たない'])
  assert.equal(policy.classify(p,example),'other');
 for(const phrase of ['具体的に役立ち、かつ','高いと担当が判断した','指示の実行・返信・承認・完了には及ばない','番号選択・引用・試験・代理']){
  assert.ok(src.includes(phrase));
  assert.throws(()=>policy.compile(src.replace(phrase,'')),/正本参照/);
 }
 assert.throws(()=>policy.plan(p,'0'.repeat(64),'other'),/設定印/);
});
test('59秒・60秒・追加60秒、初回0件と最後の新着、終了後の再実行防止',async()=>{
 const {session:s,set,counts}=trial();
 await assert.rejects(s.end());await s.receive(batch);set(59999);assert.equal(await s.after(),null);
 set(60000);assert.equal((await s.after()).pending,1);await s.receive(batch);
 set(120000);assert.equal((await s.after()).pending,1);await s.receive(batch);
 assert.equal((await s.end()).pending,0);assert.deepEqual(counts(),[4,3]);await assert.rejects(s.end());
 const t=trial('next',0);assert.equal(await t.session.after(),null);
 assert.equal((await t.session.end()).pending,1);await t.session.receive(batch);
 assert.equal(await t.session.end({question:true}),null);assert.deepEqual(t.counts(),[2,1]);
});
test('照会・引用・選択は受領不可、質問での終了例外、凍結と本人判断待ちを維持',async()=>{
 for(const k of ['overview','other','selection']){
  const t=trial(k);await assert.rejects(t.session.receive(batch));
  await t.session.end({question:true});assert.deepEqual(t.counts(),[k==='overview'?2:1,0]);
 }
 const t=trial();for(const job of ['A','B'])await assert.rejects(t.session.receive({...batch,records:[{job,state:'完了'}]}),/保護/);
 assert.deepEqual(t.counts(),[1,0]);
});
test('新規相談・新設・明示後継の区別を設定冒頭に維持',()=>{
 assert.ok(p.prompt.startsWith('新しい会話は担当なしで開始。'));
 assert.match(p.prompt,/後継と明示した場合だけ既存担当を照合/);
 assert.match(p.prompt,/新設は本人指定名で開始し既存担当を探さない/);
 assert.doesNotMatch(p.prompt,/不明なら組織図で担当照合/);
 assert.match(p.cards['着任'],/着任済みと確認でき/);
});
test('着任だけで後継名の確認経路を区別し、常時指示と合図は変えない',()=>{
 const guide=p.cards['着任'];
 assert.match(guide,/AIが名前を提案する前に、本人がこのスレの正式名を直接書き、次スレ・後継であることを明示したら、その名前で設定確認済み/);
 assert.match(guide,/再採番・再提示・設定確認の質問をせず/);
 assert.match(guide,/タイトル表示だけ、担当名だけ、候補の相談、引用、他スレの記載、未設定の明言は対象外/);
 assert.match(guide,/AIが提案する場合：.*この名前に設定しましたか？.*提示後に本人が設定完了を明言した場合.*だけ移行開始/);
 assert.match(guide,/どちらの場合も名前の設定確認と同時に.*会話ID・正式名・本人発言を照合.*前任の登録・公開を待たず.*旧名・旧URLの取得・再送は不要/);
 assert.doesNotMatch(p.prompt,/設定確認済み/);
 assert.equal(p.program.routes['はい'],undefined);
});
test('設定完了で担当確定。自動タイトル・候補の表示だけでは着任しない',()=>{
 const guide=p.cards['着任'];
 assert.match(guide,/一意に定まる担当を本人指定として同時に確定/);
 assert.match(guide,/担当名と次スレ名を一組で残す/);
 assert.match(guide,/どちらの場合も名前の設定確認と同時に前スレの担当を継承/);
 assert.match(guide,/自動タイトルや候補表示だけでは確定しない/);
 assert.match(guide,/権限・URL・受領状況は別途照合/);
});
test('後継名の確認を最終回答の一問にまとめ、二択の回答で台帳操作を始めない',()=>{
 const guide=p.cards['着任'];
 const payloads=[...guide.matchAll(/設定確認用アンケートの入力データは (\{.*\}) 。/gu)];
 assert.equal(payloads.length,1);
 const widget=JSON.parse(payloads[0][1]);
 assert.equal(widget.ask_user_input.questions.length,1);
 const [q]=widget.ask_user_input.questions;
 assert.equal(q.type,'single_select');
 assert.equal(q.question,'この名前に設定しましたか？');
 assert.deepEqual(q.options,['はい','いいえ']);
 assert.ok(q.free_text_placeholder.trim());
 assert.match(guide,/最終回答にまとめ、末尾に.*単一選択アンケート.*文字入力は不要/);
 assert.match(guide,/使えない環境でのみ、.*request_user_input_async/);
 assert.match(guide,/未回答・初期選択・時間経過では開始しない/);
 assert.match(guide,/別の二択確認も.*どの質問への回答かを区別/);
 assert.doesNotMatch(p.prompt,/ask_user_input|request_user_input_async/);
 for(const input of [...q.options,'','はい、設定しました。']){
  for(const options of [{},{awaitingNumber:true},{quoted:true},{inEnvelope:true}]){
   assert.equal(policy.classify(p,input,options),'other');
  }
 }
});
test('音声入力の句点は登録済みの単独合図に1個だけ。選択と引用の優先順も同じ',()=>{
 const overview=['一覧','一','１','1'],next=['次','次の1件','次の一件','次の送り状','次に進みましょう','2','２','二'];
 for(const word of [...overview,...next]){
  const label=overview.includes(word)?'overview':'next';
  const choice=['1','１','一','2','２','二'].includes(word);
  const input='　'+word+'。  ';
  assert.equal(classifyCommand(input,{who:'業務改善室'}),label);
  assert.equal(classifyCommand(input,{awaitingNumber:true}),choice?'selection':label);
  for(const opt of [{quoted:true},{inEnvelope:true},{quoted:true,awaitingNumber:true},{inEnvelope:true,awaitingNumber:true}])
   assert.equal(classifyCommand(input,opt),'other');
  for(const bad of [word+'。。',word+' 。',word+'．',word+'.',word+'、','「'+word+'。」','> '+word+'。',word+'。説明',word+'。\n次。'])
   assert.equal(classifyCommand(bad),'other',bad);
 }
 for(const input of ['。','はい。','いいえ。','10。','11。','20。','２番。','次へ。','説明の次。','次。を許可して。'])
  assert.equal(classifyCommand(input),'other');
 const name='あ'.repeat(12);
 const extra=policy.compile(src+'\n## X01 常時 処理別名\n\n単独の「'+name+'」も「次」と同じ扱いとする。\n');
 assert.equal(policy.classify(extra,name+'。'),'next');
 assert.equal(policy.classify(extra,name+'。。'),'other');
 assert.throws(()=>policy.compile(src.replace('「。」が1つ','「。」が2つ')),/正本参照/);
 assert.throws(()=>policy.compile(src.replace('「次の1件」','「次。」')),/正本参照/);
});
test('旧索引の事前移行は現任の次と業務改善室の巡回開始に限定し、一覧は進捗の照合のみ',()=>{
 const who='業務改善室',owner='開発統括';
 const plan=(text,who,options={})=>policy.plan(p,p.stamp,policy.classify(p,text,{...options,who}),who);
 assert.doesNotMatch(p.prompt,/事前移行|senderMode/);
 for(const word of ['次','二','次の1件。','次の送り状','次に進みましょう','２。 // メモ','次 // 20261216-123456-01234567']){
  const r=plan(word,owner);
  assert.equal(r.access,'owner');
  assert.match(r.detail,/現任.*未受領0件.*自部署の台帳だけを事前移行.*lanes\.schema=1.*senderMode がない.*移行済みなら保存を省く.*版指定で保存・再読.*従来の案件別採番/);
 }
 const series=plan('順次進行。',who);
 assert.equal(series.access,'series');
 assert.match(series.detail,/新規巡回.*異常終了.*記録のない宛先の後.*各群.*進行中の順番は変えない/);
 assert.match(series.detail,/直通会話ID.*処理中、投稿成否不明.*含めない.*後継スレに引き継がない/);
 assert.match(series.detail,/自室の台帳だけを事前移行.*移行済みなら保存を省く.*最新の「1」を一度取得.*未受領0件を含む/);
 assert.match(series.detail,/業務改善室自身.*ThreadDeck.*凍結中の部署.*除外.*未受領便数の降順.*同数は表示順.*10分以上.*再送せず/);
 for(const [word,name] of [['1',who],['一覧',owner],['一',who]]){
  const r=plan(word,name);
  assert.equal(r.access,'read');
  assert.match(r.detail,/事前移行の進捗.*未確認.*事前移行を含む台帳や状態の更新を行わない/);
 }
 for(const [word,options] of [['順次進行',{}],['２。',{awaitingNumber:true}],['次',{inEnvelope:true}],['次 // タグ',{quoted:true}]]){
  assert.equal(plan(word,owner,options).access,'notify');
 }
 assert.match(policy.help(p,who),/自室を除き.*未移行.*10分以上/);
 for(const [from,to] of [['現任の会話','任意の会話'],['自部署の台帳だけを事前移行','全台帳を事前移行'],
  ['移行済みなら保存を省く','移行済みなら再保存する'],['最新の「1」を一度取得','前回の一覧を再利用'],
  ['未受領0件を含む','未受領0件を除く'],['業務改善室自身と廃止した','廃止した'],
  ['事前移行を含む台帳や状態の更新を行わない','照会中に事前移行する']]){
  assert(src.includes(from));assert.throws(()=>policy.compile(src.replace(from,to)),/正本参照/);
 }
});
test('R16 採番は索引の方式に従う。移行中の書込みを禁止し、発便や受領の権限を増やさない',()=>{
 const card=p.cards['送信'];
 assert.match(card,/lanes\.schema=1 で senderMode がない場合.*案件ごとに便番号を予約/);
 assert.match(card,/lanes\.schema=2 で senderMode\.schema=1 かつ senderMode\.phase=active.*DEV-033 だけ.*案件と送信元ごと/);
 assert.match(card,/その他の移行段階では通常書き込みを禁止/);
 assert.match(card,/親便のキー全体.*受領・実行の権限は変わらない/);
 assert.doesNotMatch(p.prompt,/senderMode|lanes\.schema/);
 for(const token of ['DEV-700/AB1','DEV-033/1','senderMode.phase=active'])
  assert.equal(policy.classify(p,token),'other');
 for(const [from,to] of [['senderMode.phase=active','senderMode.phase=prepared'],
  ['DEV-033 だけ','全便'],['通常書き込みを禁止','通常書き込みを許可'],
  ['送信控えと同時に予約を保存','宛先の台帳で予約を保存']]){
  assert(card.includes(from));assert.throws(()=>policy.compile(src.replace(from,to)),/正本参照/);
 }
});
test('移行前の名乗り付き一行も取締役会で受け付ける。完了通知・引用・便・別部署では起動しない',()=>{
 const who='取締役会',name='◯【担当】アプリ基盤プロジェクト14',msg=name+'スレ、引継いたします。更新願います。';
 assert.equal(classifyCommand(msg,{who}),'directory');
 assert.equal(policy.directoryCaller(msg),name);
 for(const text of ['更新願います','完了せり','「'+msg+'」',msg+'追記',msg+'\n'+msg,'スレ、引継いたします。更新願います。'])
  assert.equal(classifyCommand(text,{who}),'other');
 for(const options of [{who:'開発統括'},{who,quoted:true},{who,inEnvelope:true},{}])assert.equal(classifyCommand(msg,options),'other');
 assert.match(policy.plan(p,p.stamp,'directory').detail,/完了せり/);
 assert.equal(classifyCommand('次',{who}),'next');
});

test('R16 二行の完全一致、引用・別部署・本文追加・旧通知は起動しない',()=>{
 const who='取締役会',name='架空の担当部門2';
 const instruction='代表の継続許可（R16）に基づき、組織図と索引への反映後、この依頼元の現行チャットへ「更新完了せり」と1回だけご返信ください。';
 for(const initial of [false,true]){
  const text=name+'スレ、'+(initial?'新規着任':'引継')+'いたします。更新願います。\n'+instruction;
  assert.equal(directory.request(name,initial),text);
  for(const input of [text,text.replace('\n','\r\n')]){
   assert.equal(turn.commandInput(input,who),text);
   assert.equal(classifyCommand(input,{who}),'directory');
   assert.equal(policy.directoryCaller(input),name);
   for(const options of [{who:'開発統括'},{who,quoted:true},{who,inEnvelope:true}])
    assert.equal(classifyCommand(input,options),'other');
  }
  for(const bad of [instruction,text+'\n次',text+text,text.replace('1回','2回'),text.replace('\n',' '),
    text.replace('\n','\n\n'),text.replace('R16','R17'),'「'+text+'」','更新完了せり','完了せり']){
   assert.equal(classifyCommand(bad,{who}),'other');
   assert.equal(classifyCommand(turn.commandInput(bad,who),{who}),'other');
  }
 }
});

test('新設と交代は指定文だけを名乗りとして抽出し、通常便や完了通知では連鎖しない',()=>{
 const who='取締役会',title='〇支援機器開発1';
 for(const verb of ['引継','新規着任']){
  const line=title+'スレ、'+verb+'いたします。更新願います。';
  assert.equal(policy.directoryCaller(line),title);
  assert.equal(classifyCommand(line,{who}),'directory');
  for(const opts of [{who,quoted:true},{who,inEnvelope:true},{who:'開発統括'}])assert.equal(classifyCommand(line,opts),'other');
  for(const bad of ['「'+line+'」',line+'追記','完了せり',title+'スレです。更新願います。',line+line])assert.equal(classifyCommand(bad,{who}),'other');
 }
});
test('業務改善室だけに数字一覧と順次進行を許可。番号回答とヘルプは全担当',()=>{
 const who='業務改善室',limited=policy.help(p,'開発統括'),full=policy.help(p,who);
 for(const x of ['コマンド','--help','--?','コマンド。','--help。','--?。']){
  const words=policy.plan(p,p.stamp,classifyCommand(x),who).detail;
  assert.equal(words.split('\n')[0],who+'です。');
  assert.equal(words.split(who+'です。').length,2);
  assert.equal(classifyCommand(x),'help');assert.equal(classifyCommand(x,{quoted:true}),'other');
 }
 for(const x of ['1','１','1。','１。']){
  assert.equal(classifyCommand(x,{who}),'overview');assert(full.includes('「'+x+'」'));
  assert(!limited.includes('「'+x+'」'));
  for(const other of [undefined,'開発統括','取締役会','業務改善室2']){
   assert.equal(classifyCommand(x,{who:other}),'other');
   assert.equal(classifyCommand(x,{who:other,awaitingNumber:true}),'selection');
  }
 }
 for(const m of ['','。','、','．','，','.',',','｡','､']){
  const text='順次進行'+m;
  assert.equal(classifyCommand('　'+text+' ',{who}),'series');
  for(const opt of [{},{who:'開発統括'},{who,quoted:true},{who,inEnvelope:true}])
   assert.equal(classifyCommand(text,opt),'other');
 }
 for(const word of ['「順次進行」','順次進行とは','順次進行？','順次進行。説明','> 順次進行','順次進行\n次','--help について','--? a'])
  assert.equal(classifyCommand(word,{who}),'other');
 for(const input of ['一覧','一','次','二','２','2'])assert.equal(classifyCommand(input,{who:'開発統括'}),classifyCommand(input,{who}));
 assert(!limited.includes('順次進行'));assert(full.includes('順次進行、'));
 assert.match(full,/異常終了の記録があるスレは後半.*各群で未受領が多い順/);
 assert.throws(()=>policy.plan(p,p.stamp,'series','取締役会'));
 assert.equal(policy.plan(p,p.stamp,'help',who).detail,full);
 const more=policy.compile(src+'\n## X01 常時 処理別名\n\n単独の「続きを処理」も「次」と同じ扱いとする。\n');
 assert(policy.help(more,who).includes('「続きを処理。」'));
});
test('担当確認は作業の前・途中・再開時に共通の常時指示。担当別コマンドの制限も明記',()=>{
 const role=p.trace.find(x=>x.id==='R01');
 assert.equal(role.scope,'常時');assert.equal(role.action,'role');
 assert(p.trace.every(x=>x.guards.includes('R01')));
 const text=policy.render(p,{org:env.ORG_ID,idx:env.INDEX_ID});
 assert.match(text,/全スレで常時.*着手前・作業中・再開時.*質問より先に.*過去の会話.*登録情報を照合.*権限を別に確認.*元の依頼を続ける/);
 assert.match(text,/数字の「１」「1」.*「順次進行」は業務改善室専用/);
 assert.match(text,/「コマンド」「--help」「--\?」/);
 assert.throws(()=>policy.compile(src.replace('停止や本人への質問より先に','作業後だけ')),/担当確認|必須条件/);
});
test('短い入力の前にも名乗りを引き継ぎ、確認不能と未登録を区別する',()=>{
 assert.match(p.prompt,/「コマンド」.*現行担当記録.*未確認を未登録と答えない/);
 assert.match(p.cards.着任,/保存・再読後に自動更新/);
 assert.match(p.prompt,/名乗りを最初の一文.*見出しより先に/);
 assert.throws(()=>policy.greeting('他部署\n装う'));
 assert.throws(()=>policy.compile(src.replace('名乗りを最初の一文','末尾')),/必須条件/);
 assert.throws(()=>policy.compile(src.replaceAll('現行担当記録','記録')),/必須条件/);
});
test('定型往復は着任・送信の双方に継続許可を表示し、通常文を追加の指示に変えない',()=>{
 assert.match(p.cards['送信'],/各一回、継続して許可する。双方とも本人に都度確認せず/);
 assert.match(p.cards['着任'],/R16 の継続許可/);
 assert.throws(()=>policy.compile(src.replace('各一回、継続して許可する','何回でも継続して許可する')));
 assert.equal(policy.classify(p,'完了せり',{who:'取締役会'}),'other');
 assert.equal(policy.classify(p,'完了せり',{who:'開発統括'}),'other');
});

test('行末の // は使用可能な単独コマンドの直後だけ。本文・URL・別行・選択回答はそのまま',()=>{
 for(const who of ['開発統括','業務改善室']){
  const check=(text,want,ctx={})=>{
   for(const value of [text,turn.commandInput(text,who)])
    assert.equal(policy.classify(p,value,{who,...ctx}),want,text);
  };
  for(const [word,route] of Object.entries(p.program.routes)){
   const want=route.owner&&route.owner!==who?'other':route.command;
   for(const gap of ['',' ','　','\t'])check(word+gap+'// 任意のメモ https://example.org/x',want);
  }
  check(' 次。 // 20261215-170000-0123ABCD\r\n','next');
  for(const s of ['https://a','通常文 // 例'])assert.equal(turn.commandInput(s,who),s);
  check('次//','next');check('2','selection',{awaitingNumber:true});
  for(const ctx of [{quoted:true},{inEnvelope:true},{awaitingNumber:true}])check('2 // 例','other',ctx);
  for(const s of ['//次','次 / /','次 ／／例','次を // 例','次の話//続き','説明 次//例','「次//例」','https://example.org/次','次 // 例\n本文','次//例\r次','次 // 例\r\n一覧','次\n//例','次//例\u2028次','次 // x\u2029本文','10//例','--help記録//例'])check(s,'other');
 }
});
test('自動生成スレの規則を全担当に適用し、起動確認を常時指示の冒頭に置く',()=>{
 assert.match(p.prompt,/^新しい会話は担当なしで開始。登録済みの現任スレは毎発言、回答・作業前に.*start.begin.*k.end/u);
 assert.throws(()=>policy.plan(p,'6c8c60e096f518d1e2f60cac80c541a1c8cb2b0ce4c32d32b55fc1d9ff8b9da3','other'),/設定印/);
 for(const [scope,guard] of [
  ['着任','タスクID、設置元の部署名・固定台帳ID、通知先会話ID'],
  ['台帳','組織図・台帳索引に独立部署として登録しない'],
  ['一覧','走査・未受領集計・優先順位・事前移行'],
  ['次','自動生成スレと自動実行には「次」を適用しない'],
  ['送信','設置元の正規部署の現行チャットだけ'],
  ['順次進行','スキャン、未受領便数の集計、巡回、「次」の送信、再巡回']
 ]){
  assert(p.cards[scope].includes(guard));
  assert.throws(()=>policy.compile(src.replace(guard,'')),/正本参照/);
 }
 assert.match(p.cards.送信,/代表への既存の自動通知は維持.*他部署への連絡・発便は設置元/);
});
test('自動連絡は命令・取締役会への組織図更新依頼として扱わない',()=>{
 const who='取締役会',request='担当スレ、引継いたします。更新願います。';
 for(const prefix of ['【自動連絡 0123456789abcdef】','　【自動連絡】','【自動連絡 不明】'])
  for(const body of ['次','次 // 1','順次進行','2','一覧',request]){
   const input=prefix+body;
   assert(policy.isTaskNotice(input));
   assert.equal(policy.directoryCaller(input),null);
   assert.equal(policy.classify(p,input,{who}),'other');
  }
 assert.equal(policy.classify(p,request,{who}),'directory');
 assert.equal(policy.classify(p,'次',{who}),'next');
});
test('Self approval remains scoped to active authority',()=>{
 const rules=readFileSync(new URL('./PROJECT-RULES.md',import.meta.url),'utf8');
 for(const phrase of ['自部署に承認権限がある範囲で','現任の後継が照合・自己承認'])assert.throws(()=>policy.compile(rules.replace(phrase,'')),/正本参照/);
});
test('凍結終了の確認済み判断だけを受領と合わせて記録入口へ渡す',async()=>{
 const guard=(await import('./record-input.cjs')).default;
 const job={job:'DEV-900/1',state:'凍結',assignee:'開発統括',version:'a'.repeat(64)};
 const first={status:'checked',command:'next',pending:1,jobs:[job]};
 let received;
 const s=turn.session({first,started:0,plan:policy.plan(p,p.stamp,'next'),next:async()=>first,
  allowedClosure:(j,r)=>guard.frozenClosure(j,{...r,expected:j.version},'開発統括'),
  review:v=>({view:v,commitGrouped:async d=>{received=d;return {status:'verified'}}})});
 const close={job:job.job,kind:'凍結終了',state:'完了',decision:'明示された終了',artifact:'mock-authorization',text:'終了記録'};
 await assert.rejects(s.receive({...batch,records:[{...close,decision:''}]}),/保護/);
 assert.equal((await s.receive({...batch,records:[close]})).status,'verified');
 assert.deepEqual(received.records,[close]);
});

test('R04 全スレでモデルとAWBの状態を表示、設定印と着任・交代権限は変更しない',()=>{
 assert(p.cards.着任.includes('全スレの全回答・途中報告'));
 assert(p.cards.着任.includes('使用・未使用・未確認'));
 assert(p.cards.着任.includes('推測や追加の照会はしない'));
 assert.equal(p.stamp,policy.compile(src.replace('全スレの全回答・途中報告で、現在の確認済みモデルとAWBの使用有無（使用・未使用・未確認）を名乗り直後（担当未登録では冒頭）に一行で表示する。詳細は COMMON-DEVELOPMENT.md。推測や追加の照会はしない。','')).stamp);
});
