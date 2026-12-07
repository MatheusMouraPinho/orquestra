import { create } from 'zustand'
import type {
  AppSettings,
  ChatEvent,
  LastChat,
  Provider,
  SubagentConfig,
  ClaudeUsageInfo,
  CodexAccountInfo,
  CodexModelInfo,
  Conversation,
  ConversationMeta,
  PermissionRequest,
  StatusInfo,
  RuntimeStatus
} from '@shared/types'
import { applyEvent } from '@shared/reducer'

export type View = 'chat' | 'new' | 'accounts' | 'settings'

export const FIRST_CHAT: LastChat = {
  provider: 'claude',
  claude: { model: null, effort: null, permissionMode: 'auto' },
  codex: { accountId: null, model: null, effort: null, sandbox: 'workspace-write' }
}

/** O que guardar da escolha feita (ao começar uma conversa ou mudar algo nela). */
export interface ChatChoice {
  provider: Provider
  cwd?: string
  claude?: Partial<LastChat['claude']>
  codex?: Partial<LastChat['codex']>
  subagents?: SubagentConfig
}

interface State {
  view: View
  conversations: ConversationMeta[]
  currentId: string | null
  current: Conversation | null
  busy: Record<string, boolean>
  permissions: PermissionRequest[]
  accounts: CodexAccountInfo[]
  codexModels: CodexModelInfo[]
  settings: AppSettings | null
  status: StatusInfo | null
  claudeUsage: ClaudeUsageInfo | null
  /** Claude Code e Codex encontrados no PC (null até a primeira resposta). */
  runtime: RuntimeStatus | null

  setView(v: View): void
  loadStatus(): Promise<void>
  init(): Promise<void>
  open(id: string): Promise<void>
  refreshList(): Promise<void>
  loadModels(): Promise<void>
  onEvent(conversationId: string, ev: ChatEvent): void
  /** Guarda a última escolha para a próxima conversa nova. */
  rememberChat(c: ChatChoice): Promise<void>
}

export const useStore = create<State>((set, get) => ({
  view: 'new',
  conversations: [],
  currentId: null,
  current: null,
  busy: {},
  permissions: [],
  accounts: [],
  codexModels: [],
  settings: null,
  status: null,
  claudeUsage: null,
  runtime: null,

  setView: (view) => set({ view }),

  async rememberChat(c) {
    const s = get().settings
    if (!s) return
    const last = s.lastChat ?? FIRST_CHAT
    const patch: Partial<AppSettings> = {
      lastChat: { provider: c.provider, claude: { ...last.claude, ...c.claude }, codex: { ...last.codex, ...c.codex } },
      ...(c.cwd ? { defaultCwd: c.cwd } : {}),
      ...(c.subagents ? { defaultSubagents: c.subagents } : {})
    }
    set({ settings: { ...s, ...patch } })
    try {
      set({ settings: await window.api.setSettings(patch) })
    } catch {
      /* fica só nesta sessão */
    }
  },

  async loadStatus() {
    try {
      set({ status: await window.api.getStatus() })
    } catch {
      /* ignora */
    }
  },

  async init() {
    const api = window.api
    const [conversations, accounts, settings] = await Promise.all([
      api.listConversations(),
      api.listAccounts(),
      api.getSettings()
    ])
    set({ conversations, accounts, settings })
    api.onEvent((cid, ev) => get().onEvent(cid, ev))
    api.onPermission((req) => set((s) => ({ permissions: [...s.permissions.filter((p) => p.id !== req.id), req] })))
    api.onPermissionResolved((id) => set((s) => ({ permissions: s.permissions.filter((p) => p.id !== id) })))
    api.onAccountsChanged((accounts) => set({ accounts }))
    api.onClaudeUsage((claudeUsage) => set({ claudeUsage }))
    api.onRuntime((runtime) => set({ runtime }))
    void api.getRuntime().then((runtime) => set((s) => (s.runtime?.checked ? {} : { runtime })))
    void api.getClaudeUsage().then((claudeUsage) => set({ claudeUsage }))
    void get().loadModels()
    void get().loadStatus()
    if (conversations[0]) await get().open(conversations[0].id)
  },

  async loadModels() {
    try {
      const codexModels = await window.api.listCodexModels()
      if (codexModels.length) set({ codexModels })
    } catch {
      /* sem conta logada ainda */
    }
  },

  async open(id) {
    const [c, busy] = await Promise.all([window.api.getConversation(id), window.api.isBusy(id)])
    set((s) => ({ currentId: id, current: c, view: 'chat', busy: { ...s.busy, [id]: busy } }))
  },

  async refreshList() {
    set({ conversations: await window.api.listConversations() })
  },

  onEvent(cid, ev) {
    if (ev.type === 'busy') {
      set((s) => ({ busy: { ...s.busy, [cid]: ev.busy } }))
      if (!ev.busy) void get().refreshList()
      return
    }
    if (ev.type === 'meta') {
      set((s) => ({
        conversations: s.conversations.map((c) => (c.id === cid ? { ...c, ...ev.patch, updatedAt: Date.now() } : c)),
        current: s.current && s.current.id === cid ? { ...s.current, ...ev.patch } : s.current
      }))
      return
    }
    // o streaming manda dezenas de eventos por segundo: junta os de ~1 quadro e redesenha uma vez só
    queued.push({ cid, ev })
    if (!flushTimer) flushTimer = setTimeout(flush, 16)
  }
}))

let queued: { cid: string; ev: ChatEvent }[] = []
let flushTimer: ReturnType<typeof setTimeout> | null = null

function flush(): void {
  flushTimer = null
  const evs = queued
  queued = []
  const cur = useStore.getState().current
  if (!cur) return
  let items = cur.items
  for (const { cid, ev } of evs) if (cid === cur.id) items = applyEvent(items, ev)
  if (items !== cur.items) useStore.setState({ current: { ...cur, items } })
}
