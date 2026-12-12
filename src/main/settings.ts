import { existsSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import type { AppSettings } from '../shared/types'
import { settingsFile } from './paths'
import { readJson } from './json'

const DEFAULTS: AppSettings = {
  defaultCwd: existsSync('D:\\Projetos') ? 'D:\\Projetos' : homedir(),
  defaultSubagents: {
    enabled: false,
    preset: 'gpt',
    gptModels: ['gpt-6.3-astra', 'gpt-6.2-sol'],
    gptAccountId: null,
    gptEffort: null
  },
  codexPath: '',
  claudePath: '',
  windowsSandbox: 'unelevated',
  autoFallback: true,
  unrealWritableRoots: true,
  extraWritableRoots: [],
  gptCapacitySwitch: false,
  gptCapacityAccountSwitch: true,
  gptPriority: false,
  lastChat: null
}

/**
 * Modelo novo no lugar do antigo nas escolhas salvas (subagentes e última conversa GPT).
 * Uma vez só: quem voltar ao antigo depois continua nele.
 */
const MODEL_UPGRADES: Record<string, string> = { 'gpt-6.2-astra': 'gpt-6.3-astra' }

function upgradeModels(s: AppSettings): void {
  const done = new Set(s.modelUpgrades ?? [])
  for (const [from, to] of Object.entries(MODEL_UPGRADES)) {
    const key = `${from}>${to}`
    if (done.has(key)) continue
    done.add(key)
    const sub = s.defaultSubagents
    if (sub.gptModels.includes(from)) sub.gptModels = [...new Set(sub.gptModels.map((m) => (m === from ? to : m)))]
    if (s.lastChat?.codex.model === from) s.lastChat = { ...s.lastChat, codex: { ...s.lastChat.codex, model: to } }
  }
  // fica salvo junto com a próxima mudança de configuração (a "última escolha" grava a cada conversa nova)
  s.modelUpgrades = [...done]
}

let cache: AppSettings | null = null

export function getSettings(): AppSettings {
  if (cache) return cache
  let loaded: Partial<AppSettings> = {}
  if (existsSync(settingsFile())) {
    try {
      loaded = readJson<Partial<AppSettings>>(settingsFile())
    } catch {
      loaded = {}
    }
  }
  const old = loaded.defaultSubagents
  const sub = { ...DEFAULTS.defaultSubagents, ...(old ?? {}) }
  if (sub.preset !== 'claude' && sub.preset !== 'gpt') sub.preset = 'gpt' // o antigo "automático" virou GPT
  // antes da chave Subagentes: "claude" queria dizer desligado (hoje "claude" é o Ultracode)
  if (old && old.enabled === undefined) {
    sub.enabled = sub.preset === 'gpt'
    sub.preset = 'gpt'
  }
  cache = { ...DEFAULTS, ...loaded, defaultSubagents: sub }
  upgradeModels(cache)
  return cache
}

export function setSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...getSettings(), ...patch }
  cache = next
  writeFileSync(settingsFile(), JSON.stringify(next, null, 2), 'utf8')
  return next
}
