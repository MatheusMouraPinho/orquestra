import type { ConversationMeta } from '../shared/types'
import { ClaudeSession } from './claude/claudeSession'
import { CodexSession } from './codex/codexSession'
import { getConversation } from './store/conversations'

type AnySession = ClaudeSession | CodexSession

const sessions = new Map<string, AnySession>()

export function getSession(id: string): AnySession {
  let s = sessions.get(id)
  if (!s) {
    const c = getConversation(id)
    if (!c) throw new Error('Conversa não encontrada')
    s = c.provider === 'claude' ? new ClaudeSession(id) : new CodexSession(id)
    sessions.set(id, s)
  }
  return s
}

export function isBusy(id: string): boolean {
  return sessions.get(id)?.busy ?? false
}

export async function onMetaChanged(prev: ConversationMeta, next: ConversationMeta): Promise<void> {
  const s = sessions.get(next.id)
  if (s instanceof ClaudeSession) await s.applyMeta(prev, next)
}

export function disposeSession(id: string): void {
  sessions.get(id)?.dispose()
  sessions.delete(id)
}

export function disposeAll(): void {
  for (const s of sessions.values()) s.dispose()
  sessions.clear()
}
