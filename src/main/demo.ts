import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ClaudeUsageInfo } from '../shared/types'
import { readJson } from './json'
import { dataDir } from './paths'

/**
 * Modo demonstração (ORQUESTRA_DEMO=1, junto com ORQUESTRA_DATA=<pasta com dados fake>): abre o app com
 * contas e conversas de exemplo, sem ler logins nem limites de verdade. Usado para as prints do README.
 */
export const DEMO = !!process.env.ORQUESTRA_DEMO

/** Limites/login do Claude de exemplo (demo-claude-usage.json na pasta de dados). */
export function demoClaudeUsage(): Partial<ClaudeUsageInfo> | null {
  const f = join(dataDir(), 'demo-claude-usage.json')
  return DEMO && existsSync(f) ? readJson<Partial<ClaudeUsageInfo>>(f) : null
}
