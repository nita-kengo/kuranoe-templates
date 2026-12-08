export function buildIndex(doc, groups=aliases) {
  if (new Set(doc.paragraphs?.map(p=>p.tabId)).size>1) throw Error('現用タブだけを指定してください');
  if (!doc.revisionId || !Array.isArray(doc.paragraphs) || !doc.paragraphs.length) throw Error('原文の版・本文を確認してください');
  const clean = name => name.normalize('NFKC').trim().replace(/^[★●◎■]\s*/,'').replace(/\s+/g,'').toLowerCase();
  const alias = new Map();
  for (const [name, alternatives] of Object.entries(groups)) for (const item of [name,...alternatives]) {
    if (alias.has(clean(item)) && alias.get(clean(item)) !== name) throw Error('宛先名が重複しています');
    alias.set(clean(item),name);
  }
  const normalize = name => alias.get(clean(name)) || clean(name);
  const records=[], warnings=[];
  let current;
  for (const p of doc.paragraphs) {
    if (p.text.startsWith('過去ログ参照 ')) {current=undefined;continue;}
    const m=p.text.match(/^案件\s*([A-Z][A-Z0-9-]*-\d+)(?:\s*[／/]\s*|\s+)便\s*(\d+)(?:\s*[／/]\s*|\s+)(.+)$/);
    if(m) {
      current={caseId:m[1],number:Number(m[2]),status:m[3],start:p.startIndex,lines:[]};
      records.push(current);
    } else if (/^案件\s+[A-Z][A-Z0-9-]*-\d+/.test(p.text)) warnings.push(p.text);
    if(current){current.lines.push(p.text);current.end=p.endIndex;}
  }
  if (!records.length && !doc.paragraphs.some(p=>p.text.startsWith('過去ログ参照 '))) throw Error('形式を原文で確認してください');
  const receipts=new Map(), letters=[], keys=new Set();
  for (const record of records) {
    const key=record.caseId+'/'+record.number;
    if (record.status.includes('未処理')) {
      const line=record.lines.find(s=>/^宛先[\s：:]/.test(s));
      const to=(line||'').replace(/^宛先[\s：:]+/,'').split(/[、,，]/).map(normalize).filter(Boolean);
      if (!to.length || keys.has(key)) warnings.push(record.lines[0]);
      keys.add(key); letters.push({...record,key,to});
    } else {
      const reader=record.status.match(/^(.+?)受領/);
      if (reader){if(!receipts.has(key)) receipts.set(key,new Set());receipts.get(key).add(normalize(reader[1].replace(/で$/,'')));}
    }
  }
  return {revision:doc.revisionId, records, letters, receipts, warnings, pending(recipient){
    const name=normalize(recipient), matches=[], review=[...warnings];
    if(!alias.has(clean(recipient))) review.push('宛先の旧称と後継名を原文で照合');
    for(const letter of letters){
      if(receipts.get(letter.key)?.has(name))continue;
      if(letter.to.includes(name))matches.push(letter);
      else if(letter.to.some(x=>!Array.from(alias.values()).includes(x)))review.push(letter.key);
    }
    return {revision:doc.revisionId,matches,review:[...new Set(review)]};
  }};
}
export const aliases = {
  "開発統括": [
    "開発統括スレ",
    "総合スレ",
    "開発総合",
    "★【総合】GPT人格共有基盤プロジェクト2",
    "★【開発統括】アプリ基盤プロジェクト2",
    "★【開発統括】アプリ基盤プロジェクト3",
    "開発統括（旧・総合スレ）"
  ],
  "WalkHeading": [
    "WalkHeading開発スレ",
    "WalkHeading専用スレ",
    "●WalkHeading歩行ナビアプリ開発プロジェクト2"
  ],
  "業務改善室": [],
  "デバッグ専門スレ": [
    "自宅実機検証スレ"
  ],
  "再会メモ専用スレ": [
    "知人の再認識支援アプリ企画スレ"
  ],
  "ThreadDeck": [
    "●ThreadDeck 開発専用スレ",
    "ThreadDeck開発スレ"
  ],
  "Gateway開発専用スレ": [
    "Gateway初期設定の検証スレ"
  ],
  "家庭書類管理アプリ専用スレ": [],
  "宅配番号管理アプリ作成プロジェクト": [],
  "プロダクトデザイン部": [],
  "システム管理部門": [],
  "セキュリティ部門": [],
  "●Context Reader読み上げアプリプロジェクト": [],
  "MelodyVault開発専用スレ": [],
  "QueryRelay専用スレ": [],
  "日本語入力・対話校正アプリ専用スレ": [],
  "経営戦略部門": [],
  "人格共有専門部会": [],
  "オフラインAI・視覚支援機器研究部会": [],
  "マルチプラットフォーム開発専門部門": [],
  "取締役会": []
};

/** Keep this cache within one authorized inbox session. Always read the current revision first. */
export function inboxReader() {
  let previous;
  return function read(document, recipient) {
    if (!previous || previous.id !== document.documentId || previous.tab !== document.tabId ||
        previous.index.revision !== document.revisionId) {
      previous = {id:document.documentId, tab:document.tabId, index:buildIndex(document,aliases)};
    }
    return previous.index.pending(recipient);
  };
}

export function archiveCandidates(index) {
  const result = [];
  for (const id of new Set(index.letters.map(letter => letter.caseId))) {
    const records = index.records.filter(record => record.caseId === id);
    const last = records.at(-1);
    // A dated closeout confirms that the case owner checked the required replies.
    const close = last.lines.find(line => /^案件完了日（日本時間）[：:]\s*\d{4}-\d\d-\d\d\s+必要返信照合済み$/.test(line));
    if (!close || index.warnings.some(w=>w.startsWith('案件 '+id+' ')) || records.some(r=>r.lines.slice(1).some(line=>/^案件\s+[A-Z][A-Z0-9-]*-\d+/.test(line)))) continue;
    const letters = index.letters.filter(letter => letter.caseId === id);
    if (letters.some(letter => !letter.to.length || letter.to.some(to => !index.receipts.get(letter.key)?.has(to)))) continue;
    result.push({id, month:close.match(/\d{4}-\d\d/)[0], records});
  }
  return result;
}

/** Operate on native Google Docs text indexes. The monthly tab shares the inbox ACL.
 * A verified backup must have the identical live text. Each write is revision-guarded.
 * readTab returns {documentId,tabId,revisionId,text,paragraphs}; text includes the final newline.
 * batch(revision,requests) must reject a stale revision. Both tabs belong to the same document.
 */
export async function archiveCase({readTab,batch,liveTab,monthTab,monthTitle,backupText,caseId}) {
  const live = await readTab(liveTab);
  const item = archiveCandidates(buildIndex(live,aliases)).find(item=>item.id===caseId);
  if (!item) return 'no eligible case';
  if (live.text !== backupText || liveTab===monthTab || monthTitle!=='過去ログ '+item.month) throw Error('控え・移管先の照合が必要です');
  const spans = item.records.map(r => {
    const start=r.start, end=r.end;
    const raw=live.text.slice(start-1,end-1);
    if (raw.split('\n')[0]!==r.lines[0] || raw.split('\n').filter(Boolean).join('\n')!==r.lines.filter(Boolean).join('\n')) throw Error('原文の区間が一致しません');
    return {start,end,raw};
  });
  const marker='【月別移管 '+caseId+'】';
  const payload=marker+'\n'+spans.map(s=>s.raw).join('\n')+'\n【移管終 '+caseId+'】';
  let archive=await readTab(monthTab);
  if (archive.documentId!==live.documentId || archive.revisionId!==live.revisionId) throw Error('文書更新後に再照合してください');
  if (!archive.text.includes(marker)) {
    await batch(live.revisionId,[{insertText:{endOfSegmentLocation:{tabId:monthTab},text:'\n'+payload+'\n'}}]);
    archive=await readTab(monthTab);
  }
  if (archive.text.split(marker).length!==2 || !archive.text.includes(payload)) throw Error('過去ログの原文を照合できません');
  const fresh=await readTab(liveTab);
  if (fresh.text!==live.text || fresh.revisionId!==archive.revisionId) throw Error('並行更新を確認しました。再照合してください');
  const requests=[...spans].reverse().map(s=>({deleteContentRange:{range:{tabId:liveTab,startIndex:s.start,endIndex:s.end}}}));
  requests.push({insertText:{location:{tabId:liveTab,index:spans[0].start},text:'過去ログ参照 '+caseId+' '+monthTitle+' https://docs.google.com/document/d/'+live.documentId+'/edit?tab='+monthTab}});
  await batch(fresh.revisionId,requests);
  return 'archived';
}

/** Construct the archive adapter from authenticated Docs reads and revision-controlled writes.
 * The connector returns paragraph endIndex exclusive of its newline. Refuse incomplete
 * text, rich structural elements, or missing positions rather than guessing ranges.
 */
export function tabText(document) {
  let cursor = 1, text = '';
  for (const p of document.paragraphs) {
    if (p.tabId !== document.tabId || p.startIndex < cursor || p.endIndex-p.startIndex !== p.text.length)
      throw Error('文書のタブ・文字位置を照合できません');
    text += '\n'.repeat(p.startIndex-cursor) + p.text;
    cursor=p.endIndex;
  }
  return {...document,text:text+'\n'};
}
