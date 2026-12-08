import { useEffect, useState } from 'react'
import { activeAccount, useStore } from '../store'
import { api } from '../lib/ipc'
import type { GiftNotice } from '../lib/types'
import { Modal } from './Modal'
import { IconGift } from './Icons'

/** Как часто спрашивать сервер о новых подарках, пока лаунчер открыт */
const CHECK_MS = 30 * 60_000

/** «Вам подарок!» (ROADMAP 15): кто и что подарил — один раз, при запуске и потом раз в 10 минут */
export function GiftNotices() {
  const account = useStore(activeAccount)
  const setScreen = useStore((s) => s.setScreen)
  const isHytpotchi = account?.kind === 'hytpotchi' || account?.kind === 'offline' || !!account?.hytpotchi
  const accountId = account && isHytpotchi ? account.id : null
  const [gifts, setGifts] = useState<GiftNotice[]>([])
  const [names, setNames] = useState<Record<string, string>>({})

  useEffect(() => {
    setGifts([])
    if (!accountId) return
    let alive = true
    const check = async () => {
      try {
        const r = await api.shopGifts(accountId)
        const list = r.gifts ?? []
        if (!alive || !list.length) return
        const cat = await api.cosmeticsCatalog().catch(() => ({ items: [] as { id: string; name: string }[] }))
        if (!alive) return
        setNames(Object.fromEntries(cat.items.map((c) => [c.id, c.name])))
        setGifts(list)
      } catch {
        // Сервер недоступен — спросим в следующий раз
      }
    }
    void check()
    const t = setInterval(check, CHECK_MS)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [accountId])

  if (!accountId || !gifts.length) return null
  const close = (open: boolean) => {
    setGifts([])
    void api.shopGifts(accountId, true).catch(() => {})
    if (open) setScreen('cosmetics')
  }
  return (
    <Modal
      title={gifts.length === 1 ? 'Вам подарок!' : `Вам ${gifts.length} подарка!`}
      subtitle="Подарки уже ваши навсегда — наденьте их в «Косметике»"
      onClose={() => close(false)}
      width={460}
      footer={
        <>
          <button className="btn ghost" onClick={() => close(false)}>
            Позже
          </button>
          <button className="btn primary" onClick={() => close(true)}>
            <IconGift size={16} /> Открыть «Косметику»
          </button>
        </>
      }
    >
      <ul className="whatsnew">
        {gifts.map((g) => (
          <li key={g.id}>
            🎁 <strong>{g.from}</strong> подарил(а) вам «{names[g.item] ?? g.item}»
          </li>
        ))}
      </ul>
    </Modal>
  )
}
