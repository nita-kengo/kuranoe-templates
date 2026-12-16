// Read-only GitHub connector. git(operation, args) returns structuredContent.
// inspect never reads logs. Only diagnose reads the specified failed job.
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

function validateRequest(git, {repo, head, event, workflow, run}) {
  need(typeof git === 'function' && typeof repo === 'string' &&
    /^[\w-]+\/[\w-][\w.-]*$/.test(repo) && sha(head) &&
    typeof event === 'string' && /^[a-z][a-z0-9_]*$/.test(event) &&
    positive(workflow) && positive(run), 'invalid-request');
}

async function selectedRun(git, {repo, head, event, workflow, run}) {
  const raw = await git('fetch_commit_workflow_runs',
    {repo_full_name: repo, commit_sha: head, event});
  const r = page(raw, 'workflow_runs', 100).find(x => x.id === run);
  need(r && r.workflow_id === workflow && (r.event === undefined || r.event === event),
    'run-not-confirmed');
  bound(r, repo, head, run);
  return r;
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
    const target = {repo, head, event, workflow, run};
    validateRequest(git, target);
    const take = artifact !== undefined;
    need(take ? positive(artifact?.id) && label(artifact.name) && typeof receive === 'function'
              : receive === undefined, 'invalid-target');
    const id = artifact?.id, name = artifact?.name;
    const query = {repo_full_name: repo, run_id: run};

    async function snapshot() {
      stage = 'runs';
      const r = await selectedRun(git, target);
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

// Fixed signatures and descriptions only. A matching line is evidence of a
// symptom, never proof of the cause. Never interpolate captures or context.
const signatures = [
  [/Android Gradle plugin requires Java|Unsupported class file major version|invalid source release:/i,
    'java-version', 'Javaの必要版または未対応のクラス形式', 'JDKとビルドツールの版の不一致'],
  [/SDK location not found|Failed to find target with hash string|Failed to find Build Tools revision/i,
    'android-sdk', 'Android SDKの場所または必要な版が見つからない', 'SDKの設定・導入不足'],
  [/Android resource linking failed|AAPT2?.{0,48}error:/i,
    'android-resources', 'Androidリソースのリンク失敗またはAAPTのエラー', 'リソースの定義・参照の不整合'],
  [/Could not (?:resolve all (?:files|dependencies)|resolve |download |find [\w.-]+:)|Could not GET '/i,
    'dependency', '依存ファイルの解決または取得に失敗', '依存先の指定・接続・アクセス権の問題'],
  [/\bduplicate class\b|defined multiple times/i,
    'duplicate-class', '同一クラスの重複定義', 'ライブラリやソースの重複'],
  [/unresolved reference|error: cannot find symbol|error TS2307\b|ModuleNotFoundError:/i,
    'missing-symbol', 'シンボルまたはモジュールの解決に失敗', '参照先の変更・依存不足'],
  [/Keystore file .{0,256} not found|Keystore was tampered with|Failed to read key .{0,256} from store|SigningConfig .{0,80} missing required property/i,
    'signing', '署名設定の不足または鍵の読込失敗', '署名設定・鍵の参照先の問題'],
  [/No space left on device|\bENOSPC\b/i,
    'storage', '空き容量不足のシステムエラー', '実行環境の容量または割当不足'],
  [/OutOfMemoryError|Java heap space|heap out of memory/i,
    'memory', 'メモリ割当またはヒープの不足', '実行環境のメモリ不足'],
  [/\b429 Too Many Requests\b|\bAPI rate limit exceeded\b/i,
    'rate-limit', 'HTTP 429またはAPI呼出上限の通知', 'サービス側の利用制限'],
  [/\b(?:401 Unauthorized|403 Forbidden|Resource not accessible by integration)\b/i,
    'access', 'HTTP 401・403または連携権限の拒否', 'アクセス先または認証・権限の問題'],
  [/\b(?:ETIMEDOUT|ECONNRESET|UnknownHostException|SocketTimeoutException)\b|Connection timed out/i,
    'connection', '接続の時間切れ・切断または名前解決の失敗', '通信経路または接続先の問題'],
  [/\bthe operation was cancel(?:l)?ed\b/i,
    'cancelled', '実行のキャンセル通知', '手動停止、実行時間の上限、同時実行の設定を確認'],
  [/There were failing tests|\b[1-9]\d* tests? completed, [1-9]\d* failed|\bFAILURES!!!/i,
    'test-failure', 'テスト失敗の集計', 'テスト対象または試験条件の問題']
];

function summarize(log) {
  need(typeof log === 'string', 'missing-log');
  need(log.length <= 8 * 1024 * 1024, 'oversize-log');
  need(log.trim().length > 0, 'missing-log');
  const hits = new Map(), markers = [];
  let markerCount = 0, number = 0;
  for (const item of log.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    if (!item[0].length) break;
    need(++number <= 200000 && item[0].length <= 65536, 'oversize-log');
    const line = item[0].replace(/\x1b\[[0-9;]*m/g, '');
    if (/##\[error\]|::error\b|\berror:|\bFAILURE:|\bBUILD FAILED\b|\bException in thread\b/i.test(line)) {
      ++markerCount;
      if (markers.length < 8) markers.push(number);
    }
    for (const [pattern, id, evidence, candidate] of signatures) {
      if (!pattern.test(line)) continue;
      if (!hits.has(id)) hits.set(id, {id, evidence, candidate, lines: [], count: 0});
      const hit = hits.get(id);
      ++hit.count;
      if (hit.lines.length < 3) hit.lines.push(number);
    }
  }
  return {markerCount, markers, candidates: [...hits.values()]};
}

async function diagnose(git, request) {
  let stage = 'input';
  try {
    const {repo, head, event, workflow, run, job, artifact} = request;
    const target = {repo, head, event, workflow, run};
    validateRequest(git, target);
    need(positive(job) && artifact === undefined, 'invalid-target');
    const failed = x => x?.status === 'completed' &&
      ['failure', 'timed_out', 'cancelled'].includes(x.conclusion);
    async function snapshot() {
      stage = 'runs';
      const r = await selectedRun(git, target);
      need(failed(r), 'run-not-failed');
      stage = 'jobs';
      const raw = await git('fetch_workflow_run_jobs', {repo_full_name: repo, run_id: run});
      const selected = page(raw, 'jobs', 30).find(x => x.id === job);
      need(failed(selected), 'job-not-failed');
      bound(selected, repo, head, run);
      const a = r.run_attempt, b = selected.run_attempt;
      need((a === undefined || positive(a)) && (b === undefined || positive(b)) &&
        (a === undefined || b === undefined || a === b), 'wrong-attempt');
      return {runConclusion: r.conclusion, conclusion: selected.conclusion, runAttempt: a, jobAttempt: b};
    }
    const first = await snapshot();
    const attempt = first.jobAttempt ?? first.runAttempt ?? null;
    stage = 'log';
    const data = await git('fetch_workflow_job_logs', {repo_full_name: repo, job_id: job});
    need(data && !data.truncated && !data.has_more && !data.next_cursor && !data.next &&
      (data.job_id === undefined || data.job_id === job), 'incomplete-log');
    bound(data, repo, head, run);
    need(data.run_attempt === undefined ||
      (positive(data.run_attempt) && data.run_attempt === attempt), 'wrong-attempt');
    const report = summarize(data.content);
    const last = await snapshot();
    need(JSON.stringify(first) === JSON.stringify(last), 'changed-after-log');
    return {status: 'review', run, job, conclusion: first.conclusion, attempt, ...report};
  } catch (e) {
    return {status: 'unconfirmed', stage, reason: e instanceof Stop ? e.message : 'unavailable'};
  }
}

module.exports = {inspect, diagnose};
