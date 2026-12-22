import { app, nativeImage } from 'electron'
import { saveImages } from './attachments'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ClaudePermissionMode, Conversation, ConversationMeta, NewConversationInput, SubagentConfig } from '../shared/types'
import { createConversation, flushAll, getConversation } from './store/conversations'
import { emit } from './bus'
import { getSession, onMetaChanged } from './sessions'
import { addAccount, businessWorkspaceId, listAccounts, loginAccount, refreshAll, selftestLogin, setLimited, switchAccount } from './codex/accounts'
import { refreshClaudeUsage } from './claude/usage'
import { writeBuggyProject } from './selftestProject'
import { ClaudeSession } from './claude/claudeSession'
import { downloadRuntime, refreshRuntime, runtimeStatus } from './runtime'
import { getClaudeUsage } from './claude/usage'
import { listCodexModels } from './codex/accounts'
import { runCodexTurn } from './codex/codexRunner'
import { getSettings } from './settings'

/** Limites do Claude agora (para medir quanto um teste gastou). */
async function claudeLimits(): Promise<unknown> {
  const u = await refreshClaudeUsage().catch(() => null)
  return u ? { fiveHour: u.fiveHour?.usedPercent ?? null, sevenDay: u.sevenDay?.usedPercent ?? null, extra: u.extra.map((e) => [e.label, e.window.usedPercent]) } : null
}

const SUB_OFF: SubagentConfig = { enabled: false, preset: 'gpt', gptModels: [], gptAccountId: null, gptEffort: null }

/**
 * Autoteste sem interface (diagnóstico). Uso:
 *   ORQUESTRA_SELFTEST=claude|codex|claude-gpt|fallback|switch|ultracode  ORQUESTRA_SELFTEST_OUT=resultado.json  electron .
 * Permissões são aprovadas automaticamente neste modo.
 *
 *  claude     Claude (haiku, ou ORQUESTRA_SELFTEST_MODEL) em Auto mode usando uma ferramenta
 *  codex      conversa GPT criando um arquivo
 *  claude-gpt Claude delegando para subagente GPT com raciocínio "Auto" (o Claude escolhe o nível pela tarefa)
 *  fallback   primeira conta "no limite": a conversa GPT tem que ir para a próxima
 *  switch     alterna um e-mail para o outro tipo de conta, usa e volta
 *  ultracode  abre com "Subagentes: Claude" (ultracode), desliga e religa ao vivo; confere no registro do Claude Code
 *  ultracode-real  Opus + Subagentes Claude corrigindo um projeto com bugs e escrevendo testes (gasta de verdade)
 *  background subagente Claude em segundo plano: o card acompanha e o Claude responde sozinho quando ele termina
 *  image-claude / image-codex  print anexado (quadrado vermelho): o modelo tem que dizer a cor
 *  gpt-capacity  subagente GPT com 5 "sem capacidade" fingidos: tenta 4x na conta e na 5ª termina em outra, mesmo modelo
 *  login-business  link de login do "Login Business" preso ao workspace Business das contas (e o Pessoal sem prender); não abre o navegador
 *  queue      mensagem mandada no meio de um sleep: fica "na fila", "Enviar agora" interrompe e ela vira "entregue"
 */
export async function runSelfTest(kind: string): Promise<void> {
  const out = process.env.ORQUESTRA_SELFTEST_OUT ?? join(app.getPath('userData'), `selftest-${kind}.json`)
  if (kind === 'runtime') return runtimeSelfTest(out)
  const cwd = process.env.ORQUESTRA_SELFTEST_CWD || 'D:\\Orquestra\\teste-proj'
  mkdirSync(cwd, { recursive: true })
  writeFileSync(join(cwd, 'a.txt'), 'arquivo a\n')
  writeFileSync(join(cwd, 'b.txt'), 'arquivo b\n')
  writeFileSync(join(cwd, 'notas.md'), '# notas\n')

  const result: Record<string, unknown> = { kind, startedAt: new Date().toISOString() }
  const cleanup: (() => Promise<unknown> | void)[] = []
  try {
    await refreshAll()
    const accs = listAccounts()
    if (kind === 'gpt-migrate') {
      // thread começa numa conta e continua em outra (fork com o histórico): tem que lembrar a palavra
      const [a, b] = accs.filter((x) => x.loggedIn && !x.standby && !x.limitedUntil)
      if (!b) throw new Error('precisa de 2 contas logadas')
      const base = { conversationId: 'selftest-migrate', parentId: null, cwd, model: 'gpt-6.3-astra', effort: 'low', sandbox: 'read-only' as const, approvalPolicy: 'never' as const }
      const r1 = await runCodexTurn({ ...base, accountId: a.id, text: 'Guarde a palavra-código ABACAXI. Conte os arquivos .txt desta pasta e responda só o número.' })
      const r2 = await runCodexTurn({
        ...base,
        accountId: b.id,
        forkFrom: r1.threadPath ? { threadId: r1.threadId, path: r1.threadPath } : null,
        text: 'Qual era a palavra-código e o número que você respondeu antes? Responda os dois numa linha.'
      })
      result.migrate = { from: a.label, to: b.label, t1: [r1.threadId, r1.finalText, r1.threadPath], t2: [r2.threadId, r2.finalText, r2.threadPath], status: [r1.status, r2.status] }
      result.ok = r2.threadId !== r1.threadId && /abacaxi/i.test(r2.finalText) && !!r2.threadPath?.includes(b.id)
      throw Object.assign(new Error('fim'), { done: true })
    }
    if (kind === 'login-business') {
      process.env.ORQUESTRA_SELFTEST_LOGIN_URL = '1'
      const ws = businessWorkspaceId()
      const tryLogin = async (k: 'business' | 'personal') => {
        selftestLogin.url = selftestLogin.config = null
        const draft = addAccount(null)
        const err = await loginAccount(draft.id, k).then(() => null, (e: Error) => e.message)
        const url = selftestLogin.url ? new URL(selftestLogin.url) : null
        return {
          err,
          host: url?.host ?? null,
          allowedWorkspace: url?.searchParams.get('allowed_workspace_id') ?? null,
          forcedInConfig: /forced_chatgpt_workspace_id\s*=\s*"([^"]+)"/.exec(selftestLogin.config ?? '')?.[1] ?? null,
          draftRemoved: !listAccounts().some((a) => a.id === draft.id)
        }
      }
      const business = await tryLogin('business')
      const personal = await tryLogin('personal')
      const mask = (s: string | null): string | null => (s ? s.slice(0, 8) + '…' : s)
      result.login = {
        businessWorkspace: mask(ws),
        business: { ...business, allowedWorkspace: mask(business.allowedWorkspace), forcedInConfig: mask(business.forcedInConfig) },
        personal: { ...personal, allowedWorkspace: mask(personal.allowedWorkspace), forcedInConfig: mask(personal.forcedInConfig) }
      }
      result.ok =
        !!ws &&
        business.host === 'auth.openai.com' &&
        business.allowedWorkspace === ws &&
        business.forcedInConfig === ws &&
        business.draftRemoved &&
        personal.host === 'auth.openai.com' &&
        personal.allowedWorkspace === null &&
        personal.forcedInConfig === null &&
        personal.draftRemoved
      throw Object.assign(new Error('fim'), { done: true })
    }
    if (kind === 'gpt-fast') {
      // Modo Rápido ligado só na memória (não grava nas Configurações): thread novo e depois retomado
      getSettings().gptPriority = true
      const a = accs.find((x) => x.loggedIn && !x.standby && !x.limitedUntil)
      if (!a) throw new Error('precisa de 1 conta logada')
      const base = { accountId: a.id, conversationId: 'selftest-fast', parentId: null, cwd, model: 'gpt-6.3-astra', effort: 'low', sandbox: 'read-only' as const, approvalPolicy: 'never' as const, abortOnCapacity: true }
      const r1 = await runCodexTurn({ ...base, text: 'Conte os arquivos .txt desta pasta e responda só o número.' })
      // desligado (o padrão): o mesmo thread retomado volta para a velocidade padrão
      getSettings().gptPriority = process.env.ORQUESTRA_SELFTEST_FAST_OFF ? false : true
      const r2 = await runCodexTurn({ ...base, threadId: r1.threadId, text: 'E quantos .md? Responda só o número.' })
      result.fast = { account: a.label, accountId: a.id, threadId: r1.threadId, t1: [r1.status, r1.finalText, r1.durationMs, r1.capacity], t2: [r2.status, r2.finalText, r2.durationMs, r2.capacity] }
      result.ok = r1.status === 'completed' && r2.status === 'completed' && r2.threadId === r1.threadId
      throw Object.assign(new Error('fim'), { done: true })
    }
    result.accounts = accs.map((a) => ({ label: a.label, loggedIn: a.loggedIn, standby: a.standby, limitedUntil: a.limitedUntil, plan: a.planType }))
    const logged = accs.filter((a) => a.loggedIn && !a.standby)

    let input: NewConversationInput
    let prompts: string[]
    /** between[i] roda antes do prompt i. */
    const between: Record<number, (id: string) => Promise<void>> = {}
    /** during[i] roda junto com o turno i (depois do envio). */
    const during: Record<number, (id: string) => Promise<void>> = {}
    /** images[i] = prints (data URL) anexados ao prompt i. */
    const images: Record<number, string[]> = {}

    if (kind === 'codex' || kind === 'fallback') {
      if (!logged.length) throw new Error('nenhuma conta Codex logada')
      if (kind === 'fallback') {
        if (logged.length < 2) throw new Error('fallback precisa de 2 contas logadas')
        setLimited(logged[0].id, Date.now() + 10 * 60_000)
        cleanup.push(() => setLimited(logged[0].id, null))
        result.limitedAccount = logged[0].label
      }
      input = { provider: 'codex', cwd, model: 'gpt-6.2-sol', accountId: logged[0].id, sandbox: 'workspace-write', effort: 'low' }
      prompts = ["Crie o arquivo ola.txt nesta pasta com o texto 'oi do gpt'. Depois responda só: OK"]
    } else if (kind === 'switch') {
      const alt = accs.find((a) => a.standby && a.loggedIn)
      if (!alt) throw new Error('nenhum e-mail com Business e Pessoal')
      const active = accs.find((a) => !a.standby && a.email === alt.email)!
      await switchAccount(alt.id)
      const after = listAccounts()
      result.switch = {
        email: alt.label,
        before: active.planType,
        after: after.find((a) => !a.standby && a.email === alt.email)?.planType,
        samePriority: after.find((a) => a.id === alt.id)?.priority === active.priority
      }
      cleanup.push(async () => {
        await switchAccount(active.id)
        const back = listAccounts().find((a) => !a.standby && a.email === alt.email)
        result.switchBack = back?.planType
      })
      // conversa marcada com o id antigo (agora guardado): tem que rodar no tipo ativo
      input = { provider: 'codex', cwd, model: 'gpt-6.2-sol', accountId: active.id, sandbox: 'read-only', effort: 'low' }
      prompts = ['Responda só: OK']
      result.expectAccount = alt.id
    } else if (kind === 'claude') {
      input = { provider: 'claude', cwd, model: process.env.ORQUESTRA_SELFTEST_MODEL || 'haiku', permissionMode: 'auto', subagents: SUB_OFF }
      prompts = ['Liste os arquivos desta pasta usando uma ferramenta e responda com a quantidade.']
    } else if (kind === 'claude-gpt') {
      input = {
        provider: 'claude',
        cwd,
        model: 'sonnet',
        permissionMode: 'auto',
        subagents: { enabled: true, preset: 'gpt', gptModels: ['gpt-6.2-sol', 'gpt-6.3-astra'], gptAccountId: null, gptEffort: null }
      }
      prompts = [
        'Use um subagente GPT (somente leitura) para contar quantos arquivos .txt existem nesta pasta. Depois me diga o número, o modelo GPT e o raciocínio (effort) que você escolheu.'
      ]
    } else if (kind === 'gpt-edit') {
      // subagente de edição: roda sem sandbox e grava o arquivo
      input = {
        provider: 'claude',
        cwd,
        model: 'haiku',
        // ORQUESTRA_SELFTEST_PERMS: outro modo (ex.: com o classificador do modo auto fora do ar)
        permissionMode: (process.env.ORQUESTRA_SELFTEST_PERMS as ClaudePermissionMode | undefined) ?? 'auto',
        subagents: { enabled: true, preset: 'gpt', gptModels: ['gpt-6.3-astra'], gptAccountId: null, gptEffort: 'low' }
      }
      prompts = ['Use um subagente GPT de edição (gpt_agent_edit) para criar nesta pasta o arquivo novo.txt contendo só a palavra pronto. Depois me diga se deu certo.']
      cleanup.push(() => {
        result.fileWritten = existsSync(join(cwd, 'novo.txt')) ? readFileSync(join(cwd, 'novo.txt'), 'utf8').trim() : null
        result.ok = !!result.ok && /pronto/i.test(String(result.fileWritten))
      })
    } else if (kind === 'ultracode') {
      const ultra = (on: boolean): SubagentConfig => ({ ...SUB_OFF, enabled: on, preset: 'claude' })
      input = { provider: 'claude', cwd, model: 'haiku', permissionMode: 'auto', subagents: ultra(true) }
      prompts = ['Responda só: OK', 'Responda só: OK (2)', 'Responda só: OK (3)']
      const live: boolean[] = []
      const change = (patch: Partial<ConversationMeta>) => async (id: string) => {
        const s = getSession(id) as any
        const qBefore = s.q
        const prev = getConversation(id) as ConversationMeta
        emit(id, { type: 'meta', patch })
        await onMetaChanged(prev, getConversation(id) as ConversationMeta)
        // mudança ao vivo: a sessão não pode ter sido reaberta
        live.push(!!qBefore && s.q === qBefore)
        result.liveApplied = live
      }
      between[1] = change({ subagents: ultra(false) })
      between[2] = change({ subagents: ultra(true), effort: 'low' })
      result.expect = 'turno 1: ligado · turno 2: desligado · turno 3: ligado'
    } else if (kind === 'background') {
      input = { provider: 'claude', cwd, model: 'haiku', permissionMode: 'auto', subagents: SUB_OFF }
      prompts = [
        'Use a ferramenta Agent com run_in_background: true (subagent_type general-purpose) pedindo para ele rodar `sleep 20` no Bash e depois responder só "feito". Não espere por ele: responda só "lancei" e termine seu turno.'
      ]
    } else if (kind === 'gpt-background') {
      input = {
        provider: 'claude',
        cwd,
        model: 'haiku',
        permissionMode: 'auto',
        subagents: { enabled: true, preset: 'gpt', gptModels: ['gpt-6.2-sol', 'gpt-6.3-astra'], gptAccountId: null, gptEffort: 'low' }
      }
      prompts = [
        'Lance DOIS subagentes GPT de leitura (gpt_agent) com run_in_background: true, na mesma resposta: um conta os arquivos .txt desta pasta, o outro conta os .md. ' +
          'Não espere por eles: responda só "lancei" e termine. Quando os resultados chegarem, diga os dois números numa linha.'
      ]
      // mensagem mandada com o Claude trabalhando: tem que entrar sem esperar o fim
      during[0] = async (id) => {
        const t0 = Date.now()
        while (!getSession(id).busy && Date.now() - t0 < 10_000) await new Promise((r) => setTimeout(r, 100))
        await new Promise((r) => setTimeout(r, 1500))
        result.midTurnBusy = getSession(id).busy
        await getSession(id).send('Ah, e inclua a palavra BANANA na sua próxima resposta.')
      }
    } else if (kind === 'gpt-capacity') {
      // 5 "sem capacidade" seguidos (1 s entre as tentativas): na 5ª tem que passar para outra conta
      process.env.ORQUESTRA_FAKE_CAPACITY = '5'
      process.env.ORQUESTRA_CAPACITY_RETRY_MS ??= '1000'
      input = {
        provider: 'claude',
        cwd,
        model: 'haiku',
        permissionMode: 'auto',
        subagents: { enabled: true, preset: 'gpt', gptModels: ['gpt-6.3-astra'], gptAccountId: null, gptEffort: 'low' }
      }
      prompts = ['Use um subagente GPT de leitura (gpt_agent, sem segundo plano) para contar quantos arquivos .txt existem nesta pasta. Depois me diga só o número.']
    } else if (kind === 'queue') {
      input = { provider: 'claude', cwd, model: 'haiku', permissionMode: 'auto', subagents: SUB_OFF }
      // resposta longa sem ferramentas: não tem pausa para a mensagem entrar, ela fica na fila
      prompts = ['Sem usar ferramentas, escreva um texto bem longo (umas 1500 palavras) sobre a história do café no Brasil.']
      during[0] = async (id) => {
        const wait = async (ok: () => boolean, ms: number): Promise<boolean> => {
          const t0 = Date.now()
          while (!ok() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 200))
          return ok()
        }
        const items = (): any[] => (getConversation(id) as Conversation).items
        // o texto começou a sair: manda a mensagem no meio dele
        await wait(() => items().some((i) => i.kind === 'text' && !i.parentId && i.text.length > 300), 60_000)
        await new Promise((r) => setTimeout(r, 1500))
        await getSession(id).send('Pode parar o texto: responda só BANANA.')
        const msg = items().filter((i) => i.kind === 'user').at(-1)
        await new Promise((r) => setTimeout(r, 1500))
        result.queuedBefore = items().find((i) => i.id === msg.id)?.delivery
        result.sendNowAt = Date.now()
        await getSession(id).sendNow(msg.id)
        await wait(() => items().find((i) => i.id === msg.id)?.delivery === 'delivered', 60_000)
        result.deliveredAfterMs = Date.now() - (result.sendNowAt as number)
        result.deliveredItem = items().find((i) => i.id === msg.id)?.delivery
        // a resposta à mensagem termina (o laço do teste pode sair no intervalo entre os dois turnos)
        await wait(() => !getSession(id).busy && items().some((i) => i.kind === 'text' && !i.parentId && /banana/i.test(i.text)), 60_000)
      }
    } else if (kind === 'image-claude' || kind === 'image-codex') {
      // quadrado vermelho 64x64 (BGRA)
      const px = Buffer.alloc(64 * 64 * 4)
      for (let i = 0; i < px.length; i += 4) px.set([0, 0, 255, 255], i)
      images[0] = ['data:image/png;base64,' + nativeImage.createFromBitmap(px, { width: 64, height: 64 }).toPNG().toString('base64')]
      input =
        kind === 'image-claude'
          ? { provider: 'claude', cwd, model: 'haiku', permissionMode: 'auto', subagents: SUB_OFF }
          : { provider: 'codex', cwd, model: process.env.ORQUESTRA_SELFTEST_MODEL || 'gpt-6.3-astra', accountId: logged[0]?.id ?? null, sandbox: 'read-only', effort: 'low' }
      prompts = ['Qual é a cor da imagem anexada? Responda só a cor, em português.']
    } else if (kind === 'ultracode-real') {
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
      const dir = join('D:\\Orquestra', `teste-ultra-${stamp}`)
      writeBuggyProject(dir)
      result.project = dir
      result.limitsBefore = await claudeLimits()
      input = { provider: 'claude', cwd: dir, model: 'opus', permissionMode: 'auto', subagents: { ...SUB_OFF, enabled: true, preset: 'claude' } }
      prompts = [
        'Revise este projeto: cada módulo em src/ tem bugs em relação ao que o README descreve. Corrija os bugs de todos os módulos e escreva testes com node:test (pasta test/, um arquivo por módulo) cobrindo cada função e os casos do README. No fim rode `node --test` e me diga o que corrigiu em cada módulo e o resultado dos testes.'
      ]
    } else {
      throw new Error(`autoteste desconhecido: ${kind}`)
    }

    const conv = createConversation(input)
    result.conversationId = conv.id
    const s = getSession(conv.id)
    // espera o turno e também o que ficou em segundo plano (workflow do Ultracode, subagentes)
    const working = (): boolean => (s instanceof ClaudeSession ? s.working : s.busy)
    const turns: { prompt: string; timedOut: boolean; ms: number; firstReplyMs: number }[] = []
    for (const [i, prompt] of prompts.entries()) {
      if (between[i]) await between[i](conv.id)
      const t0 = Date.now()
      // a conversa GPT só devolve no fim do turno: não espera aqui para o limite de tempo valer
      const sending = s.send(prompt, images[i] ? saveImages(conv.id, images[i]) : []).catch((e) => (result.sendError = String(e)))
      if (s instanceof ClaudeSession) await sending
      const side = during[i]?.(conv.id).catch((e) => (result.duringError = String(e)))
      const deadline = Date.now() + Number(process.env.ORQUESTRA_SELFTEST_TIMEOUT_MIN ?? 8) * 60_000
      let firstReplyMs = 0
      while (working() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 500))
        if (!firstReplyMs && !s.busy) firstReplyMs = Date.now() - t0
      }
      await side
      turns.push({ prompt, timedOut: working(), ms: Date.now() - t0, firstReplyMs: firstReplyMs || Date.now() - t0 })
      if (working()) break
    }
    result.turns = turns
    const c = getConversation(conv.id) as Conversation
    result.meta = { ...c, items: undefined }
    result.items = c.items.map((i) => {
      const anyI = i as any
      return {
        kind: i.kind,
        parent: anyI.parentId ?? null,
        name: anyI.name,
        status: anyI.status,
        subagent: anyI.subagent,
        task: anyI.task,
        text: String(anyI.text ?? anyI.title ?? '').slice(0, kind === 'ultracode-real' ? 4000 : 300),
        output: anyI.output ? String(anyI.output).slice(0, 300) : undefined
      }
    })
    result.ok = !working() && !c.items.some((i) => i.kind === 'notice' && i.level === 'error')
    // auto compact igual ao do Claude Code: janela de 400k (compacta em ~367k), mesmo depois de mudanças ao vivo
    if (s instanceof ClaudeSession) {
      const cu: any = await (s as any).q?.getContextUsage({ detail: 'summary' }).catch(() => null)
      result.compact = cu ? { threshold: cu.autoCompactThreshold, enabled: cu.isAutoCompactEnabled } : null
      result.ok = result.ok && cu?.autoCompactThreshold === 367_000
      // o tamanho do contexto chega logo depois do fim do turno
      await new Promise((r) => setTimeout(r, 1500))
      result.context = (getConversation(conv.id) as ConversationMeta).context ?? null
      result.ok = result.ok && !!(result.context as any)?.used
    }
    const tasks = c.items.flatMap((i) => (i.kind === 'tool' && i.task ? [i.task] : []))
    result.tasks = tasks
    if (kind === 'background') {
      // o card do subagente terminou, entrou o aviso e o Claude respondeu sozinho depois dele
      const notice = c.items.findIndex((i) => i.kind === 'notice' && /terminou/.test(i.text))
      const replyAfter = notice >= 0 && c.items.slice(notice).some((i) => i.kind === 'text' && !(i as any).parentId && i.text.trim())
      result.background = { notice: notice >= 0, replyAfter, turnEnds: c.items.filter((i) => i.kind === 'turn-end').length, busyNow: s.busy }
      result.ok = result.ok && tasks.some((t) => t.type === 'local_agent' && t.status === 'completed') && replyAfter && !s.busy
    }
    if (kind === 'gpt-background') {
      const gpt = tasks.filter((t) => t.type === 'gpt_agent')
      const top = c.items.filter((i) => i.kind === 'text' && !(i as any).parentId).map((i) => (i as any).text as string)
      result.gptBackground = {
        tasks: gpt.map((t) => ({ status: t.status, ms: (t.endedAt ?? 0) - t.startedAt })),
        notices: c.items.filter((i) => i.kind === 'notice').map((i) => (i as any).text),
        banana: top.some((t) => /banana/i.test(t)),
        replies: top.map((t) => t.slice(0, 200)),
        turnEnds: c.items.filter((i) => i.kind === 'turn-end').length,
        toolTimes: c.items.filter((i) => i.kind === 'tool').map((i) => [(i as any).name, (i as any).startedAt ? 'start' : '-', (i as any).endedAt ? 'end' : '-'])
      }
      result.ok = result.ok && gpt.length === 2 && gpt.every((t) => t.status === 'completed') && top.some((t) => /banana/i.test(t))
    }
    if (kind === 'gpt-capacity') {
      const agent = c.items.find((i) => i.kind === 'tool' && /gpt_agent/.test(i.name)) as any
      const notices = c.items.filter((i) => i.kind === 'notice' && (i as any).parentId === agent?.id).map((i) => (i as any).text as string)
      const top = c.items.filter((i) => i.kind === 'text' && !(i as any).parentId).map((i) => (i as any).text as string)
      result.capacity = { status: agent?.status, subagent: agent?.subagent, notices, replies: top }
      // avisos depois da última conta pulada por não ter o modelo no plano (ex.: conta free)
      const skip = notices.map((t) => /não tem o .* no plano/.test(t)).lastIndexOf(true)
      const counted = notices.slice(skip + 1).filter((t) => /\dª vez nesta conta/.test(t))
      result.ok =
        result.ok && agent?.status === 'done' && counted.length === 4 &&
        // a contagem é por conta: 1ª..4ª seguidas (pular uma conta sem o modelo no plano recomeça do zero)
        counted.every((t, i) => t.includes(`${i + 1}ª vez`)) &&
        // com outra conta disponível passa para ela na 5ª; sem nenhuma, segue tentando na mesma
        (logged.filter((a) => !a.limitedUntil).length > 1
          ? notices.some((t) => /5x na conta .* continuando na conta/.test(t))
          : notices.some((t) => /nenhuma outra conta disponível/.test(t))) && agent?.subagent?.model === 'gpt-6.3-astra' && top.some((t) => /\b2\b/.test(t))
    }
    if (kind === 'queue') {
      const top = c.items.filter((i) => i.kind === 'text' && !(i as any).parentId).map((i) => (i as any).text as string)
      result.queue = { replies: top, notices: c.items.filter((i) => i.kind === 'notice').map((i) => (i as any).text) }
      result.ok =
        result.ok && result.queuedBefore === 'queued' && result.deliveredItem === 'delivered' && (result.deliveredAfterMs as number) < 25_000 && top.some((t) => /banana/i.test(t))
    }
    if (kind.startsWith('image-')) {
      const user = c.items.find((i) => i.kind === 'user') as any
      const reply = c.items.filter((i) => i.kind === 'text' && !(i as any).parentId).map((i) => (i as any).text as string).join(' ')
      result.image = { attached: user?.images ?? null, reply }
      result.ok = result.ok && !!user?.images?.length && /vermelh/i.test(reply)
    }
    if (kind === 'ultracode-real') {
      // o painel de uso demora um pouco para refletir o gasto
      await new Promise((r) => setTimeout(r, 20_000))
      result.limitsAfter = await claudeLimits()
      const dir = join(homedir(), '.claude', 'projects')
      const sid = c.claudeSessionId
      const file = sid ? readdirSync(dir).map((p) => join(dir, p, sid + '.jsonl')).find((p) => existsSync(p)) : undefined
      const tools: Record<string, number> = {}
      const attach: string[] = []
      if (file) {
        for (const l of readFileSync(file, 'utf8').trim().split(/\r?\n/).map((x) => JSON.parse(x))) {
          if (l.type === 'assistant' && Array.isArray(l.message?.content))
            for (const b of l.message.content) if (b.type === 'tool_use') tools[b.name] = (tools[b.name] ?? 0) + 1
          const t = l.type === 'attachment' ? l.attachment?.type : null
          if (t && /ultra|workflow/i.test(t)) attach.push(t)
        }
      }
      result.transcript = { file, tools, attach }
      result.ok = result.ok && !!tools.Workflow && tasks.length > 0 && tasks.every((t) => t.status === 'completed')
    }
    if (kind === 'ultracode') {
      // o que o Claude Code anexou em cada turno (aviso de ultracode entrando/saindo, ferramenta Workflow)
      const dir = join(homedir(), '.claude', 'projects')
      const sid = c.claudeSessionId
      const file = sid ? readdirSync(dir).map((p) => join(dir, p, sid + '.jsonl')).find((p) => existsSync(p)) : undefined
      const perTurn: string[][] = []
      if (file) {
        for (const l of readFileSync(file, 'utf8').trim().split(/\r?\n/).map((x) => JSON.parse(x))) {
          // só as mensagens digitadas (o Claude Code também grava mensagens internas como "user")
          if (l.type === 'user' && !l.isMeta && typeof l.message?.content === 'string' && prompts.includes(l.message.content)) perTurn.push([])
          const t = l.type === 'attachment' ? l.attachment?.type : null
          if (t && /ultra_effort/.test(t)) perTurn[perTurn.length - 1]?.push(t)
          if (t === 'deferred_tools_delta' && (l.attachment.addedNames ?? []).includes('Workflow')) perTurn[perTurn.length - 1]?.push('+Workflow')
        }
      }
      result.ultracodePerTurn = perTurn
      const on = (i: number): boolean => !!perTurn[i]?.includes('ultra_effort_enter')
      result.ok = result.ok && on(0) && !on(1) && on(2) && (result.liveApplied as boolean[]).every(Boolean)
    }
  } catch (e) {
    if (!(e as any).done) {
      result.ok = false
      result.error = (e as Error).stack ?? String(e)
    }
  }
  for (const fn of cleanup) {
    try {
      await fn()
    } catch (e) {
      result.cleanupError = String(e)
    }
  }
  await flushAll()
  writeFileSync(out, JSON.stringify(result, null, 2))
  console.log('[selftest] resultado em', out, 'ok =', result.ok)
  app.quit()
}

/**
 * runtime: Claude Code e Codex encontrados no PC, e se abrem (lista de modelos e limites, sem gastar uso).
 * ORQUESTRA_SELFTEST_DOWNLOAD=1 baixa os dois do npm antes (use ORQUESTRA_DATA numa pasta de teste).
 */
async function runtimeSelfTest(out: string): Promise<void> {
  const result: Record<string, unknown> = { kind: 'runtime', startedAt: new Date().toISOString() }
  try {
    let t = Date.now()
    result.found = await refreshRuntime()
    result.detectMs = Date.now() - t
    const download = !!process.env.ORQUESTRA_SELFTEST_DOWNLOAD
    if (download) {
      t = Date.now()
      await Promise.all([downloadRuntime('claude'), downloadRuntime('codex')])
      result.downloadMs = Date.now() - t
    }
    const st = runtimeStatus()
    result.using = st
    // Codex: abre o app-server e lista os modelos (sem conta não precisa de login)
    t = Date.now()
    const models = await listCodexModels().catch((e) => String(e))
    result.codexModels = Array.isArray(models) ? models.map((m) => m.id) : models
    result.codexMs = Date.now() - t
    // Claude: canal de controle do SDK (modelos e limites, sem mandar mensagem)
    t = Date.now()
    await refreshClaudeUsage().catch((e) => (result.claudeError = String(e)))
    const u = getClaudeUsage()
    result.claude = { loggedIn: u.loggedIn, models: u.models.length, fiveHour: u.fiveHour?.usedPercent ?? null }
    result.claudeMs = Date.now() - t
    const downloaded = (k: 'claude' | 'codex'): boolean => !download || (!st[k].error && (st[k].source === 'app' || st[k].source === 'pc'))
    result.ok =
      !!st.claude.path && !!st.codex.path && Array.isArray(models) && models.length > 0 && u.loggedIn && u.models.length > 0 && downloaded('claude') && downloaded('codex')
  } catch (e) {
    result.ok = false
    result.error = String((e as Error)?.stack ?? e)
  }
  writeFileSync(out, JSON.stringify(result, null, 2))
  console.log('[selftest] resultado em', out, 'ok =', result.ok)
  app.quit()
}
