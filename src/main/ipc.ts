import { app, dialog, ipcMain, shell, BrowserWindow } from 'electron'
import type { AppSettings, ConversationMeta, NewConversationInput, PermissionDecision, RuntimeKind, StatusInfo } from '../shared/types'
import * as store from './store/conversations'
import { answerPermission, emit, pendingPermissions } from './bus'
import { disposeSession, getSession, isBusy, onMetaChanged } from './sessions'
import { ClaudeSession } from './claude/claudeSession'
import * as accounts from './codex/accounts'
import { getSettings, setSettings } from './settings'
import { dataDir } from './paths'
import { readImage, removeAttachments, saveImages } from './attachments'
import { downloadRuntime, refreshRuntime, runtimeReady, runtimeStatus } from './runtime'
import { claudeAuthStatus, claudeLogin, claudeLogout, getClaudeUsage, refreshClaudeUsage } from './claude/usage'


function handle(channel: string, fn: (...args: any[]) => unknown): void {
  ipcMain.handle(channel, async (_e, ...args) => fn(...args))
}

export function registerIpc(): void {
  // ---------------------------------------------------------- conversas
  handle('conv:list', () => store.listConversations())
  handle('conv:get', (id: string) => store.getConversation(id))
  handle('conv:create', (input: NewConversationInput) => {
    const c = store.createConversation(input)
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { items, ...meta } = c
    return meta
  })
  handle('conv:delete', async (id: string) => {
    disposeSession(id)
    await store.deleteConversation(id)
    removeAttachments(id)
  })
  handle('conv:rename', (id: string, title: string) => {
    emit(id, { type: 'meta', patch: { title } })
  })
  handle('conv:update', async (id: string, patch: Partial<ConversationMeta>) => {
    const prev = store.getConversation(id)
    if (!prev) return null
    // (no GPT, trocar de conta faz o próximo turno abrir um thread novo com o histórico resumido)
    emit(id, { type: 'meta', patch })
    const next = store.getConversation(id)
    if (!next) return null
    await onMetaChanged(prev, next)
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { items, ...meta } = next
    return meta
  })
  handle('conv:send', async (id: string, text: string, images?: string[]) => {
    const s = getSession(id)
    // prints colados/anexados: ficam gravados com a conversa (o Claude recebe a imagem, o Codex o arquivo)
    let paths: string[]
    try {
      paths = saveImages(id, images)
    } catch (e) {
      emit(id, { type: 'item-add', item: { kind: 'notice', id: `err-${Date.now()}`, level: 'error', text: (e as Error).message } })
      return
    }
    // não bloqueia o IPC até o fim do turno
    void s.send(text, paths).catch((e: Error) =>
      emit(id, { type: 'item-add', item: { kind: 'notice', id: `err-${Date.now()}`, level: 'error', text: e.message, fix: (e as any).fix } })
    )
  })
  handle('att:read', (path: string) => readImage(path))
  handle('conv:stop', async (id: string) => {
    await getSession(id).stop()
  })
  handle('conv:sendNow', async (id: string, itemId: string) => {
    await getSession(id).sendNow(itemId)
  })
  handle('conv:stopTask', async (id: string, taskId: string) => {
    const s = getSession(id)
    if (s instanceof ClaudeSession) await s.stopTask(taskId)
  })
  handle('conv:busy', (id: string) => isBusy(id))

  // ---------------------------------------------------------- permissões
  handle('perm:answer', (id: string, d: PermissionDecision) => answerPermission(id, d))
  handle('perm:pending', () => pendingPermissions())

  // ---------------------------------------------------------- contas Codex
  handle('acc:list', () => accounts.listAccounts())
  handle('acc:add', (pairFor?: string | null) => accounts.addAccount(pairFor))
  handle('acc:login', (id: string, kind?: 'business' | 'personal' | null) =>
    accounts.loginAccount(id, kind === 'business' || kind === 'personal' ? kind : null)
  )
  handle('acc:cancelLogin', (id: string) => accounts.cancelLogin(id))
  handle('acc:switch', (id: string) => accounts.switchAccount(id))
  handle('acc:logout', (id: string) => accounts.logoutAccount(id))
  handle('acc:remove', (id: string) => accounts.removeAccount(id))
  handle('acc:move', (id: string, dir: -1 | 1) => accounts.moveAccount(id, dir))
  handle('acc:refresh', (id: string) => accounts.refreshAccount(id))
  handle('acc:rename', (id: string, name: string) => accounts.renameAccount(id, String(name ?? '')))
  handle('acc:limited', (id: string, limited: boolean) =>
    accounts.setLimited(id, limited ? Date.now() + 60 * 60_000 : null)
  )
  handle('acc:paused', (id: string, paused: boolean) => accounts.setPaused(id, !!paused))
  handle('acc:models', () => accounts.listCodexModels())
  handle('acc:refreshAll', () => accounts.refreshAll())

  // ---------------------------------------------------------- limites do Claude
  handle('claude-usage:get', () => getClaudeUsage())
  handle('claude-usage:refresh', () => refreshClaudeUsage())

  // ---------------------------------------------------------- configurações / sistema
  handle('settings:get', () => getSettings())
  handle('settings:set', (patch: Partial<AppSettings>) => {
    const prev = getSettings()
    const next = setSettings(patch)
    if (prev.windowsSandbox !== next.windowsSandbox) accounts.rewriteAccountConfigs()
    else if (
      prev.unrealWritableRoots !== next.unrealWritableRoots ||
      JSON.stringify(prev.extraWritableRoots) !== JSON.stringify(next.extraWritableRoots)
    ) {
      accounts.rewriteAccountConfigs(false)
    }
    if (prev.claudePath !== next.claudePath || prev.codexPath !== next.codexPath) void refreshRuntime()
    return next
  })
  handle('status:get', async (): Promise<StatusInfo> => {
    await runtimeReady()
    const rt = runtimeStatus()
    const auth = await claudeAuthStatus()
    return {
      codexPath: rt.codex.path,
      codexVersion: rt.codex.version,
      claudePath: rt.claude.path,
      claudeVersion: rt.claude.version,
      claudeLoggedIn: !!auth.loggedIn,
      claudeAuthMethod: auth.authMethod ?? null,
      dataDir: dataDir(),
      appVersion: app.getVersion()
    }
  })
  // ---------------------------------------------------------- Claude Code / Codex no PC
  handle('runtime:get', () => runtimeStatus())
  handle('runtime:check', () => refreshRuntime())
  handle('runtime:download', (kind: RuntimeKind) => downloadRuntime(kind))
  handle('claude:login', () => claudeLogin())
  handle('claude:logout', () => claudeLogout())
  handle('dialog:folder', async (defaultPath?: string) => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath })
    return r.canceled ? null : r.filePaths[0]
  })
  handle('shell:open', (url: string) => {
    if (/^https?:\/\//.test(url)) return shell.openExternal(url)
    return undefined
  })
}
