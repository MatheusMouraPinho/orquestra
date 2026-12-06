import { BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import type {
  ChatEvent,
  CodexAccountInfo,
  PermissionDecision,
  PermissionRequest
} from '../shared/types'
import { applyToConversation } from './store/conversations'

function send(channel: string, ...args: unknown[]): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, ...args)
  }
}

/** Emite um evento de conversa: persiste e manda para a UI. */
export function emit(conversationId: string, ev: ChatEvent): void {
  applyToConversation(conversationId, ev)
  send('chat:event', conversationId, ev)
}

export function emitAccounts(accounts: CodexAccountInfo[]): void {
  send('accounts:changed', accounts)
}

// ------------------------------------------------------------ Permissões

interface Pending {
  req: PermissionRequest
  resolve: (d: PermissionDecision) => void
}

const pending = new Map<string, Pending>()

export function askPermission(
  req: Omit<PermissionRequest, 'id'>,
  signal?: AbortSignal
): Promise<PermissionDecision> {
  const id = randomUUID()
  const full: PermissionRequest = { ...req, id }
  return new Promise<PermissionDecision>((resolve) => {
    const finish = (d: PermissionDecision): void => {
      if (!pending.has(id)) return
      pending.delete(id)
      send('permission:resolved', id)
      resolve(d)
    }
    pending.set(id, { req: full, resolve: finish })
    signal?.addEventListener('abort', () => finish('deny'), { once: true })
    if (process.env.ORQUESTRA_SELFTEST) {
      console.log('[selftest] permissão aprovada automaticamente:', full.toolName, full.title.slice(0, 120))
      finish('allow')
      return
    }
    send('permission:request', full)
  })
}

export function answerPermission(id: string, decision: PermissionDecision): void {
  pending.get(id)?.resolve(decision)
}

/** Nega tudo o que estiver pendente de uma conversa (ex.: botão Parar). */
export function denyPendingFor(conversationId: string): void {
  for (const p of [...pending.values()]) {
    if (p.req.conversationId === conversationId) p.resolve('deny')
  }
}

/** Reenvia pedidos pendentes (quando a janela recarrega). */
export function pendingPermissions(): PermissionRequest[] {
  return [...pending.values()].map((p) => p.req)
}
