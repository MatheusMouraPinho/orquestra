import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ChatEvent, Conversation, ConversationMeta, Item, NewConversationInput } from '../../shared/types'
import { applyEvent } from '../../shared/reducer'
import { conversationsDir } from '../paths'
import { readJson } from '../json'
import { compactHistory } from './compactHistory'
import { ConversationFile } from './conversationFile'

const cache = new Map<string, ConversationFile>()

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
  if (cached) return cached.current
  const f = fileFor(id)
  if (!existsSync(f)) return null
  try {
    const file = new ConversationFile(f, readJson<Conversation>(f))
    const c = file.current
    // Itens que ficaram "rodando" quando o app fechou (o segundo plano morre junto com a sessão)
    c.items = c.items.map((i) => {
      if (i.kind !== 'tool') return i
      let out = i.status === 'running' ? { ...i, status: 'error' as const } : i
      if (out.task?.status === 'running') out = { ...out, task: { ...out.task, status: 'stopped' as const } }
      return out
    })
    cache.set(id, file)
    // Reduz os comandos antigos e regrava em segundo plano. Sem mexer em updatedAt: abrir não reordena a lista.
    const items = compactHistory(c.items)
    if (items !== c.items) file.update({ ...c, items })
    return file.current
  } catch (error) {
    console.warn('[conversa] não foi possível abrir', f, error)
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
  // Arquivo novo e vazio, já visível em conv:list antes de voltar à janela.
  const f = fileFor(c.id)
  writeFileSync(f, JSON.stringify(c), { flag: 'wx' })
  cache.set(c.id, new ConversationFile(f, c))
  return c
}

export function updateMeta(id: string, patch: Partial<ConversationMeta>): Conversation | null {
  const c = getConversation(id)
  if (!c) return null
  const next: Conversation = { ...c, ...patch, id: c.id, items: c.items, updatedAt: Math.max(c.updatedAt + 1, Date.now()) }
  cache.get(id)!.update(next)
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
    cache.get(id)!.update({ ...c, items, updatedAt: Math.max(c.updatedAt + 1, Date.now()) })
  }
}

export async function deleteConversation(id: string): Promise<void> {
  if (!getConversation(id)) return
  await cache.get(id)!.remove()
  cache.delete(id)
}

export async function flushAll(): Promise<void> {
  const results = await Promise.allSettled([...cache.values()].map((file) => file.flush()))
  const failure = results.find((r) => r.status === 'rejected')
  if (failure) throw failure.reason
}
