"""Discover tracked programs without sending source code to the caller."""
import json
import re
import subprocess
import sys

LANGUAGES = set('py pyw sh bash zsh ps1 psd1 psm1 cmd bat js cjs mjs ts cts mts jsx tsx java kt kts gradle scala groovy swift m mm h hpp c cc cpp go rs rb dart php cs fs vb lua r sql vue svelte html css scss yaml yml pl ex exs clj asm'.split())
SPECIAL = {'dockerfile','makefile','gemfile','gradlew','rakefile','justfile','procfile','podfile'}
def listing(repo, revision, query='', offset=0, limit=30):
    if not re.fullmatch('[0-9a-f]{40}',revision) or not (1<=limit<=100 and offset>=0):
        raise ValueError('pin or page')
    def git(*args):
        return subprocess.check_output(['git','-C',repo,*args])
    if git('rev-parse',revision+'^{commit}').strip().decode()!=revision:
        raise ValueError('commit mismatch')
    # Report incomplete checkouts explicitly, never silently claim total coverage.
    partial=False
    proc=subprocess.run(['git','-C',repo,'ls-tree','-rz',revision],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    if proc.returncode:
        partial=True
        rows=git('ls-tree','-z',revision+':tools')
    else:
        rows=proc.stdout
    matches=[]
    for row in rows.split(b'\0'):
        if not row:
            continue
        meta,raw=row.split(b'\t',1)
        mode,kind,digest=meta.decode().split()
        name=('tools/' if partial else '')+raw.decode()
        if kind!='blob' or mode not in ('100644','100755'):
            continue
        base=name.split('/')[-1].lower()
        if query=='*' or ((mode=='100755' or base in SPECIAL or base.split('.')[-1] in LANGUAGES) and query.casefold() in name.casefold()):
            matches.append([name,digest])
    return {'scope':'tools' if partial else 'repository','revision':revision,'total':len(matches),
            'items':matches[offset:offset+limit],'next':offset+limit if len(matches)>offset+limit else None}
if __name__=='__main__':
    print(json.dumps(listing(sys.argv[1],sys.argv[2],**json.load(sys.stdin)),ensure_ascii=False))
