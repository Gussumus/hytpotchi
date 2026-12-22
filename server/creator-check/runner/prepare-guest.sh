#!/bin/bash
# Inside the trusted Ubuntu guest only, before sealing the template.
set -euo pipefail
cd "$(dirname "$0")"
[[ $EUID == 0 && ! -e /etc/hyt-runner.key && ! -e /etc/hyt-store.key ]]
[[ -f /etc/hyt-deps.json && -s /etc/hyt-version && -d /home/player/game/versions ]]
id player >/dev/null
apt-get update
apt-get install -y openjdk-17-jre python3-venv xvfb xauth libgl1-mesa-dri libgl1 libxrandr2 libxi6 libxcursor1 libxinerama1 libopenal1
python3 -m venv /opt/hyt-guest
/opt/hyt-guest/bin/pip install minecraft-launcher-lib
install -m 644 guest.py /opt/hyt-guest/
cat >/etc/systemd/system/hyt-guest.service <<'UNIT'
[Unit]
Description=Offline Minecraft smoke test
After=local-fs.target
ConditionPathExists=/dev/vdb
[Service]
Type=oneshot
TimeoutStartSec=0
ExecStart=/opt/hyt-guest/bin/python /opt/hyt-guest/guest.py
[Install]
WantedBy=multi-user.target
UNIT
systemctl enable hyt-guest
