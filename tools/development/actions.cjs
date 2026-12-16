// Read-only GitHub connector. git(operation, args) returns structuredContent.
// No build, redelivery, signing decision, APK extraction or workflow-log access.
'use strict';

const positive = n => Number.isSafeInteger(n) && n > 0;
const label = s => typeof s === 'string' && s.trim() !== '' && !/[\x00-\x1f]/.test(s);
const sha = s => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s);
const zip = 'application/zip';

class Stop extends Error {}
function need(ok, reason) {
  if (!ok) throw new Stop(reason);
}

function page(data, key, limit) {
  const rows = data?.[key];
  // The connector only provides page 1. A full page can hide duplicates.
  need(Array.isArray(rows) && rows.length < limit &&
    (data.total_count === undefined || data.total_count === rows.length) &&
    !data.next_cursor && !data.has_more && !data.next, 'incomplete-' + key);
  need(rows.every(x => positive(x?.id)) &&
    new Set(rows.map(x => x.id)).size === rows.length, 'invalid-' + key);
  return rows;
}

function bound(row, repo, head, run) {
  need((row.head_sha === undefined || row.head_sha === head) &&
    (row.run_id === undefined || row.run_id === run) &&
    (row.repository === undefined || row.repository?.full_name === repo),
  'wrong-binding');
}

// Names are untrusted. Keep them available for exact local lookups without
// including arbitrary server text in a printed or serialized summary.
function named(fields, name) {
  return Object.defineProperty(fields, 'name', {value: name});
}

function expiry(row) {
  if (row.expired === true) return true;
  if (row.expires_at != null) {
    const time = Date.parse(row.expires_at);
    if (!Number.isFinite(time)) return null;
    if (time <= Date.now()) return true;
  }
  return row.expired === false ? false : null;
}

async function inspect(git, request, receive) {
  let stage = 'input';
  try {
    const {repo, head, event, workflow, run, artifact} = request;
    need(typeof git === 'function' && typeof repo === 'string' &&
      /^[\w-]+\/[\w-][\w.-]*$/.test(repo) && sha(head) &&
      typeof event === 'string' && /^[a-z][a-z0-9_]*$/.test(event) &&
      positive(workflow) && positive(run), 'invalid-request');
    const take = artifact !== undefined;
    need(take ? positive(artifact?.id) && label(artifact.name) && typeof receive === 'function'
              : receive === undefined, 'invalid-target');
    const id = artifact?.id, name = artifact?.name;
    const query = {repo_full_name: repo, run_id: run};

    async function snapshot() {
      stage = 'runs';
      const raw = await git('fetch_commit_workflow_runs',
        {repo_full_name: repo, commit_sha: head, event});
      const runs = page(raw, 'workflow_runs', 100);
      const r = runs.find(x => x.id === run);
      need(r && r.workflow_id === workflow && (r.event === undefined || r.event === event),
        'run-not-confirmed');
      bound(r, repo, head, run);
      need(r.status === 'completed' && r.conclusion === 'success', 'run-not-successful');

      stage = 'jobs';
      const jobs = page(await git('fetch_workflow_run_jobs', {...query}), 'jobs', 30);
      need(jobs.length > 0, 'missing-jobs');
      for (const job of jobs) {
        bound(job, repo, head, run);
        need(label(job.name) && job.status === 'completed' && job.conclusion === 'success',
          'job-not-successful');
        if (job.run_attempt !== undefined && r.run_attempt !== undefined) {
          need(job.run_attempt === r.run_attempt, 'wrong-attempt');
        }
      }
      stage = 'artifacts';
      const files = page(await git('fetch_workflow_run_artifacts', {...query}), 'artifacts', 30);
      for (const f of files) {
        bound(f, repo, head, run);
        if (f.workflow_run !== undefined) {
          need(f.workflow_run?.id === run, 'wrong-run');
          bound(f.workflow_run, repo, head, run);
        }
        need(label(f.name), 'invalid-artifact');
      }
      const summary = {
        status: 'checked', run,
        jobs: jobs.map(j => named({id: j.id, conclusion: 'success'}, j.name)),
        artifacts: files.map(f => named({id: f.id, expired: expiry(f)}, f.name))
      };
      if (!take) return {summary};
      const matches = files.filter(f => f.name === name);
      need(matches.length === 1 && matches[0].id === id, 'artifact-not-confirmed');
      const f = matches[0];
      need(expiry(f) === false, 'artifact-expired-or-unknown');
      need(positive(f.size_in_bytes) && (f.digest == null ||
        (typeof f.digest === 'string' && /^sha256:[a-f0-9]{64}$/.test(f.digest))),
        'invalid-metadata');
      const metadata = {run, id, size: f.size_in_bytes, digest: f.digest ?? null};
      const key = JSON.stringify([r.run_attempt, jobs.map(j => [j.id, j.run_attempt]), metadata]);
      return {summary, key, metadata};
    }

    const first = await snapshot();
    if (!take) return first.summary;
    stage = 'download';
    const file_name = 'artifact-' + id + '.zip';
    const file = await git('download_workflow_artifact',
      {repo_full_name: repo, artifact_id: id, file_name});
    const ref = file?.file_uri;
    need(file?.artifact_id === id && file.file_name === file_name && file.mime_type === zip &&
      label(ref?.file_id) && typeof ref.download_url === 'string' &&
      /^https:\/\/[^\s]+$/.test(ref.download_url) &&
      (ref.file_name == null || ref.file_name === file_name) &&
      (ref.mime_type == null || ref.mime_type === zip), 'invalid-reference');
    // A rerun can replace the latest jobs under the same run ID.
    const last = await snapshot();
    need(last.key === first.key, 'changed-after-download');
    stage = 'receive';
    const accepted = await receive({file_id: ref.file_id, download_url: ref.download_url, file_name,
      mime_type: zip}, last.metadata);
    need(accepted !== false, 'reference-declined');
    return {...last.summary, status: 'reference-received', artifactId: id};
  } catch (e) {
    // Never echo an exception or remote payload, including signed URLs.
    return {status: 'unconfirmed', stage, reason: e instanceof Stop ? e.message : 'unavailable'};
  }
}

module.exports = {inspect};
