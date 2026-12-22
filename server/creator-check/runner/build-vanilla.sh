#!/bin/bash
# Run in a private staging directory with a verified Ubuntu Noble cloud image.
set -euo pipefail
cd "$(dirname "$0")"
exec 9>.build.lock
flock -n 9 || exit 1
if [[ -f vanilla.qcow2 ]]; then
    if grep -aq '^HYT_IMAGE_DONE' build.log; then
        exec qemu-img check vanilla.qcow2
    fi
    previous=$(mktemp -d previous.XXXXXXXX)
    mv vanilla.qcow2 "$previous/"
    for file in build.log user-data seed.img; do
        if [[ -e $file ]]; then mv "$file" "$previous/"; fi
    done
fi
sed 's/noble-server-cloudimg-amd64.img/base.img/' checksum | sha256sum -c -
# First boot under software emulation can exceed systemd's 90s device timeout.
# Edit only the verified guest copy, without mounting it on the host.
tmp=$(mktemp -d)
trap 'rm -f "$tmp/disk" "$tmp/root" "$tmp/timeout"; rmdir "$tmp"' EXIT
qemu-img convert -O raw base.img "$tmp/disk"
read -r start count < <(sfdisk --json "$tmp/disk" | python3 -c 'import json,sys; p=max(json.load(sys.stdin)["partitiontable"]["partitions"],key=lambda p:p["size"]); print(p["start"]*512,p["size"]*512)')
dd if="$tmp/disk" of="$tmp/root" bs=4M skip="${start}B" count="${count}B" conv=sparse status=none
printf '[Manager]\nDefaultTimeoutStartSec=600s\nDefaultDeviceTimeoutSec=600s\n' >"$tmp/timeout"
debugfs -w -R 'mkdir /etc/systemd/system.conf.d' "$tmp/root"
conf=/etc/systemd/system.conf.d/90-hyt-tcg.conf
debugfs -w -R "write $tmp/timeout $conf" "$tmp/root"
debugfs -R "cat $conf" "$tmp/root" | cmp - "$tmp/timeout"
dd if="$tmp/root" of="$tmp/disk" bs=4M seek="${start}B" conv=notrunc status=none
qemu-img convert -f raw -O qcow2 "$tmp/disk" vanilla.qcow2
qemu-img resize vanilla.qcow2 32G
cat >user-data <<'EOF'
#!/bin/bash
set -eu
trap 'echo HYT_IMAGE_FAILED >/dev/ttyS0; systemctl poweroff; exit 1' ERR
export DEBIAN_FRONTEND=noninteractive
useradd -m -s /bin/bash player
mkdir -p /home/player/game/versions
echo 1.20.1 >/etc/hyt-version
echo '{"minecraft":"1.20.1"}' >/etc/hyt-deps.json
cd /root
EOF
for f in guest.py prepare-guest.sh; do
    printf "echo '%s' | base64 -d >%s\n" "$(base64 -w0 "$f")" "$f" >>user-data
done
cat >>user-data <<'EOF'
bash prepare-guest.sh
chown -R player:player /home/player/game
runuser -u player -- /opt/hyt-guest/bin/python -c "import minecraft_launcher_lib as m; m.install.install_minecraft_version('1.20.1','/home/player/game')"
touch /etc/cloud/cloud-init.disabled
sync
echo HYT_IMAGE_DONE >/dev/ttyS0
systemctl poweroff
EOF
cloud-localds seed.img user-data
timeout 3h qemu-system-x86_64 -accel tcg,thread=multi -cpu max -smp 4 -m 6144 -display none -serial file:build.log -no-reboot -nic user,model=virtio-net-pci -drive file=vanilla.qcow2,if=virtio,format=qcow2 -drive file=seed.img,if=virtio,format=raw,readonly=on
grep -aq '^HYT_IMAGE_DONE' build.log
qemu-img check vanilla.qcow2
