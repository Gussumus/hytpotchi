// Страница Hytpotchi для игроков (и для проверки магазина в LAVA): что за лаунчер, косметика
// с ценами, как купить, оплата, возврат, контакты. Цены — из каталога сервера
// (server/skins/src/cosmetics*.ts), поэтому страница сама показывает актуальные.
//
//   node --experimental-strip-types site/build.ts   →   site/dist/index.html
//
// Публикуется на GitHub Pages workflow-ом .github/workflows/pages.yml.

import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CATALOG } from '../server/skins/src/cosmetics.ts'

const root = dirname(fileURLToPath(import.meta.url))
const out = join(root, 'dist')

const CONTACT = 'akiom31@gmail.com'
const DOWNLOAD = 'https://github.com/Gussumus/hytpotchi/releases/latest'
const REPO = 'https://github.com/Gussumus/hytpotchi'

const SLOTS: Record<string, string> = {
  head: 'на голову',
  face: 'на лицо',
  back: 'на спину',
  tail: 'хвост',
  float: 'над головой',
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const rub = (n: number) => `${n} ₽`

/** 1 предмет, 2 предмета, 5 предметов */
const items_ru = (n: number) => {
  const d = n % 10
  const dd = n % 100
  const word = d === 1 && dd !== 11 ? 'предмет' : d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? 'предмета' : 'предметов'
  return `${n} ${word}`
}

const items = [...CATALOG].sort((a, b) => a.price - b.price || a.name.localeCompare(b.name, 'ru'))
const paid = items.filter((c) => c.price > 0)
const free = items.filter((c) => c.price <= 0)
const minPrice = Math.min(...paid.map((c) => c.price))
const maxPrice = Math.max(...paid.map((c) => c.price))

/** Цвет образца — цвет первой детали предмета */
const swatch = (c: (typeof CATALOG)[number]) => {
  const color = c.parts[0]?.color
  return /^#[0-9a-f]{6}$/i.test(color ?? '') ? color! : '#3ddc84'
}

const row = (c: (typeof CATALOG)[number]) => `
        <li class="item">
          <span class="dot" style="background:${swatch(c)}"></span>
          <span class="item-name">${esc(c.name)}</span>
          <span class="item-slot">${esc(SLOTS[c.slot] ?? '')}</span>
          <span class="item-price">${c.price > 0 ? rub(c.price) : 'бесплатно'}</span>
        </li>`

const html = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Hytpotchi — лаунчер Minecraft и косметика для персонажа</title>
  <meta name="description" content="Бесплатный лаунчер Minecraft для Windows. Косметика для персонажа: шапки, крылья, хвосты — от ${minPrice} до ${maxPrice} ₽, выдаётся на аккаунт сразу после оплаты.">
  <link rel="icon" href="icon.svg" type="image/svg+xml">
  <style>
    :root {
      --bg: #f6f8f7; --surface: #ffffff; --border: #dfe6e2; --text: #13201a; --muted: #5b6b63;
      --accent: #14a58c; --accent-soft: #e2f6ef;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0a0c10; --surface: #12161c; --border: #232a33; --text: #eef1f6; --muted: #9aa5b1;
        --accent: #3ddc84; --accent-soft: rgba(61, 220, 132, .12);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; background: var(--bg); color: var(--text);
      font: 16px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    main { max-width: 860px; margin: 0 auto; padding: 0 16px 48px; }
    header { display: flex; align-items: center; gap: 16px; padding: 40px 0 8px; }
    header img { width: 64px; height: 64px; }
    h1 { margin: 0; font-size: 30px; line-height: 1.15; }
    h2 { margin: 40px 0 12px; font-size: 22px; }
    p { margin: 0 0 12px; }
    .lead { color: var(--muted); margin: 0; }
    .btn {
      display: inline-block; margin: 20px 12px 0 0; padding: 11px 18px; border-radius: 10px;
      background: var(--accent); color: #fff; font-weight: 650; text-decoration: none;
    }
    .btn.ghost { background: transparent; color: var(--text); border: 1px solid var(--border); }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 18px 20px; }
    ul.features { margin: 0; padding-left: 20px; }
    ul.items { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
    .item { display: grid; grid-template-columns: 14px 1fr auto auto; gap: 12px; align-items: center; padding: 9px 4px; border-bottom: 1px solid var(--border); }
    .item:last-child { border-bottom: 0; }
    .dot { width: 14px; height: 14px; border-radius: 4px; border: 1px solid rgba(0,0,0,.15); }
    .item-slot { color: var(--muted); font-size: 14px; }
    .item-price { font-weight: 650; min-width: 84px; text-align: right; }
    ol.steps { margin: 0; padding-left: 22px; }
    ol.steps li { margin-bottom: 6px; }
    .note { background: var(--accent-soft); border-radius: 12px; padding: 12px 16px; margin-top: 12px; }
    a { color: var(--accent); }
    footer { color: var(--muted); font-size: 14px; margin-top: 48px; border-top: 1px solid var(--border); padding-top: 16px; }
    @media (max-width: 560px) {
      h1 { font-size: 24px; }
      .item { grid-template-columns: 14px 1fr auto; }
      .item-slot { display: none; }
    }
  </style>
</head>
<body>
<main>
  <header>
    <img src="icon.svg" alt="">
    <div>
      <h1>Hytpotchi</h1>
      <p class="lead">Бесплатный лаунчер Minecraft для Windows</p>
    </div>
  </header>

  <p>Сборки Vanilla, Fabric, Forge, NeoForge и Quilt на любой версии игры, моды и модпаки с Modrinth,
  нужная Java ставится сама, друзья и совместная игра без VPN, скины. Аккаунт Hytpotchi — ник и пароль,
  регистрация прямо в лаунчере.</p>
  <a class="btn" href="${DOWNLOAD}">Скачать для Windows</a>
  <a class="btn ghost" href="${REPO}">Исходный код</a>

  <h2>Косметика для персонажа</h2>
  <p>Шапки, крылья, хвосты и другие украшения для вашего персонажа в Minecraft. Их видите вы и другие
  игроки Hytpotchi — в одиночных мирах, в мирах друзей и на серверах. Выбираются во вкладке
  «Косметика» лаунчера. Цены — от ${minPrice} до ${maxPrice} ₽, ${free.length > 0 ? `${items_ru(free.length)} — бесплатно` : 'есть и бесплатные'}.</p>
  <div class="card">
    <ul class="items">${paid.map(row).join('')}${free.map(row).join('')}
    </ul>
  </div>

  <h2>Как купить</h2>
  <div class="card">
    <ol class="steps">
      <li>Скачайте и установите лаунчер, войдите в аккаунт Hytpotchi.</li>
      <li>Откройте вкладку «Косметика» и выберите предмет.</li>
      <li>Нажмите «Купить» — откроется страница оплаты LAVA. Оплата банковской картой или через СБП.</li>
      <li>Сразу после оплаты предмет появляется на вашем аккаунте и надевается — он ваш навсегда.</li>
    </ol>
  </div>

  <h2>Оплата и получение</h2>
  <p>Цены указаны в рублях. Платёж принимает LAVA: данные карты вводятся на её странице, мы их не видим.</p>
  <p>Косметика — цифровой товар: она начисляется на аккаунт Hytpotchi автоматически сразу после оплаты
  и доступна во всех сборках, где лаунчер показывает косметику. Физической доставки нет.</p>

  <h2>Возврат</h2>
  <p>Если предмет не появился на аккаунте, оплата прошла дважды или по ошибке — напишите на
  <a href="mailto:${CONTACT}">${CONTACT}</a> с ником и датой оплаты. Выдадим предмет или вернём деньги
  тем же способом, которым вы платили, через LAVA.</p>

  <h2>Контакты</h2>
  <p>Почта для вопросов о покупках и лаунчере: <a href="mailto:${CONTACT}">${CONTACT}</a></p>
  <p>Продавец — самозанятый, плательщик налога на профессиональный доход.</p>

  <footer>
    Hytpotchi не связан с Mojang Studios и Microsoft. Minecraft — товарный знак Mojang Synergies AB.
  </footer>
</main>
</body>
</html>
`

mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'index.html'), html)
copyFileSync(join(root, '..', 'app-icon.svg'), join(out, 'icon.svg'))
console.log(`site/dist/index.html: ${paid.length} платных, ${free.length} бесплатных, ${minPrice}–${maxPrice} ₽`)
