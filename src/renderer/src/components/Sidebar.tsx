import { useStore } from '../store'
import { Spinner } from './ui'
import LimitsPanel from './LimitsPanel'

export default function Sidebar(): React.JSX.Element {
  const conversations = useStore((s) => s.conversations)
  const currentId = useStore((s) => s.currentId)
  const busy = useStore((s) => s.busy)
  const view = useStore((s) => s.view)
  const setView = useStore((s) => s.setView)
  const open = useStore((s) => s.open)
  const accounts = useStore((s) => s.accounts)
  const status = useStore((s) => s.status)
  const limited = accounts.filter((a) => a.limitedUntil && !a.standby).length

  const remove = async (id: string, title: string): Promise<void> => {
    if (!confirm(`Apagar a conversa "${title}"? Isso remove o histórico salvo no Orquestra.`)) return
    await window.api.deleteConversation(id)
    const s = useStore.getState()
    await s.refreshList()
    if (s.currentId === id) useStore.setState({ currentId: null, current: null, view: 'new' })
  }

  const item = (active: boolean): string =>
    `w-full truncate rounded-md px-2.5 py-1.5 text-left text-[13px] ${active ? 'bg-panel2 text-fg' : 'text-muted hover:bg-panel hover:text-fg'}`

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-side">
      <div className="flex items-center gap-2 pb-2 pl-4 pr-2 pt-4">
        <div className="h-5 w-5 rounded-full bg-gradient-to-br from-claude to-gpt" />
        <span className="text-[15px] font-semibold">Orquestra</span>
        {status?.appVersion && (
          <span className="mt-0.5 text-[11px] text-faint" title="Versão do Orquestra">
            v{status.appVersion}
          </span>
        )}
        <button
          className={`ml-auto flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] ${
            view === 'settings' ? 'bg-panel2 text-fg' : 'text-muted hover:bg-panel hover:text-fg'
          }`}
          onClick={() => setView('settings')}
          title="Configurações"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
          Configurações
        </button>
      </div>
      <div className="px-2">
        <button className={item(view === 'new')} onClick={() => setView('new')}>
          ＋ Nova conversa
        </button>
      </div>
      <div className="mt-3 px-4 text-[11px] font-medium uppercase tracking-wide text-faint">Conversas</div>
      <div className="mt-1 flex-1 space-y-0.5 overflow-y-auto px-2">
        {conversations.map((c) => (
          <div key={c.id} className="group relative">
            <button className={item(view === 'chat' && currentId === c.id) + ' pr-7'} onClick={() => void open(c.id)} title={c.title}>
              <span className="mr-1.5 inline-flex w-3 justify-center align-middle">
                {busy[c.id] ? (
                  <Spinner className={c.provider === 'claude' ? 'text-claude' : 'text-gpt'} />
                ) : (
                  <span className={`inline-block h-2 w-2 rounded-full ${c.provider === 'claude' ? 'bg-claude' : 'bg-gpt'}`} />
                )}
              </span>
              {c.title}
            </button>
            <button
              className="absolute right-1 top-1 hidden rounded px-1.5 text-faint hover:bg-line hover:text-danger group-hover:block"
              title="Apagar conversa"
              onClick={() => void remove(c.id, c.title)}
            >
              ×
            </button>
          </div>
        ))}
        {!conversations.length && <div className="px-2.5 py-2 text-[12.5px] text-faint">Nenhuma conversa ainda.</div>}
      </div>
      <LimitsPanel />
      <div className="border-t border-line p-2">
        <button className={item(view === 'accounts')} onClick={() => setView('accounts')}>
          Contas
          {limited > 0 && <span className="ml-1 text-warn">· {limited} no limite</span>}
        </button>
      </div>
    </aside>
  )
}
