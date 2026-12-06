import type { SubagentConfig } from './types'

/**
 * off    = o Claude trabalha normal (os subagentes padrão do Claude Code continuam como sempre)
 * claude = Ultracode: o próprio Claude Code orquestra vários subagentes Claude em toda tarefa
 * gpt    = o Claude delega para subagentes GPT (contas Codex)
 */
export type SubagentMode = 'off' | 'claude' | 'gpt'

export function subagentMode(cfg: SubagentConfig | null | undefined): SubagentMode {
  if (!cfg) return 'off'
  // configurações antigas (sem "enabled"): "claude" queria dizer desligado
  if (cfg.enabled === undefined) return cfg.preset === 'gpt' ? 'gpt' : 'off'
  return cfg.enabled ? cfg.preset : 'off'
}

/** Ultracode ligado nesta configuração. */
export function ultracodeOn(cfg: SubagentConfig | null | undefined): boolean {
  return subagentMode(cfg) === 'claude'
}
