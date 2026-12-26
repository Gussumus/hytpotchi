import { useWallet } from '../components/Wallet'
import { useCallback, useEffect, useRef, useState } from 'react'
import { activeAccount, useStore } from '../store'
import { api, openExternal } from '../lib/ipc'
import type { CosmeticDef, PlusView } from '../lib/types'
import type { WearResult } from '../lib/outfits'
import { PageHead } from '../components/PageHead'
import { IconExternal, IconRefresh, IconStar } from '../components/Icons'
import { dropPlusTheme, PLUS_ITEM, PlusBody } from '../components/PlusPanel'
import { loadPaying, PAY_POLL_MS, PAY_WAIT_MS, savePaying, type Paying } from './Cosmetics'

/** Вкладка «Plus» (ROADMAP 26): подписка, подарки, плащ, голосование, профиль, образы */
export function Plus() {
  const account = useStore(activeAccount)
  const wallet = useWallet(account?.id)
  const toast = useStore((s) => s.toast)
  const setScreen = useStore((s) => s.setScreen)
  const isHytpotchi = account?.kind === 'hytpotchi' || account?.kind === 'offline' || !!account?.hytpotchi
  const accountId = account && isHytpotchi ? account.id : null

  const [plus, setPlus] = useState<PlusView | null>(null)
  const [catalog, setCatalog] = useState<CosmeticDef[]>([])
  const [owned, setOwned] = useState<string[]>([])
  const [worn, setWorn] = useState<string[]>([])
  const [shopOpen, setShopOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [paying, setPayingState] = useState<Paying | null>(null)
  const setPaying = (p: Paying | null) => {
    setPayingState(p)
    if (accountId) savePaying(accountId, p)
  }

  const reload = useCallback(async () => {
    if (!accountId) return
    const [p, state] = await Promise.all([api.referral<PlusView>(accountId, 'plus/me'), api.cosmeticsGet(accountId)])
    setPlus(p)
    setOwned(state.owned ?? [])
    setWorn(state.items)
    dropPlusTheme(p, state.owned ?? [])
  }, [accountId])

  useEffect(() => {
    setPlus(null)
    setError(null)
    setPayingState(accountId ? loadPaying(accountId) : null)
    if (!accountId) return
    let alive = true
    api
      .cosmeticsCatalog()
      .then((c) => {
        if (!alive) return
        setCatalog(c.items)
        setShopOpen(!!c.shop)
      })
      .catch(() => {})
    reload().catch((e) => alive && setError((e as Error).message))
    return () => {
      alive = false
    }
  }, [accountId, reload])

  async function pay(to?: string) {
    if (!accountId) return
    setBusy(true)
    try {
      const paymentId=await wallet.buy(PLUS_ITEM,'Hytpotchi Plus · 30 дней',plus?.price??0,to)
      if(!paymentId)return
      const url=''
      setPaying({ id: paymentId, item: PLUS_ITEM, url, since: Date.now(), ...(to ? { to } : {}) })
      toast('info', 'Проверяем выдачу покупки…')
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  // Ждём оплату Plus (платёж за косметику ждёт экран «Косметика»)
  const payingRef = useRef(paying)
  payingRef.current = paying
  const check = useCallback(async () => {
    const p = payingRef.current
    if (!p || p.item !== PLUS_ITEM || !accountId) return
    try {
      const r = await api.shopPayment(accountId, p.id)
      if (r.status === 'succeeded') {
        setPaying(null)
        toast('success', p.to ? `Подарок отправлен: ${p.to} получил Plus на 30 дней` : 'Hytpotchi Plus продлён на 30 дней — спасибо! ⭐')
        await reload().catch(() => {})
      } else if (r.status === 'canceled') {
        setPaying(null)
        toast('error', 'Оплата отменена')
      } else if (Date.now() - p.since > PAY_WAIT_MS) {
        setPaying(null)
      }
    } catch {
      // Сеть моргнула — спросим ещё раз
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setPaying пишет в хранилище этого аккаунта
  }, [accountId, reload, toast])

  useEffect(() => {
    if (paying?.item !== PLUS_ITEM) return
    const t = setInterval(check, PAY_POLL_MS)
    return () => clearInterval(t)
  }, [paying, check])

  /** Надели образ: косметика — из ответа сервера; скин сменился — обновить аватар; плащ — статус Plus */
  function onWorn(r: WearResult) {
    setWorn(r.worn)
    if (r.skinChanged) void useStore.getState().refreshAccounts()
    void reload().catch(() => {})
  }

  const head = <PageHead icon={<IconStar size={20} />} title="Hytpotchi Plus" subtitle="Подписка на 30 дней: эксклюзив месяца, скидка, все темы, золотой ник и плащ" />

  if (!account || !isHytpotchi) {
    return (
      <div className="screen">
        {head}
        <div className="info-box">
          {account?.kind === 'microsoft' ? 'Plus — для аккаунтов Hytpotchi. Подключите Hytpotchi к лицензии.' : 'Plus — для аккаунтов Hytpotchi.'}{' '}
          <button className="btn ghost sm" onClick={() => setScreen('accounts')}>
            {account?.kind === 'microsoft' ? 'Подключить' : 'Войти в аккаунт'}
          </button>
        </div>
      </div>
    )
  }

  const waitingPlus = paying?.item === PLUS_ITEM
  return (
    <div className="screen plus-screen">
      {wallet.panel}
      {head}
      {error ? (
        <div className="shared-status error">
          {error}{' '}
          <button className="btn ghost sm" onClick={() => reload().then(() => setError(null), (e) => setError((e as Error).message))}>
            <IconRefresh size={14} /> Ещё раз
          </button>
        </div>
      ) : !plus ? (
        <div className="row">
          <span className="spinner xs" /> <span className="muted small">Загружаем…</span>
        </div>
      ) : (
        <>
          {waitingPlus && (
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
          )}
          <PlusBody
            account={account}
            plus={plus}
            catalog={catalog}
            owned={owned}
            worn={worn}
            busy={busy || (paying !== null && !waitingPlus)}
            shopOpen={shopOpen}
            paying={waitingPlus}
            onReload={reload}
            onBuy={() => void pay()}
            onGift={(to) => void pay(to)}
            onWorn={onWorn}
          />
        </>
      )}
    </div>
  )
}
