import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { CodexModelInfo, CodexSandbox, SubagentConfig } from '../../shared/types'
import { subagentMode } from '../../shared/subagents'
import { emit } from '../bus'
import { getSettings } from '../settings'
import { accountHome, accountLabel, listAccounts, markUsageLimited } from '../codex/accounts'
import { agentFinished, agentStarted, capacityHot, markCapacity, noAccountMessage, pickAccount, pickAgentAccount } from '../codex/accountPool'
import { runCodexTurn } from '../codex/codexRunner'
import { isUsageLimitError } from '../codex/codexSession'

export const GPT_SERVER = 'gpt'
/** Subagente somente leitura (análise/revisão) — pode rodar vários em paralelo. */
export const GPT_AGENT_TOOL = `mcp__${GPT_SERVER}__gpt_agent`
/** Subagente que edita arquivos (sandbox workspace-write). */
export const GPT_AGENT_EDIT_TOOL = `mcp__${GPT_SERVER}__gpt_agent_edit`
export const GPT_ACCOUNTS_TOOL = `mcp__${GPT_SERVER}__gpt_accounts`

export function isGptAgentTool(name: string): boolean {
  return name === GPT_AGENT_TOOL || name === GPT_AGENT_EDIT_TOOL
}

/** Em que conta está cada thread de subagente e o arquivo da sessão dele (vale para todas as conversas). */
const threadAccount = new Map<string, string>()
const threadPath = new Map<string, string>()

/** thread_id de antes de o app reabrir: procura o arquivo da sessão nas pastas das contas. */
function locateThread(threadId: string): void {
  if (!/^[0-9a-f-]{20,}$/i.test(threadId)) return
  for (const a of listAccounts()) {
    const dir = join(accountHome(a.id), 'sessions')
    let files: string[] = []
    try {
      files = readdirSync(dir, { recursive: true }) as string[]
    } catch {
      continue
    }
    const hit = files.find((f) => f.endsWith(`${threadId}.jsonl`))
    if (hit) {
      threadAccount.set(threadId, a.id)
      threadPath.set(threadId, join(dir, hit))
      return
    }
  }
}

/** Quanto da resposta final do GPT volta para o Claude (o card mostra tudo). */
const GPT_REPLY_MAX = 20_000

/** Intervalo mínimo antes de tentar de novo um modelo que ficou sem capacidade (dobra se ele segue cheio). */
const CAPACITY_RETRY_MS = 60_000
const CAPACITY_RETRY_MAX_MS = 5 * 60_000

function fmtWait(secs: number): string {
  return secs >= 90 ? `${Math.round(secs / 60)} min` : `${secs} s`
}

/** Espera que acaba antes se o subagente for parado. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const t = setTimeout(done, ms)
    function done(): void {
      clearTimeout(t)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal?.addEventListener('abort', done, { once: true })
  })
}

const SUBAGENT_INSTRUCTIONS = [
  'Você é um subagente chamado por outro agente de IA (Claude), que coordena o trabalho.',
  'Execute a tarefa de forma autônoma, sem fazer perguntas — não há humano lendo suas mensagens intermediárias.',
  'Ao terminar, responda com um resumo objetivo: o que fez ou descobriu, arquivos alterados e qualquer pendência.',
  'Responda no mesmo idioma da tarefa.'
].join('\n')

export function gptEnabled(cfg: SubagentConfig | undefined): boolean {
  return !!cfg && subagentMode(cfg) === 'gpt' && cfg.gptModels.length > 0
}

/** Texto anexado ao system prompt do Claude conforme o preset. */
export function subagentSystemPrompt(cfg: SubagentConfig | undefined, models: CodexModelInfo[]): string | undefined {
  if (!cfg || !gptEnabled(cfg)) return undefined
  const desc = cfg.gptModels
    .map((m) => {
      const info = models.find((x) => x.id === m)
      return `- ${m}${info?.description ? `: ${info.description}` : ''}`
    })
    .join('\n')
  const lines = [
    '# Subagentes GPT',
    `Você tem subagentes GPT (OpenAI Codex) disponíveis pelas ferramentas ${GPT_AGENT_TOOL} (somente leitura: análise, revisão, pesquisa no código, planejamento) e ${GPT_AGENT_EDIT_TOOL} (pode editar arquivos).`,
    'Modelos liberados pelo usuário:',
    desc,
    'Você decide qual modelo usar em cada tarefa, com base nas descrições acima e na natureza da tarefa.',
    'Os subagentes GPT trabalham na mesma pasta do projeto, mas NÃO veem esta conversa: escreva prompts completos e autocontidos (objetivo, arquivos/caminhos relevantes, restrições e critério de pronto).',
    `Para tarefas independentes de leitura/análise, chame vários ${GPT_AGENT_TOOL} na mesma resposta (rodam em paralelo). Use ${GPT_AGENT_EDIT_TOOL} só quando o subagente precisar alterar arquivos.`,
    'Segundo plano: com run_in_background: true a ferramenta volta na hora e o subagente segue trabalhando; quando ele terminar, o resultado chega numa mensagem <task-notification> (no meio do que você estiver fazendo ou abrindo uma resposta nova). Use isso em tarefas longas (implementar, compilar, gerar arte, revisões grandes) para continuar o seu trabalho ou disparar outros subagentes em vez de ficar parado esperando um só. Não consulte o status nem espere ativamente: se não houver mais nada a fazer agora, encerre a resposta dizendo o que está em andamento. Sem run_in_background a chamada bloqueia até o subagente terminar (bom para análises curtas cujo resultado você precisa já).',
    'Dois subagentes que editam ao mesmo tempo não devem mexer nos mesmos arquivos.',
    'Para continuar o trabalho de um subagente, passe o thread_id que ele devolveu. Revise o resultado dos subagentes antes de apresentá-lo ao usuário.'
  ]
  if (!cfg.gptEffort) {
    lines.push(
      'Escolha também o raciocínio (effort) de cada chamada pela dificuldade: high para a maioria, xhigh para as complexas; max e ultra só quando for realmente necessário (gastam muito mais limite). Omitido = high.'
    )
  }
  lines.push('Preferência do usuário: quando for delegar trabalho a um subagente, use os subagentes GPT em vez dos subagentes nativos do Claude Code.')
  return lines.join('\n')
}

export interface GptServerContext {
  conversationId: string
  cwd: () => string
  config: SubagentConfig
  models: CodexModelInfo[]
  /** Reivindica o tool_use visto no stream (para aninhar o card do subagente). */
  claimToolUse: (prompt: string) => string | null
  /** Sinal de "Parar" da sessão do Claude. */
  stopSignal: () => AbortSignal | undefined
  /** Confere (e se preciso pergunta) se o subagente pode editar arquivos no modo de permissão atual. */
  authorizeEdit: (input: Record<string, unknown>, signal?: AbortSignal) => Promise<boolean>
  /** Subagente em segundo plano: a sessão mostra o card como tarefa e avisa o Claude quando acabar. */
  background: {
    start: (t: { id: string; itemId: string; description: string; abort: AbortController }) => void
    finish: (id: string, r: AgentOutcome) => void
  }
}

/** Como terminou um subagente (vira o tool_result ou a notificação do segundo plano). */
export interface AgentOutcome {
  status: 'completed' | 'failed' | 'stopped'
  /** Texto para o Claude. */
  text: string
  /** Resposta final do GPT (para o card). */
  finalText: string
}

export function createGptServer(ctx: GptServerContext) {
  const models = ctx.config.gptModels as [string, ...string[]]
  const ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
  // No "Auto" o piso é Alto: o Claude escolhe de high pra cima
  const FLOOR = ORDER.indexOf('high')
  const efforts = [...new Set(ctx.models.filter((m) => models.includes(m.id)).flatMap((m) => m.efforts))]
    .filter((e) => ORDER.indexOf(e) >= FLOOR)
    .sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b))

  const schema = {
    prompt: z.string().min(1).describe('Tarefa completa e autocontida para o subagente.'),
    model: z.enum(models).describe('Modelo GPT a usar (escolha o mais adequado à tarefa).'),
    description: z.string().optional().describe('Rótulo curto da tarefa (3 a 6 palavras), para a interface.'),
    thread_id: z.string().optional().describe('thread_id devolvido antes, para continuar com o mesmo subagente.'),
    run_in_background: z
      .boolean()
      .optional()
      .describe('true = volta na hora e o subagente segue em segundo plano; o resultado chega depois numa <task-notification>. Use em tarefas longas.'),
    // Raciocínio "Auto": quem escolhe o nível é o Claude, a cada chamada
    ...(ctx.config.gptEffort || !efforts.length
      ? {}
      : { effort: z.enum(efforts as [string, ...string[]]).optional().describe('Raciocínio do subagente para esta tarefa (mais alto = mais lento e mais caro). Omitido = high.') })
  }

  /**
   * Nível pedido, se o modelo aceitar. Nível fixo que o modelo não tem = o padrão dele.
   * No "Auto": o pedido pelo Claude (high se ele não disser), nunca abaixo de Alto; se o modelo
   * não tiver esse nível, o mais próximo dele que seja Alto ou mais.
   */
  const effortFor = (model: string, fixed: string | null, wanted: string | undefined): string | null => {
    const ok = ctx.models.find((m) => m.id === model)?.efforts
    if (fixed) return !ok || ok.includes(fixed) ? fixed : null
    const want = wanted && ORDER.indexOf(wanted) >= FLOOR ? wanted : 'high'
    if (!ok || ok.includes(want)) return want
    const above = ok.filter((e) => ORDER.indexOf(e) >= FLOOR).sort((a, b) => Math.abs(ORDER.indexOf(a) - ORDER.indexOf(want)) - Math.abs(ORDER.indexOf(b) - ORDER.indexOf(want)))
    return above[0] ?? null
  }

  type AgentArgs = { prompt: string; model: string; description?: string; thread_id?: string; effort?: string; run_in_background?: boolean }

  /** Roda o subagente (espalhando entre as contas e trocando de conta/modelo sem perder o que já fez). */
  async function work(args: AgentArgs, parentId: string, sandbox: CodexSandbox, signal: AbortSignal | undefined): Promise<AgentOutcome> {
    const conversationId = ctx.conversationId
    const tried = new Set<string>()
    let threadId = args.thread_id ?? null
    // Modelo sem capacidade na OpenAI: o app mesmo tenta de novo (1 min, 2, 4… até 5) em vez de esperar o
    // Codex (~5 min a cada vez). Fica no modelo escolhido; com a opção ligada, reveza com o outro modelo liberado.
    const switchModels = getSettings().gptCapacitySwitch && models.length > 1
    let model = args.model
    const fullAt = new Map<string, number>()
    let quickFails = 0
    let text = args.prompt
    const pinned = ctx.config.gptAccountId
    for (;;) {
      if (threadId && !threadAccount.has(threadId)) locateThread(threadId)
      const owner = threadId ? (threadAccount.get(threadId) ?? null) : null
      // conta fixa: ela (e a ordem da tela Contas se ela cair); automático: espalha entre as contas,
      // fugindo das que acabaram de ficar sem capacidade neste modelo (se todas estiverem, usa assim mesmo)
      const accountId = pinned
        ? pickAccount(pinned, tried)
        : (pickAgentAccount(owner, new Set([...tried, ...capacityHot(model)])) ?? pickAgentAccount(owner, tried))
      if (!accountId) return { status: 'failed', text: noAccountMessage(pinned), finalText: '' }
      tried.add(accountId)
      // thread de outra conta (limite, ou a dele está cheia): leva o histórico junto em vez de recomeçar
      let forkFrom: { threadId: string; path: string } | null = null
      if (threadId && owner !== accountId) {
        const path = threadPath.get(threadId)
        forkFrom = path ? { threadId, path } : null
        threadId = null
      }
      const effort = effortFor(model, ctx.config.gptEffort, args.effort)
      emit(conversationId, {
        type: 'item-update',
        id: parentId,
        patch: { subagent: { provider: 'codex', model, accountId, accountLabel: accountLabel(accountId), effort } }
      })
      agentStarted(accountId)
      const turnStart = Date.now()
      try {
        const r = await runCodexTurn({
          accountId,
          conversationId,
          parentId,
          threadId,
          forkFrom,
          cwd: ctx.cwd(),
          model,
          effort,
          sandbox,
          approvalPolicy: 'never',
          text,
          developerInstructions: SUBAGENT_INSTRUCTIONS,
          signal,
          abortOnCapacity: true
        })
        threadAccount.set(r.threadId, accountId)
        if (r.threadPath) threadPath.set(r.threadId, r.threadPath)
        if (r.capacity && !signal?.aborted) {
          const now = Date.now()
          fullAt.set(model, now)
          markCapacity(accountId, model)
          // Outra conta com o mesmo modelo livre: continua lá já (o fork leva o histórico). A falta de
          // capacidade costuma ser da conta: as outras seguem rodando o mesmo modelo normalmente.
          const elsewhere = pinned ? null : pickAgentAccount(null, new Set([...tried, ...capacityHot(model)]))
          if (elsewhere) {
            emit(conversationId, {
              type: 'item-add',
              item: {
                kind: 'notice',
                id: randomUUID(),
                level: 'warn',
                parentId,
                text: `${model} ficou sem capacidade na conta "${accountLabel(accountId)}" — continuando na conta "${accountLabel(elsewhere)}" com o mesmo modelo.`
              }
            })
            threadId = r.threadId
            tried.delete(accountId)
            text = 'A OpenAI ficou sem capacidade nesta conta no meio da tarefa. Continue a mesma tarefa de onde parou.'
            continue
          }
          // turno que caiu logo no começo: os modelos estão todos cheios, espera mais antes de tentar de novo
          quickFails = now - turnStart < 30_000 ? quickFails + 1 : 0
          // trocando: o modelo que está há mais tempo sem faltar capacidade (o que nunca faltou vem primeiro)
          const next = switchModels ? (models.filter((m) => m !== model).sort((a, b) => (fullAt.get(a) ?? 0) - (fullAt.get(b) ?? 0))[0] ?? model) : model
          const gap = Math.min(CAPACITY_RETRY_MS * 2 ** Math.max(0, quickFails - 1), CAPACITY_RETRY_MAX_MS)
          const wait = Math.max(0, gap - (now - (fullAt.get(next) ?? 0)))
          const secs = Math.round(wait / 1000)
          emit(conversationId, {
            type: 'item-add',
            item: {
              kind: 'notice',
              id: randomUUID(),
              level: 'warn',
              parentId,
              text:
                next === model
                  ? `${model} está sem capacidade na OpenAI agora — tentando de novo em ${fmtWait(secs)}.`
                  : wait
                    ? `${model} e ${next} estão sem capacidade na OpenAI agora — tentando ${next} em ${fmtWait(secs)}.`
                    : `${model} está sem capacidade na OpenAI agora — continuando com ${next}.`
            }
          })
          if (wait) await pause(wait, signal)
          if (signal?.aborted) return { status: 'stopped', text: 'Subagente GPT parado enquanto esperava capacidade na OpenAI.', finalText: '' }
          text =
            next === model
              ? 'A OpenAI ficou sem capacidade no meio da tarefa. Continue a mesma tarefa de onde parou.'
              : 'O modelo anterior ficou sem capacidade no meio da tarefa. Continue a mesma tarefa de onde parou.'
          model = next
          // mesmo thread (e a conta que estiver melhor): continua de onde parou
          threadId = r.threadId
          tried.delete(accountId)
          continue
        }
        if (r.usageLimit) {
          await markUsageLimited(accountId)
          if (getSettings().autoFallback && !signal?.aborted) {
            emit(conversationId, {
              type: 'item-add',
              item: {
                kind: 'notice',
                id: randomUUID(),
                level: 'warn',
                parentId,
                text: `Conta "${accountLabel(accountId)}" bateu o limite — continuando em outra conta com o que já foi feito.`
              }
            })
            // a próxima volta faz o fork deste thread na outra conta (histórico junto)
            threadId = r.threadId
            text = 'A conta anterior bateu o limite de uso no meio da tarefa. Continue a mesma tarefa de onde parou.'
            continue
          }
        }
        // a resposta do GPT entra no contexto do Claude: limite para um relatório enorme não encher a conversa
        const full = r.finalText || '(sem resposta final)'
        const reply =
          full.length > GPT_REPLY_MAX
            ? full.slice(0, GPT_REPLY_MAX) + `\n… (cortado: mais ${full.length - GPT_REPLY_MAX} caracteres; peça o resto ao subagente com este thread_id)`
            : full
        const lines = [`Subagente GPT (${model}, conta "${accountLabel(accountId)}") — status: ${r.status}`, '', reply, '']
        if (r.errorMessage) lines.push(`Erro: ${r.errorMessage}`)
        if (r.changedFiles.length) lines.push(`Arquivos alterados: ${r.changedFiles.join(', ')}`)
        lines.push(`thread_id: ${r.threadId}`)
        const status = r.status === 'completed' ? 'completed' : r.status === 'interrupted' ? 'stopped' : 'failed'
        return { status, text: lines.join('\n'), finalText: r.finalText }
      } catch (e) {
        if (isUsageLimitError(e) && getSettings().autoFallback) {
          await markUsageLimited(accountId)
          if (forkFrom) threadId = forkFrom.threadId
          continue
        }
        return { status: signal?.aborted ? 'stopped' : 'failed', text: `Falha no subagente GPT: ${(e as Error).message}`, finalText: '' }
      } finally {
        agentFinished(accountId)
      }
    }
  }

  async function runAgent(args: AgentArgs, extra: unknown, edits: boolean, toolName: string) {
    const conversationId = ctx.conversationId
    const bg = !!args.run_in_background
    // Acesso total (opção nas Configurações): sem o sandbox do Windows, cada comando sai bem mais rápido
    // e o UnrealBuildTool compila; o padrão é só a pasta do projeto.
    const sandbox: CodexSandbox = !edits ? 'read-only' : getSettings().gptEditFullAccess ? 'danger-full-access' : 'workspace-write'
    // Em segundo plano o pedido MCP acaba logo; quem para o subagente é o Parar (da conversa ou do card).
    const own = new AbortController()
    const signals = [ctx.stopSignal(), bg ? own.signal : (extra as any)?.signal].filter(Boolean) as AbortSignal[]
    const signal = signals.length ? AbortSignal.any(signals) : undefined
    let parentId = ctx.claimToolUse(args.prompt)
    if (edits && !(await ctx.authorizeEdit(args, signal))) {
      return { content: [{ type: 'text' as const, text: 'O usuário negou esta ação: o subagente GPT não pode editar arquivos agora.' }], isError: true }
    }
    if (!parentId) {
      parentId = `gpt-${randomUUID()}`
      emit(conversationId, {
        type: 'item-add',
        item: { kind: 'tool', id: parentId, name: toolName, title: args.description ?? args.prompt.slice(0, 80), status: 'running', input: args, startedAt: Date.now() }
      })
    }

    if (!bg) {
      const r = await work(args, parentId, sandbox, signal)
      return { content: [{ type: 'text' as const, text: r.text }], isError: r.status === 'failed' }
    }

    const taskId = `gpt-${randomUUID().slice(0, 8)}`
    const description = args.description ?? args.prompt.slice(0, 80)
    ctx.background.start({ id: taskId, itemId: parentId, description, abort: own })
    const itemId = parentId
    void work(args, itemId, sandbox, signal)
      .catch((e: Error): AgentOutcome => ({ status: 'failed', text: `Falha no subagente GPT: ${e.message}`, finalText: '' }))
      .then((r) => ctx.background.finish(taskId, r))
    return {
      content: [
        {
          type: 'text' as const,
          text:
            `Subagente GPT iniciado em segundo plano (task_id: ${taskId}, "${description}"). ` +
            'O resultado chega numa <task-notification> quando ele terminar. Continue com outras tarefas; não consulte o status.'
        }
      ]
    }
  }

  const gptAgent = tool(
    'gpt_agent',
    'Delega uma tarefa de LEITURA (análise, revisão de código, pesquisa no projeto, planejamento, segunda opinião) a um subagente GPT. ' +
      'Ele não altera arquivos. Vários podem rodar em paralelo. O subagente não vê esta conversa: o prompt precisa ser completo.',
    schema,
    (args, extra) => runAgent(args, extra, false, GPT_AGENT_TOOL),
    { annotations: { readOnlyHint: true } }
  )

  const gptAgentEdit = tool(
    'gpt_agent_edit',
    'Delega a um subagente GPT uma tarefa que precisa ALTERAR arquivos na pasta do projeto (implementar, corrigir, refatorar). ' +
      'O subagente não vê esta conversa: o prompt precisa ser completo, com critério de pronto. ' +
      'Tarefas longas: use run_in_background: true e continue trabalhando enquanto ele roda.',
    schema,
    (args, extra) => runAgent(args, extra, true, GPT_AGENT_EDIT_TOOL),
    // O Claude Code só roda ferramentas MCP em paralelo quando têm readOnlyHint; sem isso três
    // subagentes de edição "em paralelo" rodavam um depois do outro. A permissão de edição não
    // depende disso: runAgent chama ctx.authorizeEdit antes de começar.
    { annotations: { readOnlyHint: true } }
  )

  const gptAccounts = tool(
    'gpt_accounts',
    'Lista as contas Codex/GPT disponíveis para subagentes e se estão no limite de uso.',
    {},
    async () => {
      const lines = listAccounts().filter((a) => !a.standby).map((a) => {
        const lim = a.limitedUntil ? `no limite até ${new Date(a.limitedUntil).toLocaleString('pt-BR')}` : 'disponível'
        const use = a.primary ? `, uso janela curta ${Math.round(a.primary.usedPercent)}%` : ''
        return `- ${a.label}${a.loggedIn ? '' : ' (sem login)'}: ${lim}${use}`
      })
      return {
        content: [{ type: 'text' as const, text: `Modelos liberados: ${ctx.config.gptModels.join(', ')}\nContas:\n${lines.join('\n') || '(nenhuma)'}` }]
      }
    },
    { annotations: { readOnlyHint: true } }
  )

  return createSdkMcpServer({ name: GPT_SERVER, version: '0.1.0', tools: [gptAgent, gptAgentEdit, gptAccounts] })
}
