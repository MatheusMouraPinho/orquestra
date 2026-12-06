import type { ChatEvent, Item } from './types'

/** Aplica um evento à lista de itens (imutável). Usado no main (persistência) e no renderer. */
export function applyEvent(items: Item[], ev: ChatEvent): Item[] {
  switch (ev.type) {
    case 'item-add': {
      const idx = items.findIndex((i) => i.id === ev.item.id)
      if (idx >= 0) {
        const copy = items.slice()
        copy[idx] = ev.item
        return copy
      }
      return [...items, ev.item]
    }
    case 'item-append': {
      const idx = items.findIndex((i) => i.id === ev.id)
      if (idx < 0) return items
      const it = items[idx] as Record<string, unknown>
      const prev = typeof it[ev.field] === 'string' ? (it[ev.field] as string) : ''
      const copy = items.slice()
      copy[idx] = { ...it, [ev.field]: prev + ev.delta } as Item
      return copy
    }
    case 'item-update': {
      const idx = items.findIndex((i) => i.id === ev.id)
      if (idx < 0) return items
      const copy = items.slice()
      copy[idx] = { ...items[idx], ...ev.patch } as Item
      return copy
    }
    default:
      return items
  }
}
