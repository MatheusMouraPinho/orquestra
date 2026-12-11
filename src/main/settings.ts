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
    gptModels: ['gpt-6.2-astra', 'gpt-6.2-sol'],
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
  return cache
}

export function setSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...getSettings(), ...patch }
  cache = next
  writeFileSync(settingsFile(), JSON.stringify(next, null, 2), 'utf8')
  return next
}
