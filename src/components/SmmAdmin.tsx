import { useCallback, useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { Avatar, ConfirmButton, Empty, Failed, Loading, NickSearch, PanelHead, RefreshButton } from './AdminUi'
import { IconCheck, IconCopy, IconMegaphone, IconPencil, IconSend, IconTrash, IconUsers, IconX } from './Icons'

/**
 * «Админ» → «SMM» (ROADMAP 31): посты в каналы Hytpotchi с одобрением, настройка каналов, блогеры.
 * SMM пишет пост → владелец/админ публикует (Telegram, Discord, VK) или возвращает с комментарием.
 * Блогеры — свой код для зрителей, процент с их покупок; выплаты отмечает владелец.
 */

type Channel = 'telegram' | 'discord' | 'vk'
type Status = 'draft' | 'review' | 'publishing' | 'published' | 'failed' | 'rejected'

interface Post {
  id: string
  author: string
  text: string
  link: string
  channels: Channel[]
  status: Status
  note?: string
  created: number
  updated: number
  publishedBy?: string
  publishedAt?: number
  results?: Partial<Record<Channel, { ok: boolean; error?: string; url?: string }>>
}

interface Channels {
  telegram: { chat: string } | null
  discord: { webhook: string } | null
  vk: { group: string; token: string } | null
}

export interface BloggerView {
  nick: string
  code: string
  active: boolean
  percent: number
  players: number
  recent: { nick: string; at: number }[]
  sales: number
  revenue: number
  /** Копейки */
  earned: number
  paid: number
  owed: number
  payouts: { at: number; sum: number; by: string; note: string }[]
  lastSales: { at: number; nick: string; sum: number; earn: number }[]
}

const CHANNEL_NAMES: Record<Channel, string> = { telegram: 'Telegram', discord: 'Discord', vk: 'VK' }
const CHANNELS: Channel[] = ['telegram', 'discord', 'vk']
const STATUS: Record<Status, { label: string; strong?: boolean }> = {
  draft: { label: 'черновик' },
  review: { label: 'ждёт одобрения', strong: true },
  publishing: { label: 'публикуется…' },
  published: { label: 'опубликован' },
  failed: { label: 'ушёл не везде', strong: true },
  rejected: { label: 'вернули на доработку', strong: true },
}

const date = (ms: number) => new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
export const money = (kop: number) => `${(kop / 100).toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ₽`

function useCall<T>(accountId: string, action: string) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    setBusy(true)
    try {
      setData(await api.adminCall<T>(accountId, action))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }, [accountId, action])
  useEffect(() => void load(), [load])
  return { data, setData, error, busy, load }
}

export function SmmAdmin({ accountId, staff, owner }: { accountId: string; staff: boolean; owner: boolean }) {
  return (
    <>
      <PostsPanel accountId={accountId} staff={staff} />
      {staff && <ChannelsPanel accountId={accountId} owner={owner} />}
      <BloggersPanel accountId={accountId} owner={owner} mode="manage" />
    </>
  )
}

// ---------- Посты ----------

function PostsPanel({ accountId, staff }: { accountId: string; staff: boolean }) {
  const toast = useStore((s) => s.toast)
  const { data, setData, error, busy, load } = useCall<{ posts: Post[] }>(accountId, 'smm/posts')
  const [editing, setEditing] = useState<Partial<Post> | null>(null)
  const [saving, setSaving] = useState(false)
  const [rejecting, setRejecting] = useState<{ id: string; note: string } | null>(null)

  async function run(action: string, body: Record<string, unknown>, done: string) {
    setSaving(true)
    try {
      const r = await api.adminCall<{ post?: Post }>(accountId, action, body)
      if (r.post) {
        const p = r.post
        setData((d) => {
          const list = d?.posts ?? []
          return { posts: list.some((x) => x.id === p.id) ? list.map((x) => (x.id === p.id ? p : x)) : [p, ...list] }
        })
      } else if (action === 'smm/delete') {
        setData((d) => ({ posts: (d?.posts ?? []).filter((x) => x.id !== body.id) }))
      }
      if (r.post?.status === 'failed') toast('error', 'Пост ушёл не во все каналы — ошибки под постом')
      else toast('success', done)
      return r.post ?? null
    } catch (e) {
      toast('error', (e as Error).message)
      return null
    } finally {
      setSaving(false)
    }
  }

  async function save(submit: boolean) {
    if (!editing) return
    const post = await run('smm/save', { post: { id: editing.id, text: editing.text ?? '', link: editing.link ?? '', channels: editing.channels ?? [] } }, 'Черновик сохранён')
    if (!post) return
    setEditing(null)
    if (submit) await run('smm/submit', { id: post.id }, staff ? 'Готово к публикации' : 'Отправлено на одобрение')
  }

  const posts = data?.posts ?? []
  const review = posts.filter((p) => p.status === 'review' || p.status === 'failed')
  const rest = posts.filter((p) => p.status !== 'review' && p.status !== 'failed')

  return (
    <section className="settings-block">
      <PanelHead
        icon={<IconMegaphone size={18} />}
        title="Посты в каналы Hytpotchi"
        hint={
          staff
            ? 'SMM пишет пост — текст и ссылку на видео (YouTube, TikTok…). Вы проверяете и нажимаете «Опубликовать» — пост уходит в выбранные каналы. Или возвращаете с комментарием.'
            : 'Напишите пост — текст и ссылку на видео (само видео выложите на YouTube или TikTok). Отправьте на одобрение: после проверки владелец или админ опубликует его в каналы Hytpotchi.'
        }
      >
        <RefreshButton busy={busy} onClick={() => void load()} />
      </PanelHead>

      {!editing && (
        <button className="btn primary" onClick={() => setEditing({ text: '', link: '', channels: [...CHANNELS] })}>
          <IconPencil size={15} /> Новый пост
        </button>
      )}

      {editing && (
        <div className="smm-editor">
          <label className="field">
            <span>Текст поста</span>
            <textarea
              rows={6}
              maxLength={3000}
              value={editing.text ?? ''}
              placeholder="Например: Новое видео — как поставить шейдеры в Hytpotchi за минуту!"
              onChange={(e) => setEditing({ ...editing, text: e.target.value })}
            />
            <small className="muted">{(editing.text ?? '').length} / 3000</small>
          </label>
          <label className="field">
            <span>Ссылка на видео (необязательно)</span>
            <input value={editing.link ?? ''} placeholder="https://youtu.be/…" onChange={(e) => setEditing({ ...editing, link: e.target.value.trim() })} />
          </label>
          <div className="field">
            <span>Куда</span>
            <div className="smm-channels">
              {CHANNELS.map((c) => (
                <label key={c} className="check">
                  <input
                    type="checkbox"
                    checked={(editing.channels ?? []).includes(c)}
                    onChange={(e) =>
                      setEditing({ ...editing, channels: e.target.checked ? [...(editing.channels ?? []), c] : (editing.channels ?? []).filter((x) => x !== c) })
                    }
                  />
                  {CHANNEL_NAMES[c]}
                </label>
              ))}
            </div>
          </div>
          <div className="row-actions">
            <button className="btn primary" disabled={saving || !(editing.text ?? '').trim() || !(editing.channels ?? []).length} onClick={() => void save(true)}>
              <IconSend size={15} /> {staff ? 'Сохранить и подготовить' : 'Отправить на одобрение'}
            </button>
            <button className="btn" disabled={saving || !(editing.text ?? '').trim()} onClick={() => void save(false)}>
              Сохранить черновик
            </button>
            <button className="btn ghost" disabled={saving} onClick={() => setEditing(null)}>
              Отмена
            </button>
          </div>
        </div>
      )}

      {!data ? (
        error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
      ) : !posts.length ? (
        <Empty icon={<IconMegaphone size={20} />} title="Постов пока нет" text="Первый пост появится здесь." />
      ) : (
        <>
          {[...review, ...rest].map((p) => (
            <div key={p.id} className={`smm-post ${p.status}`}>
              <div className="smm-post-head">
                <Avatar nick={p.author === AUTO_AUTHOR ? 'Hytpotchi' : p.author} />
                <strong>{p.author === AUTO_AUTHOR ? 'Hytpotchi · автопост' : p.author}</strong>
                <span className={`tag ${STATUS[p.status].strong ? 'strong' : ''}`}>{STATUS[p.status].label}</span>
                <span className="muted small">{date(p.publishedAt ?? p.updated)}</span>
              </div>
              <p className="smm-post-text">{p.text}</p>
              {p.link && (
                <a className="small" href={p.link} target="_blank" rel="noreferrer">
                  {p.link}
                </a>
              )}
              <div className="smm-post-channels">
                {p.channels.map((c) => {
                  const res = p.results?.[c]
                  return (
                    <span key={c} className={`tag ${res ? (res.ok ? '' : 'strong') : ''}`} title={res?.error}>
                      {res?.ok ? <IconCheck size={12} /> : res ? <IconX size={12} /> : null} {CHANNEL_NAMES[c]}
                      {res?.url && (
                        <a href={res.url} target="_blank" rel="noreferrer">
                          {' '}
                          открыть
                        </a>
                      )}
                    </span>
                  )
                })}
              </div>
              {p.channels.some((c) => p.results?.[c] && !p.results[c]!.ok) && (
                <ul className="smm-errors small">
                  {p.channels
                    .filter((c) => p.results?.[c] && !p.results[c]!.ok)
                    .map((c) => (
                      <li key={c}>
                        {CHANNEL_NAMES[c]}: {p.results![c]!.error}
                      </li>
                    ))}
                </ul>
              )}
              {p.status === 'rejected' && p.note && <p className="smm-note small">Комментарий: {p.note}</p>}
              <div className="row-actions">
                {(p.status === 'draft' || p.status === 'rejected') && (
                  <>
                    <button className="btn sm" disabled={saving} onClick={() => setEditing(p)}>
                      <IconPencil size={13} /> Изменить
                    </button>
                    <button className="btn sm" disabled={saving} onClick={() => void run('smm/submit', { id: p.id }, staff ? 'Готово к публикации' : 'Отправлено на одобрение')}>
                      <IconSend size={13} /> {staff ? 'Подготовить' : 'На одобрение'}
                    </button>
                  </>
                )}
                {staff && (p.status === 'review' || p.status === 'failed') && (
                  <ConfirmButton
                    question={`Опубликовать в ${p.channels.map((c) => CHANNEL_NAMES[c]).join(', ')}? Это увидят все подписчики.`}
                    yes="Опубликовать"
                    disabled={saving}
                    onConfirm={() => void run('smm/publish', { id: p.id }, 'Пост опубликован')}
                  >
                    <IconSend size={13} /> {p.status === 'failed' ? 'Повторить' : 'Опубликовать'}
                  </ConfirmButton>
                )}
                {staff && p.status === 'review' && (
                  <button className="btn sm" disabled={saving} onClick={() => setRejecting({ id: p.id, note: '' })}>
                    <IconX size={13} /> Вернуть
                  </button>
                )}
                {(staff || p.status === 'draft' || p.status === 'rejected') && p.status !== 'publishing' && (
                  <ConfirmButton question="Удалить пост? Из каналов он не удалится." yes="Удалить" disabled={saving} onConfirm={() => void run('smm/delete', { id: p.id }, 'Пост удалён')}>
                    <IconTrash size={13} />
                  </ConfirmButton>
                )}
              </div>
              {rejecting?.id === p.id && (
                <div className="smm-reject">
                  <input value={rejecting.note} maxLength={500} placeholder="Что поправить?" onChange={(e) => setRejecting({ id: p.id, note: e.target.value })} />
                  <button
                    className="btn sm primary"
                    disabled={saving}
                    onClick={() => void run('smm/reject', { id: p.id, note: rejecting.note }, 'Пост вернули автору').then(() => setRejecting(null))}
                  >
                    Вернуть
                  </button>
                  <button className="btn sm ghost" onClick={() => setRejecting(null)}>
                    Отмена
                  </button>
                </div>
              )}
            </div>
          ))}
        </>
      )}
    </section>
  )
}

// ---------- Каналы ----------

/** Автор автопостов на сервере (smm.ts) */
const AUTO_AUTHOR = '@auto'

interface Auto {
  announce: boolean
  release: boolean
  sale: boolean
  link: string
}

const AUTO_KINDS: [keyof Omit<Auto, 'link'>, string, string][] = [
  ['announce', 'Объявления', 'Объявление из «Админ» → «Объявление» сразу уходит в каналы'],
  ['release', 'Новые версии лаунчера', 'Пост, когда выходит новая версия (сервер проверяет раз в 5 минут)'],
  ['sale', 'Старт акций', 'Пост в первый день акции: название, скидка и до какого числа'],
]

function ChannelsPanel({ accountId, owner }: { accountId: string; owner: boolean }) {
  const toast = useStore((s) => s.toast)
  const { data, setData, error, load } = useCall<{ channels: Channels; auto?: Auto }>(accountId, 'smm/channels')
  const [form, setForm] = useState({ chat: '', webhook: '', group: '', token: '' })
  const [saving, setSaving] = useState(false)
  const [link, setLink] = useState('')
  useEffect(() => {
    if (data?.auto) setLink(data.auto.link)
  }, [data?.auto])

  async function saveAuto(patch: Partial<Auto>, done: string) {
    setSaving(true)
    try {
      const r = await api.adminCall<{ auto: Auto }>(accountId, 'smm/auto/set', { auto: patch })
      setData((d) => (d ? { ...d, auto: r.auto } : d))
      toast('success', done)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    if (data) setForm({ chat: data.channels.telegram?.chat ?? '', webhook: '', group: data.channels.vk?.group ?? '', token: '' })
  }, [data])

  async function save(channels: Record<string, unknown>, done: string) {
    setSaving(true)
    try {
      const r = await api.adminCall<{ channels: Channels }>(accountId, 'smm/channels/set', { channels })
      setData((d) => ({ ...d, channels: r.channels }))
      toast('success', done)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const c = data?.channels
  const state = (on: boolean, extra?: string) => <span className={`tag ${on ? '' : 'strong'}`}>{on ? `настроено${extra ? ` ${extra}` : ''}` : 'не настроено'}</span>

  return (
    <section className="settings-block">
      <PanelHead
        icon={<IconSend size={18} />}
        title="Каналы"
        hint={
          owner
            ? 'Куда уходят посты. Telegram — добавьте бота Hytpotchi администратором канала. Discord — «Настройки канала» → «Интеграция» → «Вебхуки» → «Скопировать URL». VK — id группы и ключ доступа администратора группы с правами wall и offline.'
            : 'Каналы настраивает владелец.'
        }
      />
      {!c ? (
        error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
      ) : (
        <div className="smm-channel-list">
          <div className="smm-channel">
            <strong>Telegram</strong> {state(!!c.telegram, c.telegram?.chat)}
            {owner && (
              <div className="smm-channel-form">
                <input value={form.chat} placeholder="@hytpotchi или -100…" onChange={(e) => setForm({ ...form, chat: e.target.value.trim() })} />
                <button className="btn sm" disabled={saving || !form.chat} onClick={() => void save({ telegram: { chat: form.chat } }, 'Telegram сохранён')}>
                  Сохранить
                </button>
                {c.telegram && (
                  <button className="btn sm ghost" disabled={saving} onClick={() => void save({ telegram: null }, 'Telegram отключён')}>
                    Отключить
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="smm-channel">
            <strong>Discord</strong> {state(!!c.discord, c.discord?.webhook)}
            {owner && (
              <div className="smm-channel-form">
                <input
                  value={form.webhook}
                  type="password"
                  autoComplete="off"
                  placeholder={c.discord ? 'Новый адрес вебхука (пусто — оставить)' : 'https://discord.com/api/webhooks/…'}
                  onChange={(e) => setForm({ ...form, webhook: e.target.value.trim() })}
                />
                <button className="btn sm" disabled={saving || !form.webhook} onClick={() => void save({ discord: { webhook: form.webhook } }, 'Discord сохранён')}>
                  Сохранить
                </button>
                {c.discord && (
                  <button className="btn sm ghost" disabled={saving} onClick={() => void save({ discord: null }, 'Discord отключён')}>
                    Отключить
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="smm-channel">
            <strong>VK</strong> {state(!!c.vk, c.vk ? `группа ${c.vk.group}` : undefined)}
            {owner && (
              <div className="smm-channel-form">
                <input value={form.group} placeholder="id группы, например 228000000" onChange={(e) => setForm({ ...form, group: e.target.value.trim() })} />
                <input
                  value={form.token}
                  type="password"
                  autoComplete="off"
                  placeholder={c.vk ? 'Новый ключ (пусто — оставить)' : 'Ключ доступа'}
                  onChange={(e) => setForm({ ...form, token: e.target.value.trim() })}
                />
                <button className="btn sm" disabled={saving || !form.group || (!c.vk && !form.token)} onClick={() => void save({ vk: { group: form.group, token: form.token } }, 'VK сохранён')}>
                  Сохранить
                </button>
                {c.vk && (
                  <button className="btn sm ghost" disabled={saving} onClick={() => void save({ vk: null }, 'VK отключён')}>
                    Отключить
                  </button>
                )}
              </div>
            )}
          </div>
          {data?.auto && (
            <div className="smm-channel">
              <strong>Автопосты</strong>
              <p className="smm-note small">Сами уходят во все настроенные каналы, без одобрения. Видны в списке постов выше.</p>
              {AUTO_KINDS.map(([k, name, hint]) => (
                <div key={k} className="setting-row">
                  <div>
                    <h3>{name}</h3>
                    <p className="muted small">{hint}</p>
                  </div>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={data.auto![k]}
                      disabled={!owner || saving}
                      onChange={(e) => void saveAuto({ [k]: e.target.checked }, e.target.checked ? `${name}: включено` : `${name}: выключено`)}
                    />
                    <span />
                  </label>
                </div>
              ))}
              {owner && (
                <div className="smm-channel-form">
                  <label className="field">
                    <span>Ссылка в постах о новой версии и акциях</span>
                    <input value={link} placeholder="https://… (пусто — страница выпуска на GitHub)" onChange={(e) => setLink(e.target.value.trim())} />
                  </label>
                  <button className="btn sm" disabled={saving || link === data.auto.link} onClick={() => void saveAuto({ link }, 'Ссылка сохранена')}>
                    Сохранить
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

// ---------- Блогеры ----------

/**
 * Блогеры. mode 'manage' — SMM: состав, код и процент (процент и код меняет владелец), без денег.
 * mode 'pay' — «Выплаты»: только те, кому начислено, сколько должны и «Отметить выплату» (canPay — владелец и бухгалтер).
 */
export function BloggersPanel({ accountId, owner, mode, canPay = false }: { accountId: string; owner: boolean; mode: 'manage' | 'pay'; canPay?: boolean }) {
  const payOnly = mode === 'pay'
  const toast = useStore((s) => s.toast)
  const { data, error, busy, load } = useCall<{ bloggers: BloggerView[] }>(accountId, 'smm/bloggers')
  const [nick, setNick] = useState('')
  const [saving, setSaving] = useState(false)
  const [open, setOpen] = useState<string | null>(null)

  async function run(action: string, body: Record<string, unknown>, done: string) {
    setSaving(true)
    try {
      await api.adminCall(accountId, action, body)
      toast('success', done)
      await load()
      return true
    } catch (e) {
      toast('error', (e as Error).message)
      return false
    } finally {
      setSaving(false)
    }
  }

  const all = data?.bloggers ?? []
  // В «Выплатах» — только те, кому что-то начислено или уже платили
  const list = payOnly ? all.filter((b) => b.owed > 0 || b.payouts.length > 0) : all
  const owedAll = list.reduce((n, b) => n + b.owed, 0)

  return (
    <section className="settings-block">
      <PanelHead
        icon={<IconUsers size={18} />}
        title="Блогеры"
        hint={
          payOnly
            ? 'Процент с покупок зрителей, которые ввели код блогера. Деньги переводите сами, здесь отмечаете выплату.'
            : 'Блогер продвигает Hytpotchi на своём канале. Его зрители вводят код в «Аккаунтах» (первые 30 дней после регистрации) — с их покупок блогеру начисляется процент. Начисления и выплаты — в разделе «Выплаты».'
        }
      >
        {payOnly && owedAll > 0 && <span className="tag strong">к выплате {money(owedAll)}</span>}
        <RefreshButton busy={busy} onClick={() => void load()} />
      </PanelHead>
      {!data ? (
        error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
      ) : !list.length ? (
        payOnly ? (
          <Empty icon={<IconUsers size={20} />} title="Блогерам пока ничего не начислено" />
        ) : (
          <Empty icon={<IconUsers size={20} />} title="Блогеров пока нет" text="Добавьте ник блогера ниже — у него появится свой код." />
        )
      ) : (
        <div className="admin-list">
          {list.map((b) => (
            <BloggerRow
              key={b.nick}
              b={b}
              owner={owner}
              payOnly={payOnly}
              canPay={canPay}
              open={open === b.nick}
              saving={saving}
              onToggle={() => setOpen(open === b.nick ? null : b.nick)}
              run={run}
            />
          ))}
        </div>
      )}
      {!payOnly && <NickSearch
        value={nick}
        onChange={setNick}
        onSubmit={() => void run('admins', { add: nick.trim(), role: 'promoter' }, `${nick.trim()} теперь блогер`).then((ok) => ok && setNick(''))}
        busy={saving}
        label="Добавить блогера"
        placeholder="Ник игрока"
      />}
    </section>
  )
}

function BloggerRow({
  b,
  owner,
  payOnly,
  canPay,
  open,
  saving,
  onToggle,
  run,
}: {
  b: BloggerView
  owner: boolean
  payOnly: boolean
  canPay: boolean
  open: boolean
  saving: boolean
  onToggle: () => void
  run: (action: string, body: Record<string, unknown>, done: string) => Promise<boolean>
}) {
  const [percent, setPercent] = useState(String(b.percent))
  const [code, setCode] = useState(b.code)
  const [pay, setPay] = useState('')
  const [note, setNote] = useState('')
  useEffect(() => {
    setPercent(String(b.percent))
    setCode(b.code)
  }, [b.percent, b.code])

  return (
    <div className="admin-item smm-blogger">
      <Avatar nick={b.nick} />
      <button className="admin-item-main link-like" onClick={onToggle}>
        <strong>{b.nick}</strong>
        <div className="muted small">
          код <b>{b.code || '—'}</b> · {b.percent}% · игроков {b.players} · покупок {b.sales} на {b.revenue.toLocaleString('ru-RU')} ₽
        </div>
      </button>
      {!b.active && <span className="tag">роль снята</span>}
      {payOnly && b.owed > 0 && <span className="tag strong">должны {money(b.owed)}</span>}
      {b.active && !payOnly && (
        <div className="admin-item-actions">
          <ConfirmButton question={`Убрать ${b.nick} из блогеров? Код перестанет работать, статистика останется.`} yes="Убрать" disabled={saving} onConfirm={() => void run('admins', { remove: b.nick.toLowerCase(), role: 'promoter' }, `${b.nick} больше не блогер`)}>
            <IconX size={14} /> Убрать
          </ConfirmButton>
        </div>
      )}
      {open && (
        <div className="smm-blogger-details">
          <BloggerStats b={b} />
          {((owner && !payOnly) || (payOnly && canPay && b.owed > 0)) && (
            <div className="smm-blogger-owner">
              {owner && !payOnly && <div className="smm-channel-form">
                <label className="field">
                  <span>Процент с покупок</span>
                  <input type="number" min={0} max={50} step={0.5} value={percent} onChange={(e) => setPercent(e.target.value)} />
                </label>
                <label className="field">
                  <span>Код</span>
                  <input value={code} maxLength={16} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''))} />
                </label>
                <button
                  className="btn sm"
                  disabled={saving || (Number(percent) === b.percent && code === b.code)}
                  onClick={() => void run('smm/blogger/set', { nick: b.nick, percent: Number(percent), code }, 'Сохранено')}
                >
                  Сохранить
                </button>
              </div>}
              {payOnly && canPay && b.owed > 0 && (
                <div className="smm-channel-form">
                  <label className="field">
                    <span>Выплачено, ₽</span>
                    <input type="number" min={0} step={0.01} value={pay} placeholder={(b.owed / 100).toFixed(2)} onChange={(e) => setPay(e.target.value)} />
                  </label>
                  <label className="field">
                    <span>Комментарий</span>
                    <input value={note} maxLength={200} placeholder="перевод на карту" onChange={(e) => setNote(e.target.value)} />
                  </label>
                  <ConfirmButton
                    question={`Отметить выплату ${Number(pay || b.owed / 100).toFixed(2)} ₽ блогеру ${b.nick}? Сами деньги переводите вы.`}
                    yes="Отметить"
                    disabled={saving}
                    onConfirm={() => void run('smm/payout', { nick: b.nick, sum: Number(pay || b.owed / 100), note }, 'Выплата отмечена').then((ok) => ok && setPay(''))}
                  >
                    <IconCheck size={14} /> Отметить выплату
                  </ConfirmButton>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** Цифры блогера: и в админке, и у самого блогера */
export function BloggerStats({ b }: { b: BloggerView }) {
  return (
    <div className="smm-stats">
      <div className="admin-tiles">
        <div className="admin-tile">
          <span className="muted small">Игроков по коду</span>
          <strong>{b.players}</strong>
        </div>
        <div className="admin-tile">
          <span className="muted small">Покупок</span>
          <strong>{b.sales}</strong>
        </div>
        <div className="admin-tile">
          <span className="muted small">Начислено</span>
          <strong>{money(b.earned)}</strong>
        </div>
        <div className="admin-tile">
          <span className="muted small">Выплачено</span>
          <strong>{money(b.paid)}</strong>
        </div>
      </div>
      {b.lastSales.length > 0 && (
        <>
          <h4>Последние покупки</h4>
          <ul className="smm-rows small">
            {b.lastSales.slice(0, 10).map((s, i) => (
              <li key={i}>
                <span className="muted">{date(s.at)}</span> {s.nick} — {s.sum} ₽ → <b>+{money(s.earn)}</b>
              </li>
            ))}
          </ul>
        </>
      )}
      {b.payouts.length > 0 && (
        <>
          <h4>Выплаты</h4>
          <ul className="smm-rows small">
            {b.payouts.slice(0, 10).map((p, i) => (
              <li key={i}>
                <span className="muted">{date(p.at)}</span> <b>{money(p.sum)}</b>
                {p.note ? ` — ${p.note}` : ''}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

/** «Админ» → «Продвижение» у самого блогера: свой код и статистика */
export function PromoAdmin({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const { data, error, busy, load } = useCall<{ blogger: BloggerView | null }>(accountId, 'smm/me')
  const b = data?.blogger

  return (
    <section className="settings-block">
      <PanelHead
        icon={<IconUsers size={18} />}
        title="Ваш код блогера"
        hint="Расскажите о Hytpotchi на своём канале и дайте зрителям код: его вводят в лаунчере во вкладке «Аккаунты» в первые 30 дней после регистрации. С покупок этих игроков вам начисляется процент; выплаты — по договорённости с владельцем."
      >
        <RefreshButton busy={busy} onClick={() => void load()} />
      </PanelHead>
      {!data ? (
        error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
      ) : !b ? (
        <Empty icon={<IconUsers size={20} />} title="Код ещё не создан" text="Попросите владельца или SMM-специалиста добавить вас в блогеры заново." />
      ) : (
        <>
          <div className="promo-code-box">
            <span className="muted">Код для зрителей</span>
            <strong className="promo-code">{b.code}</strong>
            <button
              className="btn sm"
              onClick={() => {
                void navigator.clipboard?.writeText(b.code)
                toast('success', 'Код скопирован')
              }}
            >
              <IconCopy size={13} /> Скопировать
            </button>
            <span className="tag">{b.percent}% с покупок</span>
          </div>
          {b.owed > 0 && <p className="small">К выплате: <b>{money(b.owed)}</b></p>}
          <BloggerStats b={b} />
          {b.recent.length > 0 && (
            <>
              <h4>Пришли по вашему коду</h4>
              <ul className="smm-rows small">
                {b.recent.slice(0, 20).map((r, i) => (
                  <li key={i}>
                    <span className="muted">{date(r.at)}</span> {r.nick}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  )
}
