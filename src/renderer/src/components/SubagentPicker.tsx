import { useState } from 'react'
import type { SubagentConfig } from '@shared/types'
import { activeIdFor } from '@shared/names'
import { subagentMode } from '@shared/subagents'
import { useStore } from '../store'
import { ChoiceCards, Icon, OptionPicker, ShowMore, Toggle } from './ui'
import { accountOptions, effortOptions, MODELS_SHOWN } from './options'

export function presetLabel(cfg: SubagentConfig | undefined): string {
  const mode = subagentMode(cfg)
  if (mode === 'off') return 'Subagentes: off'
  if (mode === 'claude') return 'Subagentes: Claude'
  const models = cfg!.gptModels.map((m) => m.replace(/^gpt-[\d.]+-?/, '') || m).join(', ')
  return `Subagentes: GPT${models ? ` (${models})` : ''}`
}

/**
 * Chave "Subagentes" e, ligada, de quem são:
 *  Claude = Ultracode (o próprio Claude Code orquestra vários subagentes Claude);
 *  GPT    = o Claude delega para os modelos GPT marcados e escolhe qual usar.
 * Desligada, o Claude trabalha normal (os subagentes padrão do Claude Code continuam intocados).
 */
export default function SubagentPicker({
  value,
  onChange,
  popup = 'down'
}: {
  value: SubagentConfig
  onChange: (v: SubagentConfig) => void
  /** Para onde abrem os menus (no chat ficam acima da caixa de texto). */
  popup?: 'down' | 'up'
}): React.JSX.Element {
  const { codexModels, accounts, settings } = useStore()
  const mode = subagentMode(value)
  // sem os obsoletos (geração anterior / legado), a não ser que já estejam marcados
  const known = codexModels.length
    ? codexModels.filter((m) => !m.obsolete || value.gptModels.includes(m.id)).map((m) => ({ id: m.id, name: m.displayName || m.id, desc: m.description }))
    : (settings?.defaultSubagents.gptModels ?? []).map((id) => ({ id, name: id, desc: '' }))
  // inclui modelos marcados que não vieram da lista
  for (const m of value.gptModels) if (!known.some((k) => k.id === m)) known.push({ id: m, name: m, desc: '' })
  const efforts = Array.from(new Set(codexModels.flatMap((m) => m.efforts)))
  const [all, setAll] = useState(false)
  // os primeiros da lista (os mais novos) e os já marcados; o resto em "Exibir mais"
  const shown = all ? known : known.filter((m, i) => i < MODELS_SHOWN || value.gptModels.includes(m.id))

  const toggleModel = (id: string): void => {
    const has = value.gptModels.includes(id)
    onChange({ ...value, enabled: true, gptModels: has ? value.gptModels.filter((m) => m !== id) : [...value.gptModels, id] })
  }

  return (
    <div>
      <div className="flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px]">Subagentes</div>
          <div className="mt-0.5 text-[12px] text-muted">
            {mode === 'off'
              ? 'Desligado: o Claude trabalha normal, como no Claude Code.'
              : 'O Claude divide o trabalho entre vários agentes e junta o resultado.'}
          </div>
        </div>
        <Toggle checked={mode !== 'off'} color={mode === 'gpt' ? 'gpt' : 'claude'} onChange={(on) => onChange({ ...value, enabled: on })} />
      </div>

      {mode !== 'off' && (
        <div className="mt-3 space-y-3 border-t border-line pt-3">
          <ChoiceCards
            accent={mode === 'gpt' ? 'gpt' : 'claude'}
            value={value.preset}
            onChange={(p) => onChange({ ...value, enabled: true, preset: p })}
            options={[
              {
                value: 'claude',
                label: 'Claude',
                icon: <span className="h-2 w-2 rounded-full bg-claude" />,
                description: 'Ultracode · gasta mais limite do Claude'
              },
              {
                value: 'gpt',
                label: 'GPT',
                icon: <span className="h-2 w-2 rounded-full bg-gpt" />,
                description: 'Modelos das contas Codex · poupa o Claude'
              }
            ]}
          />

          {mode === 'gpt' && (
            <>
              <div>
                <div className="mb-1.5 text-[12px] font-medium text-muted">Modelos liberados</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {shown.map((m) => {
                    const on = value.gptModels.includes(m.id)
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => toggleModel(m.id)}
                        title={m.desc || undefined}
                        className={`rounded-md border px-2 py-1 text-left transition ${on ? 'border-gpt bg-gpt/10' : 'border-line hover:bg-panel2'}`}
                      >
                        <div className="flex items-center gap-1.5 text-[12.5px]">
                          <span className={`flex h-3.5 w-3.5 items-center justify-center rounded border ${on ? 'border-gpt bg-gpt text-white' : 'border-faint'}`}>
                            {on && Icon.check(10)}
                          </span>
                          <span className="truncate">{m.name}</span>
                        </div>
                      </button>
                    )
                  })}
                </div>
                {known.length > shown.length && <ShowMore count={known.length - shown.length} onClick={() => setAll(true)} />}
                {!value.gptModels.length && <div className="mt-1 text-[12px] text-warn">Marque pelo menos um modelo.</div>}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] text-muted">
                <span className="flex items-center gap-2">
                  Conta
                  <OptionPicker
                    value={activeIdFor(accounts, value.gptAccountId) ?? ''}
                    options={accountOptions(accounts, true)}
                    onChange={(v) => onChange({ ...value, gptAccountId: v || null })}
                    placement={popup}
                  />
                </span>
                <span className="flex items-center gap-2">
                  Raciocínio
                  <OptionPicker
                    value={value.gptEffort ?? ''}
                    options={effortOptions(efforts)}
                    onChange={(v) => onChange({ ...value, gptEffort: v || null })}
                    placement={popup}
                    width="w-56"
                  />
                </span>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
