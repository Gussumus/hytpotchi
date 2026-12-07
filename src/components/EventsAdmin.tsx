import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api, type PartnerServerCard } from '../lib/ipc'
import type { CosmeticDef } from '../lib/types'
import { ConfirmButton, Empty, Failed, Loading, NickSearch, PanelHead, RefreshButton } from './AdminUi'
import { pickImage } from './ServersAdmin'
import { IconCheck, IconClock, IconGift, IconImage, IconMegaphone, IconPlus, IconTrash, IconX } from './Icons'

/** Событие, как его видит организатор (events.ts → GameEvent) */
interface Ev {
  id: string
  title: string
  description: string
  start: number
  end: number
  where: { kind: 'server'; serverId: string; name: string; address: string; version: string; loader: string } | { kind: 'world'; host: string } | { kind: 'any' }
  prizes: string[]
  author: string
  authorName: string
  status: 'draft' | 'review' | 'published' | 'rejected' | 'done'
  note?: string
  going: string[]
  winners: { nick: string; item: string }[]
  image?: boolean
}
interface Announcement {
  id: string
  text: string
  by: string
  start: number
  end: number | null
}

const STATUS: Record<Ev['status'], [string, string]> = {
  draft: ['черновик', 'pending'],
  review: ['ждёт одобрения', 'pending'],
  published: ['опубликовано', 'succeeded'],
  rejected: ['на доработке', 'canceled'],
  done: ['прошло', 'canceled'],
}

const when = (ms: number) => new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
/** ms → значение для <input type="datetime-local"> (местное время) */
const toLocal = (ms: number) => {
  const d = new Date(ms - new Date().getTimezoneOffset() * 60_000)
  return d.toISOString().slice(0, 16)
}
const fromLocal = (v: string) => (v ? new Date(v).getTime() : NaN)

function useCatalog() {
  const [items, setItems] = useState<CosmeticDef[]>([])
  useEffect(() => {
    api
      .cosmeticsCatalog()
      .then((c) => setItems(c.items))
      .catch(() => {})
  }, [])
  return items
}

function useRun(accountId: string, after: () => Promise<void> | void) {
  const toast = useStore((s) => s.toast)
  const [busy, setBusy] = useState(false)
  const run = async (op: string, body: Record<string, unknown>, done: string) => {
    setBusy(true)
    try {
      const r = await api.adminCall<Record<string, unknown>>(accountId, op, body)
      toast('success', done)
      await after()
      return r
    } catch (e) {
      toast('error', (e as Error).message)
      return null
    } finally {
      setBusy(false)
    }
  }
  return { busy, run }
}

/** Форма события: создать или изменить */
function EventForm({ initial, prizes, catalog, servers, busy, onSave, onCancel }: {
  initial?: Ev
  prizes: string[]
  catalog: CosmeticDef[]
  servers: PartnerServerCard[]
  busy: boolean
  onSave: (event: Record<string, unknown>) => void
  onCancel: () => void
}) {
  const hour = 3_600_000
  const [title, setTitle] = useState(initial?.title ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [start, setStart] = useState(toLocal(initial?.start ?? Math.ceil((Date.now() + 24 * hour) / hour) * hour))
  const [end, setEnd] = useState(toLocal(initial?.end ?? Math.ceil((Date.now() + 26 * hour) / hour) * hour))
  const [whereKind, setWhereKind] = useState<'any' | 'server' | 'world'>(initial?.where.kind ?? 'any')
  const [serverId, setServerId] = useState(initial?.where.kind === 'server' ? initial.where.serverId : (servers[0]?.id ?? ''))
  const [host, setHost] = useState(initial?.where.kind === 'world' ? initial.where.host : '')
  const [picked, setPicked] = useState<string[]>(initial?.prizes ?? [])
  const name = (id: string) => catalog.find((c) => c.id === id)?.name ?? id

  function save() {
    const srv = servers.find((s) => s.id === serverId)
    const where =
      whereKind === 'server' && srv
        ? { kind: 'server', serverId: srv.id, name: srv.name, address: srv.address, version: srv.version, loader: srv.loader }
        : whereKind === 'world'
          ? { kind: 'world', host: host.trim() }
          : { kind: 'any' }
    onSave({ id: initial?.id, title, description, start: fromLocal(start), end: fromLocal(end), where, prizes: picked })
  }

  return (
    <div className="admin-ban-box event-form">
      <label className="field">
        <span>Название</span>
        <input value={title} maxLength={60} placeholder="Например: Строительный конкурс" onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="field">
        <span>Описание — что делать, правила</span>
        <textarea value={description} maxLength={600} rows={3} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <div className="srv-form">
        <label className="field">
          <span>Начало</span>
          <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label className="field">
          <span>Конец</span>
          <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
        </label>
      </div>
      <div className="chips">
        {(
          [
            ['any', 'В своих мирах'],
            ['server', 'На сервере из списка'],
            ['world', 'В мире организатора'],
          ] as const
        ).map(([k, label]) => (
          <button key={k} className={`chip ${whereKind === k ? 'on' : ''}`} disabled={k === 'server' && !servers.length} onClick={() => setWhereKind(k)}>
            {label}
          </button>
        ))}
      </div>
      {whereKind === 'server' && (
        <select value={serverId} onChange={(e) => setServerId(e.target.value)}>
          {servers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} — {s.address}
            </option>
          ))}
        </select>
      )}
      {whereKind === 'world' && <input value={host} maxLength={16} placeholder="Ник, чей мир (игроки зайдут через «Друзья»)" onChange={(e) => setHost(e.target.value)} />}
      <div className="field">
        <span>Призы — до 3, из призового списка ({picked.length}/3)</span>
        {prizes.length ? (
          <div className="chips">
            {prizes.map((p) => {
              const on = picked.includes(p)
              return (
                <button
                  key={p}
                  className={`chip ${on ? 'on' : ''}`}
                  disabled={!on && picked.length >= 3}
                  onClick={() => setPicked(on ? picked.filter((x) => x !== p) : [...picked, p])}
                >
                  {name(p)}
                </button>
              )
            })}
          </div>
        ) : (
          <span className="muted small">Призовой список пуст — его заполняют админы.</span>
        )}
      </div>
      <div className="row">
        <button className="btn ghost sm" disabled={busy} onClick={onCancel}>
          Отмена
        </button>
        <span className="spacer" />
        <button className="btn sm" disabled={busy} onClick={save}>
          <IconCheck size={14} /> Сохранить
        </button>
      </div>
    </div>
  )
}

function Winners({ e, catalog, busy, onSave }: { e: Ev; catalog: CosmeticDef[]; busy: boolean; onSave: (w: { nick: string; item: string }[]) => void }) {
  const [nicks, setNicks] = useState<Record<string, string>>({})
  const name = (id: string) => catalog.find((c) => c.id === id)?.name ?? id
  const list = e.prizes.map((item) => ({ item, nick: (nicks[item] ?? '').trim() })).filter((w) => w.nick)
  return (
    <div className="admin-ban-box">
      <div className="small">Отметьте победителей — призы появятся у них в «Косметике» сразу, им придёт уведомление. Это делается один раз.</div>
      {e.prizes.map((p) => (
        <label key={p} className="field">
          <span>🏆 {name(p)}</span>
          <input value={nicks[p] ?? ''} maxLength={16} placeholder="Ник победителя" onChange={(x) => setNicks({ ...nicks, [p]: x.target.value })} />
        </label>
      ))}
      <ConfirmButton question={`Выдать призы: ${list.map((w) => `${w.nick} — ${name(w.item)}`).join(', ')}?`} yes="Выдать" disabled={busy || !list.length} onConfirm={() => onSave(list)}>
        <IconGift size={14} /> Выдать призы
      </ConfirmButton>
    </div>
  )
}

function EventRow({ e, staff, me, catalog, prizes, servers, busy, run }: {
  e: Ev
  staff: boolean
  me: string
  catalog: CosmeticDef[]
  prizes: string[]
  servers: PartnerServerCard[]
  busy: boolean
  run: ReturnType<typeof useRun>['run']
}) {
  const [editing, setEditing] = useState(false)
  const [note, setNote] = useState('')
  const [rejecting, setRejecting] = useState(false)
  const mine = e.author === me.toLowerCase()
  const [label, cls] = STATUS[e.status]
  const started = Date.now() >= e.start
  const name = (id: string) => catalog.find((c) => c.id === id)?.name ?? id
  return (
    <div className="admin-item srv-row">
      <div className="admin-item-main">
        <div className="admin-item-title">
          <strong>{e.title}</strong> <span className="muted small">{e.authorName}</span>
        </div>
        <div className="muted small">
          {when(e.start)} — {when(e.end)} · идут: {e.going.length}
          {e.prizes.length > 0 && <> · призы: {e.prizes.map(name).join(', ')}</>}
        </div>
        {e.note && <div className="small warn">Админ: {e.note}</div>}
        {e.winners.length > 0 && <div className="small">🏆 {e.winners.map((w) => `${w.nick} — ${name(w.item)}`).join(', ')}</div>}
      </div>
      <span className={`admin-status ${cls}`}>{label}</span>
      <div className="srv-details">
        {editing ? (
          <EventForm
            initial={e}
            prizes={prizes}
            catalog={catalog}
            servers={servers}
            busy={busy}
            onCancel={() => setEditing(false)}
            onSave={(ev) => void run('events/save', { event: ev }, 'Сохранено').then((r) => r && setEditing(false))}
          />
        ) : rejecting ? (
          <div className="row mod-actions">
            <input value={note} maxLength={300} placeholder="Что поправить — организатор увидит" onChange={(x) => setNote(x.target.value)} />
            <button className="btn ghost sm" onClick={() => setRejecting(false)}>
              Отмена
            </button>
            <button className="btn danger sm" disabled={busy || note.trim().length < 3} onClick={() => void run('events/reject', { id: e.id, note }, 'Вернули на доработку').then(() => setRejecting(false))}>
              Вернуть
            </button>
          </div>
        ) : (
          <div className="row mod-actions">
            {(mine || staff) && e.status !== 'done' && !started && (
              <button className="btn ghost sm" disabled={busy} onClick={() => setEditing(true)}>
                Изменить
              </button>
            )}
            {mine && (e.status === 'draft' || e.status === 'rejected') && (
              <button className="btn sm" disabled={busy} onClick={() => void run('events/submit', { id: e.id }, 'Отправлено')}>
                <IconCheck size={14} /> Отправить на публикацию
              </button>
            )}
            {staff && e.status === 'review' && (
              <button className="btn sm" disabled={busy} onClick={() => void run('events/publish', { id: e.id }, 'Опубликовано')}>
                <IconCheck size={14} /> Опубликовать
              </button>
            )}
            {staff && (e.status === 'review' || e.status === 'published') && (
              <button className="btn ghost sm" disabled={busy} onClick={() => setRejecting(true)}>
                <IconX size={14} /> На доработку…
              </button>
            )}
            {(mine || staff) && e.status !== 'done' && (
              <button
                className="btn ghost sm"
                disabled={busy}
                title="JPEG, PNG или WebP — большие ужмутся до 300 КБ"
                onClick={() => void pickImage().then((data) => (data ? run('events/image', { id: e.id, data }, 'Картинка обновлена') : null))}
              >
                <IconImage size={14} /> {e.image ? 'Сменить картинку' : 'Картинка'}
              </button>
            )}
            {(mine || staff) && e.status !== 'done' && e.image && (
              <button className="btn ghost sm" disabled={busy} onClick={() => void run('events/image', { id: e.id, data: null }, 'Картинка убрана')}>
                Без картинки
              </button>
            )}
            <span className="spacer" />
            {(staff || (mine && e.status !== 'published' && e.status !== 'done')) && (
              <ConfirmButton question={`Удалить «${e.title}»?`} yes="Удалить" disabled={busy} onConfirm={() => void run('events/remove', { id: e.id }, 'Удалено')}>
                <IconTrash size={14} />
              </ConfirmButton>
            )}
          </div>
        )}
        {(mine || staff) && e.status === 'published' && started && e.prizes.length > 0 && (
          <Winners e={e} catalog={catalog} busy={busy} onSave={(w) => void run('events/winners', { id: e.id, winners: w }, 'Призы выданы')} />
        )}
      </div>
    </div>
  )
}

/** Очередь объявлений (ROADMAP 6): с началом и концом, само исчезает */
export function AnnounceQueue({ accountId }: { accountId: string }) {
  const [queue, setQueue] = useState<Announcement[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  async function load() {
    try {
      setQueue((await api.adminCall<{ queue: Announcement[] }>(accountId, 'announce/queue')).queue)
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
  const now = Date.now()
  return (
    <section className="settings-block">
      <PanelHead icon={<IconClock size={18} />} title="Объявления по расписанию" hint="Показывается то, что идёт сейчас. Когда объявление начнётся — оно уйдёт в колокольчик и в каналы, а после конца исчезнет само." />
      <label className="field">
        <span>Текст</span>
        <input value={text} maxLength={300} placeholder="В пятницу в 18:00 — турнир!" onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="srv-form">
        <label className="field">
          <span>Начало (пусто — сейчас)</span>
          <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label className="field">
          <span>Конец (пусто — пока не уберут)</span>
          <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
        </label>
      </div>
      <div className="row">
        <span className="spacer" />
        <button
          className="btn sm"
          disabled={busy || !text.trim()}
          onClick={() =>
            void run('announce/add', { text, start: start ? fromLocal(start) : null, end: end ? fromLocal(end) : null }, start ? 'Объявление в очереди' : 'Объявление опубликовано').then((r) => {
              if (r) {
                setText('')
                setStart('')
                setEnd('')
              }
            })
          }
        >
          <IconPlus size={14} /> Добавить
        </button>
      </div>
      {!queue ? (
        error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
      ) : queue.length > 0 ? (
        <div className="admin-list">
          {[...queue]
            .sort((a, b) => a.start - b.start)
            .map((a) => (
              <div key={a.id} className="admin-item">
                <div className="admin-item-main">
                  <div>{a.text}</div>
                  <div className="muted small">
                    {a.start <= now ? 'идёт' : `с ${when(a.start)}`}
                    {a.end ? ` до ${when(a.end)}` : ''} · {a.by}
                  </div>
                </div>
                <ConfirmButton question="Убрать это объявление?" yes="Убрать" disabled={busy} onConfirm={() => void run('announce/remove', { id: a.id }, 'Убрано')}>
                  <IconTrash size={14} />
                </ConfirmButton>
              </div>
            ))}
        </div>
      ) : null}
    </section>
  )
}

/** «Админ» → «События» (ROADMAP 37): события, призы, доверенные организаторы, объявления */
export function EventsAdmin({ accountId, me, staff, owner }: { accountId: string; me: string; staff: boolean; owner: boolean }) {
  const catalog = useCatalog()
  const [data, setData] = useState<{ events: Ev[]; prizes: string[]; trusted?: string[]; iAmTrusted: boolean } | null>(null)
  const [servers, setServers] = useState<PartnerServerCard[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [creating, setCreating] = useState(false)
  const [trustNick, setTrustNick] = useState('')
  async function load() {
    setLoading(true)
    try {
      setData(await api.adminCall(accountId, 'events'))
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
    api
      .partnerServers()
      .then((r) => setServers(r.servers))
      .catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps -- один раз при открытии
  }, [accountId])
  const name = (id: string) => catalog.find((c) => c.id === id)?.name ?? id
  return (
    <>
      <section className="settings-block">
        <PanelHead
          icon={<IconMegaphone size={18} />}
          title="События"
          hint={
            staff
              ? 'Организаторы присылают события на одобрение; доверенные публикуют сразу. Игроки видят их на «Главной» в «Скоро».'
              : data?.iAmTrusted
                ? 'Вы доверенный организатор: события публикуются сразу.'
                : 'Событие выйдет на «Главную» после одобрения админа.'
          }
        >
          <RefreshButton busy={loading} onClick={() => void load()} />
        </PanelHead>
        {creating ? (
          <EventForm
            prizes={data?.prizes ?? []}
            catalog={catalog}
            servers={servers}
            busy={busy}
            onCancel={() => setCreating(false)}
            onSave={(ev) => void run('events/save', { event: ev }, 'Черновик сохранён').then((r) => r && setCreating(false))}
          />
        ) : (
          <button className="btn sm" onClick={() => setCreating(true)}>
            <IconPlus size={14} /> Новое событие
          </button>
        )}
        {!data ? (
          error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
        ) : data.events.length === 0 ? (
          <Empty icon={<IconMegaphone size={20} />} title="Событий пока нет" text="Создайте первое — турнир, конкурс построек, прятки." />
        ) : (
          <div className="admin-list">
            {data.events.map((e) => (
              <EventRow key={e.id} e={e} staff={staff} me={me} catalog={catalog} prizes={data.prizes} servers={servers} busy={busy} run={run} />
            ))}
          </div>
        )}
      </section>
      {staff && data && (
        <section className="settings-block">
          <PanelHead icon={<IconGift size={18} />} title="Призовой список" hint="Организаторы выбирают призы только отсюда — не больше трёх на событие." />
          <div className="chips">
            {catalog
              .filter((c) => !c.retired)
              .map((c) => {
                const on = data.prizes.includes(c.id)
                return (
                  <button
                    key={c.id}
                    className={`chip ${on ? 'on' : ''}`}
                    disabled={busy}
                    onClick={() => void run('events/prizes/set', { items: on ? data.prizes.filter((x) => x !== c.id) : [...data.prizes, c.id] }, on ? `«${c.name}» убран из призов` : `«${c.name}» — теперь приз`)}
                  >
                    {c.name}
                  </button>
                )
              })}
          </div>
          {data.prizes.length > 0 && <p className="muted small">Сейчас призы: {data.prizes.map(name).join(', ')}</p>}
        </section>
      )}
      {owner && data?.trusted && (
        <section className="settings-block">
          <PanelHead icon={<IconCheck size={18} />} title="Доверенные организаторы" hint="Их события выходят без одобрения." />
          {data.trusted.length > 0 && (
            <div className="admin-list">
              {data.trusted.map((n) => (
                <div key={n} className="admin-item">
                  <strong className="admin-item-main">{n}</strong>
                  <button className="btn ghost sm" disabled={busy} onClick={() => void run('events/trust', { nick: n, trusted: false }, `${n} больше не доверенный`)}>
                    Убрать
                  </button>
                </div>
              ))}
            </div>
          )}
          <NickSearch
            value={trustNick}
            onChange={setTrustNick}
            onSubmit={() => void run('events/trust', { nick: trustNick.trim(), trusted: true }, `${trustNick.trim()} — доверенный`).then((r) => r && setTrustNick(''))}
            busy={busy}
            label="Сделать доверенным"
            placeholder="Ник организатора"
          />
        </section>
      )}
      <AnnounceQueue accountId={accountId} />
    </>
  )
}

/** «Админ» → «Игроки» → «Подарок всем» (ROADMAP 25): всем, заходившим за N дней, или списку ников */
export function GiftAll({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const catalog = useCatalog()
  const [item, setItem] = useState('')
  const [target, setTarget] = useState<'all' | 'active' | 'nicks'>('active')
  const [days, setDays] = useState(30)
  const [nicks, setNicks] = useState('')
  const [text, setText] = useState('')
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)

  async function run() {
    try {
      const { nicks: list } = await api.adminCall<{ nicks: string[] }>(accountId, 'gift/targets', { target, days, nicks })
      if (!list.length) {
        toast('info', 'Никого не нашлось')
        return
      }
      let granted = 0
      setProgress({ done: 0, total: list.length })
      for (let i = 0; i < list.length; i += 100) {
        const r = await api.adminCall<{ granted: number }>(accountId, 'gift/run', { item, nicks: list.slice(i, i + 100), text })
        granted += r.granted
        setProgress({ done: Math.min(i + 100, list.length), total: list.length })
      }
      toast('success', `Готово: подарок получили ${granted} из ${list.length} (у остальных уже был)`)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setProgress(null)
    }
  }

  const chosen = catalog.find((c) => c.id === item)
  return (
    <section className="settings-block">
      <PanelHead icon={<IconGift size={18} />} title="Подарок всем" hint="Для извинений после сбоев и розыгрышей. Предмет появится в «Косметике», игрокам придёт уведомление." />
      <label className="field">
        <span>Предмет</span>
        <select value={item} onChange={(e) => setItem(e.target.value)}>
          <option value="">— выберите —</option>
          {catalog
            .filter((c) => !c.retired)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
        </select>
      </label>
      <div className="chips">
        {(
          [
            ['active', 'Заходившим недавно'],
            ['all', 'Всем игрокам'],
            ['nicks', 'Списку ников'],
          ] as const
        ).map(([k, label]) => (
          <button key={k} className={`chip ${target === k ? 'on' : ''}`} onClick={() => setTarget(k)}>
            {label}
          </button>
        ))}
      </div>
      {target === 'active' && (
        <label className="field">
          <span>За сколько дней</span>
          <input type="number" min={1} max={365} value={days} onChange={(e) => setDays(Number(e.target.value))} />
        </label>
      )}
      {target === 'nicks' && (
        <label className="field">
          <span>Ники через запятую или пробел</span>
          <textarea value={nicks} rows={2} onChange={(e) => setNicks(e.target.value)} />
        </label>
      )}
      <label className="field">
        <span>Текст уведомления (необязательно)</span>
        <input value={text} maxLength={200} placeholder={chosen ? `🎁 Подарок от Hytpotchi: «${chosen.name}» — уже в «Косметике»` : ''} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="row">
        {progress && (
          <span className="muted small">
            Выдаю… {progress.done} из {progress.total}
          </span>
        )}
        <span className="spacer" />
        <ConfirmButton
          question={`Подарить «${chosen?.name}» — ${target === 'all' ? 'всем игрокам' : target === 'active' ? `заходившим за ${days} дн.` : 'списку ников'}? Отменить нельзя.`}
          yes="Подарить"
          disabled={!item || !!progress || (target === 'nicks' && !nicks.trim())}
          onConfirm={() => void run()}
        >
          <IconGift size={14} /> Подарить
        </ConfirmButton>
      </div>
    </section>
  )
}
