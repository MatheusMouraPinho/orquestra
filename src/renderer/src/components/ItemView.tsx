import { memo, useEffect, useState } from 'react'
import type { BgTask, Item } from '@shared/types'
import { toolLabel } from '@shared/tools'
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
    task.toolUses != null ? `${task.toolUses} ações` : null,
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
      {s.model ?? 'GPT'}
      {s.effort ? ` · ${effortName(s.effort)}` : ''}
      {s.accountLabel ? ` · ${s.accountLabel}` : ''}
    </Badge>
  )
}

const ToolCard = memo(function ToolCard({ t, kids }: { t: ToolItem; kids: Item[] }): React.JSX.Element {
  const isWorkflow = t.name === 'Workflow'
  // o subagente GPT vira card desde o início (antes de saber o modelo/conta)
  const isAgent = !!t.subagent || kids.length > 0 || isWorkflow || /^mcp__gpt__gpt_agent/.test(t.name)
  const status = cardStatus(t)
  // tudo começa minimizado: o card abre só quando o usuário clica
  const [open, setOpen] = useState(false)
  const expanded = open
  const now = useNow(status === 'running' && (isAgent || !!t.task))
  const elapsed = elapsedOf(t, status === 'running', now)
  const diff = t.diff || inputDiff(t)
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
    <div className={`my-1.5 rounded-lg border ${t.subagent?.provider === 'codex' ? 'border-gpt/40' : 'border-claude/40'} bg-panel`}>
      <button className="flex w-full items-center gap-2 px-3 py-1.5 text-left" onClick={() => setOpen(!expanded)}>
        <StatusIcon status={status} />
        <span className="shrink-0 text-[12.5px] font-medium">{toolLabel(t.name)}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-muted">{t.title}</span>
        <SubagentBadge t={t} />
        {bgRunning && <Badge color="claude">segundo plano</Badge>}
        {kids.length > 0 && <span className="text-[11px] text-faint">{kids.filter((c) => c.kind === 'tool').length} ações</span>}
        {elapsed != null && <span className="text-[11px] tabular-nums text-faint">{fmtElapsed(elapsed)}</span>}
        <span className="text-faint">{expanded ? '▾' : '▸'}</span>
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
              <ItemList items={kids} all={null} />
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
})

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

function SingleItem({ item, kids }: { item: Item; kids: Item[] }): React.JSX.Element | null {
  switch (item.kind) {
    case 'user':
      return (
        <div className="my-4 flex justify-end">
          <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl bg-panel2 px-4 py-2.5">{item.text}</div>
        </div>
      )
    case 'text':
      return item.text ? <Markdown text={item.text} /> : null
    case 'thinking':
      return <Thinking text={item.text} />
    case 'tool':
      return <ToolCard t={item} kids={kids} />
    case 'notice':
      return (
        <div
          className={`my-2 rounded-md border px-3 py-2 text-[13px] ${
            item.level === 'error' ? 'border-danger/40 bg-danger/10 text-danger' : item.level === 'warn' ? 'border-warn/40 bg-warn/10 text-warn' : 'border-line bg-panel text-muted'
          }`}
        >
          {item.text}
          {item.fix && <RuntimeFix kind={item.fix} error={item.text} />}
        </div>
      )
    case 'turn-end':
      return (
        <div className="mb-2 mt-1 text-[11.5px] text-faint">
          {item.durationMs != null && `${(item.durationMs / 1000).toFixed(1)} s`}
          {item.inputTokens != null && ` · ${fmtTokens(item.inputTokens)} entrada`}
          {item.outputTokens != null && ` · ${fmtTokens(item.outputTokens)} saída`}
        </div>
      )
  }
}

/**
 * Renderiza uma lista de itens. Os filhos (parentId) aparecem dentro do card do pai.
 * `all` = lista completa (para achar filhos); null quando `items` já são os filhos.
 */
export function ItemList({ items, all }: { items: Item[]; all: Item[] | null }): React.JSX.Element {
  const source = all ?? items
  const ids = new Set(source.map((i) => i.id))
  const childrenOf = new Map<string, Item[]>()
  for (const it of source) {
    const p = 'parentId' in it ? it.parentId : null
    if (p && ids.has(p)) {
      const arr = childrenOf.get(p) ?? []
      arr.push(it)
      childrenOf.set(p, arr)
    }
  }
  const roots = all
    ? items.filter((it) => {
        const p = 'parentId' in it ? it.parentId : null
        return !p || !ids.has(p)
      })
    : items.filter((it) => {
        const p = 'parentId' in it ? it.parentId : null
        return !p || !ids.has(p) || !items.some((x) => x.id === p)
      })
  return (
    <>
      {roots.map((it) => (
        <SingleItem key={it.id} item={it} kids={collect(it.id, childrenOf)} />
      ))}
    </>
  )
}

/** Filhos diretos + descendentes (para subagentes aninhados). */
function collect(id: string, map: Map<string, Item[]>): Item[] {
  const direct = map.get(id)
  if (!direct) return EMPTY
  const out: Item[] = []
  for (const d of direct) {
    out.push(d)
    const sub = map.get(d.id)
    if (sub) out.push(...collect(d.id, map))
  }
  return out
}

const EMPTY: Item[] = []
