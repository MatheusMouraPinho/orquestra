import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { getSettings } from '../settings'

/**
 * Pastas fora do projeto em que os comandos dos agentes GPT podem gravar (sandbox workspace-write).
 *
 * O sandbox do Codex só deixa gravar na pasta do projeto e no TEMP. Ferramentas de build gravam
 * cache e log em outros lugares; a Unreal é o caso que mais aparece: sem gravar o Trace.uba em
 * %LOCALAPPDATA%\UnrealBuildTool o UnrealBuildTool (dotnet.exe) morre com exceção não tratada e o
 * Windows abre a janela "Erro de Aplicativo", que trava o subagente até alguém clicar em OK.
 */

/** Pastas de cache e log da Unreal que existem neste PC (UBT, UBA, DDC, editor por commandlet). */
export function unrealWritableRoots(): string[] {
  const env = process.env
  const out: string[] = []
  const local = env.LOCALAPPDATA
  const roaming = env.APPDATA
  const programData = env.ProgramData ?? env.PROGRAMDATA ?? 'C:\\ProgramData'
  if (local) out.push(join(local, 'UnrealBuildTool'), join(local, 'UnrealEngine'), join(local, 'UnrealHeaderTool'))
  if (roaming) out.push(join(roaming, 'Unreal Engine'))
  out.push(join(programData, 'Epic', 'UnrealBuildAccelerator'))
  // DDC e Zen redirecionados por variável de ambiente (ex.: para outro disco)
  for (const k of ['UE-LocalDataCachePath', 'UE-ZenDataPath', 'UE-SharedDataCachePath']) {
    const v = env[k]
    if (v && /^[a-z]:\\/i.test(v)) out.push(v)
  }
  // Pastas de dados de cada engine instalada (o UBT grava o cache em Engine\Saved\UnrealBuildTool)
  for (const root of engineRoots()) {
    for (const sub of ['Saved', 'Intermediate', 'DerivedDataCache']) out.push(join(root, 'Engine', sub))
  }
  return dedupeExisting(out)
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

/** Engines da Unreal instaladas pelo launcher, mais UE_ROOT se estiver definida. */
function engineRoots(): string[] {
  const roots = new Set<string>()
  if (process.env.UE_ROOT) roots.add(resolve(process.env.UE_ROOT))
  const programData = process.env.ProgramData ?? process.env.PROGRAMDATA ?? 'C:\\ProgramData'
  const dat = join(programData, 'Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat')
  try {
    const list = JSON.parse(readFileSync(dat, 'utf8'))?.InstallationList ?? []
    for (const it of list) {
      if (typeof it?.AppName === 'string' && /^UE_\d/.test(it.AppName) && typeof it.InstallLocation === 'string') {
        roots.add(resolve(it.InstallLocation))
      }
    }
  } catch {
    /* sem launcher da Epic */
  }
  return [...roots].filter((r) => existsSync(join(r, 'Engine')))
}

/** Pastas extras liberadas para gravação: as da Unreal (se ligado) e as que o usuário escolheu. */
export function extraWritableRoots(): string[] {
  const s = getSettings()
  return dedupeExisting([...(s.unrealWritableRoots ? unrealWritableRoots() : []), ...(s.extraWritableRoots ?? [])])
}

/**
 * Trecho do config.toml com as pastas extras. Barras normais: o Codex lê caminho com barra
 * invertida vinda de override como relativo (testado no 0.174), e com barra normal funciona igual.
 */
export function writableRootsToml(): string[] {
  const roots = extraWritableRoots()
  if (!roots.length) return []
  return ['[sandbox_workspace_write]', `writable_roots = [${roots.map((r) => JSON.stringify(r.replace(/\\/g, '/'))).join(', ')}]`, '']
}
