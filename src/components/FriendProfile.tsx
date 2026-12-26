import { PublicAvatar } from '../components/PublicAvatar'
import { useEffect, useMemo, useState } from 'react'
import { api } from '../lib/ipc'
import type { CosmeticDef, Friend, FriendProfile as Profile, ProfileShot } from '../lib/types'
import { hashString, ACCENTS } from '../lib/format'
import { Modal } from './Modal'
import { SkinViewer3D } from './SkinViewer3D'
import { CosmeticThumb } from './CosmeticThumb'
import { BadgeMark } from './Badges'
import { ProfileShots, ShotImage } from './ProfileShots'
import { IconClock, IconCrown, IconImage, IconPlay, IconSend, IconShirt, IconStar } from './Icons'

/**
 * Профиль друга в лаунчере — как страница ?u=<ник> на сайте: персонаж в 3D со скином, плащом и
 * надетой косметикой, оформление Plus (фон, подпись, золотой ник), значки, достижения, скриншоты
 * и статистика. Данные — GET /api/profile/<ник>/card (одним запросом), скриншоты — как в ProfileShots.
 */

const BG_IDS = new Set(['aurora', 'sunset', 'night', 'forest', 'nether', 'end'])

function plural(n: number, one: string, few: string, many: string) {
  const m10 = n % 10
  const m100 = n % 100
  if (m10 === 1 && m100 !== 11) return one
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few
  return many
}

const dateRu = (t: number) => new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })

function since(created: number) {
  const days = Math.max(1, Math.floor((Date.now() - created) / 86_400_000))
  if (days < 60) return `${days} ${plural(days, 'день', 'дня', 'дней')}`
  const months = Math.floor(days / 30)
  if (months < 24) return `${months} ${plural(months, 'месяц', 'месяца', 'месяцев')}`
  const years = Math.floor(days / 365)
  return `${years} ${plural(years, 'год', 'года', 'лет')}`
}

/** Цвета карточки предмета — как в «Косметике» */
function swatch(c: CosmeticDef): string[] {
  const colors = [...new Set(c.parts.map((p) => p.color))].slice(0, 4)
  return colors.length ? colors : ['#8a8f98']
}

/** Каталог косметики — один раз на окно лаунчера (надетое показываем по id) */
let catalogCache: Promise<CosmeticDef[]> | null = null
function catalog(): Promise<CosmeticDef[]> {
  if (!catalogCache) {
    catalogCache = api.cosmeticsCatalog().then((c) => c.items)
    catalogCache.catch(() => (catalogCache = null))
  }
  return catalogCache
}

export function FriendProfile({
  friend,
  nick,
  status,
  onClose,
  onJoin,
  onInvite,
}: {
  /** Друг из списка (есть id — видны скриншоты, онлайн и чем занят); нет — только публичный профиль */
  friend?: Friend
  nick: string
  /** Строка «чем занят» из списка друзей */
  status?: string
  onClose: () => void
  onJoin?: () => void
  onInvite?: () => void
}) {
  const [p, setP] = useState<Profile | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [items, setItems] = useState<CosmeticDef[]>([])
  const [shots, setShots] = useState<ProfileShot[] | null>(null)
  const [shotOpen, setShotOpen] = useState<ProfileShot | 'all' | null>(null)
  const friendId = friend?.id

  useEffect(() => {
    let alive = true
    setP(null)
    setError(null)
    api.friendProfile(nick).then(
      (r) => alive && setP(r),
      (e) => alive && setError((e as Error).message),
    )
    catalog().then(
      (c) => alive && setItems(c),
      () => {},
    )
    if (friendId) {
      api.profileShots(friendId).then(
        (s) => alive && setShots(s),
        () => alive && setShots([]),
      )
    }
    return () => {
      alive = false
    }
  }, [nick, friendId])

  const worn = useMemo(() => (p ? p.worn.map((id) => items.find((c) => c.id === id)).filter((c): c is CosmeticDef => !!c) : []), [p, items])
  const bg = p?.plus?.bg && BG_IDS.has(p.plus.bg) ? p.plus.bg : null
  const color = ACCENTS[hashString(nick) % ACCENTS.length]
  const shown = p?.nick ?? nick

  return (
    <>
      {/* Открыт скриншот поверх — Esc закрывает его, а не профиль */}
      <Modal title={`Профиль ${shown}`} onClose={shotOpen ? () => {} : onClose} width={880}>
        {error ? (
          <p className="danger-text">{error}</p>
        ) : (
          <div className={`fprof ${p ? '' : 'loading'}`}>
            <div className="fprof-stage">
              {p ? (
                <SkinViewer3D src={p.skin?.url ?? null} slim={!!p.skin?.slim} cape={p.cape} cosmetics={worn} nameTag={shown} height={380} />
              ) : (
                <div className="fprof-stage-ph">
                  <span className="spinner" />
                </div>
              )}
              <span className="skin3d-hint">Тяните, чтобы повернуть</span>
            </div>

            <div className="fprof-info">
              <header className={`fprof-head ${p?.plus ? 'plus' : ''} ${bg ? `plus-bg-${bg}` : ''}`}>
                <span className={`friend-avatar ${p?.plus ? 'plus-frame' : ''}`} style={{ width: 52, height: 52, ['--c' as string]: color }}>
                  <PublicAvatar key={shown} nick={shown}>{shown.slice(0, 1).toUpperCase()}</PublicAvatar>
                  {friend && <span className={`friend-dot ${friend.status}`} />}
                </span>
                <div className="fprof-who">
                  <span className="fprof-kicker">Профиль игрока Hytpotchi</span>
                  <strong className={`fprof-nick ${p?.plus ? 'plus-nick' : ''}`}>
                    {shown}
                    {p?.plus && <span className="plus-tag">PLUS</span>}
                    <BadgeMark badge={p?.mainBadge} />
                  </strong>
                  {p?.plus?.caption && <span className="fprof-caption">«{p.plus.caption}»</span>}
                  {status && <span className="fprof-status">{status}</span>}
                </div>
              </header>

              <div className="fprof-stats">
                <Stat icon={<IconClock size={15} />} label="В Hytpotchi" value={p ? (p.created ? since(p.created) : '—') : null} title={p?.created ? `С ${dateRu(p.created)}` : undefined} />
                <Stat icon={<IconShirt size={15} />} label="Коллекция" value={p ? String(p.owned) : null} title={p ? `${p.owned} ${plural(p.owned, 'предмет', 'предмета', 'предметов')} косметики` : undefined} />
                <Stat icon={<IconStar size={15} />} label="Достижения" value={p ? `${p.achievements.length} из ${p.achievementsTotal}` : null} />
                {friend && <Stat icon={<IconImage size={15} />} label="Скриншоты" value={shots ? String(shots.length) : null} />}
              </div>

              {p && p.badges.length > 0 && (
                <section className="fprof-block">
                  <h4>Значки</h4>
                  <div className="fprof-badges">
                    {p.badges.map((b) => (
                      <span key={b.id} className={`fprof-chip b-${b.id}`} title={b.desc}>
                        <span aria-hidden="true">{b.icon}</span>
                        {b.name}
                      </span>
                    ))}
                  </div>
                </section>
              )}

              <section className="fprof-block">
                <h4>
                  <IconCrown size={14} /> Надето
                </h4>
                {!p ? (
                  <div className="fprof-worn">
                    <div className="skeleton fprof-thumb-ph" />
                    <div className="skeleton fprof-thumb-ph" />
                  </div>
                ) : worn.length === 0 ? (
                  <p className="muted small">{p.worn.length ? 'Загружаем…' : 'Ничего не надето'}</p>
                ) : (
                  <div className="fprof-worn">
                    {worn.map((c) => (
                      <div key={c.id} className="fprof-item" title={c.name}>
                        <CosmeticThumb item={c} colors={swatch(c)} />
                        <span>{c.name}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {(onJoin || onInvite) && (
                <div className="fprof-actions">
                  {onJoin && (
                    <button className="btn primary" onClick={onJoin}>
                      <IconPlay size={14} /> Присоединиться
                    </button>
                  )}
                  {onInvite && (
                    <button className="btn ghost" onClick={onInvite}>
                      <IconSend size={14} /> Позвать в мой мир
                    </button>
                  )}
                </div>
              )}
            </div>

            {friend && (
              <section className="fprof-block fprof-wide">
                <h4>
                  <IconImage size={14} /> Скриншоты
                  {shots && shots.length > 0 && (
                    <button className="link-btn" onClick={() => setShotOpen('all')}>
                      Все
                    </button>
                  )}
                </h4>
                {shots === null ? (
                  <div className="fprof-shots">
                    {[0, 1, 2, 3].map((i) => (
                      <div key={i} className="shot-ph" />
                    ))}
                  </div>
                ) : shots.length === 0 ? (
                  <p className="muted small">{shown} ещё не добавил(а) скриншоты в профиль</p>
                ) : (
                  <div className="fprof-shots">
                    {shots.slice(0, 8).map((s) => (
                      <button key={s.id} className="shot" onClick={() => setShotOpen(s)}>
                        <ShotImage alt={`${s.id}-t`} load={() => api.profileShotImage(friend.id, s, 't')} />
                      </button>
                    ))}
                  </div>
                )}
              </section>
            )}

            <section className="fprof-block fprof-wide">
              <h4>
                <IconStar size={14} /> Достижения
                {p && (
                  <span className="muted small">
                    {p.achievements.length} из {p.achievementsTotal}
                  </span>
                )}
              </h4>
              {!p ? (
                <div className="skeleton fprof-ach-ph" />
              ) : p.achievements.length === 0 ? (
                <p className="muted small">Пока без достижений</p>
              ) : (
                <div className="ach-grid fprof-ach">
                  {p.achievements.map((a) => (
                    <div key={a.id} className="ach on" title={`${a.desc} · получено ${new Date(a.at).toLocaleDateString('ru-RU')}`}>
                      <span className="ach-icon" aria-hidden="true">
                        {a.icon}
                      </span>
                      <b>{a.name}</b>
                      <small>{a.desc}</small>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </Modal>
      {shotOpen && friend && (
        <ProfileShots owner={{ id: friend.id }} nick={shown} initial={shotOpen === 'all' ? undefined : shotOpen} onClose={() => setShotOpen(null)} />
      )}
    </>
  )
}

function Stat({ icon, label, value, title }: { icon: React.ReactNode; label: string; value: string | null; title?: string }) {
  return (
    <div className="fprof-stat" title={title}>
      <span className="fprof-stat-label">
        {icon}
        {label}
      </span>
      {value === null ? <span className="skeleton fprof-stat-ph" /> : <b>{value}</b>}
    </div>
  )
}
