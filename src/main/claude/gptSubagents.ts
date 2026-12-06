import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import type { CodexModelInfo, CodexSandbox, SubagentConfig } from '../../shared/types'
import { subagentMode } from '../../shared/subagents'
import { emit } from '../bus'
import { getSettings } from '../settings'
import { accountLabel, listAccounts, markUsageLimited } from '../codex/accounts'
import { noAccountMessage, pickAccount } from '../codex/accountPool'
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

/** Quanto da resposta final do GPT volta para o Claude (o card mostra tudo). */
const GPT_REPLY_MAX = 20_000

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
}

export function createGptServer(ctx: GptServerContext) {
  const models = ctx.config.gptModels as [string, ...string[]]
  const threadAccount = new Map<string, string>()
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

  async function runAgent(
    args: { prompt: string; model: string; description?: string; thread_id?: string; effort?: string },
    extra: unknown,
    sandbox: CodexSandbox,
    toolName: string
  ) {
    const conversationId = ctx.conversationId
    const signals = [ctx.stopSignal(), (extra as any)?.signal].filter(Boolean) as AbortSignal[]
    const signal = signals.length ? AbortSignal.any(signals) : undefined
    let parentId = ctx.claimToolUse(args.prompt)
    if (sandbox === 'workspace-write' && !(await ctx.authorizeEdit(args, signal))) {
      return { content: [{ type: 'text' as const, text: 'O usuário negou esta ação: o subagente GPT não pode editar arquivos agora.' }], isError: true }
    }
    if (!parentId) {
      parentId = `gpt-${randomUUID()}`
      emit(conversationId, {
        type: 'item-add',
        item: { kind: 'tool', id: parentId, name: toolName, title: args.description ?? args.prompt.slice(0, 80), status: 'running', input: args }
      })
    }

    const tried = new Set<string>()
    let threadId = args.thread_id ?? null
    for (;;) {
      const preferred = ctx.config.gptAccountId ?? (threadId ? threadAccount.get(threadId) : null) ?? null
      const accountId = pickAccount(preferred, tried)
      if (!accountId) return { content: [{ type: 'text' as const, text: noAccountMessage(preferred) }], isError: true }
      tried.add(accountId)
      if (threadId && threadAccount.get(threadId) !== accountId) threadId = null
      const effort = effortFor(args.model, ctx.config.gptEffort, args.effort)
      emit(conversationId, {
        type: 'item-update',
        id: parentId,
        patch: { subagent: { provider: 'codex', model: args.model, accountId, accountLabel: accountLabel(accountId), effort } }
      })
      try {
        const r = await runCodexTurn({
          accountId,
          conversationId,
          parentId,
          threadId,
          cwd: ctx.cwd(),
          model: args.model,
          effort,
          sandbox,
          approvalPolicy: 'never',
          text: args.prompt,
          developerInstructions: SUBAGENT_INSTRUCTIONS,
          signal
        })
        threadAccount.set(r.threadId, accountId)
        if (r.usageLimit) {
          await markUsageLimited(accountId)
          if (getSettings().autoFallback && !signal?.aborted) {
            emit(conversationId, {
              type: 'item-add',
              item: { kind: 'notice', id: randomUUID(), level: 'warn', parentId, text: `Conta "${accountLabel(accountId)}" no limite — tentando outra conta.` }
            })
            continue
          }
        }
        // a resposta do GPT entra no contexto do Claude: limite para um relatório enorme não encher a conversa
        const full = r.finalText || '(sem resposta final)'
        const reply =
          full.length > GPT_REPLY_MAX
            ? full.slice(0, GPT_REPLY_MAX) + `\n… (cortado: mais ${full.length - GPT_REPLY_MAX} caracteres; peça o resto ao subagente com este thread_id)`
            : full
        const lines = [`Subagente GPT (${args.model}, conta "${accountLabel(accountId)}") — status: ${r.status}`, '', reply, '']
        if (r.errorMessage) lines.push(`Erro: ${r.errorMessage}`)
        if (r.changedFiles.length) lines.push(`Arquivos alterados: ${r.changedFiles.join(', ')}`)
        lines.push(`thread_id: ${r.threadId}`)
        return { content: [{ type: 'text' as const, text: lines.join('\n') }], isError: r.status === 'failed' }
      } catch (e) {
        if (isUsageLimitError(e) && getSettings().autoFallback) {
          await markUsageLimited(accountId)
          continue
        }
        return { content: [{ type: 'text' as const, text: `Falha no subagente GPT: ${(e as Error).message}` }], isError: true }
      }
    }
  }

  const gptAgent = tool(
    'gpt_agent',
    'Delega uma tarefa de LEITURA (análise, revisão de código, pesquisa no projeto, planejamento, segunda opinião) a um subagente GPT. ' +
      'Ele não altera arquivos. Vários podem rodar em paralelo. O subagente não vê esta conversa: o prompt precisa ser completo.',
    schema,
    (args, extra) => runAgent(args, extra, 'read-only', GPT_AGENT_TOOL),
    { annotations: { readOnlyHint: true } }
  )

  const gptAgentEdit = tool(
    'gpt_agent_edit',
    'Delega a um subagente GPT uma tarefa que precisa ALTERAR arquivos na pasta do projeto (implementar, corrigir, refatorar). ' +
      'O subagente não vê esta conversa: o prompt precisa ser completo, com critério de pronto.',
    schema,
    (args, extra) => runAgent(args, extra, 'workspace-write', GPT_AGENT_EDIT_TOOL),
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
