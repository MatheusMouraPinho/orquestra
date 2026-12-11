import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { BrowserWindow } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { ClaudeModelInfo, ClaudeUsageInfo, RateWindow } from '../../shared/types'
import { dataDir } from '../paths'
import { runtimePath, runtimeReady } from '../runtime'
import { readJson } from '../json'
import { DEMO, demoClaudeUsage } from '../demo'

const execFileAsync = promisify(execFile)

const LOGGED_OUT: ClaudeUsageInfo = {
  authChecked: true,
  loggedIn: false,
  email: null,
  subscription: null,
  fiveHour: null,
  sevenDay: null,
  extra: [],
  updatedAt: null,
  error: null,
  models: [],
  recommendedModel: null
}

// ------------------------------------------------------------------ modelos (cache em disco)

interface ModelCache {
  models: ClaudeModelInfo[]
  recommendedModel: string | null
}

function modelsFile(): string {
  return join(dataDir(), 'claude-models.json')
}

function loadModelCache(): ModelCache {
  try {
    if (existsSync(modelsFile())) return readJson<ModelCache>(modelsFile())
  } catch {
    /* refaz na próxima leitura */
  }
  return { models: [], recommendedModel: null }
}

/**
 * Converte o /model do Claude Code: tira a linha "Default" (vira só a marca de recomendado)
 * e deixa os apelidos principais (opus, sonnet…) antes das versões antigas.
 */
function toModelCache(list: any[]): ModelCache {
  const def = list.find((m) => m.value === 'default')
  const models: ClaudeModelInfo[] = list
    .filter((m) => m.value !== 'default')
    .map((m) => ({
      value: String(m.value),
      displayName: String(m.displayName ?? m.value),
      description: String(m.description ?? ''),
      resolvedModel: m.resolvedModel ?? null,
      supportsAutoMode: !!m.supportsAutoMode,
      efforts: Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.map(String) : []
    }))
  const main = (m: ClaudeModelInfo): number => (m.value.startsWith('claude-') ? 1 : 0)
  models.sort((a, b) => main(a) - main(b))
  const recommended = def ? (models.find((m) => !main(m) && m.resolvedModel === def.resolvedModel)?.value ?? null) : null
  return { models, recommendedModel: recommended }
}

let state: ClaudeUsageInfo = {
  authChecked: false,
  loggedIn: false,
  email: null,
  subscription: null,
  fiveHour: null,
  sevenDay: null,
  extra: [],
  updatedAt: null,
  error: null,
  ...loadModelCache()
}

function publish(): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('claude-usage:changed', state)
  }
}

export function getClaudeUsage(): ClaudeUsageInfo {
  const demo = demoClaudeUsage()
  if (demo) return { ...state, ...demo, authChecked: true }
  return state
}

/** `claude auth status` (JSON). Sai com código 1 quando não está logado, mas imprime o JSON mesmo assim. */
export async function claudeAuthStatus(): Promise<{ loggedIn: boolean; authMethod: string | null; raw: any }> {
  await runtimeReady()
  const exe = runtimePath('claude')
  if (!exe) return { loggedIn: false, authMethod: null, raw: null }
  let out = ''
  try {
    out = (await execFileAsync(exe, ['auth', 'status'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 })).stdout
  } catch (e: any) {
    out = typeof e?.stdout === 'string' ? e.stdout : ''
  }
  try {
    const raw = JSON.parse(out.trim())
    return { loggedIn: !!raw.loggedIn, authMethod: raw.authMethod ?? null, raw }
  } catch {
    return { loggedIn: false, authMethod: null, raw: null }
  }
}

function toMs(v: unknown): number | null {
  if (v == null) return null
  if (typeof v === 'string') {
    const t = Date.parse(v)
    return Number.isNaN(t) ? null : t
  }
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  return n < 1e12 ? n * 1000 : n
}

function win(w: any, mins: number): RateWindow | null {
  if (!w) return null
  const pct = w.utilization_precise ?? w.utilization
  if (pct == null) return null
  return { usedPercent: Number(pct), windowDurationMins: mins, resetsAt: toMs(w.resets_at) }
}

/** Atualiza a partir dos eventos `rate_limit_event` que chegam durante as conversas (API estável). */
export function noteRateLimitEvent(info: any): void {
  if (!info) return
  let pct: number | null = info.utilization != null ? Number(info.utilization) : null
  if (pct != null && pct <= 1) pct = pct * 100 // às vezes vem como fração
  if (info.status === 'rejected') pct = 100
  const w: RateWindow | null = pct == null ? null : { usedPercent: pct, windowDurationMins: null, resetsAt: toMs(info.resetsAt) }
  if (!w) return
  if (info.rateLimitType === 'five_hour') state = { ...state, fiveHour: { ...w, windowDurationMins: 300 } }
  else if (info.rateLimitType === 'seven_day') state = { ...state, sevenDay: { ...w, windowDurationMins: 10080 } }
  else return
  state = { ...state, loggedIn: true, updatedAt: Date.now() }
  publish()
}

let inflight: Promise<ClaudeUsageInfo> | null = null

/**
 * Lê os limites da assinatura sem mandar mensagem nenhuma ao modelo (não gasta uso):
 * abre o Claude Code, pede o /usage estruturado e fecha.
 * Usa um método experimental do SDK — se ele mudar/sumir, ficam só os rate_limit_event.
 */
export function refreshClaudeUsage(): Promise<ClaudeUsageInfo> {
  if (DEMO) return Promise.resolve(getClaudeUsage())
  if (inflight) return inflight
  inflight = (async () => {
    const auth = await claudeAuthStatus()
    if (!auth.loggedIn) {
      state = { ...LOGGED_OUT, models: state.models, recommendedModel: state.recommendedModel }
      publish()
      return state
    }
    // Conta mudou (saiu e entrou com outra): descarta os limites antigos
    const email: string | null = auth.raw?.email ?? null
    if (state.email && email && state.email !== email) state = { ...LOGGED_OUT, models: state.models, recommendedModel: state.recommendedModel }
    state = {
      ...state,
      authChecked: true,
      loggedIn: true,
      email,
      subscription: auth.raw?.subscriptionType ?? state.subscription
    }
    publish() // e-mail/plano aparecem já, os limites chegam em seguida
    // Entrada que nunca manda mensagem: só queremos o canal de controle
    let release: () => void = () => undefined
    const idle: AsyncIterable<SDKUserMessage> = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise<IteratorResult<SDKUserMessage>>((resolve) => (release = () => resolve({ value: undefined as any, done: true })))
      })
    }
    const q = query({
      prompt: idle,
      options: {
        cwd: dataDir(),
        settingSources: [],
        persistSession: false,
        pathToClaudeCodeExecutable: runtimePath('claude') ?? undefined
      }
    })
    // Lista de modelos (igual ao /model do Claude Code); não gasta uso
    const modelsRead = q
      .supportedModels()
      .then((list) => {
        const cache = toModelCache(list as any[])
        if (!cache.models.length) return
        state = { ...state, ...cache }
        writeFileSync(modelsFile(), JSON.stringify(cache, null, 2), 'utf8')
      })
      .catch(() => undefined)
    try {
      const fn = (q as any).usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET
      if (typeof fn !== 'function') throw new Error('consulta de uso indisponível nesta versão')
      const r = await Promise.race([
        fn.call(q, { skipBehaviors: true }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('tempo esgotado')), 45_000))
      ])
      const rl = (r as any)?.rate_limits
      const extra: ClaudeUsageInfo['extra'] = []
      if (rl) {
        for (const [key, label] of [
          ['seven_day_opus', 'Opus (sem)'],
          ['seven_day_sonnet', 'Sonnet (sem)']
        ] as const) {
          const w = win(rl[key], 10080)
          if (w) extra.push({ label, window: w })
        }
        for (const m of rl.model_scoped ?? []) {
          const w = win(m, 10080)
          if (w) extra.push({ label: `${m.display_name} (sem)`, window: w })
        }
      }
      state = {
        ...state,
        subscription: (r as any)?.subscription_type ?? state.subscription,
        fiveHour: rl ? win(rl.five_hour, 300) : state.fiveHour,
        sevenDay: rl ? win(rl.seven_day, 10080) : state.sevenDay,
        extra,
        updatedAt: Date.now(),
        error: rl ? null : 'Limites indisponíveis para este login'
      }
    } catch (e) {
      state = { ...state, error: (e as Error).message, updatedAt: Date.now() }
    } finally {
      await Promise.race([modelsRead, new Promise((r) => setTimeout(r, 15_000))])
      release()
      try {
        q.close()
      } catch {
        /* ignora */
      }
    }
    publish()
    return state
  })()
  inflight.finally(() => (inflight = null)).catch(() => undefined)
  return inflight
}

function claudeExe(): string {
  const exe = runtimePath('claude')
  if (!exe) throw new Error('Claude Code não encontrado neste PC.')
  return exe
}

/**
 * Abre o login da assinatura (`claude auth login`) numa janela de terminal própria.
 * Quando a janela fecha, relê o login e os limites.
 */
export function claudeLogin(): void {
  // detached no Windows = janela de console própria (o login é interativo, no navegador)
  const child = spawn(claudeExe(), ['auth', 'login', '--claudeai'], { detached: true, stdio: 'ignore', windowsHide: false })
  child.on('exit', () => void refreshClaudeUsage().catch(() => undefined))
  child.on('error', () => undefined)
  child.unref()
}

/** `claude auth logout` — vale para o Claude Code deste computador inteiro (mesma pasta ~/.claude). */
export async function claudeLogout(): Promise<void> {
  try {
    await execFileAsync(claudeExe(), ['auth', 'logout'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 })
  } catch (e: any) {
    const msg = String(e?.stderr || e?.stdout || e?.message || '').trim()
    if (msg) throw new Error(msg)
  }
  // uma leitura que já estava em andamento ainda veria o login antigo
  if (inflight) await inflight.catch(() => undefined)
  await refreshClaudeUsage()
}
