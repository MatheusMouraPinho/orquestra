import { app, BrowserWindow, dialog, Menu, shell } from 'electron'
import { dirname, join } from 'node:path'
import { existsSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import icon from '../../build/icon.ico?asset'
import { configureDataDir } from './paths'
import { registerIpc } from './ipc'
import { flushAll } from './store/conversations'
import { disposeAll } from './sessions'
import { cleanupAccountFolders, refreshAll, rewriteAccountConfigs, stopAllHosts } from './codex/accounts'
import { runSelfTest } from './selftest'
import { refreshClaudeUsage } from './claude/usage'
import { onRuntimeChange, refreshRuntime, updateDownloaded } from './runtime'
import { DEMO } from './demo'

const here = fileURLToPath(new URL('.', import.meta.url))

configureDataDir()

if (!app.requestSingleInstanceLock()) {
  app.quit()
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 820,
    minHeight: 560,
    show: false,
    title: 'Orquestra',
    // ícone da janela e da barra de tarefas (também rodando da pasta do projeto, com o electron.exe)
    icon,
    backgroundColor: '#1a1a19',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(here, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  win.once('ready-to-show', () => win.show())
  win.webContents.on('context-menu', (_event, params) => {
    if (!params.selectionText || params.isEditable) return
    Menu.buildFromTemplate([{ role: 'copy', label: 'Copiar' }]).popup({ window: win })
  })
  // Links externos abrem no navegador padrão
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('http://localhost') && !url.startsWith('file://')) {
      e.preventDefault()
      if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    }
  })

  // Erros do renderer também no terminal (diagnóstico)
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 'warning') console.log(`[renderer ${e.level}] ${e.message}`)
  })
  win.webContents.on('render-process-gone', (_e, d) => console.log('[renderer] encerrou:', d.reason))

  // ORQUESTRA_SNAPSHOT=caminho.png salva uma captura da janela alguns segundos após abrir (diagnóstico)
  const snap = process.env.ORQUESTRA_SNAPSHOT
  if (snap) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        // ORQUESTRA_SNAPSHOT_JS: script rodado na janela antes da captura (ex.: abrir um card)
        const js = process.env.ORQUESTRA_SNAPSHOT_JS
        if (js) {
          await win.webContents.executeJavaScript(js).catch((e) => console.log('[snapshot] script falhou:', e))
          await new Promise((r) => setTimeout(r, 800))
        }
        const img = await win.webContents.capturePage()
        writeFileSync(snap, img.toPNG())
        console.log('[snapshot] salvo em', snap)
      }, Number(process.env.ORQUESTRA_SNAPSHOT_DELAY ?? 4000))
    })
  }

  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(here, '../renderer/index.html'))
  return win
}

app.on('second-instance', () => {
  const w = BrowserWindow.getAllWindows()[0]
  if (w) {
    if (w.isMinimized()) w.restore()
    w.focus()
  }
})

app.whenReady().then(() => {
  // ID do app na barra de tarefas só na versão instalada, cujo atalho tem esse ID e aponta para este exe.
  // Na zip e rodando do projeto fica sem: um atalho do instalador com o mesmo ID apontando para um exe
  // que não existe mais (desinstalado ou pasta movida) deixava o ícone da barra em branco.
  if (existsSync(join(dirname(process.execPath), 'Uninstall Orquestra.exe'))) app.setAppUserModelId('com.orquestra.app')
  registerIpc()
  // Procura o Claude Code e o Codex instalados no PC (não vêm dentro do app)
  void refreshRuntime()
  const selftest = process.env.ORQUESTRA_SELFTEST
  if (selftest) {
    void runSelfTest(selftest)
    return
  }
  createWindow()
  // demonstração: só os dados de exemplo (nada de login, limites ou atualização de verdade)
  if (DEMO) return
  // Atualiza status/limites das contas (Codex e Claude) em segundo plano
  const refreshLimits = (): void => {
    void refreshAll()
    void refreshClaudeUsage().catch(() => undefined)
  }
  // Antes de abrir os processos das contas: apaga pastas que sobraram de contas removidas
  void cleanupAccountFolders().finally(() => {
    // config.toml das contas em dia com esta versão (pastas extras liberadas no sandbox)
    rewriteAccountConfigs(false)
    refreshLimits()
  })
  setInterval(refreshLimits, 5 * 60_000)
  // Cópia do Claude Code/Codex baixada pelo app: atualiza ao abrir e a cada 12 h
  void updateDownloaded()
  setInterval(() => void updateDownloaded(), 12 * 60 * 60_000)
  // Achou/baixou um Claude Code ou Codex: relê login e limites
  onRuntimeChange((kind) => {
    if (kind === 'claude') void refreshClaudeUsage().catch(() => undefined)
    else void refreshAll()
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

let quitting = false
let flushed = false
app.on('before-quit', (event) => {
  if (flushed) return
  event.preventDefault()
  if (quitting) return
  quitting = true
  disposeAll()
  stopAllHosts()
  void (async () => {
    for (;;) {
      try {
        await flushAll()
        break
      } catch (error) {
        const { response } = await dialog.showMessageBox({
          type: 'warning',
          message: 'Não foi possível salvar as últimas alterações da conversa.',
          detail: String(error),
          buttons: ['Tentar novamente', 'Sair sem salvar'],
          cancelId: 0
        })
        if (response === 1) break
      }
    }
    flushed = true
    app.quit()
  })()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
