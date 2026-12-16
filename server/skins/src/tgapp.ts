/**
 * Страница мини-приложения «Админка Hytpotchi» в Telegram (отдаёт воркер: GET /tg/app).
 * Без сборки и зависимостей — один HTML; цвета — из темы Telegram (светлая и тёмная), акцент Hytpotchi.
 * Вход и действия — tgadmin.ts. Разделы (по роли, tgAccess): «Обращения», «Серверы» (заявки),
 * «Одобрить» (события и посты SMM), «Модели» на рассмотрении, «Деньги» (сводка).
 *
 * Скрипт страницы без обратных кавычек и ${…} — он целиком лежит внутри шаблонной строки TypeScript.
 */
export function appPage(): string {
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">
<title>Hytpotchi</title>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<style>
:root{
  --bg:var(--tg-theme-bg-color,#0f1720);--bg2:var(--tg-theme-secondary-bg-color,#18222d);
  --card:var(--tg-theme-section-bg-color,var(--bg2));--text:var(--tg-theme-text-color,#eef3f7);
  --hint:var(--tg-theme-hint-color,#8796a5);--accent:var(--tg-theme-button-color,#3aa0e6);
  --accent-text:var(--tg-theme-button-text-color,#fff);--danger:var(--tg-theme-destructive-text-color,#ff5d6c);
  --sep:color-mix(in srgb,var(--hint) 18%,transparent);--soft:color-mix(in srgb,var(--accent) 14%,transparent);
  --ok:#2fbf71;--warn:#f0a43a;--r:16px
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;background:var(--bg);color:var(--text)}
body{font:15px/1.42 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,sans-serif;min-height:100vh}
button{font:inherit;color:inherit;border:0;background:none;cursor:pointer}
button:disabled{opacity:.45;pointer-events:none}

/* Шапка */
header{position:sticky;top:0;z-index:5;background:color-mix(in srgb,var(--bg) 86%,transparent);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);padding:12px 14px 10px;border-bottom:1px solid var(--sep)}
.brand{display:flex;align-items:center;gap:10px}
.logo{width:36px;height:36px;border-radius:11px;display:grid;place-items:center;font-size:19px;background:linear-gradient(135deg,#5ec8ff,#3a7bd5);box-shadow:0 6px 18px rgba(58,123,213,.35)}
.brand-text{flex:1;min-width:0}
.brand-title{font-weight:700;font-size:16px;letter-spacing:-.01em}
.brand-sub{color:var(--hint);font-size:12.5px}
.role{font-size:11.5px;font-weight:600;padding:3px 9px;border-radius:99px;background:var(--soft);color:var(--accent)}
.seg{display:flex;margin-top:11px;padding:3px;border-radius:12px;background:var(--bg2);overflow-x:auto;scrollbar-width:none}
.seg::-webkit-scrollbar{display:none}
.seg button{flex:1 0 auto;white-space:nowrap;padding:8px 10px;border-radius:9px;font-size:14px;font-weight:600;color:var(--hint);transition:.18s}
.seg button.on{background:var(--card);color:var(--text);box-shadow:0 1px 6px rgba(0,0,0,.18)}
.seg .count{display:inline-block;min-width:18px;margin-left:5px;padding:0 6px;border-radius:99px;font-size:11.5px;background:var(--accent);color:var(--accent-text)}

main{padding:12px 12px calc(28px + env(safe-area-inset-bottom))}
main.with-composer{padding-bottom:calc(150px + env(safe-area-inset-bottom))}

/* Списки */
.section-title{font-size:12.5px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--hint);margin:6px 6px 8px}
.list{background:var(--card);border-radius:var(--r);overflow:hidden}
.item{display:flex;gap:12px;align-items:center;padding:11px 12px;width:100%;text-align:left;position:relative}
.item+.item:before{content:"";position:absolute;left:62px;right:0;top:0;height:1px;background:var(--sep)}
.item:active{background:var(--soft)}
.ava{flex:none;width:40px;height:40px;border-radius:50%;display:grid;place-items:center;font-weight:700;color:#fff;font-size:16px}
.item-main{flex:1;min-width:0}
.item-top{display:flex;align-items:center;gap:6px}
.item-name{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.item-time{margin-left:auto;color:var(--hint);font-size:12px;flex:none}
.item-last{color:var(--hint);font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
.unread{flex:none;min-width:22px;height:22px;padding:0 7px;border-radius:99px;background:var(--accent);color:var(--accent-text);font-size:12.5px;font-weight:700;display:grid;place-items:center}
.chip{display:inline-flex;align-items:center;gap:3px;font-size:11px;font-weight:600;padding:2px 7px;border-radius:99px;flex:none}
.chip.warn{background:color-mix(in srgb,var(--warn) 18%,transparent);color:var(--warn)}
.chip.bad{background:color-mix(in srgb,var(--danger) 16%,transparent);color:var(--danger)}
.chip.ok{background:color-mix(in srgb,var(--ok) 16%,transparent);color:var(--ok)}

/* Пусто, загрузка, ошибка */
.empty{text-align:center;padding:56px 24px;color:var(--hint)}
.empty .big{font-size:46px;margin-bottom:10px}
.empty b{display:block;color:var(--text);font-size:17px;margin-bottom:4px}
.skel{height:62px;border-radius:12px;margin-bottom:8px;background:linear-gradient(90deg,var(--bg2) 25%,color-mix(in srgb,var(--bg2) 60%,var(--hint)) 50%,var(--bg2) 75%);background-size:300% 100%;animation:sh 1.3s infinite}
@keyframes sh{0%{background-position:100% 0}100%{background-position:0 0}}

/* Переписка */
.chat-head{display:flex;align-items:center;gap:12px;background:var(--card);border-radius:var(--r);padding:12px;margin-bottom:10px}
.chat-head .item-name{font-size:17px}
.notice{border-radius:12px;padding:10px 12px;margin:0 0 10px;font-size:13.5px}
.notice.bad{background:color-mix(in srgb,var(--danger) 12%,transparent);color:var(--danger)}
.notice.info{background:var(--soft);color:var(--accent)}
.day{text-align:center;margin:12px 0 6px}
.day span{font-size:12px;color:var(--hint);background:var(--bg2);padding:3px 10px;border-radius:99px}
.bubble{position:relative;max-width:84%;padding:8px 11px 6px;margin:4px 0;border-radius:18px;white-space:pre-wrap;word-break:break-word;animation:pop .18s ease-out}
.bubble.player{background:var(--bg2);border-bottom-left-radius:6px}
.bubble.admin{background:var(--accent);color:var(--accent-text);margin-left:auto;border-bottom-right-radius:6px}
.bubble .meta{display:flex;gap:6px;justify-content:space-between;font-size:11px;opacity:.7;margin-top:3px}
.bubble .who{font-size:12px;font-weight:600;margin-bottom:2px;opacity:.85}
@keyframes pop{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
.attach{display:flex;align-items:center;gap:8px;margin-top:6px;padding:8px 10px;border-radius:12px;background:color-mix(in srgb,var(--text) 8%,transparent);width:100%;text-align:left;font-size:13.5px}

/* Поле ответа внизу */
.composer{position:fixed;left:0;right:0;bottom:0;z-index:6;background:color-mix(in srgb,var(--bg) 92%,transparent);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);border-top:1px solid var(--sep);padding:8px 10px calc(8px + env(safe-area-inset-bottom))}
.composer-row{display:flex;gap:8px;align-items:flex-end}
.composer textarea{flex:1;min-height:40px;max-height:120px;resize:none;border-radius:20px;padding:9px 14px;border:1px solid var(--sep);background:var(--bg2);color:var(--text);font:inherit;outline:none}
.composer textarea:focus{border-color:var(--accent)}
.send{flex:none;width:40px;height:40px;border-radius:50%;background:var(--accent);color:var(--accent-text);display:grid;place-items:center;font-size:18px}
.quick{display:flex;gap:6px;margin-bottom:8px;overflow-x:auto;scrollbar-width:none}
.quick::-webkit-scrollbar{display:none}
.pill{flex:none;padding:7px 12px;border-radius:99px;background:var(--bg2);font-size:13.5px;font-weight:600;white-space:nowrap}
.pill.ok{color:var(--ok)}.pill.bad{color:var(--danger)}.pill.acc{color:var(--accent)}

/* Модели и формы */
.card{background:var(--card);border-radius:var(--r);padding:14px;margin-bottom:10px}
.card h4{margin:0 0 2px;font-size:16.5px}
.kv{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 12px}
.field{display:flex;align-items:center;gap:8px;background:var(--bg2);border-radius:12px;padding:0 12px;margin-bottom:8px}
.field span{color:var(--hint);font-size:13.5px;flex:none}
.field input,.field select,textarea.input{flex:1;min-width:0;border:0;background:none;color:var(--text);font:inherit;padding:11px 0;outline:none}
textarea.input{width:100%;background:var(--bg2);border-radius:12px;padding:10px 12px;min-height:64px;resize:vertical;margin-bottom:8px}
.btn{width:100%;padding:12px;border-radius:12px;font-weight:600;font-size:15px;background:var(--bg2)}
.btn.primary{background:var(--accent);color:var(--accent-text)}
.btn.danger{color:var(--danger)}
.btns{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.sheet-bg{position:fixed;inset:0;z-index:9;background:rgba(0,0,0,.45);animation:fade .15s}
.sheet{position:fixed;left:0;right:0;bottom:0;z-index:10;background:var(--bg);border-radius:20px 20px 0 0;padding:8px 14px calc(16px + env(safe-area-inset-bottom));animation:up .22s ease-out}
.sheet .grab{width:38px;height:5px;border-radius:9px;background:var(--sep);margin:2px auto 12px}
.sheet h3{margin:0 0 12px;font-size:18px}
@keyframes fade{from{opacity:0}}@keyframes up{from{transform:translateY(100%)}}
pre{white-space:pre-wrap;word-break:break-word;font:11.5px/1.45 ui-monospace,Menlo,Consolas,monospace;max-height:46vh;overflow:auto;background:var(--bg2);padding:10px;border-radius:12px;margin:8px 0 12px}
.hint{color:var(--hint);font-size:13px}
.text{white-space:pre-wrap;word-break:break-word;margin:8px 0 10px;font-size:14.5px}
.link{color:var(--accent);word-break:break-all;font-size:13.5px}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:12px}
.stat{background:var(--card);border-radius:14px;padding:10px}
.stat .hint{font-size:12px}
.stat b{display:block;font-size:19px;margin:2px 0}
.row-sum{font-weight:700;flex:none}
.toast{position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:20;background:var(--text);color:var(--bg);padding:9px 16px;border-radius:99px;font-size:14px;font-weight:600;box-shadow:0 8px 24px rgba(0,0,0,.25);animation:pop .2s}
main,header{max-width:760px;margin:auto}
.card{overflow-wrap:anywhere;border:1px solid var(--sep)}
.card .btn+.btn{margin-top:7px}
.btns .btn+.btn{margin-top:0}
.field{background:var(--bg);flex-wrap:wrap}
.field input,.field select{font-size:16px;min-width:120px}
.field option{background:var(--bg);color:var(--text)}
.seg{flex-wrap:wrap;gap:3px}
.seg[hidden]{display:none}
.seg button.on{background:var(--accent);color:var(--accent-text)}
.sheet{max-height:90vh;overflow:auto}
</style>
</head>
<body>
<header>
  <div class="brand">
    <div class="logo">H</div>
    <div class="brand-text"><div class="brand-title">Hytpotchi</div><div class="brand-sub" id="who">Входим…</div></div>
    <button class="pill" id="refresh" hidden>Обновить</button>
    <span class="role" id="role" hidden></span>
  </div>
  <div class="seg" id="nav" hidden></div>
</header>
<main id="main"><div class="skel"></div><div class="skel"></div><div class="skel"></div></main>
<div id="layer"></div>
<script>
(function(){
'use strict';
var tg = window.Telegram && window.Telegram.WebApp;
if (tg) { tg.ready(); tg.expand(); try { tg.setHeaderColor('bg_color'); tg.setBackgroundColor('bg_color'); } catch (e) {} }
var main = document.getElementById('main');
var nav = document.getElementById('nav');
var layer = document.getElementById('layer');
var session = null, me = null, tab = 'support', back = null, counts = {support: 0, servers: 0, review: 0, models: 0};
var TABS = {support: 'Обращения', servers: 'Серверы', review: 'Одобрить', models: 'Модели', money: 'Деньги'};
var ROLES = {owner: 'владелец', admin: 'админ', support: 'поддержка'};
var COLORS = ['#e17076', '#7bc862', '#65aadd', '#a695e7', '#ee7aae', '#6ec9cb', '#faa774', '#5ec8ff'];

function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
function sleep(ms){ return new Promise(function(r){ setTimeout(r, ms); }); }
function haptic(kind){ try { if (kind === 'ok' || kind === 'error') tg.HapticFeedback.notificationOccurred(kind === 'ok' ? 'success' : 'error'); else tg.HapticFeedback.impactOccurred('light'); } catch (e) {} }
function ava(nick){
  var h = 0; for (var i = 0; i < nick.length; i++) h = (h * 31 + nick.charCodeAt(i)) >>> 0;
  var c = COLORS[h % COLORS.length];
  return '<div class="ava" style="background:linear-gradient(135deg,' + c + ',color-mix(in srgb,' + c + ' 70%,#000))">' + esc(nick.charAt(0).toUpperCase()) + '</div>';
}
function ago(ms){
  var m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'сейчас';
  if (m < 60) return m + ' мин';
  if (m < 1440) return Math.round(m / 60) + ' ч';
  return new Date(ms).toLocaleDateString('ru-RU', {day: 'numeric', month: 'short'});
}
function time(ms){ return new Date(ms).toLocaleTimeString('ru-RU', {hour: '2-digit', minute: '2-digit'}); }
function dayOf(ms){
  var d = new Date(ms), t = new Date();
  if (d.toDateString() === t.toDateString()) return 'Сегодня';
  t.setDate(t.getDate() - 1);
  if (d.toDateString() === t.toDateString()) return 'Вчера';
  return d.toLocaleDateString('ru-RU', {day: 'numeric', month: 'long'});
}
function toast(text, kind){
  haptic(kind);
  var el = document.createElement('div'); el.className = 'toast'; el.textContent = text;
  document.body.appendChild(el); setTimeout(function(){ el.remove(); }, 2200);
}
function confirmBox(text){ return new Promise(function(res){ if (tg && tg.showConfirm) tg.showConfirm(text, res); else res(confirm(text)); }); }
function skeleton(n){ var s = ''; for (var i = 0; i < (n || 4); i++) s += '<div class="skel"></div>'; main.innerHTML = s; }
function empty(icon, title, text){ main.innerHTML = '<div class="empty"><div class="big">' + icon + '</div><b>' + esc(title) + '</b>' + esc(text || '') + '</div>'; }

// Запрос к серверу: короткое ожидание и до трёх попыток (соединение с Cloudflare у части провайдеров «замерзает»)
async function post(url, body, retry){
  var last;
  for (var i = 0; i < (retry ? 3 : 1); i++) {
    if (i) await sleep(600 * i);
    var ctrl = new AbortController();
    var timer = setTimeout(function(){ ctrl.abort(); }, 12000);
    try {
      var headers = {'content-type': 'application/json'};
      if (session) headers['x-tg-session'] = session;
      var r = await fetch(url, {method: 'POST', headers: headers, body: JSON.stringify(body || {}), signal: ctrl.signal});
      var data = await r.json().catch(function(){ return {}; });
      if (!r.ok) { var e = new Error(data.error || ('Ошибка ' + r.status)); e.status = r.status; throw e; }
      return data;
    } catch (e) {
      if (e.status) throw e;
      last = new Error('Нет связи с сервером — попробуйте ещё раз');
    } finally { clearTimeout(timer); }
  }
  throw last;
}
// Только чтение повторяем; действия (ответ, закрыть) — один раз, чтобы не задвоить
function api(op, body, write){ return post('/api/tg/admin/' + op, body, !write); }

function setBack(fn){
  back = fn;
  if (!tg || !tg.BackButton) return;
  if (fn) tg.BackButton.show(); else tg.BackButton.hide();
}
if (tg && tg.BackButton) tg.BackButton.onClick(function(){ if (layer.innerHTML) return closeSheet(); if (back) back(); });

function fail(e){
  main.innerHTML = '<div class="empty"><div class="big">📡</div><b>Не получилось</b>' + esc(e.message) + '<div style="margin-top:16px"><button class="btn primary" id="retry">Повторить</button></div></div>';
  document.getElementById('retry').onclick = function(){ show(tab); };
}

function renderNav(){
  var tabs = me.access.filter(function(k){ return TABS[k]; }).map(function(k){ return [k, TABS[k]]; });
  nav.hidden = tabs.length < 2;
  nav.innerHTML = tabs.map(function(t){
    return '<button data-tab="' + t[0] + '" class="' + (tab === t[0] ? 'on' : '') + '">' + t[1] + (counts[t[0]] ? '<span class="count">' + counts[t[0]] + '</span>' : '') + '</button>';
  }).join('');
  nav.querySelectorAll('button').forEach(function(b){ b.onclick = function(){ haptic(); show(b.dataset.tab); }; });
}

function show(t){
  if(playerMode)return playerPage(t);
  tab = t; renderNav(); setBack(null); closeSheet(); main.className = '';
  if (t === 'models') models(); else if (t === 'servers') serverApps(); else if (t === 'review') review(); else if (t === 'money') money(); else threads();
}

// Нижняя шторка: отчёт о вылете, блокировка
function sheet(html){
  layer.innerHTML = '<div class="sheet-bg"></div><div class="sheet"><div class="grab"></div>' + html + '</div>';
  layer.querySelector('.sheet-bg').onclick = closeSheet;
  return layer.querySelector('.sheet');
}
function closeSheet(){ layer.innerHTML = ''; }

// ── Обращения ──
async function threads(){
  skeleton(5);
  try {
    var list = (await api('support')).threads || [];
    counts.support = list.filter(function(t){ return t.unreadAdmin; }).length; renderNav();
    if (!list.length) return empty('🎉', 'Все обращения разобраны', 'Новые придут сюда и уведомлением в чат');
    list.sort(function(a, b){ return (b.unreadAdmin ? 1 : 0) - (a.unreadAdmin ? 1 : 0) || b.updated - a.updated; });
    var waiting = list.filter(function(t){ return t.status === 'escalated'; });
    var rest = list.filter(function(t){ return t.status !== 'escalated'; });
    function row(t){
      return '<button class="item" data-id="' + esc(t.userId) + '">' + ava(t.nick) + '<div class="item-main"><div class="item-top"><span class="item-name">' + esc(t.nick) + '</span>' +
        (t.blocked ? '<span class="chip bad">блок</span>' : '') + '<span class="item-time">' + ago(t.updated) + '</span></div>' +
        '<div class="item-top"><span class="item-last">' + esc(t.last) + '</span>' + (t.unreadAdmin ? '<span class="unread">' + t.unreadAdmin + '</span>' : '') + '</div></div></button>';
    }
    var html = '';
    if (waiting.length) html += '<div class="section-title">⚠️ Ждут админа</div><div class="list" style="margin-bottom:14px">' + waiting.map(row).join('') + '</div>';
    if (rest.length) html += '<div class="section-title">Открытые · ' + rest.length + '</div><div class="list">' + rest.map(row).join('') + '</div>';
    main.innerHTML = html;
    main.querySelectorAll('.item').forEach(function(c){ c.onclick = function(){ haptic(); thread(c.dataset.id); }; });
  } catch (e) { fail(e); }
}

async function thread(userId){
  setBack(function(){ show('support'); });
  skeleton(3);
  try {
    var r = await api('support/thread', {userId: userId});
    var t = r.thread, b = r.block;
    var html = '<div class="chat-head">' + ava(t.nick) + '<div class="item-main"><div class="item-name">' + esc(t.nick) + '</div><div class="hint">' +
      (r.history && r.history.length ? 'Прошлых обращений: ' + r.history.length : 'Первое обращение') + '</div></div>' +
      (t.status === 'escalated' ? '<span class="chip warn">ждёт админа</span>' : '') + '</div>';
    if (b) html += '<div class="notice bad">🚫 Блок в поддержке ' + (b.until ? 'до ' + new Date(b.until).toLocaleString('ru-RU', {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'}) : 'навсегда') + (b.reason ? ' — ' + esc(b.reason) : '') + '</div>';
    var lastDay = '';
    html += t.messages.map(function(m){
      var d = dayOf(m.at), sep = d !== lastDay ? '<div class="day"><span>' + d + '</span></div>' : '';
      lastDay = d;
      var mine = m.from === 'admin';
      return sep + '<div class="bubble ' + (mine ? 'admin' : 'player') + '">' + (mine ? '<div class="who">' + esc(m.by) + '</div>' : '') + esc(m.text) +
        (m.crashId ? '<button class="attach" data-crash="' + esc(m.crashId) + '">📎 <span>Отчёт о вылете<br><span style="opacity:.7;font-size:12px">нажмите, чтобы открыть</span></span></button>' : '') +
        '<div class="meta"><span></span><span>' + time(m.at) + '</span></div></div>';
    }).join('');
    if (t.closed) html += '<div class="notice info" style="margin-top:12px;text-align:center">Обращение закрыто</div>';
    main.innerHTML = html;
    main.className = t.closed ? '' : 'with-composer';
    main.querySelectorAll('.attach').forEach(function(btn){ btn.onclick = function(){ haptic(); crash(btn.dataset.crash); }; });
    layer.innerHTML = '';
    if (!t.closed) composer(userId, t, b);
    window.scrollTo(0, document.body.scrollHeight);
  } catch (e) { fail(e); }
}

function composer(userId, t, b){
  var old = document.getElementById('composer'); if (old) old.remove();
  var el = document.createElement('div');
  el.className = 'composer'; el.id = 'composer';
  el.innerHTML = '<div class="quick">' +
    '<button class="pill ok" data-a="resolved">✅ Решено</button>' +
    '<button class="pill" data-a="closed">Закрыть</button>' +
    (me.role === 'support' ? '<button class="pill acc" data-a="esc">' + (t.status === 'escalated' ? '↩️ Вернуть себе' : '⬆️ Админу') + '</button>' : '') +
    '<button class="pill bad" data-a="block">' + (b ? 'Снять блок' : '🚫 Блок') + '</button></div>' +
    '<div class="composer-row"><textarea id="reply" rows="1" placeholder="Сообщение игроку" maxlength="2000"></textarea><button class="send" id="send" aria-label="Отправить">➤</button></div>';
  document.body.appendChild(el);
  var ta = el.querySelector('#reply');
  ta.oninput = function(){ ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; };
  var send = el.querySelector('#send');
  send.onclick = async function(){
    var text = ta.value.trim(); if (!text) return;
    send.disabled = true;
    try { await api('support/reply', {userId: userId, text: text}, true); toast('Отправлено', 'ok'); thread(userId); }
    catch (e) { toast(e.message, 'error'); send.disabled = false; }
  };
  el.querySelectorAll('.pill').forEach(function(p){
    p.onclick = async function(){
      haptic();
      var a = p.dataset.a;
      try {
        if (a === 'resolved' || a === 'closed') {
          if (!(await confirmBox(a === 'resolved' ? 'Отметить решённым? Переписка уйдёт в архив, игрок увидит «решено».' : 'Закрыть без решения?'))) return;
          await api('support/close', {userId: userId, status: a}, true);
          toast(a === 'resolved' ? 'Решено 👍' : 'Закрыто', 'ok'); el.remove(); show('support');
        } else if (a === 'esc') {
          await api('support/escalate', {userId: userId, on: t.status !== 'escalated'}, true);
          toast(t.status === 'escalated' ? 'Вернули себе' : 'Передано админу', 'ok'); thread(userId);
        } else if (a === 'block') {
          if (b) { await api('support/block', {userId: userId, on: false}, true); toast('Блок снят', 'ok'); return thread(userId); }
          blockSheet(userId);
        }
      } catch (e) { toast(e.message, 'error'); }
    };
  });
}

function blockSheet(userId){
  var s = sheet('<h3>🚫 Запретить писать в поддержку</h3>' +
    '<label class="field"><span>Срок</span><select id="days"><option value="1">1 день</option><option value="7">неделя</option><option value="30">месяц</option><option value="">навсегда</option></select></label>' +
    '<label class="field"><span>Причина</span><input id="reason" maxlength="200" placeholder="например, спам"></label>' +
    '<div class="btns"><button class="btn" id="cancel">Отмена</button><button class="btn primary" id="ok" style="background:var(--danger)">Заблокировать</button></div>');
  s.querySelector('#cancel').onclick = closeSheet;
  s.querySelector('#ok').onclick = async function(){
    var days = s.querySelector('#days').value;
    try {
      await api('support/block', {userId: userId, days: days ? Number(days) : null, reason: s.querySelector('#reason').value}, true);
      closeSheet(); toast('Заблокирован', 'ok'); thread(userId);
    } catch (e) { toast(e.message, 'error'); }
  };
}

async function crash(id){
  var s = sheet('<h3>📎 Отчёт о вылете</h3><div class="skel"></div><div class="skel"></div>');
  try {
    var c = (await api('crashes', {id: id})).crash;
    if (!c) { s.innerHTML = '<div class="grab"></div><h3>Отчёт не найден</h3>'; return; }
    s.innerHTML = '<div class="grab"></div><h3>💥 ' + esc(c.cause) + '</h3>' +
      '<div class="kv"><span class="chip ok">' + esc(c.game) + '</span><span class="chip warn">' + esc(c.loader) + '</span><span class="chip" style="background:var(--bg2)">лаунчер ' + esc(c.launcher) + '</span></div>' +
      (c.comment ? '<div class="notice info">💬 ' + esc(c.comment) + '</div>' : '') +
      '<pre>' + esc(String(c.log || '').slice(-6000)) + '</pre><button class="btn" id="close">Закрыть</button>';
    s.querySelector('#close').onclick = closeSheet;
  } catch (e) { s.innerHTML = '<div class="grab"></div><h3>Не получилось</h3><div class="hint">' + esc(e.message) + '</div>'; }
}

// ── 3D-модели на рассмотрении ──
var SLOTS = {head: 'голова', face: 'лицо', float: 'над головой', back: 'спина', tail: 'хвост'};
async function models(){
  skeleton(2);
  try {
    var items = ((await api('models')).items || []).filter(function(m){ return m.status === 'review'; });
    counts.models = items.length; renderNav();
    if (!items.length) return empty('🧩', 'Моделей на рассмотрении нет', 'Когда модельер отправит модель, придёт уведомление');
    main.innerHTML = '<div class="section-title">На рассмотрении · ' + items.length + '</div>' + items.map(function(m){
      return '<div class="card" data-id="' + esc(m.id) + '"><div class="item-top">' + ava(m.author || m.by || '?') +
        '<div class="item-main"><h4>' + esc(m.name) + '</h4><div class="hint">от ' + esc(m.author || m.by) + ' · ' + ago(m.at) + '</div></div></div>' +
        '<div class="kv"><span class="chip warn">' + esc(SLOTS[m.slot] || m.slot) + '</span><span class="chip ok">предлагает ' + Number(m.price || 0) + ' ₽</span></div>' +
        '<label class="field"><span>Цена в магазине</span><input class="price" type="number" inputmode="numeric" min="0" max="10000" value="' + Number(m.price || 0) + '"><span>₽</span></label>' +
        '<div class="btns"><button class="btn danger reject">Вернуть</button><button class="btn primary approve">Одобрить</button></div>' +
        '<div class="hint" style="margin-top:10px">👀 Посмотреть модель на персонаже — в лаунчере: «Админ» → «3D-модели».</div></div>';
    }).join('');
    main.querySelectorAll('.card').forEach(function(card){
      var id = card.dataset.id;
      card.querySelector('.approve').onclick = async function(){
        var price = Number(card.querySelector('.price').value);
        if (!(await confirmBox('Одобрить за ' + price + ' ₽? Модель появится в магазине, автору — бесплатно.'))) return;
        try { await api('models/approve', {id: id, price: price}, true); toast('Одобрено — уже в магазине', 'ok'); models(); } catch (e) { toast(e.message, 'error'); }
      };
      card.querySelector('.reject').onclick = function(){ haptic(); rejectSheet(id); };
    });
  } catch (e) { fail(e); }
}

function rejectSheet(id){
  var s = sheet('<h3>↩️ Вернуть автору</h3><textarea class="input" id="note" maxlength="300" placeholder="Что исправить: например, шапка висит над головой"></textarea>' +
    '<div class="btns"><button class="btn" id="cancel">Отмена</button><button class="btn primary" id="ok">Вернуть</button></div>');
  s.querySelector('#note').focus();
  s.querySelector('#cancel').onclick = closeSheet;
  s.querySelector('#ok').onclick = async function(){
    var note = s.querySelector('#note').value.trim();
    if (!note) return toast('Напишите автору, что исправить', 'error');
    try { await api('models/reject', {id: id, note: note}, true); closeSheet(); toast('Вернули автору', 'ok'); models(); } catch (e) { toast(e.message, 'error'); }
  };
}

// Шторка «вернуть с причиной» — общая для заявок, событий и постов
function noteSheet(title, placeholder, okText, send){
  var s = sheet('<h3>' + esc(title) + '</h3><textarea class="input" id="note" maxlength="300" placeholder="' + esc(placeholder) + '"></textarea>' +
    '<div class="btns"><button class="btn" id="cancel">Отмена</button><button class="btn primary" id="ok">' + esc(okText) + '</button></div>');
  s.querySelector('#note').focus();
  s.querySelector('#cancel').onclick = closeSheet;
  s.querySelector('#ok').onclick = async function(){
    var note = s.querySelector('#note').value.trim();
    if (note.length < 3) return toast('Напишите причину — хотя бы пару слов', 'error');
    this.disabled = true;
    try { await send(note); closeSheet(); } catch (e) { this.disabled = false; toast(e.message, 'error'); }
  };
}
function dt(ms){ return new Date(ms).toLocaleString('ru-RU', {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'}); }
var LOADERS = {vanilla: 'без модов', fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt'};

// ── Заявки серверов ──
async function serverApps(){
  skeleton(3);
  try {
    var r = await api('servers');
    var apps = (r.apps || []).filter(function(a){ return a.status === 'open'; });
    var byId = {}; (r.servers || []).forEach(function(x){ byId[x.id] = x; });
    counts.servers = apps.length; renderNav();
    if (!apps.length) return empty('🖥️', 'Заявок нет', 'Новые заявки из бота придут сюда и уведомлением');
    main.innerHTML = '<div class="section-title">Ждут решения · ' + apps.length + '</div>' + apps.map(function(a){
      var d = a.data || {};
      var who = a.from && (a.from.nick || (a.from.tg && a.from.tg.name)) || '?';
      if (a.kind === 'address') {
        var srv = byId[a.serverId] || {};
        return '<div class="card" data-id="' + esc(a.id) + '" data-kind="address"><h4>Смена адреса: ' + esc(srv.name || '?') + '</h4>' +
          '<div class="hint">от ' + esc(who) + ' · ' + ago(a.at) + '</div>' +
          '<div class="kv"><span class="chip bad">' + esc(srv.address || '—') + '</span><span class="chip ok">→ ' + esc(d.address) + '</span></div>' +
          '<div class="btns"><button class="btn danger reject">Отклонить</button><button class="btn primary approve">Сменить</button></div></div>';
      }
      return '<div class="card" data-id="' + esc(a.id) + '" data-kind="new"><h4>' + esc(d.name) + '</h4>' +
        '<div class="hint">от ' + esc(who) + ' · ' + ago(a.at) + '</div>' +
        '<div class="kv"><span class="chip ok">' + esc(d.address) + '</span><span class="chip warn">Minecraft ' + esc(d.version) + ' · ' + esc(LOADERS[d.loader] || d.loader || '') + '</span></div>' +
        (d.description ? '<div class="text">' + esc(d.description) + '</div>' : '') +
        (d.discord ? '<div class="link" style="margin-bottom:10px">' + esc(d.discord) + '</div>' : '') +
        '<div class="btns"><button class="btn danger reject">Отклонить</button><button class="btn primary approve">Добавить</button></div></div>';
    }).join('');
    main.querySelectorAll('.card').forEach(function(card){
      var id = card.dataset.id, isNew = card.dataset.kind === 'new';
      card.querySelector('.approve').onclick = async function(){
        if (!(await confirmBox(isNew ? 'Добавить сервер в список на «Главной»?' : 'Сменить адрес сервера?'))) return;
        try { await api('servers/approve', {id: id}, true); toast(isNew ? 'Сервер добавлен' : 'Адрес сменён', 'ok'); serverApps(); } catch (e) { toast(e.message, 'error'); }
      };
      card.querySelector('.reject').onclick = function(){
        haptic();
        noteSheet('Отклонить заявку', 'Почему: например, сервер не отвечает', 'Отклонить', async function(note){
          await api('servers/reject', {id: id, note: note}, true); toast('Заявка отклонена', 'ok'); serverApps();
        });
      };
    });
  } catch (e) { fail(e); }
}

// ── Одобрить: события организаторов и посты SMM ──
async function review(){
  skeleton(3);
  try {
    var both = await Promise.all([api('events'), api('smm/posts')]);
    var events = (both[0].events || []).filter(function(e){ return e.status === 'review'; });
    var posts = (both[1].posts || []).filter(function(p){ return p.status === 'review'; });
    counts.review = events.length + posts.length; renderNav();
    if (!counts.review) return empty('✅', 'Всё одобрено', 'События организаторов и посты SMM на одобрение появятся здесь');
    var html = '';
    if (events.length) html += '<div class="section-title">🎉 События · ' + events.length + '</div>' + events.map(function(e){
      return '<div class="card" data-type="event" data-id="' + esc(e.id) + '"><h4>' + esc(e.title) + '</h4>' +
        '<div class="hint">от ' + esc(e.authorName || e.author) + ' · ' + dt(e.start) + ' — ' + dt(e.end) + '</div>' +
        '<div class="text">' + esc(e.description) + '</div>' +
        ((e.prizes || []).length ? '<div class="kv"><span class="chip ok">🏆 призов: ' + e.prizes.length + '</span></div>' : '') +
        '<div class="btns"><button class="btn danger reject">Вернуть</button><button class="btn primary approve">Опубликовать</button></div></div>';
    }).join('');
    if (posts.length) html += '<div class="section-title" style="margin-top:14px">📣 Посты SMM · ' + posts.length + '</div>' + posts.map(function(p){
      return '<div class="card" data-type="post" data-id="' + esc(p.id) + '"><div class="hint">от ' + esc(p.author) + ' · ' + ago(p.updated) + '</div>' +
        '<div class="text">' + esc(p.text) + '</div>' + (p.link ? '<div class="link">' + esc(p.link) + '</div>' : '') +
        '<div class="kv">' + (p.channels || []).map(function(c){ return '<span class="chip warn">' + esc(c) + '</span>'; }).join('') + '</div>' +
        '<div class="btns"><button class="btn danger reject">Вернуть</button><button class="btn primary approve">Опубликовать</button></div></div>';
    }).join('');
    main.innerHTML = html;
    main.querySelectorAll('.card').forEach(function(card){
      var id = card.dataset.id, ev = card.dataset.type === 'event';
      card.querySelector('.approve').onclick = async function(){
        if (!(await confirmBox(ev ? 'Опубликовать событие? Оно появится у игроков на «Главной».' : 'Опубликовать пост во всех выбранных каналах?'))) return;
        this.disabled = true;
        try { await api(ev ? 'events/publish' : 'smm/publish', {id: id}, true); toast('Опубликовано', 'ok'); review(); } catch (e) { this.disabled = false; toast(e.message, 'error'); }
      };
      card.querySelector('.reject').onclick = function(){
        haptic();
        noteSheet('↩️ Вернуть на доработку', 'Что поправить — автор увидит', 'Вернуть', async function(note){
          await api(ev ? 'events/reject' : 'smm/reject', {id: id, note: note}, true); toast('Вернули автору', 'ok'); review();
        });
      };
    });
  } catch (e) { fail(e); }
}

// ── Деньги: сводка (только просмотр) ──
var PAY = {succeeded: ['ok', 'оплачен'], refunding: ['warn', 'возврат'], refunded: ['bad', 'возвращён']};
function rub(n){ return Number(n || 0).toLocaleString('ru-RU') + ' ₽'; }
async function money(){
  skeleton(4);
  try {
    var r = await api('money');
    var t = r.totals || {};
    var stat = function(title, p){ p = p || {}; return '<div class="stat"><div class="hint">' + title + '</div><b>' + rub(p.net) + '</b><div class="hint">оплат ' + (p.count || 0) + (p.refunds ? ' · возвр. ' + p.refunds : '') + '</div></div>'; };
    var rows = (r.rows || []).slice(0, 20);
    var html = '<div class="stats">' + stat('Сегодня', t.day) + stat('Месяц', t.month) + stat('Год', t.year) + '</div>';
    if (t.filtered && t.filtered.pending) html += '<div class="notice info">⏳ Ждут возврата в LAVA: ' + t.filtered.pending + '</div>';
    if (!rows.length) html += '<div class="empty"><div class="big">💳</div><b>Оплат пока нет</b></div>';
    else html += '<div class="section-title">Последние оплаты</div><div class="list">' + rows.map(function(x){
      var st = PAY[x.status] || ['', x.status];
      return '<div class="item">' + ava(x.nick) + '<div class="item-main"><div class="item-top"><span class="item-name">' + esc(x.nick) + (x.to ? ' → ' + esc(x.to) : '') + '</span>' +
        '<span class="item-time">' + ago(Date.parse(x.at)) + '</span></div><div class="item-last">' + esc((x.items || [x.item]).join(', ')) + '</div></div>' +
        '<div style="text-align:right"><div class="row-sum">' + rub(x.sum) + '</div><span class="chip ' + st[0] + '">' + st[1] + '</span></div></div>';
    }).join('') + '</div><div class="hint" style="margin:10px 6px">Возвраты, фильтры и выгрузка CSV — в лаунчере: «Админ» → «Деньги».</div>';
    main.innerHTML = html;
  } catch (e) { fail(e); }
}

var playerMode = new URLSearchParams(location.search).has('player');
var draft = {};
function playerRequest(data){
  return post('/api/tg/player' + (data ? '/apply' : ''), {initData:tg.initData,data:data}, !data);
}
async function playerPage(t){
  var old = document.getElementById('application');
  if(old) draft = Object.fromEntries(new FormData(old));
  tab=t;
  setBack(t==='catalog'?null:function(){show('catalog')});
  renderNav();
  skeleton(2);
  if(t==='apply'){
    main.innerHTML='<form class="card" id="application"><h4>Добавить сервер</h4><p class="hint">Размещение бесплатное. После одобрения сервер появится на главной лаунчера. Для заявки с картинкой используйте /server в чате.</p>'+
      '<label class="field"><span>Название</span><input name="name" required minlength="3" maxlength="40"></label>'+
      '<label class="field"><span>Адрес</span><input required name="address" placeholder="play.example.org" autocapitalize="off"></label>'+
      '<label class="field"><span>Версия</span><input required name="version" placeholder="1.20.1" maxlength="10"></label>'+
      '<label class="field"><span>Загрузчик</span><select name="loader">'+Object.keys(LOADERS).map(function(k){return '<option value="'+k+'">'+LOADERS[k]+'</option>'}).join('')+'</select></label>'+
      '<label>Описание<textarea class="input" required name="description" minlength="10" maxlength="300" placeholder="Чем интересен ваш сервер? От 10 до 300 символов"></textarea></label>'+
      '<label class="field"><span>Discord</span><input name="discord" placeholder="Необязательно" maxlength="100"></label>'+
      '<p class="hint">Модератор увидит ваше имя в Telegram. Ответ придёт в чат с ботом.</p><div role="alert"></div><button class="btn primary">Отправить на проверку</button></form>';
    var form=document.getElementById('application');
    Object.keys(draft).forEach(function(k){if(form.elements.namedItem(k))form.elements.namedItem(k).value=draft[k]});
    form.onsubmit=async function(e){
      e.preventDefault();
      var btn=form.querySelector('button');
      if(btn.disabled)return;
      btn.disabled=true;
      try{
        await playerRequest(Object.fromEntries(new FormData(form)));
        form.reset();draft={};toast('Заявка отправлена','ok');
        if(form.isConnected){form.remove();show('mine')}
      }catch(err){btn.disabled=false;form.querySelector('[role=alert]').textContent=err.message}
    };
    return;
  }
  try{
    var result=await playerRequest();
    if(tab!==t)return;
    document.getElementById('who').textContent=result.name;
    var mine=t==='mine', list=mine?result.apps:result.servers;
    main.innerHTML='<div class="section-title">'+(mine?'Мои заявки':'Серверы Minecraft')+' · '+list.length+'</div>'+
      list.map(function(a){
        var d=mine?a.data:a;
        var status=mine?({open:'На проверке',approved:'Одобрено',rejected:'Отклонено'})[a.status]:a.online?'В сети · '+a.players+'/'+a.max:a.down?'Не отвечает':'Нет данных';
        return '<article class="card"><h4>'+esc(d.name)+'</h4><div class="kv"><span class="chip '+(a.status==='rejected'||a.down?'bad':a.status==='open'?'warn':'ok')+'">'+esc(status)+'</span><span class="hint">'+esc(d.version)+' · '+esc(LOADERS[d.loader])+'</span></div><b>'+esc(d.address)+'</b><div class="text">'+esc(d.description)+'</div>'+
          (mine?'<div class="hint">'+dt(a.at)+'</div>':'')+(a.note?'<div class="notice bad">'+esc(a.note)+'</div>':'')+
          (a.status==='rejected'?'<button class="btn edit">Исправить и подать заново</button>':'')+'</article>';
      }).join('')+(!list.length?'<div class="card">'+(mine?'Вы ещё не подавали заявок.':'Здесь появятся одобренные серверы.')+'</div>':'')+
      '<button class="btn primary" id="addServer">Добавить сервер</button>';
    main.querySelector('#addServer').onclick=function(){show('apply')};
    main.querySelectorAll('article').forEach(function(el,i){var edit=el.querySelector('.edit');if(edit)edit.onclick=function(){draft=list[i].data;show('apply')}});
  }catch(e){if(tab===t)fail(e)}
}

// ── Вход ──
(async function(){
  try {
    if (!tg || !tg.initData) throw new Error('Откройте эту страницу из бота Hytpotchi в Telegram');
    var refresh=document.getElementById('refresh');
    refresh.onclick=function(){show(tab)};
    if(playerMode){
      Object.assign(TABS,{catalog:'Серверы',apply:'Добавить',mine:'Мои заявки'});
      me={access:['catalog','apply','mine']};
      refresh.hidden=false;
      return show('catalog');
    }
    var r = await post('/api/tg/session', {initData: tg.initData}, true);
    session = r.session;
    me = r;
    refresh.hidden=false;
    document.getElementById('who').textContent = r.nick;
    var role = document.getElementById('role');
    role.textContent = ROLES[r.role] || r.role; role.hidden = false;
    show(r.access[0] || 'support');
  } catch (e) {
    document.getElementById('who').textContent = 'Нет доступа';
    main.innerHTML = '<div class="empty"><div class="big">🔒</div><b>Вход не выполнен</b>' + esc(e.message) + '</div>';
  }
})();
})();
</script>
</body>
</html>`
}
