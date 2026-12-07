import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { extname, join, relative, isAbsolute, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { dataDir } from './paths'

/** Imagens que o Claude e o Codex aceitam. */
const EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' }
const TYPE: Record<string, ImageType> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }
const MAX_BYTES = 10 * 1024 * 1024

export type ImageType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

function root(): string {
  return join(dataDir(), 'attachments')
}

function folderFor(conversationId: string): string {
  if (!/^[\w-]+$/.test(conversationId)) throw new Error('Conversa inválida')
  return join(root(), conversationId)
}

/** Grava as imagens coladas/anexadas (data URL) na pasta da conversa e devolve os caminhos. */
export function saveImages(conversationId: string, dataUrls: unknown): string[] {
  if (!Array.isArray(dataUrls) || !dataUrls.length) return []
  const dir = folderFor(conversationId)
  mkdirSync(dir, { recursive: true })
  const out: string[] = []
  for (const url of dataUrls.slice(0, 10)) {
    const m = /^data:(image\/[\w+.-]+);base64,(.+)$/s.exec(String(url))
    const ext = m && EXT[m[1]]
    if (!ext) throw new Error('Só dá para anexar imagens PNG, JPG, WebP ou GIF.')
    const bytes = Buffer.from(m[2], 'base64')
    if (bytes.length > MAX_BYTES) throw new Error('Imagem grande demais (máximo 10 MB).')
    const file = join(dir, randomUUID() + ext)
    writeFileSync(file, bytes)
    out.push(file)
  }
  return out
}

export function imageType(path: string): ImageType {
  return TYPE[extname(path).toLowerCase()] ?? 'image/png'
}

/** Só arquivos dentro da pasta de anexos do app. */
function inside(path: string): boolean {
  const rel = relative(root(), resolve(path))
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
}

/** Imagem anexada como data URL (para mostrar na conversa). */
export function readImage(path: string): string | null {
  if (typeof path !== 'string' || !inside(path) || !existsSync(path)) return null
  return `data:${imageType(path)};base64,${readFileSync(path).toString('base64')}`
}

export function removeAttachments(conversationId: string): void {
  try {
    rmSync(folderFor(conversationId), { recursive: true, force: true })
  } catch {
    /* nada anexado */
  }
}
