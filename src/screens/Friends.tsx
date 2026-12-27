import { PublicAvatar } from '../components/PublicAvatar'
import { useEffect, useMemo, useState } from 'react'
import { activeAccount, useStore } from '../store'
import { isPlusNick, useMainBadges, type Badge } from '../lib/badges'
import { BadgeMark } from '../components/Badges'
import { api } from '../lib/ipc'
import { hashString, ACCENTS, loaderName } from '../lib/format'
import type { Friend, FriendHost, FriendsState, FriendStatus, LocalHost } from '../lib/types'
import {
  IconCheck,
  IconCopy,
  IconGlobe,
  IconImage,
  IconMessage,
  IconPlay,
  IconRefresh,
  IconSend,
  IconTrash,
  IconUserPlus,
  IconUsers,
  IconX,
} from '../components/Icons'
import {Radio,Users,Gamepad2} from 'lucide-react'
import {scenes} from '../lib/localArt'
import { PageHead } from '../components/PageHead'
import { ServerPing } from '../components/ServerPing'
import { ProfileShots } from '../components/ProfileShots'
import { FriendProfile } from '../components/FriendProfile'
import { FriendChat } from '../components/FriendChat'

const STATUS_LABEL: Record<FriendStatus | 'offline', string> = {
  online: 'В сети',
  busy: 'Не беспокоить',
  invisible: 'Невидимка',
  offline: 'Не в сети',
}

function ago(ts: number | null): string {
  if (!ts) return 'давно'
  const min = Math.round((Date.now() - ts) / 60000)
  if (min < 2) return 'только что'
  if (min < 60) return `${min} мин назад`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} ч назад`
  return `${Math.round(h / 24)} дн назад`
}

function plural(n: number, one: string, few: string, many: string) {
  const m10 = n % 10
  const m100 = n % 100
  if (m10 === 1 && m100 !== 11) return one
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few
  return many
}

const version = (mc: string, loader: string | null) => `${mc}${loader ? ` · ${loaderName(loader)}` : ''}`

/** Чем занят друг: открыл мир, играет, статус или когда был в сети */
function doingOf(f: Friend): string {
  return f.online
    ? f.host
      ? `Открыл мир «${f.host.world ?? f.activity?.instance ?? 'Minecraft'}» · ${version(f.host.mc, f.host.loader)}${f.host.mods ? ` · ${f.host.mods} ${plural(f.host.mods, 'мод', 'мода', 'модов')}` : ''}`
      : f.activity
        ? `Играет: ${f.activity.instance} · ${version(f.activity.mc, f.activity.loader)}`
        : STATUS_LABEL[f.status]
    : `Был(а) ${ago(f.lastSeen)}`
}

function Initial({ name, size = 40, status }: { name: string; size?: number; status?: string }) {
  const color = ACCENTS[hashString(name) % ACCENTS.length]
  // Подписчик Plus — золотая рамка (как золотой ник)
  return (
    <span className={`friend-avatar ${isPlusNick(name) ? 'plus-frame' : ''}`} style={{ width: size, height: size, ['--c' as string]: color }}>
      <PublicAvatar key={name} nick={name}>{name.slice(0, 1).toUpperCase()}</PublicAvatar>
      {status && <span className={`friend-dot ${status}`} />}
    </span>
  )
}

export function Friends() {
  // Главные значки друзей (ROADMAP 39): Основатель, Ветеран, Спонсор, Plus
  const badgeAccount = useStore(activeAccount)
  const state = useStore((s) => s.friends)
  const setFriends = useStore((s) => s.setFriends)
  const setScreen = useStore((s) => s.setScreen)
  const setModal = useStore((s) => s.setModal)
  const licensed = useStore((s) => s.accounts.find((a) => a.active)?.kind === 'microsoft')
  const toast = useStore((s) => s.toast)
  const joinWorld = useStore((s) => s.joinWorld)
  const [nick, setNick] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
  /** Открытая галерея скриншотов: друг или свои (id: '') */
  const [shotsOf, setShotsOf] = useState<{ id: string; nick: string } | null>(null)
  /** Открытая переписка */
  const [chatOf, setChatOf] = useState<{ id: string; nick: string } | null>(null)
  /** Открытый профиль: друг из списка или ник из заявки */
  const [profileOf, setProfileOf] = useState<{ friend?: Friend; nick: string } | null>(null)

  useEffect(() => {
    api.friendsRefresh().then(setFriends).catch(() => {})
  }, [setFriends])

  async function run(key: string, fn: () => Promise<FriendsState>, ok?: string) {
    setBusy(key)
    try {
      setFriends(await fn())
      if (ok) toast('success', ok)
      return true
    } catch (e) {
      toast('error', (e as Error).message)
      return false
    } finally {
      setBusy(null)
    }
  }

  const snap = state?.snapshot ?? null
  const [friendQuery, findFriend] = useState('')
  const [hostingOnly, filterHosts] = useState(false)
  const filtered = useMemo(() => snap?.friends.filter(f =>
    (!hostingOnly || f.host) && [f.nick,f.activity?.instance,f.activity?.mc,f.activity?.server].join(' ').toLowerCase().includes(friendQuery.trim().toLowerCase())
  ) ?? [],[snap,hostingOnly,friendQuery])
  const online = filtered.filter(f => f.online)
  const offline = filtered.filter(f => !f.online)
  const myHost: LocalHost | null = state?.hosted[0] ?? null
  // Значки и Plus (золотые ник и рамка) — у друзей, заявок и приглашений
  const badges = useMainBadges(badgeAccount?.id, snap ? [...snap.friends.map((f) => f.nick), ...snap.requests.map((r) => r.nick), ...snap.outgoing.map((r) => r.nick), ...snap.invites.map((i) => i.fromNick)] : [])
  const nickOk = /^[A-Za-z0-9_]{3,16}$/.test(nick.trim())

  // ---------- Состояния без друзей ----------
  if (!state) {
    return (
      <div className="screen center-fill">
        <span className="spinner" />
      </div>
    )
  }
  if (!state.configured || !state.enabled || !state.account) {
    return (
      <div className="screen narrow">
        <Head />
        <div className="empty-state">
          <IconUsers size={38} />
          {!state.configured ? (
            <>
              <h3>Нужен сервер Hytpotchi</h3>
              <p className="muted">
                Друзья работают через тот же сервер, что и общие скины. Укажите его адрес в настройках — и сможете
                добавлять друзей по коду и звать их в свой мир.
              </p>
              <button className="btn primary" onClick={() => setScreen('settings')}>
                Открыть настройки
              </button>
            </>
          ) : !state.account && licensed ? (
            <>
              <h3>Подключите Hytpotchi к лицензии</h3>
              <p className="muted">
                Друзья работают от аккаунта Hytpotchi. Для лицензии он создаётся в один клик — с ником из игры, без
                пароля. Или привяжите лицензию к своему аккаунту Hytpotchi.
              </p>
              <button className="btn primary" onClick={() => setScreen('accounts')}>
                Открыть «Аккаунты»
              </button>
            </>
          ) : !state.account ? (
            <>
              <h3>Нужен аккаунт Hytpotchi</h3>
              <p className="muted">
                Друзья, скин для всех и игра вместе работают от аккаунта Hytpotchi — ника с паролем. Зарегистрируйтесь
                или войдите, и друзья смогут найти вас по нику.
              </p>
              <button className="btn primary" onClick={() => setModal({ type: 'login', mode: 'hytpotchi' })}>
                Войти или зарегистрироваться
              </button>
            </>
          ) : (
            <>
              <h3>Друзья выключены</h3>
              <p className="muted">Включите, чтобы видеть, кто в сети, и играть вместе.</p>
              <button className="btn primary" onClick={() => run('enable', () => api.friendsSettings({ enabled: true }))}>
                Включить друзей
              </button>
            </>
          )}
        </div>
      </div>
    )
  }

  function join(f: Friend, host: FriendHost) {
    joinWorld({
      friendName: f.nick,
      friendId: f.id,
      address: host.relay ? null : host.address,
      mc: host.mc,
      loader: host.loader,
      pack: host.pack,
    })
  }

  async function invite(f: Friend) {
    if (!myHost) return
    await run(
      `inv-${f.id}`,
      () =>
        api.friendsInvite({
          to: f.id,
          address: myHost.relay ? null : myHost.address,
          instanceName: myHost.instance,
          mc: myHost.mc,
          loader: myHost.loader,
        }),
      `Приглашение отправлено: ${f.nick}`,
    )
  }

  return (
    <div className="screen friends-screen">
      <Head
        right={
          <div className="lobby-social">
          {snap&&<>
            <span title="Всего друзей"><Users size={15}/>{snap.friends.length} всего</span>
            <span><Radio size={15}/>{snap.friends.filter(f=>f.online).length} в сети</span>
            <span><Gamepad2 size={16}/>Миры · {snap.friends.filter(f=>f.online&&f.host).length}</span>
          </>}
          <button
            className="icon-btn"
            onClick={() => run('refresh', () => api.friendsRefresh())}
            disabled={busy !== null}
            aria-label="Обновить"
            title="Обновить"
          >
            <IconRefresh size={16} className={busy === 'refresh' || state.syncing ? 'spin' : ''} />
          </button></div>
        }
      />

      {state.error && (
        <div className="error-box">
          {state.error}
          {snap && <span className="muted small"> Показаны последние известные данные.</span>}
        </div>
      )}

      <div className="friends-layout">
        <div className="friends-main">
          {/* Приглашения */}
          {snap && snap.invites.length > 0 && (
            <section className="friends-section invites">
              <h3>Зовут играть <span className="count">{snap.invites.length}</span></h3>
              {snap.invites.map((inv,i) => (
                <div key={inv.id} className="invite-card" style={{backgroundImage:'linear-gradient(95deg,#071419f5,#06151bd1 55%,#07111d80),url('+scenes[i%3].url+')'}}>
                  <Initial name={inv.fromNick} size={38} />
                  <div className="invite-text">
                    <strong>{inv.fromNick}</strong>
                    <span className="muted small">
                      {inv.instance ? `${inv.instance.name} · ${version(inv.instance.mc, inv.instance.loader)}` : (inv.address ?? 'свой мир')}
                      {inv.note ? ` — «${inv.note}»` : ''}
                    </span>
                    <ServerPing address={inv.relay ? null : inv.address} />
                  </div>
                  <button
                    className="btn primary sm"
                    onClick={() => {
                      api.friendsDismiss(inv.id).then(setFriends).catch(() => {})
                      joinWorld({
                        friendName: inv.fromNick,
                        friendId: inv.from,
                        address: inv.address,
                        mc: inv.instance?.mc,
                        loader: inv.instance?.loader,
                        pack: inv.pack,
                      })
                    }}
                  >
                    <IconPlay size={13} /> Присоединиться
                  </button>
                  <button className="icon-btn" onClick={() => run(`d-${inv.id}`, () => api.friendsDismiss(inv.id))} aria-label="Скрыть">
                    <IconX size={14} />
                  </button>
                </div>
              ))}
            </section>
          )}

          {/* Заявки */}
          {snap && snap.requests.length > 0 && (
            <section className="friends-section">
              <h3>Заявки в друзья <span className="count">{snap.requests.length}</span></h3>
              {snap.requests.map((r) => (
                <div key={r.id} className="friend-row request">
                  <button className="friend-open" onClick={() => setProfileOf({ nick: r.nick })} title="Открыть профиль">
                    <Initial name={r.nick} />
                    <div className="friend-text">
                      <strong className="friend-nick">{r.nick}</strong>
                      <span className="muted small">хочет дружить · {ago(r.at)}</span>
                    </div>
                  </button>
                  <button
                    className="btn primary sm"
                    disabled={busy !== null}
                    onClick={() => run(`a-${r.id}`, () => api.friendsRespond(r.id, true), `${r.nick} теперь в друзьях`)}
                  >
                    <IconCheck size={13} /> Принять
                  </button>
                  <button
                    className="btn ghost sm"
                    disabled={busy !== null}
                    onClick={() => run(`r-${r.id}`, () => api.friendsRespond(r.id, false))}
                  >
                    Отклонить
                  </button>
                </div>
              ))}
            </section>
          )}

          {/* Друзья */}
          <section className="friends-section">
            <h3>
              В сети <span className="count">{online.length}</span>
            </h3>
            {!!snap?.friends.length && <div className="home-options friend-filters">
              <input className="grow" type="search" aria-label="Поиск друзей" placeholder="Ник, сборка, сервер или версия" value={friendQuery} onChange={e=>findFriend(e.target.value)}/>
              <label><input type="checkbox" checked={hostingOnly} onChange={e=>filterHosts(e.target.checked)}/> С открытым миром</label>
            </div>}
            {!snap && <div className="skeleton friend-skeleton" />}
            {snap && snap.friends.length === 0 && (
              <div className="empty-state small">
                <IconUserPlus size={30} />
                <p className="muted">Пока никого. Добавьте друга по нику справа — или скажите ему свой ник.</p>
              </div>
            )}
            {snap && snap.friends.length > 0 && online.length === 0 && <p className="muted small">{friendQuery || hostingOnly ? 'Нет друзей в сети по этим условиям.' : 'Сейчас никого нет в сети.'}</p>}
            {online.map((f, i) => (
              <FriendRow
                key={f.id}
                f={f}
                badge={badges[f.nick.toLowerCase()]}
                index={i}
                canInvite={!!myHost}
                busy={busy}
                onJoin={join}
                onInvite={invite}
                confirm={confirmRemove === f.id}
                onAskRemove={() => setConfirmRemove(confirmRemove === f.id ? null : f.id)}
                onShots={() => setShotsOf({ id: f.id, nick: f.nick })}
                unread={snap?.chat ? (snap.chat.unread[f.id] ?? 0) : undefined}
                onChat={() => setChatOf({ id: f.id, nick: f.nick })}
                onOpen={() => setProfileOf({ friend: f, nick: f.nick })}
                onRemove={() => run(`rm-${f.id}`, () => api.friendsRemove(f.id), `${f.nick} удалён из друзей`).then(() => setConfirmRemove(null))}
              />
            ))}
          </section>

          {offline.length > 0 && (
            <section className="friends-section">
              <h3>
                Не в сети <span className="count">{offline.length}</span>
              </h3>
              {offline.map((f, i) => (
                <FriendRow
                  key={f.id}
                  f={f}
                  badge={badges[f.nick.toLowerCase()]}
                  index={i}
                  canInvite={false}
                  busy={busy}
                  onJoin={join}
                  onInvite={invite}
                  confirm={confirmRemove === f.id}
                  onAskRemove={() => setConfirmRemove(confirmRemove === f.id ? null : f.id)}
                  onShots={() => setShotsOf({ id: f.id, nick: f.nick })}
                unread={snap?.chat ? (snap.chat.unread[f.id] ?? 0) : undefined}
                onChat={() => setChatOf({ id: f.id, nick: f.nick })}
                onOpen={() => setProfileOf({ friend: f, nick: f.nick })}
                  onRemove={() => run(`rm-${f.id}`, () => api.friendsRemove(f.id), `${f.nick} удалён из друзей`).then(() => setConfirmRemove(null))}
                />
              ))}
            </section>
          )}

          {snap && snap.outgoing.length > 0 && (
            <section className="friends-section">
              <h3>Ждут ответа</h3>
              {snap.outgoing.map((r) => (
                <div key={r.id} className="friend-row muted-row">
                  <Initial name={r.nick} size={32} />
                  <div className="friend-text">
                    <strong>{r.nick}</strong>
                    <span className="muted small">заявка отправлена {ago(r.at)}</span>
                  </div>
                  <button className="btn ghost sm" disabled={busy !== null} onClick={() => run(`c-${r.id}`, () => api.friendsRemove(r.id))}>
                    Отменить
                  </button>
                </div>
              ))}
            </section>
          )}
        </div>

        <aside className="friends-side">
          {/* Мой ник и статус */}
          <section className="friends-card me">
            <span className="muted small">Мой ник для приглашений</span>
            <div className="my-code">
              <strong>{snap?.me.nick ?? state.account}</strong>
              <button
                className="icon-btn"
                onClick={() => {
                  navigator.clipboard?.writeText(snap?.me.nick ?? state.account ?? '').then(
                    () => toast('success', 'Ник скопирован — отправьте его другу'),
                    () => toast('error', 'Не удалось скопировать'),
                  )
                }}
                aria-label="Скопировать ник"
                title="Скопировать"
              >
                <IconCopy size={15} />
              </button>
            </div>
            <button className="btn ghost sm wide" onClick={() => setShotsOf({ id: '', nick: '' })}>
              <IconImage size={14} /> Мои скриншоты в профиле
            </button>
            <div className="segmented status-picker">
              {(['online', 'busy', 'invisible'] as FriendStatus[]).map((st) => (
                <button
                  key={st}
                  className={state.status === st ? 'on' : ''}
                  onClick={() => run(`st-${st}`, () => api.friendsSettings({ status: st }))}
                >
                  <span className={`friend-dot inline ${st}`} />
                  {STATUS_LABEL[st]}
                </button>
              ))}
            </div>
          </section>

          {/* Добавить друга */}
          <section className="friends-card">
            <strong>Добавить друга</strong>
            <form
              className="add-friend"
              onSubmit={async (e) => {
                e.preventDefault()
                if (!nickOk) return
                if (await run('add', () => api.friendsRequest(nick.trim()), 'Заявка отправлена')) setNick('')
              }}
            >
              <input
                value={nick}
                onChange={(e) => setNick(e.target.value)}
                placeholder="Ник друга"
                maxLength={16}
                spellCheck={false}
                aria-label="Ник друга"
              />
              <button className="btn primary" disabled={busy !== null || !nickOk}>
                {busy === 'add' ? <span className="spinner xs dark" /> : <IconUserPlus size={15} />}
              </button>
            </form>
          </section>

          {/* Мой мир */}
          <section className="friends-card host-card">
            <div className="host-head">
              <IconGlobe size={17} />
              <strong>Мой мир для друзей</strong>
            </div>
            {myHost ? (
              <>
                <div className="host-live">
                  <span className="live-dot" />
                  <div>
                    <strong>{myHost.world ?? myHost.instance}</strong>
                    <span className="muted small">
                      {myHost.relay ? 'Открыт через лаунчер — друзьям моды не нужны' : `e4mc: ${myHost.address}`}
                    </span>
                  </div>
                </div>
                {myHost.mods !== null && (
                  <p className="muted small">
                    {myHost.mods > 0
                      ? `Друзья получат вашу сборку: ${myHost.mods} ${plural(myHost.mods, 'мод', 'мода', 'модов')} — лаунчер поставит их сам. Моды не с Modrinth друг скачает с CurseForge или получит прямо от вас, пока мир открыт.`
                      : 'Сборка без модов — друзьям ничего ставить не нужно.'}
                  </p>
                )}
                {myHost.missing.length > 0 && (
                  <p className="warn small" title={myHost.missing.join('\n')}>
                    Слишком большие, чтобы передать друзьям, — им придётся поставить вручную: {myHost.missing.slice(0, 3).join(', ')}
                    {myHost.missing.length > 3 ? ` и ещё ${myHost.missing.length - 3}` : ''}
                  </p>
                )}
                {state.hostOnlineMode ? (
                  <p className="warn small">
                    Вы играете с аккаунтом Microsoft, поэтому мир требует лицензию: друзья с аккаунтом Hytpotchi не
                    смогут войти. Чтобы позвать их, играйте с аккаунта Hytpotchi.
                  </p>
                ) : (
                  <p className="muted small">Друзья в сети видят кнопку «Присоединиться». Можно и позвать кого-то лично.</p>
                )}
              </>
            ) : (
              <ol className="host-steps">
                <li>Запустите любую сборку — хоть ванильную.</li>
                <li>
                  Зайдите в свой мир, нажмите <b>Esc → Открыть для сети</b>.
                </li>
                <li>Лаунчер сам откроет мир друзьям: у них появится «Присоединиться».</li>
                <li>
                  А открытые миры друзей с той же версией игры видны прямо в Minecraft: <b>Сетевая игра</b> → «● ник — мир».
                </li>
              </ol>
            )}
            <div className="setting-row compact">
              <div>
                <h3>Запасной способ: e4mc</h3>
                <p className="muted small">
                  Если через лаунчер не получается, можно ставить мод e4mc в сборки с загрузчиком — он открывает мир через
                  свой сервер.
                </p>
              </div>
              <label className="switch">
                <input
                  type="checkbox"
                  checked={state.hosting}
                  disabled={busy !== null}
                  onChange={(e) =>
                    run(
                      'hosting',
                      () => api.friendsSettings({ hosting: e.target.checked }),
                      e.target.checked ? 'e4mc поставится при следующем запуске сборки с загрузчиком' : undefined,
                    )
                  }
                />
                <span />
              </label>
            </div>
          </section>

          <button className="btn ghost sm friends-off" onClick={() => run('disable', () => api.friendsSettings({ enabled: false }))}>
            Выключить друзей
          </button>
        </aside>
      </div>
      {chatOf && <FriendChat key={chatOf.id} friend={chatOf} onClose={() => setChatOf(null)} />}
      {shotsOf && (
        <ProfileShots owner={shotsOf.id ? { id: shotsOf.id } : undefined} nick={shotsOf.nick} onClose={() => setShotsOf(null)} />
      )}
      {profileOf && (
        <FriendProfile
          friend={snap?.friends.find(f=>f.id===profileOf.friend?.id)??profileOf.friend}
          nick={profileOf.nick}
          status={profileOf.friend ? doingOf(profileOf.friend) : 'Хочет дружить'}
          onClose={() => setProfileOf(null)}
          onJoin={
            profileOf.friend?.host
              ? () => {
                  const f = profileOf.friend!
                  setProfileOf(null)
                  join(f, f.host!)
                }
              : undefined
          }
          onInvite={profileOf.friend?.online && myHost ? () => invite(profileOf.friend!) : undefined}
        />
      )}
    </div>
  )
}

function Head({ right }: { right?: React.ReactNode }) {
  return (
    <PageHead icon={<IconUsers size={20} />} title="Друзья" subtitle="Кто в сети, во что играет, и как зайти друг к другу в мир">
      {right}
    </PageHead>
  )
}

function FriendRow({
  f,
  badge,
  index,
  canInvite,
  busy,
  onJoin,
  onInvite,
  confirm,
  onAskRemove,
  onRemove,
  onShots,
  onOpen,
  unread,
  onChat,
}: {
  f: Friend
  /** Главный значок у ника (ROADMAP 39) */
  badge?: Badge
  index: number
  canInvite: boolean
  busy: string | null
  onJoin: (f: Friend, host: FriendHost) => void
  onInvite: (f: Friend) => void
  confirm: boolean
  onAskRemove: () => void
  onRemove: () => void
  onShots: () => void
  /** Непрочитанные сообщения; undefined — сервер чата не знает */
  unread?: number
  onChat: () => void
  /** Открыть профиль друга */
  onOpen: () => void
}) {
  const doing = doingOf(f)

  return (
    <div className={`friend-row ${f.online ? 'online' : ''} ${f.host ? 'hosting' : ''}`} style={{ animationDelay: `${Math.min(index, 10) * 30}ms` }}>
      <button className="friend-open" onClick={onOpen} title={`Профиль ${f.nick}`}>
        <Initial name={f.nick} status={f.status} />
        <div className="friend-text">
          <strong className={`friend-nick ${isPlusNick(f.nick) ? 'plus-nick' : ''}`} title={isPlusNick(f.nick) ? 'Подписчик Hytpotchi Plus' : undefined}>
            {f.nick}
            <BadgeMark badge={badge} />
          </strong>
          <span className="muted small">{doing}</span>
          {f.host && (f.host.relay || f.host.address) && <ServerPing address={f.host.relay ? null : f.host.address} />}
        </div>
      </button>
      <div className="friend-actions">
        {f.host && (
          <button className="btn primary sm" onClick={() => onJoin(f, f.host!)}>
            <IconPlay size={13} /> Присоединиться
          </button>
        )}
        {canInvite && (
          <button className="btn ghost sm" disabled={busy !== null} onClick={() => onInvite(f)} title="Позвать в мой мир">
            {busy === `inv-${f.id}` ? <span className="spinner xs" /> : <IconSend size={13} />} Позвать
          </button>
        )}
        {unread !== undefined && (
          <button
            className="icon-btn chat-open"
            onClick={onChat}
            aria-label={unread ? `Написать ${f.nick}, непрочитанных: ${unread}` : `Написать ${f.nick}`}
            title="Написать"
          >
            <IconMessage size={14} />
            {unread > 0 && <span className="nav-badge">{unread}</span>}
          </button>
        )}
        <button className="icon-btn" onClick={onShots} aria-label={`Скриншоты ${f.nick}`} title="Скриншоты в профиле">
          <IconImage size={14} />
        </button>
        {confirm ? (
          <>
            <button className="btn danger sm" disabled={busy !== null} onClick={onRemove}>
              Удалить
            </button>
            <button className="btn ghost sm" onClick={onAskRemove}>
              Нет
            </button>
          </>
        ) : (
          <button className="icon-btn danger friend-remove" onClick={onAskRemove} aria-label={`Удалить ${f.nick} из друзей`}>
            <IconTrash size={14} />
          </button>
        )}
      </div>
    </div>
  )
}
