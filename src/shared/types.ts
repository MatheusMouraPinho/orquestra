// Tipos compartilhados entre o processo main (Node) e o renderer (React).

export type Provider = 'claude' | 'codex'

/** Quem executou um item aninhado (subagente). */
export interface AgentTag {
  provider: Provider
  model?: string | null
  accountId?: string | null
  accountLabel?: string | null
  /** Raciocínio usado pelo subagente (low…ultra), quando conhecido. */
  effort?: string | null
}

export type ToolStatus = 'running' | 'done' | 'error' | 'denied'

/**
 * Trabalho que o Claude Code deixou rodando em segundo plano a partir de uma ferramenta
 * (workflow do Ultracode, subagente ou comando em segundo plano). Quando termina, o próprio
 * Claude Code abre um turno novo para responder com o resultado.
 */
export interface BgTask {
  id: string
  /** local_workflow, local_agent, local_bash… ou gpt_agent (subagente GPT em segundo plano) */
  type?: string | null
  status: 'running' | 'completed' | 'failed' | 'stopped'
  description?: string | null
  /** Nome do workflow (só em workflows). */
  workflow?: string | null
  /** Última linha de progresso. */
  progress?: string | null
  toolUses?: number | null
  tokens?: number | null
  durationMs?: number | null
  startedAt: number
  endedAt?: number | null
  /** Resumo final mandado pelo Claude Code. */
  summary?: string | null
}

export type Item =
  | {
      kind: 'user'
      id: string
      text: string
      ts: number
      /** prints anexados (arquivos na pasta de dados) */
      images?: string[]
      /** mandada com o modelo trabalhando: na fila → entregue (o modelo leu) ou descartada (parou antes) */
      delivery?: 'queued' | 'delivered' | 'dropped'
    }
  | { kind: 'text'; id: string; text: string; parentId?: string | null }
  | { kind: 'thinking'; id: string; text: string; parentId?: string | null }
  | {
      kind: 'tool'
      id: string
      name: string
      /** Texto curto para o cabeçalho do card (comando, arquivo, prompt...). */
      title: string
      input?: unknown
      output?: string
      status: ToolStatus
      parentId?: string | null
      /** Quando a ferramenta é um subagente, quem está rodando nele. */
      subagent?: AgentTag | null
      /** Diff unificado para edições de arquivo. */
      diff?: string | null
      /** O que a ferramenta deixou rodando em segundo plano. */
      task?: BgTask | null
      /** Quando começou e terminou (ms), para o tempo decorrido. */
      startedAt?: number | null
      endedAt?: number | null
    }
  | { kind: 'notice'; id: string; level: 'info' | 'warn' | 'error'; text: string; parentId?: string | null; fix?: RuntimeKind }
  | {
      kind: 'turn-end'
      id: string
      durationMs?: number | null
      costUsd?: number | null
      inputTokens?: number | null
      outputTokens?: number | null
    }

export type ItemPatch = Partial<Omit<Extract<Item, { kind: 'tool' }>, 'kind' | 'id'>> &
  Partial<{ text: string; level: 'info' | 'warn' | 'error'; delivery: 'queued' | 'delivered' | 'dropped' }>

/** Eventos incrementais de uma conversa (main -> renderer). */
export type ChatEvent =
  | { type: 'item-add'; item: Item }
  | { type: 'item-append'; id: string; field: 'text' | 'output'; delta: string }
  | { type: 'item-update'; id: string; patch: ItemPatch }
  | { type: 'busy'; busy: boolean }
  | { type: 'meta'; patch: Partial<ConversationMeta> }

// ---------------------------------------------------------------- Subagentes

/**
 * Com a chave "Subagentes" ligada:
 * claude = Ultracode (o próprio Claude Code orquestra vários subagentes Claude)
 * gpt    = Claude delega para subagentes GPT (e escolhe o modelo entre os liberados)
 * Desligada, o Claude trabalha normal. Os subagentes nativos nunca são alterados/desligados
 * pelo app (para não quebrar com updates). Veja subagentMode() em shared/subagents.ts.
 */
export type SubagentPreset = 'claude' | 'gpt'

export interface SubagentConfig {
  /** Chave "Subagentes". Ausente nas configurações antigas (lá "claude" queria dizer desligado). */
  enabled?: boolean
  preset: SubagentPreset
  /** Modelos GPT liberados como subagentes (o Claude escolhe entre eles). */
  gptModels: string[]
  /** Conta Codex preferida para subagentes (null = automático pela prioridade). */
  gptAccountId: string | null
  /** Esforço de raciocínio dos subagentes GPT (null = padrão do modelo). */
  gptEffort: string | null
}

// ---------------------------------------------------------------- Conversas

export type ClaudePermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions'
export type CodexSandbox = 'read-only' | 'workspace-write' | 'danger-full-access'

export interface ConversationMeta {
  id: string
  title: string
  provider: Provider
  model: string | null
  cwd: string
  createdAt: number
  updatedAt: number
  // Claude
  claudeSessionId?: string | null
  permissionMode?: ClaudePermissionMode
  subagents?: SubagentConfig
  // Codex
  accountId?: string | null
  codexThreadId?: string | null
  /** Conta onde o thread atual vive (pode mudar no fallback). */
  codexThreadAccountId?: string | null
  sandbox?: CodexSandbox
  /** Esforço: no Claude (low…max) e no Codex (raciocínio). null = o recomendado do modelo. */
  effort?: string | null
  /** Contexto da conversa no fim do último turno: tokens usados e a janela (no Claude, a do auto compact). */
  context?: { used: number; window: number | null } | null
}

export interface Conversation extends ConversationMeta {
  items: Item[]
}

export interface NewConversationInput {
  provider: Provider
  model: string | null
  cwd: string
  permissionMode?: ClaudePermissionMode
  subagents?: SubagentConfig
  accountId?: string | null
  sandbox?: CodexSandbox
  effort?: string | null
}

// ---------------------------------------------------------------- Contas Codex

export interface RateWindow {
  usedPercent: number
  windowDurationMins: number | null
  resetsAt: number | null
}

export interface CodexAccountInfo {
  id: string
  /** Nome exibido: o e-mail sem o domínio (ou um texto provisório antes do login). */
  label: string
  email: string | null
  /** Espaço de trabalho do login (Business), quando o servidor informa. */
  workspaceName: string | null
  /** Login no navegador em andamento para esta conta. */
  loginPending: boolean
  /** Outro plano do mesmo e-mail, guardado (fora de uso) até você alternar para ele. */
  standby: boolean
  /** Pausada pelo usuário: fora da troca automática e dos subagentes até retomar. */
  paused: boolean
  /** Login do outro plano deste e-mail em andamento (aparece dentro do card do e-mail). */
  pairFor: string | null
  planType: string | null
  loggedIn: boolean
  /** Ordem de prioridade para fallback (menor = primeiro). */
  priority: number
  /** Se marcada como limitada, até quando (epoch ms). */
  limitedUntil: number | null
  primary: RateWindow | null
  secondary: RateWindow | null
  lastError: string | null
}

/** Um modelo do seletor /model do Claude Code. */
export interface ClaudeModelInfo {
  /** Valor passado ao Claude Code (apelido como "opus" ou id completo). */
  value: string
  displayName: string
  description: string
  resolvedModel: string | null
  supportsAutoMode: boolean
  /** Níveis de esforço aceitos (low, medium, high, xhigh, max). Vazio = o modelo não tem esforço. */
  efforts?: string[]
}

/** Limites da assinatura Claude (janela de 5 h, semanal e por modelo). */
export interface ClaudeUsageInfo {
  /** Já consultou o login pelo menos uma vez (antes disso loggedIn ainda não vale). */
  authChecked: boolean
  loggedIn: boolean
  email: string | null
  subscription: string | null
  fiveHour: RateWindow | null
  sevenDay: RateWindow | null
  /** Janelas semanais extras (por modelo), como o servidor manda. */
  extra: { label: string; window: RateWindow }[]
  updatedAt: number | null
  error: string | null
  /** Modelos do seletor do Claude Code para esta conta (os principais primeiro). */
  models: ClaudeModelInfo[]
  /** O modelo que o Claude Code usa quando nada é escolhido (o "recomendado"). */
  recommendedModel: string | null
}

export interface CodexModelInfo {
  id: string
  displayName: string
  description: string
  efforts: string[]
  defaultEffort: string | null
  isDefault: boolean
  /** Aceita a fila prioritária da OpenAI (service tier "priority"). */
  priority: boolean
  /** Geração anterior / legado (o catálogo indica um modelo novo no lugar): fora das listas de escolha. */
  obsolete: boolean
}

// ---------------------------------------------------------------- Permissões

export interface PermissionRequest {
  id: string
  conversationId: string
  provider: Provider
  /** Ex.: "Bash", "Edit", "Comando", "Alteração de arquivos", "Subagente GPT" */
  toolName: string
  title: string
  detail?: string
  /** Permite "sempre nesta conversa". */
  canAlways: boolean
}

export type PermissionDecision = 'allow' | 'allow-always' | 'deny'

// ---------------------------------------------------------------- Configurações

/**
 * Última escolha de conversa: a tela "Nova conversa" já abre com ela (separada para Claude e GPT).
 * A pasta e os subagentes ficam em defaultCwd / defaultSubagents, que também guardam a última escolha.
 */
export interface LastChat {
  provider: Provider
  /** model/effort null = o recomendado. */
  claude: { model: string | null; effort: string | null; permissionMode: ClaudePermissionMode }
  codex: { accountId: string | null; model: string | null; effort: string | null; sandbox: CodexSandbox }
}

export interface AppSettings {
  /** Pasta das conversas novas (a última usada). */
  defaultCwd: string
  /** Subagentes das conversas novas com Claude (a última escolha). */
  defaultSubagents: SubagentConfig
  lastChat?: LastChat | null
  /** Caminho manual para o codex.exe (vazio = automático). */
  codexPath: string
  /** Caminho manual para o claude.exe (vazio = automático). */
  claudePath: string
  /** Modo do sandbox do Windows para as contas Codex. */
  windowsSandbox: 'elevated' | 'unelevated'
  /** Fallback automático entre contas quando bater o limite. */
  autoFallback: boolean
  /** Agentes GPT podem gravar nas pastas de cache e log da Unreal (compilar pelo UnrealBuildTool). */
  unrealWritableRoots: boolean
  /** Outras pastas fora do projeto em que os agentes GPT podem gravar. */
  extraWritableRoots: string[]
  /** Subagente GPT sem capacidade na OpenAI: continua no outro modelo liberado (desligado = espera e tenta o mesmo). */
  gptCapacitySwitch: boolean
  /** Subagente GPT sem capacidade 5x seguidas na mesma conta (1 min entre as tentativas): continua em outra conta com o histórico. */
  gptCapacityAccountSwitch: boolean
  /** Modo Rápido do Codex ("Fast", service_tier = priority): 1,5–2x mais rápido, maior consumo. Desligado por padrão. */
  gptPriority: boolean
  /** Trocas de modelo já feitas nas escolhas salvas ("antigo>novo"): cada uma acontece uma vez só. */
  modelUpgrades?: string[]
}

export type RuntimeKind = 'claude' | 'codex'
/** manual = caminho escolhido; pc = instalado no computador; app = baixado pelo Orquestra; dev = node_modules */
export type RuntimeSource = 'manual' | 'pc' | 'app' | 'dev'

/** Claude Code ou Codex em uso (não vêm dentro do app). */
export interface RuntimeInfo {
  kind: RuntimeKind
  /** null = não encontrado */
  path: string | null
  version: string | null
  source: RuntimeSource | null
  /** Versão com que este app foi testado (só informativo). */
  tested: string
  download: { received: number; total: number | null } | null
  /** Erro do último download. */
  error: string | null
}

export interface RuntimeStatus {
  /** false até a primeira procura terminar */
  checked: boolean
  claude: RuntimeInfo
  codex: RuntimeInfo
}

export interface StatusInfo {
  codexPath: string | null
  codexVersion: string | null
  claudePath: string | null
  claudeVersion: string | null
  claudeLoggedIn: boolean
  claudeAuthMethod: string | null
  dataDir: string
  /** Versão do Orquestra (package.json). */
  appVersion: string
}

// ---------------------------------------------------------------- API exposta no preload

export interface OrquestraApi {
  listConversations(): Promise<ConversationMeta[]>
  getConversation(id: string): Promise<Conversation | null>
  createConversation(input: NewConversationInput): Promise<ConversationMeta>
  deleteConversation(id: string): Promise<void>
  renameConversation(id: string, title: string): Promise<void>
  updateConversation(id: string, patch: Partial<ConversationMeta>): Promise<ConversationMeta | null>
  /** images = data URLs de prints colados/anexados */
  send(id: string, text: string, images?: string[]): Promise<void>
  /** Print anexado (caminho de um item 'user') como data URL. */
  readAttachment(path: string): Promise<string | null>
  stop(id: string): Promise<void>
  /** Mensagem na fila (mandada com o modelo trabalhando): interrompe o passo atual para ela entrar já. */
  sendNow(id: string, itemId: string): Promise<void>
  /** Para uma tarefa em segundo plano (workflow, subagente) sem parar a conversa. */
  stopTask(id: string, taskId: string): Promise<void>
  isBusy(id: string): Promise<boolean>
  onEvent(cb: (conversationId: string, ev: ChatEvent) => void): () => void

  onPermission(cb: (req: PermissionRequest) => void): () => void
  onPermissionResolved(cb: (id: string) => void): () => void
  answerPermission(id: string, decision: PermissionDecision): Promise<void>

  listAccounts(): Promise<CodexAccountInfo[]>
  /** Nova conta (rascunho até o login). pairFor = e-mail cujo outro plano (Business ↔ pessoal) vai entrar nela. */
  addAccount(pairFor?: string | null): Promise<CodexAccountInfo>
  /** kind = 'business': o login entra direto no workspace Business já conhecido. */
  loginAccount(id: string, kind?: 'business' | 'personal' | null): Promise<void>
  cancelLogin(id: string): Promise<void>
  /** Alterna o e-mail para este plano (Business ↔ pessoal). */
  switchAccount(id: string): Promise<void>
  logoutAccount(id: string): Promise<void>
  removeAccount(id: string): Promise<void>
  moveAccount(id: string, dir: -1 | 1): Promise<void>
  refreshAccount(id: string): Promise<CodexAccountInfo>
  setAccountLimited(id: string, limited: boolean): Promise<void>
  /** Pausa (ou retoma) a conta: sem uso até retomar. */
  setAccountPaused(id: string, paused: boolean): Promise<void>
  /** Nome exibido da conta (vazio = o e-mail sem o domínio). */
  renameAccount(id: string, name: string): Promise<void>
  onAccountsChanged(cb: (accounts: CodexAccountInfo[]) => void): () => void
  refreshAllAccounts(): Promise<void>
  listCodexModels(): Promise<CodexModelInfo[]>

  getClaudeUsage(): Promise<ClaudeUsageInfo>
  refreshClaudeUsage(): Promise<ClaudeUsageInfo>
  onClaudeUsage(cb: (u: ClaudeUsageInfo) => void): () => void

  getSettings(): Promise<AppSettings>
  setSettings(patch: Partial<AppSettings>): Promise<AppSettings>
  /** Pastas da Unreal achadas neste PC que entram no sandbox quando a opção está ligada. */
  getStatus(): Promise<StatusInfo>
  /** Abre uma janela de terminal com `claude auth login` (login da assinatura Claude). */
  claudeLogin(): Promise<void>
  /** `claude auth logout` — desconecta o Claude Code deste computador. */
  claudeLogout(): Promise<void>
  getRuntime(): Promise<RuntimeStatus>
  /** Procura de novo o Claude Code e o Codex no PC. */
  checkRuntime(): Promise<RuntimeStatus>
  /** Baixa a versão mais recente do npm. */
  downloadRuntime(kind: RuntimeKind): Promise<RuntimeStatus>
  onRuntime(cb: (s: RuntimeStatus) => void): () => void
  pickFolder(defaultPath?: string): Promise<string | null>
  openExternal(url: string): Promise<void>
}
