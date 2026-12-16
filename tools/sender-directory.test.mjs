import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {appointmentDraft,bind,filename,hash,init} from './work-ledger.mjs';
import {directoryDigest,render} from './workspace.mjs';
import {batchPlan,directoryProposal,handoverPlan,registrationPlan,verifyRoster} from './ledger-overview.mjs';
import {senderCodes} from './sender-id.mjs';
import {senderSchema} from './sender-delivery.mjs';
import {migrateMail} from './sender-migration.mjs';
import {assign,foundingDraft,seal,sequence,targets} from './ledger-lanes.mjs';
import {initOffice,checkInitialSchema} from './sender-directory.mjs';
import policy from './project-policy.cjs';
import {directoryStep} from './save-check.mjs';

const lead='開発統括',board='取締役会',office='架空の新設室1',date='2026-12-16';
const project='g-p-'+'a'.repeat(32);
const url=n=>'https://chatgpt.com/c/00000000-0000-0000-0000-'+String(n).padStart(12,'0');
function setup(){
 const departments=[lead,board].map((name,i)=>({name,file:filename(name),library_file_id:'libfile_d'+i,
  url:url(i),anchor:{version:0,sha256:hash(name)}}));
 const tree=render(departments.map(d=>'- ['+d.name+']('+d.url+')').join('\n')+'\n',{departments});
 const assignments=[{id:'libfile_d0',code:'統'},{id:'libfile_d1',code:'役'},{id:'libfile_past',code:'旧'}];
 const ix={mode:'direct',cutover:{at:'t'},org_version:'1',org_sha256:hash(tree),org_project:project,
  org_directory_sha256:directoryDigest(tree,departments),departments,
  lanes:{schema:2,epoch:hash('epoch'),counters:[{id:'libfile_c0'},{id:'libfile_c1'}]},
  senderMode:{schema:1,phase:'active',assignments,prior:structuredClone(assignments)}};
 const change={name:office,parent:lead,url:url(2),id:'libfile_new',version:0,sha256:hash('new'),key:'DEV-033/1',
  date,appointment:{role:'架空の照合',project}};
 return {ix,tree,change};
}
const codes=ix=>senderCodes(ix.departments,ix.senderMode.assignments,ix.senderMode.prior);
test('新設時だけ固定IDからコードを決定し、通知と保存対象に含める。既存の指定を優先',()=>{
 const {ix,tree,change}=setup(),before=structuredClone(ix);
 const p=registrationPlan(ix,tree,change),mode=p.index.senderMode;
 assert.equal(codes(p.index)[office],'HYYAYW');
 assert.match(p.notice,/　送信元コード　HYYAYW$/);
 assert.deepEqual(mode.prior,mode.assignments);
 assert.deepEqual(mode.assignments.slice(0,-1),ix.senderMode.assignments);
 const alt=registrationPlan(ix,tree,{...change,name:'架空の改名先',url:url(9)});
 assert.equal(codes(alt.index)['架空の改名先'],codes(p.index)[office]);
 const chosen=registrationPlan(ix,tree,{...change,senderCode:'選'});
 assert.equal(codes(chosen.index)[office],'選');
 assert.equal(chosen.tree,p.tree);
 assert.notEqual(chosen.notice,p.notice);
 assert.deepEqual(directoryProposal(ix,tree,{kind:'appointment',change,notice:'DEV-033/2'}),p);
 assert.deepEqual(ix,before);
 const {appointment,...reg}=change;
 const oldRequest={...reg,name:'WalkHeading'};
 assert.equal(codes(directoryProposal(ix,tree,{kind:'registration',change:oldRequest,notice:'DEV-033/2'}).index).WalkHeading,'HYYAYW');
});
test('未確認の対応表、重複、廃止済みID・コード、無効な便番号、移行中の更新を拒否',()=>{
 const {ix,tree,change}=setup();
 for(const patch of [{id:'libfile_past'},{id:'libfile_c0'},{key:'DEV-033/統1'},{key:'DEV-033/9007199254740992'},
  ...['統','旧','A0','lower','',null,undefined].map(senderCode=>({senderCode}))])
  assert.throws(()=>registrationPlan(ix,tree,{...change,...patch}));
 for(const mutate of [x=>delete x.senderMode,x=>delete x.senderMode.prior,x=>x.senderMode.assignments.pop(),
  x=>x.senderMode.assignments[0].code='異',x=>x.lanes.schema=1,x=>x.senderMode.prior.shift(),
  x=>x.senderMode.legacyJob='DEV-048',
  ...['prepared','draining','read-only','invalid'].map(phase=>x=>x.senderMode.phase=phase)]){
  const invalid=structuredClone(ix);mutate(invalid);
  assert.throws(()=>registrationPlan(invalid,tree,change));
 }
 for(const notice of ['DEV-033/役2','DEV-033/1','DEV-048/2'])
  assert.throws(()=>directoryProposal(ix,tree,{kind:'appointment',change,notice}));
 for(const list of [ix.senderMode.assignments,ix.senderMode.prior])list[2].code='HYYAYW';
 assert.throws(()=>registrationPlan(ix,tree,change),/reused code/);
 assert.equal(codes(registrationPlan(ix,tree,{...change,senderCode:'別'}).index)[office],'別');
});
test('交代と改名、URL確認待ちと続報は元の固定ID・コードを継承する',()=>{
 const {ix,tree,change}=setup(),p=registrationPlan(ix,tree,change);
 const move={name:office,from:change.url,to:url(4),date,key:'DEV-033/3'};
 const held=handoverPlan(p.index,p.tree,{...move,to:null});
 const next=handoverPlan(held.index,held.tree,move);
 const batch=batchPlan(p.index,p.tree,[{name:office,from:change.url,to:url(5),date,
  steps:[{key:move.key,previous:office,successor:'架空の別名2'},{key:'DEV-033/4',previous:'架空の別名2',successor:'新しい表示名3'}]}]);
 for(const result of [held,next,batch]){
  assert(verifyRoster(result.index,result.tree));
  assert.deepEqual(result.index.senderMode,p.index.senderMode);
  assert.equal(result.index.departments.at(-1).library_file_id,change.id);
  assert.equal(codes(result.index)[office],'HYYAYW');
 }
 assert.throws(()=>handoverPlan(p.index,p.tree,{...move,key:'DEV-033/新3'}));
 const changed=structuredClone(p.index);changed.senderMode.assignments.at(-1).code='改';
 assert.throws(()=>handoverPlan(changed,p.tree,move),/immutable sender code/);
});
test('従来の schema 1 にコードや通知欄を追加しない',()=>{
 const {ix,tree,change}=setup();ix.lanes.schema=1;delete ix.senderMode;
 const p=registrationPlan(ix,tree,change);
 assert(!Object.hasOwn(p.index,'senderMode'));
 assert.equal(p.notice,['新設照合',office,lead,change.key,change.url,change.id,0,change.sha256,date,2,
  ix.org_sha256,hash(p.tree),'着任届',hash(appointmentDraft(change).body)].join('　'));
 assert.throws(()=>registrationPlan(ix,tree,{...change,senderCode:'新'}));
});

test('新設台帳は現行の方式で一度だけ作成。移行中、未確認の組織図、既存台帳は拒否',t=>{
 const {ix,tree}=setup(),root=mkdtempSync(join(tmpdir(),'sender-initial-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const path=n=>join(root,filename(n));
 const old=structuredClone(ix);old.lanes.schema=1;delete old.senderMode;
 const previous='既存の形式',legacy=path(previous),current=path(office);
 initOffice(legacy,previous,old,tree);
 const db=new DatabaseSync(legacy);
 try{
  assert.doesNotThrow(()=>checkInitialSchema(db,old));
  assert.throws(()=>checkInitialSchema(db,ix),/unverified initial sender schema/);
  db.exec(senderSchema);
  assert.throws(()=>checkInitialSchema(db,ix),/unmigrated initial mail/);
 }finally{db.close()}
 assert.throws(()=>initOffice(current,office,ix,tree+' '),/unconfirmed directory/);
 assert.throws(()=>initOffice(current,office,{...ix,operation:{}},tree),/unconfirmed directory/);
 assert.throws(()=>initOffice(path(lead),lead,ix,tree),/existing office/);
 const held={...ix,senderMode:{...ix.senderMode,phase:'prepared'}};
 assert.throws(()=>initOffice(current,office,held,tree),/inactive sender directory/);
 const info=initOffice(current,office,ix,tree);
 assert.deepEqual(info,{file:filename(office),owner:office,sha256:hash(readFileSync(current))});
 assert.throws(()=>initOffice(current,office,ix,tree),/existing ledger/);
 assert.equal(hash(readFileSync(current)),info.sha256);
 const cx=new DatabaseSync(current);
 try{
  checkInitialSchema(cx,ix);
  cx.exec('CREATE TRIGGER unknown AFTER INSERT ON mail BEGIN SELECT 1; END');
  assert.throws(()=>checkInitialSchema(cx,ix),/unknown initial trigger/);
  cx.exec('DROP TRIGGER unknown; DROP TABLE sender_deferred_progress');
  assert.throws(()=>checkInitialSchema(cx,ix),/unverified initial sender schema/);
 }finally{cx.close()}
});

test('DEV-033 は旧採番経路。新設届の受領とコードを含む両台帳の事前通知が一致して初めて公開',t=>{
 const {ix,tree,change}=setup();
 const root=mkdtempSync(join(tmpdir(),'sender-directory-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const path=n=>join(root,filename(n)),sha=p=>hash(readFileSync(p));
 const users=[lead,board,office],actor=n=>bind(n,path(n),users);
 for(const n of [lead,board]){
  init(path(n),n);
  const db=new DatabaseSync(path(n));
  try{migrateMail(db);db.exec(senderSchema)}finally{db.close()}
 }
 change.sha256=initOffice(path(office),office,ix,tree).sha256;
 const first=actor(office).send({...appointmentDraft(change),number:1});
 assert.equal(first,change.key);actor(office).deliver(first,board,path(board));
 actor(board).receive(first,'確認',actor(board).read(first).digest);
 seal(path(office),{owner:office,id:change.id,epoch:ix.lanes.epoch,version:1,previous:change.sha256,operation:hash(first),pairs:[]});
 const p=registrationPlan(ix,tree,change);
 const draft={caseId:'DEV-033',subject:'新設の事前通知',body:p.notice,to:[lead]};
 const notice=actor(board).send({...draft,number:2,parents:[first]});
 actor(board).deliver(notice,lead,path(lead));
 const proof=(id,path,version)=>({id,path,version,sha256:sha(path)});
 for(const d of ix.departments)d.anchor.sha256=sha(path(d.name));
 const indexPath=join(root,'Kuranoe-Work-Index.json'),treePath=join(root,'Kuranoe-Organization-Tree.md');
 writeFileSync(indexPath,JSON.stringify(ix));writeFileSync(treePath,tree);
 const base=proof('idx',indexPath,1),org=proof('tree',treePath,1);
 const s={who:board,url:url(1),ownerId:'libfile_d1',pins:{idx:'idx',org:'tree'},base,tree:org,
  publish:true,handover:{kind:'appointment',change,notice},proofs:[proof('libfile_d1',path(board),0),
   proof('libfile_d0',path(lead),0),proof(change.id,path(office),1)]};
 assert.equal(targets({...s,draft}).numberId,sequence({...s,caseId:'DEV-033'}).id);
 assert.deepEqual(sequence({...s,caseId:'DEV-048'}),{status:'sender_required'});
 assert.deepEqual(targets({...s,draft:{...draft,caseId:'DEV-048'}}),{sender:true,ids:['libfile_d1','libfile_d0']});
 const href=change.url.replace('/c/','/g/'+project+'/c/');
 const observation={project,complete:true,prior:[],rows:[{name:office,href}],
  opened:{name:office,href,userMatched:true,author:'user',source:'original',formalName:office,roleAssigned:true}};
 const source={kind:'manual',designatedOwner:office,conversationUrl:change.url,appointment:{...change.appointment,
  parent:lead,ownerId:change.id,sha256:change.sha256,confirmedTitle:office,roleAssigned:true,stamp:policy.current().stamp,observation}};
 const founder={base,tree:org,pins:s.pins,who:office,ownerId:change.id,url:change.url,source};
 const announcement=foundingDraft(founder);
 assert.deepEqual(announcement,appointmentDraft(change));
 assert.equal(targets({...founder,draft:announcement}).numberId,sequence({...founder,caseId:'DEV-033'}).id);
 assert.throws(()=>targets({...founder,draft:{...announcement,caseId:'DEV-048'}}));
 assert.equal(assign({...founder,draft:announcement,rows:[s.proofs[2],s.proofs[0]]}).status,'already_sent');
 // Even a correctly hashed legacy DB cannot issue a founding notice or enter
 // the registry through the older registration route after activation.
 const old=join(mkdtempSync(join(root,'old-')),filename(office));init(old,office);
 const unready=structuredClone(founder);
 unready.source.appointment.sha256=sha(old);
 assert.throws(()=>assign({...unready,draft:foundingDraft(unready),rows:[proof(change.id,old,0),s.proofs[0]]}),
  /unverified initial sender schema/);
 const {appointment,...reg}=change;
 const name='WalkHeading';init(path(name),name);
 const registration={kind:'registration',change:{...reg,name,sha256:sha(path(name))},notice};
 assert.throws(()=>directoryStep({...s,handover:registration,proofs:[...s.proofs.slice(0,2),proof(change.id,path(name),0)]}),
  /unverified initial sender schema/);
 const altered={...s.handover,change:{...change,senderCode:'別'}};
 assert.throws(()=>directoryStep({...s,handover:altered}),/notice mismatch/);
 for(const phase of ['reserve','publishDirectory','confirmDirectory']){
  const ready=directoryStep(s);assert.equal(ready.phase,phase);
  const remote=phase==='publishDirectory'?org:base;
  const out=directoryStep({...s,phase,remote,intent:{action:'syncDirectory',id:ready.id}},true);
  assert.equal(out.request.expected_current_version,remote.version);
  writeFileSync(remote.path,readFileSync(out.request.file));
  remote.sha256=sha(remote.path);remote.version++;
  const current=JSON.parse(readFileSync(indexPath));
  if(phase!=='confirmDirectory')assert.deepEqual(current.senderMode,ix.senderMode);
  else{
   assert(verifyRoster(current,readFileSync(treePath,'utf8')));
   assert.deepEqual(current.senderMode,p.index.senderMode);
   assert.equal(codes(current)[office],'HYYAYW');
  }
 }
});
