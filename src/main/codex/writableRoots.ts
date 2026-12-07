import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { getSettings } from '../settings'

/**
 * Pastas fora do projeto em que os comandos dos agentes GPT podem gravar (sandbox workspace-write).
 *
 * O sandbox do Codex só deixa gravar na pasta do projeto e no TEMP. Ferramentas de build gravam
 * cache e log em outros lugares; a Unreal é o caso que mais aparece: sem gravar o Trace.uba em
 * %LOCALAPPDATA%\UnrealBuildTool o UnrealBuildTool (dotnet.exe) morre com exceção não tratada e o
 * Windows abre a janela "Erro de Aplicativo", que trava o subagente até alguém clicar em OK.
 *
 * Cada pasta liberada custa ~25 ms em todo comando (o sandbox confere as permissões de cada uma;
 * medido no Codex 0.174: 12 pastas = +330 ms por comando). Por isso as da Unreal só entram quando a
 * pasta da conversa é (ou tem) um projeto da Unreal, e só as da engine desse projeto. Vão por thread
 * (override do thread/start), não no config.toml da conta.
 */

const PROGRAM_DATA = process.env.ProgramData ?? process.env.PROGRAMDATA ?? 'C:\\ProgramData'

/** Pastas de cache e log da Unreal que não dependem da engine (UBT, UBA, DDC). */
function unrealCommonRoots(): string[] {
  const env = process.env
  const out: string[] = []
  const local = env.LOCALAPPDATA
  const roaming = env.APPDATA
  if (local) out.push(join(local, 'UnrealBuildTool'), join(local, 'UnrealEngine'), join(local, 'UnrealHeaderTool'))
  if (roaming) out.push(join(roaming, 'Unreal Engine'))
  out.push(join(PROGRAM_DATA, 'Epic', 'UnrealBuildAccelerator'))
  // DDC e Zen redirecionados por variável de ambiente (ex.: para outro disco)
  for (const k of ['UE-LocalDataCachePath', 'UE-ZenDataPath', 'UE-SharedDataCachePath']) {
    const v = env[k]
    if (v && /^[a-z]:\\/i.test(v)) out.push(v)
  }
  return out
}

/** Pastas de dados de uma engine (o UBT grava o cache em Engine\Saved\UnrealBuildTool). */
function engineDataRoots(engineRoot: string): string[] {
  return ['Saved', 'Intermediate', 'DerivedDataCache'].map((sub) => join(engineRoot, 'Engine', sub))
}

/** Todas as pastas da Unreal deste PC (para mostrar nas Configurações). */
export function unrealWritableRoots(): string[] {
  return dedupeExisting([...unrealCommonRoots(), ...[...engineInstalls().values()].flatMap(engineDataRoots)])
}

function dedupeExisting(paths: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of paths) {
    const p = raw.trim()
    if (!p || !/^[a-z]:[\\/]/i.test(p)) continue
    const abs = resolve(p)
    const key = abs.toLowerCase()
    if (seen.has(key) || !existsSync(abs)) continue
    seen.add(key)
    out.push(abs)
  }
  return out
}

/** Engines instaladas pelo launcher (versão → pasta), mais UE_ROOT (versão desconhecida, chave ''). */
function engineInstalls(): Map<string, string> {
  const out = new Map<string, string>()
  const dat = join(PROGRAM_DATA, 'Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat')
  try {
    const list = JSON.parse(readFileSync(dat, 'utf8'))?.InstallationList ?? []
    for (const it of list) {
      const m = typeof it?.AppName === 'string' ? /^UE_(\d+\.\d+)/.exec(it.AppName) : null
      if (m && typeof it.InstallLocation === 'string') out.set(m[1], resolve(it.InstallLocation))
    }
  } catch {
    /* sem launcher da Epic */
  }
  if (process.env.UE_ROOT) out.set('', resolve(process.env.UE_ROOT))
  for (const [k, r] of out) if (!existsSync(join(r, 'Engine'))) out.delete(k)
  return out
}

function uprojectsIn(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.uproject'))
      .map((f) => join(dir, f))
  } catch {
    return []
  }
}

/** Projetos da Unreal da pasta: ela mesma, as subpastas diretas e as pastas acima (até 4 níveis). */
function unrealProjects(cwd: string): string[] {
  const found = uprojectsIn(cwd)
  try {
    for (const d of readdirSync(cwd, { withFileTypes: true })) {
      if (d.isDirectory() && !d.name.startsWith('.')) found.push(...uprojectsIn(join(cwd, d.name)))
    }
  } catch {
    /* pasta sumiu */
  }
  let dir = cwd
  for (let i = 0; i < 4; i++) {
    const up = dirname(dir)
    if (up === dir) break
    dir = up
    found.push(...uprojectsIn(dir))
  }
  return found
}

/** Pastas da Unreal para os projetos da pasta (só a engine que cada um usa; engine de código-fonte = todas). */
function unrealRootsFor(cwd: string): string[] {
  const projects = unrealProjects(cwd)
  if (!projects.length) return []
  const installs = engineInstalls()
  const engines = new Set<string>()
  for (const p of projects) {
    let assoc = ''
    try {
      assoc = String(JSON.parse(readFileSync(p, 'utf8'))?.EngineAssociation ?? '')
    } catch {
      /* .uproject inválido */
    }
    const root = installs.get(assoc)
    if (root) engines.add(root)
    else for (const r of installs.values()) engines.add(r)
  }
  return [...unrealCommonRoots(), ...[...engines].flatMap(engineDataRoots)]
}

/**
 * Pastas extras liberadas para gravação num thread rodando em `cwd`: as da Unreal (ligado e a pasta
 * tem projeto da Unreal) e as que o usuário escolheu.
 */
export function writableRootsFor(cwd: string): string[] {
  const s = getSettings()
  return dedupeExisting([...(s.unrealWritableRoots ? unrealRootsFor(cwd) : []), ...(s.extraWritableRoots ?? [])])
}

/** Barras normais: o Codex lê caminho com barra invertida vindo de override como relativo (testado no 0.174). */
const slash = (p: string): string => p.replace(/\\/g, '/')

/** Override do thread/start / thread/resume com essas pastas (substitui a lista do config.toml). */
export function writableRootsConfig(cwd: string): Record<string, string[]> | null {
  const roots = writableRootsFor(cwd)
  return roots.length ? { 'sandbox_workspace_write.writable_roots': roots.map(slash) } : null
}

/** Trecho do config.toml da conta: só as pastas que o usuário escolheu (as da Unreal vão por thread). */
export function writableRootsToml(): string[] {
  const roots = dedupeExisting(getSettings().extraWritableRoots ?? [])
  if (!roots.length) return []
  return ['[sandbox_workspace_write]', `writable_roots = [${roots.map((r) => JSON.stringify(slash(r))).join(', ')}]`, '']
}
