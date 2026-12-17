import { memo, useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { BgTask, ClaudePermissionMode, CodexSandbox, ConversationMeta, SubagentConfig } from '@shared/types'
import { activeIdFor } from '@shared/names'
import { useStore } from '../store'
import { ItemList } from './ItemView'
import { Badge, Button, OptionPicker, Spinner } from './ui'
import SubagentPicker, { presetLabel } from './SubagentPicker'
import ClaudeModelMenu from './ClaudeModelMenu'
import { subagentMode } from '@shared/subagents'
import { accountOptions, codexEffortOptions, codexModelOptions, effectiveClaudeModel, MODELS_SHOWN, permissionOptions, SANDBOXES } from './options'
import ClaudeAuthBanner from './ClaudeAuthBanner'
import RuntimeBanner from './Runtime'
import { AttachmentStrip, useAttachments } from './Attachments'

/** "Contexto 52k / 400k" ao lado do Enviar. */
function ContextSize({ meta }: { meta: ConversationMeta }): React.JSX.Element | null {
  const c = meta.context
  if (!c) return null
  const k = (n: number): string => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}k`)
  const pct = c.window ? Math.round((c.used / c.window) * 100) : null
  const note = meta.provider === 'claude' ? 'Perto do fim o Claude compacta a conversa sozinho.' : ''
  return (
    <span
      className={`whitespace-nowrap text-[11.5px] ${pct != null && pct >= 80 ? 'text-warn' : 'text-faint'}`}
      title={`Contexto usado: ${c.used.toLocaleString('pt-BR')} tokens${c.window ? ` de ${c.window.toLocaleString('pt-BR')} (${pct}%)` : ''}. ${note}`}
    >
      Contexto {k(c.used)}
      {c.window ? ` / ${k(c.window)}` : ''}
    </span>
  )
}

function bgLabel(t: BgTask): string {
  if (t.type === 'local_workflow') return `Workflow${t.workflow ? ` ${t.workflow}` : ''}`
  if (t.type === 'local_agent') return 'Subagente'
  if (t.type === 'gpt_agent') return 'Subagente GPT'
  return 'Tarefa'
}

export default function ChatView(): React.JSX.Element {
  const current = useStore((s) => s.current)
  const meta = useStore((s) => s.conversations.find((c) => c.id === s.currentId))
  const isBusy = useStore((s) => !!s.currentId && !!s.busy[s.currentId])
  const bgRunning = useStore(useShallow((s) => {
    const tasks: BgTask[] = []
    for (const it of s.current?.items ?? []) {
      if (it.kind === 'tool' && !it.parentId && it.task?.status === 'running') tasks.push(it.task)
    }
    return tasks
  }))
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const dragging = useRef(false)

  const follow = (): void => {
    const el = scroller.current
    if (!el || !stick.current || dragging.current) return
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed && el.contains(selection.anchorNode)) return
    el.scrollTop = el.scrollHeight
  }

  // Não puxar a conversa enquanto o usuário arrasta o mouse ou copia texto.
  // Observar a altura real evita forçar layout a cada delta de um card fechado.
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    stick.current = true
    dragging.current = false
    let paused = false
    const release = (): void => {
      dragging.current = false
    }
    const selectionChanged = (): void => {
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed && el.contains(selection.anchorNode)) paused = true
      else if (paused) {
        paused = false
        requestAnimationFrame(follow)
      }
    }
    const ro = new ResizeObserver(follow)
    ro.observe(el)
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    document.addEventListener('selectionchange', selectionChanged)
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    window.addEventListener('blur', release)
    return () => {
      ro.disconnect()
      document.removeEventListener('selectionchange', selectionChanged)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
      window.removeEventListener('blur', release)
    }
  }, [current?.id])

  if (!current) return <div className="m-auto text-muted">Escolha ou crie uma conversa.</div>

  return (
    <div className="flex h-full min-h-0 flex-col">
      <Header meta={meta ?? current} />
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto"
        onPointerDown={(e) => { if (e.button === 0) dragging.current = true }}
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        }}
      >
        <div className="mx-auto max-w-3xl px-6 py-6">
          <RuntimeBanner kinds={current.provider === 'codex' ? ['codex'] : ['claude']} />
          {current.provider === 'claude' && <ClaudeAuthBanner />}
          {current.items.length === 0 && (
            <div className="mt-24 text-center text-muted">
              <div className="text-lg">{current.provider === 'claude' ? 'Claude' : 'GPT'} pronto.</div>
              <div className="mt-1 font-mono text-[12px] text-faint">{current.cwd}</div>
            </div>
          )}
          <ItemList key={current.id} items={current.items} />
          {isBusy && (
            <div className="my-3 flex items-center gap-2 text-[12.5px] text-muted">
              <Spinner className={current.provider === 'claude' ? 'text-claude' : 'text-gpt'} /> Trabalhando…
            </div>
          )}
          {!isBusy && bgRunning.length > 0 && (
            <div className="my-3 flex items-center gap-2 text-[12.5px] text-muted">
              <Spinner className="text-claude" />
              {bgRunning.length === 1 ? `${bgLabel(bgRunning[0])} rodando em segundo plano` : `${bgRunning.length} tarefas rodando em segundo plano`}
              <span className="text-faint">· o Claude responde quando terminar</span>
            </div>
          )}
        </div>
      </div>
      <Composer meta={meta ?? current} busy={isBusy} bgRunning={bgRunning} />
    </div>
  )
}

const Header = memo(function Header({ meta }: { meta: ConversationMeta }): React.JSX.Element {
  const accounts = useStore((s) => s.accounts)
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(meta.title)
  useEffect(() => setTitle(meta.title), [meta.title])
  const acc = accounts.find((a) => a.id === (meta.codexThreadAccountId ?? meta.accountId))

  return (
    <div className="flex items-center gap-3 border-b border-line px-5 py-2.5">
      {editing ? (
        <input
          autoFocus
          className="flex-1 rounded border border-line bg-panel2 px-2 py-0.5 text-[14px] outline-none"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => {
            setEditing(false)
            if (title.trim() && title !== meta.title) void window.api.renameConversation(meta.id, title.trim())
          }}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      ) : (
        <button className="min-w-0 flex-1 truncate text-left text-[14px] font-medium" onDoubleClick={() => setEditing(true)} title="Clique duas vezes para renomear">
          {meta.title}
        </button>
      )}
      {meta.provider === 'claude' ? <Badge color="claude">Claude</Badge> : <Badge color="gpt">GPT{acc ? ` · ${acc.label}` : ''}</Badge>}
      <span className="max-w-[40%] truncate font-mono text-[11.5px] text-faint" title={meta.cwd}>
        {meta.cwd}
      </span>
    </div>
  )
})

const Composer = memo(function Composer({ meta, busy, bgRunning }: { meta: ConversationMeta; busy: boolean; bgRunning: BgTask[] }): React.JSX.Element {
  const bgTaskIds = bgRunning.map((t) => t.id)
  const settings = useStore((s) => s.settings)
  const accounts = useStore((s) => s.accounts)
  const codexModels = useStore((s) => s.codexModels)
  const claudeUsage = useStore((s) => s.claudeUsage)
  const claudeModels = claudeUsage?.models ?? []
  const shownModel = effectiveClaudeModel(meta.model, claudeUsage?.recommendedModel ?? null, claudeModels)
  const modelInfo = claudeModels.find((m) => m.value === shownModel)
  const [text, setText] = useState('')
  const [showSub, setShowSub] = useState(false)
  const ta = useRef<HTMLTextAreaElement>(null)
  const att = useAttachments()

  useEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 260) + 'px'
  }, [text])

  useEffect(() => ta.current?.focus(), [meta.id])

  const rememberChat = useStore((s) => s.rememberChat)
  const update = (patch: Partial<ConversationMeta>): void => {
    void window.api.updateConversation(meta.id, patch)
    // a próxima conversa nova abre com o que foi escolhido por último
    const pick = <K extends keyof ConversationMeta>(keys: K[]): Partial<ConversationMeta> =>
      Object.fromEntries(keys.filter((k) => k in patch).map((k) => [k, patch[k]]))
    if (meta.provider === 'claude') {
      void rememberChat({ provider: 'claude', claude: pick(['model', 'effort', 'permissionMode']) as any, subagents: patch.subagents })
    } else {
      void rememberChat({ provider: 'codex', codex: pick(['accountId', 'model', 'effort', 'sandbox']) as any })
    }
  }

  const send = (): void => {
    const t = text.trim()
    if (!t && !att.items.length) return
    // com a resposta em andamento a mensagem entra na próxima pausa (não precisa esperar nem Parar)
    const images = att.items.map((a) => a.dataUrl)
    setText('')
    att.clear()
    void window.api.send(meta.id, t, images.length ? images : undefined)
  }

  const gptInfo = codexModels.find((m) => m.id === meta.model)
  const sub: SubagentConfig = meta.subagents ?? settings!.defaultSubagents

  return (
    <div className="border-t border-line bg-bg px-6 pb-4 pt-3">
      <div className="mx-auto max-w-3xl">
        <div className="rounded-2xl border border-line bg-panel focus-within:border-faint" onDragOver={att.onDragOver} onDrop={att.onDrop}>
          <AttachmentStrip items={att.items} error={att.error} remove={att.remove} />
          <textarea
            ref={ta}
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={att.onPaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                send()
              }
            }}
            placeholder={
              busy
                ? 'Mais instruções? Entram na próxima pausa, sem parar o trabalho'
                : 'Mensagem (Enter envia, Shift+Enter quebra linha, Ctrl+V cola print)'
            }
            className="block max-h-64 w-full resize-none bg-transparent px-4 pb-1 pt-3 text-[14px] outline-none placeholder:text-faint"
          />
          <div className="flex flex-wrap items-center gap-2 px-3 pb-2 pt-1">
            {att.pickButton}
            {meta.provider === 'claude' ? (
              <>
                <ClaudeModelMenu
                  models={claudeModels}
                  recommended={claudeUsage?.recommendedModel ?? null}
                  model={shownModel}
                  effort={meta.effort ?? null}
                  onChange={(p) => update(p)}
                  placement="up"
                />
                <OptionPicker
                  value={meta.permissionMode ?? 'default'}
                  options={permissionOptions(modelInfo)}
                  onChange={(v: ClaudePermissionMode) => update({ permissionMode: v })}
                  title="Permissões"
                  placement="up"
                />
                <div className="relative">
                  <button
                    className={`rounded-md border px-2 py-1 text-[12.5px] ${{ off: 'border-line text-muted hover:text-fg', claude: 'border-claude/50 text-claude', gpt: 'border-gpt/50 text-gpt' }[subagentMode(sub)]}`}
                    onClick={() => setShowSub(!showSub)}
                    title="Subagentes"
                  >
                    {presetLabel(sub)}
                  </button>
                  {showSub && (
                    <div className="absolute bottom-9 left-0 z-20 w-[420px] rounded-xl border border-line bg-panel p-4 shadow-2xl">
                      <div className="mb-3 flex items-center justify-between">
                        <span className="font-medium">Subagentes</span>
                        <button className="text-faint hover:text-fg" onClick={() => setShowSub(false)}>
                          ✕
                        </button>
                      </div>
                      <SubagentPicker value={sub} onChange={(v) => update({ subagents: v })} popup="up" />
                      {busy && <div className="mt-2 text-[11.5px] text-warn">A mudança vale a partir da próxima mensagem.</div>}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                <OptionPicker
                  value={activeIdFor(accounts, meta.accountId) ?? ''}
                  options={accountOptions(accounts)}
                  onChange={(v) => update({ accountId: v || null })}
                  title="Conta Codex"
                  placement="up"
                />
                <OptionPicker
                  value={meta.model ?? ''}
                  options={codexModelOptions(codexModels, meta.model)}
                  onChange={(v) => update({ model: v || null })}
                  title="Modelo"
                  placement="up"
                  label={meta.model ? undefined : 'Modelo'}
                  visibleCount={MODELS_SHOWN}
                />
                <OptionPicker
                  value={meta.effort ?? gptInfo?.defaultEffort ?? ''}
                  options={codexEffortOptions(gptInfo, codexModels)}
                  onChange={(v) => update({ effort: v === gptInfo?.defaultEffort ? null : v })}
                  title="Raciocínio"
                  placement="up"
                  width="w-56"
                />
                <OptionPicker
                  value={meta.sandbox ?? 'workspace-write'}
                  options={SANDBOXES}
                  onChange={(v: CodexSandbox) => update({ sandbox: v })}
                  title="Permissões"
                  placement="up"
                />
              </>
            )}
            <div className="flex-1" />
            <ContextSize meta={meta} />
            {(busy || bgTaskIds.length > 0) && (
              <Button
                variant="danger"
                title={busy ? 'Para a resposta e os subagentes' : bgTaskIds.length === 1 ? 'Para o subagente em segundo plano' : `Para os ${bgTaskIds.length} subagentes em segundo plano`}
                onClick={() => {
                  // chat respondendo: para a resposta (e os subagentes junto); só segundo plano: para cada tarefa
                  if (busy) void window.api.stop(meta.id)
                  for (const id of bgTaskIds) void window.api.stopTask(meta.id, id)
                }}
              >
                ■ Parar{!busy && bgTaskIds.length > 0 ? ` (${bgTaskIds.length})` : ''}
              </Button>
            )}
            <Button variant="primary" onClick={send} disabled={!text.trim() && !att.items.length}>
              Enviar
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
})
