import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { loaderName } from '../lib/format'
import { ConfirmButton, Empty, Failed, Loading, NickSearch, PanelHead, RefreshButton } from './AdminUi'
import { IconAlert, IconCheck, IconImage, IconInbox, IconServer, IconX } from './Icons'

/** Сервер, как его видит админ серверов (servers.ts → PartnerServer) */
interface Server {
  id: string
  name: string
  address: string
  version: string
  loader: string
  description: string
  discord: string
  news: string
  image: boolean
  hidden: boolean
  partner: string | null
  status: {
    online: boolean
    players: number | null
    max: number | null
    version: string | null
    checked: number | null
    okAt: number | null
    downSince: number | null
    autoHidden: boolean
  }
  stats?: { day: number; week: number }
}
interface App {
  id: string
  kind: 'new' | 'address'
  serverId?: string
  data: Partial<Pick<Server, 'name' | 'address' | 'version' | 'loader' | 'description' | 'discord'>>
  photo?: string
  from: { tg?: { id: number; name: string }; nick?: string }
  at: number
  status: 'open' | 'approved' | 'rejected'
  note?: string
  closedBy?: string
  closedAt?: number
}
interface Health {
  key: string
  name: string
  ok: boolean
  text: string
  lastError: { at: number; text: string } | null
}

const LOADERS = ['vanilla', 'fabric', 'forge', 'neoforge', 'quilt']
const when = (ms: number) => new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const loaderLabel = (l: string | undefined) => (!l || l === 'vanilla' ? 'без модов' : loaderName(l))

function statusText(s: Server['status']) {
  if (s.autoHidden) return { cls: 'canceled', text: `скрыт: не отвечает с ${when(s.downSince!)}` }
  if (s.checked === null) return { cls: 'pending', text: 'ещё не проверяли' }
  if (s.online) return { cls: 'succeeded', text: `онлайн ${s.players ?? 0}${s.max ? `/${s.max}` : ''}` }
  return { cls: 'pending', text: `не отвечает с ${when(s.downSince ?? s.checked)}` }
}

/** Большая картинка → JPEG до 1280 px по ширине, чтобы влезть в 300 КБ */
async function shrink(f: File): Promise<Blob> {
  if (f.size <= 300 * 1024) return f
  const bmp = await createImageBitmap(f)
  const k = Math.min(1, 1280 / bmp.width)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bmp.width * k)
  canvas.height = Math.round(bmp.height * k)
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
  for (const q of [0.85, 0.7, 0.55]) {
    const b = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', q))
    if (b && b.size <= 300 * 1024) return b
  }
  return f
}

/** Файл картинки → base64 (до 300 КБ — большие ужимаются, сервер проверит ещё раз) */
export async function pickImage(): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/jpeg,image/png,image/webp'
    input.onchange = async () => {
      const f = input.files?.[0]
      if (!f) return resolve(null)
      const bytes = new Uint8Array(await (await shrink(f).catch(() => f)).arrayBuffer())
      let bin = ''
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      resolve(btoa(bin))
    }
    input.click()
  })
}

/** Поля карточки сервера; address — только у админа серверов */
function ServerForm({ initial, withAddress, busy, onSave }: { initial: Partial<Server>; withAddress: boolean; busy: boolean; onSave: (patch: Record<string, string>) => void }) {
  const [f, setF] = useState({
    name: initial.name ?? '',
    address: initial.address ?? '',
    version: initial.version ?? '',
    loader: initial.loader ?? 'vanilla',
    description: initial.description ?? '',
    discord: initial.discord ?? '',
    news: initial.news ?? '',
  })
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  return (
    <div className="srv-form">
      <label className="field">
        <span>Название</span>
        <input value={f.name} maxLength={40} onChange={set('name')} />
      </label>
      {withAddress && (
        <label className="field">
          <span>Адрес</span>
          <input value={f.address} maxLength={80} onChange={set('address')} />
        </label>
      )}
      <label className="field">
        <span>Версия Minecraft</span>
        <input value={f.version} maxLength={10} placeholder="1.20.1" onChange={set('version')} />
      </label>
      <label className="field">
        <span>Загрузчик</span>
        <select value={f.loader} onChange={set('loader')}>
          {LOADERS.map((l) => (
            <option key={l} value={l}>
              {loaderLabel(l)}
            </option>
          ))}
        </select>
      </label>
      <label className="field srv-form-wide">
        <span>Описание</span>
        <textarea value={f.description} maxLength={300} rows={2} onChange={set('description')} />
      </label>
      <label className="field">
        <span>Discord</span>
        <input value={f.discord} maxLength={100} placeholder="https://discord.gg/…" onChange={set('discord')} />
      </label>
      <label className="field">
        <span>Новость в карточке (до 200 символов)</span>
        <input value={f.news} maxLength={200} onChange={set('news')} />
      </label>
      <div className="row srv-form-wide">
        <span className="spacer" />
        <button className="btn sm" disabled={busy} onClick={() => onSave(withAddress ? f : { ...f, address: undefined as unknown as string })}>
          <IconCheck size={14} /> Сохранить
        </button>
      </div>
    </div>
  )
}

function useRun(accountId: string, after: () => Promise<void> | void) {
  const toast = useStore((s) => s.toast)
  const [busy, setBusy] = useState(false)
  const run = async (op: string, body: Record<string, unknown>, done: string) => {
    setBusy(true)
    try {
      await api.adminCall(accountId, op, body)
      toast('success', done)
      await after()
      return true
    } catch (e) {
      toast('error', (e as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }
  return { busy, run }
}

function AppCard({ app, servers, run, busy }: { app: App; servers: Server[]; run: ReturnType<typeof useRun>['run']; busy: boolean }) {
  const [note, setNote] = useState('')
  const [rejecting, setRejecting] = useState(false)
  const cur = app.serverId ? servers.find((s) => s.id === app.serverId) : null
  return (
    <div className="admin-item srv-app">
      <div className="admin-item-main">
        {app.kind === 'new' ? (
          <>
            <div className="admin-item-title">
              <strong>{app.data.name}</strong> <span className="admin-mono small">{app.data.address}</span>
            </div>
            <div className="muted small">
              Minecraft {app.data.version} · {loaderLabel(app.data.loader)} · {app.photo ? 'с картинкой' : 'без картинки'}
              {app.data.discord && <> · {app.data.discord}</>}
            </div>
            <div className="small">{app.data.description}</div>
          </>
        ) : (
          <div className="admin-item-title">
            <strong>{cur?.name ?? 'Сервер'}</strong>: смена адреса <span className="admin-mono small">{cur?.address}</span> →{' '}
            <span className="admin-mono small">{app.data.address}</span>
          </div>
        )}
        <div className="muted small">
          {app.from.tg ? `из Telegram ${app.from.tg.name}` : `от ${app.from.nick}`} · {when(app.at)}
        </div>
        {rejecting ? (
          <div className="row mod-actions">
            <input value={note} maxLength={300} placeholder="Причина — её получит автор" onChange={(e) => setNote(e.target.value)} />
            <button className="btn ghost sm" disabled={busy} onClick={() => setRejecting(false)}>
              Отмена
            </button>
            <button className="btn danger sm" disabled={busy || note.trim().length < 3} onClick={() => void run('servers/reject', { id: app.id, note }, 'Заявка отклонена')}>
              Отклонить
            </button>
          </div>
        ) : (
          <div className="row mod-actions">
            <ConfirmButton
              question={app.kind === 'new' ? `Добавить «${app.data.name}» в список на «Главной»?` : `Сменить адрес на ${app.data.address}?`}
              yes={app.kind === 'new' ? 'Добавить' : 'Сменить'}
              disabled={busy}
              onConfirm={() => void run('servers/approve', { id: app.id }, app.kind === 'new' ? 'Сервер добавлен' : 'Адрес сменён')}
            >
              <IconCheck size={14} /> {app.kind === 'new' ? 'Добавить' : 'Сменить адрес'}
            </ConfirmButton>
            <button className="btn ghost sm" disabled={busy} onClick={() => setRejecting(true)}>
              <IconX size={14} /> Отклонить…
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

function ServerRow({ s, run, busy }: { s: Server; run: ReturnType<typeof useRun>['run']; busy: boolean }) {
  const [open, setOpen] = useState(false)
  const [partner, setPartner] = useState(s.partner ?? '')
  const st = statusText(s.status)
  return (
    <div className="admin-item srv-row">
      <button className="admin-item-main link-like" onClick={() => setOpen(!open)}>
        <div className="admin-item-title">
          <strong>{s.name}</strong> <span className="admin-mono small">{s.address}</span>
          {s.hidden && <span className="tag">скрыт</span>}
        </div>
        <div className="muted small">
          Minecraft {s.version} · {loaderLabel(s.loader)} · «Играть»: сегодня {s.stats?.day ?? 0}, за неделю {s.stats?.week ?? 0}
          {s.partner && <> · партнёр {s.partner}</>}
        </div>
      </button>
      <span className={`admin-status ${st.cls}`}>{st.text}</span>
      {open && (
        <div className="srv-details">
          <ServerForm initial={s} withAddress busy={busy} onSave={(patch) => void run('servers/save', { id: s.id, patch }, 'Сохранено')} />
          <div className="row mod-actions">
            <button className="btn ghost sm" disabled={busy} onClick={() => void run('servers/hide', { id: s.id, hidden: !s.hidden }, s.hidden ? 'Сервер снова в списке' : 'Сервер скрыт')}>
              {s.hidden ? 'Показать в списке' : 'Скрыть из списка'}
            </button>
            <button
              className="btn ghost sm"
              disabled={busy}
              onClick={() =>
                void pickImage().then((data) => (data ? run('servers/image', { id: s.id, data }, 'Картинка обновлена') : null))
              }
            >
              <IconImage size={14} /> {s.image ? 'Сменить картинку' : 'Загрузить картинку'}
            </button>
            <span className="spacer" />
            <ConfirmButton question={`Удалить «${s.name}» из списка насовсем?`} yes="Удалить" disabled={busy} onConfirm={() => void run('servers/remove', { id: s.id }, 'Сервер удалён')}>
              Удалить
            </ConfirmButton>
          </div>
          <NickSearch
            value={partner}
            onChange={setPartner}
            onSubmit={() => void run('servers/partner', { id: s.id, nick: partner.trim() }, partner.trim() ? `${partner.trim()} — партнёр сервера` : 'Партнёр отвязан')}
            busy={busy}
            label={partner.trim() ? 'Привязать партнёра' : 'Отвязать'}
            placeholder="Ник партнёра (роль «Партнёр-сервер» выдаёт владелец)"
          />
        </div>
      )}
    </div>
  )
}

function HealthPanel({ accountId }: { accountId: string }) {
  const [items, setItems] = useState<Health[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function load() {
    setBusy(true)
    try {
      setItems((await api.adminCall<{ items: Health[] }>(accountId, 'servers/health')).items)
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- один раз при открытии
  }, [accountId])
  return (
    <section className="settings-block">
      <PanelHead icon={<IconAlert size={18} />} title="Состояние Hytpotchi" hint="Проверка прямо сейчас. Без секретов и без входа на VPS.">
        <RefreshButton busy={busy} onClick={() => void load()} />
      </PanelHead>
      {!items ? (
        error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
      ) : (
        <div className="admin-list">
          {items.map((h) => (
            <div key={h.key} className="admin-item">
              <span className={`srv-dot ${h.ok ? 'on' : 'down'}`} />
              <div className="admin-item-main">
                <strong>{h.name}</strong> <span className="muted small">— {h.text}</span>
                {h.lastError && (
                  <div className="muted small">
                    последняя ошибка: {when(h.lastError.at)} — {h.lastError.text}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

/** «Админ» → «Серверы» (ROADMAP 16, 34): заявки, список, проверка, «Состояние Hytpotchi» */
export function ServersAdmin({ accountId }: { accountId: string }) {
  const [data, setData] = useState<{ servers: Server[]; apps: App[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  async function load() {
    setLoading(true)
    try {
      setData(await api.adminCall<{ servers: Server[]; apps: App[] }>(accountId, 'servers'))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  const { busy, run } = useRun(accountId, load)
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- один раз при открытии
  }, [accountId])
  const open = data?.apps.filter((a) => a.status === 'open') ?? []
  return (
    <>
      <section className="settings-block">
        <PanelHead icon={<IconInbox size={18} />} title="Заявки" hint="Новые серверы приходят через Telegram-бота (/server), смена адреса — от партнёров. Автор получит ответ.">
          <RefreshButton busy={loading} onClick={() => void load()} />
        </PanelHead>
        {!data ? (
          error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
        ) : open.length === 0 ? (
          <Empty icon={<IconCheck size={20} />} title="Заявок нет" text="Новые появятся здесь, а вам придёт уведомление." />
        ) : (
          <div className="admin-list">
            {open.map((a) => (
              <AppCard key={a.id} app={a} servers={data.servers} run={run} busy={busy} />
            ))}
          </div>
        )}
      </section>
      <section className="settings-block">
        <PanelHead
          icon={<IconServer size={18} />}
          title="Серверы на «Главной»"
          hint="Проверяем каждые 5 минут. Не отвечает больше суток — сервер сам скрывается и вернётся, когда оживёт; вам придёт уведомление."
        />
        {data && data.servers.length === 0 ? (
          <Empty icon={<IconServer size={20} />} title="Серверов пока нет" text="Одобренные заявки появятся здесь." />
        ) : (
          <div className="admin-list">
            {data?.servers.map((s) => (
              <ServerRow key={s.id} s={s} run={run} busy={busy} />
            ))}
          </div>
        )}
      </section>
      <HealthPanel accountId={accountId} />
    </>
  )
}

/** «Админ» → «Мой сервер» (ROADMAP 38): своя карточка, статистика, смена адреса — через проверку */
export function PartnerAdmin({ accountId }: { accountId: string }) {
  const [data, setData] = useState<{ server: Server | null; stats: { day: number; week: number } | null; apps: App[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [address, setAddress] = useState('')
  async function load() {
    try {
      setData(await api.adminCall(accountId, 'partner'))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const { busy, run } = useRun(accountId, load)
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- один раз при открытии
  }, [accountId])
  if (!data) return error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
  const s = data.server
  if (!s) return <Empty icon={<IconServer size={20} />} title="Сервер не привязан" text="Попросите админа серверов привязать ваш ник к серверу." />
  const st = statusText(s.status)
  const pending = data.apps.find((a) => a.status === 'open')
  return (
    <>
      <section className="settings-block">
        <PanelHead icon={<IconServer size={18} />} title={s.name} hint={`Адрес ${s.address}. Карточку видят все игроки на «Главной».`} />
        <div className="money-cards">
          <div className="money-card">
            <div className="muted small">Сейчас</div>
            <div className="money-net">{s.status.online ? `${s.status.players ?? 0}${s.status.max ? ` / ${s.status.max}` : ''}` : '—'}</div>
            <div className="muted small">{st.text}</div>
          </div>
          <div className="money-card">
            <div className="muted small">«Играть» сегодня</div>
            <div className="money-net">{data.stats?.day ?? 0}</div>
          </div>
          <div className="money-card">
            <div className="muted small">«Играть» за неделю</div>
            <div className="money-net">{data.stats?.week ?? 0}</div>
          </div>
        </div>
        <ServerForm initial={s} withAddress={false} busy={busy} onSave={(patch) => void run('partner/save', { patch }, 'Карточка сохранена')} />
        <div className="row mod-actions">
          <button className="btn ghost sm" disabled={busy} onClick={() => void pickImage().then((d) => (d ? run('partner/image', { data: d }, 'Картинка обновлена') : null))}>
            <IconImage size={14} /> {s.image ? 'Сменить картинку' : 'Загрузить картинку'}
          </button>
          <span className="muted small">JPEG, PNG или WebP до 300 КБ, лучше 16:9</span>
        </div>
      </section>
      <section className="settings-block">
        <PanelHead icon={<IconAlert size={18} />} title="Смена адреса" hint="Новый адрес начнёт работать после проверки админом серверов — так никто не подменит адрес на чужой." />
        {pending ? (
          <p className="small">
            Ждёт проверки: <span className="admin-mono">{pending.data.address}</span> (с {when(pending.at)})
          </p>
        ) : (
          <div className="row">
            <input value={address} maxLength={80} placeholder="play.example.ru:25565" onChange={(e) => setAddress(e.target.value)} />
            <button
              className="btn sm"
              disabled={busy || !address.trim()}
              onClick={() => void run('partner/address', { address: address.trim() }, 'Заявка на смену адреса отправлена').then((ok) => ok && setAddress(''))}
            >
              Отправить на проверку
            </button>
          </div>
        )}
      </section>
    </>
  )
}
