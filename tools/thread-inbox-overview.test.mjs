import test from 'node:test';
import assert from 'node:assert/strict';
import {buildIndex, classifyCommand, isNextCommand, isOverviewQuery, overview, inboxReader} from './thread-inbox.mjs';

const doc={documentId:'example',tabId:'live',revisionId:'a',paragraphs:[
  '案件 DEV-027 ／ 便 07 ／ 未処理','宛先　家庭書類管理アプリ専用スレ、システム管理部門',
  '案件 DEV-027 ／ 便 08 ／ 未処理','宛先　家庭書類管理アプリ専用スレ',
  '案件 DEV-027 ／ 便 07・08 ／ 家庭書類管理アプリ専用スレ受領',
  '案件 DEV-011 ／ 便 01 ／ 未処理','宛先　システム管理部門',
  'システム管理部門受領　DEV-011 ／ 便 01　確認',
  '案件 DEV-011 ／ 便 02 ／ 未処理','宛先　システム管理部門',
  'システム管理部門受領　DEV-011 便02　確認',
  '案件 DEV-011 ／ 便 03 ／ 未処理','宛先　システム管理部門、家庭書類管理アプリ専用スレ',
  '案件 DEV-011 ／ 便 04 ／ 未処理','宛先　システム管理部門',
  '「システム管理部門受領　DEV-011 便04」',
  '案件 DEV-011 ／ 便 03・便 04 ／ 報告のみ'
].map((text,i)=>({text,tabId:'live',startIndex:i,endIndex:i+1}))};
const tree=['PaperDesk（家庭書類庫）','システム管理部門','開発統括'].map((n,i)=>
  '- ['+n+'](https://chatgpt.com/c/a-'+i+')').join('\n');

test('照会と番号回答と引用の区別',()=>{
  for (const s of [' 一覧\n','　１　','一','1','　1　',' 1\n']) assert.ok(isOverviewQuery(s,{who:'業務改善室'}));
  for (const s of ['一','１','1']) assert.ok(!isOverviewQuery(s,{awaitingNumber:true}));
  assert.ok(isOverviewQuery('一覧',{awaitingNumber:true}));
  assert.ok(!isOverviewQuery('一覧',{quoted:true}));
  for (const s of ['10','11','1件','１1','「1」','> 1','案件 DEV-047 ／ 便 14\n1','①','「一」','一覧を表示','便１','次','次の1件','次に進みましょう','']) assert.ok(!isOverviewQuery(s));
});
test('合図を含む引用・送り状と数値型は照会しない',()=>{
  for (const s of ['一覧','一','１','1']) {
    assert.equal(isOverviewQuery(s,{quoted:true}),false);
    assert.equal(isOverviewQuery(s,{inEnvelope:true}),false);
  }
  for (const s of [1,null,undefined]) assert.equal(isOverviewQuery(s),false);
});
test('一括受領は各便に限定、同報先の個別受領、異なる記法、重複しない集計',()=>{
  const index=buildIndex(doc), before=JSON.stringify([...index.receipts].map(([k,v])=>[k,[...v]]));
  const report=overview(index,tree);
  assert.deepEqual(report.review,[]);
  assert.deepEqual(report.rows.map(r=>[r.letters,r.cases]),[[1,1],[3,2],[0,0]]);
  assert.deepEqual([report.deliveries,report.letters,report.cases],[4,3,2]);
  assert.deepEqual(report.rows[1].keys,['DEV-027/7','DEV-011/3','DEV-011/4']);
  assert.deepEqual(overview(index,tree),report);
  assert.equal(JSON.stringify([...index.receipts].map(([k,v])=>[k,[...v]])),before);
  assert.equal(index.records.filter(r=>r.caseId==='DEV-027').length,3);
});
test('別担当の読取・改版・照会後も次の対象が同じ',()=>{
  const read=inboxReader(), next=read(doc,'PaperDesk');
  assert.equal(read(doc,'システム管理部門').matches.length,3);
  overview(buildIndex(doc),tree);
  assert.deepEqual(read(doc,'家庭書類管理アプリ専用スレ'),next);
  assert.equal(read({...doc,revisionId:'b',paragraphs:[...doc.paragraphs,
    {tabId:'live',text:'案件 DEV-011 ／ 便 03 ／ 家庭書類管理アプリ専用スレ受領'}]},'PaperDesk').matches.length,0);
});
test('不明宛先、別名、重複、空の名簿',()=>{
  const idx=buildIndex(doc);
  assert.ok(overview(idx,tree.split('\n')[0]).review.length);
  assert.throws(()=>overview(idx,''));
  assert.throws(()=>overview(idx,tree+'\n'+tree));
  assert.equal(idx.normalize('オフラインAI・視覚支援機器開発プロジェクト'),idx.normalize('オフラインAI・視覚支援機器研究部会'));
  assert.equal(idx.normalize('AsaYomi専用スレ'),idx.normalize('AsaYomi'));
});

test('組織図を変えず既知の会話だけを直通表示',()=>{
  const src=tree.replace('com/c/a-0','com/g/g-p-example/c/a-0');
  const report=overview(buildIndex(doc),src+'\n- [不明](https://chatgpt.com/g/g-p-example/project)');
  assert.equal(report.rows[0].url,'https://chatgpt.com/c/a-0');
  assert.equal(report.rows.length,3);
  assert.match(report.review.join(' '),/不明/);
  assert.match(src,/g-p-example/);
});

test('DEV-047　2・２・二は単独入力だけ次。選択を求めた直後は番号回答',()=>{
 for(const s of ['2','２','二','　2　','\n ２\t',' 二\n']){
  assert.equal(classifyCommand(s),'next');
  assert(isNextCommand(s));assert(!isOverviewQuery(s));
  assert.equal(classifyCommand(s,{awaitingNumber:true}),'selection');
  assert(!isNextCommand(s,{awaitingNumber:true}));
  for(const ctx of [{quoted:true},{inEnvelope:true},{quoted:true,awaitingNumber:true}]){
   assert.equal(classifyCommand(s,ctx),'other');
  }
 }
 for(const s of ['次','次の1件','次の一件','次の送り状','次に進みましょう']){
  assert(isNextCommand(s,{awaitingNumber:true}));
  assert(!isNextCommand(s,{inEnvelope:true}));
 }
 for(const s of ['1','１','一']){
  assert.equal(classifyCommand(s,{who:'業務改善室'}),'overview');
  assert.equal(classifyCommand(s,{awaitingNumber:true}),'selection');
 }
 for(const s of ['12','20','22','２２','二件','2を説明','「2」','> ２','2\n二','送り状\n二','便2','②','弐','2.','2️⃣','２番','次　というコマンドを　2　２　二　でもいけるようにしてくれませんか？',2,undefined,null])
  assert.equal(classifyCommand(s),'other');
});
