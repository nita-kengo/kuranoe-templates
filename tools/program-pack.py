"""Transfer current program files as a single Git pack, with no user data."""
import subprocess as sp
import re
import sys
from pathlib import Path

def pack(repo,revision,out):
    def git(*args):
        return sp.check_output(['git','-C',repo,*args])
    if not re.fullmatch('[0-9a-f]{40}',revision) or git('rev-parse',revision+'^{commit}').decode().strip()!=revision:
        raise ValueError('exact commit required')
    ids=[revision,git('rev-parse',revision+'^{tree}').decode().strip()]
    for line in git('ls-tree','-rt','-z',revision).split(b'\0'):
        if not line:
            continue
        meta,name=line.split(b'\t',1)
        mode,kind,oid=meta.split()
        if kind==b'tree' or (kind==b'blob' and mode in (b'100644',b'100755') and
                            (name.startswith(b'tools/') or b'/' not in name)):
            ids.append(oid.decode())
    with Path(out).open('xb') as dest:
        sp.run(['git','-C',repo,'pack-objects','--stdout','--quiet'],check=True,
               input=('\n'.join(dict.fromkeys(ids))+'\n').encode(),stdout=dest)

if __name__=='__main__':
    pack(*sys.argv[1:])
