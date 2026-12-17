'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {refresh} = require('./handoff.cjs');

async function fixture(t, who = '試験担当') {
  const {rememberRole} = await import('../role.mjs');
  const dir = fs.mkdtempSync(join(tmpdir(), 'handoff-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const cwd = '/workspace/scratch/synthetic7';
  const ownerId = 'libfile_' + '1'.repeat(32);
  const url = 'https://chatgpt.com/c/00000000-0000-0000-0000-000000000015';
  const origin = {kind:'manual', designatedOwner:who, historyChecked:true, conversationUrl:url};
  const binding = {who,ownerId,url};
  const office = {who,ownerId,from:url.slice(0,-1)+'4',to:url,operation:'a'.repeat(64),
    version:17,successor:who+'15'};
  const input = {...binding,source:origin,ledger:{version:18}};
  assert.equal(rememberRole(input, office, cwd, dir).status, 'saved');
  const job = {job:'EX-001',state:'保留',assignee:who,hold:'判断待ち',resume:'本人の承認',
    next:'再確認',decision:'配布停止',artifact:'試験記録',version:'1'.repeat(64)};
  const view = {
    status:'checked', cursor:'b'.repeat(64), pending:1, closed:[],
    letters:[{key:'EX-003/1',original:'SECRET',subject:'SECRET',digest:'c'.repeat(64)}],
    jobs:[job,{...job,job:'EX-002',state:'凍結',next:null,version:'2'.repeat(64)},
      {...job,job:'EX-003',state:'完了',hold:null,resume:null,version:'3'.repeat(64)}],
    resume:{who,current:true,url:'registered',versions:[5,9,18],expectedOffice:office.operation,
      unconfirmed:['EX-004'],frozenJobs:['EX-002'],frozen:false},
    repositories:{status:'verified',items:[{who,status:'verified',repo:'test/project',id:14,branch:'dev'}]}
  };
  const revision = '1'.repeat(40), calls = {views:0, git:0};
  const turn = {revision,async inspect(purpose,cursor,previous) {
    calls.views++;
    assert.deepEqual([purpose,cursor,previous], ['resume',undefined,[]]);
    return view;
  }};
  const git = async (op, {repo_full_name:repo, commit_sha:branch}) => {
    calls.git++;
    assert.equal(op, 'fetch_commit');
    assert.equal(branch, repo === 'test/project' ? 'dev' : 'main');
    return {repository_full_name:repo,commit:{sha:branch === 'main' ? revision : '2'.repeat(40)}};
  };
  const options = {turn,git,binding,origin,privateDir:dir,cwd,roleDir:dir};
  return {options,calls,view,run:() => refresh(options)};
}

test('handoff / unchanged synthetic inputs suppress one of two writes', async t => {
  const {run,calls,options,view} = await fixture(t);
  const first = await run();
  assert.equal(first.status,'saved');
  const raw = fs.readFileSync(first.file, 'utf8');
  const {data} = JSON.parse(raw);
  assert.equal(fs.statSync(first.file).mode & 0o777, 0o600);
  assert.doesNotMatch(raw,/SECRET|chatgpt\.com|libfile_/);
  assert.equal(data.referenceOnly,true);
  assert.deepEqual(data.remaining,view.jobs.slice(0,2));
  assert.deepEqual(data.completedWithMail,[view.jobs[2]]);
  assert.deepEqual(data.unconfirmed,['EX-004']);
  assert.deepEqual(data.frozenJobs,['EX-002']);
  assert.equal(data.implementation[0].sha,'2'.repeat(40));
  assert.equal(data.role.title,'試験担当15');
  const inode = fs.statSync(first.file).ino;
  const second = await run();
  assert.deepEqual(second,{...first,status:'same'});
  assert.equal(fs.statSync(first.file).ino,inode);
  assert.deepEqual(calls,{views:4,git:8});
  // Explicit baseline: same document and inputs, unconditional local saves.
  const baseline = join(options.privateDir,'fixture-baseline.json');
  let before = 0;
  for (const result of [first, second]) {
    fs.writeFileSync(baseline,fs.readFileSync(result.file),{mode:0o600});
    before++;
  }
  assert.equal(fs.readFileSync(baseline,'utf8'), raw);
  const after = [first,second].filter(x => x.status === 'saved').length;
  assert.deepEqual([before,after],[2,1]);
  t.diagnostic('synthetic private writes ' + before + ' -> ' + after +
    ', verified reads ' + JSON.stringify(calls) + ', bytes ' + Buffer.byteLength(raw));
});

test('handoff / refresh after completion, resist rollback and directory drift', async t => {
  const {run,view} = await fixture(t);
  const a = await run();
  view.jobs.shift();
  view.cursor = 'd'.repeat(64);
  view.resume.versions[2]++;
  const b = await run();
  assert.equal(b.status,'saved');
  assert.equal(b.file,a.file);
  assert.notEqual(a.sha256,b.sha256);
  assert.equal(b.remaining,1);
  const saved = fs.readFileSync(b.file);
  view.resume.versions[2]--;
  assert.equal((await run()).status,'unconfirmed');
  view.resume.versions[2]++;
  view.repositories.items[0].who = '他担当';
  assert.equal((await run()).status,'unconfirmed');
  assert.deepEqual(fs.readFileSync(a.file), saved);
});

test('handoff / refuse incomplete, foreign, stale and changing evidence', async t => {
  const cases = [
    ({options:o}) => {o.binding.ownerId = 'libfile_'+'2'.repeat(32)},
    ({options:o}) => {o.origin.historyChecked = false},
    ({options:o}) => {o.origin.conversationUrl += '0'},
    ({options:o}) => {o.turn.revision = '0'.repeat(40)},
    ({options:o}) => {o.git = async () => {throw Error('SECRET')}},
    ({view:v}) => {v.resume.busy = '他担当'},
    ({view:v}) => {v.resume.current = false},
    ({view:v}) => {v.resume.expectedOffice = null},
    ({view:v}) => {v.resume.versions[2] = 16},
    ({view:v}) => {v.jobs[0].version = 'unknown'},
    ({view:v}) => {v.pending = 2},
    ({view:v}) => {v.repositories.status = 'unverified'},
    ({view:v, options:o}) => {o.turn.inspect = async () => {v.resume.versions[2]++; return v}},
    ({options:o}) => {
      const git = o.git;
      let i = 0;
      o.git = async (...args) => ++i === 3 ? {commit:{sha:'c'.repeat(40)}} : git(...args);
    }
  ];
  for (const inject of cases) {
    const f = await fixture(t);
    inject(f);
    const r = await f.run();
    assert.equal(r.status,'unconfirmed');
    assert.doesNotMatch(JSON.stringify(r),/SECRET/);
    assert.ok(!fs.readdirSync(f.options.privateDir).some(x => x.startsWith('handoff-')));
  }
});

test('handoff / keep concurrent, tampered, linked and non-private files untouched', async t => {
  const {run,options} = await fixture(t);
  const {file} = await run();
  fs.mkdirSync(file+'.lock');
  assert.equal((await run()).status, 'unconfirmed');
  fs.rmdirSync(file+'.lock');
  fs.writeFileSync(file, '{}');
  assert.equal((await run()).status,'unconfirmed');
  assert.equal(fs.readFileSync(file,'utf8'), '{}');
  fs.renameSync(file,file+'.other');
  fs.symlinkSync(file+'.other', file);
  assert.equal((await run()).status,'unconfirmed');
  assert.ok(fs.lstatSync(file).isSymbolicLink());
  fs.unlinkSync(file);
  fs.chmodSync(options.privateDir, 0o755);
  assert.equal((await run()).status,'unconfirmed');
  assert.ok(!fs.existsSync(file));
});

const management = 'システム管理部門';
const absent = () => ({status:'unregistered',source:'organization',items:[]});

test('handoff / explicit management exception verifies common main twice and preserves the reference only view', async t => {
  const {options,view,run,calls} = await fixture(t, management);
  view.repositories = absent();
  const saved = await run();
  assert.equal(saved.status,'saved');
  assert.equal(saved.implementationStatus,'not_applicable');
  assert.deepEqual(calls,{views:2,git:2});
  const raw = fs.readFileSync(saved.file,'utf8');
  const {data} = JSON.parse(raw);
  assert.equal(data.referenceOnly,true);
  assert.equal(data.templates,options.turn.revision);
  assert.equal(data.repositorySource,'organization');
  assert.equal(data.implementationStatus,'not_applicable');
  assert.equal(data.implementationReason,'専用リポジトリ非該当');
  assert.deepEqual(data.implementation,[]);
  assert.deepEqual(data.remaining,view.jobs.slice(0,2));
  assert.deepEqual(data.frozenJobs,['EX-002']);
  assert.equal(data.pending.length,1);
  assert.doesNotMatch(raw,/SECRET|chatgpt\.com|libfile_/);
  assert.deepEqual(await run(),{...saved,status:'same'});
  options.git = async () => ({commit:{sha:'0'.repeat(40)}});
  assert.equal((await run()).status,'unconfirmed');
  assert.equal(fs.readFileSync(saved.file,'utf8'),raw);
});

test('handoff / missing registrations, incomplete directories and uncertain assignments never imply exemption', async t => {
  for (const owner of ['AsaYomi専用開発スレ','システム管理部門2','試験担当']) {
    const {options,view,run,calls} = await fixture(t,owner);
    view.repositories = absent();
    options.noImplementationOwner = owner;
    assert.equal((await run()).status,'unconfirmed');
    assert.equal(calls.git,0);
  }
  const {options,view,run,calls} = await fixture(t,management);
  const original = view.repositories;
  for (const patch of [
    {status:'unconfirmed'}, {status:'directory_unverified'}, {status:'unverified'},
    {status:'verified'}, {status:'retired'}, {status:undefined}, {items:null},
    {items:original.items}, {source:'supplement'}, {source:undefined}, {error:true}
  ]) {
    view.repositories = {...absent(),...patch};
    assert.equal((await run()).status,'unconfirmed');
  }
  assert.equal(calls.git,0);
  view.repositories = absent();
  let pass = 0;
  const inspect = options.turn.inspect;
  options.turn.inspect = async () => ({...view,repositories:++pass === 1 ? absent() : original});
  assert.equal((await run()).status,'unconfirmed');
  assert.ok(!fs.readdirSync(options.privateDir).some(x => x.startsWith('handoff-')));
  options.turn.inspect = inspect;
  const initial = await run();
  assert.equal(initial.status,'saved');
  view.repositories = original;
  const registered = await run();
  assert.equal(registered.status,'saved');
  const raw = fs.readFileSync(registered.file,'utf8');
  const {data} = JSON.parse(raw);
  assert.equal(data.implementation.length,1);
  assert.ok(!('implementationStatus' in data));
  view.repositories = absent();
  assert.equal((await run()).status,'unconfirmed');
  assert.equal(fs.readFileSync(registered.file,'utf8'),raw);
});

async function hostFixture(t,who) {
  const {options:o,view,calls} = await fixture(t,who);
  let captured;
  // Use the documented host loading guard on the actual returned source.
  const source = fs.readFileSync(require.resolve('./handoff-host.cjs'), 'utf8');
  assert.ok(!source.includes('tokens truncated'));
  const adapter = {};
  Function('module', source)(adapter);
  const host = adapter.exports;
  const ready = {repo:'synthetic',revision:o.turn.revision};
  const direct = {binding:o.binding,origin:o.origin,privateDir:o.privateDir,ready};
  const location = {cwd:o.cwd,roleDir:o.roleDir};
  const dir = '/tmp/handoff.123456789abc';
  let payload = '';
  const flags = {changed:false,cleaned:false,truncated:false};
  view.jobs[0].decision = "確認 ' $(exit 1) " + '試験'.repeat(13000);
  const tools = {
    inspect:o.turn.inspect,
    async mcp__codex_apps__github_fetch_commit(args) {
      return {structuredContent:await o.git('fetch_commit',args)};
    },
    async exec_command({cmd}) {
      const ok = output => ({exit_code:0,output});
      if (cmd.startsWith('umask 077; mkdir -p ')) {
        // The synthetic revision maps to this checkout. Only the files requested
        // by the host are visible to the reader and its transitive imports.
        const staged = fs.mkdtempSync(join(o.privateDir,'reader-'));
        fs.mkdirSync(join(staged,'development'));
        const [mkdir,...exports] = cmd.split(' && ');
        assert.equal(mkdir,'umask 077; mkdir -p '+dir+'/tools/development');
        for (const command of exports) {
          const file = command.split(':tools/')[1].split(' > ')[0];
          assert.match(file,/^(?:development\/)?[\w-]+\.[\w]+$/);
          assert.equal(command,"git -C 'synthetic' show "+ready.revision+':tools/'+file+' > '+dir+'/tools/'+file);
          fs.copyFileSync(join(__dirname,'..',file),join(staged,file));
        }
        captured = require(join(staged,'development/handoff.cjs')).captured;
        return ok('');
      }
      if (cmd.includes(' show ')) return ok('module.exports=async function open({tools,revision}){return {revision,inspect:tools.inspect}}' +
        (flags.truncated ? '\n// 700 tokens truncated' : ''));
      if (cmd.includes('mktemp ')) return ok(dir);
      if (cmd.startsWith('umask 077; printf ')) {
        assert.ok(cmd.endsWith(' >> '+dir+'/input'));
        payload += cmd.slice("umask 077; printf '%s' '".length,-("' >> "+dir+'/input').length).replaceAll("'\\''","'");
        return ok('');
      }
      if (cmd.includes(' && node ')) {
        const data = JSON.parse(payload);
        payload = '';
        assert.ok(!JSON.stringify(data).includes('SECRET'));
        if (flags.changed && data.frames) data.frames[1].refs[0].args.commit_sha = 'wrong';
        try {
          return ok(JSON.stringify(await captured(data, location)));
        } catch (err) {
          flags.readerError = err;
          throw err;
        }
      }
      if (cmd === 'rm -rf -- '+dir) {flags.cleaned = true;return ok('')}
      throw Error('unexpected call');
    }
  };
  return {host,direct,tools,flags,view,calls,o};
}

test('handoff / Work Mode adapter loads an isolated reader and runs two fresh connector passes', async t => {
  const {host,direct,tools,flags,view,calls,o} = await hostFixture(t);
  flags.truncated = true;
  assert.equal((await host({...direct,tools})).status,'unconfirmed');
  assert.deepEqual(calls,{views:0,git:0});
  flags.truncated = false;
  const saved = await host({...direct,tools});
  assert.ifError(flags.readerError);
  assert.equal(saved.status,'saved');
  assert.equal(flags.cleaned,true);
  assert.deepEqual(calls,{views:2,git:4});
  const raw = fs.readFileSync(saved.file,'utf8');
  assert.equal(JSON.parse(raw).data.remaining[0].decision, view.jobs[0].decision);
  flags.changed = true;
  assert.equal((await host({...direct,tools})).status,'unconfirmed');
  assert.equal(fs.readFileSync(saved.file,'utf8'),raw);
  flags.changed = false;
  o.origin.historyChecked = false;
  assert.equal((await host({...direct,tools})).status,'unconfirmed');
  assert.deepEqual(calls,{views:4,git:8});
});

test('handoff / Work Mode accepts only a corroborated management exception and refuses stale evidence', async t => {
  const {host,direct,tools,flags,view,calls} = await hostFixture(t,management);
  const run = () => host({...direct,tools});
  for (const patch of [{status:'unverified'},{source:'supplement'},{items:view.repositories.items}]) {
    view.repositories = {...absent(),...patch};
    assert.equal((await run()).status,'unconfirmed');
  }
  assert.equal(calls.git,0);
  view.repositories = absent();
  const saved = await run();
  assert.equal(saved.status,'saved');
  assert.equal(saved.implementationStatus,'not_applicable');
  assert.equal(calls.git,2);
  const raw = fs.readFileSync(saved.file,'utf8');
  assert.deepEqual(JSON.parse(raw).data.implementation,[]);
  flags.changed = true;
  assert.equal((await run()).status,'unconfirmed');
  assert.equal(fs.readFileSync(saved.file,'utf8'),raw);
  const app = await hostFixture(t,'AsaYomi専用開発スレ');
  app.view.repositories = absent();
  assert.equal((await app.host({...app.direct,tools:app.tools})).status,'unconfirmed');
  assert.equal(app.calls.git,0);
});
