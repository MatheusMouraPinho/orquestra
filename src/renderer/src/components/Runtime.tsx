import { useState } from 'react'
import type { RuntimeInfo, RuntimeKind, RuntimeSource, RuntimeStatus } from '@shared/types'
import { useStore } from '../store'
import { Button, Spinner } from './ui'

export const RUNTIME_NAME: Record<RuntimeKind, string> = { claude: 'Claude Code', codex: 'Codex' }

export const SOURCE_LABEL: Record<RuntimeSource, string> = {
  pc: 'instalado no PC',
  app: 'baixado pelo app',
  manual: 'caminho manual',
  dev: 'do projeto'
}

function mb(bytes: number): string {
  return `${Math.round(bytes / 1_048_576)} MB`
}

/** Barra de download (nada quando não está baixando). */
export function DownloadProgress({ info }: { info: RuntimeInfo }): React.JSX.Element | null {
  const d = info.download
  if (!d) return null
  const pct = d.total ? Math.min(100, (d.received / d.total) * 100) : null
  return (
    <div className="mt-2 text-[12px] text-muted">
      <div className="flex items-center gap-2">
        <Spinner />
        {d.received === 0
          ? 'Preparando o download…'
          : pct === 100
            ? 'Instalando…'
            : `Baixando ${mb(d.received)}${d.total ? ` de ${mb(d.total)}` : ''}`}
      </div>
      {pct != null && pct < 100 && (
        <div className="mt-1.5 h-1 w-full max-w-xs overflow-hidden rounded bg-line">
          <div className="h-full bg-claude" style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  )
}

/** Aviso quando o Claude Code ou o Codex não está no PC, com botão para baixar. */
export default function RuntimeBanner({ kinds }: { kinds: RuntimeKind[] }): React.JSX.Element | null {
  const runtime = useStore((s) => s.runtime)
  const [checking, setChecking] = useState(false)
  if (!runtime?.checked) return null
  const missing = kinds.filter((k) => !runtime[k].path)
  if (!missing.length) return null
  const check = async (): Promise<void> => {
    setChecking(true)
    await window.api.checkRuntime().catch(() => undefined)
    setChecking(false)
  }
  return (
    <>
      {missing.map((k) => {
        const info = runtime[k]
        return (
          <div key={k} className="mx-auto my-3 max-w-3xl rounded-lg border border-warn/40 bg-warn/10 px-4 py-3 text-[13px]">
            <div className="font-medium text-warn">{RUNTIME_NAME[k]} não encontrado neste PC</div>
            <div className="mt-1 text-muted">
              O Orquestra usa o {RUNTIME_NAME[k]} instalado no PC. Baixe aqui (do npm oficial) ou instale e clique em <b>Procurar de novo</b>.
            </div>
            {info.error && <div className="mt-1.5 text-[12px] text-danger">Download falhou: {info.error}</div>}
            {info.download ? (
              <DownloadProgress info={info} />
            ) : (
              <div className="mt-2 flex gap-2">
                <Button variant="primary" onClick={() => void window.api.downloadRuntime(k)}>
                  {info.error ? 'Tentar de novo' : `Baixar o ${RUNTIME_NAME[k]}`}
                </Button>
                <Button onClick={() => void check()} disabled={checking}>
                  {checking && <Spinner />} Procurar de novo
                </Button>
              </div>
            )}
          </div>
        )
      })}
    </>
  )
}

function fixPrompt(kind: RuntimeKind, error: string, rt: RuntimeStatus | null): string {
  const line = (k: RuntimeKind): string => {
    const i = rt?.[k]
    if (!i?.path) return `- ${RUNTIME_NAME[k]}: não encontrado (testado com ${i?.tested ?? '?'})`
    return `- ${RUNTIME_NAME[k]}: ${i.version ?? '?'} em uso, ${SOURCE_LABEL[i.source ?? 'pc']} (testado com ${i.tested})`
  }
  return [
    `O Orquestra deu este erro com o ${RUNTIME_NAME[kind]} (provavelmente mudou algo num update):`,
    '',
    error,
    '',
    'Versões:',
    line('claude'),
    line('codex'),
    '',
    'Nesta pasta está o código do Orquestra. Ache a causa, conserte e rode "npm run typecheck" e "npm run build" para conferir.'
  ].join('\n')
}

/**
 * Botões no aviso de erro do Claude Code/Codex: baixar (se não tem) ou copiar o erro,
 * com as versões, para colar no Claude Code aberto na pasta do código do Orquestra.
 */
export function RuntimeFix({ kind, error }: { kind: RuntimeKind; error: string }): React.JSX.Element | null {
  const runtime = useStore((s) => s.runtime)
  const [copied, setCopied] = useState(false)
  const [asked, setAsked] = useState(false)
  const info = runtime?.[kind]
  if (!info) return null
  const copy = async (): Promise<void> => {
    await navigator.clipboard.writeText(fixPrompt(kind, error, runtime))
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }
  const download = (): void => {
    setAsked(true)
    void window.api.downloadRuntime(kind)
  }
  return (
    <div className="mt-2 text-fg">
      {info.download ? (
        <DownloadProgress info={info} />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {!info.path && <Button onClick={download}>Baixar o {RUNTIME_NAME[kind]}</Button>}
          {info.path && (
            <Button onClick={() => void copy()} title="Copia o erro e as versões, pronto para colar no Claude Code aberto na pasta do código do Orquestra">
              {copied ? 'Copiado' : 'Copiar erro'}
            </Button>
          )}
          {asked && !info.error && info.path && <span className="text-[12px] text-muted">Pronto. Mande a mensagem de novo.</span>}
        </div>
      )}
      {asked && info.error && <div className="mt-1.5 text-[12px] text-danger">Download falhou: {info.error}</div>}
    </div>
  )
}
