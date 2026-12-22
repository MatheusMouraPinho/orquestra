import type { Item } from '../../shared/types'

/** Comandos mais recentes que ficam com a saída inteira. */
const KEEP_FULL = 2000
/** Só vale cortar acima disto; o resultado do corte fica abaixo, então nunca é cortado de novo. */
const LIMIT = 1200
const HEAD = 300
const TAIL = 700

const COMMAND = /^(Bash|PowerShell|Comando)$/

/**
 * Reduz os comandos de uma conversa longa (os agentes rodam milhares por dia):
 *  - o texto do comando do Codex era gravado duas vezes, no título e na entrada: fica só o título;
 *  - a saída dos comandos antigos guarda o começo e o fim (o erro ou o resultado costuma estar no fim).
 * Mensagens, raciocínio, edições e respostas dos agentes não mudam. O contexto do modelo também não:
 * ele fica no histórico do Claude Code e do Codex, não aqui.
 * Sem nada para reduzir, devolve a mesma lista.
 */
export function compactHistory(items: Item[]): Item[] {
  const out = items.slice()
  let changed = false
  let commands = 0
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]
    if (it.kind !== 'tool' || !COMMAND.test(it.name)) continue
    let next = it
    const input = it.input as { command?: unknown } | null | undefined
    if (it.name === 'Comando' && input && typeof input.command === 'string' && input.command === it.title) {
      const { command: _, ...rest } = input
      next = { ...next, input: rest }
    }
    const text = it.output
    if (++commands > KEEP_FULL && typeof text === 'string' && text.length > LIMIT) {
      const omitted = text.length - HEAD - TAIL
      next = { ...next, output: `${text.slice(0, HEAD)}\n\n… (saída antiga resumida: ${omitted} caracteres omitidos)\n\n${text.slice(-TAIL)}` }
    }
    if (next !== it) {
      out[i] = next
      changed = true
    }
  }
  return changed ? out : items
}
