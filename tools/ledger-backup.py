"""Offline backup and isolated restore. Python 3.10+, Node 22.12+ (22.x) or 24.x. Never write live DBs."""
import hashlib, json, sqlite3, subprocess, sys, tempfile, zipfile
from pathlib import Path
from contextlib import closing
from datetime import datetime, timezone, timedelta

INDEX='Kuranoe-Work-Index.json'
PAGE=4096
DIRECT=Path(__file__).resolve().with_name('direct-ledger.mjs')
NODE=['node','--experimental-sqlite','--disable-warning=ExperimentalWarning']
TABLES=('identity','journal','mail','route','receipts','edges','checkpoints')
SENDER_TABLES=('sender_delivery','sender_deferred_progress')

def require(ok, reason):
    if not ok:
        raise ValueError(reason)

def digest(data):
    return hashlib.sha256(data).hexdigest()

def rows(idx):
    return {r['name']:r for r in idx['departments']}

def inspect(root, verified=None):
    raw=(root/INDEX).read_bytes()
    idx=json.loads(raw)
    require(idx['mode']=='direct' and idx['cutover']['at'] and 'operation' not in idx,'uncommitted index')
    require('lanes' not in idx,'export the lanes before archiving')
    for d in rows(idx).values():
        require(d['file']=='Kuranoe-Work-'+digest(d['name'].encode())[:16]+'.sqlite','unexpected ledger path')
        require(digest((root/d['file']).read_bytes())==d['sha256'],'checksum '+d['name'])
    # One save invocation, one toolchain. Re-read every file and its
    # digest even on a hit. Restore and its independent audit have no memo.
    key=(root.resolve(),digest(raw))
    for d in rows(idx).values():
        require(not any((root/(d['file']+s)).exists() for s in ('-wal','-journal','-shm')),'open snapshot')
    if verified is not None and key in verified:
        return idx
    check=json.loads(subprocess.check_output([*NODE,DIRECT,'audit',root/INDEX,root]))
    for k,v in check.items():
        if k!='recorded':
            require(idx.get(k)==v,'index mismatch '+k)
    if verified is not None:
        verified.add(key)
    return idx

def guard(old,new,verified=None):
    before,after=inspect(old,verified),inspect(new,verified)
    require(before['project']==after['project'] and before['cutover']==after['cutover'],'different archive')
    # A fresh, internally consistent directory cannot reassign a code, even
    # if the original sender is retired or has never issued a letter.
    def assignments(idx):
        entries=idx['senderMode']['assignments'] if 'senderMode' in idx else idx.get('senderPrior',[])
        return {entry['id']:entry['code'] for entry in entries}
    require(assignments(before).items()<=assignments(after).items(),'sender assignment changed')
    if 'senderMode' in before and 'senderMode' in after:
        require(before['senderEpoch']==after['senderEpoch'],'sender epoch changed')
        require(before['senderMode'].get('cutoverId')==after['senderMode'].get('cutoverId'),'different sender cutover')
    for name,r in rows(before).items():
        s=rows(after).get(name)
        require(s and r['library_file_id']==s['library_file_id'] and s['version']>=r['version'],'missing or reverted '+name)
        if r['sha256']==s['sha256']:
            continue
        require(s['version']>r['version'],'same version with different bytes')
        with closing(sqlite3.connect((old/r['file']).resolve().as_uri()+'?mode=ro',uri=True)) as db:
            db.execute('PRAGMA trusted_schema=OFF')
            db.execute('ATTACH DATABASE ? AS candidate',((new/s['file']).resolve().as_uri()+'?mode=ro',))
            db.execute('PRAGMA query_only=ON')
            # Inbox order is the mail rowid. Individual ledgers acquire
            # sender tables before there is a senderMode in the index.
            migrated='senderMode' in after or db.execute(
                "SELECT 1 FROM main.sqlite_schema WHERE name='sender_delivery' "
                "UNION ALL SELECT 1 FROM candidate.sqlite_schema WHERE name='sender_delivery' LIMIT 1"
            ).fetchone()
            for table in TABLES:
                cols='rowid,*' if table=='mail' and migrated else '*'
                q=f'SELECT {cols} FROM main.{table} EXCEPT SELECT {cols} FROM candidate.{table} LIMIT 1'
                require(db.execute(q).fetchone() is None,'loss/change in '+name+' '+table)
            # Confirmed operations and historical progress deferrals are
            # immutable. A reversible cutover may remove only empty tables.
            for table in SENDER_TABLES:
                exists="SELECT 1 FROM {}.sqlite_schema WHERE type='table' AND name=?"
                if not db.execute(exists.format('main'),(table,)).fetchone():
                    continue
                q=f'SELECT * FROM main.{table}'
                if db.execute(exists.format('candidate'),(table,)).fetchone():
                    q+=f' EXCEPT SELECT * FROM candidate.{table}'
                require(db.execute(q+' LIMIT 1').fetchone() is None,'loss/change in '+name+' '+table)
            require(not db.execute('SELECT job FROM main.jobs EXCEPT SELECT job FROM candidate.jobs LIMIT 1').fetchone(),'job lost')
            for job, in db.execute('SELECT job FROM (SELECT * FROM main.jobs EXCEPT SELECT * FROM candidate.jobs)'):
                require(db.execute('SELECT event FROM candidate.journal WHERE job=? EXCEPT SELECT event FROM main.journal WHERE job=? LIMIT 1',(job,job)).fetchone(),'unlogged job change '+job)
    return after

def restore(archive,out,base=None):
    require(not out.exists(),'restore target must not exist')
    with zipfile.ZipFile(archive) as z:
        require(len(z.namelist())==len(set(z.namelist())) and z.testzip() is None,'bad zip')
        meta=json.loads(z.read('manifest.json'))
        idx=z.read(INDEX)
        require(digest(idx)==meta['indexHash'],'index hash mismatch')
        directory=json.loads(idx)
        if meta['kind']=='delta':
            require(base and digest((base/INDEX).read_bytes())==meta['baseHash'],'wrong full backup')
            parents=rows(inspect(base))
        else:
            require(meta['kind'] in ('full','monthly'),'unknown backup type')
            parents={}
        out.mkdir(parents=True)
        for name,r in rows(directory).items():
            f=r['file']
            require(f=='Kuranoe-Work-'+digest(name.encode())[:16]+'.sqlite','unexpected name')
            if name not in parents:
                data=z.read(f)
            else:
                data=bytearray((base/f).read_bytes())
                if parents[name]['sha256']!=r['sha256']:
                    delta=z.read(f+'.pages')
                    length=int.from_bytes(delta[:8],'big')
                    require(0<length<=256*1024*1024 and length%PAGE==0 and (len(delta)-8)%(PAGE+4)==0,'invalid delta')
                    data=data[:length];data.extend(bytes(length-len(data)))
                    last=-1
                    for pos in range(8,len(delta),PAGE+4):
                        start=int.from_bytes(delta[pos:pos+4],'big')
                        require(last<start<length and start%PAGE==0,'invalid page')
                        last=start
                        data[start:start+PAGE]=delta[pos+4:pos+4+PAGE]
            require(digest(data)==r['sha256'],'restore mismatch '+name)
            (out/f).write_bytes(data)
        (out/INDEX).write_bytes(idx)
        # A legacy index alone cannot tell whether a delta crosses a
        # per-office migration. Recheck continuity against the full base.
        if parents:
            guard(base,out)
        else:
            inspect(out)
        (out/'manifest.json').write_bytes(z.read('manifest.json'))
        return meta

def save(kind,current,previous,base,version,target):
    require(kind in ('delta','full','monthly') and not target.exists(),'invalid target')
    require(previous.resolve()!=current.resolve(),'independent previous generation required')
    verified=set()
    idx=guard(previous,current,verified)
    require(version>=json.loads((previous/'manifest.json').read_bytes())['indexVersion'],'index version went backwards')
    parents=rows(inspect(base,verified)) if kind=='delta' else {}
    if parents:
        require(json.loads((base/'manifest.json').read_bytes()).get('kind','full') in ('full','monthly'),'need a full base')
        if base.resolve()!=previous.resolve():
            guard(base,current,verified)
    raw=(current/INDEX).read_bytes()
    meta=dict(kind=kind,created=datetime.now(timezone(timedelta(hours=9))).isoformat(),indexVersion=version,
              indexHash=digest(raw),previousHash=digest((previous/INDEX).read_bytes()),
              baseHash=digest((base/INDEX).read_bytes()) if parents else None,departments=len(rows(idx)),
              as_of=idx['recorded'],source=idx['source'],counts={k:idx[k] for k in ('letters','deliveries','received','pending')})
    with tempfile.TemporaryDirectory() as tmp:
        draft=Path(tmp)/'draft.zip'
        with zipfile.ZipFile(draft,'x',zipfile.ZIP_DEFLATED,compresslevel=9) as z:
            z.writestr(INDEX,raw)
            z.writestr('manifest.json',json.dumps(meta,ensure_ascii=False,indent=2))
            for name,r in rows(idx).items():
                f=r['file']
                if name not in parents:
                    z.write(current/f,f)
                elif r['sha256']!=parents[name]['sha256']:
                    old,new=(base/f).read_bytes(),(current/f).read_bytes()
                    parts=[len(new).to_bytes(8,'big')]
                    for i in range(0,len(new),PAGE):
                        if old[i:i+PAGE]!=new[i:i+PAGE]:
                            parts.extend([i.to_bytes(4,'big'),new[i:i+PAGE]])
                    z.writestr(f+'.pages',b''.join(parts))
        restored=Path(tmp)/'verified'
        restore(draft,restored,base)
        for f in [INDEX]+[r['file'] for r in rows(idx).values()]:
            require((current/f).read_bytes()==(restored/f).read_bytes(),'input changed '+f)
        data=draft.read_bytes()
        with target.open('xb') as out:
            out.write(data)
        return dict(meta,sha256=digest(data),bytes=len(data))

if __name__=='__main__':
    check=json.loads(subprocess.check_output([*NODE,DIRECT.with_name('ledger-runtime.mjs')]))
    require(check.get('ok') is True,'runtime probe failed')
    cmd,*args=sys.argv[1:]
    if cmd=='save':
        kind,current,previous,base,version,target=args
        result=save(kind,Path(current),Path(previous),Path(base),int(version),Path(target))
    elif cmd=='restore':
        result=restore(*map(Path,args))
    else:
        sys.exit('save full|monthly|delta CURRENT PREVIOUS FULL_BASE VERSION ZIP  /  restore ZIP NEW_DIR [FULL_BASE]')
    print(json.dumps(result,ensure_ascii=False))
