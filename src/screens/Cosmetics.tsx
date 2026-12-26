import { Search,SlidersHorizontal } from 'lucide-react'
import { useWallet,Coin } from '../components/Wallet'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { activeAccount, useStore } from '../store'
import { api, openExternal, type ThemeCard } from '../lib/ipc'
import type { ActiveSale, CosmeticDef, CosmeticSet, PlusView, Purchase, SkinProfile } from '../lib/types'
import { dropPlusTheme, PLUS_ITEM, PlusBanner, plusPriceOf } from '../components/PlusPanel'
import { SkinViewer3D } from '../components/SkinViewer3D'
import { Modal } from '../components/Modal'
import { IconCheck, IconCrown, IconExternal, IconGift, IconReceipt, IconRefresh } from '../components/Icons'
import { PageHead } from '../components/PageHead'
import { plural } from '../lib/format'
import { CosmeticThumb } from '../components/CosmeticThumb'
import { ThemesShop } from '../components/ThemesShop'
import { Outfits } from '../components/Outfits'
import { CustomOrders } from '../components/CustomOrder'
import type { WearResult } from '../lib/outfits'

/** Фильтры витрины: по месту на персонаже и «моё» */
const FILTERS = [
  { id: 'all', label: 'Все' },
  { id: 'head', label: 'Голова' },
  { id: 'face', label: 'Лицо' },
  { id: 'float', label: 'Над головой' },
  { id: 'back', label: 'Спина' },
  { id: 'tail', label: 'Хвосты' },
  { id: 'mine', label: 'Моё' },
] as const
type Filter = (typeof FILTERS)[number]['id']

/**
 * Сколько ждать оплату, опрашивая сервер. Если игрок заплатит позже, предмет выдаст вебхук LAVA
 * или сервер сам (он перепроверяет неоплаченные счета раз в 5 минут)
 */
export const PAY_WAIT_MS = 15 * 60_000
export const PAY_POLL_MS = 3000

/** to — подарок: ник получателя */
export type Paying = { id: string; item: string; url: string; since: number; to?: string }

/**
 * Ожидаемый платёж помним и вне этого экрана: игрок ушёл платить в браузер, переключил вкладку
 * или перезапустил лаунчер — вернётся, и ожидание продолжится
 */
const payKey = (accountId: string) => `hyt.paying.${accountId}`
export function loadPaying(accountId: string): Paying | null {
  try {
    const p = JSON.parse(localStorage.getItem(payKey(accountId)) ?? 'null') as Paying | null
    return p && typeof p.id === 'string' && Date.now() - p.since < PAY_WAIT_MS ? p : null
  } catch {
    return null
  }
}
export function savePaying(accountId: string, p: Paying | null) {
  try {
    if (p) localStorage.setItem(payKey(accountId), JSON.stringify(p))
    else localStorage.removeItem(payKey(accountId))
  } catch {
    /* хранилище недоступно — ждём только на этом экране */
  }
}

/** Цвета карточки — из деталей модели (у 3D-моделей — нейтральные) */
function swatch(c: CosmeticDef): string[] {
  const colors = [...new Set(c.parts.map((p) => p.color))].slice(0, 4)
  return colors.length ? colors : ['#8a8f98']
}

export function Cosmetics({section='items'}:{section?:'items'|'themes'|'orders'}={}) {
  const account = useStore(activeAccount)
  const wallet = useWallet(account?.id)
  const toast = useStore((s) => s.toast)
  const setScreen = useStore((s) => s.setScreen)
  const isHytpotchi = account?.kind === 'hytpotchi' || account?.kind === 'offline' || !!account?.hytpotchi

  const [rawCatalog, setCatalog] = useState<CosmeticDef[]>([])
  /** Hytpotchi Plus (ROADMAP 26): статус подписки и цена из каталога */
  const [plus, setPlus] = useState<PlusView | null>(null)
  const [plusPrice, setPlusPrice] = useState<number | null>(null)
  const [shopOpen, setShopOpen] = useState(false)
  const [sales, setSales] = useState<ActiveSale[]>([])
  const [sets, setSets] = useState<CosmeticSet[]>([])
  const [themes, setThemes] = useState<ThemeCard[]>([])
  const [worn, setWorn] = useState<string[]>([])
  const [owned, setOwned] = useState<string[]>([])
  const [profile, setProfile] = useState<SkinProfile | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query,search]=useState('')
  const [sort,sortBy]=useState('default')
  const [filter, setFilter] = useState<Filter>('all')
  const [selected, setSelected] = useState<string | null>(null)
  /** Платёж, который ждём: id и предмет */
  const [paying, setPayingState] = useState<Paying | null>(null)
  const setPaying = (p: Paying | null) => {
    setPayingState(p)
    if (account) savePaying(account.id, p)
  }
  const [busy, setBusy] = useState(false)
  /** Подарок: открыто ли поле ника и что в нём */
  const [giftTo, setGiftTo] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  /** «Свой предмет» — личный заказ (ROADMAP 42) */

  // Надетое: что хотим (уже на экране) и что последним подтвердил сервер.
  // Запросы на сервер идут строго по одному — иначе ответ старого запроса мог прийти последним
  // и вернуть снятую вещь (и на экране, и на сервере).
  const wornRef = useRef<string[]>([])
  const confirmedRef = useRef<string[]>([])
  const syncingRef = useRef(false)
  const setWornBoth = (items: string[]) => {
    wornRef.current = items
    setWorn(items)
  }

  const accountId = account && isHytpotchi ? account.id : null
  useEffect(() => {
    setWornBoth([])
    confirmedRef.current = []
    setOwned([])
    setPlus(null)
    setError(null)
    // Неоплаченный счёт этого аккаунта — продолжаем ждать (проверка сразу, не через 3 с)
    setPayingState(accountId ? loadPaying(accountId) : null)
    if (!accountId) return
    let alive = true
    api
      .skinProfile(accountId)
      .then((p) => alive && setProfile(p))
      .catch(() => alive && setProfile(null))
    api
      .referral<PlusView>(accountId, 'plus/me')
      .then((p) => alive && setPlus(p))
      .catch(() => {})
    api
      .themesList()
      .then((r) => alive && setThemes(r.themes))
      .catch(() => {})
    Promise.all([api.cosmeticsCatalog(), api.cosmeticsGet(accountId)])
      .then(([cat, state]) => {
        if (!alive) return
        setCatalog(cat.items)
        setPlusPrice(cat.plusPrice ?? null)
        setShopOpen(!!cat.shop)
        setSales(cat.sales ?? [])
        setSets(cat.sets ?? [])
        confirmedRef.current = state.items
        // Пока грузились, игрок уже что-то надел/снял — его выбор важнее
        if (!syncingRef.current) setWornBoth(state.items)
        setOwned(state.owned ?? [])
      })
      .catch((e) => alive && setError((e as Error).message))
    return () => {
      alive = false
    }
  }, [accountId])

  // Подписчику — цены со скидкой Plus (бо́льшая из скидок, как считает сервер)
  const catalog = useMemo(
    () =>
      plus?.active
        ? rawCatalog.map((c) => {
            const p = plusPriceOf(c, plus.discount)
            return c.price > 0 && !c.plusOnly && p < c.price ? { ...c, price: p, basePrice: c.basePrice ?? c.price } : c
          })
        : rawCatalog,
    [rawCatalog, plus],
  )
  const reloadPlus = useCallback(async () => {
    if (!accountId) return
    const p = await api.referral<PlusView>(accountId, 'plus/me')
    setPlus(p)
    const state = await api.cosmeticsGet(accountId).catch(() => null)
    if (state) {
      setOwned(state.owned ?? [])
      dropPlusTheme(p, state.owned ?? [])
    }
  }, [accountId])

  const has = useCallback((c: CosmeticDef) => c.price === 0 || owned.includes(c.id), [owned])
  const current = catalog.find((c) => c.id === selected) ?? null
  /** Спорят ли два предмета за одно место на теле */
  const clashes = useCallback(
    (a: string, b: string) => {
      const sa = catalog.find((c) => c.id === a)?.spot
      return !!sa && a !== b && sa === catalog.find((c) => c.id === b)?.spot
    },
    [catalog],
  )

  const shown = useMemo(
    () =>
      catalog.filter(
        (c) =>
          // Снятое с продажи — только у тех, у кого оно есть
          c.name.toLowerCase().includes(query.trim().toLowerCase()) &&
          (!c.retired || owned.includes(c.id) || worn.includes(c.id)) &&
          (filter === 'all' ? true : filter === 'mine' ? owned.includes(c.id) || worn.includes(c.id) : c.slot === filter),
      ).sort((a,b)=>sort==='asc'?a.price-b.price:sort==='desc'?b.price-a.price:sort==='name'?a.name.localeCompare(b.name,'ru'):0),
    [catalog, filter, owned, worn,query,sort],
  )

  // На модели — надетое и примерка (выбранное, но ещё не купленное). Своё на модели — только если надето,
  // иначе «Снять» у выбранной вещи ничего не меняло на экране.
  const onModel = useMemo(() => {
    const ids = new Set(worn)
    if (current && !has(current)) {
      // Примерка — как будто надели: то, что на том же месте, на время убираем
      for (const id of worn) if (clashes(current.id, id)) ids.delete(id)
      ids.add(current.id)
    }
    return catalog.filter((c) => ids.has(c.id))
  }, [catalog, worn, current, has, clashes])

  /** Отправить на сервер последний выбор; пока запрос идёт, новые клики копятся и уйдут следующим */
  async function sync() {
    if (!accountId || syncingRef.current) return
    syncingRef.current = true
    try {
      for (;;) {
        const want = wornRef.current
        let state
        try {
          state = await api.cosmeticsSet(accountId, want)
        } catch (e) {
          setWornBoth(confirmedRef.current)
          toast('error', (e as Error).message)
          return
        }
        confirmedRef.current = state.items
        setOwned((prev) => state.owned ?? prev)
        if (wornRef.current === want) {
          setWornBoth(state.items)
          return
        }
      }
    } finally {
      syncingRef.current = false
    }
  }

  /** Надели образ (ROADMAP 26): косметика — ответ сервера; скин сменился — 3D-модель и аватар; плащ — статус Plus */
  function onOutfit(r: WearResult) {
    confirmedRef.current = r.worn
    setWornBoth(r.worn)
    if (r.skinChanged && accountId) {
      api
        .skinProfile(accountId)
        .then(setProfile)
        .catch(() => {})
      void useStore.getState().refreshAccounts()
    }
    void reloadPlus().catch(() => {})
  }

  function wear(id: string, on: boolean) {
    const cur = wornRef.current
    // Новый предмет снимает то, что занимает то же место (шляпа — шляпу, хвост — хвост)
    const kept = on ? cur.filter((x) => x !== id && !clashes(id, x)) : cur.filter((x) => x !== id)
    const next = on ? [...kept, id] : kept
    if (next.length > 10) {
      toast('error', 'Можно надеть не больше 10 предметов')
      return
    }
    setWornBoth(next) // сразу на модели, сервер — следом
    void sync()
  }

  async function buy(c: { id: string; name:string; price:number }) {
    if (!account) return
    setBusy(true)
    try {
      const paymentId=await wallet.buy(c.id,c.name,c.price)
      if(!paymentId)return
      const url=''
      setPaying({ id: paymentId, item: c.id, url, since: Date.now() })
      toast('info', 'Проверяем выдачу покупки…')
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  /** Подарить предмет игроку `to`: платит этот аккаунт, предмет получит он после оплаты */
  async function gift(c: { id: string; name: string; price:number }, to: string) {
    if (!account) return
    setBusy(true)
    try {
      const paymentId=await wallet.buy(c.id,c.name,c.price,to)
      if(!paymentId)return
      const url=''
      setPaying({ id: paymentId, item: c.id, url, since: Date.now(), to })
      setGiftTo(null)
      toast('info', 'Проверяем выдачу покупки…')
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  /** Купить набор акции: всё, чего ещё нет, одним платежом */
  async function buyBundle(sale: CosmeticSet,sum:number) {
    if (!account) return
    setBusy(true)
    try {
      const paymentId=await wallet.buy(sale.bundle,sale.name,sum)
      if(!paymentId)return
      const url=''
      setPaying({ id: paymentId, item: sale.bundle, url, since: Date.now() })
      toast('info', 'Проверяем выдачу покупки…')
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  // Ждём оплату: спрашиваем сервер, пока платёж не завершится (или пока не надоест)
  const payingRef = useRef(paying)
  payingRef.current = paying
  const check = useCallback(async () => {
    const p = payingRef.current
    if (!p || !account) return
    try {
      const r = await api.shopPayment(account.id, p.id)
      setOwned(r.owned ?? [])
      if (r.status === 'succeeded') {
        setPaying(null)
        const bundle = [...sales, ...sets].find((s) => s.bundle === p.item)
        const theme = themes.find((t) => t.id === p.item)
        const itemName = p.item === PLUS_ITEM ? 'Hytpotchi Plus' : catalog.find((c) => c.id === p.item)?.name ?? (theme ? `Тема «${theme.name}»` : 'Предмет')
        if (p.item === PLUS_ITEM) {
          toast('success', p.to ? `Подарок отправлен: ${p.to} получил Plus на 30 дней` : 'Hytpotchi Plus продлён на 30 дней — спасибо! ⭐')
          void reloadPlus().catch(() => {})
        } else if (p.to) {
          if (r.gift === 'payer') toast('success', `У ${p.to} «${itemName}» уже был — предмет достался вам`)
          else if (r.gift === 'none') toast('error', `У ${p.to} и у вас «${itemName}» уже есть — напишите админу, деньги вернём`)
          else toast('success', `Подарок отправлен: «${itemName}» теперь у ${p.to}`)
        } else if (theme) {
          toast('success', `Тема «${theme.name}» — ваша навсегда. Нажмите «Применить»`)
        } else if (bundle) {
          toast('success', `Набор «${bundle.name}» — теперь ваш навсегда`)
        } else {
          const name = catalog.find((c) => c.id === p.item)?.name ?? 'Предмет'
          toast('success', `${name} — теперь ваш навсегда`)
          wear(p.item, true)
        }
      } else if (r.status === 'canceled') {
        setPaying(null)
        toast('error', 'Оплата отменена')
      } else if (Date.now() - p.since > PAY_WAIT_MS) {
        setPaying(null)
      }
    } catch {
      // Сеть моргнула — спросим ещё раз
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- wear читает свежее состояние сам
  }, [account, catalog, sales, sets, themes, toast, reloadPlus])

  useEffect(() => {
    if (!paying) return
    const t = setInterval(check, PAY_POLL_MS)
    return () => clearInterval(t)
  }, [paying, check])

  if (!account || !isHytpotchi) {
    return (
      <div className="screen">
        <PageHead icon={<IconCrown size={20} />} title="Косметика" subtitle="Шапки, крылья, хвосты и другое — видно всем в игре" />
        <div className="info-box">
          {account?.kind === 'microsoft'
            ? 'Чтобы носить косметику, подключите Hytpotchi к лицензии.'
            : 'Косметика — для аккаунтов Hytpotchi.'}{' '}
          <button className="btn ghost sm" onClick={() => setScreen('accounts')}>
            {account?.kind === 'microsoft' ? 'Подключить' : 'Войти в аккаунт'}
          </button>
        </div>
      </div>
    )
  }

  const owns = current ? has(current) : false
  const wearing = current ? worn.includes(current.id) : false
  /** Что снимется, если надеть выбранное */
  const replaces = current ? catalog.filter((c) => worn.includes(c.id) && clashes(current.id, c.id)) : []

  return (
    <div className="screen">
      <PageHead
        icon={<IconCrown size={20} />}
        title={section==='themes'?'Темы лаунчера':section==='orders'?'Индивидуальные 3D-модели':'Косметика'}
        subtitle={section==='themes'?'Примеряйте темы перед покупкой. С Plus доступны все темы.':section==='orders'?'Опишите идею, получите цену от модельера и подтвердите заказ в HC.':'Видна игрокам Hytpotchi в сборках Fabric и Quilt на 1.16.5, на всех версиях от 1.18.2 до 1.21.4 и на 26.3, а также Forge 1.20.1 — мод лаунчер ставит сам'}
      >
        {section!=='orders'&&<button className="btn ghost" onClick={() => setHistoryOpen(true)}>
          <IconReceipt size={16} /> Мои покупки
        </button>}
      </PageHead>
      {historyOpen && <PurchaseHistory accountId={account.id} catalog={catalog} sales={[...sales, ...sets]} themes={themes} onClose={() => setHistoryOpen(false)} />}

      {wallet.panel}
      {section==='themes'?<>{error&&<p>{error}</p>}{!themes.length&&<p>Нет доступных тем</p>}
          <ThemesShop themes={themes} owned={plus?.active ? [...owned, ...themes.map((t) => t.id)] : owned} busy={busy} paying={paying?.item ?? null} onBuy={(t) => void buy(t)} />
      </>:section==='orders'?<CustomOrders key={account.id} accountId={account.id} purchases={()=>setHistoryOpen(true)}/>:<div className="shop-layout">
        <section className="skin-stage shop-stage">
          <div className="skin-stage-preview">
            <SkinViewer3D wardrobe
              src={profile?.skin ?? null}
              slim={profile?.variant === 'slim'}
              cosmetics={onModel}
              nameTag={account.username}
              height={420}
            />
            {current && !has(current) && <span className="try-on-badge">Примерка: {current.name}</span>}
            <span className="skin3d-hint">Тяните, чтобы повернуть</span>
          </div>
          {/* Быстрый выбор образа: скин + косметика + плащ (Plus; без подписки — один образ) */}
          <Outfits account={account} plus={plus} catalog={catalog} owned={owned} worn={worn} compact onWorn={onOutfit} onOpenAll={() => setScreen('plus')} />

          {current ? (
            <div className="shop-detail">
              <div className="shop-detail-head">
                <h2>{current.name}</h2>
                <span className={`shop-price ${owns ? 'owned' : ''}`}>
                  <Price c={current} owned={owned.includes(current.id)} />
                </span>
              </div>
              {owns ? (
                <button className={`btn ${wearing ? 'ghost' : 'primary'}`} onClick={() => wear(current.id, !wearing)}>
                  {wearing ? 'Снять' : 'Надеть'}
                </button>
              ) : current.plusOnly ? (
                <button className="btn primary" onClick={() => setScreen('plus')}>
                  <IconCrown size={16} /> Только с Plus
                </button>
              ) : paying?.item === current.id ? (
                <div className="shop-paying">
                  <span className="muted small">{!paying.url?'Проверяем покупку…':paying.to ? `Ждём оплату подарка для ${paying.to}…` : 'Ждём оплату в браузере…'}</span>
                  <div className="row">
                    {paying.url&&<button className="btn ghost sm" onClick={() => openExternal(paying.url)}>
                      <IconExternal size={14} /> Открыть оплату ещё раз
                    </button>}
                    <button className="btn ghost sm" onClick={check}>
                      <IconRefresh size={14} /> Проверить
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  className="btn primary"
                  disabled={busy || !shopOpen || paying !== null}
                  onClick={() => buy(current)}
                  title={shopOpen ? 'Оплата монетами HytCoin' : 'Магазин скоро откроется'}
                >
                  <IconCrown size={16} /> {shopOpen ? `Купить за ${current.price} HC` : 'Скоро в продаже'}
                </button>
              )}
              {!owns && current.plusOnly && <span className="muted small">Эксклюзив месяца: его получают подписчики Plus, купить нельзя</span>}
              {!owns && current.saleUntil && <span className="shop-card-until">{leftText(current.saleUntil)}, потом купить будет нельзя</span>}
              {!owns && !current.plusOnly && paying?.item !== current.id && <span className="muted small">Покупка — навсегда, на аккаунт {account.username}</span>}
              {/* Подарок (ROADMAP 15): любому игроку Hytpotchi, оплата как обычно */}
              {shopOpen && current.price > 0 && !current.retired && !current.plusOnly && paying?.item !== current.id &&
                (giftTo === null ? (
                  <button className="btn ghost sm" disabled={busy || paying !== null} onClick={() => setGiftTo('')}>
                    <IconGift size={14} /> Подарить
                  </button>
                ) : (
                  <form
                    className="shop-gift"
                    onSubmit={(e) => {
                      e.preventDefault()
                      void gift(current, giftTo.trim())
                    }}
                  >
                    <label className="field">
                      <span>Ник игрока Hytpotchi</span>
                      <input
                        autoFocus
                        value={giftTo}
                        maxLength={16}
                        spellCheck={false}
                        placeholder="Например, Alex"
                        onChange={(e) => setGiftTo(e.target.value.replace(/\s/g, ''))}
                      />
                    </label>
                    <div className="row">
                      <button
                        type="submit"
                        className="btn primary sm"
                        disabled={busy || paying !== null || !/^[A-Za-z0-9_]{3,16}$/.test(giftTo) || giftTo.toLowerCase() === account.username.toLowerCase()}
                      >
                        <IconGift size={14} /> Подарить за {current.price} HC
                      </button>
                      <button type="button" className="btn ghost sm" onClick={() => setGiftTo(null)}>
                        Отмена
                      </button>
                    </div>
                    <span className="muted small">
                      {giftTo.toLowerCase() === account.username.toLowerCase() && giftTo
                        ? 'Себе — просто купите предмет'
                        : 'Предмет получит этот игрок после оплаты, ему придёт уведомление'}
                    </span>
                  </form>
                ))}
              {!wearing && replaces.length > 0 && (
                <span className="muted small">Вместо: {replaces.map((c) => c.name).join(', ')} — на одном месте</span>
              )}
            </div>
          ) : (
            <p className="muted small">Выберите предмет, чтобы примерить</p>
          )}
        </section>

        <section className="shop-catalog">
          <div className="hc-search">
            <label><Search size={16}/><input aria-label="Поиск косметики" type="search" value={query} onChange={e=>search(e.target.value)} placeholder="Найти предмет"/><small>{shown.length}</small></label>
            <label><SlidersHorizontal size={15}/><select aria-label="Порядок товаров" value={sort} onChange={e=>sortBy(e.target.value)}>
              <option value="default">По умолчанию</option><option value="asc">Сначала дешевле</option><option value="desc">Сначала дороже</option><option value="name">По названию</option>
            </select></label>
          </div>
          <div className="chips" role="tablist" aria-label="Фильтр">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                role="tab"
                aria-selected={filter === f.id}
                className={`chip ${filter === f.id ? 'on' : ''}`}
                onClick={() => setFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
          <PlusBanner plus={plus} price={plus?.price ?? plusPrice} onOpen={() => setScreen('plus')} />
          {sales.map((sale) => {
            // Предмет месяца Plus в набор не входит; цены — из catalog: у подписчика там бо́льшая из скидок (как на сервере)
            const left = sale.items.filter((id) => !owned.includes(id) && !catalog.find((c) => c.id === id)?.plusOnly)
            const sum = left.reduce((acc, id) => acc + (catalog.find((c) => c.id === id)?.price ?? 0), 0)
            const waiting = paying?.item === sale.bundle
            return (
              <div key={sale.id} className="sale-banner">
                <div>
                  <strong>
                    {sale.name} · −{sale.discount}%
                  </strong>
                  <span className="muted small">
                    до {new Date(sale.until - 1).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })} ·{' '}
                    {sale.items.map((id) => catalog.find((c) => c.id === id)?.name ?? id).join(', ')}
                  </span>
                </div>
                <span className="spacer" />
                {left.length === 0 ? (
                  <span className="muted small">Всё куплено</span>
                ) : waiting ? (
                  <span className="muted small">Ждём оплату…</span>
                ) : (
                  <button className="btn primary sm" disabled={busy || !shopOpen || paying !== null} onClick={() => buyBundle(sale,sum)}>
                    Набор ({left.length}) за {sum} HC
                  </button>
                )}
              </div>
            )
          })}
          {sets.map((set) => {
            // Как на сервере (bundleFor): скидка набора действует, пока покупают два предмета и больше
            const left = set.items.map((id) => catalog.find((c) => c.id === id)).filter((c) => !!c && !owned.includes(c.id) && !c.plusOnly && !c.retired) as CosmeticDef[]
            if (left.length < 2) return null
            const single = left.reduce((acc, c) => acc + c.price, 0)
            const sum = left.reduce((acc, c) => acc + Math.min(c.price, Math.max(1, Math.round(((c.basePrice ?? c.price) * (100 - set.discount)) / 100))), 0)
            return (
              <div key={set.id} className="sale-banner">
                <div>
                  <strong>Набор «{set.name}»</strong>
                  <span className="muted small">{left.map((c) => c.name).join(', ')}</span>
                </div>
                <span className="spacer" />
                {paying?.item === set.bundle ? (
                  <span className="muted small">Ждём оплату…</span>
                ) : (
                  <button className="btn primary sm" disabled={busy || !shopOpen || paying !== null} onClick={() => buyBundle(set,sum)}>
                    Купить за {sum} HC {sum < single && <s className="old-price">{single}</s>}
                  </button>
                )}
              </div>
            )
          })}
          {error && <div className="shared-status error">{error}</div>}
          {!error && shown.length === 0 && (
            <p className="muted small">{query?'Ничего не найдено. Измените запрос или категорию.':filter === 'mine' ? 'Тут появится купленное и надетое' : 'Пусто'}</p>
          )}
          <div className="shop-grid">
            {shown.map((c) => {
              const on = worn.includes(c.id)
              return (
                <button
                  key={c.id}
                  className={`shop-card ${selected === c.id ? 'selected' : ''} ${on ? 'on' : ''}`}
                  aria-pressed={selected === c.id}
                  onClick={() => setSelected(selected === c.id ? null : c.id)}
                  onDoubleClick={() => has(c) && wear(c.id, !on)}
                >
                  <CosmeticThumb item={c} colors={swatch(c)} />
                  <span className="shop-card-name">{c.name}</span>
                  <span className={`shop-card-price ${has(c) ? 'owned' : ''}`}>
                    {!has(c)&&!c.plusOnly&&c.price>0&&<Coin/>}<Price c={c} owned={owned.includes(c.id)} />
                  </span>
                  {c.saleUntil && !has(c) && <span className="shop-card-until">{leftText(c.saleUntil)}</span>}
                  {on && (
                    <span className="shop-worn" title="Надето">
                      <IconCheck size={14} />
                    </span>
                  )}
                </button>
              )
            })}
          </div>

        </section>
      </div>}
    </div>
  )
}

const STATUS: Record<Purchase['status'], [string, string]> = {
  succeeded: ['ok', 'Оплачено'],
  pending: ['wait', 'Ждёт оплаты'],
  canceled: ['off', 'Отменено'],
  refunding: ['ok', 'Оплачено'],
  refunded: ['off', 'Деньги возвращены'],
}

/** «Мои покупки» (ROADMAP 14): что, когда, за сколько, статус; подарки — кому и от кого */
function PurchaseHistory({
  accountId,
  catalog,
  sales,
  themes,
  onClose,
}: {
  accountId: string
  catalog: CosmeticDef[]
  sales: CosmeticSet[]
  themes: ThemeCard[]
  onClose: () => void
}) {
  const [rows, setRows] = useState<Purchase[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(() => {
    setError(null)
    api
      .shopMine(accountId)
      .then((r) => setRows(r.payments))
      .catch((e) => setError((e as Error).message))
  }, [accountId])
  useEffect(load, [load])

  const name = (p: Purchase) => {
    if(p.item==='coins')return 'Пополнение кошелька HytCoin'
    if (p.item === PLUS_ITEM) return 'Hytpotchi Plus · 30 дней'
    const bundle = sales.find((s) => s.bundle === p.item)
    if (bundle) return `Набор «${bundle.name}»`
    if (p.item.startsWith('bundle_')) return `Набор: ${p.items.map((id) => catalog.find((c) => c.id === id)?.name ?? id).join(', ')}`
    const theme = themes.find((t) => t.id === p.item)
    if (theme) return `Тема «${theme.name}»`
    return catalog.find((c) => c.id === p.item)?.name ?? (p.item.startsWith('theme_') ? 'Тема лаунчера' : p.item)
  }
  const when = (iso: string) =>
    new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })

  return (
    <Modal
      title="Мои покупки"
      subtitle="Что куплено и подарено, когда и за сколько"
      onClose={onClose}
      width={560}
      footer={
        <button className="btn primary" onClick={onClose}>
          Закрыть
        </button>
      }
    >
      {error ? (
        <div className="shared-status error">
          {error}{' '}
          <button className="btn ghost sm" onClick={load}>
            <IconRefresh size={14} /> Ещё раз
          </button>
        </div>
      ) : rows === null ? (
        <div className="row">
          <span className="spinner xs" /> <span className="muted small">Загружаем…</span>
        </div>
      ) : rows.length === 0 ? (
        <p className="muted">Покупок пока нет.</p>
      ) : (
        <ul className="purchases">
          {rows.map((p) => {
            const [cls, label] = STATUS[p.status] ?? ['off', p.status]
            return (
              <li key={p.id}>
                <div className="purchase-main">
                  <strong>
                    {(p.to || p.from) && <IconGift size={14} />} {name(p)}
                  </strong>
                  <span className="muted small">
                    {when(p.created)}
                    {!p.from && ` · ${p.sum} ${p.coins?'HC':'₽'}`}
                    {p.to && ` · подарок для ${p.to}`}
                    {p.from && ` · подарок от ${p.from}`}
                  </span>
                  {p.to && p.gift === 'payer' && <span className="muted small">У {p.to} он уже был — предмет достался вам</span>}
                  {p.to && p.gift === 'none' && <span className="muted small">Был у обоих — напишите админу, деньги вернём</span>}
                </div>
                <span className={`purchase-status ${cls}`}>{p.from ? 'Получено' : label}</span>
              </li>
            )
          })}
        </ul>
      )}
      <p className="muted small">Оплатили, а предмета нет? Подождите 5 минут — сервер перепроверит оплату сам. Не появился — напишите админу и укажите время покупки.</p>
    </Modal>
  )
}

/** «Осталось 3 дня» у предмета, который продаётся на время */
function leftText(until: number): string {
  const hours = Math.max(0, Math.ceil((until - Date.now()) / 3600_000))
  if (hours <= 24) return hours <= 1 ? 'Остался последний час' : `Осталось ${hours} ${plural(hours, 'час', 'часа', 'часов')}`
  const days = Math.ceil(hours / 24)
  return `${plural(days, 'Остался', 'Осталось', 'Осталось')} ${days} ${plural(days, 'день', 'дня', 'дней')}`
}

/** Цена: бесплатно / куплено / со скидкой (старая зачёркнута) / обычная */
function Price({ c, owned }: { c: CosmeticDef; owned: boolean }) {
  if (c.price === 0) return <>Бесплатно</>
  if (owned) return <>Куплено</>
  if (c.plusOnly) return <>Plus</>
  if (c.basePrice && c.basePrice > c.price) {
    return (
      <>
        <s className="old-price">{c.basePrice}</s> {c.price} HC
      </>
    )
  }
  return <>{c.price} HC</>
}
