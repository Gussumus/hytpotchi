import { useCallback, useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { ConfirmButton, Empty, Failed, Loading, PanelHead, RefreshButton } from './AdminUi'
import { IconCheck, IconImage, IconPlus, IconReceipt, IconTrash, IconX } from './Icons'
import { ThemeSwatch } from './ThemesShop'
import { Slider } from './AppearanceSettings'

/** Тема, как её видит дизайнер и админ (themes.ts → Theme) */
interface Theme {
  id: string
  name: string
  author: string
  authorName: string
  colors: { accent: string; bg: string; surface: string; text: string }
  dim: number
  blur: number
  bg: { mime: string; parts: number; size: number } | null
  status: 'draft' | 'review' | 'published' | 'rejected'
  price: number | null
  note?: string
  sales: number
}
interface Designer {
  nick: string
  percent: number
  /** копейки */
  earned: number
  paid: number
  sales: number
  payouts: { sum: number; note: string; by: string; at: number }[]
}

const STATUS: Record<Theme['status'], [string, string]> = {
  draft: ['черновик', 'pending'],
  review: ['ждёт рассмотрения', 'pending'],
  published: ['в магазине', 'succeeded'],
  rejected: ['на доработке', 'canceled'],
}

/** Как на сервере: части по 512 КБ, всего до 5 МБ */
const BG_PART = 512 * 1024
const MAX_BG = 5 * 1024 * 1024
const BG_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/webm']

const rub = (kop: number) => `${(kop / 100).toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ₽`

// ── Контраст (WCAG 2), как в themes.ts: сервер проверит так же ──
function lum(hex: string) {
  const ch = (i: number) => {
    const s = parseInt(hex.slice(i, i + 2), 16) / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * ch(1) + 0.7152 * ch(3) + 0.0722 * ch(5)
}
function contrast(a: string, b: string) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}
function problems(c: Theme['colors']): string[] {
  const out: string[] = []
  if (contrast(c.text, c.bg) < 4.5) out.push(`Текст сливается с фоном (${contrast(c.text, c.bg).toFixed(1)} из 4.5)`)
  if (contrast(c.text, c.surface) < 4.5) out.push(`Текст сливается с карточками (${contrast(c.text, c.surface).toFixed(1)} из 4.5)`)
  if (contrast(c.accent, c.bg) < 3) out.push(`Акцент плохо виден на фоне (${contrast(c.accent, c.bg).toFixed(1)} из 3)`)
  return out
}

/** Кусок файла → base64 без «data:…,» */
function chunk64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
    r.onerror = () => reject(new Error('Не удалось прочитать файл'))
    r.readAsDataURL(blob)
  })
}

const NEW: Omit<Theme, 'id' | 'author' | 'authorName' | 'status' | 'price' | 'sales'> = {
  name: '',
  colors: { accent: '#3ddc84', bg: '#0a0c10', surface: '#161a22', text: '#eef1f6' },
  dim: 35,
  blur: 0,
  bg: null,
}

/** «Темы» (ROADMAP 20, 36): дизайнер делает, админ ставит цену и публикует */
export function ThemesAdmin({ accountId, staff, owner, me }: { accountId: string; staff: boolean; owner: boolean; me: string }) {
  const toast = useStore((s) => s.toast)
  const [themes, setThemes] = useState<Theme[] | null>(null)
  const [designers, setDesigners] = useState<Designer[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<Theme | 'new' | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r = await api.adminCall<{ themes: Theme[]; designers: Designer[] }>(accountId, 'themes')
      setThemes(r.themes)
      setDesigners(r.designers)
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }, [accountId])
  useEffect(() => void load(), [load])

  const run = async (op: string, body: Record<string, unknown>, done: string) => {
    setBusy(true)
    try {
      const r = await api.adminCall<Record<string, unknown>>(accountId, op, body)
      toast('success', done)
      await load()
      return r
    } catch (e) {
      toast('error', (e as Error).message)
      return null
    } finally {
      setBusy(false)
    }
  }

  /** Сохранить тему, затем — если выбран — залить фон кусками */
  async function save(t: typeof NEW & { id?: string }, file: File | null, dropBg: boolean) {
    setBusy(true)
    try {
      const { theme } = await api.adminCall<{ theme: Theme }>(accountId, 'themes/save', {
        theme: { id: t.id, name: t.name, colors: t.colors, dim: t.dim, blur: t.blur },
      })
      if (file) {
        const parts = Math.ceil(file.size / BG_PART)
        for (let n = 0; n < parts; n++) {
          const data = await chunk64(file.slice(n * BG_PART, (n + 1) * BG_PART))
          await api.adminCall(accountId, 'themes/bg', { id: theme.id, mime: file.type, parts, n, size: file.size, data })
        }
      } else if (dropBg && theme.bg) {
        await api.adminCall(accountId, 'themes/bg', { id: theme.id, data: null })
      }
      toast('success', 'Тема сохранена')
      setEditing(null)
      await load()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const mine = designers.find((d) => d.nick === me.toLowerCase())

  return (
    <>
      <section className="admin-panel">
        <PanelHead
          icon={<IconImage size={16} />}
          title="Темы лаунчера"
          hint={staff ? 'Дизайнеры присылают темы — вы ставите цену и публикуете в магазин' : 'Сделайте тему и отправьте на рассмотрение — цену поставит админ'}
        >
          <RefreshButton busy={loading} onClick={() => void load()} />
          {editing === null && (
            <button className="btn primary sm" onClick={() => setEditing('new')}>
              <IconPlus size={14} /> Новая тема
            </button>
          )}
        </PanelHead>
        {!staff && mine && (
          <div className="row theme-earn">
            <span>
              Ваш процент: <strong>{mine.percent}%</strong>
            </span>
            <span>
              Продаж: <strong>{mine.sales}</strong>
            </span>
            <span>
              Начислено: <strong>{rub(mine.earned)}</strong>
            </span>
            <span>
              Выплачено: <strong>{rub(mine.paid)}</strong>
            </span>
          </div>
        )}
        {editing !== null && (
          <ThemeEditor
            initial={editing === 'new' ? null : editing}
            busy={busy}
            onCancel={() => setEditing(null)}
            onSave={(t, file, dropBg) => void save(t, file, dropBg)}
          />
        )}
        {error ? (
          <Failed error={error} onRetry={() => void load()} />
        ) : themes === null ? (
          <Loading />
        ) : themes.length === 0 ? (
          <Empty icon={<IconImage size={22} />} title="Тем пока нет" text={staff ? 'Назначьте дизайнера в «Команде» — его темы появятся здесь' : 'Нажмите «Новая тема»'} />
        ) : (
          <div className="admin-list">
            {themes.map((t) => (
              <ThemeRow
                key={t.id}
                t={t}
                staff={staff}
                mine={t.author === me.toLowerCase()}
                busy={busy}
                run={run}
                onEdit={() => setEditing(t)}
              />
            ))}
          </div>
        )}
      </section>
      {staff && <DesignersPanel accountId={accountId} owner={owner} canPay={owner} />}
    </>
  )
}

function ThemeRow({
  t,
  staff,
  mine,
  busy,
  run,
  onEdit,
}: {
  t: Theme
  staff: boolean
  mine: boolean
  busy: boolean
  run: (op: string, body: Record<string, unknown>, done: string) => Promise<unknown>
  onEdit: () => void
}) {
  const [label, cls] = STATUS[t.status]
  const [price, setPrice] = useState(String(t.price ?? 99))
  const [note, setNote] = useState('')
  const [rejecting, setRejecting] = useState(false)
  const p = Number(price)
  return (
    <div className="admin-item theme-row">
      <ThemeSwatch colors={t.colors} />
      <div className="admin-item-main">
        <div className="admin-item-title">
          <strong>{t.name}</strong> <span className="muted small">{t.authorName}</span>
        </div>
        <div className="muted small">
          {t.price ? `${t.price} ₽ · ` : ''}продаж: {t.sales}
          {t.bg ? ` · фон ${Math.round(t.bg.size / 1024)} КБ` : ' · без своего фона'}
        </div>
        {t.note && t.status === 'rejected' && <div className="small warn">Админ: {t.note}</div>}
        {rejecting ? (
          <div className="row mod-actions">
            <input value={note} maxLength={300} placeholder="Что поправить — дизайнер увидит" onChange={(x) => setNote(x.target.value)} />
            <button className="btn ghost sm" onClick={() => setRejecting(false)}>
              Отмена
            </button>
            <button
              className="btn danger sm"
              disabled={busy || note.trim().length < 3}
              onClick={() => void run('themes/reject', { id: t.id, note }, 'Вернули на доработку').then(() => setRejecting(false))}
            >
              Вернуть
            </button>
          </div>
        ) : (
          <div className="row mod-actions">
            {(mine || staff) && t.status !== 'published' && (
              <button className="btn ghost sm" disabled={busy} onClick={onEdit}>
                Изменить
              </button>
            )}
            {mine && (t.status === 'draft' || t.status === 'rejected') && (
              <button className="btn sm" disabled={busy} onClick={() => void run('themes/submit', { id: t.id }, 'Отправлено на рассмотрение')}>
                <IconCheck size={14} /> На рассмотрение
              </button>
            )}
            {staff && t.status === 'review' && (
              <>
                <label className="theme-price">
                  <input type="number" min={1} max={10000} value={price} onChange={(e) => setPrice(e.target.value)} aria-label="Цена, ₽" /> ₽
                </label>
                <button
                  className="btn sm"
                  disabled={busy || !(Number.isInteger(p) && p >= 1 && p <= 10000)}
                  onClick={() => void run('themes/publish', { id: t.id, price: p }, `«${t.name}» в магазине за ${p} ₽`)}
                >
                  <IconCheck size={14} /> Опубликовать
                </button>
                <button className="btn ghost sm" disabled={busy} onClick={() => setRejecting(true)}>
                  <IconX size={14} /> На доработку…
                </button>
              </>
            )}
            {staff && t.status === 'published' && (
              <ConfirmButton question={`Снять «${t.name}» с продажи? Купившие её сохранят`} yes="Снять" disabled={busy} onConfirm={() => void run('themes/unpublish', { id: t.id }, 'Снято с продажи')}>
                Снять с продажи
              </ConfirmButton>
            )}
            <span className="spacer" />
            {(mine || staff) && t.status !== 'published' && t.sales === 0 && (
              <ConfirmButton question={`Удалить «${t.name}»?`} yes="Удалить" disabled={busy} onConfirm={() => void run('themes/remove', { id: t.id }, 'Удалено')}>
                <IconTrash size={14} />
              </ConfirmButton>
            )}
          </div>
        )}
      </div>
      <span className={`admin-status ${cls}`}>{label}</span>
    </div>
  )
}

/** Редактор темы с живым предпросмотром и проверкой контраста */
function ThemeEditor({
  initial,
  busy,
  onSave,
  onCancel,
}: {
  initial: Theme | null
  busy: boolean
  onSave: (t: typeof NEW & { id?: string }, file: File | null, dropBg: boolean) => void
  onCancel: () => void
}) {
  const toast = useStore((s) => s.toast)
  const [t, setT] = useState({ ...(initial ?? NEW), colors: { ...(initial ?? NEW).colors } })
  const [file, setFile] = useState<File | null>(null)
  const [dropBg, setDropBg] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  useEffect(() => {
    if (!file) return setPreview(null)
    const url = URL.createObjectURL(file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  const bad = problems(t.colors)
  const video = file?.type.startsWith('video/')
  const color = (key: keyof Theme['colors'], label: string) => (
    <label className="theme-color">
      <input type="color" value={t.colors[key]} onChange={(e) => setT({ ...t, colors: { ...t.colors, [key]: e.target.value } })} />
      <span>
        {label}
        <span className="muted small"> {t.colors[key]}</span>
      </span>
    </label>
  )

  function pick(f: File | undefined) {
    if (!f) return
    if (!BG_TYPES.includes(f.type)) return toast('error', 'Фон: JPEG, PNG, WebP, GIF, MP4 или WebM')
    if (f.size > MAX_BG) return toast('error', `Фон — не больше 5 МБ, а этот ${(f.size / 1048576).toFixed(1)} МБ`)
    setFile(f)
    setDropBg(false)
  }

  return (
    <div className="theme-editor">
      <div className="theme-editor-form">
        <label className="field">
          <span>Название</span>
          <input value={t.name} maxLength={40} placeholder="Например, «Северное сияние»" onChange={(e) => setT({ ...t, name: e.target.value })} />
        </label>
        <div className="theme-colors">
          {color('bg', 'Фон')}
          {color('surface', 'Карточки')}
          {color('text', 'Текст')}
          {color('accent', 'Акцент')}
        </div>
        <Slider label="Затемнение фона" value={t.dim} min={0} max={80} unit="%" onChange={(dim) => setT({ ...t, dim })} />
        <Slider label="Размытие фона" value={t.blur} min={0} max={20} unit=" px" onChange={(blur) => setT({ ...t, blur })} />
        <div className="row">
          <label className="btn ghost sm">
            <IconImage size={14} /> {file ? file.name : t.bg && !dropBg ? 'Заменить фон…' : 'Свой фон…'}
            <input type="file" hidden accept={BG_TYPES.join(',')} onChange={(e) => pick(e.target.files?.[0])} />
          </label>
          {(file || (t.bg && !dropBg)) && (
            <button
              className="btn ghost sm"
              onClick={() => {
                setFile(null)
                setDropBg(true)
              }}
            >
              Без фона
            </button>
          )}
          <span className="muted small">картинка, GIF или видео до 5 МБ</span>
        </div>
        {bad.length > 0 && (
          <ul className="theme-problems">
            {bad.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        )}
        <div className="row">
          <button className="btn ghost sm" onClick={onCancel}>
            Отмена
          </button>
          <button
            className="btn primary sm"
            disabled={busy || bad.length > 0 || t.name.trim().length < 2}
            onClick={() => onSave({ ...t, id: initial?.id }, file, dropBg)}
          >
            {busy ? <span className="spinner xs" /> : <IconCheck size={14} />} Сохранить
          </button>
        </div>
      </div>
      <ThemePreview t={t} image={video ? null : preview} video={video ? preview : null} />
    </div>
  )
}

/** Предпросмотр: кусочек лаунчера в цветах темы */
function ThemePreview({ t, image, video }: { t: typeof NEW; image: string | null; video: string | null }) {
  const c = t.colors
  return (
    <div className="theme-preview" style={{ background: c.bg, color: c.text }}>
      {(image || video) && (
        <div className="theme-preview-bg" style={{ filter: `blur(${t.blur}px)` }}>
          {video ? <video src={video} autoPlay muted loop playsInline /> : <img src={image!} alt="" />}
        </div>
      )}
      <div className="theme-preview-dim" style={{ background: `rgba(0,0,0,${(image || video ? t.dim : 0) / 100})` }} />
      <div className="theme-preview-ui">
        <div className="theme-preview-side" style={{ background: `${c.bg}cc` }}>
          <i style={{ background: c.accent }} />
          <i style={{ background: c.text, opacity: 0.4 }} />
          <i style={{ background: c.text, opacity: 0.4 }} />
        </div>
        <div className="theme-preview-main">
          <strong>{t.name || 'Название темы'}</strong>
          <div className="theme-preview-card" style={{ background: c.surface }}>
            <span>Сборка «Выживание»</span>
            <span style={{ color: `color-mix(in srgb, ${c.text}, ${c.bg} 38%)` }}>1.20.1 · Fabric</span>
            <button style={{ background: c.accent, color: lum(c.accent) > 0.32 ? '#06140d' : '#fff' }}>Играть</button>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Дизайнеры: процент с продаж (владелец), начисления и выплаты (владелец, бухгалтер) */
export function DesignersPanel({ accountId, owner, canPay }: { accountId: string; owner: boolean; canPay: boolean }) {
  const toast = useStore((s) => s.toast)
  const [list, setList] = useState<Designer[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [nick, setNick] = useState('')
  const [percent, setPercent] = useState('20')
  const [pay, setPay] = useState<{ nick: string; sum: string; note: string } | null>(null)

  const load = useCallback(async () => {
    try {
      setList((await api.adminCall<{ designers: Designer[] }>(accountId, 'themes/designers')).designers)
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [accountId])
  useEffect(() => void load(), [load])

  const run = async (op: string, body: Record<string, unknown>, done: string) => {
    setBusy(true)
    try {
      await api.adminCall(accountId, op, body)
      toast('success', done)
      await load()
      return true
    } catch (e) {
      toast('error', (e as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="admin-panel">
      <PanelHead icon={<IconReceipt size={16} />} title="Дизайнеры тем" hint="Процент с каждой продажи темы. Выплаты — вручную, здесь только отмечаются" />
      {owner && (
        <form
          className="row theme-percent"
          onSubmit={(e) => {
            e.preventDefault()
            void run('themes/percent', { nick: nick.trim(), percent: Number(percent) }, `${nick.trim()}: ${percent}% с продаж`).then((ok) => ok && setNick(''))
          }}
        >
          <input value={nick} placeholder="Ник дизайнера" maxLength={16} onChange={(e) => setNick(e.target.value)} />
          <input type="number" min={0} max={90} step={0.5} value={percent} onChange={(e) => setPercent(e.target.value)} aria-label="Процент" />
          <span>%</span>
          <button className="btn sm" disabled={busy || !/^[A-Za-z0-9_]{3,16}$/.test(nick.trim())}>
            Задать процент
          </button>
        </form>
      )}
      {error ? (
        <Failed error={error} onRetry={() => void load()} />
      ) : list === null ? (
        <Loading />
      ) : list.length === 0 ? (
        <p className="muted small">Пока никому не задан процент — продажи тем дизайнерам не начисляются.</p>
      ) : (
        <div className="admin-list">
          {list.map((d) => {
            const owed = d.earned - d.paid
            return (
              <div key={d.nick} className="admin-item">
                <div className="admin-item-main">
                  <div className="admin-item-title">
                    <strong>{d.nick}</strong> <span className="muted small">{d.percent}% с продаж</span>
                  </div>
                  <div className="muted small">
                    продаж: {d.sales} · начислено {rub(d.earned)} · выплачено {rub(d.paid)} · <strong>к выплате {rub(owed)}</strong>
                  </div>
                  {d.payouts.slice(0, 3).map((p) => (
                    <div key={p.at} className="muted small">
                      {new Date(p.at).toLocaleDateString('ru-RU')} — {rub(p.sum)} ({p.by}){p.note ? `: ${p.note}` : ''}
                    </div>
                  ))}
                  {pay?.nick === d.nick && (
                    <form
                      className="row mod-actions"
                      onSubmit={(e) => {
                        e.preventDefault()
                        void run('themes/payout', { nick: d.nick, sum: Number(pay.sum), note: pay.note }, `Выплата ${d.nick} отмечена`).then((ok) => ok && setPay(null))
                      }}
                    >
                      <input type="number" min={0.01} step={0.01} value={pay.sum} onChange={(e) => setPay({ ...pay, sum: e.target.value })} aria-label="Сумма, ₽" />
                      <input value={pay.note} maxLength={200} placeholder="Как выплачено" onChange={(e) => setPay({ ...pay, note: e.target.value })} />
                      <button type="button" className="btn ghost sm" onClick={() => setPay(null)}>
                        Отмена
                      </button>
                      <button className="btn sm" disabled={busy || !(Number(pay.sum) > 0) || Number(pay.sum) * 100 > owed + 0.5}>
                        Отметить
                      </button>
                    </form>
                  )}
                </div>
                {canPay && owed > 0 && pay?.nick !== d.nick && (
                  <button className="btn ghost sm" onClick={() => setPay({ nick: d.nick, sum: String(owed / 100), note: '' })}>
                    Выплатить…
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
