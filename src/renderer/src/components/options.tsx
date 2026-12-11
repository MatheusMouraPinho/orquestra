// Listas de opções usadas nos seletores (nova conversa, barra do chat, configurações).
import type { ClaudeModelInfo, ClaudePermissionMode, CodexAccountInfo, CodexModelInfo, CodexSandbox } from '@shared/types'
import { isPersonalPlan, planLabel, visibleAccounts } from '@shared/names'
import { Icon, type PickOption } from './ui'

/** Mesmos nomes do Claude Code (Shift+Tab / seletor de modo). */
export const PERMISSION_MODES: PickOption<ClaudePermissionMode>[] = [
  { value: 'default', label: 'Ask permissions', description: 'Pede sua aprovação antes de editar arquivos ou rodar comandos.' },
  { value: 'acceptEdits', label: 'Accept edits', description: 'Edita arquivos sem perguntar; comandos ainda pedem aprovação.' },
  { value: 'plan', label: 'Plan mode', description: 'Só lê e planeja. Mostra o plano para você aprovar antes de mudar algo.' },
  { value: 'auto', label: 'Auto mode', description: 'Aprova sozinho o que é seguro e só pergunta quando precisa.' },
  { value: 'bypassPermissions', label: 'Bypass permissions', description: 'Faz tudo sem perguntar. Use só em pastas descartáveis.', danger: true }
]

export function permissionOptions(model: ClaudeModelInfo | null | undefined): PickOption<ClaudePermissionMode>[] {
  return PERMISSION_MODES.filter((m) => m.value !== 'auto' || !model || model.supportsAutoMode)
}

export function permissionLabel(mode: ClaudePermissionMode | undefined): string {
  return PERMISSION_MODES.find((m) => m.value === (mode ?? 'default'))?.label ?? 'Ask permissions'
}

/** Mesmos nomes do app Codex. */
export const SANDBOXES: PickOption<CodexSandbox>[] = [
  { value: 'read-only', label: 'Read only', description: 'Só lê arquivos; não edita nada.' },
  { value: 'workspace-write', label: 'Auto', description: 'Edita a pasta do projeto e roda comandos nela; pede aprovação para sair dela.' },
  { value: 'danger-full-access', label: 'Full access', description: 'Acesso total ao computador, sem sandbox.', danger: true }
]

/** Antes da primeira leitura do Claude Code (app recém-instalado). */
function fallbackClaudeModels(): ClaudeModelInfo[] {
  return [
    { value: 'opus', displayName: 'Opus', description: '', resolvedModel: null, supportsAutoMode: true },
    { value: 'sonnet', displayName: 'Sonnet', description: '', resolvedModel: null, supportsAutoMode: true },
    { value: 'fable', displayName: 'Fable', description: '', resolvedModel: null, supportsAutoMode: true },
    { value: 'haiku', displayName: 'Haiku', description: '', resolvedModel: null, supportsAutoMode: true }
  ]
}

/** Lista para o menu de modelo (os principais, como no Claude Code). */
export function claudeMainModels(models: ClaudeModelInfo[], current?: string | null): ClaudeModelInfo[] {
  const main = models.filter((m) => !m.value.startsWith('claude-'))
  const list = main.length ? main : fallbackClaudeModels()
  if (current && !list.some((m) => m.value === current)) {
    const m = models.find((x) => x.value === current)
    return [...list, m ?? { value: current, displayName: current, description: '', resolvedModel: null, supportsAutoMode: true }]
  }
  return list
}

/** Esforço do Claude com os mesmos nomes do Claude Code. */
export const CLAUDE_EFFORTS: { value: string; label: string; warn?: string }[] = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra' },
  { value: 'max', label: 'Max', warn: '3,5× ou mais uso' }
]

/** Níveis aceitos pelo modelo (antes da primeira leitura: todos). */
export function claudeEffortLevels(model: ClaudeModelInfo | null | undefined): typeof CLAUDE_EFFORTS {
  const ok = model?.efforts
  if (model && ok && !ok.length) return []
  return CLAUDE_EFFORTS.filter((e) => !ok || ok.includes(e.value))
}

/**
 * Nível marcado como "Recommended" no Claude Code: Medium nos modelos atuais (opus, sonnet, fable,
 * haiku) e High nas versões antigas escolhidas pelo id completo.
 */
export function recommendedEffort(model: string): string {
  return model.startsWith('claude-') ? 'high' : 'medium'
}

export function claudeEffortLabel(effort: string | null | undefined, model: string): string {
  const v = effort || recommendedEffort(model)
  return CLAUDE_EFFORTS.find((e) => e.value === v)?.label ?? v
}

/** Modelo que vale quando a conversa não escolheu nenhum (o recomendado do Claude Code). */
export function effectiveClaudeModel(model: string | null | undefined, recommended: string | null, models: ClaudeModelInfo[]): string {
  return model || recommended || models.find((m) => !m.value.startsWith('claude-'))?.value || 'opus'
}

/** Modelos GPT para escolher: sem os obsoletos (o atual fica, mesmo se for obsoleto). */
export function codexModelOptions(models: CodexModelInfo[], current?: string | null): PickOption[] {
  return models.filter((m) => !m.obsolete || m.id === current).map((m) => ({ value: m.id, label: m.displayName || m.id, description: m.description, tag: m.isDefault ? 'recomendado' : undefined }))
}

/** Quantos modelos GPT aparecem antes do "Exibir mais". */
export const MODELS_SHOWN = 4

/** Mesmos nomes do app Codex. */
const EFFORT_NAMES: Record<string, string> = {
  none: 'Nenhum',
  minimal: 'Mínimo',
  low: 'Leve',
  medium: 'Médio',
  high: 'Alto',
  xhigh: 'Extra alto',
  max: 'Max',
  ultra: 'Ultra'
}
const EFFORT_ORDER = Object.keys(EFFORT_NAMES)

/** Nome do nível de raciocínio como no app Codex ("xhigh" → "Extra alto"). */
export function effortName(e: string): string {
  return EFFORT_NAMES[e] ?? e
}

function effortLevelOptions(efforts: string[], recommended: string | null): PickOption[] {
  return [...new Set(efforts)]
    .sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b))
    .map((e) => ({ value: e, label: EFFORT_NAMES[e] ?? e, tag: e === recommended ? 'recomendado' : undefined }))
}

/** Raciocínio de uma conversa GPT: os níveis do modelo, com o recomendado dele marcado. */
export function codexEffortOptions(model: CodexModelInfo | null | undefined, all: CodexModelInfo[]): PickOption[] {
  const efforts = model?.efforts.length ? model.efforts : all.flatMap((m) => m.efforts)
  return effortLevelOptions(efforts, model?.defaultEffort ?? null)
}

/** Raciocínio dos subagentes GPT: "" = Auto (o Claude escolhe o nível em cada tarefa pela dificuldade). */
export function effortOptions(efforts: string[]): PickOption[] {
  return [{ value: '', label: 'Auto', tag: 'o Claude decide' }, ...effortLevelOptions(efforts, null)]
}

export function planIcon(plan: string | null | undefined, size = 13): React.JSX.Element {
  return isPersonalPlan(plan) ? Icon.person(size) : Icon.group(size)
}

function usageText(a: CodexAccountInfo): string {
  const parts = [a.primary && `5 h ${Math.round(a.primary.usedPercent)}%`, a.secondary && `semanal ${Math.round(a.secondary.usedPercent)}%`].filter(Boolean)
  return [planLabel(a.planType), ...parts].filter(Boolean).join(' · ')
}

/** Contas Codex (uma por e-mail). auto = inclui a opção "Automática" (valor ""). */
export function accountOptions(accounts: CodexAccountInfo[], auto = false): PickOption[] {
  const opts: PickOption[] = visibleAccounts(accounts).map((a) => ({
    value: a.id,
    label: a.label,
    description: usageText(a) || undefined,
    icon: planIcon(a.planType),
    tag: a.paused ? 'pausada' : a.limitedUntil ? 'no limite' : !a.loggedIn ? 'sem login' : undefined,
    disabled: !a.loggedIn
  }))
  if (auto) opts.unshift({ value: '', label: 'Automática', tag: 'pela prioridade' })
  return opts
}
