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
