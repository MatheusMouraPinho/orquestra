import { useState } from 'react'
import type { CodexAccountInfo, RateWindow } from '@shared/types'
import { isPersonalPlan, pendingPlanFor, planLabel, planOptions, shortEmail, visibleAccounts } from '@shared/names'
import { useStore } from '../store'
import { Button, Icon, KindRadio, Spinner, fmtTime } from './ui'
import RuntimeBanner from './Runtime'

// ------------------------------------------------------------------ peças

/**
 * Login no outro plano deste e-mail (Business ↔ Pessoal). O Business entra direto no workspace da
 * empresa (a tela da OpenAI às vezes entra no pessoal mesmo escolhendo o Business) e, dando certo,
 * vira o plano em uso. Devolve um aviso quando o login não saiu como esperado.
 */
export async function loginOtherPlan(email: string, target: 'business' | 'personal'): Promise<string | null> {
  const api = window.api
  const id = (await api.addAccount(email)).id
  await api.loginAccount(id, target) // se não terminar, essa conta nova some sozinha
  const now = (await api.listAccounts()).find((x) => x.id === id)
  if (now?.email && now.email !== email) return `Entrou com ${now.email}, que ficou como uma conta separada.`
  if (now && (isPersonalPlan(now.planType) ? 'personal' : 'business') !== target)
    return 'O navegador entrou no mesmo tipo de conta. Tente de novo escolhendo o outro espaço de trabalho.'
  if (now?.standby) await api.switchAccount(now.id)
  return null
}

/** Nome da conta: clique no lápis para trocar (vazio = volta ao e-mail). */
function AccountName({ a }: { a: CodexAccountInfo }): React.JSX.Element {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(a.label)
  const save = (): void => {
    setEditing(false)
    if (value.trim() !== a.label) void window.api.renameAccount(a.id, value)
  }
  if (editing)
    return (
      <input
        autoFocus
        maxLength={40}
        className="min-w-0 flex-1 rounded border border-line bg-panel2 px-1.5 py-0.5 text-[14px] font-medium outline-none focus:border-faint"
        value={value}
        placeholder={shortEmail(a.email) ?? ''}
        onChange={(e) => setValue(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          if (e.key === 'Escape') {
            setValue(a.label)
            setEditing(false)
          }
        }}
      />
    )
  return (
    <span className="group/name flex min-w-0 items-center gap-1">
      <span className="truncate font-medium">{a.label}</span>
      <button
        className="shrink-0 rounded p-0.5 text-faint opacity-0 hover:text-fg group-hover/name:opacity-100"
        title="Renomear conta"
        onClick={() => {
          setValue(a.label)
          setEditing(true)
        }}
      >
        {Icon.pencil(12)}
      </button>
    </span>
  )
}

function cleanError(e: unknown): string {
  return String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

/** Estado de "rodando ação X" + erro, por card. */
function useAction(): {
  busy: string | null
  err: string | null
  run: (what: string, fn: () => Promise<unknown>) => Promise<void>
} {
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const run = async (what: string, fn: () => Promise<unknown>): Promise<void> => {
    setBusy(what)
    setErr(null)
    try {
      await fn()
    } catch (e) {
      const msg = cleanError(e)
      if (!/^Login cancelado/.test(msg)) setErr(msg)
    } finally {
      setBusy(null)
    }
  }
  return { busy, err, run }
}

function Avatar({ kind, tone }: { kind: 'person' | 'group'; tone: 'claude' | 'gpt' | 'muted' }): React.JSX.Element {
  const c = {
    claude: 'bg-claude/15 text-claude',
    gpt: 'bg-gpt/15 text-gpt',
    muted: 'bg-panel2 text-faint'
  }[tone]
  return <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${c}`}>{kind === 'person' ? Icon.person(17) : Icon.group(17)}</div>
}

function Pill({ tone, children }: { tone: 'ok' | 'warn' | 'muted'; children: React.ReactNode }): React.JSX.Element {
  const c = { ok: 'text-gpt', warn: 'text-warn', muted: 'text-faint' }[tone]
  const dot = { ok: 'bg-gpt', warn: 'bg-warn', muted: 'bg-faint' }[tone]
  return (
    <span className={`flex shrink-0 items-center gap-1.5 text-[12px] ${c}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
      {children}
    </span>
  )
}

function Label({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-faint">{children}</div>
}

/** Linha "Tipo de conta": título e dica à esquerda, escolha Business/Pessoal à direita. */
function TypeRow({ hint, children }: { hint?: React.ReactNode; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <div className="text-[11px] font-medium uppercase tracking-wide text-faint">Tipo de conta</div>
        {hint && <div className="mt-0.5 text-[12px] text-muted">{hint}</div>}
      </div>
      {children}
    </div>
  )
}

function windowName(w: RateWindow): string {
  const m = w.windowDurationMins
  if (!m) return 'Janela'
  if (m <= 600) return `${Math.round(m / 60)} h`
  if (m >= 10000) return 'Semanal'
  return `${Math.round(m / 1440)} d`
}

/** Linhas de uso: nome · barra · % · reset. */
function UsageRows({ rows, base }: { rows: { name?: string; w: RateWindow | null }[]; base: 'claude' | 'gpt' }): React.JSX.Element {
  const shown = rows.filter((r): r is { name?: string; w: RateWindow } => !!r.w)
  return (
    <div className="space-y-1.5">
      {shown.map((r, i) => {
        const pct = Math.min(100, Math.max(0, r.w.usedPercent))
        const color = pct >= 95 ? 'bg-danger' : pct >= 75 ? 'bg-warn' : base === 'claude' ? 'bg-claude' : 'bg-gpt'
        return (
          <div key={i} className="grid grid-cols-[88px_1fr_40px_130px] items-center gap-3 text-[12px]">
            <span className="truncate text-muted">{r.name ?? windowName(r.w)}</span>
            <div className="h-1.5 overflow-hidden rounded-full bg-panel2">
              <div className={`h-full ${color}`} style={{ width: `${pct}%` }} />
            </div>
            <span className="text-right tabular-nums">{Math.round(pct)}%</span>
            <span className="text-right text-faint">{r.w.resetsAt ? `reset ${fmtTime(r.w.resetsAt)}` : ''}</span>
          </div>
        )
      })}
    </div>
  )
}

function Card({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="rounded-xl border border-line bg-panel">{children}</div>
}

function Footer({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="flex flex-wrap items-center gap-1 border-t border-line px-3 py-2">{children}</div>
}

// ------------------------------------------------------------------ Claude

function ClaudeCard(): React.JSX.Element {
  const cu = useStore((s) => s.claudeUsage)
  const loadStatus = useStore((s) => s.loadStatus)
  const { busy, err, run } = useAction()
  const [opened, setOpened] = useState(false)
  const api = window.api

  const checked = !!cu?.authChecked
  const logged = !!cu?.loggedIn
  const hasLimits = !!(cu?.fiveHour || cu?.sevenDay || cu?.extra.length)
  const recheck = (): Promise<unknown> => Promise.all([api.refreshClaudeUsage(), loadStatus()])

  return (
    <Card>
      <div className="flex items-center gap-3 px-4 pt-4">
        <Avatar kind="person" tone={logged ? 'claude' : 'muted'} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-medium">{shortEmail(cu?.email) ?? (checked ? 'Sem login' : 'Verificando…')}</span>
            {planLabel(cu?.subscription) && <span className="rounded bg-panel2 px-1.5 py-px text-[11px] text-muted">{planLabel(cu?.subscription)}</span>}
          </div>
          <div className="truncate text-[12px] text-faint">{cu?.email ?? 'Claude Code neste computador'}</div>
        </div>
        {!checked ? <Spinner /> : logged ? <Pill tone="ok">conectada</Pill> : <Pill tone="muted">sem login</Pill>}
      </div>

      <div className="px-4 pb-4 pt-3">
        {logged ? (
          <>
            <div className="mb-4">
              <TypeRow hint="Uma assinatura Claude por computador (o login do Claude Code).">
                <KindRadio
                  accent="claude"
                  active={isPersonalPlan(cu?.subscription) ? 'personal' : 'business'}
                  business={isPersonalPlan(cu?.subscription) ? null : 'Business'}
                  personal={isPersonalPlan(cu?.subscription) ? 'Pessoal' : null}
                />
              </TypeRow>
            </div>
            <Label>Uso</Label>
            {hasLimits ? (
              <UsageRows base="claude" rows={[{ w: cu!.fiveHour }, { w: cu!.sevenDay }, ...cu!.extra.map((e) => ({ name: e.label, w: e.window }))]} />
            ) : (
              <div className="text-[12px] text-faint">{cu?.error ? `Indisponível: ${cu.error}` : 'Lendo limites…'}</div>
            )}
          </>
        ) : (
          checked && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                disabled={!!busy}
                onClick={() =>
                  void run('login', async () => {
                    await api.claudeLogin()
                    setOpened(true)
                  })
                }
              >
                Fazer login
              </Button>
              <span className="text-[12px] text-muted">
                {opened ? 'Conclua no navegador; ao fechar a janela do terminal o Orquestra confere sozinho.' : 'Abre o terminal e o navegador.'}
              </span>
            </div>
          )
        )}
        {err && <div className="mt-2 text-[12px] text-danger">{err}</div>}
      </div>

      <Footer>
        <Button variant="ghost" disabled={!!busy} onClick={() => void run('refresh', recheck)}>
          {busy === 'refresh' ? <Spinner /> : Icon.refresh(13)} Atualizar
        </Button>
        <div className="flex-1" />
        {logged && (
          <Button
            variant="ghost"
            disabled={!!busy}
            onClick={() => {
              if (confirm('Sair do Claude? Isso desconecta o Claude Code deste computador (é o mesmo login do terminal).'))
                void run('logout', async () => {
                  await api.claudeLogout()
                  await loadStatus()
                })
            }}
          >
            {busy === 'logout' ? <Spinner /> : Icon.logout(13)} Sair
          </Button>
        )}
      </Footer>
    </Card>
  )
}

// ------------------------------------------------------------------ Codex

type Kind = 'business' | 'personal'

function kindOf(plan: string | null | undefined): Kind {
  return isPersonalPlan(plan) ? 'personal' : 'business'
}

function shortUsage(a: CodexAccountInfo): string {
  if (a.paused) return 'pausada'
  if (a.limitedUntil) return `no limite até ${fmtTime(a.limitedUntil)}`
  const parts = [a.primary && `5 h ${Math.round(a.primary.usedPercent)}%`, a.secondary && `sem ${Math.round(a.secondary.usedPercent)}%`].filter(Boolean)
  return parts.join(' · ') || 'logada'
}

function CodexCard({ a, all, first, last }: { a: CodexAccountInfo; all: CodexAccountInfo[]; first: boolean; last: boolean }): React.JSX.Element {
  const { busy, err, run } = useAction()
  const [note, setNote] = useState<string | null>(null)
  const api = window.api
  const pending = pendingPlanFor(all, a)
  const kind = kindOf(a.planType)
  const other: Kind = kind === 'business' ? 'personal' : 'business'
  const otherName = other === 'business' ? 'Business' : 'Pessoal'
  const logins = planOptions(all, a)
  const biz = logins.find((o) => kindOf(o.planType) === 'business')
  const pers = logins.find((o) => kindOf(o.planType) === 'personal')
  const alt = other === 'business' ? biz : pers
  const typeHint = pending
    ? `Fazendo login ${otherName}…`
    : alt
      ? `${otherName}${alt.planType && other === 'personal' ? ` (${planLabel(alt.planType)})` : ''} guardada · ${shortUsage(alt)}`
      : `Sem login ${otherName} neste e-mail`
  const radioHint = (o: CodexAccountInfo | undefined, name: string): string | null =>
    !o ? (a.email && !pending ? `Entrar no ${name} de ${a.email}` : null) : o.id === a.id ? name : `Alternar para ${name}${isPersonalPlan(o.planType) ? ` (${planLabel(o.planType)})` : ''}`

  /** Login no outro tipo de conta deste e-mail (fica guardado e aparece na escolha acima). */
  const loginOther = (target: Kind): Promise<void> =>
    run('plan', async () => {
      setNote(null)
      if (a.email) setNote(await loginOtherPlan(a.email, target))
    })

  const status = a.loginPending ? (
    <Pill tone="warn">fazendo login…</Pill>
  ) : !a.loggedIn ? (
    <Pill tone="muted">sem login</Pill>
  ) : a.paused ? (
    <Pill tone="warn">pausada</Pill>
  ) : a.limitedUntil ? (
    <Pill tone="warn">no limite até {fmtTime(a.limitedUntil)}</Pill>
  ) : (
    <Pill tone="ok">disponível</Pill>
  )

  return (
    <Card>
      {/* cabeçalho */}
      <div className="flex items-center gap-3 px-4 pt-4">
        <Avatar kind={kind === 'personal' ? 'person' : 'group'} tone={a.loggedIn ? 'gpt' : 'muted'} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-[12px] text-faint">#{a.priority + 1}</span>
            {a.email ? (
              <AccountName a={a} />
            ) : (
              <span className="truncate font-medium text-muted">{a.loginPending ? 'Nova conta' : 'Conta sem login'}</span>
            )}
          </div>
          <div className="truncate text-[12px] text-faint">
            {a.email ? [a.email, a.workspaceName].filter(Boolean).join(' · ') : a.loginPending ? 'Aguardando o login no navegador' : 'Faça login para usar'}
          </div>
        </div>
        {status}
        <div className="ml-1 flex">
          <button
            className="rounded p-1 text-faint hover:bg-panel2 hover:text-fg disabled:opacity-30"
            disabled={first || !!busy}
            onClick={() => void run('up', () => api.moveAccount(a.id, -1))}
            title="Subir na prioridade"
          >
            {Icon.up(14)}
          </button>
          <button
            className="rounded p-1 text-faint hover:bg-panel2 hover:text-fg disabled:opacity-30"
            disabled={last || !!busy}
            onClick={() => void run('down', () => api.moveAccount(a.id, 1))}
            title="Descer na prioridade"
          >
            {Icon.down(14)}
          </button>
        </div>
      </div>

      {/* corpo */}
      <div className="space-y-4 px-4 pb-4 pt-3">
        {a.loggedIn ? (
          <>
            <div>
              <TypeRow hint={typeHint}>
                <KindRadio
                  active={kind}
                  business={radioHint(biz, 'Business')}
                  personal={radioHint(pers, 'Pessoal')}
                  waiting={pending ? other : null}
                  onPick={
                    busy
                      ? undefined
                      : (k) => {
                          const target = k === 'business' ? biz : pers
                          if (!target) void loginOther(k)
                          else if (target.id !== a.id) void run('switch', () => api.switchAccount(target.id))
                        }
                  }
                />
              </TypeRow>
              {pending && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-muted">
                  <span className="min-w-0 flex-1">
                    {kind === 'business'
                      ? `No navegador, entre com ${a.email} e escolha o espaço pessoal (Personal).`
                      : `No navegador, entre com ${a.email}: o espaço da empresa já vem escolhido.`}{' '}
                    Se a página ficar carregando, cancele e tente de novo.
                  </span>
                  <Button onClick={() => void api.cancelLogin(pending.id)}>Cancelar</Button>
                </div>
              )}
            </div>
            {(a.primary || a.secondary) && (
              <div>
                <Label>Uso</Label>
                <UsageRows base="gpt" rows={[{ w: a.primary }, { w: a.secondary }]} />
              </div>
            )}
          </>
        ) : a.loginPending ? (
          <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
            <Spinner />
            <span className="min-w-0 flex-1">Conclua o login no navegador. Se a página ficar carregando, cancele e tente de novo.</span>
            <Button onClick={() => void api.cancelLogin(a.id)}>Cancelar</Button>
          </div>
        ) : (
          <Button variant="primary" disabled={!!busy} onClick={() => void run('login', () => api.loginAccount(a.id))}>
            Fazer login
          </Button>
        )}
        {note && <div className="text-[12px] text-muted">{note}</div>}
        {(err || a.lastError) && <div className="text-[12px] text-danger">{err ?? a.lastError}</div>}
      </div>

      {/* ações */}
      <Footer>
        <Button variant="ghost" disabled={!!busy || a.loginPending} onClick={() => void run('refresh', () => api.refreshAccount(a.id))}>
          {busy === 'refresh' ? <Spinner /> : Icon.refresh(13)} Atualizar
        </Button>
        {a.loggedIn && (
          <Button
            variant="ghost"
            disabled={!!busy}
            onClick={() => void run('pause', () => api.setAccountPaused(a.id, !a.paused))}
            title={a.paused ? 'Volta a usar esta conta' : 'Não usa esta conta (chat, subagentes e troca automática) até você retomar'}
          >
            {Icon.pause(13)} {a.paused ? 'Retomar conta' : 'Pausar conta'}
          </Button>
        )}
        {a.loggedIn && a.limitedUntil && (
          <Button
            variant="ghost"
            disabled={!!busy}
            onClick={() => void run('limit', () => api.setAccountLimited(a.id, false))}
            title="Tira a marca de limite (se a conta já voltou antes do horário)"
          >
            Liberar conta
          </Button>
        )}
        {a.loggedIn && a.email && !alt && !pending && (
          <Button variant="ghost" disabled={!!busy} onClick={() => void loginOther(other)} title={`Entrar no tipo ${otherName} com ${a.email}`}>
            {busy === 'plan' ? <Spinner /> : Icon.plus(13)} Login {otherName}
          </Button>
        )}
        <div className="flex-1" />
        {a.loggedIn && (
          <Button variant="ghost" disabled={!!busy} onClick={() => void run('logout', () => api.logoutAccount(a.id))}>
            {Icon.logout(13)} Sair
          </Button>
        )}
        <Button
          variant="ghost"
          className="hover:!text-danger"
          disabled={!!busy && busy !== 'login'}
          onClick={() => {
            const name = a.email ? `${a.email} (${kind === 'personal' ? 'Pessoal' : 'Business'})` : 'esta conta'
            if (confirm(`Remover ${name}? Apaga o login e o histórico Codex dela dentro do Orquestra (a conta OpenAI não é afetada).`))
              void run('remove', () => api.removeAccount(a.id))
          }}
        >
          {busy === 'remove' ? <Spinner /> : Icon.trash(13)} Remover
        </Button>
      </Footer>
    </Card>
  )
}

// ------------------------------------------------------------------ página

export default function AccountsPage(): React.JSX.Element {
  const { accounts, settings, loadModels } = useStore()
  const visible = visibleAccounts(accounts)
  const [adding, setAdding] = useState(false)
  const [addErr, setAddErr] = useState<string | null>(null)

  const add = async (): Promise<void> => {
    setAdding(true)
    setAddErr(null)
    try {
      const id = (await window.api.addAccount()).id
      await window.api.loginAccount(id) // se não terminar, a conta nova some sozinha
      await loadModels()
    } catch (e) {
      const msg = cleanError(e)
      if (!/^Login cancelado/.test(msg)) setAddErr(msg)
    } finally {
      setAdding(false)
    }
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl px-6 py-8">
        <h1 className="text-xl font-semibold">Contas</h1>
        <RuntimeBanner kinds={['codex']} />

        <div className="mb-2 mt-6 flex items-baseline gap-2">
          <h2 className="text-[13px] font-medium uppercase tracking-wide text-faint">Claude</h2>
          <span className="text-[12px] text-faint">o login do Claude Code neste computador</span>
        </div>
        <ClaudeCard />

        <div className="mb-2 mt-8 flex items-baseline gap-2">
          <h2 className="text-[13px] font-medium uppercase tracking-wide text-faint">Codex (ChatGPT)</h2>
          <span className="text-[12px] text-faint">
            {settings?.autoFallback
              ? 'a ordem é a prioridade — quando uma bate o limite, passa para a próxima'
              : 'troca automática desligada nas Configurações'}
          </span>
        </div>
        <div className="space-y-3">
          {visible.map((a, i) => (
            <CodexCard key={a.id} a={a} all={accounts} first={i === 0} last={i === visible.length - 1} />
          ))}
          {!visible.length && <div className="text-[13px] text-faint">Nenhuma conta ainda.</div>}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line p-4">
          <Button variant="primary" disabled={adding} onClick={() => void add()}>
            {adding ? <Spinner /> : Icon.plus(13)} Adicionar conta Codex
          </Button>
          <span className="text-[12px] text-faint">
            Abre o navegador para entrar. O plano pessoal de um e-mail que já está aqui se adiciona no card dele, em “Login Pessoal”.
          </span>
          {addErr && <div className="w-full text-[12px] text-danger">{addErr}</div>}
        </div>
      </div>
    </div>
  )
}
