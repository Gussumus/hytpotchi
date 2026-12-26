import { PublicAvatar } from '../components/PublicAvatar'
import { useState, type ReactNode } from 'react'
import { IconAlert, IconRefresh, IconSearch } from './Icons'
import { isPlusNick } from '../lib/badges'

/** Общие кусочки вкладки «Админ»: заголовки разделов, состояния, кнопки */

export function PanelHead({ icon, title, hint, children }: { icon: ReactNode; title: string; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="admin-panel-head">
      <div className="settings-title">
        {icon}
        <div>
          <h3>{title}</h3>
          {hint && <p className="muted">{hint}</p>}
        </div>
      </div>
      {children && <div className="admin-panel-actions">{children}</div>}
    </div>
  )
}

export function RefreshButton({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  return (
    <button className="btn ghost sm" disabled={busy} onClick={onClick}>
      {busy ? <span className="spinner xs" /> : <IconRefresh size={15} />}
      Обновить
    </button>
  )
}

export function Loading({ text = 'Загружаем…' }: { text?: string }) {
  return (
    <div className="admin-state" role="status">
      <span className="spinner" />
      <span>{text}</span>
    </div>
  )
}

export function Empty({ icon, title, text }: { icon: ReactNode; title: string; text?: string }) {
  return (
    <div className="admin-state">
      <span className="admin-state-icon">{icon}</span>
      <strong>{title}</strong>
      {text && <span className="small">{text}</span>}
    </div>
  )
}

export function Failed({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div className="admin-state bad" role="alert">
      <span className="admin-state-icon">
        <IconAlert size={20} />
      </span>
      <strong>Не удалось загрузить</strong>
      <span className="small">{error}</span>
      {onRetry && (
        <button className="btn ghost sm" onClick={onRetry}>
          <IconRefresh size={15} /> Повторить
        </button>
      )}
    </div>
  )
}

/** Кнопка опасного действия: сначала спрашивает «Точно?» прямо на месте */
export function ConfirmButton({
  children,
  question,
  yes = 'Да',
  disabled,
  onConfirm,
}: {
  children: ReactNode
  question: string
  yes?: string
  disabled?: boolean
  onConfirm: () => void
}) {
  const [ask, setAsk] = useState(false)
  if (ask)
    return (
      <span className="admin-confirm" role="group" aria-label={question}>
        <span>{question}</span>
        <button
          type="button"
          className="btn danger sm"
          disabled={disabled}
          onClick={() => {
            setAsk(false)
            onConfirm()
          }}
        >
          {yes}
        </button>
        <button type="button" className="btn ghost sm" onClick={() => setAsk(false)}>
          Нет
        </button>
      </span>
    )
  return (
    <button type="button" className="btn ghost sm danger-text" disabled={disabled} onClick={() => setAsk(true)}>
      {children}
    </button>
  )
}

/** Кружок с первой буквой ника */
export function Avatar({ nick, plus }: { nick: string; plus?: boolean }) {
  // Подписчик Plus — золотая рамка: plus от сервера, иначе кэш значков (его заполняет useMainBadges на экране)
  return (
    <span className={`admin-avatar ${(plus ?? isPlusNick(nick)) ? 'plus-frame' : ''}`} aria-hidden="true">
      <PublicAvatar key={nick} nick={nick}>{nick.slice(0, 1).toUpperCase()}</PublicAvatar>
    </span>
  )
}

/** Поле «Ник игрока» с кнопкой */
export function NickSearch({
  value,
  onChange,
  onSubmit,
  busy,
  label = 'Найти',
  placeholder = 'Ник игрока',
  children,
}: {
  value: string
  onChange: (v: string) => void
  onSubmit: () => void
  busy: boolean
  label?: string
  placeholder?: string
  /** Между полем и кнопкой — например, выбор роли */
  children?: ReactNode
}) {
  return (
    <form
      className="row admin-search"
      onSubmit={(e) => {
        e.preventDefault()
        if (value.trim()) onSubmit()
      }}
    >
      <div className="search-input grow">
        <IconSearch size={15} />
        <input placeholder={placeholder} value={value} maxLength={16} onChange={(e) => onChange(e.target.value)} aria-label={placeholder} spellCheck={false} />
      </div>
      {children}
      <button className="btn primary sm" type="submit" disabled={busy || !value.trim()}>
        {busy && <span className="spinner xs dark" />}
        {label}
      </button>
    </form>
  )
}
