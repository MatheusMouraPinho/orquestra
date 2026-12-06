import { existsSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ChatEvent, Conversation, ConversationMeta, Item, NewConversationInput } from '../../shared/types'
import { applyEvent } from '../../shared/reducer'
import { conversationsDir } from '../paths'
import { readJson } from '../json'

const cache = new Map<string, Conversation>()
const saveTimers = new Map<string, NodeJS.Timeout>()

function fileFor(id: string): string {
  return join(conversationsDir(), `${id}.json`)
}

function meta(c: Conversation): ConversationMeta {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { items, ...m } = c
  return m
}

export function listConversations(): ConversationMeta[] {
  const out: ConversationMeta[] = []
  for (const f of readdirSync(conversationsDir())) {
    if (!f.endsWith('.json')) continue
    const id = f.slice(0, -5)
    const c = getConversation(id)
    if (c) out.push(meta(c))
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt)
}

export function getConversation(id: string): Conversation | null {
  const cached = cache.get(id)
  if (cached) return cached
  const f = fileFor(id)
  if (!existsSync(f)) return null
  try {
    const c = readJson<Conversation>(f)
    // Itens que ficaram "rodando" quando o app fechou (o segundo plano morre junto com a sessão)
    c.items = c.items.map((i) => {
      if (i.kind !== 'tool') return i
      let out = i.status === 'running' ? { ...i, status: 'error' as const } : i
      if (out.task?.status === 'running') out = { ...out, task: { ...out.task, status: 'stopped' as const } }
      return out
    })
    cache.set(id, c)
    return c
  } catch {
    return null
  }
}

export function createConversation(input: NewConversationInput): Conversation {
  const now = Date.now()
  const c: Conversation = {
    id: randomUUID(),
    title: 'Nova conversa',
    provider: input.provider,
    model: input.model,
    cwd: input.cwd,
    createdAt: now,
    updatedAt: now,
    permissionMode: input.permissionMode ?? 'default',
    subagents: input.subagents,
    accountId: input.accountId ?? null,
    sandbox: input.sandbox ?? 'workspace-write',
    effort: input.effort ?? null,
    items: []
  }
  cache.set(c.id, c)
  saveNow(c.id)
  return c
}

export function updateMeta(id: string, patch: Partial<ConversationMeta>): Conversation | null {
  const c = getConversation(id)
  if (!c) return null
  const next: Conversation = { ...c, ...patch, id: c.id, items: c.items, updatedAt: Date.now() }
  cache.set(id, next)
  scheduleSave(id)
  return next
}

export function applyToConversation(id: string, ev: ChatEvent): void {
  const c = getConversation(id)
  if (!c) return
  if (ev.type === 'meta') {
    updateMeta(id, ev.patch)
    return
  }
  const items: Item[] = applyEvent(c.items, ev)
  if (items !== c.items) {
    cache.set(id, { ...c, items, updatedAt: Date.now() })
    scheduleSave(id)
  }
}

export function deleteConversation(id: string): void {
  cache.delete(id)
  const t = saveTimers.get(id)
  if (t) clearTimeout(t)
  saveTimers.delete(id)
  const f = fileFor(id)
  if (existsSync(f)) unlinkSync(f)
}

function scheduleSave(id: string): void {
  const prev = saveTimers.get(id)
  if (prev) clearTimeout(prev)
  saveTimers.set(
    id,
    setTimeout(() => saveNow(id), 800)
  )
}

export function saveNow(id: string): void {
  const c = cache.get(id)
  if (!c) return
  const f = fileFor(id)
  const tmp = `${f}.tmp`
  writeFileSync(tmp, JSON.stringify(c), 'utf8')
  renameSync(tmp, f)
  saveTimers.delete(id)
}

export function flushAll(): void {
  for (const [id, t] of saveTimers) {
    clearTimeout(t)
    saveNow(id)
  }
}
