import { app, BrowserWindow, net } from 'electron'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { delimiter, dirname, join, relative, isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import type { RuntimeInfo, RuntimeKind, RuntimeSource, RuntimeStatus } from '../shared/types'
import { dataDir } from './paths'
import { getSettings } from './settings'

/**
 * Claude Code e Codex NÃO vêm dentro do app: usa o que já está instalado no PC (a versão mais nova encontrada).
 * Se não tiver, baixa a mais recente do registro oficial do npm para a pasta de dados
 * (e mantém essa cópia atualizada, porque ela não se atualiza sozinha como a instalada).
 */

// Versões com que o app foi testado (vêm do package.json no build; ver electron.vite.config.ts).
// Só informativo: entram no texto do "Copiar erro".
declare const __TESTED_CLAUDE__: string
declare const __TESTED_CODEX__: string
const TESTED: Record<RuntimeKind, string> = { claude: __TESTED_CLAUDE__, codex: __TESTED_CODEX__ }

const EXE: Record<RuntimeKind, string> = { claude: 'claude.exe', codex: 'codex.exe' }
const REGISTRY = 'https://registry.npmjs.org'
const execFileP = promisify(execFile)
const require_ = createRequire(import.meta.url)

interface Candidate {
  path: string
  source: RuntimeSource
}

const state: Record<RuntimeKind, RuntimeInfo> = {
  claude: blank('claude'),
  codex: blank('codex')
}
let checked = false
let detecting: Promise<void> | null = null
const listeners: Array<(kind: RuntimeKind) => void> = []

function blank(kind: RuntimeKind): RuntimeInfo {
  return { kind, path: null, version: null, source: null, tested: TESTED[kind], download: null, error: null }
}

// ------------------------------------------------------------------ util

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

function subdirs(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => join(root, d.name))
  } catch {
    return []
  }
}

/** Todos os arquivos com este nome até `depth` níveis abaixo de root. */
function findAll(root: string, name: string, depth: number): string[] {
  const out: string[] = []
  const walk = (dir: string, d: number): void => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.isFile() && e.name.toLowerCase() === name) out.push(join(dir, e.name))
    }
    if (d > 0) for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.')) walk(join(dir, e.name), d - 1)
  }
  walk(root, depth)
  return out
}

function inside(p: string, root: string): boolean {
  const r = relative(root, p)
  return !!r && !r.startsWith('..') && !isAbsolute(r)
}

export function runtimeRoot(): string {
  return join(dataDir(), 'runtime')
}

function override(kind: RuntimeKind): string {
  return (kind === 'claude' ? getSettings().claudePath : getSettings().codexPath)?.trim() ?? ''
}

/** Ordena versões x.y.z[-pre] (sem prerelease > com prerelease). */
export function cmpVersion(a: string, b: string): number {
  const split = (v: string): [number[], string[]] => {
    const [main, pre] = v.split('-', 2)
    return [main.split('.').map((n) => Number(n) || 0), pre ? pre.split('.') : []]
  }
  const [am, ap] = split(a)
  const [bm, bp] = split(b)
  for (let i = 0; i < 3; i++) if ((am[i] ?? 0) !== (bm[i] ?? 0)) return (am[i] ?? 0) - (bm[i] ?? 0)
  if (!ap.length || !bp.length) return bp.length - ap.length
  for (let i = 0; i < Math.max(ap.length, bp.length); i++) {
    const x = ap[i]
    const y = bp[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny && Number(x) !== Number(y)) return Number(x) - Number(y)
    if (nx !== ny) return nx ? -1 : 1
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

// ------------------------------------------------------------------ versões (com cache em disco)

let versionCache: Record<string, string | null> | null = null

function cacheFile(): string {
  return join(runtimeRoot(), 'versoes.json')
}

function cacheKey(p: string): string | null {
  try {
    const s = statSync(p)
    return `${p.toLowerCase()}|${s.size}|${Math.round(s.mtimeMs)}`
  } catch {
    return null
  }
}

function versions(): Record<string, string | null> {
  if (!versionCache) {
    try {
      versionCache = JSON.parse(readFileSync(cacheFile(), 'utf8'))
    } catch {
      versionCache = {}
    }
  }
  return versionCache!
}

function saveVersions(): void {
  try {
    mkdirSync(runtimeRoot(), { recursive: true })
    writeFileSync(cacheFile(), JSON.stringify(versions(), null, 1), 'utf8')
  } catch {
    /* só cache */
  }
}

function parseVersion(out: string): string | null {
  return /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(out)?.[1] ?? null
}

/** `<exe> --version` (null = não abriu). */
async function versionOf(p: string): Promise<string | null> {
  const key = cacheKey(p)
  if (!key) return null
  const cache = versions()
  if (key in cache && cache[key]) return cache[key]
  let v: string | null = null
  try {
    const r = await execFileP(p, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 })
    v = parseVersion(r.stdout)
  } catch {
    v = null
  }
  // só guarda quando abriu (uma falha pode ser passageira, ex.: antivírus segurando o arquivo)
  if (v) {
    cache[key] = v
    saveVersions()
  }
  return v
}

// ------------------------------------------------------------------ onde procurar

function fromPath(name: string): string[] {
  return (process.env.PATH ?? '')
    .split(delimiter)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean)
    .map((d) => join(d, name))
}

function candidates(kind: RuntimeKind): Candidate[] {
  const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
  const roaming = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming')
  const exe = EXE[kind]
  const pc: string[] = [...fromPath(exe), join(local, 'Microsoft', 'WinGet', 'Links', exe)]
  if (kind === 'claude') {
    // instalador oficial (install.ps1)
    pc.push(join(homedir(), '.local', 'bin', exe))
    // npm i -g @anthropic-ai/claude-code
    pc.push(...findAll(join(roaming, 'npm', 'node_modules', '@anthropic-ai', 'claude-code'), exe, 5))
    // Claude Code que vem com o app Claude para desktop
    for (const base of [join(roaming, 'Claude'), join(local, 'AnthropicClaude'), ...subdirs(join(local, 'Claude-Data'))]) {
      pc.push(...findAll(join(base, 'claude-code'), exe, 3))
    }
  } else {
    // app Codex para desktop
    for (const d of subdirs(join(local, 'OpenAI', 'Codex', 'bin'))) pc.push(join(d, exe))
    // npm i -g @openai/codex
    pc.push(...findAll(join(roaming, 'npm', 'node_modules', '@openai', 'codex'), exe, 7))
  }
  const list: Candidate[] = pc.map((path) => ({ path, source: 'pc' as const }))
  // baixados pelo Orquestra
  list.push(...findAll(join(runtimeRoot(), kind), exe, 6).map((path) => ({ path, source: 'app' as const })))
  // desenvolvimento: o que o npm install pôs em node_modules
  if (!app.isPackaged) {
    const pkg = kind === 'claude' ? '@anthropic-ai/claude-agent-sdk-win32-x64/package.json' : '@openai/codex-win32-x64/package.json'
    try {
      list.push(...findAll(dirname(require_.resolve(pkg)), exe, 4).map((path) => ({ path, source: 'dev' as const })))
    } catch {
      /* não instalado */
    }
  }
  // sem repetidos (o mesmo arquivo pode aparecer pelo PATH e pela pasta)
  const seen = new Set<string>()
  return list.filter((c) => {
    if (!isFile(c.path)) return false
    let real = c.path
    try {
      real = realpathSync(c.path)
    } catch {
      /* fica o caminho */
    }
    const k = real.toLowerCase()
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

const RANK: Record<RuntimeSource, number> = { manual: 0, pc: 1, app: 2, dev: 3 }

async function detectOne(kind: RuntimeKind): Promise<void> {
  const s = state[kind]
  const before = s.path
  const manual = override(kind)
  if (manual && isFile(manual)) {
    s.path = manual
    s.version = await versionOf(manual)
    s.source = 'manual'
  } else {
    const found = await Promise.all(candidates(kind).map(async (c) => ({ ...c, version: await versionOf(c.path) })))
    const best = found
      .filter((c) => c.version)
      .sort((a, b) => cmpVersion(b.version!, a.version!) || RANK[a.source] - RANK[b.source])[0]
    s.path = best?.path ?? null
    s.version = best?.version ?? null
    s.source = best?.source ?? null
  }
  if (s.path !== before) for (const l of listeners) l(kind)
}

/** Procura de novo o Claude Code e o Codex no PC. */
export function refreshRuntime(): Promise<RuntimeStatus> {
  if (!detecting) {
    detecting = Promise.all([detectOne('claude'), detectOne('codex')])
      .then(() => {
        checked = true
      })
      .finally(() => {
        detecting = null
        broadcast()
      })
  }
  return detecting.then(runtimeStatus)
}

/** Espera a primeira procura terminar. */
export async function runtimeReady(): Promise<void> {
  if (!checked) await refreshRuntime()
}

export function runtimeStatus(): RuntimeStatus {
  return { checked, claude: { ...state.claude }, codex: { ...state.codex } }
}

/** Avisa quando o executável em uso muda (ex.: baixou um novo). */
export function onRuntimeChange(fn: (kind: RuntimeKind) => void): void {
  listeners.push(fn)
}

function broadcast(): void {
  const st = runtimeStatus()
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('runtime:changed', st)
}

/**
 * Executável em uso (síncrono). Antes da primeira procura terminar usa o caminho manual
 * ou o candidato mais novo cuja versão já está no cache.
 */
export function runtimePath(kind: RuntimeKind): string | null {
  const manual = override(kind)
  if (manual && isFile(manual)) return manual
  const p = state[kind].path
  if (p && isFile(p)) return p
  // ainda procurando, ou o arquivo sumiu (ex.: o app desktop atualizou e apagou a versão antiga)
  if (checked) void refreshRuntime()
  const cache = versions()
  const known = candidates(kind)
    .map((c) => ({ ...c, version: cache[cacheKey(c.path) ?? ''] ?? null }))
    .filter((c) => c.version)
    .sort((a, b) => cmpVersion(b.version!, a.version!))
  return known[0]?.path ?? null
}

// ------------------------------------------------------------------ download (npm)

const arch = process.arch === 'arm64' ? 'arm64' : 'x64'

async function getJson(url: string): Promise<any> {
  const r = await net.fetch(url, { headers: { accept: 'application/json' } })
  if (!r.ok) throw new Error(`npm respondeu ${r.status} (${url.replace(REGISTRY, '')})`)
  return r.json()
}

async function latestVersion(kind: RuntimeKind): Promise<string> {
  const pkg = kind === 'claude' ? '@anthropic-ai/claude-code' : '@openai/codex'
  const v = (await getJson(`${REGISTRY}/${pkg}/latest`))?.version
  if (typeof v !== 'string' || !parseVersion(v)) throw new Error('Não consegui ler a versão mais recente no npm.')
  return v
}

function platformUrl(kind: RuntimeKind, version: string): string {
  return kind === 'claude'
    ? `${REGISTRY}/@anthropic-ai/claude-code-win32-${arch}/${version}`
    : `${REGISTRY}/@openai/codex/${version}-win32-${arch}`
}

async function fetchTo(url: string, file: string, integrity: string, progress: (received: number, total: number | null) => void): Promise<void> {
  const r = await net.fetch(url)
  if (!r.ok || !r.body) throw new Error(`Download falhou (HTTP ${r.status}).`)
  const total = Number(r.headers.get('content-length')) || null
  const hash = createHash('sha512')
  const out = createWriteStream(file)
  let failed: Error | null = null
  out.on('error', (e) => (failed = e))
  const reader = r.body.getReader()
  let received = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (failed) throw failed
      hash.update(value)
      received += value.length
      await new Promise<void>((res, rej) => out.write(value, (e) => (e ? rej(e) : res())))
      progress(received, total)
    }
  } finally {
    await new Promise<void>((res) => out.end(() => res()))
  }
  if (failed) throw failed
  if (`sha512-${hash.digest('base64')}` !== integrity) throw new Error('O arquivo baixado não confere com o do npm. Tente de novo.')
}

function tarExe(): string {
  const t = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
  if (!existsSync(t)) throw new Error('tar.exe do Windows não encontrado (precisa do Windows 10 1803 ou mais novo).')
  return t
}

/**
 * Apaga versões baixadas antes que não estão em uso (o Claude Code tem ~400 MB).
 * Renomeia antes de apagar: com o .exe rodando o Windows não deixa renomear, e aí a pasta fica para a próxima
 * (apagar direto removeria os arquivos ao lado de um processo ainda aberto).
 */
function pruneOld(kind: RuntimeKind): void {
  const used = [state[kind].path, override(kind)].filter(Boolean) as string[]
  for (const d of subdirs(join(runtimeRoot(), kind))) {
    if (used.some((u) => inside(u, d))) continue
    const trash = d.endsWith('.apagar') ? d : `${d}.apagar`
    try {
      if (trash !== d) renameSync(d, trash)
      rmSync(trash, { recursive: true, force: true })
    } catch {
      /* em uso: fica para a próxima */
    }
  }
}

const inflight = new Map<RuntimeKind, Promise<void>>()

async function doDownload(kind: RuntimeKind): Promise<void> {
  const s = state[kind]
  s.error = null
  s.download = { received: 0, total: null }
  broadcast()
  const base = join(runtimeRoot(), kind)
  const tmp = join(base, `.baixando-${randomUUID().slice(0, 8)}`)
  let last = 0
  try {
    const version = await latestVersion(kind)
    const dest = join(base, version)
    let exe = findAll(dest, EXE[kind], 6)[0]
    if (!exe || !(await versionOf(exe))) {
      const meta = await getJson(platformUrl(kind, version))
      const url: unknown = meta?.dist?.tarball
      const integrity: unknown = meta?.dist?.integrity
      if (typeof url !== 'string' || !url.startsWith(`${REGISTRY}/`) || typeof integrity !== 'string' || !integrity.startsWith('sha512-')) {
        throw new Error('Resposta inesperada do npm.')
      }
      mkdirSync(tmp, { recursive: true })
      const file = join(tmp, 'pacote.tgz')
      await fetchTo(url, file, integrity, (received, total) => {
        s.download = { received, total }
        if (Date.now() - last > 250) {
          last = Date.now()
          broadcast()
        }
      })
      // terminou de baixar: "Instalando…"
      s.download = { received: s.download?.received ?? 1, total: s.download?.received ?? 1 }
      broadcast()
      await execFileP(tarExe(), ['-xzf', file, '-C', tmp], { windowsHide: true, timeout: 10 * 60_000 })
      rmSync(dest, { recursive: true, force: true })
      renameSync(join(tmp, 'package'), dest)
      exe = findAll(dest, EXE[kind], 6)[0]
      if (!exe) throw new Error(`${EXE[kind]} não veio no pacote.`)
      if (!(await versionOf(exe))) throw new Error(`O ${EXE[kind]} baixado não abriu.`)
    }
    s.download = null
    await detectOne(kind)
    pruneOld(kind)
  } catch (e) {
    s.error = (e as Error).message || String(e)
  } finally {
    s.download = null
    try {
      rmSync(tmp, { recursive: true, force: true })
    } catch {
      /* ignora */
    }
    broadcast()
  }
}

/** Baixa a versão mais recente do npm para a pasta de dados. */
export async function downloadRuntime(kind: RuntimeKind): Promise<RuntimeStatus> {
  let p = inflight.get(kind)
  if (!p) {
    p = doDownload(kind).finally(() => inflight.delete(kind))
    inflight.set(kind, p)
  }
  await p
  return runtimeStatus()
}

/**
 * A cópia baixada pelo app não se atualiza sozinha (a instalada no PC, sim):
 * se saiu versão nova, baixa e passa a usar. Sem internet, fica a atual.
 */
export async function updateDownloaded(): Promise<void> {
  await runtimeReady()
  for (const kind of ['claude', 'codex'] as const) {
    const s = state[kind]
    if (s.source === 'app' && s.version && !inflight.has(kind)) {
      const latest = await latestVersion(kind).catch(() => null)
      if (latest && cmpVersion(latest, s.version) > 0) await downloadRuntime(kind)
    }
    // sobras de atualizações anteriores (pastas que estavam em uso)
    if (!inflight.has(kind)) pruneOld(kind)
  }
}
