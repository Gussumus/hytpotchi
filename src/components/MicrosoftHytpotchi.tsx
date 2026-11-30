import { useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import type { Account } from '../lib/types'

/**
 * Hytpotchi у лицензии Microsoft: друзья, косметика и поддержка работают от аккаунта Hytpotchi.
 * Не подключён — подключить автоматически (ник из игры) или привязать к своему аккаунту Hytpotchi.
 */
export function MicrosoftHytpotchi({ account }: { account: Account }) {
  const refresh = useStore((s) => s.refreshAccounts)
  const checkAdmin = useStore((s) => s.checkAdmin)
  const toast = useStore((s) => s.toast)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [linking, setLinking] = useState(false)
  const [nick, setNick] = useState('')
  const [password, setPassword] = useState('')
  const [confirmUnlink, setConfirmUnlink] = useState(false)

  async function run(fn: () => Promise<Account>, done: (a: Account) => string) {
    setBusy(true)
    setError(null)
    try {
      const a = await fn()
      await refresh()
      await checkAdmin()
      toast('success', done(a))
      setLinking(false)
      setPassword('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (account.hytpotchi) {
    return (
      <div className="ms-hyt linked">
        <span className="small muted">Друзья, косметика и «Написать админу» работают от аккаунта Hytpotchi {account.hytpotchi}.</span>
        {confirmUnlink ? (
          <>
            <button
              className="btn danger sm"
              disabled={busy}
              onClick={() =>
                run(
                  () => api.hytMsUnlink(account.id),
                  () => 'Hytpotchi отключён от лицензии на этом компьютере',
                ).then(() => setConfirmUnlink(false))
              }
            >
              Отключить
            </button>
            <button className="btn ghost sm" onClick={() => setConfirmUnlink(false)}>
              Нет
            </button>
          </>
        ) : (
          <button className="btn ghost sm" onClick={() => setConfirmUnlink(true)}>
            Отключить
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="ms-hyt">
      <div className="ms-hyt-head">
        <div>
          <strong className="small">Hytpotchi не подключён</strong>
          <span className="small muted">Подключите, чтобы были друзья, косметика и связь с админом.</span>
        </div>
        <button
          className="btn primary sm"
          disabled={busy}
          onClick={() => run(() => api.hytMsConnect(account.id), (a) => `Hytpotchi подключён: ${a.hytpotchi}`)}
        >
          {busy && !linking ? <span className="spinner xs dark" /> : `Подключить как ${account.username}`}
        </button>
        <button className="btn ghost sm" disabled={busy} onClick={() => setLinking(!linking)}>
          У меня уже есть аккаунт
        </button>
      </div>
      {error && (
        <div className="ms-hyt-error small">
          {error}
          {/занят/i.test(error) && (
            <span className="muted"> Кнопка «Написать админу» — справа внизу, она работает и без аккаунта Hytpotchi.</span>
          )}
        </div>
      )}
      {linking && (
        <form
          className="inline-form password-form"
          onSubmit={(e) => {
            e.preventDefault()
            run(() => api.hytMsLink(account.id, nick.trim(), password), (a) => `Лицензия привязана к аккаунту ${a.hytpotchi}`)
          }}
        >
          <input value={nick} onChange={(e) => setNick(e.target.value)} placeholder="Ник в Hytpotchi" autoComplete="username" />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Пароль"
            autoComplete="current-password"
          />
          <button className="btn primary sm" disabled={busy || nick.trim().length < 3 || !password}>
            {busy ? <span className="spinner xs dark" /> : 'Привязать'}
          </button>
        </form>
      )}
    </div>
  )
}
