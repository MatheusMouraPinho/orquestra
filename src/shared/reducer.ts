import type { ChatEvent, Item } from './types'

/** Aplica um evento à lista de itens (imutável). Usado no main (persistência) e no renderer. */
export function applyEvent(items: Item[], ev: ChatEvent): Item[] {
  return applyEvents(items, [ev])
}

/** No streaming os deltas quase sempre são do fim. Uma única cópia da
 * lista por quadro, mesmo quando chegam vários agentes ao mesmo tempo. */
export function applyEvents(items: Item[], events: ChatEvent[]): Item[] {
  let next = items
  for (const ev of events) {
    if (ev.type === 'meta' || ev.type === 'busy') continue
    const id = ev.type === 'item-add' ? ev.item.id : ev.id
    const idx = next.findLastIndex((it) => it.id === id)
    if (idx < 0 && ev.type !== 'item-add') continue
    if (next === items) next = items.slice()
    if (ev.type === 'item-add') next[idx < 0 ? next.length : idx] = ev.item
    else if (ev.type === 'item-update') next[idx] = { ...next[idx], ...ev.patch } as Item
    else {
      const it = next[idx] as Record<string, unknown>
      const prev = typeof it[ev.field] === 'string' ? it[ev.field] : ''
      next[idx] = { ...it, [ev.field]: prev + ev.delta } as Item
    }
  }
  return next
}
