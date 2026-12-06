import { app } from 'electron'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Pasta de dados (conversas, contas Codex, cache do Chromium).
 * Padrão do Windows (%APPDATA%\Orquestra), exceto:
 *  - ORQUESTRA_DATA definida: usa ela;
 *  - app rodando do disco D (ou dados já existentes em D:\Orquestra\dados): fica em D:\Orquestra\dados.
 * Precisa ser chamada antes do app ficar pronto.
 */
export function configureDataDir(): void {
  const onD = 'D:\\Orquestra\\dados'
  const target =
    process.env.ORQUESTRA_DATA || (/^d:/i.test(process.execPath) || existsSync(onD) ? onD : null)
  if (!target) return
  try {
    mkdirSync(target, { recursive: true })
    app.setPath('userData', target)
  } catch {
    /* disco sem escrita (ex.: leitor de CD como D:): fica na pasta padrão */
  }
}

export function dataDir(): string {
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function conversationsDir(): string {
  const dir = join(dataDir(), 'conversations')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function accountsDir(): string {
  const dir = join(dataDir(), 'codex-accounts')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function settingsFile(): string {
  return join(dataDir(), 'settings.json')
}

export function accountsFile(): string {
  return join(dataDir(), 'accounts.json')
}
