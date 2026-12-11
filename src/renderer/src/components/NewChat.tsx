import { useState } from 'react'
import type { ClaudePermissionMode, CodexSandbox, Provider, SubagentConfig } from '@shared/types'
import { visibleAccounts } from '@shared/names'
import { subagentMode } from '@shared/subagents'
import { FIRST_CHAT, useStore } from '../store'
import { Button, Field, OptionPicker } from './ui'
import SubagentPicker from './SubagentPicker'
import ClaudeModelMenu from './ClaudeModelMenu'
import ClaudeAuthBanner from './ClaudeAuthBanner'
import RuntimeBanner from './Runtime'
import { accountOptions, codexEffortOptions, codexModelOptions, effectiveClaudeModel, MODELS_SHOWN, permissionOptions, SANDBOXES } from './options'

export default function NewChat(): React.JSX.Element {
  const { settings, accounts, codexModels, claudeUsage, open, refreshList, setView, rememberChat } = useStore()
  const claudeModels = claudeUsage?.models ?? []
  const recommended = claudeUsage?.recommendedModel ?? null
  // abre com a última escolha (separada para Claude e GPT); dá para mudar tudo aqui
  const last = settings!.lastChat ?? FIRST_CHAT
  const [provider, setProvider] = useState<Provider>(last.provider)
  const [cwd, setCwd] = useState(settings!.defaultCwd)
  const [claudeModel, setClaudeModel] = useState<string | null>(last.claude.model) // null = o recomendado
  const shownModel = effectiveClaudeModel(claudeModel, recommended, claudeModels)
  const modelInfo = claudeModels.find((m) => m.value === shownModel)
  const [claudeEffort, setClaudeEffort] = useState<string | null>(last.claude.effort) // null = o recomendado
  // modelo sem Auto mode cai em Ask permissions
  const [modeRaw, setMode] = useState<ClaudePermissionMode>(last.claude.permissionMode)
  const mode: ClaudePermissionMode = modeRaw === 'auto' && modelInfo && !modelInfo.supportsAutoMode ? 'default' : modeRaw
  const [subagents, setSubagents] = useState<SubagentConfig>(settings!.defaultSubagents)
  // a conta/modelo guardados só valem se ainda existem; senão a primeira conta logada / o modelo recomendado
  const [accountRaw, setAccountId] = useState<string | null>(last.codex.accountId)
  const logged = visibleAccounts(accounts).filter((a) => a.loggedIn)
  const accountId = (accountRaw && logged.some((a) => a.id === accountRaw) ? accountRaw : logged[0]?.id) ?? ''
  const [gptRaw, setGptModel] = useState<string | null>(last.codex.model)
  const gptModel = (gptRaw && codexModels.some((m) => m.id === gptRaw) ? gptRaw : null) ?? codexModels.find((m) => m.isDefault)?.id ?? codexModels[0]?.id ?? ''
  const gptInfo = codexModels.find((m) => m.id === gptModel)
  const [effortRaw, setEffort] = useState<string | null>(last.codex.effort) // null = o recomendado do modelo
  const effort = effortRaw && gptInfo && !gptInfo.efforts.includes(effortRaw) ? null : effortRaw
  const [sandbox, setSandbox] = useState<CodexSandbox>(last.codex.sandbox)
  const [busy, setBusy] = useState(false)

  const pick = async (): Promise<void> => {
    const p = await window.api.pickFolder(cwd)
    if (p) setCwd(p)
  }

  const start = async (): Promise<void> => {
    setBusy(true)
    try {
      const meta = await window.api.createConversation(
        provider === 'claude'
          ? {
              provider,
              cwd,
              model: claudeModel ?? recommended ?? null,
              effort: claudeEffort,
              permissionMode: mode,
              subagents
            }
          : {
              provider,
              cwd,
              model: gptModel || null,
              accountId: accountId || null,
              sandbox,
              effort
            }
      )
      void rememberChat(
        provider === 'claude'
          ? { provider, cwd, claude: { model: claudeModel, effort: claudeEffort, permissionMode: modeRaw }, subagents }
          : { provider, cwd, codex: { accountId: accountId || null, model: gptModel || null, effort, sandbox } }
      )
      await refreshList()
      await open(meta.id)
    } finally {
      setBusy(false)
    }
  }

  const card = (p: Provider, title: string, sub: string): React.JSX.Element => (
    <button
      type="button"
      onClick={() => setProvider(p)}
      className={`flex-1 rounded-xl border p-4 text-left transition ${
        provider === p ? (p === 'claude' ? 'border-claude bg-claude/10' : 'border-gpt bg-gpt/10') : 'border-line hover:bg-panel'
      }`}
    >
      <div className="flex items-center gap-2 font-medium">
        <span className={`h-2.5 w-2.5 rounded-full ${p === 'claude' ? 'bg-claude' : 'bg-gpt'}`} />
        {title}
      </div>
      <div className="mt-1 text-[12.5px] text-muted">{sub}</div>
    </button>
  )

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-2xl px-6 py-10">
        <h1 className="mb-6 text-xl font-semibold">Nova conversa</h1>
        <RuntimeBanner kinds={provider === 'codex' ? ['codex'] : subagentMode(subagents) === 'gpt' ? ['claude', 'codex'] : ['claude']} />
        {provider === 'claude' && <ClaudeAuthBanner />}
        <div className="mb-6 flex gap-3">
          {card('claude', 'Claude', 'Sua assinatura Claude (Claude Code). Pode usar subagentes Claude ou GPT.')}
          {card('codex', 'GPT (Codex)', 'Uma das suas contas Codex, com fallback entre contas.')}
        </div>

        <div className="space-y-5">
          <Field label="Pasta do projeto" hint="O agente lê, edita e roda comandos nesta pasta.">
            <div className="flex gap-2">
              <input
                className="flex-1 rounded-md border border-line bg-panel2 px-2 py-1.5 font-mono text-[12.5px] outline-none"
                value={cwd}
                onChange={(e) => setCwd(e.target.value)}
              />
              <Button onClick={() => void pick()}>Escolher…</Button>
            </div>
          </Field>

          {provider === 'claude' ? (
            <>
              <div className="flex flex-wrap gap-4">
                <Field label="Modelo">
                  <ClaudeModelMenu
                    models={claudeModels}
                    recommended={recommended}
                    model={shownModel}
                    effort={claudeEffort}
                    onChange={(p) => {
                      if (p.model !== undefined) setClaudeModel(p.model)
                      if (p.effort !== undefined) setClaudeEffort(p.effort)
                    }}
                  />
                </Field>
                <Field label="Permissões">
                  <OptionPicker value={mode} options={permissionOptions(modelInfo)} onChange={setMode} />
                </Field>
              </div>
              <div className="rounded-xl border border-line bg-panel p-4">
                <SubagentPicker value={subagents} onChange={setSubagents} />
              </div>
            </>
          ) : (
            <>
              {!accounts.length && (
                <div className="rounded-md border border-warn/40 bg-warn/10 p-3 text-[13px] text-warn">
                  Nenhuma conta Codex ainda.{' '}
                  <button className="underline" onClick={() => setView('accounts')}>
                    Adicionar conta
                  </button>
                </div>
              )}
              <div className="flex flex-wrap gap-4">
                <Field label="Conta">
                  <OptionPicker value={accountId} options={accountOptions(accounts)} onChange={setAccountId} />
                </Field>
                <Field label="Modelo">
                  <OptionPicker
                  value={gptModel}
                  options={codexModelOptions(codexModels, gptModel)}
                  onChange={setGptModel}
                  label={gptModel ? undefined : 'Carregando…'}
                  visibleCount={MODELS_SHOWN}
                />
                </Field>
                <Field label="Raciocínio">
                  <OptionPicker
                  value={effort ?? gptInfo?.defaultEffort ?? ''}
                  options={codexEffortOptions(gptInfo, codexModels)}
                  onChange={(v) => setEffort(v === gptInfo?.defaultEffort ? null : v)}
                  width="w-56"
                />
                </Field>
                <Field label="Permissões">
                  <OptionPicker value={sandbox} options={SANDBOXES} onChange={setSandbox} />
                </Field>
              </div>
            </>
          )}

          <div className="pt-2">
            <Button
              variant="primary"
              disabled={
                busy ||
                !cwd ||
                (provider === 'codex' && !accounts.length) ||
                (provider === 'codex' && !gptModel) ||
                (provider === 'claude' && subagentMode(subagents) === 'gpt' && !subagents.gptModels.length)
              }
              onClick={() => void start()}
            >
              Começar conversa
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
