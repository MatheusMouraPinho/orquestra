import { shell } from 'electron'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readJson } from '../json'
import { randomUUID } from 'node:crypto'
import type { CodexAccountInfo, CodexModelInfo, RateWindow } from '../../shared/types'
import { accountsDir, accountsFile } from '../paths'
import { runtimePath, runtimeReady } from '../runtime'
import { isPersonalPlan, planLabel, shortEmail } from '../../shared/names'
import { getSettings } from '../settings'
import { emitAccounts } from '../bus'
import { AppServerClient } from './appServerClient'
import { DEMO } from '../demo'
import { writableRootsToml } from './writableRoots'
import type { GetAccountResponse } from './protocol/v2/GetAccountResponse'
import type { GetAccountRateLimitsResponse } from './protocol/v2/GetAccountRateLimitsResponse'
import type { RateLimitSnapshot } from './protocol/v2/RateLimitSnapshot'
import type { LoginAccountResponse } from './protocol/v2/LoginAccountResponse'
import type { ModelListResponse } from './protocol/v2/ModelListResponse'

// ------------------------------------------------------------------ armazenamento

interface StoredAccount {
  id: string
  /** Nome antigo (não é mais usado: o nome exibido é o e-mail). */
  label?: string
  /** Nome dado pelo usuário (vazio = o e-mail sem o domínio). */
  name?: string | null
  priority: number
  limitedUntil: number | null
  email: string | null
  planType: string | null
  workspaceName?: string | null
  /**
   * Outro plano do mesmo e-mail que está guardado, fora de uso (Business ↔ pessoal).
   * Só um login por e-mail fica ativo; o botão de alternar troca qual.
   */
  standby?: boolean
  /** Pausada pelo usuário: fora da troca automática e dos subagentes até retomar. */
  paused?: boolean
  /**
   * Workspace do ChatGPT forçado no login (forced_chatgpt_workspace_id do Codex): o login no navegador
   * entra direto nele. Usado no "Login Business", porque a tela da OpenAI às vezes entra no pessoal.
   */
  forceWorkspace?: string | null
  /** Criada pelo "Adicionar" e ainda sem login concluído: some se o login não terminar. */
  draft?: boolean
  /** Login em andamento do outro plano deste e-mail (o card fica escondido dentro do card do e-mail). */
  pairFor?: string | null
  loggedIn: boolean
  primary: RateWindow | null
  secondary: RateWindow | null
  lastError: string | null
}

let accounts: StoredAccount[] | null = null

function load(): StoredAccount[] {
  if (accounts) return accounts
  try {
    accounts = existsSync(accountsFile()) ? readJson<StoredAccount[]>(accountsFile()) : []
  } catch {
    accounts = []
  }
  // Rascunhos de um login que não terminou (app fechado no meio): descarta
  accounts = accounts!.filter((a) => !(a.draft && !a.loggedIn))
  return accounts!
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Apaga uma pasta tentando de novo enquanto o Windows ainda segura os arquivos. */
async function rmWithRetry(path: string, tries = 12): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    try {
      rmSync(path, { recursive: true, force: true })
      return true
    } catch {
      await sleep(400)
    }
  }
  return false
}

/** Na abertura: apaga pastas de contas que não existem mais (sobras de remoções que falharam). */
export async function cleanupAccountFolders(): Promise<void> {
  const ids = new Set(load().map((a) => a.id))
  let entries: string[] = []
  try {
    entries = readdirSync(accountsDir())
  } catch {
    return
  }
  for (const e of entries) {
    if (e.startsWith('_') || ids.has(e)) continue
    await rmWithRetry(join(accountsDir(), e), 3)
  }
}

function save(): void {
  normalizeGroups()
  writeFileSync(accountsFile(), JSON.stringify(load(), null, 2), 'utf8')
  emitAccounts(listAccounts())
}

/**
 * Logins do mesmo e-mail (Business e pessoal) viram um grupo com um só ativo.
 * Prioridades: as contas visíveis ficam 0..n-1 e as guardadas vêm depois.
 */
function normalizeGroups(): void {
  const list = load()
  const groups = new Map<string, StoredAccount[]>()
  for (const a of list) {
    if (!a.loggedIn || !a.email) {
      a.standby = false
      continue
    }
    const g = groups.get(a.email) ?? []
    g.push(a)
    groups.set(a.email, g)
  }
  for (const g of groups.values()) {
    g.sort((x, y) => x.priority - y.priority)
    const keep = g.find((m) => !m.standby) ?? g[0] // o que já estava ativo continua (o login novo fica guardado)
    for (const m of g) m.standby = m !== keep
  }
  const byPrio = (x: StoredAccount, y: StoredAccount): number => x.priority - y.priority
  const visible = list.filter((a) => !a.standby).sort(byPrio)
  const hidden = list.filter((a) => a.standby).sort(byPrio)
  visible.forEach((a, i) => (a.priority = i))
  hidden.forEach((a, i) => (a.priority = visible.length + i))
}

/** Outros logins (planos) do mesmo e-mail. */
function siblings(a: StoredAccount): StoredAccount[] {
  if (!a.loggedIn || !a.email) return []
  return load().filter((b) => b.id !== a.id && b.loggedIn && b.email === a.email)
}

/** Alterna o e-mail desta conta para este plano (o que estava ativo fica guardado, na mesma posição). */
export function switchAccount(id: string): void {
  const target = stored(id)
  if (!target.standby) return
  const current = siblings(target).find((b) => !b.standby)
  if (current) {
    ;[current.priority, target.priority] = [target.priority, current.priority]
    current.standby = true
  }
  target.standby = false
  save()
}

/** Conta guardada (plano fora de uso) → o plano ativo do mesmo e-mail. */
export function resolveActive(id: string | null | undefined): string | null {
  if (!id) return null
  const a = load().find((x) => x.id === id)
  if (!a) return null
  if (!a.standby) return a.id
  return siblings(a).find((b) => !b.standby)?.id ?? a.id
}

export function accountHome(id: string): string {
  return join(accountsDir(), id)
}

/** config.toml mínimo de cada conta (sem MCPs/plugins do usuário, para subagentes enxutos). */
function writeAccountConfig(id: string): void {
  const home = accountHome(id)
  mkdirSync(home, { recursive: true })
  const s = getSettings()
  const force = load().find((x) => x.id === id)?.forceWorkspace
  const toml = [
    '# Gerado pelo Orquestra — cada conta Codex tem a sua pasta (CODEX_HOME).',
    'cli_auth_credentials_store = "file"',
    // login sempre neste workspace (o Business do e-mail)
    ...(force && /^[\w-]+$/.test(force) ? [`forced_chatgpt_workspace_id = "${force}"`] : []),
    '',
    '[windows]',
    `sandbox = "${s.windowsSandbox}"`,
    '',
    // pastas fora do projeto liberadas para gravação (o app-server relê isto a cada thread nova)
    ...writableRootsToml()
  ].join('\n')
  writeFileSync(join(home, 'config.toml'), toml, 'utf8')
}

/** Nome exibido: o e-mail sem o domínio (o plano aparece à parte, no botão de alternar). */
function displayName(a: StoredAccount): string {
  if (a.name?.trim()) return a.name.trim()
  return shortEmail(a.email) ?? (activeLogin?.accountId === a.id ? 'Nova conta (fazendo login…)' : 'Conta sem login')
}

/** Mesmo login = mesmo e-mail, mesmo plano e mesmo espaço de trabalho. */
function sameLogin(a: StoredAccount, b: StoredAccount): boolean {
  return a.email === b.email && a.planType === b.planType && (a.workspaceName ?? null) === (b.workspaceName ?? null)
}

function toInfo(a: StoredAccount): CodexAccountInfo {
  return {
    id: a.id,
    label: displayName(a),
    email: a.email,
    workspaceName: a.workspaceName ?? null,
    loginPending: activeLogin?.accountId === a.id,
    standby: !!a.standby,
    paused: !!a.paused,
    pairFor: a.pairFor ?? null,
    planType: a.planType,
    loggedIn: a.loggedIn,
    priority: a.priority,
    limitedUntil: a.limitedUntil && a.limitedUntil > Date.now() ? a.limitedUntil : null,
    primary: a.primary,
    secondary: a.secondary,
    lastError: a.lastError
  }
}

export function listAccounts(): CodexAccountInfo[] {
  return load()
    .slice()
    .sort((a, b) => a.priority - b.priority)
    .map(toInfo)
}

export function getAccount(id: string): CodexAccountInfo | null {
  const a = load().find((x) => x.id === id)
  return a ? toInfo(a) : null
}

function stored(id: string): StoredAccount {
  const a = load().find((x) => x.id === id)
  if (!a) throw new Error('Conta não encontrada')
  return a
}

/** Nova conta (rascunho até o login terminar). pairFor = e-mail cujo outro plano vai entrar nela. */
export function addAccount(pairFor?: string | null): CodexAccountInfo {
  const list = load()
  const a: StoredAccount = {
    id: randomUUID().slice(0, 8),
    draft: true,
    pairFor: pairFor ?? null,
    priority: list.length ? Math.max(...list.map((x) => x.priority)) + 1 : 0,
    limitedUntil: null,
    email: null,
    planType: null,
    loggedIn: false,
    primary: null,
    secondary: null,
    lastError: null
  }
  list.push(a)
  writeAccountConfig(a.id)
  save()
  return toInfo(a)
}

export function moveAccount(id: string, dir: -1 | 1): void {
  // só as contas visíveis entram na ordem (os planos guardados vão junto quando alternados)
  const list = load()
    .filter((a) => !a.standby)
    .sort((a, b) => a.priority - b.priority)
  const i = list.findIndex((x) => x.id === id)
  const j = i + dir
  if (i < 0 || j < 0 || j >= list.length) return
  ;[list[i], list[j]] = [list[j], list[i]]
  list.forEach((a, idx) => (a.priority = idx))
  save()
}

export async function removeAccount(id: string): Promise<void> {
  if (activeLogin?.accountId === id) await cancelLogin(id)
  // Some da lista primeiro (a tela atualiza na hora); a pasta é apagada depois que o processo sair
  if (load().some((x) => x.id === id)) {
    accounts = load().filter((x) => x.id !== id)
    save()
  }
  const h = hosts.get(id)
  hosts.delete(id)
  await h?.client.stopAndWait()
  // Se o Windows ainda segurar algum arquivo, a pasta fica para a limpeza da próxima abertura
  await rmWithRetry(accountHome(id))
}

/** Nome dado pelo usuário; vale também para o outro plano guardado do mesmo e-mail. Vazio = volta ao e-mail. */
export function renameAccount(id: string, name: string): void {
  const a = stored(id)
  const clean = name.trim().slice(0, 40) || null
  for (const x of load()) if (x.id === id || (a.email && x.email === a.email)) x.name = clean
  save()
}

export function setLimited(id: string, until: number | null): void {
  stored(id).limitedUntil = until
  save()
}

export function setPaused(id: string, paused: boolean): void {
  stored(id).paused = paused || undefined
  save()
}

/** Login da conta caiu (token revogado/expirado): precisa entrar de novo. */
export function isAuthError(msg: string | null | undefined): boolean {
  return !!msg && /refresh token (was|has been|is) (revoked|expired|reused|invalid)|sign in again|log ?in again|not logged in|401 unauthorized/i.test(msg)
}

/** Conta com o login revogado: fica como "sem login" (fora dos subagentes e da troca automática) até entrar de novo. */
export function markAuthFailed(id: string, msg: string): void {
  const a = stored(id)
  a.loggedIn = false
  a.lastError = `O login desta conta caiu (${msg.replace(/^account\/read:\s*/, '')}). Clique em "Fazer login" para entrar de novo.`
  save()
}

export function isAvailable(id: string): boolean {
  const a = load().find((x) => x.id === id)
  if (!a || !a.loggedIn || a.standby || a.paused) return false
  return !(a.limitedUntil && a.limitedUntil > Date.now())
}

export function accountLabel(id: string | null | undefined): string | null {
  if (!id) return null
  const a = load().find((x) => x.id === id)
  return a ? displayName(a) : null
}

// ------------------------------------------------------------------ processos app-server

export interface ThreadListener {
  onNotification(method: string, params: any): void
  onServerRequest?(method: string, params: any): Promise<unknown>
}

interface Host {
  client: AppServerClient
  threads: Map<string, ThreadListener>
  loginId: string | null
}

const hosts = new Map<string, Host>()

export function codexPath(): string {
  const p = runtimePath('codex')
  if (!p) throw Object.assign(new Error('Codex não encontrado neste PC.'), { fix: 'codex' })
  return p
}

/** Resposta padrão (negar) para pedidos do servidor sem dono. */
function declineFor(method: string): unknown {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      return { decision: 'decline' }
    case 'item/permissions/requestApproval':
      return { permissions: {}, scope: 'turn' }
    case 'item/tool/requestUserInput':
      return { answers: {} }
    case 'mcpServer/elicitation/request':
      return { action: 'decline', content: null, _meta: null }
    case 'applyPatchApproval':
    case 'execCommandApproval':
      return { decision: { denied: { rejection: 'Negado' } } }
    default:
      throw new Error(`Pedido não suportado: ${method}`)
  }
}

export async function ensureHost(id: string): Promise<Host> {
  await runtimeReady()
  let host = hosts.get(id)
  // trocou o codex.exe (baixou outro): reabre o processo parado com o novo
  if (host && host.threads.size === 0 && host.client.codexPath !== codexPath()) {
    host.client.stop()
    hosts.delete(id)
    host = undefined
  }
  if (!host) {
    stored(id) // valida
    if (!existsSync(join(accountHome(id), 'config.toml'))) writeAccountConfig(id)
    const client = new AppServerClient(codexPath(), accountHome(id))
    host = { client, threads: new Map(), loginId: null }
    const h = host
    hosts.set(id, h)

    client.on('notification', (method: string, params: any) => {
      switch (method) {
        case 'account/login/completed':
          void onLoginCompleted(id, params)
          return
        case 'account/updated':
          void refreshAccount(id).catch(() => undefined)
          return
        case 'account/rateLimits/updated':
          mergeRateLimits(id, params?.rateLimits)
          return
      }
      const threadId = params?.threadId
      if (threadId) h.threads.get(threadId)?.onNotification(method, params)
    })
    client.onServerRequest(async (method, params) => {
      const l = params?.threadId ? h.threads.get(params.threadId) : undefined
      if (l?.onServerRequest) return l.onServerRequest(method, params)
      return declineFor(method)
    })
    client.on('stderr', (raw: string) => {
      const line = raw.replace(/\x1b\[[0-9;]*m/g, '')
      // "stream disconnected - retrying sampling request (1/5 in 344.9s)... turn_id=… sampling_error=…"
      const m = /retrying sampling request \((\d+)\/(\d+) in ([\d.]+)s\).*?turn_id=(\S+).*?sampling_error=(.*)$/.exec(line)
      if (m) {
        const p = { turnId: m[4], attempt: Number(m[1]), max: Number(m[2]), delaySec: Number(m[3]), message: m[5].trim() }
        for (const l of h.threads.values()) l.onNotification('orquestra/retry', p)
        return
      }
      if (/error/i.test(line)) console.warn(`[codex ${id}]`, line)
    })
    client.on('exit', () => {
      for (const l of h.threads.values()) l.onNotification('orquestra/exit', {})
      h.threads.clear()
      if (hosts.get(id) === h) hosts.delete(id)
    })
  }
  await host.client.start()
  return host
}

/** Reescreve o config.toml de todas as contas (ex.: mudou o sandbox) e reinicia os processos ociosos. */
/**
 * Regrava o config.toml de todas as contas. restartIdle = reabre os processos parados
 * (o modo do sandbox do Windows só vale na abertura; as pastas liberadas valem já na próxima thread).
 */
export function rewriteAccountConfigs(restartIdle = true): void {
  for (const a of load()) {
    writeAccountConfig(a.id)
    if (!restartIdle) continue
    const h = hosts.get(a.id)
    if (h && h.threads.size === 0) {
      h.client.stop()
      hosts.delete(a.id)
    }
  }
}

export function stopAllHosts(): void {
  for (const h of hosts.values()) h.client.stop()
  hosts.clear()
}

// ------------------------------------------------------------------ login / status

let activeLogin: { accountId: string; loginId: string } | null = null
/** Autoteste (ORQUESTRA_SELFTEST_LOGIN_URL): o último link de login gerado e o config.toml da conta, sem abrir o navegador. */
export const selftestLogin: { url: string | null; config: string | null } = { url: null, config: null }
const loginWaiters = new Map<string, (ok: boolean, err: string | null) => void>()

/** Cancela o login em andamento desta conta (se houver). */
export async function cancelLogin(id: string, reason = 'Login cancelado.'): Promise<void> {
  if (activeLogin?.accountId !== id) return
  const prev = activeLogin
  activeLogin = null
  await hosts.get(prev.accountId)?.client.request('account/login/cancel', { loginId: prev.loginId }).catch(() => undefined)
  loginWaiters.get(prev.accountId)?.(false, reason)
  loginWaiters.delete(prev.accountId)
  emitAccounts(listAccounts())
}

/**
 * Workspace Business que as contas logadas já usam (o mais comum), lido do login de cada uma.
 * É o que o "Login Business" força, para não depender da escolha na tela da OpenAI.
 */
export function businessWorkspaceId(): string | null {
  const count = new Map<string, number>()
  for (const a of load()) {
    if (!a.loggedIn || isPersonalPlan(a.planType)) continue
    try {
      const auth = readJson<any>(join(accountHome(a.id), 'auth.json'))
      const ws = auth?.tokens?.account_id
      if (typeof ws === 'string' && /^[\w-]+$/.test(ws)) count.set(ws, (count.get(ws) ?? 0) + 1)
    } catch {
      /* sem arquivo de login */
    }
  }
  return [...count.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null
}

/**
 * kind = 'business': o login entra direto no workspace Business já conhecido (se houver um);
 * 'personal': sem forçar (o pessoal de cada e-mail é outro workspace).
 */
export async function loginAccount(id: string, kind?: 'business' | 'personal' | null): Promise<void> {
  // Só um login por vez (o callback do OAuth usa uma porta local fixa): cancela o anterior
  if (activeLogin) await cancelLogin(activeLogin.accountId, 'Login cancelado (outro login foi iniciado).')
  if (kind) {
    const a = stored(id)
    const ws = kind === 'business' ? businessWorkspaceId() : null
    if ((a.forceWorkspace ?? null) !== ws) {
      a.forceWorkspace = ws
      save()
      writeAccountConfig(id)
      // o app-server só lê o config.toml ao abrir: reabre o processo ocioso desta conta
      const h = hosts.get(id)
      if (h && h.threads.size === 0) {
        hosts.delete(id)
        await h.client.stopAndWait()
      }
    }
  }
  const wasDraft = !!load().find((x) => x.id === id)?.draft
  try {
    await runLogin(id)
  } catch (e) {
    // Conta nova cujo login não terminou (ou repetiu um login que já existe): não deixa a conta vazia para trás
    if (wasDraft && load().some((x) => x.id === id && !x.loggedIn)) await removeAccount(id)
    throw e
  }
}

async function runLogin(id: string): Promise<void> {
  const host = await ensureHost(id)
  const res = await host.client.request<LoginAccountResponse>('account/login/start', { type: 'chatgpt' })
  if (res.type !== 'chatgpt') throw new Error('Resposta de login inesperada')
  activeLogin = { accountId: id, loginId: res.loginId }
  emitAccounts(listAccounts())
  if (process.env.ORQUESTRA_SELFTEST_LOGIN_URL) {
    // autoteste: guarda o link e cancela (a conta rascunho some no loginAccount)
    selftestLogin.url = res.authUrl
    selftestLogin.config = readFileSync(join(accountHome(id), 'config.toml'), 'utf8')
    await cancelLogin(id, 'autoteste')
    throw new Error('autoteste: login não aberto no navegador')
  }
  await shell.openExternal(res.authUrl)
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (activeLogin?.accountId === id) void cancelLogin(id, 'Tempo de login esgotado')
      else loginWaiters.delete(id)
      reject(new Error('Tempo de login esgotado'))
    }, 5 * 60_000)
    loginWaiters.set(id, (ok, err) => {
      clearTimeout(timer)
      ok ? resolve() : reject(new Error(err ?? 'Falha no login'))
    })
  })
  // O navegador entrou de novo num login que já está aqui: descarta este login
  const a = stored(id)
  const dup = duplicateOf(a)
  if (dup) {
    const plan = planLabel(a.planType) ?? 'mesmo plano'
    await forgetLogin(id)
    throw new Error(
      `Entrou de novo em ${shortEmail(dup.email)} (${plan}), que já está na conta #${dup.priority + 1}. ` +
        'Se for adicionar o plano pessoal, escolha o espaço de trabalho pessoal na tela de login do navegador.'
    )
  }
}

/** Apaga só o login local desta conta (o arquivo de credenciais), sem mexer nas outras. */
async function forgetLogin(id: string): Promise<void> {
  const h = hosts.get(id)
  hosts.delete(id)
  await h?.client.stopAndWait()
  await rmWithRetry(join(accountHome(id), 'auth.json'))
  const a = stored(id)
  a.loggedIn = false
  a.email = null
  a.planType = null
  a.workspaceName = null
  a.primary = a.secondary = null
  a.standby = false
  a.lastError = null
  save()
}

async function onLoginCompleted(id: string, params: any): Promise<void> {
  if (activeLogin?.accountId === id) activeLogin = null
  const a = load().find((x) => x.id === id)
  if (a) a.lastError = params?.success ? null : (params?.error ?? 'Falha no login')
  if (params?.success) await refreshAccount(id).catch(() => undefined)
  else save()
  loginWaiters.get(id)?.(!!params?.success, params?.error ?? null)
  loginWaiters.delete(id)
}

/**
 * Mesmo login já cadastrado numa conta de prioridade maior (o navegador entrou de novo na mesma conta).
 * Mesmo e-mail em outro plano (Business × pessoal) NÃO é repetido: são limites separados.
 */
function duplicateOf(a: StoredAccount): StoredAccount | null {
  if (!a.email) return null
  return load().find((b) => b.id !== a.id && b.loggedIn && sameLogin(a, b) && b.priority < a.priority) ?? null
}

export async function logoutAccount(id: string): Promise<void> {
  const host = await ensureHost(id)
  await host.client.request('account/logout')
  const a = stored(id)
  a.loggedIn = false
  a.email = null
  a.planType = null
  a.workspaceName = null
  a.primary = a.secondary = null
  save()
}

function toWindow(w: any): RateWindow | null {
  if (!w) return null
  return {
    usedPercent: Number(w.usedPercent ?? 0),
    windowDurationMins: w.windowDurationMins ?? null,
    resetsAt: w.resetsAt ? Number(w.resetsAt) * 1000 : null
  }
}

function mergeRateLimits(id: string, snap: RateLimitSnapshot | null | undefined): void {
  const a = load().find((x) => x.id === id)
  if (!a || !snap) return
  if (snap.primary) a.primary = toWindow(snap.primary)
  if (snap.secondary) a.secondary = toWindow(snap.secondary)
  if (snap.planType) a.planType = snap.planType
  // Se uma janela zerou depois do reset, libera a conta
  if (a.limitedUntil && a.limitedUntil <= Date.now()) a.limitedUntil = null
  markIfExhausted(a)
  save()
}

export async function refreshAccount(id: string): Promise<CodexAccountInfo> {
  if (DEMO) return toInfo(stored(id))
  const a = stored(id)
  try {
    const host = await ensureHost(id)
    const acc = await host.client.request<GetAccountResponse>('account/read', { refreshToken: false })
    if (acc.account && acc.account.type === 'chatgpt') {
      a.loggedIn = true
      a.draft = false
      a.pairFor = null
      a.email = acc.account.email
      a.planType = acc.account.planType
      a.workspaceName = acc.account.workspaceName ?? null
    } else {
      a.loggedIn = !!acc.account
    }
    if (a.loggedIn) {
      try {
        const rl = await host.client.request<GetAccountRateLimitsResponse>('account/rateLimits/read')
        const snap = rl.rateLimitsByLimitId?.['codex'] ?? rl.rateLimits
        a.primary = toWindow(snap?.primary)
        a.secondary = toWindow(snap?.secondary)
        if (a.limitedUntil && a.limitedUntil <= Date.now()) a.limitedUntil = null
        if (rl.ordinaryUsageAllowed === false && !a.limitedUntil) {
          a.limitedUntil = resetTimeFrom(a) ?? Date.now() + 60 * 60_000
        }
        markIfExhausted(a)
      } catch {
        /* limites indisponíveis */
      }
    }
    const dup = duplicateOf(a)
    a.lastError = dup
      ? `Este login (mesmo e-mail e plano) já está na conta #${dup.priority + 1}. Clique em "Sair" aqui e entre de novo escolhendo outro e-mail ou o espaço de trabalho pessoal.`
      : null
  } catch (e) {
    a.lastError = (e as Error).message
    // login revogado: antes a conta seguia "logada" e com os limites velhos, e os subagentes caíam nela
    if (isAuthError(a.lastError)) {
      a.loggedIn = false
      a.lastError = `O login desta conta caiu (${a.lastError.replace(/^account\/read:\s*/, '')}). Clique em "Fazer login" para entrar de novo.`
    }
  }
  save()
  return toInfo(a)
}

/** Maior horário de reset entre as janelas que estouraram. */
export function resetTimeFrom(a: { primary: RateWindow | null; secondary: RateWindow | null }): number | null {
  const times = [a.primary, a.secondary]
    .filter((w): w is RateWindow => !!w && w.usedPercent >= 99 && !!w.resetsAt)
    .map((w) => w.resetsAt!)
  return times.length ? Math.max(...times) : null
}

/**
 * Janela de uso esgotada (100%) com horário de reset: a conta fica no limite até lá, mesmo sem um
 * erro de limite ainda (antes só o tooltip da barra mostrava quando voltava, e os subagentes ainda
 * mandavam trabalho para ela).
 */
function markIfExhausted(a: StoredAccount): void {
  if (a.limitedUntil) return
  const until = [a.primary, a.secondary]
    .filter((w): w is RateWindow => !!w && w.usedPercent >= 100 && !!w.resetsAt && w.resetsAt > Date.now())
    .map((w) => w.resetsAt!)
  if (until.length) a.limitedUntil = Math.max(...until)
}

/** Marca a conta como limitada até o próximo reset conhecido. */
export async function markUsageLimited(id: string): Promise<void> {
  const a = stored(id)
  await refreshAccount(id).catch(() => undefined)
  a.limitedUntil = resetTimeFrom(a) ?? Date.now() + 60 * 60_000
  save()
}

export async function refreshAll(): Promise<void> {
  await Promise.all(load().map((a) => refreshAccount(a.id).catch(() => undefined)))
}

// ------------------------------------------------------------------ modelos

let modelsCache: { at: number; models: CodexModelInfo[] } | null = null

export async function listCodexModels(): Promise<CodexModelInfo[]> {
  if (modelsCache && Date.now() - modelsCache.at < 10 * 60_000) return modelsCache.models
  // demonstração: as contas são de exemplo (sem login), então a lista vem da consulta sem conta
  const acc = DEMO ? undefined : (load().find((a) => a.loggedIn) ?? load()[0])
  let res: ModelListResponse
  if (acc) {
    const host = await ensureHost(acc.id)
    res = await host.client.request<ModelListResponse>('model/list', { includeHidden: false })
  } else {
    // Sem contas ainda: consulta a lista com uma pasta temporária (não precisa de login)
    const probeHome = join(accountsDir(), '_modelos')
    mkdirSync(probeHome, { recursive: true })
    writeFileSync(join(probeHome, 'config.toml'), 'cli_auth_credentials_store = "file"\n', 'utf8')
    await runtimeReady()
    const probe = new AppServerClient(codexPath(), probeHome)
    try {
      await probe.start()
      res = await probe.request<ModelListResponse>('model/list', { includeHidden: false })
    } finally {
      probe.stop()
    }
  }
  const models: CodexModelInfo[] = res.data
    .filter((m) => !m.hidden)
    .map((m) => ({
      id: m.model || m.id,
      displayName: m.displayName,
      description: m.description,
      efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort),
      defaultEffort: m.defaultReasoningEffort ?? null,
      isDefault: m.isDefault,
      priority: (m.serviceTiers ?? []).some((t) => t.id === 'priority'),
      obsolete: !!m.upgrade || /\b(previous generation|legacy)\b/i.test(m.description ?? '')
    }))
  modelsCache = { at: Date.now(), models }
  return models
}
