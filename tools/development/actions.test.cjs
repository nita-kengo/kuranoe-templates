'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {inspect} = require('./actions.cjs');

const repo = 'example/mobile', head = 'a'.repeat(40), event = 'push';
const options = {repo, head, event, workflow: 100, run: 51};
const artifact = {id: 80, name: 'private-label'};
const request = {...options, artifact};
const success = {status: 'completed', conclusion: 'success'};
const digest = 'sha256:' + 'b'.repeat(64);
const file_name = 'artifact-80.zip', mime_type = 'application/zip';
const ref = {file_name, mime_type, file_id: 'private-id', download_url: 'https://example.invalid/private'};
const selected = {...artifact, size_in_bytes: 347, expired: false, workflow_run: {id: 51, head_sha: head},
  expires_at: '2099-10-01T00:00:00Z', digest};
function fixture(change = () => {}) {
  const calls = [];
  const git = async (op, args) => {
    calls.push(op);
    const run = {id: 51, workflow_id: 100, ...success};
    const job = {id: 32, name: 'private-job', run_id: 51, ...success, logs_url: ref.download_url,
      steps: [{name: 'private-step', conclusion: 'skipped'}]};
    const file = structuredClone(selected);
    const result = {artifact_id: 80, file_name, mime_type, file_uri: {...ref}};
    const data = {
      fetch_commit_workflow_runs: {workflow_runs: [run]},
      fetch_workflow_run_jobs: {jobs: [job]},
      fetch_workflow_run_artifacts: {artifacts: [file]},
      download_workflow_artifact: result
    };
    change({data, run, job, file, result, calls});
    assert.deepEqual(args, {
      fetch_commit_workflow_runs: {repo_full_name: repo, commit_sha: head, event},
      fetch_workflow_run_jobs: {repo_full_name: repo, run_id: 51},
      fetch_workflow_run_artifacts: {repo_full_name: repo, run_id: 51},
      download_workflow_artifact: {repo_full_name: repo, artifact_id: 80, file_name}
    }[op]);
    return data[op];
  };
  return {git, calls};
}

test('host can load the reviewed source without imports, list IDs and look up names privately', async () => {
  const source = fs.readFileSync(require.resolve('./actions.cjs'), 'utf8');
  const host = eval('((module)=>{' + source + ';return module.exports})({})');
  const {git, calls} = fixture();
  const check = await host.inspect(git, options);
  assert.deepEqual(check, {status: 'checked', run: 51, jobs: [{id: 32, conclusion: 'success'}],
    artifacts: [{id: 80, expired: false}]});
  assert.equal(check.jobs[0].name, 'private-job');
  assert.equal(check.artifacts[0].name, artifact.name);
  assert.doesNotMatch(JSON.stringify(check), /private|https/);
  assert.equal(calls.length, 3);
});

test('a checked listing can include expired and unknown entries without a download', async () => {
  const {git, calls} = fixture(({data, file}) => {
    data.fetch_workflow_run_artifacts.artifacts.push(
      {...file, id: 81, expired: true},
      {...file, id: 82, expires_at: '2000-01-01T00:00:00Z'},
      {...file, id: 83, expires_at: 'invalid'},
      {...file, id: 84, expired: undefined});
  });
  const result = JSON.parse(JSON.stringify(await inspect(git, options)));
  assert.equal(result.status, 'checked');
  assert.deepEqual(result.artifacts.map(x => x.expired), [false, true, true, null, null]);
  assert(!calls.includes('download_workflow_artifact'));
});

test('empty response differs from incomplete, missing or failed retrieval', async () => {
  const {git} = fixture(({data}) => {data.fetch_workflow_run_artifacts.artifacts = [];});
  assert.deepEqual((await inspect(git, options)).artifacts, []);
  for (const change of [
    ({data}) => {delete data.fetch_workflow_run_artifacts;},
    ({data}) => {data.fetch_workflow_run_artifacts.total_count = 3;},
    ({data}) => {data.fetch_workflow_run_jobs.has_more = true;},
    ({data}) => {data.fetch_workflow_run_jobs.jobs = [];},
    ({data}) => {data.fetch_workflow_run_artifacts.artifacts = Array(30).fill(selected);},
    ({data}) => {data.fetch_commit_workflow_runs.workflow_runs = Array(100).fill({});},
    () => {throw Error(ref.download_url);}
  ]) {
    const result = await inspect(fixture(change).git, options);
    assert.equal(result.status, 'unconfirmed');
    assert.equal(result.artifacts, undefined);
    assert.doesNotMatch(JSON.stringify(result), /private|https/);
  }
});

test('a fixed request and explicit receiver are required before any call', async () => {
  const {git, calls} = fixture();
  for (const bad of [{head: 'main'}, {event: ''}, {workflow: 0}, {run: '51'},
    {repo: '../repo'}, {artifact: {id: 80}}, {artifact: null}]) {
    assert.equal((await inspect(git, {...request, ...bad}, () => {})).status, 'unconfirmed');
  }
  assert.equal((await inspect(git, request)).status, 'unconfirmed');
  assert.equal(calls.length, 0);
});

test('failed, ambiguous, expired and mismatched records never reach download', async () => {
  for (const change of [
    ({run}) => {run.id = 28;}, ({run}) => {run.workflow_id = 28;},
    ({run}) => {run.event = 'schedule';}, ({run}) => {run.head_sha = 'b'.repeat(40);},
    ({run}) => {run.conclusion = 'failure';}, ({run}) => {run.status = 'in_progress';},
    ({run}) => {run.repository = {full_name: 'example/other'};},
    ({job}) => {job.conclusion = 'skipped';}, ({job}) => {job.run_id = 22;},
    ({job,run}) => {job.run_attempt = 1; run.run_attempt = 2;},
    ({data,run}) => data.fetch_commit_workflow_runs.workflow_runs.push(run),
    ({data,file}) => data.fetch_workflow_run_artifacts.artifacts.push({...file, id: 81}),
    ({data,file}) => data.fetch_workflow_run_artifacts.artifacts.push({...file, name: 'other'}),
    ({file}) => {file.name = 'other';}, ({file}) => {file.id = 21;},
    ({file}) => {file.workflow_run.id = 20;}, ({file}) => {file.workflow_run.head_sha = 'main';},
    ({file}) => {file.expired = true;}, ({file}) => {delete file.expired;},
    ({file}) => {file.expires_at = '2020-01-01T00:00:00Z';},
    ({file}) => {file.expires_at = 'invalid';}, ({file}) => {file.digest = 'invalid';},
    ({file}) => {file.size_in_bytes = 0;}
  ]) {
    const {git, calls} = fixture(change);
    let delivered = false;
    const response = await inspect(git, request, () => {delivered = true;});
    assert.equal(response.status, 'unconfirmed', change.toString());
    assert(!delivered && !calls.includes('download_workflow_artifact'));
  }
});

test('a ZIP reference is delivered privately once after a second current check', async () => {
  const {git, calls} = fixture();
  const delivered = [];
  const result = await inspect(git, request, async (...args) => delivered.push(args));
  assert.deepEqual(delivered, [[ref, {run: 51, id: 80, size: 347, digest}]]);
  assert.equal(result.status, 'reference-received');
  assert.equal(calls.length, 7);
  assert.equal(calls.filter(op => op === 'download_workflow_artifact').length, 1);
  assert.doesNotMatch(JSON.stringify(result), /private|https/);
});

test('discard wrong references or a changed run, including reruns under the same ID', async () => {
  for (const change of [
    ({result}) => {result.artifact_id = 90;},
    ({result}) => {result.file_uri.file_name = 'other.zip';},
    ({result}) => {result.file_uri.download_url = 'file:///tmp/no';},
    ({result}) => {result.mime_type = 'text/plain';},
    ({result}) => {delete result.file_uri.file_id;},
    ({job, calls}) => {if (calls.length > 4) job.id++;},
    ({file, calls}) => {if (calls.length > 4) file.digest = null;},
    ({file, calls}) => {if (calls.length > 4) file.expired = true;},
    ({file, calls}) => {if (calls.length > 4) delete file.expired;},
    ({run, calls}) => {if (calls.length > 4) run.conclusion = 'failure';}
  ]) {
    const {git} = fixture(change);
    let delivered = false;
    const result = await inspect(git, request, () => {delivered = true;});
    assert.equal(result.status, 'unconfirmed');
    assert(!delivered);
  }
  const {git, calls} = fixture();
  const declined = await inspect(fixture().git, request, () => false);
  assert.equal(declined.status, 'unconfirmed');
  const denied = await inspect(git, request, async () => {throw Error(ref.download_url);});
  assert.deepEqual(denied, {status: 'unconfirmed', stage: 'receive', reason: 'unavailable'});
  assert.equal(calls.length, 7);
});

const {diagnose} = require('./actions.cjs');
const target = {...options, job: 32};
const hidden = 'PRIVATE_FIXTURE_KEY';
const exampleLog = [
  '::add-mask::' + hidden,
  'stdout: ' + hidden,
  '##[error]Could not resolve all files for configuration ' + hidden,
  '\x1b[31m403 Forbidden\x1b[0m https://example.invalid/?signature=' + hidden,
  '##[error]Connection timed out ' + hidden,
  'BUILD FAILED'
].join('\r\n');

function failedFixture(change = () => {}) {
  const calls = [];
  async function git(op, args) {
    calls.push(op);
    const run = {id: 51, workflow_id: 100, status: 'completed', conclusion: 'failure', run_attempt: 2};
    const job = {id: 32, run_id: run.id, head_sha: head, name: hidden, status: 'completed',
      conclusion: 'failure', run_attempt: 2, steps: [{name: hidden}]};
    const log = {content: exampleLog};
    const data = {
      fetch_commit_workflow_runs: {workflow_runs: [run]},
      fetch_workflow_run_jobs: {jobs: [{id: 34, name: hidden, ...success}, job]},
      fetch_workflow_job_logs: log
    };
    change({op, calls, run, job, log, data});
    assert.deepEqual(args, {
      fetch_commit_workflow_runs: {repo_full_name: repo, commit_sha: head, event},
      fetch_workflow_run_jobs: {repo_full_name: repo, run_id: 51},
      fetch_workflow_job_logs: {repo_full_name: repo, job_id: 32}
    }[op]);
    return data[op];
  }
  return {git, calls};
}

test('one selected failed job, metadata rechecked, fixed descriptions and line numbers only', async () => {
  const {git, calls} = failedFixture();
  const source = fs.readFileSync(require.resolve('./actions.cjs'), 'utf8');
  const host = eval('((module)=>{' + source + ';return module.exports})({})');
  const r = await host.diagnose(git, target);
  assert.deepEqual(calls, ['fetch_commit_workflow_runs', 'fetch_workflow_run_jobs',
    'fetch_workflow_job_logs', 'fetch_commit_workflow_runs', 'fetch_workflow_run_jobs']);
  assert.equal(r.status, 'review');
  assert.equal(r.attempt, 2);
  assert.equal(r.job, 32);
  assert.deepEqual(r.markers, [3, 5, 6]);
  assert.deepEqual(r.candidates.map(c => [c.id, c.lines]), [
    ['dependency', [3]], ['access', [4]], ['connection', [5]]]);
  assert(r.candidates.every(c => c.evidence && c.candidate && c.count === 1));
  assert.doesNotMatch(JSON.stringify(r), /PRIVATE|https|Forbidden|signature|mask|stdout|configuration/);
  assert.deepEqual(Object.getOwnPropertyNames(r), Object.keys(r));
});

test('unknown diagnostics never echo log content, arbitrary code or job names', async () => {
  for (const input of ['::error::print("' + hidden + '")', hidden + '\n##[error]exit 1']) {
    const r = await diagnose(failedFixture(({log, run, job}) => {
      log.content = input;
      run.conclusion = job.conclusion = 'timed_out';
      delete run.run_attempt;
      delete job.run_attempt;
    }).git, target);
    assert.equal(r.status, 'review');
    assert.equal(r.conclusion, 'timed_out');
    assert.equal(r.attempt, null);
    assert.equal(r.markerCount, 1);
    assert.deepEqual(r.candidates, []);
    assert.doesNotMatch(JSON.stringify(r), /PRIVATE|print|exit/);
  }
});

test('unverified targets, partial responses and reruns cannot release diagnostics', async () => {
  for (const bad of [{repo: '../repo'}, {head: 'main'}, {artifact}, {job: 0}, {job: '32'}]) {
    const {git, calls} = failedFixture();
    assert.equal((await diagnose(git, {...target, ...bad})).status, 'unconfirmed');
    assert.equal(calls.length, 0);
  }
  for (const change of [
    ({run}) => {run.workflow_id++;}, ({run}) => {run.status = 'in_progress';},
    ({run}) => {run.conclusion = 'success';}, ({job}) => {job.conclusion = 'success';},
    ({job}) => {job.id++;}, ({job}) => {job.run_id++;},
    ({job}) => {job.head_sha = 'b'.repeat(40);}, ({job}) => {job.run_attempt++;},
    ({data}) => {data.fetch_workflow_run_jobs.has_more = true;},
    ({data, job}) => data.fetch_workflow_run_jobs.jobs.push(job),
    ({run}) => {run.repository = {full_name: 'example/other'};}
  ]) {
    const {git, calls} = failedFixture(change);
    assert.equal((await diagnose(git, target)).status, 'unconfirmed');
    assert(!calls.includes('fetch_workflow_job_logs'));
  }
  for (const change of [
    ({log}) => {log.content = '';}, ({log}) => {log.truncated = true;},
    ({log}) => {log.job_id = 123;}, ({log}) => {log.run_id = 22;},
    ({log}) => {log.run_attempt = 1;},
    ({log}) => {log.content = 'x'.repeat(65537);},
    ({op}) => {if (op === 'fetch_workflow_job_logs') throw Error(hidden);},
    ({calls, job}) => {if (calls.length === 5) job.id++;},
    ({calls, run, job}) => {if (calls.length > 3) run.run_attempt = job.run_attempt = 3;}
  ]) {
    const r = await diagnose(failedFixture(change).git, target);
    assert.equal(r.status, 'unconfirmed');
    assert(!r.candidates && !r.markers);
    assert.doesNotMatch(JSON.stringify(r), /PRIVATE|https/);
  }
});

test('one bounded finding per signature even when build tools repeat the messages', async () => {
  const examples = ['Android Gradle plugin requires Java 17', 'SDK location not found',
    'Android resource linking failed', 'Duplicate class', 'error: cannot find symbol',
    'Keystore file abc not found', 'ENOSPC', 'OutOfMemoryError', '429 Too Many Requests',
    'There were failing tests'];
  const r = await diagnose(failedFixture(({log}) => {
    log.content = ('\n' + examples.join('\n') + '\n').repeat(30);
  }).git, target);
  assert.equal(r.candidates.length, 10);
  assert.equal(r.markerCount, 30);
  assert.equal(r.markers.length, 8);
  assert(r.candidates.every(c => c.count === 30 && c.lines.length === 3));
  assert.deepEqual(r.candidates[0].lines, [2, 13, 24]);
});

test('same synthetic failed build, raw log versus serialized review', async t => {
  const input = ('compile fixture module\n'.repeat(1000)) + exampleLog;
  const r = await diagnose(failedFixture(({log}) => {log.content = input;}).git, target);
  const before = Buffer.byteLength(input), after = Buffer.byteLength(JSON.stringify(r));
  assert.equal(r.candidates.length, 3);
  assert.deepEqual(r.markers, [1003, 1005, 1006]);
  assert(after < before);
  t.diagnostic('synthetic UTF-8 log bytes=' + before + ' review bytes=' + after);
});

test('a cancellation identifies the affected line but never presumes a timeout', async () => {
  const result = await diagnose(failedFixture(({log,run,job}) => {
    log.content = 'setup\n##[error]The operation was canceled. '+hidden;
    run.conclusion = job.conclusion = 'cancelled';
  }).git, target);
  assert.equal(result.status,'review');
  assert.deepEqual(result.candidates.map(c=>[c.id,c.lines]),[['cancelled',[2]]]);
  assert(!JSON.stringify(result).includes(hidden));
});
