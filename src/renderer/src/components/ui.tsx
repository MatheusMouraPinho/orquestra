import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type SelectHTMLAttributes, type ButtonHTMLAttributes } from 'react'
import { createPortal } from 'react-dom'

export function Spinner({ className = '' }: { className?: string }): React.JSX.Element {
  return (
    <svg className={`spin ${className}`} width="14" height="14" viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}

export function Button({
  variant = 'default',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'ghost' | 'danger' }): React.JSX.Element {
  const styles = {
    default: 'bg-panel2 hover:bg-line text-fg border border-line',
    primary: 'bg-claude hover:brightness-110 text-white border border-transparent',
    ghost: 'hover:bg-panel2 text-muted hover:text-fg border border-transparent',
    danger: 'bg-transparent hover:bg-danger/15 text-danger border border-danger/40'
  }[variant]
  return (
    <button
      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] transition disabled:cursor-not-allowed disabled:opacity-50 ${styles} ${className}`}
      {...props}
    />
  )
}

export function Select({ className = '', children, ...props }: SelectHTMLAttributes<HTMLSelectElement> & { children: ReactNode }): React.JSX.Element {
  return (
    <select
      className={`rounded-md border border-line bg-panel2 px-2 py-1 text-[12.5px] text-fg outline-none focus:border-faint ${className}`}
      {...props}
    >
      {children}
    </select>
  )
}

export function Badge({ children, color = 'muted' }: { children: ReactNode; color?: 'claude' | 'gpt' | 'muted' | 'warn' | 'danger' }): React.JSX.Element {
  const c = {
    claude: 'bg-claude/15 text-claude border-claude/30',
    gpt: 'bg-gpt/15 text-gpt border-gpt/30',
    muted: 'bg-panel2 text-muted border-line',
    warn: 'bg-warn/15 text-warn border-warn/30',
    danger: 'bg-danger/15 text-danger border-danger/30'
  }[color]
  return <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-px text-[11px] whitespace-nowrap ${c}`}>{children}</span>
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }): React.JSX.Element {
  return (
    <label className="block">
      <div className="mb-1 text-[12.5px] font-medium text-muted">{label}</div>
      {children}
      {hint && <div className="mt-1 text-[11.5px] text-faint">{hint}</div>}
    </label>
  )
}

export function fmtTime(ms: number): string {
  return new Date(ms).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}

/** Horário curto de volta: "14:30" hoje, "qui 14:30" nos próximos dias, "18/12 14:30" depois. */
export function fmtUntil(ms: number): string {
  const d = new Date(ms)
  const hm = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000)
  if (days <= 0) return hm
  if (days < 7) return `${d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')} ${hm}`
  return `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${hm}`
}

/** Quando volta uma janela de uso esgotada (99%+), se houver. */
export function exhaustedUntil(...ws: ({ usedPercent: number; resetsAt: number | null } | null | undefined)[]): number | null {
  const t = ws.filter((w) => !!w && w.usedPercent >= 99 && !!w.resetsAt && w.resetsAt > Date.now()).map((w) => w!.resetsAt!)
  return t.length ? Math.max(...t) : null
}

export function fmtTokens(n: number | null | undefined): string {
  if (n == null) return '—'
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}

// ------------------------------------------------------------------ ícones

const ico = (path: ReactNode, size = 14): React.JSX.Element => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {path}
  </svg>
)

export const Icon = {
  /** Uma pessoa = conta/plano pessoal. */
  person: (s?: number) =>
    ico(
      <>
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21c0-4 3.6-7 8-7s8 3 8 7" />
      </>,
      s
    ),
  /** Grupo = conta de empresa (Business). */
  group: (s?: number) =>
    ico(
      <>
        <circle cx="9" cy="8" r="3.5" />
        <path d="M2 20c0-3.6 3.1-6 7-6s7 2.4 7 6" />
        <circle cx="17.5" cy="9" r="2.8" />
        <path d="M18 14.2c2.4.4 4 2.2 4 4.8" />
      </>,
      s
    ),
  trash: (s?: number) => ico(<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6" />, s),
  up: (s?: number) => ico(<path d="M12 19V5M5 12l7-7 7 7" />, s),
  down: (s?: number) => ico(<path d="M12 5v14M19 12l-7 7-7-7" />, s),
  refresh: (s?: number) => ico(<path d="M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5" />, s),
  logout: (s?: number) => ico(<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />, s),
  pause: (s?: number) => ico(<path d="M10 4H6v16h4zM18 4h-4v16h4z" />, s),
  check: (s?: number) => ico(<path d="M20 6 9 17l-5-5" />, s),
  chevron: (s?: number) => ico(<path d="m6 9 6 6 6-6" />, s),
  plus: (s?: number) => ico(<path d="M12 5v14M5 12h14" />, s),
  folder: (s?: number) => ico(<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />, s),
  shield: (s?: number) => ico(<path d="M12 3 4 6v6c0 5 3.4 8.4 8 9 4.6-.6 8-4 8-9V6z" />, s),
  pencil: (s?: number) => ico(<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />, s),
  clip: (s?: number) => ico(<path d="m21.4 11.6-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5" />, s)
}

// ------------------------------------------------------------------ controles

/** Chave liga/desliga (como nas configurações do Claude). */
export function Toggle({
  checked,
  onChange,
  disabled,
  color = 'claude'
}: {
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
  color?: 'claude' | 'gpt'
}): React.JSX.Element {
  const on = color === 'gpt' ? 'bg-gpt' : 'bg-claude'
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition disabled:opacity-50 ${checked ? on : 'bg-line'}`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${checked ? 'left-[18px]' : 'left-0.5'}`} />
    </button>
  )
}

/** Linha de configuração: título + descrição à esquerda, controle à direita. */
export function SettingRow({ title, description, children }: { title: ReactNode; description?: ReactNode; children: ReactNode }): React.JSX.Element {
  return (
    <div className="flex items-center gap-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px]">{title}</div>
        {description && <div className="mt-0.5 text-[12px] text-muted">{description}</div>}
      </div>
      {children}
    </div>
  )
}

/** Bloco com título, para separar grupos de opções. */
export function Section({ title, description, children, right }: { title: string; description?: ReactNode; children: ReactNode; right?: ReactNode }): React.JSX.Element {
  return (
    <section className="rounded-xl border border-line bg-panel">
      <div className="flex items-center gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-medium">{title}</div>
          {description && <div className="mt-0.5 text-[12px] text-muted">{description}</div>}
        </div>
        {right}
      </div>
      <div className="divide-y divide-line px-4">{children}</div>
    </section>
  )
}

/**
 * Tipo de conta: Business (ícone de grupo) ou Pessoal (ícone de uma pessoa).
 * O tipo sem login fica desabilitado. size="sm" é a versão da barra lateral.
 */
export function KindRadio({
  active,
  business,
  personal,
  onPick,
  waiting,
  size = 'md',
  accent = 'gpt'
}: {
  active: 'business' | 'personal'
  /** Dica de cada opção; null = este e-mail não tem login nesse tipo (fica desabilitado). */
  business: string | null
  personal: string | null
  onPick?: (kind: 'business' | 'personal') => void
  /** Tipo com login em andamento. */
  waiting?: 'business' | 'personal' | null
  size?: 'sm' | 'md'
  accent?: 'claude' | 'gpt'
}): React.JSX.Element {
  const sel = accent === 'claude' ? 'bg-claude/20 text-claude' : 'bg-gpt/20 text-gpt'
  const opt = (k: 'business' | 'personal', icon: ReactNode, label: string, hint: string | null): React.JSX.Element => {
    const selected = k === active
    const off = !selected && (!hint || !onPick)
    return (
      <button
        key={k}
        type="button"
        role="radio"
        aria-checked={selected}
        disabled={off || waiting === k}
        title={selected ? `${label} (em uso)` : hint ?? `Sem login ${label} para este e-mail`}
        onClick={(e) => {
          e.stopPropagation()
          if (!selected && hint) onPick?.(k)
        }}
        className={`flex items-center gap-1.5 rounded-[5px] ${size === 'sm' ? 'px-1 py-px' : 'px-2.5 py-1 text-[12.5px]'} ${
          selected ? sel : off ? 'cursor-not-allowed text-faint opacity-40' : 'text-muted hover:bg-panel2 hover:text-fg'
        }`}
      >
        {size === 'md' && (
          <span className={`flex h-3.5 w-3.5 items-center justify-center rounded-full border ${selected ? 'border-current' : 'border-faint'}`}>
            {selected && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
          </span>
        )}
        {waiting === k ? <Spinner /> : icon}
        {size === 'md' && label}
      </button>
    )
  }
  return (
    <span role="radiogroup" className={`flex shrink-0 rounded-md border border-line ${size === 'sm' ? 'p-px' : 'p-0.5'}`}>
      {opt('business', Icon.group(size === 'sm' ? 11 : 14), 'Business', business)}
      {opt('personal', Icon.person(size === 'sm' ? 11 : 14), 'Pessoal', personal)}
    </span>
  )
}

export interface PickOption<T extends string = string> {
  value: T
  label: string
  description?: string
  /** Texto pequeno ao lado do nome (ex.: "recomendado"). */
  tag?: string
  icon?: ReactNode
  danger?: boolean
  disabled?: boolean
}

const HIDDEN: CSSProperties = { position: 'fixed', top: 0, left: 0, visibility: 'hidden' }

/**
 * Menu flutuante preso a um botão. Abre por cima da página (portal no <body>), então nenhuma
 * caixa com rolagem corta o menu; sobe ou desce conforme o espaço que sobra na janela.
 * fit = limita a altura ao espaço livre (com rolagem dentro do menu).
 */
export function usePopover(placement: 'down' | 'up' = 'down', align: 'left' | 'right' = 'left', fit = true) {
  const [open, setOpenRaw] = useState(false)
  const [style, setStyle] = useState<CSSProperties>(HIDDEN)
  const anchor = useRef<HTMLDivElement>(null)
  const floating = useRef<HTMLDivElement>(null)
  const setOpen = (v: boolean): void => {
    if (v) setStyle(HIDDEN) // mede antes de mostrar
    setOpenRaw(v)
  }

  useLayoutEffect(() => {
    if (!open) return
    const update = (): void => {
      const a = anchor.current?.getBoundingClientRect()
      const f = floating.current
      if (!a || !f) return
      const vw = window.innerWidth
      const vh = window.innerHeight
      const gap = 4
      const pad = 8
      const below = vh - a.bottom - gap - pad
      const above = a.top - gap - pad
      const h = f.scrollHeight
      let up = placement === 'up'
      if (up && h > above && below > above) up = false
      else if (!up && h > below && above > below) up = true
      const w = f.offsetWidth
      const left = Math.max(pad, Math.min(align === 'right' ? a.right - w : a.left, vw - w - pad))
      setStyle({
        position: 'fixed',
        left,
        ...(up ? { bottom: vh - a.top + gap } : { top: a.bottom + gap }),
        ...(fit ? { maxHeight: up ? above : below } : {})
      })
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, placement, align, fit])

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent): void => {
      const t = e.target as Node
      if (!anchor.current?.contains(t) && !floating.current?.contains(t)) setOpen(false)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  const portal = (node: ReactNode): ReactNode => (open ? createPortal(node, document.body) : null)
  return { open, setOpen, anchor, floating, style, portal }
}

/** Menu de escolha com nome + descrição em cada opção (no lugar do select de texto puro). */
export function OptionPicker<T extends string>({
  value,
  options,
  onChange,
  title,
  placement = 'down',
  align = 'left',
  width = 'w-80',
  buttonClass = '',
  label,
  visibleCount
}: {
  value: T
  options: PickOption<T>[]
  onChange: (v: T) => void
  title?: string
  placement?: 'down' | 'up'
  align?: 'left' | 'right'
  width?: string
  buttonClass?: string
  /** Texto do botão (padrão: nome da opção escolhida). */
  label?: ReactNode
  /** Mostra só as primeiras N opções (e a escolhida) com "Exibir mais" embaixo. */
  visibleCount?: number
}): React.JSX.Element {
  const pop = usePopover(placement, align)
  const [all, setAll] = useState(false)
  useEffect(() => {
    if (!pop.open) setAll(false)
  }, [pop.open])
  const cur = options.find((o) => o.value === value)
  const shown = all || !visibleCount ? options : options.filter((o, i) => i < visibleCount || o.value === value)
  const more = options.length - shown.length
  return (
    <div ref={pop.anchor} className="relative inline-block">
      <button
        type="button"
        title={title}
        onClick={() => pop.setOpen(!pop.open)}
        className={`inline-flex items-center gap-1.5 rounded-md border border-line bg-panel2 px-2.5 py-1 text-[12.5px] hover:border-faint ${
          cur?.danger ? 'text-danger' : 'text-fg'
        } ${buttonClass}`}
      >
        {cur?.icon}
        <span className="truncate">{label ?? cur?.label ?? value}</span>
        <span className="text-faint">{Icon.chevron(12)}</span>
      </button>
      {pop.portal(
        <div ref={pop.floating} style={pop.style} className={`z-50 ${width} overflow-y-auto rounded-lg border border-line bg-panel p-1 shadow-2xl`}>
          {shown.map((o) => (
            <button
              key={o.value}
              type="button"
              disabled={o.disabled}
              onClick={() => {
                onChange(o.value)
                pop.setOpen(false)
              }}
              className={`flex w-full items-start gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-panel2 disabled:opacity-40 ${o.value === value ? 'bg-panel2/60' : ''}`}
            >
              <span className="mt-0.5 w-3.5 shrink-0 text-claude">{o.value === value && Icon.check(13)}</span>
              {o.icon && <span className="mt-0.5 shrink-0 text-muted">{o.icon}</span>}
              <span className="min-w-0 flex-1">
                <span className={`block text-[13px] ${o.danger ? 'text-danger' : 'text-fg'}`}>
                  {o.label}
                  {o.tag && <span className="ml-1.5 rounded bg-panel2 px-1 py-px text-[10.5px] text-muted">{o.tag}</span>}
                </span>
                {o.description && <span className="block text-[11.5px] leading-snug text-muted">{o.description}</span>}
              </span>
            </button>
          ))}
          {more > 0 && <ShowMore count={more} onClick={() => setAll(true)} />}
        </div>
      )}
    </div>
  )
}

/** Linha "Exibir mais" no fim de uma lista resumida. */
export function ShowMore({ count, onClick }: { count: number; onClick: () => void }): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mt-1 flex w-full items-center justify-center gap-1 rounded-md border-t border-line px-2.5 pb-1 pt-2 text-[12px] text-muted hover:text-fg"
    >
      Exibir mais ({count}) {Icon.chevron(12)}
    </button>
  )
}

/** Opções lado a lado como cartões (escolha única), com ícone e descrição. */
export function ChoiceCards<T extends string>({
  value,
  options,
  onChange,
  accent = 'claude'
}: {
  value: T
  options: PickOption<T>[]
  onChange: (v: T) => void
  accent?: 'claude' | 'gpt'
}): React.JSX.Element {
  const sel = accent === 'gpt' ? 'border-gpt bg-gpt/10' : 'border-claude bg-claude/10'
  return (
    <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.min(options.length, 3)}, minmax(0, 1fr))` }}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
          className={`rounded-lg border p-3 text-left transition disabled:opacity-50 ${value === o.value ? sel : 'border-line hover:bg-panel2'}`}
        >
          <div className={`flex items-center gap-1.5 text-[13px] font-medium ${o.danger ? 'text-danger' : ''}`}>
            {o.icon}
            {o.label}
            {o.tag && <span className="ml-auto rounded bg-panel2 px-1 py-px text-[10.5px] font-normal text-muted">{o.tag}</span>}
          </div>
          {o.description && <div className="mt-1 text-[11.5px] leading-snug text-muted">{o.description}</div>}
        </button>
      ))}
    </div>
  )
}
