import type { CodexSandbox, Item } from '../../shared/types'
import { emit } from '../bus'
import { ensureHost, type ThreadListener } from './accounts'
import type { ThreadStartResponse } from './protocol/v2/ThreadStartResponse'
import type { ThreadResumeResponse } from './protocol/v2/ThreadResumeResponse'
import type { TurnStartResponse } from './protocol/v2/TurnStartResponse'
import type { ThreadItem } from './protocol/v2/ThreadItem'
import type { Turn } from './protocol/v2/Turn'

export interface RunOptions {
  accountId: string
  conversationId: string
  /** Item pai (card do subagente) — null no chat principal. */
  parentId: string | null
  threadId?: string | null
  cwd: string
  model?: string | null
  effort?: string | null
  sandbox: CodexSandbox
  approvalPolicy: 'never' | 'on-request'
  text: string
  developerInstructions?: string | null
  signal?: AbortSignal
  onServerRequest?: (method: string, params: any) => Promise<unknown>
}

export interface RunResult {
  threadId: string
  status: 'completed' | 'failed' | 'interrupted'
  finalText: string
  errorMessage: string | null
  usageLimit: boolean
  changedFiles: string[]
  inputTokens: number | null
  outputTokens: number | null
  /** Tamanho do contexto na última chamada do modelo e a janela dele. */
  context: { used: number; window: number | null } | null
  durationMs: number
}

const MAX_OUTPUT = 40_000

function cap(s: string | null | undefined): string {
  if (!s) return ''
  return s.length > MAX_OUTPUT ? s.slice(0, MAX_OUTPUT) + `\n… (${s.length - MAX_OUTPUT} caracteres omitidos)` : s
}

function mcpResultText(result: any): string {
  if (!result?.content) return ''
  return result.content
    .map((c: any) => (c?.type === 'text' ? c.text : JSON.stringify(c)))
    .join('\n')
}

/** Executa um turno do Codex numa conta e transmite os itens para a conversa. */
export async function runCodexTurn(o: RunOptions): Promise<RunResult> {
  const started = Date.now()
  const host = await ensureHost(o.accountId)
  const c = host.client

  // ---- thread
  let threadId = o.threadId ?? null
  const common = {
    cwd: o.cwd,
    model: o.model ?? null,
    sandbox: o.sandbox,
    approvalPolicy: o.approvalPolicy,
    developerInstructions: o.developerInstructions ?? null
  }
  if (threadId) {
    try {
      const r = await c.request<ThreadResumeResponse>('thread/resume', { threadId, ...common, excludeTurns: true })
      threadId = r.thread.id
    } catch {
      threadId = null
    }
  }
  if (!threadId) {
    const r = await c.request<ThreadStartResponse>('thread/start', { ...common, threadSource: null })
    threadId = r.thread.id
  }
  const tid = threadId

  // ---- estado do turno
  const pfx = `cx-${tid.slice(-6)}-`
  const seen = new Set<string>()
  const outLen = new Map<string, number>()
  let finalText = ''
  const changed = new Set<string>()
  let inputTokens: number | null = null
  let outputTokens: number | null = null
  let context: RunResult['context'] = null
  let lastError: string | null = null
  let usageLimit = false
  let turnId: string | null = null

  const iid = (item: { id: string }): string => pfx + item.id
  const add = (item: Item): void => {
    seen.add(item.id)
    emit(o.conversationId, { type: 'item-add', item })
  }

  const onStarted = (it: ThreadItem): void => {
    const id = iid(it)
    const parentId = o.parentId
    switch (it.type) {
      case 'agentMessage':
        add({ kind: 'text', id, text: it.text ?? '', parentId })
        break
      case 'reasoning':
        add({ kind: 'thinking', id, text: (it.summary ?? []).join('\n'), parentId })
        break
      case 'commandExecution':
        add({ kind: 'tool', id, name: 'Comando', title: it.command, input: { command: it.command, cwd: it.cwd }, status: 'running', parentId, output: '' })
        break
      case 'fileChange':
        add({
          kind: 'tool',
          id,
          name: 'Editar arquivos',
          title: it.changes.map((ch) => ch.path).join(', '),
          status: 'running',
          parentId,
          diff: it.changes.map((ch) => ch.diff).join('\n')
        })
        break
      case 'mcpToolCall':
        add({ kind: 'tool', id, name: `${it.server}.${it.tool}`, title: `${it.server}.${it.tool}`, input: it.arguments, status: 'running', parentId })
        break
      case 'webSearch':
        add({ kind: 'tool', id, name: 'Busca web', title: (it as any).query ?? '', status: 'running', parentId })
        break
      case 'contextCompaction':
        add({ kind: 'notice', id, level: 'info', text: 'Contexto compactado.', parentId })
        break
      default:
        break
    }
  }

  const onCompleted = (it: ThreadItem): void => {
    const id = iid(it)
    if (!seen.has(id)) onStarted(it)
    if (!seen.has(id)) return
    switch (it.type) {
      case 'agentMessage':
        finalText = it.text ?? finalText
        emit(o.conversationId, { type: 'item-update', id, patch: { text: it.text ?? '' } })
        break
      case 'reasoning': {
        const t = [...(it.summary ?? [])].join('\n')
        if (t) emit(o.conversationId, { type: 'item-update', id, patch: { text: t } })
        break
      }
      case 'commandExecution': {
        const status = it.status === 'completed' && (it.exitCode ?? 0) === 0 ? 'done' : it.status === 'declined' ? 'denied' : 'error'
        emit(o.conversationId, { type: 'item-update', id, patch: { status, output: cap(it.aggregatedOutput ?? '') } })
        break
      }
      case 'fileChange': {
        it.changes.forEach((ch) => changed.add(ch.path))
        const status = it.status === 'completed' ? 'done' : it.status === 'declined' ? 'denied' : 'error'
        emit(o.conversationId, {
          type: 'item-update',
          id,
          patch: { status, diff: it.changes.map((ch) => ch.diff).join('\n') }
        })
        break
      }
      case 'mcpToolCall':
        emit(o.conversationId, {
          type: 'item-update',
          id,
          patch: { status: it.error ? 'error' : 'done', output: cap(it.error?.message ?? mcpResultText(it.result)) }
        })
        break
      case 'webSearch':
        emit(o.conversationId, { type: 'item-update', id, patch: { status: 'done', title: (it as any).query ?? '' } })
        break
      default:
        break
    }
  }

  return await new Promise<RunResult>((resolve, reject) => {
    let finished = false
    const finish = (turn: Turn | null, status: RunResult['status']): void => {
      if (finished) return
      finished = true
      host.threads.delete(tid)
      o.signal?.removeEventListener('abort', onAbort)
      const err = turn?.error ?? null
      if (err) {
        lastError = err.message
        if (err.codexErrorInfo === 'usageLimitExceeded') usageLimit = true
      }
      resolve({
        threadId: tid,
        status,
        finalText,
        errorMessage: lastError,
        usageLimit,
        changedFiles: [...changed],
        inputTokens,
        outputTokens,
        context,
        durationMs: Date.now() - started
      })
    }

    const listener: ThreadListener = {
      onNotification(method, p) {
        if (turnId && p?.turnId && p.turnId !== turnId) return
        switch (method) {
          case 'item/started':
            onStarted(p.item)
            break
          case 'item/completed':
            onCompleted(p.item)
            break
          case 'item/agentMessage/delta': {
            const id = pfx + p.itemId
            if (!seen.has(id)) add({ kind: 'text', id, text: '', parentId: o.parentId })
            emit(o.conversationId, { type: 'item-append', id, field: 'text', delta: p.delta })
            break
          }
          case 'item/reasoning/summaryTextDelta': {
            const id = pfx + p.itemId
            if (!seen.has(id)) add({ kind: 'thinking', id, text: '', parentId: o.parentId })
            emit(o.conversationId, { type: 'item-append', id, field: 'text', delta: p.delta })
            break
          }
          case 'item/commandExecution/outputDelta': {
            const id = pfx + p.itemId
            const len = (outLen.get(id) ?? 0) + String(p.delta).length
            outLen.set(id, len)
            if (seen.has(id) && len <= MAX_OUTPUT) emit(o.conversationId, { type: 'item-append', id, field: 'output', delta: p.delta })
            break
          }
          case 'thread/tokenUsage/updated': {
            const u = p.tokenUsage?.last
            if (u) {
              inputTokens = (inputTokens ?? 0) + (u.inputTokens ?? 0)
              outputTokens = (outputTokens ?? 0) + (u.outputTokens ?? 0)
              const used = u.totalTokens ?? (u.inputTokens ?? 0) + (u.outputTokens ?? 0)
              if (used > 0) context = { used, window: p.tokenUsage.modelContextWindow ?? null }
            }
            break
          }
          case 'error':
            if (!p.willRetry) {
              lastError = p.error?.message ?? 'Erro'
              if (p.error?.codexErrorInfo === 'usageLimitExceeded') usageLimit = true
            }
            break
          case 'turn/completed': {
            const t: Turn = p.turn
            finish(t, t.status === 'completed' ? 'completed' : t.status === 'interrupted' ? 'interrupted' : 'failed')
            break
          }
          case 'orquestra/exit':
            lastError = lastError ?? 'O processo do Codex foi encerrado.'
            finish(null, 'failed')
            break
        }
      },
      onServerRequest: o.onServerRequest
    }
    host.threads.set(tid, listener)

    const onAbort = (): void => {
      if (turnId) void c.request('turn/interrupt', { threadId: tid, turnId }).catch(() => undefined)
      else finish(null, 'interrupted')
    }
    o.signal?.addEventListener('abort', onAbort, { once: true })

    c.request<TurnStartResponse>('turn/start', {
      threadId: tid,
      input: [{ type: 'text', text: o.text, text_elements: [] }],
      ...(o.effort ? { effort: o.effort } : {}),
      ...(o.model ? { model: o.model } : {})
    })
      .then((r) => {
        turnId = r.turn.id
        if (o.signal?.aborted) onAbort()
      })
      .catch((e) => {
        host.threads.delete(tid)
        if (!finished) {
          finished = true
          reject(e)
        }
      })
  })
}
