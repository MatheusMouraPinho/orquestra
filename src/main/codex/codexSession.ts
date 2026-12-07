import { randomUUID } from 'node:crypto'
import type { Conversation, PermissionDecision } from '../../shared/types'
import { askPermission, denyPendingFor, emit } from '../bus'
import { getConversation } from '../store/conversations'
import { getSettings } from '../settings'
import { accountLabel, markUsageLimited } from './accounts'
import { noAccountMessage, pickAccount } from './accountPool'
import { runCodexTurn, type RunResult } from './codexRunner'
import { RpcRequestError } from './appServerClient'

/** Erro do próprio codex.exe (não abriu, caiu, não entende o pedido): oferece baixar a versão testada. */
function codexFix(e: any): 'codex' | undefined {
  if (e?.fix) return e.fix
  if (['ENOENT', 'EACCES', 'EPERM', 'UNKNOWN'].includes(e?.code)) return 'codex'
  if (e instanceof RpcRequestError && [-32700, -32600, -32601, -32602].includes(e.rpc?.code)) return 'codex'
  if (/app-server saiu|app-server não está rodando/.test(e?.message ?? '')) return 'codex'
  return undefined
}

export function isUsageLimitError(e: unknown): boolean {
  const msg = String((e as any)?.message ?? e)
  return /usage.?limit|usageLimitExceeded|hit your usage limit/i.test(msg)
}

/** Resumo do histórico para continuar a conversa em outra conta (fallback). */
export function transcriptSeed(c: Conversation, maxChars = 24_000): string {
  const lines: string[] = []
  for (const it of c.items) {
    if (it.kind === 'user') lines.push(`USUÁRIO: ${it.text}`)
    else if (it.kind === 'text' && !it.parentId) lines.push(`ASSISTENTE: ${it.text}`)
    else if (it.kind === 'tool' && !it.parentId) lines.push(`[ferramenta ${it.name}: ${it.title}]`)
  }
  let text = lines.join('\n\n')
  if (text.length > maxChars) text = '…\n' + text.slice(text.length - maxChars)
  return (
    'Esta conversa começou em outra sessão e foi transferida para você. Histórico anterior ' +
    '(use como contexto; os arquivos no disco refletem o estado atual):\n\n' +
    text
  )
}

function mapDecision(method: string, d: PermissionDecision): unknown {
  if (method === 'applyPatchApproval' || method === 'execCommandApproval') {
    if (d === 'allow') return { decision: 'approved' }
    if (d === 'allow-always') return { decision: 'approved_for_session' }
    return { decision: { denied: { rejection: 'Negado pelo usuário' } } }
  }
  if (d === 'allow') return { decision: 'accept' }
  if (d === 'allow-always') return { decision: 'acceptForSession' }
  return { decision: 'decline' }
}

/** Conversa com GPT como modelo principal. */
export class CodexSession {
  private abort: AbortController | null = null
  /** Manda mais uma mensagem para dentro do turno em andamento. */
  private steer: { current: ((text: string, images?: string[]) => Promise<void>) | null } = { current: null }
  private queued: { text: string; images: string[]; itemId: string | null }[] = []
  /** "Enviar agora": o turno foi parado para a fila entrar já (a fila não é descartada). */
  private flushOnStop = false
  busy = false

  constructor(public readonly conversationId: string) {}

  private conv(): Conversation {
    const c = getConversation(this.conversationId)
    if (!c) throw new Error('Conversa não encontrada')
    return c
  }

  private async approval(method: string, params: any): Promise<unknown> {
    const id = this.conversationId
    if (method === 'item/commandExecution/requestApproval' || method === 'execCommandApproval') {
      const cmd = params.command ?? (Array.isArray(params.command) ? params.command.join(' ') : '')
      const d = await askPermission(
        {
          conversationId: id,
          provider: 'codex',
          toolName: 'Comando',
          title: String(cmd || 'Executar comando'),
          detail: [params.reason, params.cwd ? `Pasta: ${params.cwd}` : null].filter(Boolean).join('\n'),
          canAlways: true
        },
        this.abort?.signal
      )
      return mapDecision(method, d)
    }
    if (method === 'item/fileChange/requestApproval' || method === 'applyPatchApproval') {
      const d = await askPermission(
        {
          conversationId: id,
          provider: 'codex',
          toolName: 'Alterar arquivos',
          title: 'Aplicar alterações nos arquivos',
          detail: [params.reason, params.grantRoot ? `Liberar escrita em: ${params.grantRoot}` : null].filter(Boolean).join('\n'),
          canAlways: true
        },
        this.abort?.signal
      )
      return mapDecision(method, d)
    }
    if (method === 'item/permissions/requestApproval') {
      const d = await askPermission(
        {
          conversationId: id,
          provider: 'codex',
          toolName: 'Permissões extras',
          title: 'O GPT pediu permissões adicionais (rede/arquivos)',
          detail: [params.reason, JSON.stringify(params.permissions, null, 2)].filter(Boolean).join('\n'),
          canAlways: true
        },
        this.abort?.signal
      )
      if (d === 'deny') return { permissions: {}, scope: 'turn' }
      const p = params.permissions ?? {}
      return {
        permissions: { ...(p.network ? { network: p.network } : {}), ...(p.fileSystem ? { fileSystem: p.fileSystem } : {}) },
        scope: d === 'allow-always' ? 'session' : 'turn'
      }
    }
    if (method === 'item/tool/requestUserInput') return { answers: {} }
    if (method === 'mcpServer/elicitation/request') return { action: 'decline', content: null, _meta: null }
    throw new Error(`Pedido não suportado: ${method}`)
  }

  /**
   * Com o GPT trabalhando, a mensagem entra no turno em andamento (turn/steer); se não der (o turno
   * está acabando), fica na fila e vira o próximo turno.
   */
  async send(text: string, images: string[] = [], echo = true): Promise<void> {
    const id = this.conversationId
    const start = this.conv()
    const firstMessage = !start.items.some((i) => i.kind === 'user')
    const during = this.busy
    const itemId = randomUUID()
    if (echo)
      emit(id, {
        type: 'item-add',
        item: { kind: 'user', id: itemId, text, ts: Date.now(), ...(images.length ? { images } : {}), ...(during ? { delivery: 'queued' as const } : {}) }
      })
    if (during) {
      const steer = this.steer.current
      if (steer) {
        try {
          await steer(text, images)
          // o Codex aceitou a mensagem dentro do turno em andamento
          if (echo) emit(id, { type: 'item-update', id: itemId, patch: { delivery: 'delivered' } })
          return
        } catch {
          /* o turno já estava fechando: vai para a fila */
        }
      }
      this.queued.push({ text, images, itemId: echo ? itemId : null })
      return
    }
    if (firstMessage) emit(id, { type: 'meta', patch: { title: (text || 'Imagem').slice(0, 60) } })
    this.busy = true
    emit(id, { type: 'busy', busy: true })
    this.abort = new AbortController()
    const tried = new Set<string>()
    try {
      for (;;) {
        const c = this.conv()
        const accountId = pickAccount(c.accountId, tried)
        if (!accountId) {
          emit(id, { type: 'item-add', item: { kind: 'notice', id: randomUUID(), level: 'error', text: noAccountMessage(c.accountId) } })
          break
        }
        tried.add(accountId)
        const sameThread = c.codexThreadId && c.codexThreadAccountId === accountId
        const hasHistory = c.items.filter((i) => i.kind === 'user').length > 1
        if (c.codexThreadAccountId && c.codexThreadAccountId !== accountId) {
          emit(id, {
            type: 'item-add',
            item: {
              kind: 'notice',
              id: randomUUID(),
              level: 'warn',
              text: `Continuando na conta "${accountLabel(accountId)}" (a anterior está indisponível ou no limite).`
            }
          })
        }
        let result: RunResult
        try {
          result = await runCodexTurn({
            accountId,
            conversationId: id,
            parentId: null,
            threadId: sameThread ? c.codexThreadId : null,
            cwd: c.cwd,
            model: c.model,
            effort: c.effort ?? null,
            sandbox: c.sandbox ?? 'workspace-write',
            approvalPolicy: 'on-request',
            text,
            images,
            developerInstructions: !sameThread && hasHistory ? transcriptSeed(c) : null,
            signal: this.abort.signal,
            onServerRequest: (m, p) => this.approval(m, p),
            steer: this.steer
          })
        } catch (e) {
          if (isUsageLimitError(e) && getSettings().autoFallback) {
            await markUsageLimited(accountId)
            continue
          }
          throw e
        }
        emit(id, {
          type: 'meta',
          patch: { codexThreadId: result.threadId, codexThreadAccountId: accountId, ...(result.context ? { context: result.context } : {}) }
        })
        if (result.usageLimit) {
          await markUsageLimited(accountId)
          if (getSettings().autoFallback && !this.abort.signal.aborted) continue
        }
        if (result.status === 'failed' && result.errorMessage) {
          emit(id, { type: 'item-add', item: { kind: 'notice', id: randomUUID(), level: 'error', text: result.errorMessage } })
        }
        emit(id, {
          type: 'item-add',
          item: {
            kind: 'turn-end',
            id: randomUUID(),
            durationMs: result.durationMs,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens
          }
        })
        break
      }
    } catch (e) {
      emit(id, { type: 'item-add', item: { kind: 'notice', id: randomUUID(), level: 'error', text: (e as Error).message, fix: codexFix(e) } })
    } finally {
      const stopped = !!this.abort?.signal.aborted && !this.flushOnStop
      this.flushOnStop = false
      this.busy = false
      this.abort = null
      emit(id, { type: 'busy', busy: false })
      // mensagens mandadas no fim do turno: seguem como o próximo (Parar descarta)
      const next = this.queued.splice(0)
      // a fila vira o próximo turno: entregue agora
      if (!stopped) for (const q of next) if (q.itemId) emit(this.conversationId, { type: 'item-update', id: q.itemId, patch: { delivery: 'delivered' } })
      if (next.length && !stopped)
        void this.send(
          next.map((q) => q.text).filter(Boolean).join('\n\n'),
          next.flatMap((q) => q.images),
          false
        )
    }
  }

  /** "Enviar agora": para o turno atual e manda o que estava na fila em seguida. */
  sendNow(itemId: string): void {
    if (!this.busy || !this.queued.some((q) => q.itemId === itemId)) return
    this.flushOnStop = true
    this.abort?.abort()
    denyPendingFor(this.conversationId)
  }

  stop(): void {
    for (const q of this.queued) if (q.itemId) emit(this.conversationId, { type: 'item-update', id: q.itemId, patch: { delivery: 'dropped' } })
    this.queued = []
    this.flushOnStop = false
    this.abort?.abort()
    denyPendingFor(this.conversationId)
  }

  dispose(): void {
    this.stop()
  }
}
