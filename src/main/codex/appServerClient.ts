import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createInterface } from 'node:readline'

type Json = unknown

interface RpcError {
  code: number
  message: string
  data?: Json
}

export class RpcRequestError extends Error {
  constructor(
    public readonly method: string,
    public readonly rpc: RpcError
  ) {
    super(`${method}: ${rpc.message}`)
  }
}

export interface ServerRequestHandler {
  (method: string, params: any): Promise<Json>
}

/**
 * Cliente JSON-RPC (JSON por linha, via stdio) para `codex app-server`.
 * Um processo por conta: cada um roda com CODEX_HOME apontando para a pasta da conta.
 *
 * Eventos:
 *  - 'notification' (method, params)
 *  - 'exit' (code)
 *  - 'stderr' (line)
 */
export class AppServerClient extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null
  private nextId = 1
  private pending = new Map<number | string, { resolve: (v: any) => void; reject: (e: Error) => void; method: string }>()
  private ready: Promise<void> | null = null
  private serverRequestHandler: ServerRequestHandler | null = null
  public userAgent: string | null = null

  constructor(
    readonly codexPath: string,
    private readonly codexHome: string,
    private readonly extraArgs: string[] = []
  ) {
    super()
    this.setMaxListeners(100)
  }

  get running(): boolean {
    return this.proc !== null
  }

  onServerRequest(handler: ServerRequestHandler): void {
    this.serverRequestHandler = handler
  }

  /** Inicia o processo (se preciso) e faz o handshake. */
  start(): Promise<void> {
    if (this.ready) return this.ready
    this.ready = new Promise<void>((resolve, reject) => {
      // RUST_LOG: o Codex não manda notificação quando refaz um pedido ao modelo (ex.: "modelo sem
      // capacidade", espera ~5 min); só escreve um WARN no log. Com isso o aviso sai no stderr e o app vê.
      const env = { ...process.env, CODEX_HOME: this.codexHome, RUST_LOG: process.env.RUST_LOG || 'error,codex_core::responses_retry=warn' }
      const proc = spawn(this.codexPath, [...this.extraArgs, 'app-server', '--listen', 'stdio://'], {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      })
      this.proc = proc

      const rl = createInterface({ input: proc.stdout })
      rl.on('line', (line) => this.onLine(line))
      const rlErr = createInterface({ input: proc.stderr })
      rlErr.on('line', (line) => this.emit('stderr', line))

      proc.on('error', (err) => {
        this.cleanup(err)
        reject(err)
      })
      proc.on('exit', (code) => {
        this.cleanup(new Error(`codex app-server saiu (código ${code})`))
        this.emit('exit', code)
      })

      this.request('initialize', {
        clientInfo: { name: 'orquestra', title: 'Orquestra', version: '0.1.11' },
        capabilities: { experimentalApi: false, requestAttestation: false }
      })
        .then((res: any) => {
          this.userAgent = res?.userAgent ?? null
          this.notify('initialized')
          resolve()
        })
        .catch((e) => {
          this.stop()
          reject(e)
        })
    })
    this.ready.catch(() => {
      this.ready = null
    })
    return this.ready
  }

  stop(): void {
    if (this.proc) {
      try {
        this.proc.kill()
      } catch {
        /* ignora */
      }
    }
    this.cleanup(new Error('cliente parado'))
  }

  /**
   * Para o processo e espera ele sair de fato. No Windows os arquivos da pasta da conta
   * (sqlite, locks) só liberam depois disso — apagar antes dá EPERM.
   */
  stopAndWait(timeoutMs = 8000): Promise<void> {
    const proc = this.proc
    if (!proc || proc.exitCode !== null) {
      this.stop()
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(done, timeoutMs)
      proc.once('exit', done)
      this.stop()
    })
  }

  private cleanup(err: Error): void {
    this.proc = null
    this.ready = null
    for (const p of this.pending.values()) p.reject(err)
    this.pending.clear()
  }

  private write(msg: object): void {
    if (!this.proc) throw new Error('codex app-server não está rodando')
    this.proc.stdin.write(JSON.stringify(msg) + '\n')
  }

  request<T = any>(method: string, params?: Json): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method })
      try {
        this.write(params === undefined ? { id, method } : { id, method, params })
      } catch (e) {
        this.pending.delete(id)
        reject(e as Error)
      }
    })
  }

  notify(method: string, params?: Json): void {
    this.write(params === undefined ? { method } : { method, params })
  }

  private onLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let msg: any
    try {
      msg = JSON.parse(trimmed)
    } catch {
      this.emit('stderr', trimmed)
      return
    }
    const hasId = msg.id !== undefined && msg.id !== null
    if (hasId && msg.method) {
      // Pedido do servidor (aprovações etc.)
      void this.handleServerRequest(msg.id, msg.method, msg.params)
    } else if (hasId) {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      if (msg.error) p.reject(new RpcRequestError(p.method, msg.error))
      else p.resolve(msg.result)
    } else if (msg.method) {
      this.emit('notification', msg.method, msg.params)
    }
  }

  private async handleServerRequest(id: number | string, method: string, params: any): Promise<void> {
    try {
      if (!this.serverRequestHandler) throw new Error(`sem handler para ${method}`)
      const result = await this.serverRequestHandler(method, params)
      this.write({ id, result })
    } catch (e) {
      try {
        this.write({ id, error: { code: -32603, message: (e as Error).message } })
      } catch {
        /* processo morreu */
      }
    }
  }
}
