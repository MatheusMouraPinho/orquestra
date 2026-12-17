import { useState } from 'react'
import type { RateWindow } from '@shared/types'
import { isPersonalPlan, planOptions, shortEmail, visibleAccounts } from '@shared/names'
import { useStore } from '../store'
import { loginOtherPlan } from './AccountsPage'
import { Icon, KindRadio, Spinner, exhaustedUntil, fmtTime, fmtUntil } from './ui'

function windowShort(w: RateWindow): string {
  const m = w.windowDurationMins
  if (!m) return '—'
  if (m <= 600) return `${Math.round(m / 60)}h`
  if (m >= 10000) return 'sem'
  return `${Math.round(m / 1440)}d`
}

function Bar({ w, base }: { w: RateWindow | null; base: 'claude' | 'gpt' }): React.JSX.Element {
  if (!w) return <div className="flex-1 text-[10.5px] text-faint">—</div>
  const pct = Math.min(100, Math.max(0, w.usedPercent))
  const color = pct >= 95 ? 'bg-danger' : pct >= 75 ? 'bg-warn' : base === 'claude' ? 'bg-claude' : 'bg-gpt'
  return (
    <div className="min-w-0 flex-1" title={w.resetsAt ? `Reset: ${fmtTime(w.resetsAt)}` : undefined}>
      <div className="flex justify-between text-[10.5px] leading-tight text-muted">
        <span>{windowShort(w)}</span>
        <span>{Math.round(pct)}%</span>
      </div>
      <div className="mt-0.5 h-1 overflow-hidden rounded-full bg-panel2">
        <div className={`h-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

function Row({
  dot,
  name,
  plan,
  note,
  noteColor = 'text-faint',
  children,
  onClick,
  title
}: {
  dot: string
  name: string
  /** Seletor Business/Pessoal (fica à direita). */
  plan?: React.ReactNode
  note?: string | null
  noteColor?: string
  children?: React.ReactNode
  onClick?: () => void
  title?: string
}): React.JSX.Element {
  return (
    <div
      role="button"
      tabIndex={0}
      className="w-full cursor-pointer rounded-md px-2 py-1.5 text-left hover:bg-panel"
      onClick={onClick}
      onKeyDown={(e) => e.key === 'Enter' && onClick?.()}
      title={title}
    >
      <div className="flex items-center gap-1.5 text-[12px]">
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
        <span className="min-w-0 truncate">{name}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {note && <span className={`text-[10.5px] ${noteColor}`}>{note}</span>}
          {plan}
        </span>
      </div>
      {children && <div className="mt-1 flex gap-2 pl-3">{children}</div>}
    </div>
  )
}

/** Painel compacto com os limites de uso de todas as contas (Claude + cada conta Codex). */
export default function LimitsPanel(): React.JSX.Element {
  const cu = useStore((s) => s.claudeUsage)
  const accounts = useStore((s) => s.accounts)
  const setView = useStore((s) => s.setView)
  const [refreshing, setRefreshing] = useState(false)

  const refresh = async (): Promise<void> => {
    setRefreshing(true)
    try {
      await Promise.all([window.api.refreshAllAccounts(), window.api.refreshClaudeUsage()])
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div className="border-t border-line px-2 pb-1 pt-2">
      <div className="mb-1 flex items-center px-2 text-[11px] font-medium uppercase tracking-wide text-faint">
        Limites
        <button className="ml-auto rounded px-1 normal-case hover:bg-panel hover:text-fg" onClick={() => void refresh()} title="Atualizar limites">
          {refreshing ? <Spinner /> : Icon.refresh(12)}
        </button>
      </div>
      <div className="max-h-[42vh] space-y-0.5 overflow-y-auto">
        {/* Claude */}
        {!cu || !cu.loggedIn ? (
          <Row dot="bg-claude" name="Claude" note={cu?.authChecked ? 'sem login' : '…'} onClick={() => setView('accounts')} />
        ) : (
          <Row
            dot="bg-claude"
            name={shortEmail(cu.email) ?? 'Claude'}
            plan={
              <KindRadio
                size="sm"
                accent="claude"
                active={isPersonalPlan(cu.subscription) ? 'personal' : 'business'}
                business={isPersonalPlan(cu.subscription) ? null : 'Business'}
                personal={isPersonalPlan(cu.subscription) ? 'Pessoal' : null}
              />
            }
            note={
              cu.fiveHour || cu.sevenDay
                ? (() => {
                    const t = exhaustedUntil(cu.fiveHour, cu.sevenDay)
                    return t ? `até ${fmtUntil(t)}` : null
                  })()
                : cu.error
                  ? 'indisponível'
                  : '…'
            }
            noteColor={exhaustedUntil(cu.fiveHour, cu.sevenDay) ? 'text-warn' : 'text-faint'}
            onClick={() => setView('accounts')}
            title={[
              cu.email ? `Claude · ${cu.email}` : 'Claude',
              cu.error,
              cu.updatedAt ? `Atualizado: ${fmtTime(cu.updatedAt)}` : null,
              ...cu.extra.map((e) => `${e.label}: ${Math.round(e.window.usedPercent)}%`)
            ]
              .filter(Boolean)
              .join('\n')}
          >
            {(cu.fiveHour || cu.sevenDay) && (
              <>
                <Bar w={cu.fiveHour} base="claude" />
                <Bar w={cu.sevenDay} base="claude" />
              </>
            )}
          </Row>
        )}

        {/* Contas Codex (quantas houver) */}
        {visibleAccounts(accounts).map((a) => {
          // limite marcado ou uma janela cheia (a marca pode chegar só no próximo uso/atualização)
          const until = a.limitedUntil ?? exhaustedUntil(a.primary, a.secondary)
          const limited = until != null || a.paused
          const options = planOptions(accounts, a)
          const biz = options.find((o) => !isPersonalPlan(o.planType))
          const pers = options.find((o) => isPersonalPlan(o.planType))
          return (
            <Row
              key={a.id}
              dot={!a.loggedIn ? 'bg-faint' : limited ? 'bg-warn' : 'bg-gpt'}
              name={a.label}
              plan={
                a.loggedIn ? (
                  <KindRadio
                    size="sm"
                    active={isPersonalPlan(a.planType) ? 'personal' : 'business'}
                    business={biz ? 'Alternar para Business' : a.email ? 'Entrar no Business deste e-mail' : null}
                    personal={pers ? 'Alternar para Pessoal' : a.email ? 'Entrar no Pessoal deste e-mail' : null}
                    waiting={accounts.some((x) => x.pairFor === a.email) ? (isPersonalPlan(a.planType) ? 'business' : 'personal') : null}
                    onPick={(k) => {
                      const target = k === 'business' ? biz : pers
                      if (target && target.id !== a.id) void window.api.switchAccount(target.id)
                      // plano que falta: faz o login dele (o Business entra direto no workspace da empresa)
                      else if (!target && a.email) void loginOtherPlan(a.email, k).catch(() => undefined)
                    }}
                  />
                ) : null
              }
              note={a.loginPending ? 'login…' : !a.loggedIn ? 'sem login' : a.paused ? 'pausada' : until ? `até ${fmtUntil(until)}` : null}
              noteColor={limited ? 'text-warn' : 'text-faint'}
              onClick={() => setView('accounts')}
              title={
                [a.email ? `Codex · ${a.email}${a.workspaceName ? ` (${a.workspaceName})` : ''}` : null, until ? `No limite até ${fmtTime(until)}` : null]
                  .filter(Boolean)
                  .join('\n') || undefined
              }
            >
              {a.loggedIn && (a.primary || a.secondary) && (
                <>
                  <Bar w={a.primary} base="gpt" />
                  <Bar w={a.secondary} base="gpt" />
                </>
              )}
            </Row>
          )
        })}
        {!visibleAccounts(accounts).length && (
          <button className="w-full rounded-md px-2 py-1 text-left text-[11.5px] text-faint hover:bg-panel hover:text-muted" onClick={() => setView('accounts')}>
            + adicionar contas Codex
          </button>
        )}
      </div>
    </div>
  )
}
