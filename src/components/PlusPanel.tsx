import { useEffect, useState } from 'react'
import { api } from '../lib/ipc'
import type { WearResult } from '../lib/outfits'
import type { Account, CosmeticDef, PlusView } from '../lib/types'
import { activeAccount, useStore } from '../store'
import { IconCheck, IconCrown, IconGift } from './Icons'
import { Outfits } from './Outfits'

/** Hytpotchi Plus (ROADMAP 26): баннер в магазине и окно подписки; образы — Outfits.tsx */

export const PLUS_ITEM = 'plus_30d'
const NICK_RE = /^[A-Za-z0-9_]{3,16}$/

const BG_NAMES: Record<string, string> = {
  aurora: 'Северное сияние',
  sunset: 'Закат',
  night: 'Ночь',
  forest: 'Лес',
  nether: 'Незер',
  end: 'Энд',
}

const dateRu = (t: number) => new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
const monthRu = (m: string) => {
  const [y, mo] = m.split('-').map(Number)
  const t = new Date(y, mo - 1, 1).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' }).replace(' г.', '')
  return t[0].toUpperCase() + t.slice(1)
}

/** Цена для подписчика: бо́льшая из скидок (акция или Plus), не складывая — как на сервере */
export function plusPriceOf(c: CosmeticDef, discount: number): number {
  const base = c.basePrice ?? c.price
  if (discount <= 0 || base <= 0) return c.price
  return Math.min(c.price, Math.max(1, Math.round((base * (100 - discount)) / 100)))
}

// --- Темы по Plus: подписка кончилась, а тема не куплена — снимаем ---

/** Снять тему магазина, если её дал Plus, а подписки больше нет. true — сняли */
export function dropPlusTheme(plus: PlusView, owned: string[]): boolean {
  const st = useStore.getState()
  const t = st.appearance.theme
  if (plus.active || !t || !t.id.startsWith('theme_') || owned.includes(t.id)) return false
  st.setAppearance({ theme: null, background: 'preset:default' })
  st.toast('info', `Plus закончился — тема «${t.name}» выключена. Её можно купить навсегда в «Косметике»`)
  return true
}

/** При запуске: стоит тема магазина — проверить, куплена ли она или ещё действует Plus */
export function PlusThemeGuard() {
  const account = useStore(activeAccount)
  const themeId = useStore((s) => s.appearance.theme?.id)
  const isHytpotchi = account?.kind === 'hytpotchi' || account?.kind === 'offline' || !!account?.hytpotchi
  const accountId = account && isHytpotchi ? account.id : null
  const shopTheme = !!themeId?.startsWith('theme_')
  useEffect(() => {
    if (!accountId || !shopTheme) return
    let alive = true
    Promise.all([api.referral<PlusView>(accountId, 'plus/me'), api.cosmeticsGet(accountId)])
      .then(([p, s]) => alive && dropPlusTheme(p, s.owned ?? []))
      .catch(() => {}) // нет сети — проверим в следующий раз
    return () => {
      alive = false
    }
  }, [accountId, shopTheme])
  return null
}

export function PlusBanner({ plus, price, onOpen }: { plus: PlusView | null; price: number | null; onOpen: () => void }) {
  return (
    <div className={`plus-banner ${plus?.active ? 'on' : ''}`}>
      <span className="plus-mark">
        <IconCrown size={18} />
      </span>
      <div>
        <strong>Hytpotchi Plus</strong>
        <span className="muted small">
          {plus?.active
            ? `${plus.trialOnly ? 'Пробник' : 'Подписка'} до ${dateRu(plus.until ?? Date.now())} · −${plus.discount}% и все темы`
            : `Эксклюзив месяца, −${plus?.discount ?? 20}% на косметику, все темы, золотой ник`}
        </span>
      </div>
      <span className="spacer" />
      <button className={`btn ${plus?.active ? 'ghost' : 'primary'} sm`} onClick={onOpen}>
        {plus?.active ? 'Моя подписка' : price ? `Оформить за ${price} HC/мес` : 'Подробнее'}
      </button>
    </div>
  )
}

function PlusLooks({accountId}:{accountId:string}) {
  const appearance = useStore(s => s.appearance)
  const apply = useStore(s => s.setAppearance)
  const toast = useStore(s => s.toast)
  const key = 'hyt.plus.looks.' + accountId
  type Look = Pick<typeof appearance,'accent'|'dim'|'blur'|'panel'>
  const [looks,setLooks] = useState<(Look|null)[]>(()=>{
    try {
      const data = JSON.parse(localStorage.getItem(key) || '[]')
      if (Array.isArray(data)) return data.slice(0,4).map(l => l && /^#[0-9a-f]{6}$/i.test(l.accent) &&
        [l.dim,l.blur,l.panel].every(Number.isFinite) ? {accent:l.accent,dim:l.dim,blur:l.blur,panel:l.panel} : null)
    } catch { /* пустая коллекция */ }
    return []
  })
  function save(i:number) {
    if (looks[i] && !window.confirm('Заменить сохранённое оформление?')) return
    const next = [...looks]
    const {accent,dim,blur,panel} = appearance
    next[i] = {accent,dim,blur,panel}
    try {
      localStorage.setItem(key,JSON.stringify(next))
      setLooks(next)
    } catch { toast('error','Не удалось сохранить оформление') }
  }
  return <details className="restore-list">
    <summary>Мои настройки оформления · Plus</summary>
    <p>Четыре набора на этом компьютере. Сохраняются акцент, затемнение, размытие и прозрачность панелей.</p>
    {[0,1,2,3].map(i=><div key={i} className="task310">
      <span>Набор {i+1} {looks[i] && <b style={{color:looks[i]?.accent}}>● {looks[i]?.accent}</b>}</span>
      <button className="btn ghost sm" onClick={()=>save(i)}>Запомнить текущие</button>
      <button className="btn ghost sm" disabled={!looks[i]} onClick={()=>{const look=looks[i];if(look)apply(look)}}>Применить</button>
    </div>)}
  </details>
}

export function PlusBody({
  account,
  plus,
  catalog,
  owned,
  worn,
  busy,
  shopOpen,
  paying,
  onReload,
  onBuy,
  onGift,
  onWorn,
}: {
  account: Account
  plus: PlusView | null
  catalog: CosmeticDef[]
  owned: string[]
  worn: string[]
  busy: boolean
  shopOpen: boolean
  /** Ждём оплату Plus (себе или в подарок) */
  paying: boolean
  onReload: () => Promise<void>
  onBuy: () => void
  onGift: (to: string) => void
  /** Надели образ: экрану — обновить надетое (и скин, если сменился) */
  onWorn: (r: WearResult) => void
}) {
  const accountId = account.id
  const username = account.username
  const toast = useStore((s) => s.toast)
  const [work, setWork] = useState(false)
  const [giftTo, setGiftTo] = useState('')
  const [trialTo, setTrialTo] = useState('')
  const [caption, setCaption] = useState(plus?.profile?.caption ?? '')
  const nameOf = (id: string) => catalog.find((c) => c.id === id)?.name ?? id

  async function act(action: 'plus/cape' | 'plus/profile' | 'plus/vote' | 'plus/claim' | 'plus/trial', body: Record<string, unknown>, ok?: string) {
    setWork(true)
    try {
      await api.referral(accountId, action, body)
      await onReload()
      if (ok) toast('success', ok)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setWork(false)
    }
  }

  const active = !!plus?.active
  const giftOk = NICK_RE.test(giftTo) && giftTo.toLowerCase() !== username.toLowerCase()
  const trialOk = NICK_RE.test(trialTo) && trialTo.toLowerCase() !== username.toLowerCase()

  return (
    <>
      <div className="plus-modal">
        {active && <PlusLooks key={accountId} accountId={accountId}/>}
        <section className={`plus-status ${active ? 'on' : ''}`}>
          <div>
            <strong>
              {active ? (plus?.trialOnly ? `Пробник до ${dateRu(plus.until ?? 0)}` : `Plus активен до ${dateRu(plus?.until ?? 0)}`) : plus?.everHad ? 'Подписка закончилась' : 'Подписки пока нет'}
            </strong>
            <span className="muted small">
              {active ? 'Продление добавит 30 дней к текущему сроку' : 'Продлевается вручную — деньги сами не спишутся'}
            </span>
          </div>
          {paying ? (
            <span className="muted small">Проверяем покупку…</span>
          ) : (
            <button className="btn primary" disabled={busy || !shopOpen || !plus} onClick={onBuy} title={shopOpen ? undefined : 'Магазин скоро откроется'}>
              <IconCrown size={16} /> {active ? 'Продлить' : 'Оформить'} за {plus?.price ?? '…'} HC
            </button>
          )}
        </section>

        {plus?.trial.pending && !active && (
          <section className="plus-box accent">
            <strong>{plus.trial.pending.from} дарит вам пробник Plus на 3 дня</strong>
            <span className="muted small">Один пробник на аккаунт и на компьютер</span>
            <button className="btn primary sm" disabled={work} onClick={() => act('plus/claim', {}, 'Пробник Plus включён на 3 дня ⭐')}>
              <IconGift size={14} /> Забрать
            </button>
          </section>
        )}

        <ul className="plus-perks">
          <li><IconCheck size={14}/> Три перелива ника в профиле — мятный, закатный и сиреневый</li>
          <li><IconCheck size={14}/> Анимации баннера «Светлячки» и «Призма» и рамки аватарки Plus</li>
          <li>
            <IconCheck size={14} /> Эксклюзивный предмет каждого оплаченного месяца — навсегда
            {plus?.monthItem && <span className="muted small"> · сейчас: «{nameOf(plus.monthItem)}»</span>}
          </li>
          <li>
            <IconCheck size={14} /> Скидка {plus?.discount ?? 20}% на косметику (с акциями не складывается — берётся бо́льшая)
          </li>
          <li>
            <IconCheck size={14} /> Все темы лаунчера, пока подписка активна
          </li>
          <li>
            <IconCheck size={14} /> Золотой ник у друзей, плащ Plus, красивый профиль на сайте
          </li>
          <li>
            <IconCheck size={14} /> До 5 сохранённых образов и ответ поддержки в первую очередь
          </li>
        </ul>

        {plus && plus.months.length > 0 && (
          <p className="muted small">Оплаченные месяцы: {plus.months.map(monthRu).join(', ')}</p>
        )}

        {active && plus?.cape && (
          <section className="plus-box">
            <strong>Плащ</strong>
            <div className="seg-row">
              <button className={`chip ${plus.capeMode === 'plus' ? 'on' : ''}`} disabled={work} onClick={() => act('plus/cape', { mode: 'plus' })}>
                Плащ Plus
              </button>
              <button className={`chip ${plus.capeMode === 'own' ? 'on' : ''}`} disabled={work} onClick={() => act('plus/cape', { mode: 'own' })}>
                Свой плащ
              </button>
            </div>
          </section>
        )}

        {plus?.vote && (
          <section className="plus-box">
            <strong>Голосование: эксклюзив на {monthRu(plus.vote.month)}</strong>
            {!plus.vote.open && <span className="muted small">Откроется за две недели до конца месяца</span>}
            <div className="seg-row">
              {plus.vote.options.map((id) => (
                <button
                  key={id}
                  className={`chip ${plus.vote?.my === id ? 'on' : ''}`}
                  disabled={work || !plus.vote?.open || !plus.paid}
                  onClick={() => act('plus/vote', { item: id }, 'Голос принят')}
                >
                  {nameOf(id)}
                </button>
              ))}
            </div>
            {!plus.paid && <span className="muted small">Голосуют оплаченные подписчики</span>}
          </section>
        )}

        {active && plus && (
          <section className="plus-box">
            <strong>Профиль на сайте</strong>
            <div className="seg-row">
              {plus.bgs.map((bg) => (
                <button
                  key={bg}
                  className={`plus-bg plus-bg-${bg} ${plus.profile?.bg === bg ? 'on' : ''}`}
                  disabled={work}
                  title={BG_NAMES[bg] ?? bg}
                  onClick={() => act('plus/profile', { bg, caption }, 'Профиль обновлён')}
                >
                  {BG_NAMES[bg] ?? bg}
                </button>
              ))}
            </div>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault()
                void act('plus/profile', { bg: plus.profile?.bg ?? plus.bgs[0], caption }, 'Подпись сохранена')
              }}
            >
              <input value={caption} maxLength={60} placeholder="Подпись под ником (до 60 символов)" onChange={(e) => setCaption(e.target.value)} />
              <button className="btn ghost sm" type="submit" disabled={work}>
                Сохранить
              </button>
            </form>
          </section>
        )}

        <section className="plus-box">
          <strong>Подарить Plus другу</strong>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              if (giftOk) onGift(giftTo)
            }}
          >
            <input value={giftTo} maxLength={16} spellCheck={false} placeholder="Ник игрока Hytpotchi" onChange={(e) => setGiftTo(e.target.value.replace(/\s/g, ''))} />
            <button className="btn ghost sm" type="submit" disabled={busy || paying || !shopOpen || !giftOk}>
              <IconGift size={14} /> 30 дней за {plus?.price ?? '…'} HC
            </button>
          </form>
        </section>

        {plus?.trial.canGive && (
          <section className="plus-box">
            <strong>Пробник для друга — бесплатно</strong>
            <span className="muted small">Раз в месяц: 3 дня Plus тому, у кого его ещё не было</span>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault()
                if (trialOk) void act('plus/trial', { to: trialTo }, `Пробник отправлен: ${trialTo} получит уведомление`).then(() => setTrialTo(''))
              }}
            >
              <input value={trialTo} maxLength={16} spellCheck={false} placeholder="Ник друга" onChange={(e) => setTrialTo(e.target.value.replace(/\s/g, ''))} />
              <button className="btn ghost sm" type="submit" disabled={work || !trialOk}>
                Подарить пробник
              </button>
            </form>
          </section>
        )}

        <Outfits account={account} plus={plus} catalog={catalog} owned={owned} worn={worn} onWorn={onWorn} />
      </div>
    </>
  )
}
