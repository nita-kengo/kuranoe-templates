// Private, read-only projection. Only a trusted host supplies the bound turn,
// the observed conversation, the connector and the private directory.
'use strict';
const fs = require('node:fs');
const {join, isAbsolute} = require('node:path');
const {createHash} = require('node:crypto');
const assert = require('node:assert/strict');

const templates = 'nita-kengo/kuranoe-templates';
// DEV-048/76. Only an explicit, reviewed assignment qualifies. Neither an
// empty directory nor a caller-supplied flag establishes a department's role.
const noImplementationOwners = new Set(['システム管理部門']);
const noImplementation = (role, old) => noImplementationOwners.has(role.owner) &&
  (!old || (old.data.implementationStatus === 'not_applicable' &&
    Array.isArray(old.data.implementation) && old.data.implementation.length === 0));
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const digest = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const text = x => typeof x === 'string' && x.trim().length > 0;
const revision = x => Number.isSafeInteger(x) && x >= 0;

async function roleReader({binding:b, origin:o, cwd=process.cwd(), roleDir}) {
  const {currentRole} = await import('../role.mjs');
  const {folder} = await import('../workspace.mjs');
  const workspace = folder(cwd);
  assert(workspace && o.kind === 'manual' && !o.acting && !o.succession && !b.pending);
  assert(b.who !== 'ThreadDeck' && b.who === o.designatedOwner &&
    b.url === o.conversationUrl && /^libfile_[a-f0-9]{32}$/.test(b.ownerId));
  const dir = roleDir ?? cwd.match(/^\/workspace\/scratch\/[a-z0-9_-]+/i)[0];
  const file = join(dir, 'Kuranoe-Current-Role-' + workspace + '.json');
  return () => {
    const stat = fs.lstatSync(file);
    assert(stat.isFile() && stat.size <= 8192 && !fs.existsSync(file + '.lock'));
    const raw = fs.readFileSync(file, 'utf8');
    const role = currentRole(o, cwd, dir);
    assert(role.status === 'role-only' && role.owner === b.who);
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
    const r = JSON.parse(raw);
    assert(r.ledger === b.ownerId && r.url === b.url && r.owner === b.who &&
      role.title === r.title && (o.confirmedTitle == null || o.confirmedTitle === (r.title ?? r.owner)));
    return {owner:r.owner, title:r.title, generation:r.generation, operation:r.operation,
      digest:r.digest, ledgerDigest:hash(r.ledger)};
  };
}

function project(v, role) {
  const r = v.resume;
  assert(v.status === 'checked' && digest(v.cursor) && !v.incomplete?.length &&
    r.current === true && r.url === 'registered' && !r.frozen && !r.busy &&
    r.who === role.owner && r.expectedOffice === role.operation);
  assert(Array.isArray(r.versions) && r.versions.length === 3 &&
    r.versions.every(revision) && r.versions[2] >= role.generation);
  assert(Array.isArray(v.closed) && !v.closed.length && Array.isArray(v.jobs) &&
    Array.isArray(r.unconfirmed) && r.unconfirmed.every(text));
  const jobs = v.jobs.map(({job,state,assignee,next,hold,resume,decision,artifact,version}) => {
    assert(text(job) && text(state) && digest(version));
    assert([assignee,next,hold,resume,decision,artifact].every(x => x === null || typeof x === 'string'));
    return {job,state,assignee,next,hold,resume,decision,artifact,version};
  });
  const keys = [...jobs.map(x => x.job), ...r.unconfirmed];
  assert(new Set(keys).size === keys.length);
  assert.deepEqual(r.frozenJobs, jobs.filter(x => x.state === '凍結').map(x => x.job));
  assert(Array.isArray(v.letters) && v.pending === v.letters.length);
  const pending = v.letters.map(({key,digest:d}) => {
    assert(text(key) && digest(d));
    return {key,digest:d};
  });
  assert(new Set(pending.map(x => x.key)).size === pending.length);
  if (role.owner === '開発統括') assert(v.alerts?.status === 'checked' &&
    revision(v.alerts.count) && Array.isArray(v.alerts.fresh));
  const remaining = jobs.filter(x => x.state !== '完了');
  return {schema:1, referenceOnly:true, role, versions:r.versions, viewDigest:v.cursor,
    remaining, unconfirmed:r.unconfirmed, frozenJobs:r.frozenJobs,
    completedWithMail:jobs.filter(x => x.state === '完了'), pending,
    ...(role.owner === '開発統括' ? {alertCount:v.alerts.count} : {})};
}

async function heads(git, directory, role, old, expected) {
  const owner = role.owner;
  const exempt = directory.status === 'unregistered';
  if (exempt) {
    assert(noImplementation(role, old));
    assert.deepEqual(directory, {status:'unregistered',source:'organization',items:[]});
  } else {
    assert(directory.status === 'verified' && Array.isArray(directory.items) && directory.items.length);
  }
  const read = async (repo, branch) => {
    const result = await git('fetch_commit', {repo_full_name:repo, commit_sha:branch});
    const sha = result.commit.sha;
    assert(!result.error && !result.isError && result.success !== false &&
      typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha));
    for (const name of [result.repository_full_name, result.commit.repository_full_name])
      if (name !== undefined) assert.equal(name, repo);
    return sha;
  };
  const result = [];
  for (const {who,status,repo,id,branch} of directory.items) {
    assert(who === owner && status === 'verified' && Number.isSafeInteger(id) && id > 0 &&
      /^[\w-]+\/[\w-][\w.-]*$/.test(repo) && text(branch) &&
      !result.some(x => x.id === id || x.repo === repo));
    result.push({repo,id,branch,sha:await read(repo, branch)});
  }
  const main = result.find(x => x.repo === templates && x.branch === 'main');
  assert.equal(main?.sha ?? await read(templates, 'main'), expected);
  return {templates:expected, implementation:result, ...(exempt ? {
    implementationStatus:'not_applicable', implementationReason:'専用リポジトリ非該当',
    repositorySource:directory.source
  } : {})};
}

function previous(file) {
  const s = fs.lstatSync(file, {throwIfNoEntry:false});
  if (!s) return null;
  assert(s.isFile() && s.nlink === 1 && !(s.mode & 0o077) && s.uid === process.getuid());
  const {data,sha256} = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert(data.schema === 1 && data.referenceOnly === true && hash(data) === sha256);
  return {data,sha256};
}

function destination(dir, role) {
  assert(isAbsolute(dir) && fs.realpathSync(dir) === dir);
  const s = fs.lstatSync(dir);
  assert(s.isDirectory() && !(s.mode & 0o077) && s.uid === process.getuid());
  return join(dir, 'handoff-' + role.ledgerDigest + '.json');
}

async function refresh(options) {
  let stage = 'role';
  try {
    const {turn, git, privateDir:dir, previous:seen=[]} = options;
    const readRole = await roleReader(options);
    const role = readRole();
    stage = 'private';
    const file = destination(dir, role);
    const lock = file + '.lock', tmp = join(lock, 'new');
    fs.mkdirSync(lock, {mode:0o700});
    try {
      const old = previous(file);
      if (options.proof) assert.deepEqual(options.proof, evidence(role, old));
      const observe = async () => {
        stage = 'ledger';
        const v = structuredClone(await turn.inspect('resume', undefined, seen));
        const data = project(v, role);
        stage = 'implementation';
        return {...data, ...await heads(git, v.repositories, role, old, turn.revision)};
      };
      const data = await observe();
      const check = await observe();
      stage = 'changed';
      assert.deepEqual(check, data);
      assert.deepEqual(readRole(), role);
      if (old) {
        assert.deepEqual(old.data.role, role);
        assert(data.versions.every((n,i) => n >= old.data.versions[i]));
      }
      const sha256 = hash(data);
      const result = {file,sha256,remaining:data.remaining.length,unconfirmed:data.unconfirmed.length,
        pending:data.pending.length,
        ...(data.implementationStatus ? {implementationStatus:data.implementationStatus} : {})};
      stage = 'private';
      assert.deepEqual(previous(file), old);
      if (old?.sha256 === sha256) return {status:'same',...result};
      fs.writeFileSync(tmp, JSON.stringify({data,sha256}, null, 2) + '\n', {flag:'wx',mode:0o600});
      assert.deepEqual(previous(tmp), {data,sha256});
      fs.renameSync(tmp, file);
      return {status:'saved',...result};
    } finally {
      fs.rmSync(tmp, {force:true});
      fs.rmdirSync(lock);
    }
  } catch {
    return {status:'unconfirmed',stage};
  }
}

// The host supplies two independently fetched observations. Check every
// lookup again against the requested repository, branch and role. Guard
// against an intervening replacement while the host was gathering evidence.
function evidence(role, old) {
  return {status:'ready',role:role.digest,prior:old?.sha256 ?? null,
    ...(noImplementation(role, old) ? {noImplementationOwner:role.owner} : {})};
}

async function captured({binding,origin,privateDir,revision,proof,frames}, location={}) {
  const opts = {binding,origin,privateDir,...location};
  assert(/^[a-f0-9]{40}$/.test(revision));
  if (frames === undefined) {
    const role = (await roleReader(opts))();
    return evidence(role, previous(destination(privateDir,role)));
  }
  assert(proof?.status === 'ready' && frames.length === 2);
  let frame, n = 0, i = 0;
  const turn = {revision,inspect(purpose) {
    assert(purpose === 'resume' && (!frame || i === frame.refs.length));
    frame = frames[n++];
    i = 0;
    const {items} = frame.view.repositories;
    const common = items.some(x => x.repo === templates && x.branch === 'main');
    assert.equal(frame.refs.length, items.length + (common ? 0 : 1));
    return frame.view;
  }};
  const git = (op,args) => {
    assert.equal(op,'fetch_commit');
    const ref = frame.refs[i++];
    assert.deepEqual(ref.args,args);
    return {commit:{sha:ref.sha}};
  };
  return refresh({...opts,proof,turn,git});
}

if (require.main === module) {
  Promise.resolve().then(() => captured(JSON.parse(fs.readFileSync(0,'utf8'))))
    .catch(() => ({status:'unconfirmed',stage:'role'}))
    .then(result => console.log(JSON.stringify(result)));
}

module.exports = {refresh,captured};
