// Evaluate the exact committed source in the Work Mode host. No native
// connector, user input or credentials are passed into the local reader.
module.exports = async function handoff({tools, ready, binding, origin, privateDir, previous=[], transferHelper}) {
  const {repo, revision} = ready;
  const need = x => { if (!x) throw Error('unconfirmed'); };
  const quote = x => "'" + x.replace(/'/g, "'\\''") + "'";
  const run = async cmd => {
    let r = await tools.exec_command({cmd,max_output_tokens:40000}), out = r.output;
    while (r.session_id != null && r.exit_code == null) {
      r = await tools.write_stdin({session_id:r.session_id,chars:''});
      out += r.output;
    }
    need(r.exit_code === 0);
    return out.trim();
  };
  let tmp;
  try {
    need(/^[a-f0-9]{40}$/.test(revision) && /^[-\w./]+$/.test(repo));
    const git = 'git -C ' + quote(repo);
    const verify = 'test "$(' + git + ' rev-parse FETCH_HEAD)" = ' + revision +
      ' && test "$(' + git + ' rev-parse refs/remotes/origin/main)" = ' + revision;
    const source = await run(verify + ' && ' + git + ' show ' + revision + ':tools/turn.cjs');
    need(source.includes('module.exports=async function open(') && !/tokens\s+truncated/.test(source));
    const mod = {};
    Function('module', source)(mod);
    const turn = await mod.exports({tools,repo,revision,binding,origin,privateDir,transferHelper});
    need(turn.revision === revision);
    const dir = await run('umask 077; mktemp -d /tmp/handoff.XXXXXXXXXXXX');
    need(/^\/tmp\/handoff\.[a-zA-Z0-9]{12}$/.test(dir));
    tmp = dir;
    const files = ['development/handoff.cjs','role.mjs','workspace.mjs','task-origin.cjs',
      'thread-inbox.mjs','project-policy.cjs','directory-text.cjs','PROJECT-RULES.md'];
    await run('umask 077; mkdir -p ' + tmp + '/tools/development && ' + files.map(file =>
      git + ' show ' + revision + ':tools/' + file + ' > ' + tmp + '/tools/' + file).join(' && '));
    const local = async payload => {
      // Limit each quoted command, including UTF-8 text, below the shell argument limit.
      const bytes = JSON.stringify(payload);
      for (let i=0, j; i<bytes.length; i=j) {
        j = Math.min(i+12000,bytes.length);
        if (/[\ud800-\udbff]/.test(bytes[j-1])) j--;
        await run("umask 077; printf '%s' " + quote(bytes.slice(i,j)) + ' >> ' + tmp + '/input');
      }
      const command = verify + ' && node ' + tmp + '/tools/development/handoff.cjs < ' +
        tmp + '/input && rm ' + tmp + '/input';
      return JSON.parse(await run(command));
    };
    const input = {binding,origin,privateDir,revision};
    const proof = await local(input);
    if (proof.status !== 'ready') return proof;
    const frames = [];
    for (let i=0;i<2;i++) {
      const v = await turn.inspect('resume', undefined, previous);
      const directory = v.repositories;
      need(v.status === 'checked' && v.resume?.who === binding.who && v.resume.current === true &&
        Array.isArray(directory?.items));
      // Only the bound local reader identifies a non-implementation owner.
      // It rechecks this decision against the complete directory before saving.
      if (directory.status === 'unregistered') {
        need(proof.noImplementationOwner === binding.who && directory.source === 'organization' &&
          directory.items.length === 0);
      } else need(directory.status === 'verified' && directory.items.length > 0);
      const refs = [], wanted = [...v.repositories.items];
      if (!wanted.some(x => x.repo === 'nita-kengo/kuranoe-templates' && x.branch === 'main'))
        wanted.push({who:binding.who,status:'verified',repo:'nita-kengo/kuranoe-templates',branch:'main'});
      for (const {repo,branch,who,status} of wanted) {
        need(status === 'verified' && who === binding.who);
        const args = {repo_full_name:repo,commit_sha:branch};
        const result = await tools.mcp__codex_apps__github_fetch_commit(args);
        const body = result.structuredContent?.structuredContent ?? result.structuredContent ?? JSON.parse(result.content[0].text);
        for (const x of [result,result.structuredContent,body]) if (x) need(!x.isError && !x.error && x.success !== false && x.ok !== false);
        for (const name of [body.repository_full_name,body.commit.repository_full_name])
          if (name !== undefined) need(name === repo);
        refs.push({args,sha:body.commit.sha});
      }
      const {status,resume,jobs,closed,incomplete,cursor,pending,letters,repositories,alerts} = v;
      frames.push({refs,view:{status,resume,jobs,closed,incomplete,cursor,pending,repositories,
        letters:letters.map(({key,digest}) => ({key,digest})),
        alerts:alerts && {status:alerts.status,count:alerts.count,fresh:Array.isArray(alerts.fresh)?[]:null}}});
    }
    return await local({...input,proof,frames});
  } catch {
    return {status:'unconfirmed',stage:'host'};
  } finally {
    if (tmp) await run('rm -rf -- ' + tmp).catch(() => {});
  }
};
