import { useState } from 'react'
import { useStore } from '../store'
import { Button, Spinner } from './ui'

/** Aviso quando o Claude Code não está logado na assinatura. */
export default function ClaudeAuthBanner(): React.JSX.Element | null {
  const claudeUsage = useStore((s) => s.claudeUsage)
  const loadStatus = useStore((s) => s.loadStatus)
  const runtime = useStore((s) => s.runtime)
  const [checking, setChecking] = useState(false)
  const [opened, setOpened] = useState(false)
  // Só depois da primeira consulta (evita piscar o aviso ao abrir o app)
  if (!claudeUsage?.authChecked || claudeUsage.loggedIn) return null
  // sem o Claude Code no PC quem avisa é o RuntimeBanner
  if (!runtime?.claude.path) return null

  const check = async (): Promise<void> => {
    setChecking(true)
    await Promise.all([loadStatus(), window.api.refreshClaudeUsage().catch(() => undefined)])
    setChecking(false)
  }

  return (
    <div className="mx-auto my-3 max-w-3xl rounded-lg border border-claude/40 bg-claude/10 px-4 py-3 text-[13px]">
      <div className="font-medium text-claude">O Claude não está logado</div>
      <div className="mt-1 text-muted">
        O Orquestra usa o Claude Code com a sua assinatura. Clique em <b>Fazer login no Claude</b>: abre uma janela de terminal e o navegador para você
        entrar na sua conta. Quando terminar, clique em <b>Verificar</b>.
      </div>
      <div className="mt-2 flex gap-2">
        <Button
          variant="primary"
          onClick={async () => {
            await window.api.claudeLogin()
            setOpened(true)
          }}
        >
          Fazer login no Claude
        </Button>
        <Button onClick={() => void check()}>{checking ? <Spinner /> : null} Verificar</Button>
        {opened && <span className="self-center text-[12px] text-faint">Janela de login aberta — conclua no navegador.</span>}
      </div>
    </div>
  )
}
