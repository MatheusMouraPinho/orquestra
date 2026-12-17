import { existsSync } from 'node:fs'
import { rename, unlink, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import type { Conversation } from '../../shared/types'
import { readJson } from '../json'

// Cada lote volta ao event loop. Um histórico de 100 MB não prende a janela
// durante uma única chamada a JSON.stringify ou writeFileSync.
function* chunks({ items, ...meta }: Conversation): Generator<string> {
  let chunk = JSON.stringify(meta).slice(0, -1) + ',"items":['
  for (let i = 0; i < items.length; i++) {
    chunk += (i ? ',' : '') + JSON.stringify(items[i])
    if (chunk.length >= 256 * 1024) {
      yield chunk
      chunk = ''
    }
  }
  yield chunk + ']}'
}

async function retryLocked(action: () => Promise<void>): Promise<void> {
  for (let wait = 40; ; wait *= 2) {
    try {
      return await action()
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (wait > 640 || !['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '')) throw error
      await delay(wait)
    }
  }
}

async function replace(file: string, data: Conversation): Promise<void> {
  const tmp = file + '.tmp'
  try {
    await retryLocked(() => writeFile(tmp, chunks(data), 'utf8'))
    // No Windows o destino pode estar aberto por outro processo. Nunca
    // apagar a última cópia boa para contornar um bloqueio de rename.
    await retryLocked(() => rename(tmp, file))
  } catch (error) {
    await unlink(tmp).catch(() => undefined)
    throw error
  }
}

/** O reducer só acrescenta ou substitui itens imutáveis. Entre gravações
 * completas basta guardar os itens diferentes da base, na ordem do chat.
 * O .pending é cumulativo e atômico, inclusive se o app fechar à força. */
export class ConversationFile {
  private pending: string
  private base: Conversation
  private saved: Conversation
  private timer?: NodeJS.Timeout
  private idle?: NodeJS.Timeout
  private writing?: Promise<void>
  private deleted = false
  private retryMergeAfter = 0
  current: Conversation

  constructor(private file: string, initial: Conversation) {
    this.pending = file + '.pending'
    this.base = this.saved = this.current = initial
    if (!existsSync(this.pending)) return
    let changes: Conversation
    try {
      changes = readJson<Conversation>(this.pending)
      if (!Array.isArray(changes.items)) throw new Error('Histórico incremental inválido')
    } catch (error) {
      console.warn('[conversa] não foi possível recuperar', this.pending, error)
      return
    }
    if (changes.id !== initial.id || changes.updatedAt <= initial.updatedAt) return
    const byId = new Map(changes.items.map((it) => [it.id, it]))
    const items = initial.items.map((it) => {
      const newer = byId.get(it.id)
      byId.delete(it.id)
      return newer ?? it
    })
    this.saved = this.current = { ...changes, items: items.concat([...byId.values()]) }
    this.scheduleMerge()
  }

  update(next: Conversation): void {
    if (this.deleted) return
    this.current = next
    // O primeiro evento arma o timer. Um fluxo contínuo não adia o salvamento para sempre.
    this.timer ??= setTimeout(() => this.background(false), 800)
    this.scheduleMerge()
  }

  private scheduleMerge(): void {
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.background(true), 30_000).unref()
  }

  private background(full: boolean): void {
    if (!full) this.timer = undefined
    void this.save(full).catch((error) => {
      console.warn('[conversa] erro ao salvar, tentando novamente', error)
      if (!this.deleted) this.timer ??= setTimeout(() => this.background(false), 5000)
    })
  }

  private async save(full: boolean): Promise<void> {
    // Nunca concorrer pelo mesmo temporário ou permitir que uma gravação
    // antiga substitua uma mais nova. Depois da espera, reler a versão atual.
    while (this.writing) await this.writing.catch(() => undefined)
    if (this.deleted) return
    this.writing = this.write(this.current, full)
    try {
      await this.writing
    } finally {
      this.writing = undefined
    }
  }

  private async write(c: Conversation, full: boolean): Promise<void> {
    if (c === this.base) return
    if (c !== this.saved) {
      const items = c.items.filter((it, i) => it !== this.base.items[i])
      await replace(this.pending, { ...c, items })
      this.saved = c
      // Vários agentes podem passar horas sem uma pausa de 30 s.
      // Limitar o tamanho do próximo salvamento incremental nesse caso.
      if (items.length >= 512 && Date.now() >= this.retryMergeAfter) full = true
    }
    if (!full) return
    try {
      await replace(this.file, c)
    } catch (error) {
      // O .pending já está seguro e será lido na próxima abertura.
      console.warn('[conversa] alterações preservadas em', this.pending, error)
      this.retryMergeAfter = Date.now() + 30_000
      if (!this.deleted) this.scheduleMerge()
      return
    }
    this.base = c
    // A base já inclui tudo. Se a limpeza falhar, updatedAt impede reaplicar o arquivo.
    await this.removePending()
  }

  private async removePending(): Promise<void> {
    try {
      await retryLocked(() => unlink(this.pending))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[conversa] erro ao limpar', this.pending, error)
    }
  }

  async flush(): Promise<void> {
    do {
      clearTimeout(this.timer)
      clearTimeout(this.idle)
      this.timer = undefined
      await this.save(true)
    } while (!this.deleted && this.saved !== this.current)
  }

  async remove(): Promise<void> {
    this.deleted = true
    clearTimeout(this.timer)
    clearTimeout(this.idle)
    await this.writing?.catch(() => undefined)
    try {
      if (existsSync(this.file)) await retryLocked(() => unlink(this.file))
    } catch (error) {
      this.deleted = false
      this.update(this.current)
      throw error
    }
    await this.removePending()
  }
}
