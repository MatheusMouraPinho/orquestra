import { getSettings } from '../settings'
import { isAvailable, listAccounts, resolveActive } from './accounts'

/**
 * Escolha manual + fallback:
 *  - usa a conta preferida se estiver logada e sem limite
 *    (se ela é um plano guardado, usa o plano ativo do mesmo e-mail);
 *  - senão (com fallback ligado) a próxima disponível pela ordem de prioridade.
 *  Planos guardados (Business ↔ pessoal) nunca entram no fallback.
 */
export function pickAccount(preferred: string | null | undefined, exclude: Set<string> = new Set()): string | null {
  preferred = resolveActive(preferred)
  if (preferred && !exclude.has(preferred) && isAvailable(preferred)) return preferred
  if (preferred && !getSettings().autoFallback) return null
  for (const a of listAccounts()) {
    if (exclude.has(a.id)) continue
    if (isAvailable(a.id)) return a.id
  }
  return null
}

export function noAccountMessage(preferred: string | null | undefined): string {
  const accs = listAccounts()
  if (!accs.length) return 'Nenhuma conta Codex cadastrada. Adicione uma em "Contas".'
  if (!accs.some((a) => a.loggedIn)) return 'Nenhuma conta Codex logada. Faça login em "Contas".'
  if (preferred && !getSettings().autoFallback) return 'A conta escolhida está indisponível (limite ou sem login) e o fallback automático está desligado.'
  return 'Todas as contas Codex estão no limite de uso agora. Veja os horários de reset em "Contas".'
}
