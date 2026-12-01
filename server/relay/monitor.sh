#!/bin/bash
# Сторож Hytpotchi на VPS — запускается раз в 5 минут (hytpotchi-monitor.timer).
#
#  1. Проверяет релей здесь же (http://127.0.0.1:$PORT/). Не отвечает два раза подряд —
#     перезапускает службу hytpotchi-relay.
#  2. Шлёт серверу Hytpotchi на Cloudflare сигнал «я жив» (POST /api/monitor/beat, ключ RELAY_KEY)
#     с состоянием релея — владельцу в Telegram пишет сервер (из России Telegram с VPS недоступен).
#     Если VPS замолчит, сервер тоже напишет.
#  3. Сервер не отвечает два раза подряд — пробует написать владельцу сам (сработает, только если
#     Telegram доступен с VPS, например через прокси в TELEGRAM_API).
#
# Настройки — в /etc/hytpotchi-relay.env (те же, что у релея): RELAY_KEY, PORT, TELEGRAM_TOKEN,
# необязательно WORKER_URL. Состояние — в /var/lib/hytpotchi-monitor.
set -u

ENV_FILE=${ENV_FILE:-/etc/hytpotchi-relay.env}
if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
fi
WORKER_URL=${WORKER_URL:-https://hytpotchi-skins.akiom31.workers.dev}
PORT=${PORT:-8443}
STATE=${STATE_DIR:-/var/lib/hytpotchi-monitor}
mkdir -p "$STATE"

get() { cat "$STATE/$1" 2>/dev/null || echo "$2"; }
put() { echo "$2" >"$STATE/$1"; }

say() {
  local chat
  chat=$(get chat "")
  [ -n "${TELEGRAM_TOKEN:-}" ] && [ -n "$chat" ] || return 0
  curl -fsS -m 8 "${TELEGRAM_API:-https://api.telegram.org}/bot${TELEGRAM_TOKEN}/sendMessage" \
    -d "chat_id=${chat}" --data-urlencode "text=$1" >/dev/null || true
}

# 1. Релей
scheme=http
[ -n "${TLS_CERT:-}" ] && scheme=https
if curl -fsS -k -m 10 "${scheme}://127.0.0.1:${PORT}/" >/dev/null 2>&1; then
  relay=true
  if [ "$(get relay_fails 0)" -ge 2 ]; then say "✅ Hytpotchi: релей на VPS снова работает."; fi
  put relay_fails 0
else
  relay=false
  fails=$(( $(get relay_fails 0) + 1 ))
  put relay_fails "$fails"
  if [ "$fails" -eq 2 ]; then
    systemctl restart hytpotchi-relay 2>/dev/null
    say "⚠️ Hytpotchi: релей на VPS не отвечал 10 минут — перезапустил его. Игра с друзьями без VPN могла не работать."
  fi
fi

# 2–3. Сигнал серверу
if resp=$(curl -fsS -m 20 -X POST "${WORKER_URL}/api/monitor/beat" \
  -H "authorization: Bearer ${RELAY_KEY:-}" -H 'content-type: application/json' \
  -d "{\"relay\":${relay}}" 2>/dev/null); then
  chat=$(printf '%s' "$resp" | grep -o '"chat":-\?[0-9]\+' | cut -d: -f2)
  [ -n "$chat" ] && put chat "$chat"
  if [ "$(get worker_fails 0)" -ge 2 ]; then say "✅ Hytpotchi: сервер на Cloudflare снова отвечает."; fi
  put worker_fails 0
else
  fails=$(( $(get worker_fails 0) + 1 ))
  put worker_fails "$fails"
  if [ "$fails" -eq 2 ]; then
    say "⚠️ Hytpotchi: сервер на Cloudflare не отвечает уже 10 минут — не работают вход, друзья и косметика. Проверьте ${WORKER_URL} и dash.cloudflare.com."
  fi
fi
