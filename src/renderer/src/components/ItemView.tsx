import { memo, useEffect, useState } from 'react'
import type { BgTask, Item } from '@shared/types'
import { isClaudeSubagentTool, toolLabel } from '@shared/tools'
import Markdown from './Markdown'
import { Badge, Spinner, fmtTokens } from './ui'
import { effortName } from './options'
import { useStore } from '../store'
import { RuntimeFix } from './Runtime'

type ToolItem = Extract<Item, { kind: 'tool' }>

function DiffView({ diff }: { diff: string }): React.JSX.Element {
  return (
    <pre className="max-h-96 overflow-auto rounded-md bg-[#161615] p-2 font-mono text-[12px] leading-[1.45]">
      {diff.split('\n').map((l, i) => (
        <div
          key={i}
          className={
            l.startsWith('+') && !l.startsWith('+++')
              ? 'bg-gpt/10 text-[#7ee2b8]'
              : l.startsWith('-') && !l.startsWith('---')
                ? 'bg-danger/10 text-[#f29a94]'
                : l.startsWith('@@')
                  ? 'text-[#8cb4ff]'
                  : 'text-muted'
          }
        >
          {l || ' '}
        </div>
      ))}
    </pre>
  )
}

/** Diff simples a partir dos inputs de Edit/Write do Claude. */
function inputDiff(t: ToolItem): string | null {
  const i = (t.input ?? {}) as Record<string, any>
  if (t.name === 'Edit' && typeof i.old_string === 'string') {
    return [...i.old_string.split('\n').map((l: string) => '-' + l), ...String(i.new_string ?? '').split('\n').map((l: string) => '+' + l)].join('\n')
  }
  if (t.name === 'MultiEdit' && Array.isArray(i.edits)) {
    return i.edits
      .map((e: any) => [...String(e.old_string).split('\n').map((l) => '-' + l), ...String(e.new_string).split('\n').map((l) => '+' + l)].join('\n'))
      .join('\n@@\n')
  }
  if (t.name === 'Write' && typeof i.content === 'string') {
    const lines = i.content.split('\n')
    return lines.slice(0, 200).map((l: string) => '+' + l).join('\n') + (lines.length > 200 ? `\n… (+${lines.length - 200} linhas)` : '')
  }
  return null
}

/** "1m 05s" */
function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(s / 60)
  return m ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`
}

/** Relógio que anda enquanto a tarefa roda. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active])
  return now
}

const TASK_STATUS: Record<BgTask['status'], string> = {
  running: 'Rodando em segundo plano',
  completed: 'Terminou',
  failed: 'Falhou',
  stopped: 'Parado'
}

/** Status do card: a tarefa em segundo plano manda enquanto existir. */
function cardStatus(t: ToolItem): ToolItem['status'] {
  const s = t.task?.status
  if (s === 'running') return 'running'
  if (s === 'failed') return 'error'
  if (s === 'stopped') return 'denied'
  return t.status
}

/** "14 ações · 182.0k tokens · 2m 17s" */
function taskStats(task: BgTask, now: number, tokens = true): string {
  const running = task.status === 'running'
  const elapsed = (task.endedAt ?? (running ? now : task.startedAt)) - task.startedAt
  return [
    task.toolUses != null ? plural(task.toolUses, 'ação', 'ações') : null,
    tokens && task.tokens != null ? `${fmtTokens(task.tokens)} tokens` : null,
    fmtElapsed(task.durationMs && !running ? task.durationMs : elapsed)
  ]
    .filter(Boolean)
    .join(' · ')
}

function TaskPanel({ task }: { task: BgTask }): React.JSX.Element {
  const convId = useStore((s) => s.currentId)
  const [stopping, setStopping] = useState(false)
  const running = task.status === 'running'
  const now = useNow(running)
  return (
    <div className="rounded-md border border-line bg-panel2 px-2.5 py-2 text-[12.5px]">
      <div className="flex items-center gap-2">
        {running && <Spinner className="text-claude" />}
        <span className={task.status === 'failed' ? 'text-danger' : task.status === 'stopped' ? 'text-warn' : running ? 'text-fg' : 'text-gpt'}>
          {TASK_STATUS[task.status]}
        </span>
        <span className="min-w-0 flex-1 truncate text-faint">{taskStats(task, now)}</span>
        {running && convId && (
          <button
            className="rounded border border-line px-2 py-0.5 text-[11.5px] text-muted hover:border-danger/50 hover:text-danger disabled:opacity-50"
            disabled={stopping}
            onClick={(e) => {
              e.stopPropagation()
              setStopping(true)
              void window.api.stopTask(convId, task.id).finally(() => setStopping(false))
            }}
          >
            {stopping ? 'Parando…' : 'Parar'}
          </button>
        )}
      </div>
      {running && task.progress && <div className="mt-1 truncate text-muted">{task.progress}</div>}
      {!running && task.summary && (
        <div className="mt-1.5 text-[13px]">
          <Markdown text={task.summary} />
        </div>
      )}
      {running && <div className="mt-1 text-[11.5px] text-faint">O Claude responde sozinho quando terminar. Dá para continuar conversando.</div>}
    </div>
  )
}

function StatusIcon({ status, dim }: { status: ToolItem['status']; dim?: boolean }): React.JSX.Element {
  if (status === 'running') return <Spinner className="text-muted" />
  if (status === 'done') return <span className={dim ? 'text-gpt/60' : 'text-gpt'}>✓</span>
  if (status === 'denied') return <span className="text-warn">⊘</span>
  return <span className="text-danger">✗</span>
}

/** Tempo da ferramenta/subagente: o da tarefa em segundo plano, se houver; senão início → fim. */
function elapsedOf(t: ToolItem, running: boolean, now: number): number | null {
  if (t.task) {
    const end = t.task.endedAt ?? (t.task.status === 'running' ? now : null)
    return end != null ? end - t.task.startedAt : t.task.durationMs ?? null
  }
  if (!t.startedAt) return null
  const end = t.endedAt ?? (running ? now : null)
  return end != null ? end - t.startedAt : null
}

function SubagentBadge({ t }: { t: ToolItem }): React.JSX.Element | null {
  const s = t.subagent
  if (!s) return null
  if (s.provider === 'claude') return <Badge color="claude">Claude{s.model ? ` · ${s.model}` : ''}</Badge>
  return (
    <Badge color="gpt">
      {s.model ? s.model.replace(/^gpt-/, '') : 'GPT'}
      {s.effort ? ` · ${effortName(s.effort)}` : ''}
      {s.accountLabel ? ` · ${s.accountLabel}` : ''}
    </Badge>
  )
}

/** Ferramenta que vira card (subagente, workflow) em vez de uma linha discreta. */
function isAgentTool(t: ToolItem, kids: Item[]): boolean {
  // o subagente GPT vira card desde o início (antes de saber o modelo/conta)
  return !!t.subagent || kids.length > 0 || t.name === 'Workflow' || /^mcp__gpt__gpt_agent/.test(t.name) || isClaudeSubagentTool(t.name)
}

const ToolCard = memo(function ToolCard({ t, kids }: { t: ToolItem; kids: Item[] }): React.JSX.Element {
  const isWorkflow = t.name === 'Workflow'
  const isAgent = isAgentTool(t, kids)
  const status = cardStatus(t)
  // tudo começa minimizado: o card abre só quando o usuário clica
  const [open, setOpen] = useState(false)
  const expanded = open
  const now = useNow(status === 'running' && (isAgent || !!t.task))
  const elapsed = elapsedOf(t, status === 'running', now)
  const diff = expanded ? t.diff || inputDiff(t) : null
  const isCmd = t.name === 'Bash' || t.name === 'PowerShell' || t.name === 'Comando'
  const showInput = !diff && !isCmd && t.input !== undefined && !isAgent
  const script = isWorkflow ? (t.input as any)?.script : undefined
  const bgRunning = t.task?.status === 'running'

  // Ferramenta comum (comando, leitura, edição): uma linha discreta, sem moldura
  if (!isAgent) {
    return (
      <div className="my-px">
        <button
          className="group flex w-full items-center gap-2 rounded px-1.5 py-0.5 text-left text-[12px] text-faint hover:bg-panel hover:text-muted"
          onClick={() => setOpen(!expanded)}
        >
          <span className="flex w-3 shrink-0 justify-center text-[11px]">
            <StatusIcon status={status} dim />
          </span>
          <span className="shrink-0">{toolLabel(t.name)}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">{t.title}</span>
          {bgRunning && <span className="shrink-0 text-[11px] text-claude/80">segundo plano</span>}
          {elapsed != null && (bgRunning || elapsed >= 1000) && <span className="shrink-0 text-[11px] tabular-nums">{fmtElapsed(elapsed)}</span>}
          <span className="shrink-0 opacity-0 group-hover:opacity-100">{expanded ? '▾' : '▸'}</span>
        </button>
        {expanded && (
          <div className="mb-2 ml-5 mt-1 space-y-2">
            {t.task && <TaskPanel task={t.task} />}
            {isCmd && <pre className="overflow-x-auto rounded bg-[#161615] p-2 font-mono text-[12px] text-fg">$ {t.title}</pre>}
            {diff && <DiffView diff={diff} />}
            {showInput && (
              <pre className="max-h-60 overflow-auto rounded bg-[#161615] p-2 font-mono text-[12px] text-muted">{JSON.stringify(t.input, null, 2)}</pre>
            )}
            {t.output && !t.task && (
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded bg-[#161615] p-2 font-mono text-[12px] text-muted">{t.output}</pre>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className={`my-1 rounded-md border ${t.subagent?.provider === 'codex' ? 'border-gpt/30' : 'border-claude/30'} bg-panel`}>
      <button className="group flex w-full items-center gap-1.5 px-2.5 py-1 text-left text-[12px]" onClick={() => setOpen(!expanded)}>
        <span className="flex w-3 shrink-0 justify-center text-[11px]">
          <StatusIcon status={status} />
        </span>
        <span className="shrink-0 font-medium">{toolLabel(t.name)}</span>
        <span className="min-w-0 flex-1 truncate text-muted">{t.title}</span>
        <SubagentBadge t={t} />
        {bgRunning && <Badge color="claude">2º plano</Badge>}
        <span className="shrink-0 text-[11px] tabular-nums text-faint">
          {[kids.length > 0 ? plural(kids.filter((c) => c.kind === 'tool').length, 'ação', 'ações') : null, elapsed != null ? fmtElapsed(elapsed) : null].filter(Boolean).join(' · ')}
        </span>
        <span className="shrink-0 text-faint opacity-60 group-hover:opacity-100">{expanded ? '▾' : '▸'}</span>
      </button>
      {expanded && (
        <div className="space-y-2 border-t border-line px-3 py-2">
          {t.task && <TaskPanel task={t.task} />}
          {typeof script === 'string' && (
            <details className="text-[12px] text-muted">
              <summary className="cursor-pointer select-none">Roteiro do workflow</summary>
              <pre className="mt-1 max-h-80 overflow-auto rounded bg-[#161615] p-2 font-mono text-[11.5px]">{script}</pre>
            </details>
          )}
          {isAgent && typeof (t.input as any)?.prompt === 'string' && (
            <details className="text-[12px] text-muted">
              <summary className="cursor-pointer select-none">Tarefa enviada ao subagente</summary>
              <div className="mt-1 whitespace-pre-wrap rounded bg-panel2 p-2">{(t.input as any).prompt}</div>
            </details>
          )}
          {isAgent && kids.length > 0 && (
            <div className={`border-l-2 pl-3 ${t.subagent?.provider === 'codex' ? 'border-gpt/50' : 'border-claude/50'}`}>
              <ItemList items={kids} />
            </div>
          )}
          {isCmd && <pre className="overflow-x-auto rounded bg-[#161615] p-2 font-mono text-[12px] text-fg">$ {t.title}</pre>}
          {diff && <DiffView diff={diff} />}
          {showInput && (
            <pre className="max-h-60 overflow-auto rounded bg-[#161615] p-2 font-mono text-[12px] text-muted">{JSON.stringify(t.input, null, 2)}</pre>
          )}
          {t.output && !t.task && !(isAgent && kids.length > 0 && t.status === 'running') && (
            <div>
              {isAgent ? (
                <div className="rounded bg-panel2 p-2 text-[13px]">
                  <Markdown text={t.output} />
                </div>
              ) : (
                <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded bg-[#161615] p-2 font-mono text-[12px] text-muted">{t.output}</pre>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}, (a, b) => a.t === b.t && sameItems(a.kids, b.kids))

const Thinking = memo(function Thinking({ text }: { text: string }): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  if (!text.trim()) return null
  return (
    <div className="my-1 text-[12.5px] text-faint">
      <button className="hover:text-muted" onClick={() => setOpen(!open)}>
        {open ? '▾' : '▸'} Raciocínio
      </button>
      {open && <div className="mt-1 whitespace-pre-wrap border-l-2 border-line pl-3 italic">{text}</div>}
    </div>
  )
})

/** Print anexado: lido do disco pelo app (com cache) e aberto em tela cheia no clique. */
const imageCache = new Map<string, Promise<string | null>>()
function AttachedImage({ path }: { path: string }): React.JSX.Element | null {
  const [src, setSrc] = useState<string | null>(null)
  const [big, setBig] = useState(false)
  useEffect(() => {
    let p = imageCache.get(path)
    if (!p) {
      p = window.api.readAttachment(path).catch(() => null)
      imageCache.set(path, p)
    }
    let live = true
    void p.then((s) => live && setSrc(s))
    return () => {
      live = false
    }
  }, [path])
  if (!src) return <div className="h-24 w-32 rounded-lg bg-panel" />
  return (
    <>
      <img src={src} className="max-h-48 max-w-[260px] cursor-zoom-in rounded-lg border border-line object-contain" onClick={() => setBig(true)} />
      {big && (
        <div className="fixed inset-0 z-50 flex cursor-zoom-out items-center justify-center bg-black/80 p-6" onClick={() => setBig(false)}>
          <img src={src} className="max-h-full max-w-full rounded-lg object-contain" />
        </div>
      )}
    </>
  )
}

type NoticeItem = Extract<Item, { kind: 'notice' }>
type UserItem = Extract<Item, { kind: 'user' }>

/** Mensagem mandada com o modelo trabalhando: na fila (com "Enviar agora"), entregue ou descartada. */
function DeliveryStatus({ item }: { item: UserItem }): React.JSX.Element | null {
  const convId = useStore((s) => s.currentId)
  const busy = useStore((s) => (s.currentId ? !!s.busy[s.currentId] : false))
  const [sending, setSending] = useState(false)
  if (item.delivery === 'delivered') return <div className="text-[11px] text-faint">✓ entregue</div>
  if (item.delivery === 'dropped') return <div className="text-[11px] text-warn/80">não enviada — a resposta foi parada antes</div>
  // na fila de uma sessão que já terminou (app fechado no meio): não dá para dizer mais nada
  if (item.delivery !== 'queued' || !busy) return null
  return (
    <div className="flex items-center gap-2 text-[11px] text-faint">
      <Spinner className="text-faint" />
      <span>na fila — entra na próxima pausa</span>
      <button
        className="rounded border border-line px-1.5 py-px text-muted hover:border-faint hover:text-fg disabled:opacity-50"
        disabled={sending || !convId}
        title="Interrompe o passo atual para a mensagem entrar já"
        onClick={() => {
          setSending(true)
          void window.api.sendNow(convId!, item.id).finally(() => setSending(false))
        }}
      >
        {sending ? 'Enviando…' : 'Enviar agora'}
      </button>
    </div>
  )
}

function NoticeBox({ item, extra }: { item: NoticeItem; extra?: React.ReactNode }): React.JSX.Element {
  return (
    <div
      className={`my-2 rounded-md border px-3 py-2 text-[13px] ${
        item.level === 'error' ? 'border-danger/40 bg-danger/10 text-danger' : item.level === 'warn' ? 'border-warn/40 bg-warn/10 text-warn' : 'border-line bg-panel text-muted'
      }`}
    >
      {item.text}
      {extra}
      {item.fix && <RuntimeFix kind={item.fix} error={item.text} />}
    </div>
  )
}

/** Avisos seguidos do mesmo tipo (ex.: "sem capacidade" repetido): mostra o último e guarda os outros. */
const NoticeRun = memo(
  function NoticeRun({ items }: { items: NoticeItem[] }): React.JSX.Element {
    const [open, setOpen] = useState(false)
    const last = items[items.length - 1]
    if (items.length === 1) return <NoticeBox item={last} />
    return (
      <>
        {open && items.slice(0, -1).map((n) => <NoticeBox key={n.id} item={n} />)}
        <NoticeBox
          item={last}
          extra={
            <button className="ml-2 text-[11.5px] opacity-70 hover:opacity-100" onClick={() => setOpen(!open)}>
              {open ? 'esconder anteriores' : `+${items.length - 1} ${items.length === 2 ? 'aviso anterior' : 'avisos anteriores'}`}
            </button>
          }
        />
      </>
    )
  },
  (a, b) => sameItems(a.items, b.items)
)

/** "1 ação" / "3 ações". */
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** Tipo de ação para o resumo do grupo ("4 leituras · 2 comandos"). */
const KINDS: [test: RegExp, one: string, many: string][] = [
  [/^Read$/, 'leitura', 'leituras'],
  [/^(Bash|PowerShell|Comando)$/, 'comando', 'comandos'],
  [/^(Edit|MultiEdit|Write|NotebookEdit|Editar arquivos)$/, 'edição', 'edições'],
  [/^(Grep|Glob)$/, 'busca', 'buscas'],
  [/^(WebSearch|WebFetch|Busca web)$/, 'consulta na web', 'consultas na web']
]

function activitySummary(tools: ToolItem[], thinking: boolean): string {
  const counts = new Map<string, [number, string, string]>()
  for (const t of tools) {
    const k = KINDS.find(([re]) => re.test(t.name)) ?? [null, 'ação', 'ações']
    const c = counts.get(k[1]) ?? [0, k[1], k[2]]
    c[0]++
    counts.set(k[1], c)
  }
  const parts = [...counts.values()].map(([n, one, many]) => `${n} ${n === 1 ? one : many}`)
  if (thinking) parts.push('raciocínio')
  return parts.join(' · ')
}

/**
 * Comandos, leituras e raciocínio seguidos viram uma linha só, fechada (abre pela setinha):
 * o chat fica nas respostas. Enquanto roda, mostra a ação atual.
 */
const ActivityGroup = memo(
  function ActivityGroup({ items }: { items: Item[] }): React.JSX.Element {
    const [open, setOpen] = useState(false)
    const tools = items.filter((i): i is ToolItem => i.kind === 'tool')
    const running = [...tools].reverse().find((t) => t.status === 'running')
    const errors = tools.filter((t) => t.status === 'error').length
    return (
      <div className="my-px">
        <button
          className="group flex w-full items-center gap-2 rounded px-1.5 py-0.5 text-left text-[12px] text-faint hover:bg-panel hover:text-muted"
          onClick={() => setOpen(!open)}
        >
          <span className="flex w-3 shrink-0 justify-center text-[11px]">{running ? <Spinner className="text-muted" /> : open ? '▾' : '▸'}</span>
          <span className="shrink-0">{activitySummary(tools, items.some((i) => i.kind === 'thinking'))}</span>
          {running ? (
            <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">
              — {toolLabel(running.name)} {running.title}
            </span>
          ) : (
            <span className="flex-1" />
          )}
          {errors > 0 && <span className="shrink-0 text-[11px] text-danger/70">{errors} com erro</span>}
        </button>
        {open && (
          <div className="mb-1 ml-[11px] border-l border-line pl-2">
            {items.map((it) => (it.kind === 'tool' ? <ToolCard key={it.id} t={it} kids={EMPTY} /> : it.kind === 'thinking' ? <Thinking key={it.id} text={it.text} /> : null))}
          </div>
        )}
      </div>
    )
  },
  (a, b) => sameItems(a.items, b.items)
)

const SingleItem = memo(
  function SingleItem({ item, kids }: { item: Item; kids: Item[] }): React.JSX.Element | null {
    switch (item.kind) {
      case 'user':
        return (
          <div className="my-4 flex flex-col items-end gap-1.5">
            {item.images?.length ? (
              <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
                {item.images.map((p) => (
                  <AttachedImage key={p} path={p} />
                ))}
              </div>
            ) : null}
            {item.text && (
              <div className={`max-w-[85%] whitespace-pre-wrap rounded-2xl bg-panel2 px-4 py-2.5 ${item.delivery === 'queued' ? 'opacity-70' : ''}`}>{item.text}</div>
            )}
            {item.delivery && <DeliveryStatus item={item} />}
          </div>
        )
      case 'text':
        return item.text ? <Markdown text={item.text} /> : null
      case 'thinking':
        return <Thinking text={item.text} />
      case 'tool':
        return <ToolCard t={item} kids={kids} />
      case 'notice':
        return <NoticeBox item={item} />
      case 'turn-end':
        return (
          <div className="mb-2 mt-1 text-[11.5px] text-faint">
            {item.durationMs != null && `${(item.durationMs / 1000).toFixed(1)} s`}
            {item.inputTokens != null && ` · ${fmtTokens(item.inputTokens)} entrada`}
            {item.outputTokens != null && ` · ${fmtTokens(item.outputTokens)} saída`}
          </div>
        )
    }
  },
  (a, b) => a.item === b.item && sameItems(a.kids, b.kids)
)

function sameItems(a: Item[], b: Item[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

type Block =
  | { kind: 'one'; key: string; item: Item }
  | { kind: 'activity'; key: string; items: Item[] }
  | { kind: 'notices'; key: string; items: NoticeItem[] }

/** Item que não aparece (raciocínio/texto ainda vazio): não separa os grupos. */
function blank(it: Item): boolean {
  return (it.kind === 'thinking' || it.kind === 'text') && !it.text.trim()
}

function toBlocks(roots: Item[], childrenOf: Map<string, Item[]>): Block[] {
  const blocks: Block[] = []
  for (const it of roots) {
    if (blank(it)) continue
    const kids = childrenOf.get(it.id) ?? EMPTY
    // Versões anteriores gravavam o início de chamadas GPT descartadas
    // antes de receberem o prompt. Não exibir esses cards vazios no histórico.
    if (it.kind === 'tool' && /^mcp__gpt__gpt_agent/.test(it.name) && !it.title && !it.input &&
        !it.task && !it.output && !it.subagent && !kids.length && it.status === 'error') continue
    const last = blocks[blocks.length - 1]
    if (it.kind === 'thinking' || (it.kind === 'tool' && !it.task && !isAgentTool(it, kids))) {
      if (last?.kind === 'activity') last.items.push(it)
      else blocks.push({ kind: 'activity', key: `g-${it.id}`, items: [it] })
    } else if (it.kind === 'notice' && !it.fix) {
      if (last?.kind === 'notices' && last.items[0].level === it.level) last.items.push(it)
      else blocks.push({ kind: 'notices', key: `n-${it.id}`, items: [it] })
    } else blocks.push({ kind: 'one', key: it.id, item: it })
  }
  return blocks
}

function BlockView({ b, childrenOf }: { b: Block; childrenOf: Map<string, Item[]> }): React.JSX.Element | null {
  if (b.kind === 'one') return <SingleItem item={b.item} kids={collect(b.item.id, childrenOf)} />
  if (b.kind === 'notices') return <NoticeRun items={b.items} />
  // um item sozinho fica como está (uma linha); dois ou mais viram um grupo
  if (b.items.length === 1) return <SingleItem item={b.items[0]} kids={EMPTY} />
  return <ActivityGroup items={b.items} />
}

/** Conversa longa: mostra só o fim; o resto entra pelo botão (o chat não pesa com o tamanho). */
const PAGE = 150

/**
 * Renderiza uma lista de itens. Os filhos (parentId) aparecem dentro do card do pai.
 * Filhos de cards fora da página não precisam ser percorridos recursivamente.
 */
export const ItemList = memo(function ItemList({ items }: { items: Item[] }): React.JSX.Element {
  const [shown, setShown] = useState(PAGE)
  const [pinned, setPinned] = useState<number | null>(null)
  // Apenas ferramentas podem ter filhos. Não indexar textos, deltas e resultados.
  const ids = new Set<string>()
  for (const it of items) if (it.kind === 'tool') ids.add(it.id)
  const childrenOf = new Map<string, Item[]>()
  const roots: Item[] = []
  for (const it of items) {
    const p = 'parentId' in it ? it.parentId : null
    if (p && ids.has(p)) {
      const arr = childrenOf.get(p)
      if (arr) arr.push(it)
      else childrenOf.set(p, [it])
    } else roots.push(it)
  }
  const blocks = toBlocks(roots, childrenOf)
  const first = Math.max(0, blocks.length - shown)
  // O limite de 150 blocos não pode desmontar o início da seleção quando
  // chega outra mensagem no fim. Liberar a página junto com a seleção.
  useEffect(() => {
    const pin = (): void => {
      const selection = window.getSelection()
      setPinned((prev) => selection && !selection.isCollapsed ? prev ?? first : null)
    }
    document.addEventListener('selectionchange', pin)
    return () => document.removeEventListener('selectionchange', pin)
  }, [first])
  const hidden = Math.min(first, pinned ?? first)
  return (
    <>
      {hidden > 0 && (
        <div className="mb-3 flex justify-center">
          <button className="rounded-md border border-line px-3 py-1 text-[12px] text-muted hover:text-fg" onClick={() => setShown((n) => n + PAGE)}>
            Mostrar anteriores ({hidden})
          </button>
        </div>
      )}
      {(hidden ? blocks.slice(hidden) : blocks).map((b) => (
        <BlockView key={b.key} b={b} childrenOf={childrenOf} />
      ))}
    </>
  )
})

/** Filhos diretos + descendentes (para subagentes aninhados). */
function collect(id: string, map: Map<string, Item[]>): Item[] {
  const direct = map.get(id)
  if (!direct) return EMPTY
  if (!direct.some((it) => map.has(it.id))) return direct
  const out: Item[] = []
  for (const d of direct) {
    out.push(d)
    const sub = map.get(d.id)
    if (sub) out.push(...collect(d.id, map))
  }
  return out
}

const EMPTY: Item[] = []
