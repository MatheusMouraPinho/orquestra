import { useEffect } from 'react'
import { useStore } from './store'
import Sidebar from './components/Sidebar'
import ChatView from './components/ChatView'
import NewChat from './components/NewChat'
import AccountsPage from './components/AccountsPage'
import SettingsPage from './components/SettingsPage'
import PermissionDialog from './components/PermissionDialog'

export default function App(): React.JSX.Element {
  const view = useStore((s) => s.view)
  const init = useStore((s) => s.init)
  const settings = useStore((s) => s.settings)

  useEffect(() => {
    void init()
  }, [init])

  return (
    <div className="flex h-full">
      <Sidebar />
      <main className="flex min-w-0 flex-1 flex-col">
        {!settings ? (
          <div className="m-auto text-muted">Carregando…</div>
        ) : view === 'chat' ? (
          <ChatView />
        ) : view === 'new' ? (
          <NewChat />
        ) : view === 'accounts' ? (
          <AccountsPage />
        ) : (
          <SettingsPage />
        )}
      </main>
      <PermissionDialog />
    </div>
  )
}
