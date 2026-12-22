#!/bin/bash
# Run as the service user. No network, no host files mounted in the guest.
set -euo pipefail
kernel=$1
tmp=$(mktemp -d)
cd "$tmp"
mkdir -p root/bin root/proc root/dev
cp /usr/bin/busybox root/bin/
ln -s busybox root/bin/sh
cat > root/init <<'INIT'
#!/bin/sh
/bin/busybox mount -t devtmpfs devtmpfs /dev
/bin/busybox mount -t proc proc /proc
echo TCG_BOOT
/bin/busybox cat /proc/uptime
/bin/busybox dd if=/dev/zero bs=1M count=64 | /bin/busybox sha256sum
/bin/busybox cat /proc/uptime
echo TCG_DONE
/bin/busybox poweroff -f
INIT
chmod +x root/init
(cd root; find . | cpio -o -H newc --quiet) > test.cpio
echo HOST
time /usr/bin/busybox dd if=/dev/zero bs=1M count=64 2>/dev/null | /usr/bin/busybox sha256sum
echo GUEST
time timeout 150 qemu-system-x86_64 -nodefaults -accel tcg,thread=multi -cpu max -smp 4 -m 7168 -nic none -display none -monitor none -serial stdio -no-reboot -kernel "$kernel" -initrd test.cpio -append 'console=ttyS0 quiet panic=1' > boot.log
tail -15 boot.log
grep -q TCG_DONE boot.log
rm -f test.cpio boot.log root/init root/bin/sh root/bin/busybox
rmdir root/bin root/dev root/proc root "$tmp"
