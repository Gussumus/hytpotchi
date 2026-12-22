import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { Empty, Failed, Loading, PanelHead, RefreshButton } from './AdminUi'
import { IconAlert, IconCheck, IconClock, IconSearch } from './Icons'

export interface JournalEntry {
  id: number
  at: number
  by: string
  role: string
  op: string
  target: string | null
  details: string
  before: string | null
  ok: boolean
  error: string | null
  source: string
}

/** Действия админки простыми словами */
const OPS: Record<string, string> = {
  'support/reply': 'Ответ в поддержке',
  'support/escalate': 'Передал обращение админу',
  'support/close': 'Закрыл обращение',
  'support/block': 'Блокировка в поддержке',
  admins: 'Команда: роли',
  'player/rename': 'Переименовал игрока',
  'player/ban': 'Заблокировал игрока',
  'player/unban': 'Разблокировал игрока',
  'player/link-microsoft': 'Привязал лицензию',
  'payment/recheck': 'Перепроверил счёт',
  'payment/refund': 'Начал возврат денег',
  'payment/refund/done': 'Подтвердил возврат денег',
  'payment/refund/cancel': 'Отменил возврат денег',
  'shop/refund': 'Возврат денег завершён',
  announce: 'Объявление',
  'sales/save': 'Скидки: акция сохранена',
  'sales/delete': 'Скидки: акция удалена',
  'sales/holiday': 'Скидки: праздник вкл/выкл',
  'polls/save': 'Опрос: запустить',
  'polls/close': 'Опрос: закончить',
  'polls/remove': 'Опрос: удалить',
  'sales/window': 'Скидки: даты продажи предмета',
  'sales/set': 'Скидки: набор сохранён',
  'sales/unset': 'Скидки: набор удалён',
  'holiday/set': 'Праздничное оформление',
  'server/backup': 'Сделал копию данных',
  'server/link': 'Скачал копию данных',
  'server/test': 'Пробное сообщение в Telegram',
  'models/save': '3D-модель сохранена',
  'models/delete': '3D-модель удалена',
  'models/submit': '3D-модель на рассмотрение',
  'models/approve': '3D-модель одобрена',
  'models/reject': '3D-модель отклонена',
  'models/wear': '3D-модель: примерка',
  cosmetics: 'Выдал / забрал косметику',
  'picks/save': '«Рекомендуем»: подборка изменена',
}

const SOURCES: Record<string, string> = { launcher: 'лаунчер', telegram: 'Telegram' }
const ROLE_NAMES: Record<string, string> = {
  owner: 'владелец',
  admin: 'админ',
  support: 'поддержка',
  modeler: 'модельер',
  smm: 'SMM',
  promoter: 'блогер',
  moderator: 'модератор',
  serveradmin: 'админ серверов',
  accountant: 'бухгалтер',
  designer: 'дизайнер',
  organizer: 'организатор',
  partner: 'партнёр',
  server: 'сервер',
}

const when = (ms: number) =>
  new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/**
 * «Админ» → «Журнал» (только владельцу): кто из команды что сделал, над кем, как было, получилось ли.
 * Записи делает сервер сам — из админки их не изменить и не удалить.
 */
export function JournalAdmin({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const [entries, setEntries] = useState<JournalEntry[] | null>(null)
  const [next, setNext] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  // Фильтры (ROADMAP 32): по человеку и по роли
  const [who, setWho] = useState('')
  const [roleFilter, setRoleFilter] = useState('')

  async function load(more = false) {
    setBusy(true)
    try {
      const r = await api.adminCall<{ entries: JournalEntry[]; next: number | null }>(accountId, 'journal', more && next ? { before: next } : {})
      setEntries((prev) => (more && prev ? [...prev, ...r.entries] : r.entries))
      setNext(r.next)
      setError(null)
    } catch (e) {
      if (entries) toast('error', (e as Error).message)
      else setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- один раз при открытии
  }, [accountId])

  // Поиск по нику админа, игроку или действию
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!entries) return entries
    return entries.filter(
      (e) =>
        (!who || e.by === who) &&
        (!roleFilter || e.role === roleFilter) &&
        (!q || [e.by, e.target ?? '', OPS[e.op] ?? e.op, e.op, e.details].some((s) => s.toLowerCase().includes(q))),
    )
  }, [entries, query, who, roleFilter])
  const people = useMemo(() => [...new Set((entries ?? []).map((e) => e.by))].sort(), [entries])
  const roles = useMemo(() => [...new Set((entries ?? []).map((e) => e.role))], [entries])

  return (
    <section className="settings-block">
      <PanelHead
        icon={<IconClock size={18} />}
        title="Журнал действий"
        hint="Что делала команда: кто, когда, над кем, как было и получилось ли. Видят владелец и админы. Записи нельзя изменить или удалить; хранятся последние 1000."
      >
        <RefreshButton busy={busy} onClick={() => void load()} />
      </PanelHead>
      {!shown ? (
        error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
      ) : (
        <>
          <div className="row admin-search">
            <div className="search-input grow">
              <IconSearch size={15} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Ник админа или игрока, действие…"
                aria-label="Поиск по журналу"
                spellCheck={false}
              />
            </div>
            <select className="admin-role-select" value={who} onChange={(e) => setWho(e.target.value)} aria-label="Кто">
              <option value="">Все люди</option>
              {people.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <select className="admin-role-select" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} aria-label="Роль">
              <option value="">Все роли</option>
              {roles.map((r) => (
                <option key={r} value={r}>
                  {ROLE_NAMES[r] ?? r}
                </option>
              ))}
            </select>
          </div>
          {shown.length === 0 ? (
            <Empty icon={<IconClock size={20} />} title={query ? 'Ничего не нашлось' : 'Пока пусто'} text={query ? undefined : 'Здесь появятся действия команды в админке.'} />
          ) : (
            <div className="admin-list journal-list">
              {shown.map((e) => (
                <div key={e.id} className={`admin-item journal-item ${e.ok ? '' : 'bad'}`}>
                  <div className="admin-item-main">
                    <strong>
                      {OPS[e.op] ?? e.op}
                      {e.target && <span className="muted"> · {e.target}</span>}
                    </strong>
                    <div className="muted small">
                      {when(e.at)} · {e.by} ({ROLE_NAMES[e.role] ?? e.role}) · {SOURCES[e.source] ?? e.source}
                    </div>
                    {e.before !== null && <div className="small journal-diff">Было: {e.before}</div>}
                    <div className="small journal-diff">Запрос: {e.details}</div>
                    {!e.ok && <div className="small journal-error">Не получилось: {e.error}</div>}
                  </div>
                  {e.ok ? <IconCheck size={16} /> : <IconAlert size={16} />}
                </div>
              ))}
            </div>
          )}
          {next !== null && !query && (
            <button className="btn ghost sm" disabled={busy} onClick={() => void load(true)}>
              Показать ещё
            </button>
          )}
        </>
      )}
    </section>
  )
}
