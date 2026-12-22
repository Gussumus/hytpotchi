#!/bin/bash
# Patch the guest helper in a private copy of the clean image before publication.
set -euo pipefail
cd "$(dirname "$0")"
exec 9>.build.lock
flock -n 9 || exit 1
grep -aq '^HYT_IMAGE_DONE' build.log
tmp=$(mktemp -d ./patch.XXXXXXXX)
qemu-img convert -O raw vanilla.qcow2 "$tmp/disk"
python3 - "$tmp" <<'PY'
import os,sys,json,subprocess,errno
os.chdir(sys.argv[1])
p=max(json.loads(subprocess.check_output(['sfdisk','--json','disk']))['partitiontable']['partitions'], key=lambda x:x['size'])
start,size=p['start']*512,p['size']*512
with open('disk','rb') as src, open('root','wb') as dst:
    dst.truncate(size)
    pos=start
    while pos<start+size:
        try:
            pos=os.lseek(src.fileno(),pos,os.SEEK_DATA)
        except OSError as e:
            if e.errno==errno.ENXIO: break
            raise
        end=min(start+size,os.lseek(src.fileno(),pos,os.SEEK_HOLE))
        while pos<end:
            n=os.copy_file_range(src.fileno(),dst.fileno(),min(end-pos,16777216),pos,pos-start)
            if not n: raise IOError()
            pos+=n
open('start','w').write(str(start))
PY
target=/opt/hyt-guest/guest.py
debugfs -w -R "rm $target" "$tmp/root"
debugfs -w -R "write guest.py $target" "$tmp/root"
debugfs -R "cat $target" "$tmp/root" | cmp - guest.py
# Assemble three raw ranges without writing the unused space in the partition.
python3 - "$tmp" <<'PY'
import os,sys,subprocess,json
os.chdir(sys.argv[1])
s=int(open('start').read())
n=os.stat('root').st_size
def part(file,offset,size):
    return {'driver':'raw','offset':offset,'size':size,'file':{'driver':'file','filename':file}}
args=[part('disk',0,s),part('root',0,n),part('disk',s+n,os.stat('disk').st_size-s-n)]
subprocess.run(['qemu-img','convert','-O','qcow2',*['json:'+json.dumps(x) for x in args if x['size']],'next.qcow2'],check=True)
PY
qemu-img check "$tmp/next.qcow2"
mv vanilla.qcow2 "$tmp/original.qcow2"
mv "$tmp/next.qcow2" vanilla.qcow2
rm "$tmp/disk" "$tmp/root"
bash smoke-vanilla.sh
