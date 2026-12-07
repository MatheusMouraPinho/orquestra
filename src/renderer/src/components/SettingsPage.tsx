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

  const [unrealRoots, setUnrealRoots] = useState<string[]>([])
  useEffect(() => {
    void window.api.getUnrealWritableRoots().then(setUnrealRoots)
  }, [])
  const [rootsText, setRootsText] = useState((settings.extraWritableRoots ?? []).join('\n'))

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
            <div className="pt-3 text-[12.5px] text-muted">Abrem com a última escolha que você fez (pasta, modelo, subagentes…). Dá para mudar aqui ou na hora.</div>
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
            <SettingRow title="Troca automática de conta" description="Quando uma conta bate o limite, continua na próxima pela ordem da tela Contas.">
              <Toggle checked={draft.autoFallback} color="gpt" onChange={(v) => set('autoFallback', v)} />
            </SettingRow>
            <div className="py-3">
              <div className="mb-0.5 text-[13.5px]">Isolamento dos comandos no Windows</div>
              <div className="mb-2 text-[12px] text-muted">Vale a partir da próxima tarefa de cada conta.</div>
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
                    description: 'Funciona sem administrador.'
                  },
                  {
                    value: 'elevated',
                    label: 'Reforçado',
                    icon: Icon.shield(13),
                    description: 'Isolamento mais forte; exige configurar uma vez como administrador.'
                  }
                ]}
              />
            </div>
            <SettingRow
              title="Subagentes de edição sem sandbox"
              description={
                <>
                  Os subagentes GPT que editam rodam com acesso total ao PC. Cada comando fica ~0,4 s mais rápido e o build da Unreal
                  funciona (dentro do sandbox o UnrealBuildTool não consegue compilar). Em troca, o agente pode alterar qualquer arquivo,
                  não só os do projeto.
                </>
              }
            >
              <Toggle checked={draft.gptEditFullAccess} color="gpt" onChange={(v) => set('gptEditFullAccess', v)} />
            </SettingRow>
            <SettingRow
              title="Trocar de modelo quando faltar capacidade"
              description="Se o modelo que o Claude escolheu ficar sem capacidade na OpenAI, o subagente continua no outro modelo liberado. Desligado: fica no mesmo modelo e passa para outra conta (a falta de capacidade costuma ser da conta); se todas estiverem cheias, tenta de novo em 1 min (depois 2, 4… até 5 min)."
            >
              <Toggle checked={draft.gptCapacitySwitch} color="gpt" onChange={(v) => set('gptCapacitySwitch', v)} />
            </SettingRow>
            <SettingRow
              title="Pastas da Unreal no sandbox"
              description="Com sandbox, deixa os agentes GPT gravarem nas pastas de cache e log da Unreal (UnrealBuildTool, UBA, DDC), para o dotnet.exe não travar com janela de erro. Só vale em pastas com projeto da Unreal e só a engine do projeto (cada pasta liberada deixa os comandos mais lentos)."
            >
              <Toggle checked={draft.unrealWritableRoots} color="gpt" onChange={(v) => set('unrealWritableRoots', v)} />
            </SettingRow>
            {draft.unrealWritableRoots && unrealRoots.length > 0 && (
              <div className="-mt-1 pb-3 font-mono text-[11.5px] leading-relaxed text-muted">
                {unrealRoots.map((r) => (
                  <div key={r}>{r}</div>
                ))}
              </div>
            )}
            <div className="py-3">
              <div className="mb-0.5 text-[13.5px]">Outras pastas com permissão de escrita</div>
              <div className="mb-2 text-[12px] text-muted">
                Fora da pasta do projeto os agentes GPT só gravam no TEMP. Uma pasta por linha (ex.: uma pasta de rascunho ou de cache). Vale a partir da próxima tarefa.
              </div>
              <textarea
                className={`${input} min-h-[64px] resize-y`}
                spellCheck={false}
                placeholder={'D:\\DevCache\\scratch'}
                value={rootsText}
                onChange={(e) => setRootsText(e.target.value)}
                onBlur={() => {
                  const list = rootsText
                    .split(/\r?\n/)
                    .map((l) => l.trim())
                    .filter(Boolean)
                  if (JSON.stringify(list) !== JSON.stringify(settings.extraWritableRoots ?? [])) set('extraWritableRoots', list)
                }}
              />
            </div>
          </Section>

          <Section
            title="Claude Code e Codex"
            description="Não vêm dentro do app: usa a versão mais nova instalada no PC."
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
              <SettingRow title="Dados do app" description="Conversas, logins das contas Codex, cache e o que o app baixar.">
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
                <div className="mt-1 text-[11.5px] text-faint">
                  Vazio = automático (o mais novo do PC).
                </div>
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
                <div className="mt-1 text-[11.5px] text-faint">Vazio = automático (o mais novo do PC). Usa o seu login do Claude Code.</div>
              </div>
            </div>
          </details>
        </div>
      </div>
    </div>
  )
}
