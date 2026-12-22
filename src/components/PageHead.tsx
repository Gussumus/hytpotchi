import type { ReactNode } from 'react'

/**
 * Шапка экрана: иконка, заголовок, подзаголовок и действия справа.
 * Одинаковая на всех вкладках — так экраны узнаются с первого взгляда.
 */
export function PageHead({
  icon,
  title,
  subtitle,
  children,
}: {
  icon?: ReactNode
  title: ReactNode
  subtitle?: ReactNode
  /** Кнопки справа */
  children?: ReactNode
}) {
  return (
    <div className="page-head">
      <div className="page-head-main">
        {icon && (
          <span className="page-head-icon" aria-hidden="true">
            {icon}
          </span>
        )}
        <div>
          <h1>{title}</h1>
          {subtitle && <p className="muted">{subtitle}</p>}
        </div>
      </div>
      {children && <div className="page-head-actions">{children}</div>}
      {icon && (
        <span className="page-head-mark" aria-hidden="true">
          {icon}
        </span>
      )}
    </div>
  )
}

/** Пустой список или экран: иконка, короткий заголовок, пояснение и, если есть, действие */
export function EmptyState({
  icon,
  title,
  children,
  action,
  small,
}: {
  icon?: ReactNode
  title?: string
  children?: ReactNode
  action?: ReactNode
  small?: boolean
}) {
  return (
    <div className={`empty-state ${small ? 'small' : ''}`}>
      {icon}
      {title && <h3>{title}</h3>}
      {children && <p className="muted">{children}</p>}
      {action}
    </div>
  )
}
