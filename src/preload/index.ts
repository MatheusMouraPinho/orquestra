import { contextBridge, ipcRenderer } from 'electron'
import type { OrquestraApi } from '../shared/types'

function on<T extends unknown[]>(channel: string, cb: (...args: T) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, ...args: unknown[]): void => cb(...(args as T))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: OrquestraApi = {
  listConversations: () => ipcRenderer.invoke('conv:list'),
  getConversation: (id) => ipcRenderer.invoke('conv:get', id),
  createConversation: (input) => ipcRenderer.invoke('conv:create', input),
  deleteConversation: (id) => ipcRenderer.invoke('conv:delete', id),
  renameConversation: (id, title) => ipcRenderer.invoke('conv:rename', id, title),
  updateConversation: (id, patch) => ipcRenderer.invoke('conv:update', id, patch),
  send: (id, text, images) => ipcRenderer.invoke('conv:send', id, text, images),
  readAttachment: (path) => ipcRenderer.invoke('att:read', path),
  stop: (id) => ipcRenderer.invoke('conv:stop', id),
  sendNow: (id, itemId) => ipcRenderer.invoke('conv:sendNow', id, itemId),
  stopTask: (id, taskId) => ipcRenderer.invoke('conv:stopTask', id, taskId),
  isBusy: (id) => ipcRenderer.invoke('conv:busy', id),
  onEvent: (cb) => on('chat:event', cb),

  onPermission: (cb) => on('permission:request', cb),
  onPermissionResolved: (cb) => on('permission:resolved', cb),
  answerPermission: (id, d) => ipcRenderer.invoke('perm:answer', id, d),

  listAccounts: () => ipcRenderer.invoke('acc:list'),
  addAccount: (pairFor) => ipcRenderer.invoke('acc:add', pairFor),
  loginAccount: (id, kind) => ipcRenderer.invoke('acc:login', id, kind),
  cancelLogin: (id) => ipcRenderer.invoke('acc:cancelLogin', id),
  switchAccount: (id) => ipcRenderer.invoke('acc:switch', id),
  logoutAccount: (id) => ipcRenderer.invoke('acc:logout', id),
  removeAccount: (id) => ipcRenderer.invoke('acc:remove', id),
  moveAccount: (id, dir) => ipcRenderer.invoke('acc:move', id, dir),
  refreshAccount: (id) => ipcRenderer.invoke('acc:refresh', id),
  setAccountLimited: (id, limited) => ipcRenderer.invoke('acc:limited', id, limited),
  setAccountPaused: (id, paused) => ipcRenderer.invoke('acc:paused', id, paused),
  renameAccount: (id, name) => ipcRenderer.invoke('acc:rename', id, name),
  onAccountsChanged: (cb) => on('accounts:changed', cb),
  refreshAllAccounts: () => ipcRenderer.invoke('acc:refreshAll'),
  listCodexModels: () => ipcRenderer.invoke('acc:models'),

  getClaudeUsage: () => ipcRenderer.invoke('claude-usage:get'),
  refreshClaudeUsage: () => ipcRenderer.invoke('claude-usage:refresh'),
  onClaudeUsage: (cb) => on('claude-usage:changed', cb),

  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  getStatus: () => ipcRenderer.invoke('status:get'),
  claudeLogin: () => ipcRenderer.invoke('claude:login'),
  claudeLogout: () => ipcRenderer.invoke('claude:logout'),
  getRuntime: () => ipcRenderer.invoke('runtime:get'),
  checkRuntime: () => ipcRenderer.invoke('runtime:check'),
  downloadRuntime: (kind) => ipcRenderer.invoke('runtime:download', kind),
  onRuntime: (cb) => on('runtime:changed', cb),
  pickFolder: (defaultPath) => ipcRenderer.invoke('dialog:folder', defaultPath),
  openExternal: (url) => ipcRenderer.invoke('shell:open', url)
}

contextBridge.exposeInMainWorld('api', api)
