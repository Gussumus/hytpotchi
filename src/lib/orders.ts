/** Личные заказы 3D-косметики (ROADMAP 42). Сервер — server/skins/src/orders.ts */

/** Версия условий ниже; сервер не примет заявку с другой (orders.ts: TERMS_VERSION) */
export const TERMS_VERSION = 1

export const ORDER_PRICES = [
  { id: 'simple', label: 'Простой аксессуар', price: 399, exclusive: 799 },
  { id: 'medium', label: 'Средняя модель', price: 699, exclusive: 1399 },
  { id: 'complex', label: 'Сложная модель', price: 1199, exclusive: 2399 },
  { id: 'set', label: 'Полный комплект', price: 1799, exclusive: 3599 },
]

/** Плашка перед заказом: отправляя заявку, игрок соглашается со всем этим */
export const ORDER_TERMS = [
  'Цену и срок назовёт администратор. Пока вы не согласились с ценой и не оплатили, вы ничего не должны.',
  'Оплата — через администратора.',
  'Модель принадлежит Hytpotchi, вы получаете право пользоваться ею в игре.',
  'Обычный заказ: эту модель потом могут продавать в магазине. Эксклюзив: эту модель и её копии никому больше не продают и не выдают.',
  'Одна правка черновика бесплатно, каждая следующая — 200 HC.',
  'Срок — 14 дней с оплаты. Не уложились — можно забрать все деньги.',
  'Отмена: пока черновика нет — деньги возвращаются полностью, после черновика не возвращаются.',
  'Вы отвечаете за то, что имеете право показывать свои картинки. Чужих персонажей и логотипы мы не делаем.',
]

export const ORDER_TYPES = [
  { id: 'hat', label: 'Шляпа' },
  { id: 'face', label: 'На лицо' },
  { id: 'back', label: 'На спину' },
  { id: 'tail', label: 'Хвост' },
  { id: 'float', label: 'Летающий предмет' },
  { id: 'set', label: 'Комплект' },
] as const

export const ORDER_STEPS = ['Заявка', 'Цена', 'Оплата', 'Работа', 'Проверка', 'Готово']

export type OrderStatus = 'new' | 'priced' | 'agreed' | 'work' | 'review' | 'done' | 'cancelled'

export const orderStep: Record<Exclude<OrderStatus, 'cancelled'>, number> = { new: 0, priced: 1, agreed: 2, work: 3, review: 4, done: 5 }

export const ORDER_STATUS: Record<OrderStatus, string> = {
  new: 'Новая заявка',
  priced: 'Ждём согласия с ценой',
  agreed: 'Ждём оплату',
  work: 'В работе',
  review: 'Черновик на проверке',
  done: 'Готово',
  cancelled: 'Отменён',
}

export interface CustomOrder {
  id: string
  nick: string
  type: string
  desc: string
  links: string[]
  exclusive: boolean
  status: OrderStatus
  created: number
  price: number
  paid: number
  deadline?: number
  edits: number
  note?: string
  item?: string
  refund?: number
  refunded?: boolean
  /** Только у игрока: можно ли отменить сейчас */
  mayCancel?: boolean
}

export const orderTypeLabel = (id: string) => ORDER_TYPES.find((t) => t.id === id)?.label ?? id
export const orderDate = (ms: number) => new Date(ms).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
