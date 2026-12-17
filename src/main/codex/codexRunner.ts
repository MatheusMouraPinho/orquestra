import type { CodexSandbox, Item } from '../../shared/types'
import { emit } from '../bus'
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { accountHome, ensureHost, listCodexModels, type ThreadListener } from './accounts'
import { getSettings } from '../settings'
import type { ThreadForkResponse } from './protocol/v2/ThreadForkResponse'
import { writableRootsConfig } from './writableRoots'
import type { ThreadStartResponse } from './protocol/v2/ThreadStartResponse'
import type { ThreadResumeResponse } from './protocol/v2/ThreadResumeResponse'
import type { TurnStartResponse } from './protocol/v2/TurnStartResponse'
import type { ThreadItem } from './protocol/v2/ThreadItem'
import type { Turn } from './protocol/v2/Turn'

let fakedCapacity = 0

/** Texto + prints anexados (o Codex lê o arquivo da imagem). */
function userInput(text: string, images: string[] = []): unknown[] {
  return [...(text || !images.length ? [{ type: 'text', text, text_elements: [] }] : []), ...images.map((path) => ({ type: 'localImage', path }))]
}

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
  /** prints anexados (caminhos de arquivo) */
  images?: string[]
  developerInstructions?: string | null
  signal?: AbortSignal
  onServerRequest?: (method: string, params: any) => Promise<unknown>
  /** Preenchido enquanto o turno roda: manda mais uma mensagem para dentro dele (turn/steer). */
  steer?: { current: ((text: string, images?: string[]) => Promise<void>) | null }
  /**
   * Modelo sem capacidade na OpenAI: em vez de o Codex esperar ~5 min para tentar de novo, interrompe
   * o turno e devolve capacity=true (quem chamou continua com outro modelo).
   */
  abortOnCapacity?: boolean
  /**
   * Continua um thread de OUTRA conta (ex.: ela bateu o limite no meio da tarefa): copia o arquivo da
   * sessão para esta conta e faz um fork dele, com todo o histórico. Ignorado se threadId vier junto.
   */
  forkFrom?: { threadId: string; path: string } | null
}

export interface RunResult {
  threadId: string
  /** Arquivo da sessão (rollout) do thread, para continuar em outra conta. */
  threadPath: string | null
  status: 'completed' | 'failed' | 'interrupted'
  finalText: string
  errorMessage: string | null
  usageLimit: boolean
  /** Interrompido porque o modelo estava sem capacidade (só com abortOnCapacity). */
  capacity: boolean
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

/**
 * Modo Rápido do Codex (Configurações): "priority", como o "Rápido" do Codex oficial (não evita o
 * "Selected model is at capacity": testado, ele aparece também com priority).
 * Vai em cada turno (serviceTierForTurn): no thread ele ficaria valendo mesmo depois de desligar.
 * Desligado não manda nada (velocidade padrão, como sempre foi).
 */
async function serviceTier(model: string | null | undefined): Promise<'priority' | null> {
  if (!getSettings().gptPriority) return null
  const list = await listCodexModels().catch(() => [])
  const m = list.find((x) => (model ? x.id === model : x.isDefault))
  // modelo fora da lista: manda assim mesmo (os modelos do catálogo aceitam)
  return !m || m.priority ? 'priority' : null
}

/** Executa um turno do Codex numa conta e transmite os itens para a conversa. */
export async function runCodexTurn(o: RunOptions): Promise<RunResult> {
  const started = Date.now()
  const host = await ensureHost(o.accountId)
  const c = host.client

  // ---- thread
  let threadId = o.threadId ?? null
  // pastas extras com escrita (Unreal do projeto, as escolhidas nas Configurações): por thread
  const roots = o.sandbox === 'workspace-write' ? writableRootsConfig(o.cwd) : null
  const common = {
    ...(roots ? { config: roots } : {}),
    cwd: o.cwd,
    model: o.model ?? null,
    sandbox: o.sandbox,
    approvalPolicy: o.approvalPolicy,
    // os pedidos de permissão vêm para o app (desde o Codex 0.177 o padrão pode ser a revisão automática)
    approvalsReviewer: 'user' as const,
    developerInstructions: o.developerInstructions ?? null
  }
  const tier = await serviceTier(o.model)
  let threadPath: string | null = null
  if (threadId) {
    try {
      const r = await c.request<ThreadResumeResponse>('thread/resume', { threadId, ...common, excludeTurns: true })
      threadId = r.thread.id
      threadPath = r.thread.path
    } catch {
      threadId = null
    }
  }
  if (!threadId && o.forkFrom && existsSync(o.forkFrom.path)) {
    // o app-server só acha o thread dentro das sessões da própria conta (por caminho exige a API
    // experimental): copia o arquivo para cá, faz o fork e apaga a cópia (o fork tem o histórico todo)
    // mesmo lugar relativo (sessions\AAAA\MM\DD\rollout-….jsonl), que é onde o Codex procura
    const rel = o.forkFrom.path.split(/[\\/]sessions[\\/]/).pop() ?? basename(o.forkFrom.path)
    const copy = join(accountHome(o.accountId), 'sessions', rel)
    try {
      mkdirSync(dirname(copy), { recursive: true })
      copyFileSync(o.forkFrom.path, copy)
      const r = await c.request<ThreadForkResponse>('thread/fork', { threadId: o.forkFrom.threadId, ...common, excludeTurns: true, threadSource: null })
      threadId = r.thread.id
      threadPath = r.thread.path
    } catch {
      threadId = null
    } finally {
      rmSync(copy, { force: true })
    }
  }
  if (!threadId) {
    const r = await c.request<ThreadStartResponse>('thread/start', { ...common, threadSource: null })
    threadId = r.thread.id
    threadPath = r.thread.path
  }
  const tid = threadId

  // ---- estado do turno
  const pfx = `cx-${tid.slice(-6)}-`
  const seen = new Set<string>()
  const openTools = new Set<string>()
  const outLen = new Map<string, number>()
  let finalText = ''
  const changed = new Set<string>()
  let inputTokens: number | null = null
  let outputTokens: number | null = null
  let context: RunResult['context'] = null
  let lastError: string | null = null
  let usageLimit = false
  let capacity = false
  let turnId: string | null = null

  const iid = (item: { id: string }): string => pfx + item.id
  const add = (item: Item): void => {
    seen.add(item.id)
    if (item.kind === 'tool' && item.status === 'running') openTools.add(item.id)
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
        add({ kind: 'tool', id, name: 'Comando', title: it.command, input: { command: it.command, cwd: it.cwd }, status: 'running', parentId, output: '', startedAt: Date.now() })
        break
      case 'fileChange':
        add({
          kind: 'tool',
          id,
          name: 'Editar arquivos',
          title: it.changes.map((ch) => ch.path).join(', '),
          status: 'running',
          parentId,
          startedAt: Date.now(),
          diff: it.changes.map((ch) => ch.diff).join('\n')
        })
        break
      case 'mcpToolCall':
        add({ kind: 'tool', id, name: `${it.server}.${it.tool}`, title: `${it.server}.${it.tool}`, input: it.arguments, status: 'running', parentId, startedAt: Date.now() })
        break
      case 'webSearch':
        add({ kind: 'tool', id, name: 'Busca web', title: (it as any).query ?? '', status: 'running', parentId, startedAt: Date.now() })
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
    openTools.delete(id)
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
        emit(o.conversationId, { type: 'item-update', id, patch: { status, output: cap(it.aggregatedOutput ?? ''), endedAt: Date.now() } })
        break
      }
      case 'fileChange': {
        it.changes.forEach((ch) => changed.add(ch.path))
        const status = it.status === 'completed' ? 'done' : it.status === 'declined' ? 'denied' : 'error'
        emit(o.conversationId, {
          type: 'item-update',
          id,
          patch: { status, endedAt: Date.now(), diff: it.changes.map((ch) => ch.diff).join('\n') }
        })
        break
      }
      case 'mcpToolCall':
        emit(o.conversationId, {
          type: 'item-update',
          id,
          patch: { status: it.error ? 'error' : 'done', output: cap(it.error?.message ?? mcpResultText(it.result)), endedAt: Date.now() }
        })
        break
      case 'webSearch':
        emit(o.conversationId, { type: 'item-update', id, patch: { status: 'done', title: (it as any).query ?? '', endedAt: Date.now() } })
        break
      default:
        break
    }
  }

  return await new Promise<RunResult>((resolve, reject) => {
    let finished = false
    const close = (): void => {
      finished = true
      host.threads.delete(tid)
      if (o.steer) o.steer.current = null
      o.signal?.removeEventListener('abort', onAbort)
      // Em uma interrupção pode faltar item/completed para o último comando.
      for (const id of openTools) emit(o.conversationId, { type: 'item-update', id, patch: { status: 'error', endedAt: Date.now() } })
    }
    const finish = (turn: Turn | null, status: RunResult['status']): void => {
      if (finished) return
      close()
      const err = turn?.error ?? null
      if (err) {
        lastError = err.message
        if (err.codexErrorInfo === 'usageLimitExceeded') usageLimit = true
      }
      resolve({
        threadId: tid,
        threadPath,
        status,
        finalText,
        errorMessage: lastError,
        usageLimit,
        capacity,
        changedFiles: [...changed],
        inputTokens,
        outputTokens,
        context,
        durationMs: Date.now() - started
      })
    }

    /**
     * O Codex vai refazer o pedido ao modelo sozinho (ex.: "modelo sem capacidade" = espera ~5 min).
     * Com abortOnCapacity, interrompe para quem chamou seguir com outro modelo; senão avisa no card,
     * que sem isso parece travado.
     */
    const retrying = (msg: string, delaySec: number | null): void => {
      const full = /at capacity|overloaded/i.test(msg)
      if (full && o.abortOnCapacity && turnId) {
        if (capacity) return
        capacity = true
        void c.request('turn/interrupt', { threadId: tid, turnId }).catch(() => undefined)
        return
      }
      const why = full ? `o modelo ${o.model ?? ''} está sem capacidade na OpenAI agora`.replace('  ', ' ') : `falha temporária (${msg.slice(0, 160)})`
      const when = delaySec ? `em ${delaySec >= 90 ? `${Math.round(delaySec / 60)} min` : `${Math.round(delaySec)} s`}` : 'em instantes'
      add({ kind: 'notice', id: `${pfx}retry-${Date.now()}`, level: 'warn', parentId: o.parentId, text: `GPT: ${why}. O Codex tenta de novo sozinho ${when}.` })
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
            } else retrying(String(p.error?.message ?? 'falha temporária'), null)
            break
          case 'orquestra/retry':
            // visto no log do Codex (stderr): ele vai refazer o pedido ao modelo daqui a delaySec
            retrying(String(p.message ?? ''), Number(p.delaySec) || null)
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
    if (o.signal?.aborted) return finish(null, 'interrupted')
    o.signal?.addEventListener('abort', onAbort, { once: true })

    c.request<TurnStartResponse>('turn/start', {
      threadId: tid,
      input: userInput(o.text, o.images),
      ...(o.effort ? { effort: o.effort } : {}),
      ...(o.model ? { model: o.model } : {}),
      ...(tier ? { serviceTierForTurn: tier } : {})
    })
      .then((r) => {
        turnId = r.turn.id
        const expectedTurnId = r.turn.id
        if (o.steer && !finished) {
          o.steer.current = async (text, images) => {
            await c.request('turn/steer', { threadId: tid, input: userInput(text, images), expectedTurnId })
          }
        }
        if (o.signal?.aborted) onAbort()
        // diagnóstico (autoteste): finge "sem capacidade" nos primeiros N turnos deste processo (ORQUESTRA_FAKE_CAPACITY=N)
        if (process.env.ORQUESTRA_FAKE_CAPACITY && o.abortOnCapacity && fakedCapacity < (Number(process.env.ORQUESTRA_FAKE_CAPACITY) || 1)) {
          // só conta se o turno ainda estiver rodando (um erro real antes disso, ex.: modelo fora do plano, não gasta a vez)
          setTimeout(() => {
            if (finished) return
            fakedCapacity++
            retrying('Selected model is at capacity. Please try a different model.', 330)
          }, 2000)
        }
      })
      .catch((e) => {
        if (!finished) {
          close()
          reject(e)
        }
      })
  })
}
