import { useEffect, useState } from 'react'
import type { AppSettings, StatusInfo } from '@shared/types'
import { useStore } from '../store'
import { Button, ChoiceCards, Icon, Section, SettingRow, Spinner, Toggle } from './ui'
import { DownloadProgress, RUNTIME_NAME, SOURCE_LABEL } from './Runtime'
import SubagentPicker from './SubagentPicker'
import ClaudeAuthBanner from './ClaudeAuthBanner'

function StatusDot({ ok }: { ok: boolean }): React.JSX.Element {
  return <span className={`inline-block h-2 w-2 rounded-full ${ok ? 'bg-gpt' : 'bg-danger'}`} />
}

export default function SettingsPage(): React.JSX.Element {
  const settings = useStore((s) => s.settings)!
  const [draft, setDraft] = useState<AppSettings>(settings)
  const [status, setStatus] = useState<StatusInfo | null>(null)
  const [saved, setSaved] = useState(false)

  const runtime = useStore((s) => s.runtime)
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    void window.api.getStatus().then(setStatus)
  }, [runtime?.claude.path])

  const check = async (): Promise<void> => {
    setChecking(true)
    await window.api.checkRuntime().catch(() => undefined)
    setChecking(false)
  }

  /** Cada mudança já é salva (campos de texto salvam ao sair do campo). */
  const save = async (patch: Partial<AppSettings>): Promise<void> => {
    const next = await window.api.setSettings(patch)
    useStore.setState({ settings: next })
    setSaved(true)
    setTimeout(() => setSaved(false), 1200)
  }
  const set = <K extends keyof AppSettings>(k: K, v: AppSettings[K], persist = true): void => {
    setDraft((d) => ({ ...d, [k]: v }))
    if (persist) void save({ [k]: v } as Partial<AppSettings>)
  }
  const saveText = <K extends 'defaultCwd' | 'codexPath' | 'claudePath'>(k: K): void => {
    if (draft[k] !== settings[k]) void save({ [k]: draft[k] } as Partial<AppSettings>)
  }

  const input = 'w-full rounded-md border border-line bg-panel2 px-2 py-1.5 font-mono text-[12.5px] outline-none focus:border-faint'

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-2xl px-6 py-8">
        <div className="mb-6 flex items-center">
          <h1 className="text-xl font-semibold">Configurações</h1>
          <span className={`ml-auto flex items-center gap-1 text-[12px] text-gpt transition-opacity ${saved ? 'opacity-100' : 'opacity-0'}`}>
            {Icon.check(13)} Salvo
          </span>
        </div>
        <ClaudeAuthBanner />

        <div className="space-y-5">
          <Section title="Novas conversas">
            <div className="pt-3 text-[12.5px] text-muted">Começam com a última escolha (pasta, modelo, subagentes).</div>
            <div className="py-3">
              <div className="mb-1.5 text-[13.5px]">Pasta</div>
              <div className="flex gap-2">
                <input
                  className={input}
                  value={draft.defaultCwd}
                  onChange={(e) => set('defaultCwd', e.target.value, false)}
                  onBlur={() => saveText('defaultCwd')}
                />
                <Button
                  onClick={async () => {
                    const p = await window.api.pickFolder(draft.defaultCwd)
                    if (p) set('defaultCwd', p)
                  }}
                >
                  {Icon.folder(13)} Escolher…
                </Button>
              </div>
            </div>
            <div className="py-3">
              <SubagentPicker value={draft.defaultSubagents} onChange={(v) => set('defaultSubagents', v)} />
            </div>
          </Section>

          <Section title="Contas Codex">
            <SettingRow title="Troca automática de conta" description="No limite, continua na próxima conta da tela Contas.">
              <Toggle checked={draft.autoFallback} color="gpt" onChange={(v) => set('autoFallback', v)} />
            </SettingRow>
            <div className="py-3">
              <div className="mb-0.5 text-[13.5px]">Sandbox do Windows</div>
              <div className="mb-2 text-[12px] text-muted">Para subagentes de leitura e conversas Codex no modo Auto.</div>
              <ChoiceCards
                accent="gpt"
                value={draft.windowsSandbox}
                onChange={(v) => set('windowsSandbox', v)}
                options={[
                  {
                    value: 'unelevated',
                    label: 'Normal',
                    tag: 'recomendado',
                    icon: Icon.shield(13),
                    description: 'Sem administrador.'
                  },
                  {
                    value: 'elevated',
                    label: 'Reforçado',
                    icon: Icon.shield(13),
                    description: 'Mais forte; pede administrador uma vez.'
                  }
                ]}
              />
            </div>
            <SettingRow title="Modo Rápido (Fast)" description="O “Rápido” do Codex oficial: 1,5–2x mais rápido, gasta mais do limite.">
              <Toggle checked={draft.gptPriority} color="gpt" onChange={(v) => set('gptPriority', v)} />
            </SettingRow>
            <SettingRow
              title="Trocar de conta sem capacidade"
              description="Tenta de novo na mesma conta a cada 1 min; na 5ª vez sem capacidade, continua na próxima conta com o que já foi feito. Não vale com conta fixa. Com 30 vezes no total, o subagente para."
            >
              <Toggle checked={draft.gptCapacityAccountSwitch} color="gpt" onChange={(v) => set('gptCapacityAccountSwitch', v)} />
            </SettingRow>
            <SettingRow
              title="Trocar de modelo sem capacidade"
              description="Continua no outro modelo liberado. Desligado: tenta o mesmo de novo a cada 1 min."
            >
              <Toggle checked={draft.gptCapacitySwitch} color="gpt" onChange={(v) => set('gptCapacitySwitch', v)} />
            </SettingRow>
          </Section>

          <Section
            title="Claude Code e Codex"
            description="Usa a versão mais nova instalada no PC."
            right={
              <Button variant="ghost" disabled={checking} onClick={() => void check()}>
                {checking && <Spinner />} Procurar de novo
              </Button>
            }
          >
            {(['claude', 'codex'] as const).map((k) => {
              const info = runtime?.[k]
              const ok = !!info?.path && (k === 'codex' || !!status?.claudeLoggedIn)
              return (
                <SettingRow
                  key={k}
                  title={
                    <span className="flex items-center gap-2">
                      <StatusDot ok={ok} /> {RUNTIME_NAME[k]}
                    </span>
                  }
                  description={info?.path ? <span className="break-all font-mono text-[11px]">{info.path}</span> : undefined}
                >
                  <div className="flex flex-col items-end gap-1.5 text-right">
                    <span className="text-[12.5px] text-muted">
                      {!runtime?.checked
                        ? 'procurando…'
                        : info?.path
                          ? `${info.version ?? '?'} · ${SOURCE_LABEL[info.source ?? 'pc']}`
                          : 'não encontrado'}
                      {k === 'claude' && info?.path && status ? ` · ${status.claudeLoggedIn ? 'logado' : 'sem login'}` : ''}
                    </span>
                    {info?.download ? (
                      <DownloadProgress info={info} />
                    ) : (
                      info &&
                      runtime?.checked && (
                        <div className="flex gap-1.5">
                          {!info.path && (
                            <Button variant="primary" onClick={() => void window.api.downloadRuntime(k)}>
                              Baixar
                            </Button>
                          )}
                        </div>
                      )
                    )}
                    {info?.error && <span className="max-w-xs text-[12px] text-danger">Download falhou: {info.error}</span>}
                  </div>
                </SettingRow>
              )
            })}
            {status && (
              <SettingRow title="Dados do app" description="Conversas, logins e downloads.">
                <span className="font-mono text-[12px] text-muted">{status.dataDir}</span>
              </SettingRow>
            )}
            {status && (
              <SettingRow title="Versão do Orquestra">
                <span className="font-mono text-[12px] text-muted">{status.appVersion}</span>
              </SettingRow>
            )}
          </Section>

          <details className="group rounded-xl border border-line bg-panel">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-[13.5px] font-medium">
              <span className="transition group-open:rotate-180">{Icon.chevron(14)}</span>
              Avançado
            </summary>
            <div className="space-y-4 border-t border-line px-4 py-3">
              <div>
                <div className="mb-1 text-[13px]">Caminho do codex.exe</div>
                <input
                  className={input}
                  value={draft.codexPath}
                  placeholder="automático"
                  onChange={(e) => set('codexPath', e.target.value, false)}
                  onBlur={() => saveText('codexPath')}
                />
                <div className="mt-1 text-[11.5px] text-faint">Vazio = automático.</div>
              </div>
              <div>
                <div className="mb-1 text-[13px]">Caminho do claude.exe</div>
                <input
                  className={input}
                  value={draft.claudePath}
                  placeholder="automático"
                  onChange={(e) => set('claudePath', e.target.value, false)}
                  onBlur={() => saveText('claudePath')}
                />
                <div className="mt-1 text-[11.5px] text-faint">Vazio = automático. Usa o seu login do Claude Code.</div>
              </div>
            </div>
          </details>
        </div>
      </div>
    </div>
  )
}
