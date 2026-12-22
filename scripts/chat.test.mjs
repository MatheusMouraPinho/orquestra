// Testes locais, sem abrir o Electron, acessar contas ou consultar modelos.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { runnerImport } from 'vite'

const root = await fs.mkdtemp(join(tmpdir(), 'orquestra-chat-'))
const mocks = {
  '/test.ts': `
    export * from '/src/main/claude/claudeSession.ts'
    export * from '/src/main/store/conversations.ts'
    export * from '/src/main/store/conversationFile.ts'
    export * from '/src/main/store/compactHistory.ts'
    export * from '/src/shared/reducer.ts'
  `,
  './electron-test': `
    export const app = { getPath: () => ${JSON.stringify(root)} }
    export const BrowserWindow = { getAllWindows: () => [] }
    export const shell = {}
  `,
  './usage': 'export function noteRateLimitEvent() {} ; export async function refreshClaudeUsage() {}',
  '../runtime': 'export function runtimePath() { throw Error("offline") } ; export async function runtimeReady() {}'
}
const { module: chat } = await runnerImport('/test.ts', {
  plugins: [{
    name: 'chat-offline',
    enforce: 'pre',
    resolveId(id) { if (Object.hasOwn(mocks, id)) return '\0' + id },
    load(id) { if (id.startsWith('\0')) return mocks[id.slice(1)] },
    transform(code) { return code.replaceAll("from 'electron'", "from './electron-test'") }
  }]
})

after(async () => {
  await chat.flushAll()
  assert.equal(dirname(root), resolve(tmpdir()))
  assert.match(basename(root), /^orquestra-chat-/)
  await fs.rm(root, { recursive: true, force: true })
})

const stream = (event) => ({ type: 'stream_event', event, parent_tool_use_id: null })
const start = (id) => stream({ type: 'message_start', message: { id } })
const tool = (id) => ({ type: 'tool_use', name: 'mcp__gpt__gpt_agent_edit', id })
const block = (id) => stream({ type: 'content_block_start', index: 0, content_block: tool(id) })
const result = { type: 'result', subtype: 'success', num_turns: 1 }

function session() {
  const { id } = chat.createConversation({ provider: 'claude', cwd: root, model: null })
  const s = new chat.ClaudeSession(id)
  const sent = []
  s.q = { close() {}, async getContextUsage() { return null } }
  s.input = { push(m) { sent.push(m) }, close() {} }
  return { s, sent, items: () => chat.getConversation(id).items }
}

test('mensagem no meio do prompt GPT não deixa card vazio e não dispara a tarefa duas vezes', async () => {
  const { s, sent, items } = session()
  await s.send('início')
  s.handle(start('m1'))
  s.handle(block('cortado'))
  await s.send('mais uma instrução')
  assert.equal(sent[1].priority, 'next')
  s.handle({ ...result, queued_turn_count: 1 })
  assert.equal(s.busy, true)
  assert.equal(items().some((it) => it.id === 'cortado'), false)
  s.handle({ type: 'system', subtype: 'init' })
  s.handle({ ...start('m2'), user_message_uuid: sent[1].uuid })
  assert.equal(items().find((it) => it.id === sent[1].uuid).delivery, 'delivered')
  s.handle(block('real'))
  s.handle({ type: 'assistant', message: { id: 'm2', content: [{ ...tool('real'), input: { prompt: 'tarefa' } }] } })
  assert.equal(s.claimGpt('tarefa'), 'real')
  assert.equal(s.claimGpt('tarefa'), null)
  s.gptStart({ id: 'bg', itemId: 'real', description: 'tarefa', abort: new AbortController() })
  s.handle(result)
  assert.equal(s.busy, false)
  assert.equal(s.working, true)
  const cards = () => items().filter((i) => i.kind === 'tool')
  assert.equal(cards().length, 1)
  assert.equal(cards()[0].task.status, 'running')
  s.gptFinish('bg', { status: 'completed', text: 'fim' })
  await Promise.resolve()
  assert.equal(cards()[0].task.status, 'completed')
  assert.equal(cards()[0].status, 'done')
  assert.equal(sent.length, 3)
  s.handle(result)
  assert.equal(s.busy, false)
  s.dispose()
})

test('idle sem result encerra chamada incompleta e libera o chat', async () => {
  const { s, items } = session()
  await s.send('início')
  s.handle({ type: 'system', subtype: 'init' })
  s.handle({ type: 'assistant', message: { id: 'm', content: [{ ...tool('a'), input: { prompt: 'teste' } }] } })
  s.handle({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  assert.equal(s.busy, false)
  assert.equal(s.claimGpt('teste'), null)
  assert.equal(items().find((it) => it.id === 'a').status, 'error')
  s.dispose()
})

test('envios simultâneos preservam a ordem e só o primeiro define o título', async () => {
  const { s, sent, items } = session()
  await Promise.all([s.send('primeiro'), s.send('segundo')])
  assert.deepEqual(sent.map((m) => m.priority), [undefined, 'next'])
  assert.equal(chat.getConversation(s.conversationId).title, 'primeiro')
  s.dispose()
  assert.equal(items().at(-1).delivery, 'dropped')
})

test('imagem ausente não deixa o chat ocupado antes do envio', async () => {
  const { s, sent } = session()
  await assert.rejects(s.send('teste', [join(root, 'ausente.png')]), { code: 'ENOENT' })
  assert.equal(sent.length, 0)
  assert.equal(s.busy, false)
  s.dispose()
})

test('deltas em lote são imutáveis e mantêm a ordem dos itens', () => {
  const a = { kind: 'text', id: 'a', text: 'a' }
  const original = [a]
  const events = [
    { type: 'item-append', id: 'a', field: 'text', delta: 'b' },
    { type: 'item-add', item: { kind: 'text', id: 'b', text: 'c' } },
    { type: 'item-append', id: 'b', field: 'text', delta: 'd' },
    { type: 'item-update', id: 'a', patch: { text: 'e' } }
  ]
  assert.deepEqual(chat.applyEvents(original, events).map((i) => i.text), ['e', 'cd'])
  assert.equal(original.length, 1)
  assert.equal(a.text, 'a')
})

async function history(id) {
  const path = join(root, id + '.json')
  const c = { id, updatedAt: 1, items: [{ kind: 'text', id: 'a', text: 'a' }, { kind: 'text', id: 'b', text: 'b' }] }
  await fs.writeFile(path, JSON.stringify(c))
  return { path, c, file: new chat.ConversationFile(path, c) }
}

const read = async (file) => JSON.parse(await fs.readFile(file, 'utf8'))

test('recupera alterações após fechamento abrupto e não duplica itens', async () => {
  const { path, c, file } = await history('recover')
  const newer = { ...c, updatedAt: 2, title: 'novo', items: [{ ...c.items[0], text: 'mudou' }, c.items[1], { ...c.items[1], id: 'c' }] }
  file.update(newer)
  await file.save(false)
  const pending = await read(path + '.pending')
  assert.deepEqual(pending.items.map((it) => it.id), ['a', 'c'])
  const restored = new chat.ConversationFile(path, await read(path))
  assert.deepEqual(restored.current, newer)
  await restored.flush()
  assert.deepEqual(await read(path), newer)
  await file.flush()
})

test('EPERM no rename preserva a cópia anterior e grava a versão mais nova em ordem', async (t) => {
  const { path, c, file } = await history('lock')
  const rename = fs.rename
  let attempts = 0
  const mock = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === path && ++attempts <= 2) {
      assert.deepEqual(await read(path), c)
      throw Object.assign(new Error('ocupado'), { code: 'EPERM' })
    }
    return rename(from, to)
  })
  syncBuiltinESMExports()
  try {
    file.update({ ...c, updatedAt: 2 })
    const first = file.flush()
    const last = { ...c, updatedAt: 3, title: 'última' }
    file.update(last)
    await Promise.all([first, file.flush()])
    assert.equal(attempts, 4)
    assert.deepEqual(await read(path), last)
  } finally {
    mock.mock.restore()
    syncBuiltinESMExports()
  }
})

test('apagar durante gravação não recria a conversa', async () => {
  const { c, file } = await history('remove')
  file.update({ ...c, updatedAt: 2 })
  await Promise.all([file.flush(), file.remove()])
  assert.deepEqual((await fs.readdir(root)).filter((f) => f.startsWith('remove')), [])
})

test('stream contínuo consolida lotes grandes e preserva o texto entre os blocos', async () => {
  const { path, c, file } = await history('large')
  const more = Array.from({ length: 520 }, (_, i) => ({ kind: 'text', id: String(i), text: 'ação 🎵'.repeat(350) }))
  const latest = { ...c, updatedAt: 2, items: c.items.concat(more) }
  file.update(latest)
  await file.save(false)
  assert.deepEqual(await read(path), latest)
  await assert.rejects(fs.stat(path + '.pending'), { code: 'ENOENT' })
  await file.flush()
})

const command = (n, output) => ({ kind: 'tool', id: 'c' + n, name: 'Comando', title: 'cmd ' + n, input: { command: 'cmd ' + n, cwd: 'D:/x' }, status: 'done', parentId: null, output })

test('comandos antigos guardam começo e fim; recentes e o resto da conversa ficam inteiros', () => {
  const long = 'INICIO' + 'x'.repeat(5000) + 'FIM'
  const text = { kind: 'text', id: 't', text: long }
  const read = { ...command('r', long), name: 'Read' }
  const items = [text, read, command(0, long), command(1, 'curta'), ...Array.from({ length: 2000 }, (_, i) => command(i + 2, long))]
  const out = chat.compactHistory(items)
  assert.equal(out.length, items.length)
  assert.equal(out[0], text)
  assert.equal(out[1], read)
  assert.ok(out[2].output.length < 1200)
  assert.match(out[2].output, /^INICIO[^]*4009 caracteres omitidos[^]*FIM$/)
  assert.equal(out[3].output, 'curta')
  assert.ok(out.slice(4).every((it) => it.output === long))
  assert.deepEqual(out[2].input, { cwd: 'D:/x' })
  assert.equal(out[2].title, 'cmd 0')
  assert.equal(items[2].output, long)
  assert.equal(chat.compactHistory(out), out)
})

test('abrir uma conversa grande reduz o arquivo sem mudar a data', async () => {
  const id = 'compact'
  const path = join(root, 'conversations', id + '.json')
  await fs.writeFile(path, JSON.stringify({ id, title: 'x', updatedAt: 5, items: Array.from({ length: 2600 }, (_, i) => command(i, 'y'.repeat(3000))) }))
  const before = (await fs.stat(path)).size
  assert.equal(chat.getConversation(id).updatedAt, 5)
  chat.applyToConversation(id, { type: 'item-add', item: { kind: 'text', id: 'novo', text: 'oi' } })
  await chat.flushAll()
  const saved = await read(path)
  assert.ok((await fs.stat(path)).size < before)
  assert.equal(saved.items.length, 2601)
  assert.ok(saved.items[0].output.length < 1200)
  assert.equal(saved.items[2599].output.length, 3000)
  assert.equal(saved.items.at(-1).text, 'oi')
  await assert.rejects(fs.stat(path + '.pending'), { code: 'ENOENT' })
})
