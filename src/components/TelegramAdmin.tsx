import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api, openExternal } from '../lib/ipc'
import { Empty, Failed, Loading, PanelHead } from './AdminUi'
import { IconAlert, IconCheck, IconExternal, IconSend, IconX } from './Icons'

interface Status {
  ready: boolean
  linked: { id: number; name: string } | null
}

interface Digest {
  enabled: boolean
  time: string
  last: string | null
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
          hint="Привяжите Telegram, чтобы открыть рабочие разделы с телефона. Бот покажет те же вкладки, которые доступны вашим ролям в лаунчере."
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

      {owner && status?.ready && <DigestSettings accountId={accountId} />}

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

/**
 * Сводка дня (ROADMAP 48, только владелец): раз в день бот присылает в чат оповещений новых игроков,
 * продажи, новые обращения и вылеты за сегодня. Включить, выключить и время отправки по Москве.
 */
function DigestSettings({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const [digest, setDigest] = useState<Digest | null>(null)
  const [time, setTime] = useState('23:00')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api
      .adminCall<Digest>(accountId, 'server/digest')
      .then((d) => {
        setDigest(d)
        setTime(d.time)
      })
      .catch(() => setDigest(null)) // Сервер старый — раздел просто не показываем
  }, [accountId])

  async function save(next: { enabled: boolean; time: string }) {
    setBusy(true)
    try {
      const d = await api.adminCall<Digest>(accountId, 'server/digest/save', next)
      setDigest(d)
      setTime(d.time)
      toast('success', d.enabled ? `Сводка будет приходить в ${d.time} по Москве` : 'Сводка дня выключена')
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (!digest) return null
  return (
    <section className="settings-block">
      <PanelHead
        icon={<IconSend size={18} />}
        title="Сводка дня"
        hint="Раз в день бот пришлёт вам в Telegram: новых игроков, продажи, новые обращения в поддержку и вылеты — за сегодня, с полуночи по Москве. Поэтому время лучше ставить ближе к концу дня."
      />
      <div className="setting-row">
        <div>
          <h3>Присылать сводку</h3>
          <p className="muted small">Придёт в чат, куда бот шлёт оповещения владельцу.</p>
        </div>
        <label className="switch">
          <input type="checkbox" checked={digest.enabled} disabled={busy} onChange={(e) => void save({ enabled: e.target.checked, time: digest.time })} />
          <span />
        </label>
      </div>
      {digest.enabled && (
        <div className="setting-row">
          <div>
            <h3>Время отправки (по Москве)</h3>
            <p className="muted small">Шаг — 5 минут.</p>
          </div>
          <div className="admin-item-actions">
            <input type="time" step={300} value={time} disabled={busy} onChange={(e) => setTime(e.target.value)} />
            <button className="btn primary sm" disabled={busy || time === digest.time} onClick={() => void save({ enabled: true, time })}>
              {busy ? <span className="spinner xs dark" /> : <IconCheck size={14} />} Сохранить
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
