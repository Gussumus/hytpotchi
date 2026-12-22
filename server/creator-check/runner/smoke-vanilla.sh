#!/bin/bash
# Test only the newly built image with an empty fixture. Never publish it here.
set -euo pipefail
cd "$(dirname "$0")"
grep -aq '^HYT_IMAGE_DONE' build.log
qemu-img check vanilla.qcow2
python3 - <<'PY'
import io,json,zipfile
from pathlib import Path
buf=io.BytesIO()
with zipfile.ZipFile(buf,'w') as archive:
    archive.writestr('modrinth.index.json',json.dumps(dict(dependencies={'minecraft':'1.20.1'},files=[])))
data=buf.getvalue()
Path('empty.raw').write_bytes(len(data).to_bytes(8,'big')+data+bytes(-(len(data)+8)%512))
PY
cpu=${HYT_TCG_CPU:-max}
[[ $cpu == max || $cpu == Nehalem ]]
limit=1200
if [[ $cpu == Nehalem ]]; then limit=2700; fi
mode=${HYT_TCG_THREAD:-multi}
case "$mode" in
    single) cores=1 ;;
    multi) cores=4 ;;
    *) exit 2 ;;
esac
timeout "$limit" qemu-system-x86_64 -nodefaults -accel "tcg,thread=$mode" -cpu "$cpu" -smp "$cores" -m 7168 -nic none -display none -monitor none -serial file:smoke.log -no-reboot -smbios type=1,serial=HYT_VANILLA_TEST \
 -drive file=vanilla.qcow2,format=qcow2,if=virtio,snapshot=on \
 -drive file=empty.raw,format=raw,if=virtio,readonly=on
grep -a '^HYT_GAME_READY' smoke.log
