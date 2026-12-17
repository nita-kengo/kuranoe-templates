// DEV-033. Pure, read-only preparation. The UI host observes the project
// and confirms the user's words there. No cookies or chat text enter the ledger.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {hash,handoverRequest,handoverClaim,bareTitle,newDeclaration,inlineHandover} from './work-ledger.mjs';
import {nextName} from './role.mjs';
import {verifyRoster} from './ledger-overview.mjs';
import {rejectConflict} from './workspace.mjs';
import taskOrigin from './task-origin.cjs';
const {isAuxiliary}=taskOrigin;

const pid=/^g-p-[0-9a-f]{32}$/;
const scoped=/^https:\/\/chatgpt\.com\/g\/(g-p-[0-9a-f]{32})(?:-[a-z0-9-]+)?\/c\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;
const direct='https://chatgpt.com/c/';
const pending=reason=>({status:'pending',reason,url:null});
const title=s=>typeof s==='string'&&s.length>0&&s===s.trim()&&!/[\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(s);
const reviewer=owner=>owner==='取締役会'?'開発統括':'取締役会';

// Only accept links actually present in this project's list. A matching
// slug is immaterial. Recents and a direct /c/ URL cannot establish membership.
function auxiliary(input,index){
 const {owner,from,origin,observation:o,successor}=input;
 const task=(u,m)=>isAuxiliary(owner,u,m,index?.taskRegistry);
 return task(from,input)||task(origin?.conversationUrl,origin)||
  o&&(task(o.conversationUrl,o)||o.opened&&task(o.opened.href,o.opened)||
   Array.isArray(o.rows)&&o.rows.some(r=>r?.name===successor&&task(r.href,r)));
}
export function identify(input,index,tree){
 const {project,owner,successor,from,observation:o}=input;
 if(auxiliary(input,index))return pending('auxiliary');
 if(!o||o.available===false)return pending('unavailable');
 if(!pid.test(project)||(index.org_project&&index.org_project!==project)||!title(successor)||o.project!==project)return pending('project');
 if(o.complete!==true||!Array.isArray(o.rows)||!o.rows.every(r=>title(r?.name)))return pending('incomplete');
 const hits=o.rows.filter(r=>r.name===successor);
 if(hits.length!==1)return pending(hits.length?'duplicate':'missing');
 const row=hits[0],link=typeof row.href==='string'&&row.href.match(scoped);
 if(!link||link[1]!==project)return pending('link');
 const id=link[2],url=direct+id;
 if(isAuxiliary(owner,url,row,index.taskRegistry))return pending('auxiliary');
 if(o.rows.some(r=>r!==row&&typeof r.href==='string'&&r.href.includes('/c/'+id)))return pending('duplicate');
 if(!Array.isArray(o.prior)||o.prior.some(x=>typeof x!=='string'||!/^https:\/\/chatgpt\.com\/c\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x)))
  return pending('history');
 if(url===from||o.prior.includes(url)||tree.includes(id)||index.departments.some(d=>d.url===url)||
    (index.urlIdPairs||[]).some(r=>[r.url,r.registered].includes(url)))return pending('reused');
 const opened=o.opened;
 if(!opened||opened.name!==successor||typeof opened.href!=='string'||opened.userMatched!==true)
  return pending('identity');
 const actual=opened.href.match(scoped);
 if(opened.href!==url&&(!actual||actual[1]!==project||actual[2]!==id))return pending('redirect');
 return {status:'matched',url};
}

// A display-name exception is local to independent review of a paired
// declaration. It cannot grant office, send mail, or match on similarity.
function reviewAlternate(index,tree,input,normal,verified){
 const {observation:o,owner,ownerId,project,from,successor,declaration:m}=input;
 if(normal.reason!=='missing'||!verified||input.mode!=='review'||!o?.alternates)return normal;
 const a=o.alternates,x=o.opened;
 if(a.complete!==true||!Array.isArray(a.matches)||a.matches.length!==1||
    !x||!title(x.name)||!title(successor)||[x.name,successor].some(n=>/(?:…|\.\.\.)$/u.test(n))||
    x.author!=='user'||x.source!=='original'||x.formalName!==successor||
    x.successorRequested!==true||x.userMatched!==true||x.quoted||x.forwarded)
  return pending('identity');
 const hits=o.rows.filter(r=>r.name===x.name);
 if(hits.length!==1||hits[0].href!==a.matches[0])return pending('duplicate');
 const match=identify({...input,successor:x.name},index,tree);
 if(match.status!=='matched')return match;
 const d=index.departments.find(d=>d.name===owner);
 if(d.handoverPending&&d.handoverPending.key!==m.key&&!input.chainChecked)return pending('history');
 const identity={method:'user-succession',project,ownerId,formalName:successor,
  displayHash:hash(x.name),declarationHash:m.digest};
 return {...match,identity};
}

// Bind the identity and old address to the calling department, never to UI
// text or a supplied envelope. Caller must use a freshly checked snapshot.
function checkInput(index,tree,input){
 const {mode,who,owner,ownerId,from,previous,successor,project}=input;
 assert(index.mode==='direct'&&index.cutover?.at&&!index.operation&&index.org_sha256===hash(tree),'verify directory first');
 verifyRoster(index,tree);
 const d=index.departments.find(x=>x.name===owner);
 assert(d&&owner!=='ThreadDeck'&&d.library_file_id===ownerId&&ownerId&&d.url===from,'owner mismatch');
 assert(!d.retirement&&!isAuxiliary(owner,from,d,index.taskRegistry)&&!isAuxiliary(owner,from,input,index.taskRegistry)&&
  !isAuxiliary(who,input.origin?.conversationUrl,input.origin,index.taskRegistry),'auxiliary conversation');
 assert(['start','review','supplement'].includes(mode)&&who===(mode==='review'?reviewer(owner):owner),'invalid role');
 assert(title(successor)&&(previous==null||title(previous)&&bareTitle(previous)!==bareTitle(successor)),'titles required');
 const refs=[...tree.split(/^## +(?:更新履歴|変更履歴|履歴)\s*$/m,1)[0].matchAll(/^\s*-\s+\[[^\]\n]+\]\(https:\/\/chatgpt\.com\/g\/(g-p-[a-f0-9]{32})(?:-[a-z0-9-]+)?\/c\//gm)];
 assert(typeof project==='string'&&pid.test(project)&&(!index.org_project||index.org_project===project)&&refs.every(r=>r[1]===project),'project mismatch');
}

// Only the host can supply the live conversation and the independently
// confirmed title pair. Never infer either one from the proposed letter.
export function verifySuccession(index,tree,{who,url,ownerId,source,link,request}){
 const {kind,designatedOwner,conversationUrl,succession:h}=source;
 assert(!isAuxiliary(who,conversationUrl,source,index.taskRegistry)&&!isAuxiliary(who,url,h,index.taskRegistry),'auxiliary conversation');
 assert(kind==='manual'&&designatedOwner===who&&h.ownerId===ownerId&&(h.from===undefined||h.from===url)&&
  conversationUrl&&conversationUrl!==url,'successor origin');
 const {project,previous,successor,confirmedTitle,observation:o}=h;
 const fields={mode:'start',project,...(previous===undefined?{}:{previous}),successor,confirmedTitle,observation:o};
 const input={...fields,who,owner:who,ownerId,from:url};
 checkInput(index,tree,input);
 assert(confirmedTitle===successor&&title(successor)&&!/(?:…|\.\.\.)$/.test(successor),'confirmation required');
 if(previous!=null&&h.expectedOffice===undefined){
 const prior=o.rows.filter(r=>{
  const m=typeof r.href==='string'&&r.href.match(scoped);
  return m&&m[1]===project&&direct+m[2]===url;
 });
 assert(prior.length===1&&bareTitle(prior[0].name)===bareTitle(previous),'previous conversation');
 }
 const result=identify(input,index,tree);
 assert(result.status==='matched'&&result.url===conversationUrl,'successor conversation');
 rejectConflict(tree,{who,url:conversationUrl},undefined,index);
 if(link!==undefined)assert.deepEqual(link,{...fields,number:link.number},'different preview');
 if(request!==undefined){
  const expected=handoverRequest({appointed:index.departments.find(d=>d.name===who)?.appointed,owner:who,from:url,previous,successor,link:result,number:request.data.number});
  assert.deepEqual(request,expected,'only the exact handover notice is permitted');
 }
 return result;
}

export function prepareLink(index,tree,input){
 checkInput(index,tree,input);
 const {mode,owner,from,previous,successor,number,declaration}=input;
 if(mode==='start')assert(input.confirmedTitle===successor && successor,'manual title confirmation required');
 let result=identify(input,index,tree);
 // An auxiliary is never an unresolved successor: do not even emit a
 // provisional notice that would suspend the regular department's link.
 if(result.reason==='auxiliary')return {...result,request:null};
 if(mode==='start'){
  assert(!declaration,'reuse existing declaration');
  // Use only the already supplied project rows and the verified predecessor ID.
  const o=input.observation;
  if(previous!=null&&o?.complete===true&&o.project===input.project&&Array.isArray(o.rows)){
   const old=o.rows.filter(r=>{
    const m=typeof r?.href==='string'&&r.href.match(scoped);
    return m&&m[1]===input.project&&direct+m[2]===from;
   });
   if(old.length>1)return {...pending('ambiguous-previous'),request:null};
   if(old.length===1&&bareTitle(old[0].name)!==bareTitle(previous)){
    const seen=old[0].name;
    const candidate=title(seen)&&!/(?:…|\.\.\.)$/.test(seen)?nextName(seen):null;
    return {...pending('previous-title-changed'),observed:candidate?seen:null,candidate,request:null};
   }
  }
  if(result.status!=='matched'&&previous==null)return {...result,request:null};
  return {...result,reviewer:reviewer(owner),request:handoverRequest({appointed:index.departments.find(d=>d.name===owner)?.appointed,owner,number,from,previous,successor,link:result})};
 }
 // Existing paired originals, already checked by the ledger host. Allow
 // legacy prose for review only, after separate historical verification.
 const m=declaration;
 assert(m&&/^DEV-033\/[1-9]\d*$/.test(m.key)&&m.sender===owner&&m.recipient===reviewer(owner)&&
  hash(m.original)===m.digest&&m.original===m.paired,'unconfirmed declaration');
 const lines=m.original.split('\n'),body=lines.slice(4).join('\n');
 const compact=newDeclaration(body);
 if(compact){
  const wanted=handoverRequest({appointed:index.departments.find(d=>d.name===owner)?.appointed,owner,number:Number(m.key.slice(8)),successor,link:{status:'matched',url:compact.url}}).data;
  assert(m.original===['案件 DEV-033 ／ 便 '+m.key.slice(8).padStart(2,'0')+' ／ 未処理','送信元　'+owner,
   '宛先　'+wanted.to[0],'件名　'+wanted.subject,wanted.body].join('\n'),'declaration mismatch');
  if(isAuxiliary(owner,compact.url,m,index.taskRegistry))return {...pending('auxiliary'),request:null};
  if(mode==='supplement')return {status:'already_reported',request:null};
  result=reviewAlternate(index,tree,input,result,true);
  return {...(result.url&&result.url!==compact.url?pending('conflict'):result),key:m.key};
 }
 const recorded=body.split('\n')[0].match(/^旧スレ　(.+)$/)?.[1];
 const priorTitle=recorded&&previous&&bareTitle(recorded)===bareTitle(previous)?recorded:previous;
 const expected=handoverRequest({appointed:index.departments.find(d=>d.name===owner)?.appointed,owner,number:Number(m.key.slice(8)),from,previous:priorTitle,successor}).data;
 const seq=m.key.slice(8);
 assert(lines[0]==='案件 DEV-033 ／ 便 '+seq.padStart(2,'0')+' ／ 未処理'&&lines[1]==='送信元　'+owner&&
  lines[2]?.startsWith('宛先　')&&lines[2].slice(3).split('、').includes(reviewer(owner)),'declaration identity');
 const extra=body.slice(expected.body.length);
 const standard=lines[2]==='宛先　'+reviewer(owner)&&lines[3]==='件名　'+expected.subject&&body.startsWith(expected.body)&&
  (!extra||extra==='\n後継URL確認中　届出先で会話一覧を照合してください。'||
   (handoverClaim(body)&&extra==='\n後継直通URL　'+handoverClaim(body)));
 assert(standard||(mode==='review'&&m.legacyChecked===true&&body.includes(from)&&
  (body.includes('「'+previous+'」から「'+successor+'」へ')||inlineHandover(body,previous,from,successor))),'declaration mismatch');
 result=reviewAlternate(index,tree,input,result,standard||m.legacyChecked===true&&m.continuityChecked===true);
 const declared=handoverClaim(body);
 if(declared&&isAuxiliary(owner,declared,m,index.taskRegistry))return {...pending('auxiliary'),request:null};
 assert(!declared||declared!==from,'old URL');
 if(declared&&declared!==result.url)result=pending(result.url?'conflict':result.reason);
 if(mode==='review')return {...result,key:m.key}; // Never publish or acknowledge here.
 if(declared||!result.url)return {status:declared===result.url&&declared?'already_reported':result.status,request:null};
 return {...result,request:handoverRequest({appointed:index.departments.find(d=>d.name===owner)?.appointed,owner,number,from,previous,successor,link:result,parent:m.key})};
}


// Adapter for an authorized browser host. list() returns the visible rows of
// the specified project only. more() waits for those rows to expand.
// open() verifies a user-authored turn locally and returns no message text.
// No login, writes, new scheduled tasks, or polling on an unavailable host.
export async function lookup(index,tree,input,browser){
 // Check role and declaration before asking even for a read-only UI action.
 const preview=prepareLink(index,tree,{...input,observation:null});
 if(preview.reason==='auxiliary'||auxiliary(input,index))return {...pending('auxiliary'),request:null};
 const {project,successor,prior}=input;
 let observation;
 if(browser)try{
  let rows=[];
  for(;;){
   const page=await browser.list(project);
   if(isAuxiliary(input.owner,page?.conversationUrl,page,index.taskRegistry)||Array.isArray(page?.rows)&&
      page.rows.some(r=>r?.name===successor&&isAuxiliary(input.owner,r.href,r,index.taskRegistry)))
    return {...pending('auxiliary'),request:null};
   if(page?.project!==project||!Array.isArray(page.rows)||page.rows.length<=rows.length||
     rows.some((r,i)=>r.name!==page.rows[i]?.name||r.href!==page.rows[i]?.href))break;
   rows=page.rows.map(r=>({name:r.name,href:r.href,...(isAuxiliary(null,r.href,r,index.taskRegistry)?{generated:true}:{})}));
   if(page.complete===true){
    observation={project,rows,prior,complete:true};
    // Refuse ambiguous, foreign or historical links before navigating.
    const candidate=identify({...input,observation},index,tree);
    if(candidate.reason==='identity'){
     const row=rows.find(x=>x.name===successor);
     const opened=await browser.open(row.href,successor);
     if(isAuxiliary(input.owner,opened?.href,opened,index.taskRegistry))return {...pending('auxiliary'),request:null};
     const {name,href,userMatched}=opened;
     observation.opened={name,href,userMatched};
    }else if(candidate.reason==='missing'&&input.mode==='review'&&browser.reviewAlternates){
     // The screen reader returns only the positively identified project
     // rows. Re-open the sole candidate by its original scoped link.
     const alt=await browser.reviewAlternates(project,rows.map(r=>({...r})),successor);
     const hits=rows.filter(r=>r.href===alt?.matches?.[0]);
     if(alt?.complete===true&&alt.matches?.length===1&&hits.length===1){
      const check=identify({...input,successor:hits[0].name,observation},index,tree);
      if(check.reason==='auxiliary')return {...check,request:null};
      if(check.reason==='identity'){
       observation.alternates=alt;
       observation.opened=await browser.open(hits[0].href,successor);
      }
     }
    }
    break;
   }
   if(page.complete!==false||page.more!==true||rows.length>=10000)break;
   await browser.more(project);
  }
 }catch{observation=undefined}
 return prepareLink(index,tree,{...input,observation});
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  const read=p=>readFileSync(p,'utf8');
  const result=prepareLink(JSON.parse(read(process.argv[2])),read(process.argv[3]),JSON.parse(read(0)));
  process.stdout.write(JSON.stringify(result)+'\n');
 }catch{
  process.stderr.write('交代届の本人指定・登録・照合資料を再確認してください。\n');
  process.exitCode=2;
 }
}
