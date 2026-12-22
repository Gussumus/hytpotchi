set -eu
cd /opt/hyt-store
conf=/etc/nginx/conf.d/hytpotchi-site.conf
test ! -e /etc/hyt-store.key
test ! -e /etc/systemd/system/hyt-store.service
grep -q 'location \^~ /hyt-link' "$conf"
cp -p "$conf" before.conf
chmod 600 before.conf
chmod 711 /opt/hyt-store
chmod 644 store.py
install -m 644 hyt-store.service /etc/systemd/system/
(umask 077; openssl rand -hex 32 > /etc/hyt-store.key)
systemctl daemon-reload
systemctl enable --now hyt-store
sed -i '/location \^~ \/hyt-link/i\    include /opt/hyt-store/store.nginx;' "$conf"
if ! nginx -t || ! systemctl reload nginx; then
  cp -p before.conf "$conf"
  exit 1
fi
systemctl is-active hyt-store
