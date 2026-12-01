import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api, openExternal } from '../lib/ipc'
import { Empty, Failed, Loading, PanelHead, RefreshButton } from './AdminUi'
import { IconAlert, IconArchive, IconCheck, IconDownload, IconSend, IconServer } from './Icons'

interface Snapshot {
  date: string
  at: number
  kv: number
  hub: number
  blobs: number
  newBlobs: number
  parts: number
  bytes: number
}

interface ServerInfo {
  backupReady: boolean
  backups: Snapshot[]
  telegram: boolean
  monitor: { beatAt: number | null; relayOk: boolean | null; vpsDown: boolean; chat: string | null }
}

const when = (ms: number) => new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} КБ` : `${(n / 1024 / 1024).toFixed(1)} МБ`)
const ago = (ms: number) => {
  const m = Math.round((Date.now() - ms) / 60_000)
  return m < 1 ? 'только что' : m < 60 ? `${m} мин назад` : `${Math.round(m / 60)} ч назад`
}

/**
 * «Админ» → «Сервер» (только владельцу): ежедневные копии данных и оповещения в Telegram о том,
 * что сервер или релей на VPS перестали отвечать
 */
export function ServerAdmin({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const [data, setData] = useState<ServerInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  async function load() {
    setBusy('load')
    try {
      setData(await api.adminCall<ServerInfo>(accountId, 'server'))
      setError(null)
    } catch (e) {
      if (data) toast('error', (e as Error).message)
      else setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- один раз при открытии
  }, [accountId])

  async function act<T>(id: string, action: string, body: Record<string, unknown>, then: (r: T) => void) {
    setBusy(id)
    try {
      then(await api.adminCall<T>(accountId, action, body))
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  if (!data) {
    return <section className="settings-block">{error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />}</section>
  }
  const m = data.monitor

  return (
    <>
      <section className="settings-block">
        <PanelHead
          icon={<IconArchive size={18} />}
          title="Копии данных"
          hint="Каждую ночь в 03:30 (МСК) сервер сохраняет аккаунты, друзей, покупки, косметику и переписки в отдельное хранилище. Хранятся 30 дней. Скачанный файл содержит все аккаунты — не передавайте его никому."
        >
          <RefreshButton busy={busy === 'load'} onClick={() => void load()} />
          <button
            className="btn primary sm"
            disabled={!data.backupReady || busy !== null}
            onClick={() =>
              void act<{ snapshot: Snapshot }>('backup', 'server/backup', {}, (r) => {
                toast('success', `Копия готова: ${r.snapshot.kv + r.snapshot.hub} записей, ${size(r.snapshot.bytes)}`)
                void load()
              })
            }
          >
            {busy === 'backup' ? <span className="spinner xs dark" /> : <IconArchive size={15} />}
            Сделать копию сейчас
          </button>
        </PanelHead>
        {!data.backupReady ? (
          <Empty icon={<IconAlert size={20} />} title="Хранилище копий не подключено" text="Его нужно создать на Cloudflare и указать в wrangler.toml (BACKUP) — попросите помощника." />
        ) : data.backups.length === 0 ? (
          <Empty icon={<IconArchive size={20} />} title="Копий пока нет" text="Первая появится ночью — или нажмите «Сделать копию сейчас»." />
        ) : (
          <div className="admin-list">
            {data.backups.map((b) => (
              <div key={b.date} className="admin-item">
                <div className="admin-item-main">
                  <strong>{new Date(b.at).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })}</strong>
                  <div className="muted small">
                    {when(b.at)} · {b.kv + b.hub} записей · {b.blobs} файлов · {size(b.bytes)}
                  </div>
                </div>
                <div className="admin-item-actions">
                  <button
                    className="btn ghost sm"
                    disabled={busy !== null}
                    onClick={() =>
                      void act<{ url: string }>(`dl:${b.date}`, 'server/link', { date: b.date }, (r) => {
                        void openExternal(r.url)
                        toast('info', 'Скачивание открылось в браузере. Ссылка работает 10 минут и один раз')
                      })
                    }
                  >
                    {busy === `dl:${b.date}` ? <span className="spinner xs" /> : <IconDownload size={14} />} Скачать
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="settings-block">
        <PanelHead
          icon={<IconServer size={18} />}
          title="Оповещения в Telegram"
          hint="Если сервер Hytpotchi или релей на VPS перестанут отвечать, придёт сообщение в Telegram — и ещё одно, когда всё заработает."
        >
          <button
            className="btn ghost sm"
            disabled={!data.telegram || !m.chat || busy !== null}
            onClick={() => void act<{ sent: boolean }>('test', 'server/test', {}, (r) => toast(r.sent ? 'success' : 'error', r.sent ? 'Пробное сообщение отправлено' : 'Telegram не принял сообщение'))}
          >
            {busy === 'test' ? <span className="spinner xs" /> : <IconSend size={14} />} Пробное сообщение
          </button>
        </PanelHead>
        <div className="admin-list">
          <div className="admin-item">
            <div className="admin-item-main">
              <strong>Telegram</strong>
              <div className="muted small">
                {!data.telegram
                  ? 'Не подключён: нужен ключ бота (секрет TELEGRAM_TOKEN на сервере).'
                  : m.chat
                    ? `Сообщения приходят в чат ${m.chat}.`
                    : 'Бот подключён. Напишите ему любое сообщение — сервер найдёт чат в течение 5 минут.'}
              </div>
            </div>
            {data.telegram && m.chat ? <IconCheck size={16} /> : <IconAlert size={16} />}
          </div>
          <div className="admin-item">
            <div className="admin-item-main">
              <strong>VPS с релеем</strong>
              <div className="muted small">
                {m.beatAt === null
                  ? 'Сторож на VPS ещё не присылал сигнал — его нужно установить (server/relay/README.md).'
                  : `Последний сигнал ${ago(m.beatAt)} (${when(m.beatAt)}). Релей ${m.relayOk ? 'работает' : 'не отвечал'}.`}
              </div>
            </div>
            {m.beatAt !== null && !m.vpsDown && m.relayOk ? <IconCheck size={16} /> : <IconAlert size={16} />}
          </div>
        </div>
      </section>
    </>
  )
}
