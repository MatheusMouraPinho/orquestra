// Gera os tipos TypeScript do protocolo do `codex app-server` a partir do binário fixado no projeto.
// Uso: npm run gen:codex
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'src', 'main', 'codex', 'protocol')

function find(dir, name, depth = 7) {
  if (depth < 0 || !existsSync(dir)) return null
  for (const e of readdirSync(dir)) {
    const full = join(dir, e)
    if (e === name) return full
    if (statSync(full).isDirectory()) {
      const r = find(full, name, depth - 1)
      if (r) return r
    }
  }
  return null
}

const exe = find(join(root, 'node_modules', '@openai'), process.platform === 'win32' ? 'codex.exe' : 'codex')
if (!exe) {
  console.error('codex não encontrado em node_modules/@openai — rode npm install')
  process.exit(1)
}
console.log('usando', exe)
rmSync(out, { recursive: true, force: true })
execFileSync(exe, ['app-server', 'generate-ts', '--out', out], { stdio: 'inherit' })
console.log('tipos gerados em', out)
