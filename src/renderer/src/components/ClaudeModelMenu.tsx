import { useEffect, useState } from 'react'
import type { ClaudeModelInfo } from '@shared/types'
import { Icon, usePopover } from './ui'
import { CLAUDE_EFFORTS, claudeEffortLabel, claudeEffortLevels, claudeMainModels, recommendedEffort } from './options'

export interface ClaudeModelChoice {
  model: string | null
  effort: string | null
}

/**
 * Menu de modelo igual ao do Claude Code: lista de modelos e, no submenu "Esforço",
 * os níveis (Low…Max). O Ultracode fica em "Subagentes" (modo Claude).
 */
export default function ClaudeModelMenu({
  models,
  recommended,
  model,
  effort,
  onChange,
  placement = 'down'
}: {
  models: ClaudeModelInfo[]
  recommended: string | null
  /** Modelo em uso (já resolvido: nunca vazio). */
  model: string
  effort: string | null
  onChange: (patch: Partial<ClaudeModelChoice>) => void
  placement?: 'down' | 'up'
}): React.JSX.Element {
  // sem limite de altura: o submenu "Esforço" sai para o lado e não pode ser cortado
  const pop = usePopover(placement, 'left', false)
  const [sub, setSub] = useState(false)
  useEffect(() => {
    if (!pop.open) setSub(false)
  }, [pop.open])

  const list = claudeMainModels(models, model)
  const info = list.find((m) => m.value === model)
  const levels = claudeEffortLevels(info)
  const rec = recommendedEffort(model)
  const curEffort = effort || rec

  const pickModel = (value: string): void => {
    const next = list.find((m) => m.value === value)
    const ok = claudeEffortLevels(next).map((l) => l.value)
    // nível que o modelo novo não aceita volta para o recomendado
    onChange({ model: value, ...(effort && !ok.includes(effort) ? { effort: null } : {}) })
    pop.setOpen(false)
  }
  const pickEffort = (value: string): void => onChange({ effort: value === rec ? null : value })

  const effortText = levels.length ? claudeEffortLabel(effort, model) : ''

  return (
    <div ref={pop.anchor} className="relative inline-block">
      <button
        type="button"
        title="Modelo e esforço"
        onClick={() => pop.setOpen(!pop.open)}
        className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel2 px-2.5 py-1 text-[12.5px] text-fg hover:border-faint"
      >
        <span className="truncate">{info?.displayName ?? model}</span>
        {levels.length > 0 && <span className="text-muted">{claudeEffortLabel(effort, model)}</span>}
        <span className="text-faint">{Icon.chevron(12)}</span>
      </button>

      {pop.portal(
        <div ref={pop.floating} style={pop.style} className="z-50 w-80 rounded-lg border border-line bg-panel p-1 shadow-2xl">
          {list.map((m) => (
            <button
              key={m.value}
              type="button"
              onMouseEnter={() => setSub(false)}
              onClick={() => pickModel(m.value)}
              className={`flex w-full items-start gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-panel2 ${m.value === model ? 'bg-panel2/60' : ''}`}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] text-fg">
                  {m.displayName}
                  {m.value === recommended && <span className="ml-1.5 rounded bg-panel2 px-1 py-px text-[10.5px] text-muted">recomendado</span>}
                  {/^fable/.test(m.value) && <span className="ml-1.5 rounded bg-warn/10 px-1 py-px text-[10.5px] text-warn">pode usar créditos de uso</span>}
                </span>
                {m.description && <span className="block text-[11.5px] leading-snug text-muted">{m.description}</span>}
              </span>
              <span className="mt-0.5 w-3.5 shrink-0 text-claude">{m.value === model && Icon.check(13)}</span>
            </button>
          ))}

          {levels.length > 0 && (
            <div className="relative mt-1 border-t border-line pt-1">
              <button
                type="button"
                onMouseEnter={() => setSub(true)}
                onClick={() => setSub(!sub)}
                className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] hover:bg-panel2 ${sub ? 'bg-panel2' : ''}`}
              >
                <span className="flex-1">Esforço</span>
                <span className="text-[12px] text-muted">{effortText}</span>
                <span className="-rotate-90 text-faint">{Icon.chevron(12)}</span>
              </button>

              {sub && (
                // cresce para cima a partir da linha "Esforço" (que é a última do menu): não passa da janela
                <div className="absolute bottom-0 left-full ml-2 w-72 rounded-lg border border-line bg-panel p-1 shadow-2xl">
                  <div className="px-2.5 pb-1.5 pt-1 text-[11.5px] leading-snug text-muted">
                    Mais esforço = respostas mais completas, mas demora mais e gasta o limite mais rápido.
                  </div>
                  {levels.map((l) => (
                    <button
                      key={l.value}
                      type="button"
                      onClick={() => pickEffort(l.value)}
                      className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] hover:bg-panel2 ${l.value === curEffort ? 'bg-panel2/60' : ''}`}
                    >
                      <span className="flex-1">
                        {l.label}
                        {l.value === rec && <span className="ml-1.5 rounded bg-panel2 px-1 py-px text-[10.5px] text-muted">recomendado</span>}
                        {CLAUDE_EFFORTS.find((x) => x.value === l.value)?.warn && (
                          <span className="ml-1.5 rounded bg-warn/10 px-1 py-px text-[10.5px] text-warn">⚠ {l.warn}</span>
                        )}
                      </span>
                      <span className="w-3.5 shrink-0 text-claude">{l.value === curEffort && Icon.check(13)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
