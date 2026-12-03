/**
 * «Что нового»: после обновления лаунчер один раз показывает, что появилось в этой версии.
 * Текст пишется при выпуске: ключ — номер версии из package.json (его ставит tools/release.ps1).
 * Нет записи для версии — окно не показывается. Простыми словами, 3–5 пунктов.
 */
declare const __APP_VERSION__: string

export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0'

export const WHATS_NEW: Record<string, { title?: string; items: string[] }> = {
  '2.6.1': {
    title: 'Исправления и достижения',
    items: [
      '🛠️ Косметика и покупки грузятся надёжнее без VPN, а оплата больше не теряется, даже если закрыть окно.',
      '🔑 Снова работает привязка лицензии Microsoft к аккаунту Hytpotchi.',
      '🏆 Достижения: значки за часы в игре, друзей и коллекцию — в «Аккаунтах» и в профиле на сайте.',
      '🖼️ В праздник можно поставить свой фон — снег останется. Переключатель «Зимний фон» в «Настройках».',
      '📎 Отчёты о вылетах доходят до админов и без VPN.',
    ],
  },
  '2.6.0': {
    title: 'Новогоднее обновление',
    items: [
      '🎄 Новогоднее оформление: снег, зимний фон и отсчёт до Нового года на «Главной». Выключить можно в «Настройках» → «Праздничное оформление».',
      '🏷️ С 20 декабря — новогодняя скидка на праздничную косметику.',
      '🎁 С 31 декабря каждый, кто зайдёт в лаунчер, получит новогодний подарок.',
      '💬 «Написать админу»: теперь видно, когда обращение решено, — а если проблема осталась, просто напишите снова.',
      '🧩 Свои 3D-модели в косметике снова загружаются, хвосты и уши садятся на место сами.',
    ],
  },
}

const SEEN_KEY = 'hyt.seenVersion'

/**
 * Что показать сейчас: записи этой версии, если игрок обновился и ещё не видел их.
 * existing — у игрока уже есть сборки или аккаунты (значит, это обновление, а не новая установка);
 * новая установка — ничего не показываем, просто запоминаем версию.
 */
export function pendingWhatsNew(existing: boolean): { version: string; title?: string; items: string[] } | null {
  try {
    const seen = localStorage.getItem(SEEN_KEY)
    if (seen === APP_VERSION) return null
    const updated = seen !== null || existing
    const notes = WHATS_NEW[APP_VERSION]
    if (!updated || !notes) {
      localStorage.setItem(SEEN_KEY, APP_VERSION)
      return null
    }
    return { version: APP_VERSION, ...notes }
  } catch {
    return null
  }
}

export function markWhatsNewSeen() {
  try {
    localStorage.setItem(SEEN_KEY, APP_VERSION)
  } catch {
    /* ignore */
  }
}
