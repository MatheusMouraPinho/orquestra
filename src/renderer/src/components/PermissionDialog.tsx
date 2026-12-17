import { useEffect } from 'react'
import type { PermissionDecision } from '@shared/types'
import { useStore } from '../store'
import { Badge, Button } from './ui'

export default function PermissionDialog(): React.JSX.Element | null {
  const permissions = useStore((s) => s.permissions)
  const conversations = useStore((s) => s.conversations)
  const open = useStore((s) => s.open)
  const req = permissions[0]

  useEffect(() => {
    if (!req) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') void answer('deny')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!req) return null
  const conv = conversations.find((c) => c.id === req.conversationId)

  async function answer(d: PermissionDecision): Promise<void> {
    await window.api.answerPermission(req!.id, d)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6">
      <div className="w-full max-w-xl rounded-2xl border border-line bg-panel shadow-2xl">
        <div className="flex items-center gap-2 border-b border-line px-5 py-3">
          <span className="font-medium">Permissão necessária</span>
          {req.provider === 'claude' ? <Badge color="claude">Claude</Badge> : <Badge color="gpt">GPT</Badge>}
          <Badge>{req.toolName}</Badge>
          {permissions.length > 1 && <span className="ml-auto text-[12px] text-faint">+{permissions.length - 1} na fila</span>}
        </div>
        <div className="space-y-3 px-5 py-4">
          {conv && (
            <button className="text-[12px] text-faint hover:text-muted" onClick={() => void open(conv.id)}>
              Conversa: {conv.title}
            </button>
          )}
          <div className="whitespace-pre-wrap break-all rounded-md bg-[#161615] p-3 font-mono text-[12.5px]">{req.title}</div>
          {req.detail && (
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md bg-panel2 p-3 text-[12px] text-muted">{req.detail}</pre>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
          <Button variant="danger" onClick={() => void answer('deny')}>
            Negar (Esc)
          </Button>
          {req.canAlways && <Button onClick={() => void answer('allow-always')}>Sempre nesta conversa</Button>}
          <Button variant="primary" autoFocus onClick={() => void answer('allow')}>
            Permitir
          </Button>
        </div>
      </div>
    </div>
  )
}
