import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { ConfirmButton, Empty, Failed, Loading, NickSearch, PanelHead, RefreshButton } from './AdminUi'
import { IconCheck, IconImage, IconShield } from './Icons'

/** Жалоба на скриншот (ROADMAP 33) — как присылает сервер */
interface Report {
  id: string
  owner: string
  ownerNick: string
  shot: string
  byNick: string
  reason: string
  at: number
  status: 'open' | 'ok' | 'removed' | 'removed_ban'
  closedBy?: string
  closedAt?: number
  /** Открытых жалоб на этого игрока / всего жалоб на него */
  openOnOwner?: number
  totalOnOwner?: number
  parts?: number | null
  thumbParts?: number | null
}

interface Queue {
  open: Report[]
  closed: Report[]
  myBans: { nick: string; until: number; reason: string; at: number }[]
}

const CLOSED: Record<Report['status'], string> = {
  open: 'ждёт',
  ok: 'всё в порядке',
  removed: 'скриншот убран',
  removed_ban: 'убран + запрет на 7 дней',
}

const TERMS = [
  { label: '1 час', hours: 1 },
  { label: '1 день', hours: 24 },
  { label: '7 дней', hours: 168 },
]

const when = (ms: number) => new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** Картинка из жалобы, собранная из кусков (каждый ответ меньше 16 КБ — см. shots.ts) */
async function loadReportShot(accountId: string, r: Report, kind: 't' | 'f') {
  const parts = kind === 't' ? r.thumbParts : r.parts
  if (!parts) return null
  let bin = ''
  for (let n = 0; n < parts; n++) {
    const x = await api.adminCall<{ data: string }>(accountId, 'moderation/shot', { id: r.id, kind, n })
    bin += atob(x.data)
  }
  const mime = bin.startsWith('<svg') ? 'image/svg+xml' : 'image/jpeg'
  return `data:${mime};base64,${btoa(bin)}`
}

function ReportCard({ accountId, report: r, me, onDone }: { accountId: string; report: Report; me: string; onDone: (q: Queue) => void }) {
  const toast = useStore((s) => s.toast)
  const [thumb, setThumb] = useState<string | null>(null)
  const [full, setFull] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const own = r.ownerNick.toLowerCase() === me.toLowerCase()

  useEffect(() => {
    let alive = true
    loadReportShot(accountId, r, 't')
      .then((u) => alive && setThumb(u))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [accountId, r])

  async function resolve(action: 'ok' | 'remove' | 'remove_ban') {
    setBusy(true)
    try {
      const q = await api.adminCall<Queue>(accountId, 'moderation/resolve', { id: r.id, action })
      toast('success', action === 'ok' ? 'Жалоба закрыта' : action === 'remove' ? 'Скриншот убран' : 'Скриншот убран, загрузка запрещена на 7 дней')
      onDone(q)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function openFull() {
    try {
      setFull(await loadReportShot(accountId, r, 'f'))
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }

  return (
    <div className={`admin-item mod-report ${(r.openOnOwner ?? 0) >= 3 ? 'hot' : ''}`}>
      <button className="mod-thumb" onClick={() => void openFull()} disabled={!thumb} title="Открыть целиком">
        {thumb ? <img src={full ?? thumb} alt="Скриншот из жалобы" /> : r.parts === null ? <span className="muted small">убран</span> : <IconImage size={20} />}
      </button>
      <div className="admin-item-main">
        <div className="admin-item-title">
          <strong>{r.ownerNick}</strong>
          {(r.openOnOwner ?? 0) >= 3 && <span className="admin-status canceled">{r.openOnOwner} жалобы сейчас</span>}
        </div>
        <div className="small">{r.reason ? `«${r.reason}»` : 'без причины'}</div>
        <div className="muted small">
          пожаловался {r.byNick} · {when(r.at)} · всего жалоб на игрока: {r.totalOnOwner ?? 1}
        </div>
        {own ? (
          <div className="muted small">Это жалоба на ваш скриншот — её разберёт другой модератор или админ.</div>
        ) : (
          <div className="row mod-actions">
            <button className="btn ghost sm" disabled={busy} onClick={() => void resolve('ok')}>
              <IconCheck size={14} /> Всё в порядке
            </button>
            <ConfirmButton question={`Убрать скриншот ${r.ownerNick}?`} yes="Убрать" disabled={busy} onConfirm={() => void resolve('remove')}>
              Убрать скриншот
            </ConfirmButton>
            <ConfirmButton question={`Убрать и запретить ${r.ownerNick} загружать скриншоты 7 дней?`} yes="Убрать и запретить" disabled={busy} onConfirm={() => void resolve('remove_ban')}>
              Убрать и запретить на 7 дней
            </ConfirmButton>
          </div>
        )}
      </div>
    </div>
  )
}

/** Временная блокировка модератора: 1 ч, 1 д или 7 д, причина обязательна; свою можно снять раньше */
function TempBan({ accountId, myBans, onDone }: { accountId: string; myBans: Queue['myBans']; onDone: () => void }) {
  const toast = useStore((s) => s.toast)
  const [nick, setNick] = useState('')
  const [reason, setReason] = useState('')
  const [hours, setHours] = useState(24)
  const [busy, setBusy] = useState(false)

  async function run(op: 'moderation/ban' | 'moderation/unban', target: string) {
    setBusy(true)
    try {
      await api.adminCall(accountId, op, op === 'moderation/ban' ? { nick: target, reason: reason.trim(), hours } : { nick: target })
      toast('success', op === 'moderation/ban' ? `${target} заблокирован на ${TERMS.find((t) => t.hours === hours)?.label}` : `${target} разблокирован`)
      if (op === 'moderation/ban') {
        setNick('')
        setReason('')
      }
      onDone()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-block">
      <PanelHead icon={<IconShield size={18} />} title="Временная блокировка" hint="1 час, 1 день или 7 дней. Игрок увидит причину и срок. Бессрочно блокируют админы и поддержка. Сотрудников блокирует только владелец." />
      <label className="field">
        <span>Причина — игрок её увидит</span>
        <input value={reason} maxLength={300} placeholder="Например: оскорбления в описании скриншота" onChange={(e) => setReason(e.target.value)} />
      </label>
      <div className="chips">
        {TERMS.map((t) => (
          <button key={t.hours} className={`chip ${hours === t.hours ? 'on' : ''}`} onClick={() => setHours(t.hours)}>
            {t.label}
          </button>
        ))}
      </div>
      <NickSearch value={nick} onChange={setNick} onSubmit={() => reason.trim().length >= 3 && void run('moderation/ban', nick.trim())} busy={busy} label="Заблокировать" placeholder="Ник игрока" />
      {reason.trim().length < 3 && nick.trim() && <p className="muted small">Сначала напишите причину.</p>}
      {myBans.length > 0 && (
        <div className="admin-list">
          {myBans.map((b) => (
            <div key={b.nick} className="admin-item">
              <div className="admin-item-main">
                <strong>{b.nick}</strong>
                <div className="muted small">
                  до {when(b.until)} · {b.reason}
                </div>
              </div>
              <button className="btn ghost sm" disabled={busy} onClick={() => void run('moderation/unban', b.nick)}>
                Снять раньше
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

/** «Админ» → «Модерация» (ROADMAP 33): жалобы на скриншоты и временные блокировки */
export function ModerationAdmin({ accountId, me }: { accountId: string; me: string }) {
  const [q, setQ] = useState<Queue | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    setBusy(true)
    try {
      setQ(await api.adminCall<Queue>(accountId, 'moderation/reports'))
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
    <>
      <section className="settings-block">
        <PanelHead icon={<IconImage size={18} />} title="Жалобы на скриншоты" hint="Друзья жалуются на скриншоты в профиле. Игроки с тремя и больше жалобами — наверху. Решение закрывает все жалобы на этот скриншот.">
          <RefreshButton busy={busy} onClick={() => void load()} />
        </PanelHead>
        {!q ? (
          error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
        ) : q.open.length === 0 ? (
          <Empty icon={<IconCheck size={20} />} title="Жалоб нет" text="Новые появятся здесь." />
        ) : (
          <div className="admin-list">
            {q.open.map((r) => (
              <ReportCard key={r.id} accountId={accountId} report={r} me={me} onDone={(x) => setQ((old) => ({ ...x, myBans: old?.myBans ?? [] }))} />
            ))}
          </div>
        )}
        {q && q.closed.length > 0 && (
          <details className="mod-closed">
            <summary className="muted small">Разобранные ({q.closed.length})</summary>
            <div className="admin-list">
              {q.closed.map((r) => (
                <div key={r.id} className="admin-item">
                  <div className="admin-item-main">
                    <strong>{r.ownerNick}</strong> <span className="muted small">— {CLOSED[r.status]}</span>
                    <div className="muted small">
                      {r.closedBy} · {r.closedAt ? when(r.closedAt) : ''} · жалоба от {r.byNick}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </details>
        )}
      </section>
      {q && <TempBan accountId={accountId} myBans={q.myBans ?? []} onDone={() => void load()} />}
    </>
  )
}
