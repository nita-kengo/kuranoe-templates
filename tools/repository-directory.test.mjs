import test from 'node:test';
import assert from 'node:assert/strict';
import repos from './repository-directory.cjs';
import {hash} from './work-ledger.mjs';
import {directoryProposal} from './ledger-overview.mjs';
const row={who:'部門甲',repo:'sample/team',id:101,branch:'main',visibility:'private',scope:'共通'};
const cat={schema:1,rows:[row,{...row,who:'部門乙',scope:'アプリ'},{...row,id:102,repo:'sample/two'}],unresolved:['部門丙']};
const names=['部門甲','部門乙','部門丙','部門丁','取締役会'];
const tree='# 組織図\n\n- 部門甲（後継URL確認中）\n\n## 更新履歴\n\n既存の履歴\n';
const part=repos.render(tree,cat),raw=JSON.stringify(cat)+'\n';
const pinned=text=>text===raw?repos.digest:hash(text);
const mock=(transform=x=>x,branch='main')=>{
 const ids=[];
 return {ids,async mcp__codex_apps__github_get_repo({repository_id:id}){
  ids.push(id);
  return {structuredContent:transform({id:String(id),owner:{login:'sample'},repository_full_name:id===101?'sample/team':'sample/two',
   visibility:'private',default_branch:'main',archived:false,permissions:{pull:true,push:false}})};
 },async mcp__codex_apps__github_search_branches(){return {content:[{text:JSON.stringify({branches:[{branch}]})}]}}};
};
test('DEV-033 担当欄は名簿と履歴を保存し再生成しても一意',()=>{
 assert.deepEqual(repos.validate(cat,names),cat);
 assert.deepEqual(repos.decode(repos.section(part)),cat);
 assert.equal(repos.render(part,cat),part);
 assert.equal(part.replace(repos.block(cat)+'\n\n',''),tree);
 assert.equal(repos.select(part,names,'部門丙',pinned).status,'unconfirmed');
 assert.equal(repos.select(part,names,'部門丁',pinned).status,'unregistered');
 assert.equal(repos.select(part,names,'取締役会',pinned,undefined,true).catalog.rows.length,3);
 assert.equal(repos.select(part,names,'部門甲',pinned,undefined,true).status,'directory_unverified');
});
test('DEV-033 重複・改変・名簿外・未確認との競合を拒否',()=>{
 for(const edit of [c=>c.rows.push(row),c=>c.rows[1].branch='old',c=>c.rows[1].id=102,c=>c.rows[1].who='不明',
  c=>c.unresolved.push('部門甲'),c=>c.rows[0].scope='a\nb',c=>c.rows[0].id=1.5,c=>c.rows[0].extra='unknown']){
  const c=structuredClone(cat);edit(c);assert.throws(()=>repos.validate(c,names));
 }
 for(const t of [part+part,part.replace('github.com','example.org'),part.replace('部門乙','部門丁'),part.replace('101','123')]){
  let read=false;
  assert.equal(repos.select(t,names,'部門甲',pinned,()=>{read=true}).status,'directory_unverified');
  assert.equal(read,false);
 }
 assert.throws(()=>directoryProposal({},tree,{kind:'repositories',change:{name:'他者',key:'DEV-033/1',catalog:cat}}));
 assert.throws(()=>repos.pinned(cat,names,hash));
 assert.equal(repos.select(tree,names,'部門甲',hash).needCatalog,repos.file);
 assert.equal(repos.select(tree,names,'部門甲',pinned,()=>({id:'wrong',raw})).status,'directory_unverified');
});
test('DEV-033 交代時は自担当だけ全件照合。書き込みと閲覧を区別',async()=>{
 const tools=mock();
 const x=await repos.check(tools,repos.select(part,names,'部門甲',pinned));
 assert.deepEqual(tools.ids,[101,102]);assert.equal(x.status,'verified');assert.equal(x.items[0].pushPermission,false);
 const y=await repos.check(tools,repos.select(part,names,'部門乙',pinned));
 assert.equal(y.items.length,1);assert.equal(y.items[0].scope,'アプリ');
 assert.equal((await repos.check(tools,repos.select(part,names,'部門丙',pinned))).status,'unconfirmed');
 assert.deepEqual(tools.ids,[101,102,101]);
});
test('DEV-033 取得拒否・同名別ID・改称・ブランチ・公開範囲の変化は未確認',async()=>{
 const sel=repos.select(part,names,'部門甲',pinned);
 for(const bad of [{id:'99'},{repository_full_name:'sample/old'},{owner:{login:'other'}},{default_branch:'dev'},
  {visibility:'public'},{archived:true},{permissions:{pull:false}},{error:'redacted'}]){
  const x=await repos.check(mock(r=>r.id==='101'?{...r,...bad}:r),sel);
  assert.equal(x.status,'unverified');assert.equal(x.items[1].status,'verified');
 }
 for(const t of [mock(x=>x,'main-dev'),{},mock(()=>{throw Error('sensitive')})]){
  const x=await repos.check(t,sel);assert.equal(x.status,'unverified');assert(!JSON.stringify(x).includes('sensitive'));
 }
});
