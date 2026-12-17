import { query, type EffortLevel, type Query, type SDKMessage, type SDKUserMessage, type PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { BgTask, ClaudePermissionMode, Conversation, ConversationMeta } from '../../shared/types'
import { isClaudeSubagentTool, toolTitle } from '../../shared/tools'
import { ultracodeOn } from '../../shared/subagents'
import { askPermission, denyPendingFor, emit } from '../bus'
import { getConversation } from '../store/conversations'
import { runtimePath, runtimeReady } from '../runtime'
import { listCodexModels } from '../codex/accounts'
import { imageType } from '../attachments'
import { noteRateLimitEvent, refreshClaudeUsage } from './usage'
import {
  createGptServer,
  gptConfigNote,
  GPT_ACCOUNTS_TOOL,
  GPT_AGENT_EDIT_TOOL,
  GPT_AGENT_TOOL,
  GPT_SERVER,
  gptEnabled,
  isGptAgentTool,
  subagentSystemPrompt,
  type AgentOutcome
} from './gptSubagents'

/** Mensagem com prints anexados: as imagens vão antes do texto, como no Claude Code. */
function withImages(text: string, images: string[]): SDKUserMessage['message']['content'] {
  return [
    ...images.map((p) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: imageType(p), data: readFileSync(p).toString('base64') } })),
    ...(text ? [{ type: 'text' as const, text }] : [])
  ]
}

const MAX_OUTPUT = 40_000
const EFFORTS: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max']

/**
 * Ultracode só funciona com os Workflows do Claude Code ligados na sessão; só "ultracode: true"
 * é aceito sem erro mas não faz nada (testado: sem enableWorkflows não aparece a ferramenta Workflow).
 * Ao desligar, null devolve o enableWorkflows à configuração do próprio usuário.
 */
const ULTRACODE_ON = { enableWorkflows: true, ultracode: true }
const ULTRACODE_OFF = { enableWorkflows: null, ultracode: false }

/**
 * Janela do auto compact: a mesma do Claude Code (400k; compacta perto de 367k).
 * Pelo SDK a sessão às vezes não pega esse valor e fica com 1M, deixando o contexto crescer até ~967k
 * (cada turno relê tudo e gasta bem mais). Só vale se o usuário não configurou a dele.
 */
const COMPACT_WINDOW = 400_000

function userSetsCompactWindow(cwd: string): boolean {
  const files = [
    join(homedir(), '.claude', 'settings.json'),
    join(cwd, '.claude', 'settings.json'),
    join(cwd, '.claude', 'settings.local.json')
  ]
  return files.some((f) => {
    try {
      return existsSync(f) && readFileSync(f, 'utf8').includes('autoCompactWindow')
    } catch {
      return false
    }
  })
}

/** Subagentes GPT ligados exige reabrir a sessão (o servidor MCP entra na abertura); o resto muda ao vivo. */
function gptSetup(c: ConversationMeta): string {
  return gptEnabled(c.subagents) ? 'on' : 'off'
}

/** Modelos, conta e raciocínio dos subagentes GPT: mudam ao vivo (o Claude recebe uma nota). */
function gptChoice(c: ConversationMeta): string {
  const cfg = c.subagents
  return gptEnabled(cfg) ? JSON.stringify([cfg!.gptModels, cfg!.gptAccountId, cfg!.gptEffort]) : 'off'
}

/** Esforço escolhido na conversa (null = o recomendado do modelo, decidido pelo Claude Code). */
function effortOf(c: ConversationMeta): EffortLevel | null {
  return EFFORTS.includes(c.effort as EffortLevel) ? (c.effort as EffortLevel) : null
}

function cap(s: string): string {
  return s.length > MAX_OUTPUT ? s.slice(0, MAX_OUTPUT) + `\n… (${s.length - MAX_OUTPUT} caracteres omitidos)` : s
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((c: any) => (c?.type === 'text' ? c.text : c?.type === 'image' ? '[imagem]' : JSON.stringify(c)))
      .join('\n')
  }
  return content == null ? '' : JSON.stringify(content)
}

/** Fila assíncrona usada como entrada em streaming do SDK (várias mensagens na mesma sessão). */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = []
  private waiters: ((r: IteratorResult<SDKUserMessage>) => void)[] = []
  private closed = false

  push(m: SDKUserMessage): void {
    const w = this.waiters.shift()
    if (w) w({ value: m, done: false })
    else this.items.push(m)
  }

  close(): void {
    this.closed = true
    for (const w of this.waiters.splice(0)) w({ value: undefined as any, done: true })
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const m = this.items.shift()
        if (m) return Promise.resolve({ value: m, done: false })
        if (this.closed) return Promise.resolve({ value: undefined as any, done: true })
        return new Promise((resolve) => this.waiters.push(resolve))
      }
    }
  }
}

export class ClaudeSession {
  private q: Query | null = null
  private input: InputQueue | null = null
  private starting: Promise<void> | null = null
  private pendingTurns = 0
  private alwaysAllow = new Set<string>()
  private streamed = new Set<string>()
  private currentMsg = new Map<string, string>()
  /** Chamadas do turno principal que ainda não receberam tool_result. */
  private openTools = new Set<string>()
  private pendingGpt: { id: string; prompt: string }[] = []
  /** Prompts de subagente GPT de edição já aprovados no canUseTool (a ferramenta não pergunta de novo). */
  private approvedGptEdits: string[] = []
  private stopCtrl = new AbortController()
  private restartPending = false
  /** Tarefas em segundo plano (workflow do Ultracode, subagente, comando) e o card de cada uma. */
  private tasks = new Map<string, { itemId: string; task: BgTask }>()
  /** Tarefas vivas agora, como o Claude Code informa (sinal de nível, já sem as "ambientes"). */
  private liveTasks = new Set<string>()
  /** Subagentes GPT em segundo plano (rodam no app, o Claude Code não sabe deles). */
  private gptTasks = new Map<string, { itemId: string; task: BgTask; abort: AbortController }>()
  /** Estado da sessão no Claude Code: só fica "idle" quando turno e segundo plano acabaram. */
  private state: 'idle' | 'running' | 'requires_action' | null = null
  /** Distingue o fim de um turno do idle inicial, antes da primeira mensagem. */
  private turnStarted = false
  /** Mensagens mandadas com o Claude trabalhando que ele ainda não leu (uuid = id do item). */
  private queuedUser = new Set<string>()
  /** "Enviar agora": o turno foi interrompido de propósito (o aviso de turno cortado não é erro). */
  private softStop = false
  /** Configuração dos subagentes GPT mudou com a sessão aberta: vai para o Claude junto da próxima mensagem. */
  private gptNote: string | null = null

  constructor(public readonly conversationId: string) {}

  get busy(): boolean {
    return this.pendingTurns > 0
  }

  /** Turno rodando ou trabalho em segundo plano (workflow, subagente) ainda vivo. */
  get working(): boolean {
    return this.busy || this.liveTasks.size > 0 || this.gptTasks.size > 0 || this.state === 'running' || this.state === 'requires_action'
  }

  private conv(): Conversation {
    const c = getConversation(this.conversationId)
    if (!c) throw new Error('Conversa não encontrada')
    return c
  }

  private async ensureQuery(): Promise<void> {
    if (this.q) return
    if (this.starting) return this.starting
    this.starting = (async () => {
      await runtimeReady()
      const exe = runtimePath('claude')
      if (!exe) throw Object.assign(new Error('Claude Code não encontrado neste PC.'), { fix: 'claude' })
      const c = this.conv()
      const cfg = c.subagents
      const useGpt = gptEnabled(cfg)
      const models = useGpt ? await listCodexModels().catch(() => []) : []
      const append = subagentSystemPrompt(cfg, models)
      const mcpServers = useGpt
        ? {
            [GPT_SERVER]: createGptServer({
              conversationId: this.conversationId,
              cwd: () => this.conv().cwd,
              // lida a cada chamada: mudar modelos/conta/raciocínio no chat vale na hora
              config: () => this.conv().subagents ?? cfg!,
              models,
              claimToolUse: (prompt) => this.claimGpt(prompt),
              authorizeEdit: (input, signal) => this.authorizeGptEdit(input, signal),
              stopSignal: () => this.stopCtrl.signal,
              background: { start: (t) => this.gptStart(t), finish: (taskId, r) => this.gptFinish(taskId, r) }
            })
          }
        : undefined

      this.input = new InputQueue()
      const mode = (c.permissionMode ?? 'default') as ClaudePermissionMode
      this.q = query({
        prompt: this.input,
        options: {
          cwd: c.cwd,
          model: c.model ?? undefined,
          ...(effortOf(c) ? { effort: effortOf(c)! } : {}),
          // Janela do auto compact + Subagentes Claude (Ultracode); valem só para a sessão (o Claude Code não grava em arquivo nenhum)
          settings: {
            ...(userSetsCompactWindow(c.cwd) ? {} : { autoCompactWindow: COMPACT_WINDOW }),
            ...(ultracodeOn(c.subagents) ? ULTRACODE_ON : {})
          },
          permissionMode: mode,
          allowDangerouslySkipPermissions: mode === 'bypassPermissions',
          resume: c.claudeSessionId ?? undefined,
          includePartialMessages: true,
          settingSources: ['user', 'project', 'local'],
          systemPrompt: { type: 'preset', preset: 'claude_code', ...(append ? { append } : {}) },
          ...(mcpServers ? { mcpServers } : {}),
          canUseTool: (name, inp, opts) => this.canUseTool(name, inp, opts),
          pathToClaudeCodeExecutable: exe,
          // manda session_state_changed: "idle" só quando o turno e o segundo plano terminaram
          env: { ...process.env, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' },
          stderr: (d) => console.warn('[claude]', d.trimEnd())
        }
      })
      void this.pump(this.q)
    })()
    try {
      await this.starting
    } finally {
      this.starting = null
    }
  }

  private claimGpt(prompt: string): string | null {
    const idx = this.pendingGpt.findIndex((p) => p.prompt === prompt)
    if (idx < 0) return null
    return this.pendingGpt.splice(idx, 1)[0].id
  }

  private async pump(q: Query): Promise<void> {
    try {
      for await (const msg of q) {
        if (this.q !== q) break
        this.handle(msg)
      }
    } catch (e) {
      if (this.q === q && !this.stopCtrl.signal.aborted) {
        emit(this.conversationId, {
          type: 'item-add',
          item: { kind: 'notice', id: randomUUID(), level: 'error', text: `Claude: ${(e as Error).message}`, fix: 'claude' }
        })
      }
    } finally {
      if (this.q === q) {
        this.q = null
        this.input = null
        this.dropTasks()
        // Sessão encerrou: libera o estado de "ocupado"
        if (this.pendingTurns > 0) {
          this.pendingTurns = 0
          emit(this.conversationId, { type: 'busy', busy: false })
        }
      }
    }
  }

  // ------------------------------------------------------------------ mensagens do SDK

  private handle(msg: SDKMessage): void {
    const id = this.conversationId
    // a primeira resposta depois que o Claude leu uma mensagem traz o uuid dela: mensagem entregue
    const stamp = msg as any
    if (this.queuedUser.size && !stamp.parent_tool_use_id && (stamp.user_message_uuids || stamp.user_message_uuid)) {
      for (const u of (stamp.user_message_uuids as string[] | undefined) ?? [stamp.user_message_uuid]) {
        if (this.queuedUser.delete(u)) emit(id, { type: 'item-update', id: u, patch: { delivery: 'delivered' } })
      }
    }
    // diagnóstico do autoteste: registra o tipo de cada mensagem do SDK (só com a variável ligada)
    const tap = process.env.ORQUESTRA_SELFTEST_TAP
    if (tap) {
      const m = msg as any
      const extra =
        m.type === 'system' && /^task_|background_tasks|session_state|post_turn/.test(String(m.subtype))
          ? { t: Date.now(), detail: JSON.stringify({ ...m, uuid: undefined, session_id: undefined }).slice(0, 1500) }
          : m.type === 'result'
            ? { t: Date.now(), num_turns: m.num_turns, result: String(m.result ?? '').slice(0, 200) }
            : m.type === 'system' && m.subtype === 'init'
              ? { t: Date.now() }
              : {}
      appendFileSync(tap, JSON.stringify({ type: m.type, subtype: m.subtype, parent: m.parent_tool_use_id ?? null, event: m.event?.type, ...extra }) + '\n')
    }
    switch (msg.type) {
      case 'system': {
        const m = msg as any
        if (m.subtype === 'init') {
          this.turnStarted = true
          if (m.session_id && m.session_id !== this.conv().claudeSessionId) {
            emit(id, { type: 'meta', patch: { claudeSessionId: m.session_id } })
          }
          // turno aberto pelo próprio Claude Code (ex.: um workflow em segundo plano terminou e ele vai responder)
          if (this.pendingTurns === 0) {
            this.pendingTurns = 1
            emit(id, { type: 'busy', busy: true })
          }
        } else if (m.subtype === 'session_state_changed') {
          this.state = m.state ?? null
          if (this.state === 'running') this.turnStarted = true
          // Um turno interrompido pode fechar sem result.
          if (this.state === 'idle' && this.turnStarted) {
            this.finishTools()
            this.pendingTurns = 0
            this.softStop = false
            emit(id, { type: 'busy', busy: false })
            this.maybeRestart()
          }
        } else if (m.subtype === 'background_tasks_changed' || String(m.subtype).startsWith('task_')) {
          this.handleTask(m)
        } else if (m.subtype === 'compact_boundary') {
          emit(id, { type: 'item-add', item: { kind: 'notice', id: randomUUID(), level: 'info', text: 'Contexto compactado.' } })
        }
        return
      }
      case 'stream_event':
        this.handleStream((msg as any).event, msg.parent_tool_use_id ?? null)
        return
      case 'assistant':
        this.handleAssistant(msg)
        return
      case 'user':
        this.handleUser(msg as any)
        return
      case 'rate_limit_event':
        noteRateLimitEvent((msg as any).rate_limit_info)
        return
      case 'result': {
        const m = msg as any
        this.finishTools()
        // Atualiza o painel de limites logo depois de cada resposta
        setTimeout(() => void refreshClaudeUsage().catch(() => undefined), 1500)
        const usage = m.usage ?? {}
        // turno sem modelo (o Claude Code fecha um assim depois do segundo plano): não tem o que mostrar
        const modelLess = m.subtype === 'success' && !m.is_error && m.num_turns === 0 && !m.result
        if (!modelLess) {
          emit(id, {
            type: 'item-add',
            item: {
              kind: 'turn-end',
              id: randomUUID(),
              durationMs: m.duration_ms ?? null,
              inputTokens:
                (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) || null,
              outputTokens: usage.output_tokens ?? null
            }
          })
        }
        if (m.subtype !== 'success') {
          const stopped = this.stopCtrl.signal.aborted || this.softStop
          // "[ede_diagnostic] …" é o diagnóstico interno do Claude Code para um turno cortado no meio
          // (error_during_execution). Depois do Parar é o esperado, não um erro de verdade.
          const isDiag = (e: string): boolean => /^\[ede_diagnostic\]/.test(e)
          const errs: string[] = (m.errors ?? []).filter((e: string) => !(stopped && isDiag(e)))
          if (!stopped || errs.length) {
            const text =
              errs.length && !errs.every(isDiag) ? errs.join('\n') : [`Turno terminou com erro (${m.subtype}).`, ...errs].join('\n')
            emit(id, { type: 'item-add', item: { kind: 'notice', id: randomUUID(), level: 'error', text } })
          }
        } else if (m.is_error && m.result && !(this.stopCtrl.signal.aborted && /^\[ede_diagnostic\]/.test(String(m.result)))) {
          emit(id, { type: 'item-add', item: { kind: 'notice', id: randomUUID(), level: 'error', text: String(m.result) } })
        }
        // Se o SDK já confirmou o próximo turno, não reiniciar a sessão no
        // intervalo nem esconder "na fila". Só o uuid confirma a entrega.
        this.pendingTurns = m.queued_turn_count > 0 && this.queuedUser.size ? 1 : 0
        this.turnStarted = this.busy
        this.softStop = false
        emit(id, { type: 'busy', busy: this.busy })
        void this.readContext()
        this.maybeRestart()
        return
      }
      default:
        return
    }
  }

  // ------------------------------------------------------------------ segundo plano

  /**
   * Workflow do Ultracode, subagente ou comando que o Claude Code deixou rodando em segundo plano.
   * O progresso vai para o card da ferramenta que lançou a tarefa; quando ela termina, o próprio
   * Claude Code abre um turno novo para responder (tratado como turno normal no init).
   */
  private handleTask(m: any): void {
    const id = this.conversationId
    if (m.subtype === 'background_tasks_changed') {
      this.liveTasks = new Set((m.tasks ?? []).filter((t: any) => !t.ambient).map((t: any) => t.task_id))
      // saiu da lista sem aviso de fim (ex.: o processo da tarefa acabou)
      for (const [taskId, e] of this.tasks) {
        if (e.task.status === 'running' && !this.liveTasks.has(taskId)) this.updateTask(e, { status: 'stopped', endedAt: Date.now() })
      }
      this.maybeRestart()
      return
    }
    const taskId: string | undefined = m.task_id
    if (!taskId) return
    if (m.subtype === 'task_started') {
      if (m.skip_transcript || m.ambient) return
      const task: BgTask = {
        id: taskId,
        type: m.task_type ?? null,
        status: 'running',
        description: m.description ?? null,
        workflow: m.workflow_name ?? null,
        startedAt: Date.now()
      }
      const itemId = m.tool_use_id ?? `task-${taskId}`
      this.tasks.set(taskId, { itemId, task })
      this.liveTasks.add(taskId)
      if (m.tool_use_id) emit(id, { type: 'item-update', id: itemId, patch: { task } })
      else {
        const name = m.task_type === 'local_workflow' ? 'Workflow' : 'Tarefa'
        emit(id, { type: 'item-add', item: { kind: 'tool', id: itemId, name, title: m.description ?? '', status: 'done', task } })
      }
      return
    }
    const e = this.tasks.get(taskId)
    if (!e) return
    const usage = m.usage ? { toolUses: m.usage.tool_uses ?? null, tokens: m.usage.total_tokens ?? null, durationMs: m.usage.duration_ms ?? null } : {}
    if (m.subtype === 'task_progress') {
      const line = m.summary || (m.description !== e.task.description ? m.description : null)
      this.updateTask(e, { ...usage, ...(line ? { progress: line } : {}) })
    } else if (m.subtype === 'task_updated') {
      const p = m.patch ?? {}
      const status = p.status === 'completed' || p.status === 'failed' ? p.status : p.status === 'killed' ? 'stopped' : undefined
      this.updateTask(e, {
        ...(status ? { status } : {}),
        ...(p.end_time ? { endedAt: p.end_time } : {}),
        ...(p.error ? { summary: String(p.error) } : {})
      })
    } else if (m.subtype === 'task_notification') {
      const status: BgTask['status'] = m.status === 'completed' || m.status === 'failed' ? m.status : 'stopped'
      // o relatório de subagente chega como mensagem dele, e o de workflow concluído só repete "completed":
      // nesses casos o resumo do Claude Code fica de fora (o resultado vem na resposta do Claude)
      const internal = (e.task.type === 'local_agent' || e.task.type === 'local_workflow') && status === 'completed'
      const summary = internal ? e.task.summary : m.summary || e.task.summary
      this.updateTask(e, { ...usage, status, summary: summary ?? null, endedAt: e.task.endedAt ?? Date.now() })
      // aviso no fim da conversa, antes do turno que o Claude Code abre com o resultado
      const item = this.conv().items.find((i) => i.id === e.itemId)
      if (item && !(item as any).parentId) {
        const what = e.task.type === 'local_workflow' ? 'Workflow' : e.task.type === 'local_agent' ? 'Subagente em segundo plano' : 'Tarefa em segundo plano'
        const how = status === 'completed' ? 'terminou' : status === 'failed' ? 'falhou' : 'foi parado'
        const name = e.task.workflow || e.task.description
        emit(id, {
          type: 'item-add',
          item: { kind: 'notice', id: randomUUID(), level: status === 'failed' ? 'warn' : 'info', text: `${what} ${how}${name ? `: ${name}` : ''}` }
        })
      }
    }
  }

  /** Subagente GPT mandado para o segundo plano: o card vira tarefa (com Parar e tempo). */
  private gptStart(t: { id: string; itemId: string; description: string; abort: AbortController }): void {
    const task: BgTask = { id: t.id, type: 'gpt_agent', status: 'running', description: t.description, startedAt: Date.now() }
    this.gptTasks.set(t.id, { itemId: t.itemId, task, abort: t.abort })
    this.openTools.delete(t.itemId)
    emit(this.conversationId, { type: 'item-update', id: t.itemId, patch: { task, status: 'done' } })
  }

  /**
   * Subagente GPT do segundo plano acabou: atualiza o card e manda o resultado ao Claude. Se o Claude
   * estiver no meio de um turno, a mensagem entra na próxima pausa dele; parado, abre um turno novo.
   */
  private gptFinish(taskId: string, r: AgentOutcome): void {
    const e = this.gptTasks.get(taskId)
    if (!e) return
    this.gptTasks.delete(taskId)
    // a resposta final já aparece dentro do card (mensagens do subagente); o resumo fica para erro
    const summary = r.status === 'completed' ? null : r.text.slice(0, 4000)
    this.updateTask(e, { status: r.status, endedAt: Date.now(), summary })
    emit(this.conversationId, { type: 'item-update', id: e.itemId, patch: { endedAt: Date.now() } })
    const how = r.status === 'completed' ? 'terminou' : r.status === 'failed' ? 'falhou' : 'foi parado'
    const name = e.task.description ? `: ${e.task.description}` : ''
    emit(this.conversationId, {
      type: 'item-add',
      item: { kind: 'notice', id: randomUUID(), level: r.status === 'failed' ? 'warn' : 'info', text: `Subagente GPT em segundo plano ${how}${name}` }
    })
    const note = [`<task-notification>`, `Subagente GPT em segundo plano ${how} (task_id: ${taskId}${e.task.description ? `, "${e.task.description}"` : ''}).`, '', r.text, `</task-notification>`].join('\n')
    // Parado pelo usuário: só fica registrado para o Claude (sem abrir uma resposta nova)
    void this.notifyClaude(note, r.status !== 'stopped').finally(() => this.maybeRestart())
  }

  /** Mensagem do app para o Claude (não do usuário). query=false só registra, sem abrir turno. */
  private async notifyClaude(text: string, query: boolean): Promise<void> {
    // conta como turno pedido por nós já agora (assim um reinício pendente não corta a resposta e a
    // conversa não pisca como "parada" entre o fim do subagente e a resposta do Claude)
    const claim = query && !this.busy
    if (claim) {
      this.pendingTurns++
      emit(this.conversationId, { type: 'busy', busy: true })
    }
    const release = (): void => {
      if (claim && this.pendingTurns > 0) {
        this.pendingTurns = 0
        emit(this.conversationId, { type: 'busy', busy: false })
      }
    }
    try {
      await this.ensureQuery()
    } catch {
      release()
      return
    }
    if (!this.input) return release()
    this.input.push({
      type: 'user',
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
      priority: 'next',
      ...(query ? {} : { shouldQuery: false })
    })
  }

  private updateTask(e: { itemId: string; task: BgTask }, patch: Partial<BgTask>): void {
    e.task = { ...e.task, ...patch }
    emit(this.conversationId, { type: 'item-update', id: e.itemId, patch: { task: e.task } })
  }

  /** Tamanho do contexto agora (o mesmo do /context do Claude Code; não gasta uso). */
  private async readContext(): Promise<void> {
    const cu = await this.q?.getContextUsage({ detail: 'summary' }).catch(() => null)
    if (cu && cu.totalTokens > 0) {
      emit(this.conversationId, { type: 'meta', patch: { context: { used: cu.totalTokens, window: cu.rawMaxTokens || null } } })
    }
  }

  /** O SDK pode interromper uma chamada entre o início do bloco e o
   * tool_result. Tarefas já lançadas e os filhos delas têm vida própria. */
  private finishTools(): void {
    this.turnStarted = false
    this.currentMsg.delete('')
    if (this.openTools.size) {
      for (const it of this.conv().items) {
        if (it.kind !== 'tool' || !this.openTools.has(it.id) || it.status !== 'running') continue
        emit(this.conversationId, {
          type: 'item-update', id: it.id,
          patch: it.task ? { status: 'done' } : { status: 'error', endedAt: Date.now(), output: 'Chamada interrompida antes de retornar um resultado.' }
        })
      }
      this.pendingGpt = this.pendingGpt.filter((p) => !this.openTools.has(p.id))
      this.openTools.clear()
    }
    this.approvedGptEdits = []
  }

  /** Sessão fechou: o que estava em segundo plano morreu junto. */
  private dropTasks(): void {
    this.finishTools()
    this.pendingGpt = []
    this.currentMsg.clear()
    this.streamed.clear()
    this.softStop = false
    for (const u of this.queuedUser) emit(this.conversationId, { type: 'item-update', id: u, patch: { delivery: 'dropped' } })
    this.queuedUser.clear()
    for (const e of this.tasks.values()) if (e.task.status === 'running') this.updateTask(e, { status: 'stopped', endedAt: Date.now() })
    this.tasks.clear()
    this.liveTasks.clear()
    this.state = null
  }

  /** Reabre a sessão para aplicar uma configuração, sem matar turno nem segundo plano em andamento. */
  private restart(): void {
    if (this.busy || this.liveTasks.size > 0 || this.gptTasks.size > 0) this.restartPending = true
    else this.dispose()
  }

  private maybeRestart(): void {
    if (this.restartPending && !this.busy && this.liveTasks.size === 0 && this.gptTasks.size === 0) {
      this.restartPending = false
      this.dispose()
    }
  }

  private handleStream(ev: any, parentId: string | null): void {
    const id = this.conversationId
    const key = parentId ?? ''
    switch (ev?.type) {
      case 'message_start':
        if (ev.message?.id) {
          this.currentMsg.set(key, ev.message.id)
          this.streamed.add(ev.message.id)
        }
        return
      case 'content_block_start': {
        const msgId = this.currentMsg.get(key)
        if (!msgId) return
        const b = ev.content_block
        const itemId = `${msgId}:${ev.index}`
        if (b?.type === 'text') emit(id, { type: 'item-add', item: { kind: 'text', id: itemId, text: b.text ?? '', parentId } })
        else if (b?.type === 'thinking') emit(id, { type: 'item-add', item: { kind: 'thinking', id: itemId, text: b.thinking ?? '', parentId } })
        else if (b?.type === 'tool_use' || b?.type === 'server_tool_use' || b?.type === 'mcp_tool_use') {
          // O começo do bloco ainda não lançou um GPT. Uma mensagem nova
          // pode cortar o JSON do prompt e o SDK descarta esse bloco sem
          // tool_result. Só mostrar o card com a chamada completa abaixo.
          if (isGptAgentTool(b.name)) return
          if (!parentId) this.openTools.add(b.id)
          emit(id, {
            type: 'item-add',
            item: {
              kind: 'tool',
              id: b.id,
              name: b.name,
              title: '',
              status: 'running',
              parentId,
              subagent: isClaudeSubagentTool(b.name) ? { provider: 'claude' } : null,
              startedAt: Date.now()
            }
          })
        }
        return
      }
      case 'content_block_delta': {
        const msgId = this.currentMsg.get(key)
        if (!msgId) return
        const itemId = `${msgId}:${ev.index}`
        const d = ev.delta
        if (d?.type === 'text_delta') emit(id, { type: 'item-append', id: itemId, field: 'text', delta: d.text })
        else if (d?.type === 'thinking_delta') emit(id, { type: 'item-append', id: itemId, field: 'text', delta: d.thinking })
        return
      }
      default:
        return
    }
  }

  private handleAssistant(msg: Extract<SDKMessage, { type: 'assistant' }>): void {
    const id = this.conversationId
    const m: any = msg.message
    const parentId = msg.parent_tool_use_id ?? null
    // Mensagens sintéticas de erro (ex.: falha de login) aparecem como aviso no fim do turno
    const wasStreamed = this.streamed.has(m.id) || !!(msg as any).error
    ;(m.content ?? []).forEach((b: any, idx: number) => {
      if (b.type === 'text' && !wasStreamed && b.text) {
        emit(id, { type: 'item-add', item: { kind: 'text', id: `${m.id}:a${idx}:${b.text.length}`, text: b.text, parentId } })
      } else if (b.type === 'thinking' && !wasStreamed && b.thinking) {
        emit(id, { type: 'item-add', item: { kind: 'thinking', id: `${m.id}:t${idx}`, text: b.thinking, parentId } })
      } else if (b.type === 'tool_use' || b.type === 'server_tool_use' || b.type === 'mcp_tool_use') {
        const found = this.conv().items.findLast((i) => i.id === b.id)
        const existing = found && found.kind === 'tool' ? found : null
        const status = existing && existing.status !== 'running' ? existing.status : 'running'
        if (!parentId && status === 'running') this.openTools.add(b.id)
        emit(id, {
          type: 'item-add',
          item: {
            kind: 'tool',
            id: b.id,
            name: b.name,
            title: toolTitle(b.name, b.input),
            input: b.input,
            status,
            output: existing?.output,
            parentId,
            task: existing?.task,
            startedAt: existing?.startedAt ?? Date.now(),
            endedAt: existing?.endedAt,
            subagent:
              existing?.subagent
                ? existing.subagent
                : isClaudeSubagentTool(b.name)
                  ? { provider: 'claude', model: b.input?.model ?? null }
                  : null
          }
        })
        if (!existing && isGptAgentTool(b.name) && typeof b.input?.prompt === 'string') {
          this.pendingGpt.push({ id: b.id, prompt: b.input.prompt })
        }
      }
    })
  }

  private handleUser(msg: { message: any; parent_tool_use_id: string | null; isSynthetic?: boolean }): void {
    const content = msg.message?.content
    if (!Array.isArray(content)) return
    for (const b of content) {
      if (b?.type !== 'tool_result') continue
      this.openTools.delete(b.tool_use_id)
      this.pendingGpt = this.pendingGpt.filter((p) => p.id !== b.tool_use_id)
      const text = resultText(b.content)
      const denied = b.is_error && /denied|negou|rejected|permission/i.test(text) && text.length < 400
      emit(this.conversationId, {
        type: 'item-update',
        id: b.tool_use_id,
        patch: { status: denied ? 'denied' : b.is_error ? 'error' : 'done', output: cap(text), endedAt: Date.now() }
      })
    }
  }

  // ------------------------------------------------------------------ permissões

  /**
   * Subagente GPT que edita arquivos: liberado no Accept edits, Bypass e Auto (no Auto quem decide é o
   * Claude Code); nos outros modos pergunta ao usuário. É chamado pelo canUseTool e também pela própria
   * ferramenta ao rodar, porque ela é marcada como somente leitura para o Claude Code rodar várias em
   * paralelo, e aí o Claude Code pode não pedir permissão por ela.
   */
  private async authorizeGptEdit(input: Record<string, unknown>, signal?: AbortSignal): Promise<boolean> {
    const prompt = String(input.prompt ?? '')
    const idx = this.approvedGptEdits.indexOf(prompt)
    if (idx >= 0) {
      this.approvedGptEdits.splice(idx, 1)
      return true
    }
    const mode = this.conv().permissionMode ?? 'default'
    if (mode === 'acceptEdits' || mode === 'bypassPermissions' || mode === 'auto' || this.alwaysAllow.has(GPT_AGENT_EDIT_TOOL)) return true
    const d = await askPermission(
      {
        conversationId: this.conversationId,
        provider: 'claude',
        toolName: 'Subagente GPT',
        title: `Subagente ${String(input.model ?? 'GPT')} vai poder editar arquivos`,
        detail: prompt,
        canAlways: true
      },
      signal
    )
    if (d === 'deny') return false
    if (d === 'allow-always') this.alwaysAllow.add(GPT_AGENT_EDIT_TOOL)
    return true
  }

  private async canUseTool(
    toolName: string,
    input: Record<string, unknown>,
    opts: { signal: AbortSignal; toolUseID: string; title?: string; description?: string; decisionReason?: string; suppressAlwaysAllowRule?: boolean }
  ): Promise<PermissionResult> {
    const c = this.conv()
    const mode = c.permissionMode ?? 'default'
    const allow = (): PermissionResult => ({ behavior: 'allow', updatedInput: input, toolUseID: opts.toolUseID })
    const deny = (message = 'O usuário negou esta ação.'): PermissionResult => ({ behavior: 'deny', message, toolUseID: opts.toolUseID })

    if (toolName === GPT_ACCOUNTS_TOOL || toolName === GPT_AGENT_TOOL) return allow() // somente leitura
    if (toolName === GPT_AGENT_EDIT_TOOL) {
      if (!(await this.authorizeGptEdit(input, opts.signal))) return deny()
      // a ferramenta confere de novo ao rodar: marca esta aprovação para não perguntar duas vezes
      this.approvedGptEdits.push(String(input.prompt ?? ''))
      return allow()
    }
    if (toolName === 'AskUserQuestion') {
      return deny('Esta interface não suporta perguntas estruturadas. Faça a pergunta em texto normal na sua resposta e aguarde o usuário.')
    }
    if (toolName === 'ExitPlanMode') {
      const d = await askPermission(
        {
          conversationId: this.conversationId,
          provider: 'claude',
          toolName: 'Plano',
          title: 'Aprovar o plano e começar a executar?',
          detail: String(input.plan ?? ''),
          canAlways: false
        },
        opts.signal
      )
      if (d === 'deny') return deny('O usuário quer ajustar o plano antes. Pergunte o que mudar.')
      emit(this.conversationId, { type: 'meta', patch: { permissionMode: 'default' } })
      return {
        behavior: 'allow',
        updatedInput: input,
        toolUseID: opts.toolUseID,
        updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }]
      }
    }
    if (this.alwaysAllow.has(toolName)) return allow()

    let detail = opts.description ?? opts.decisionReason ?? ''
    if (!detail) {
      try {
        detail = JSON.stringify(input, null, 2).slice(0, 4000)
      } catch {
        detail = ''
      }
    }
    const d = await askPermission(
      {
        conversationId: this.conversationId,
        provider: 'claude',
        toolName,
        title: opts.title ?? toolTitle(toolName, input) ?? toolName,
        detail,
        canAlways: !opts.suppressAlwaysAllowRule
      },
      opts.signal
    )
    if (d === 'deny') return deny()
    if (d === 'allow-always') this.alwaysAllow.add(toolName)
    return allow()
  }

  // ------------------------------------------------------------------ API

  /**
   * Manda uma mensagem. Com o Claude trabalhando ela não espera o fim: entra na próxima pausa do turno
   * (entre uma ferramenta e outra), como no Claude Code; se o turno acabar antes, vira o próximo turno.
   */
  async send(text: string, images: string[] = []): Promise<void> {
    const id = this.conversationId
    if (this.stopCtrl.signal.aborted) this.stopCtrl = new AbortController()
    await this.ensureQuery()
    if (!this.input) throw new Error('A sessão do Claude foi encerrada antes do envio.')
    const first = !this.conv().items.some((i) => i.kind === 'user')
    const during = this.busy
    const uuid = randomUUID()
    // mudança nos subagentes GPT com a sessão aberta: o Claude fica sabendo antes da mensagem
    const note = this.gptNote
    const content = note ? `${note}\n\n${text}` : text
    const payload = images.length ? withImages(content, images) : content
    this.gptNote = null
    if (during) this.queuedUser.add(uuid)
    emit(id, {
      type: 'item-add',
      item: { kind: 'user', id: uuid, text, ts: Date.now(), ...(images.length ? { images } : {}), ...(during ? { delivery: 'queued' as const } : {}) }
    })
    if (first) emit(id, { type: 'meta', patch: { title: (text || 'Imagem').slice(0, 60) } })
    if (!during) {
      this.pendingTurns++
      emit(id, { type: 'busy', busy: true })
    }
    this.input.push({
      type: 'user',
      message: { role: 'user', content: payload },
      parent_tool_use_id: null,
      origin: { kind: 'human' },
      uuid: uuid as SDKUserMessage['uuid'],
      ...(during ? { priority: 'next' as const } : {})
    })
  }

  /**
   * "Enviar agora": interrompe o passo atual (como o Esc do Claude Code) para a mensagem da fila entrar
   * já; as mensagens na fila sobrevivem à interrupção e viram o próximo turno. Segundo plano segue rodando.
   */
  async sendNow(itemId: string): Promise<void> {
    if (!this.queuedUser.has(itemId) || !this.q || !this.busy) return
    this.softStop = true
    denyPendingFor(this.conversationId)
    await this.q.interrupt().catch(() => undefined)
  }

  async stopTask(taskId: string): Promise<void> {
    const g = this.gptTasks.get(taskId)
    if (g) g.abort.abort()
    else await this.q?.stopTask(taskId)
  }

  async stop(): Promise<void> {
    this.stopCtrl.abort()
    denyPendingFor(this.conversationId)
    try {
      await this.q?.interrupt()
    } catch {
      /* já parado */
    }
  }

  /** Aplica mudanças de configuração; o que não dá para mudar ao vivo reinicia a sessão (com resume). */
  async applyMeta(prev: ConversationMeta, next: ConversationMeta): Promise<void> {
    if (!this.q) return
    if (prev.permissionMode !== next.permissionMode && next.permissionMode) {
      if (next.permissionMode === 'bypassPermissions' || prev.permissionMode === 'bypassPermissions') {
        this.restart()
        return
      }
      await this.q.setPermissionMode(next.permissionMode).catch(() => this.dispose())
    }
    if (prev.model !== next.model) await this.q?.setModel(next.model ?? undefined).catch(() => this.dispose())
    // Esforço e Ultracode (subagentes Claude) mudam ao vivo. As chaves do ultracode vão sempre juntas:
    // um effortLevel mandado sozinho desligaria o ultracode.
    const effortChanged = effortOf(prev) !== effortOf(next)
    if (this.q && (effortChanged || ultracodeOn(prev.subagents) !== ultracodeOn(next.subagents))) {
      await this.q
        .applyFlagSettings({ ...(effortChanged ? { effortLevel: effortOf(next) } : {}), ...(ultracodeOn(next.subagents) ? ULTRACODE_ON : ULTRACODE_OFF) })
        .catch(() => this.dispose())
    }
    // Subagentes GPT entram como servidor MCP na abertura da sessão: ligou/desligou, reabre (com resume)
    if (prev.cwd !== next.cwd || gptSetup(prev) !== gptSetup(next)) this.restart()
    // modelos, conta ou raciocínio: o servidor já lê a configuração atual; falta contar ao Claude
    else if (gptChoice(prev) !== gptChoice(next)) {
      const models = await listCodexModels().catch(() => [])
      this.gptNote = gptConfigNote(next.subagents, models)
    }
  }

  dispose(): void {
    // conversa apagada / app fechando (o reinício de configuração espera o segundo plano acabar)
    for (const g of this.gptTasks.values()) {
      g.abort.abort()
      this.updateTask(g, { status: 'stopped', endedAt: Date.now() })
    }
    this.gptTasks.clear()
    const q = this.q
    this.q = null
    this.input?.close()
    this.input = null
    try {
      q?.close()
    } catch {
      /* ignora */
    }
    this.dropTasks()
    if (this.pendingTurns > 0) {
      this.pendingTurns = 0
      emit(this.conversationId, { type: 'busy', busy: false })
    }
  }
}
