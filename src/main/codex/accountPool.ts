import type { CodexAccountInfo } from '../../shared/types'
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

// ------------------------------------------------------------------ subagentes: espalhar entre as contas

/** Subagentes GPT rodando agora em cada conta (todas as conversas). */
const running = new Map<string, number>()

export function agentStarted(id: string): void {
  running.set(id, (running.get(id) ?? 0) + 1)
}

export function agentFinished(id: string): void {
  const n = (running.get(id) ?? 0) - 1
  if (n > 0) running.set(id, n)
  else running.delete(id)
}

/** Quanto a conta já gastou (o pior entre a janela de 5 h e a semanal), 0–100. */
function used(a: CodexAccountInfo): number {
  return Math.max(a.primary?.usedPercent ?? 0, a.secondary?.usedPercent ?? 0)
}

/** Ainda tem folga para uma tarefa nova (perto do limite ela pode parar no meio). */
function roomy(a: CodexAccountInfo): boolean {
  return (a.primary?.usedPercent ?? 0) < 85 && (a.secondary?.usedPercent ?? 0) < 95
}

/**
 * Conta para um subagente sem conta fixa: espalha o trabalho. Fica na preferida (a do thread que
 * está continuando) enquanto ela tiver folga; senão vai para a com menos subagentes rodando agora e,
 * empatando, a que gastou menos (e por fim a ordem da tela Contas). Contas perto do limite só entram
 * quando todas estão assim.
 */
export function pickAgentAccount(preferred: string | null | undefined, exclude: Set<string> = new Set()): string | null {
  const accs = listAccounts().filter((a) => !exclude.has(a.id) && isAvailable(a.id))
  if (!accs.length) return null
  const pref = preferred ? accs.find((a) => a.id === resolveActive(preferred)) : undefined
  if (pref && roomy(pref)) return pref.id
  const pool = accs.some(roomy) ? accs.filter(roomy) : accs
  const busy = (a: CodexAccountInfo): number => running.get(a.id) ?? 0
  pool.sort((a, b) => busy(a) - busy(b) || Math.round(used(a) / 10) - Math.round(used(b) / 10) || a.priority - b.priority)
  return pool[0].id
}

// ------------------------------------------------------------------ falta de capacidade por conta

/**
 * "Selected model is at capacity" vem por conta: enquanto uma bate nisso, outra costuma rodar o mesmo
 * modelo normalmente. Ao trocar de conta por falta de capacidade, as que bateram há pouco (neste modelo)
 * ficam por último.
 */
const CAPACITY_COOLDOWN_MS = 15 * 60_000
const capacityAt = new Map<string, number>()

export function markCapacity(accountId: string, model: string): void {
  capacityAt.set(`${accountId}|${model}`, Date.now())
}

/** Contas que ficaram sem capacidade neste modelo há pouco. */
export function capacityHot(model: string): Set<string> {
  const out = new Set<string>()
  for (const [k, t] of capacityAt) {
    if (Date.now() - t > CAPACITY_COOLDOWN_MS) capacityAt.delete(k)
    else if (k.endsWith(`|${model}`)) out.add(k.slice(0, k.length - model.length - 1))
  }
  return out
}

// ------------------------------------------------------------------ modelo fora do plano da conta

/** "The 'x' model is not supported when using Codex with a ChatGPT account": o plano da conta (ex.: free) não tem o modelo. */
export function isUnsupportedModelError(msg: string | null | undefined): boolean {
  return !!msg && /model is not supported|not supported when using Codex|does not have access to model/i.test(msg)
}

const unsupported = new Set<string>()

export function markUnsupported(accountId: string, model: string): void {
  unsupported.add(`${accountId}|${model}`)
}

/** Contas que já recusaram este modelo (até o app reabrir; o plano da conta pode mudar). */
export function unsupportedFor(model: string): Set<string> {
  const out = new Set<string>()
  for (const k of unsupported) if (k.endsWith(`|${model}`)) out.add(k.slice(0, k.length - model.length - 1))
  return out
}

export function noAccountMessage(preferred: string | null | undefined): string {
  const accs = listAccounts()
  if (!accs.length) return 'Nenhuma conta Codex cadastrada. Adicione uma em "Contas".'
  if (!accs.some((a) => a.loggedIn)) return 'Nenhuma conta Codex logada. Faça login em "Contas".'
  if (preferred && !getSettings().autoFallback) return 'A conta escolhida está indisponível (limite ou sem login) e o fallback automático está desligado.'
  return 'Todas as contas Codex estão no limite de uso agora. Veja os horários de reset em "Contas".'
}
