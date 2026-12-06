import { useEffect, useState } from 'react'
import { useStore, activeAccount } from '../store'
import { api } from '../lib/ipc'
import { referralEntered } from '../lib/referral'
import type { ReferralView } from '../lib/types'
import { IconCheck, IconCopy, IconGift } from './Icons'

const date = (ms: number) => new Date(ms).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })

/**
 * «Аккаунты» → «Пригласи друга» (ROADMAP 22): свой код, кого пригласил, ввод кода друга.
 * Скрыт, пока админ не выбрал награду (enabled: false) или сервер старый.
 */
export function Referral() {
  const account = useStore(activeAccount)
  const toast = useStore((s) => s.toast)
  const setScreen = useStore((s) => s.setScreen)
  const [view, setView] = useState<ReferralView | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const hyt = account && (account.kind === 'hytpotchi' || !!account.hytpotchi) ? account : null

  useEffect(() => {
    setView(null)
    if (!hyt) return
    let alive = true
    api
      .referral(hyt.id, 'me')
      .then((v) => alive && setView(v))
      .catch(() => {
        /* сервер недоступен или старый — раздел не показываем */
      })
    return () => {
      alive = false
    }
  }, [hyt?.id]) // eslint-disable-line react-hooks/exhaustive-deps -- аккаунт меняется по id

  if (!hyt || !view?.enabled || !view.code || !view.rewards.friend) return null
  const { rewards, forThree } = view
  const myCode = view.code

  async function copy() {
    try {
      await navigator.clipboard.writeText(myCode)
      toast('success', 'Код скопирован — отправьте его другу')
    } catch {
      toast('error', 'Не получилось скопировать — выделите код вручную')
    }
  }

  async function enter() {
    if (!hyt) return
    setBusy(true)
    try {
      const v = await api.referral(hyt.id, 'enter', { code })
      referralEntered(hyt.id)
      setView(v)
      setCode('')
      toast('success', `Готово! ${v.inviter} теперь ваш друг. Запустите игру — и награда придёт вам обоим`)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-block referral">
      <div className="settings-title">
        <IconGift size={18} />
        <h2>Пригласи друга</h2>
      </div>
      <p className="muted">
        Отправьте другу свой код. Когда он зарегистрируется в Hytpotchi, введёт код здесь и первый раз запустит игру, вы оба
        получите «{rewards.friend?.name}».
        {rewards.three && ` За ${forThree} друзей — ещё «${rewards.three.name}».`}
      </p>

      <div className="referral-code">
        <code aria-label="Ваш код приглашения">{myCode}</code>
        <button className="btn" onClick={() => void copy()}>
          <IconCopy size={15} /> Скопировать
        </button>
      </div>

      {rewards.three && (
        <div>
          <div className="referral-progress">
            <span>
              Друзей начали играть: <strong>{Math.min(view.done, forThree)}</strong> из {forThree}
            </span>
            {view.done >= forThree && (
              <button className="btn ghost sm" onClick={() => setScreen('cosmetics')}>
                «{rewards.three.name}» — ваша
              </button>
            )}
          </div>
          <div className="bar" aria-hidden="true">
            <div style={{ width: `${(Math.min(view.done, forThree) / forThree) * 100}%` }} />
          </div>
        </div>
      )}

      {view.invited.length > 0 && (
        <ul className="referral-list">
          {view.invited.map((i) => (
            <li key={i.nick}>
              <strong>{i.nick}</strong>
              {i.done ? (
                <span className="tag strong">
                  <IconCheck size={12} /> играет, награда получена
                </span>
              ) : i.blocked ? (
                <span className="muted small" title="С этого компьютера уже играли в Hytpotchi с другого аккаунта">
                  без награды: компьютер уже был в Hytpotchi
                </span>
              ) : (
                <span className="muted small">ввёл код {date(i.at)}, ждём первого запуска игры</span>
              )}
            </li>
          ))}
        </ul>
      )}

      {view.inviter ? (
        <p className="muted small">
          Вас пригласил(а) <strong>{view.inviter}</strong>.{' '}
          {view.mine === 'waiting' && 'Запустите любую сборку — и награда придёт вам обоим.'}
          {view.mine === 'done' && 'Награда уже в «Косметике».'}
          {view.mine === 'blocked' && 'Награды нет: с этого компьютера уже играли с другого аккаунта.'}
        </p>
      ) : (
        view.canEnter && (
          <div className="field">
            <span>Есть код от друга? Его можно ввести до {date(view.enterUntil)}</span>
            <div className="inline-form">
              <input
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                onKeyDown={(e) => e.key === 'Enter' && code.trim() && void enter()}
                placeholder="Например, K7M2QX"
                maxLength={12}
                aria-label="Код друга"
              />
              <button className="btn primary" disabled={busy || code.replace(/[\s-]/g, '').length !== 6} onClick={() => void enter()}>
                Ввести
              </button>
            </div>
          </div>
        )
      )}
    </section>
  )
}

interface PromoView {
  canEnter: boolean
  enterUntil: number
  blogger: string | null
}

/**
 * «Аккаунты» → «Код блогера» (ROADMAP 31): новый игрок вводит код блогера, от которого узнал о Hytpotchi.
 * Блогер получает процент с покупок этого игрока. Видно только новым аккаунтам и тем, кто уже ввёл код.
 */
export function PromoCode() {
  const account = useStore(activeAccount)
  const toast = useStore((s) => s.toast)
  const [view, setView] = useState<PromoView | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const hyt = account && (account.kind === 'hytpotchi' || !!account.hytpotchi) ? account : null

  useEffect(() => {
    setView(null)
    if (!hyt) return
    let alive = true
    api
      .referral<PromoView>(hyt.id, 'promo/me')
      .then((v) => alive && setView(v))
      .catch(() => {
        /* сервер недоступен или старый — раздел не показываем */
      })
    return () => {
      alive = false
    }
  }, [hyt?.id]) // eslint-disable-line react-hooks/exhaustive-deps -- аккаунт меняется по id

  if (!hyt || !view || (!view.canEnter && !view.blogger)) return null

  async function enter() {
    if (!hyt) return
    setBusy(true)
    try {
      const v = await api.referral<PromoView>(hyt.id, 'promo/enter', { code })
      setView(v)
      setCode('')
      toast('success', `Спасибо! Теперь ${v.blogger} знает, что вы пришли от него`)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-block referral">
      <div className="settings-title">
        <span aria-hidden="true">📺</span>
        <h2>Код блогера</h2>
      </div>
      {view.blogger ? (
        <p className="muted small">
          Вы пришли от блогера <strong>{view.blogger}</strong> — спасибо, что поддерживаете его.
        </p>
      ) : (
        <div className="field">
          <span>Узнали о Hytpotchi у блогера? Введите его код до {date(view.enterUntil)} — так вы поддержите его.</span>
          <div className="inline-form">
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              onKeyDown={(e) => e.key === 'Enter' && code.trim().length >= 3 && void enter()}
              placeholder="Например, STREAMER"
              maxLength={20}
              aria-label="Код блогера"
            />
            <button className="btn primary" disabled={busy || code.replace(/[\s-]/g, '').length < 3} onClick={() => void enter()}>
              Ввести
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
