#!/bin/bash
# New dedicated Ubuntu 24.04 host only. Run as root after DNS propagation.
set -euo pipefail
cd "$(dirname "$0")"
domain=runner.hugitorch.ru
source /etc/os-release
[[ $EUID == 0 && $ID == ubuntu && $VERSION_ID == 24.04 && $(uname -m) == x86_64 ]]
[[ $# == 2 ]] || { echo "Usage: bash install.sh PUBLIC_IPV4 CERT_EMAIL"; exit 1; }
[[ $1 != 95.170.127.194 && $(getent ahostsv4 "$domain" | awk '{print $1}' | sort -u) == "$1" ]]
ip -4 -o addr | awk '{print $4}' | cut -d/ -f1 | grep -Fxq "$1"
[[ ! -e /etc/hyt-store.key && ! -e /etc/hyt-runner.key && -c /dev/kvm ]] || {
    echo 'Require fresh dedicated host and /dev/kvm'; exit 1;
}
python3 -c 'import fcntl, os; fd=os.open("/dev/kvm",os.O_RDWR); assert fcntl.ioctl(fd,0xae00)==12; os.close(fcntl.ioctl(fd,0xae01,0))'
apt-get update
apt-get install -y qemu-system-x86 qemu-utils nginx certbot openssl
id hyt-runner >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin hyt-runner
install -d /opt/hyt-runner/images /var/www/hyt-acme
install -m 644 runner.py /opt/hyt-runner/
install -m 644 hyt-runner.service /etc/systemd/system/
site=/etc/nginx/conf.d/hyt-runner.conf
[[ ! -e $site ]]
cat > "$site" <<'HTTP'
server {
    listen 80;
    server_name runner.hugitorch.ru;
    location /.well-known/acme-challenge/ { root /var/www/hyt-acme; }
    location / { return 404; }
}
HTTP
nginx -t
systemctl reload nginx
certbot certonly --webroot -w /var/www/hyt-acme -d "$domain" -m "$2" --agree-tos -n
umask 077
openssl rand -hex 32 > /etc/hyt-runner.key
printf 'if ($http_authorization != "Bearer %s") { return 401; }\n' "$(cat /etc/hyt-runner.key)" > /etc/nginx/hyt-auth.inc
cat >> "$site" <<'TLS'
server {
    listen 443 ssl;
    server_name runner.hugitorch.ru;
    ssl_certificate /etc/letsencrypt/live/runner.hugitorch.ru/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/runner.hugitorch.ru/privkey.pem;
    access_log off;
    client_max_body_size 512m;
    include /etc/nginx/hyt-auth.inc;
    location / {
        proxy_request_buffering on;
        proxy_http_version 1.0;
        proxy_pass http://127.0.0.1:8789;
    }
}
TLS
printf '#!/bin/sh\nsystemctl reload nginx\n' > /etc/letsencrypt/renewal-hooks/deploy/hyt-nginx
chmod 700 /etc/letsencrypt/renewal-hooks/deploy/hyt-nginx
nginx -t
systemctl reload nginx
systemctl daemon-reload
systemctl enable --now hyt-runner
