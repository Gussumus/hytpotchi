import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api, openExternal } from '../lib/ipc'
import { Empty, Failed, Loading, PanelHead } from './AdminUi'
import { IconAlert, IconCheck, IconExternal, IconSend, IconX } from './Icons'

interface Status {
  ready: boolean
  linked: { id: number; name: string } | null
}

/**
 * «Админ» → «Telegram»: привязать свой Telegram к аккаунту, чтобы отвечать игрокам и одобрять модели
 * с телефона (мини-приложение бота) и получать уведомления о новых обращениях.
 * Владельцу — ещё кнопка «Включить админку в боте» (вебхук и кнопка меню).
 */
export function TelegramAdmin({ accountId, owner }: { accountId: string; owner: boolean }) {
  const toast = useStore((s) => s.toast)
  const [status, setStatus] = useState<Status | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [code, setCode] = useState<{ code: string; link: string; until: number } | null>(null)
  const [now, setNow] = useState(() => Date.now())

  async function load() {
    try {
      setStatus(await api.adminCall<Status>(accountId, 'telegram'))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- один раз при открытии
  }, [accountId])

  // Ждём, пока привяжут: раз в 3 секунды, пока код действует
  useEffect(() => {
    if (!code) return
    const t = setInterval(() => {
      setNow(Date.now())
      // Код устарел — снова кнопка «Привязать»
      if (Date.now() > code.until) {
        setCode(null)
        return
      }
      void api
        .adminCall<Status>(accountId, 'telegram')
        .then((s) => {
          if (s.linked) {
            setStatus(s)
            setCode(null)
            toast('success', `Telegram ${s.linked.name} привязан`)
          }
        })
        .catch(() => {})
    }, 3000)
    return () => clearInterval(t)
  }, [code, accountId, toast])

  async function act<T>(id: string, action: string, then: (r: T) => void) {
    setBusy(id)
    try {
      then(await api.adminCall<T>(accountId, action, {}))
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const left = code ? Math.max(1, Math.ceil((code.until - now) / 60_000)) : 0

  return (
    <>
      <section className="settings-block">
        <PanelHead
          icon={<IconSend size={18} />}
          title="Админка в Telegram"
          hint="Отвечайте игрокам, закрывайте обращения и одобряйте 3D-модели прямо с телефона — в боте Hytpotchi. Туда же приходят уведомления о новых обращениях."
        />
        {!status ? (
          error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
        ) : !status.ready ? (
          <Empty icon={<IconAlert size={20} />} title="Бот не подключён" text="Владельцу нужно добавить ключ бота на сервере (секрет TELEGRAM_TOKEN)." />
        ) : status.linked ? (
          <div className="admin-list">
            <div className="admin-item">
              <div className="admin-item-main">
                <strong>Привязан: {status.linked.name}</strong>
                <div className="muted small">Откройте бота Hytpotchi в Telegram и нажмите «Админка» внизу слева.</div>
              </div>
              <IconCheck size={16} />
              <div className="admin-item-actions">
                <button
                  className="btn ghost sm"
                  disabled={busy !== null}
                  onClick={() => void act<Status>('unlink', 'telegram/unlink', () => setStatus({ ...status, linked: null }))}
                >
                  <IconX size={14} /> Отвязать
                </button>
              </div>
            </div>
          </div>
        ) : code ? (
          <div className="admin-list">
            <div className="admin-item">
              <div className="admin-item-main">
                <strong>Откройте ссылку и нажмите «Запустить» в боте</strong>
                <div className="muted small">
                  Или отправьте боту: <code>/start {code.code}</code> · код действует ещё {left} мин.
                </div>
              </div>
              <div className="admin-item-actions">
                <button className="btn primary sm" onClick={() => void openExternal(code.link)}>
                  <IconExternal size={14} /> Открыть Telegram
                </button>
              </div>
            </div>
          </div>
        ) : (
          <button
            className="btn primary"
            disabled={busy !== null}
            onClick={() =>
              void act<{ code: string; link: string; ttl: number }>('code', 'telegram/code', (r) => {
                setNow(Date.now())
                setCode({ code: r.code, link: r.link, until: Date.now() + r.ttl })
                void openExternal(r.link)
              })
            }
          >
            {busy === 'code' ? <span className="spinner xs dark" /> : <IconSend size={15} />} Привязать Telegram
          </button>
        )}
      </section>

      {owner && status?.ready && (
        <section className="settings-block">
          <PanelHead
            icon={<IconSend size={18} />}
            title="Бот (для владельца)"
            hint="Один раз после выкладки сервера: бот начнёт принимать команды и получит кнопку «Админка». Повторное нажатие ничего не ломает."
          >
            <button
              className="btn ghost sm"
              disabled={busy !== null}
              onClick={() => void act<{ bot: string }>('setup', 'server/telegram', (r) => toast('success', `Админка включена в боте @${r.bot}`))}
            >
              {busy === 'setup' ? <span className="spinner xs" /> : <IconCheck size={14} />} Включить админку в боте
            </button>
          </PanelHead>
        </section>
      )}
    </>
  )
}
