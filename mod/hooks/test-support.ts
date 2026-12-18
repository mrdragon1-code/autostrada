// Il motore finto dei test: file system in memoria, ambiente, orologio, riga di stato e toast.
import type { On } from 'claude-code'
import { mock, type TestBody } from 'claude-code/testing'

export const CLAUDE = '/home/.claude'
export const BRAIN = `${CLAUDE}/cervello`
export const ROOT = '/lavoro/alfa'
export const NOW = Date.UTC(2026, 11, 12, 10, 30)

/** Il motore può passare percorsi Windows: qui diventano `/...` con la barra in avanti. */
const key = (path: string) => path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '').replace(/(?<=.)\/+$/, '')

export interface Engine {
  files: Record<string, string>
  mtimes: Record<string, number>
  statuses: (string | undefined)[]
  toasts: string[]
}

export interface EngineOptions {
  root?: string
  pluginData?: string
  /** Le impostazioni unite che legge `$.settings.read`. */
  settings?: Record<string, unknown>
  /** Gli strumenti di `$.tool.list`. */
  tools?: { name: string; description: string; mcp: boolean }[]
  /** Chiamata dopo ogni lettura di un file: per simulare chi lo cambia nel frattempo. */
  afterRead?: (path: string) => void
}

export function engine(on: On, files: Record<string, string>, { root = ROOT, pluginData = `${CLAUDE}/plugins/data/autostrada`, settings = {}, tools = [], afterRead }: EngineOptions = {}): Engine {
  const state: Engine = { files, mtimes: {}, statuses: [], toasts: [] }
  let clock = 1
  const touch = (path: string) => {
    clock += 1
    state.mtimes[path] = clock
  }
  for (const path of Object.keys(files)) touch(path)

  const children = (dir: string) => {
    const prefix = `${dir}/`
    const found = new Map<string, 'file' | 'dir'>()
    for (const path of Object.keys(state.files)) {
      if (!path.startsWith(prefix)) continue
      const rest = path.slice(prefix.length)
      const [first = ''] = rest.split('/')
      found.set(first, rest.includes('/') ? 'dir' : 'file')
    }
    return found
  }

  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: pluginData } }))
  on('session.root', () => ({ value: root }))
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'cervello' } }))
  on('fs.exists', (_, e) => ({ value: key(e.path) in state.files || children(key(e.path)).size > 0 }))
  on('fs.read', (_, e) => {
    const text = state.files[key(e.path)]
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)
    const start = e.offset ?? 0
    afterRead?.(key(e.path))
    return { value: e.length === undefined ? text.slice(start) : text.slice(start, start + e.length) }
  })
  // La versione di un file è il suo mtime finto: `ifVersion` scrive solo se il file sta ancora lì.
  on('fs.write', (_, e) => {
    const path = key(e.path)
    if (e.ifVersion !== undefined) {
      const now = path in state.files ? (state.mtimes[path] ?? 0) : 0
      if (now !== e.ifVersion) return { value: { isSet: false, version: now } } as never
    }
    state.files[path] = e.text ?? ''
    touch(path)
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: state.mtimes[path] } } as never
  })
  on('fs.stat', (_, e) => {
    const path = key(e.path)
    if (path in state.files) {
      const version = state.mtimes[path] ?? 0
      return { value: { kind: 'file', size: (state.files[path] ?? '').length, mtimeMs: version, isLink: false, version } } as never
    }
    if (children(path).size > 0) return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, version: 0 } } as never
    throw new Error(`ENOENT ${e.path}`)
  })
  on('tool.list', () => ({ value: tools }) as never)
  on('agent.list', () => ({ value: [] }))
  on('settings.read', (_, e) => ({ value: 'key' in e && typeof e.key === 'string' ? settings[e.key] : settings }) as never)
  on('fs.remove', (_, e) => {
    delete state.files[key(e.path)]
    return { value: undefined }
  })
  on('fs.list', (_, e) => {
    const dir = key(e.path ?? '')
    const found = children(dir)
    if (found.size === 0) throw new Error(`ENOENT ${e.path}`)
    return {
      value: [...found].map(([name, kind]) => ({
        name,
        kind,
        size: kind === 'file' ? (state.files[`${dir}/${name}`] ?? '').length : 0,
        mtimeMs: kind === 'file' ? (state.mtimes[`${dir}/${name}`] ?? 0) : 0,
        isLink: false,
      })),
    }
  })
  on('ui.status', (_, e) => {
    state.statuses.push(e.text)
    return { value: undefined }
  })
  on('ui.toast', (_, e) => {
    state.toasts.push(e.text)
    return { value: undefined }
  })
  return state
}

export const startSession = { cwd: ROOT, surface: 'terminal', isInteractive: true } as const

/** Una nota della memoria nativa, nel formato che scrive Claude Code. */
export const memoryNote = (name: string, description: string, type: string, body: string) =>
  `---\nname: ${name}\ndescription: ${description}\nmetadata:\n  type: ${type}\n---\n\n${body}\n`

/** Una riga di transcript con la cartella di lavoro, come la scrive Claude Code. */
export const transcript = (cwd: string) => `${JSON.stringify({ type: 'user', cwd, message: { role: 'user', content: 'ciao' } })}\n`

export type SiteMessage = Record<string, unknown>

/**
 * Il server del sito finto: risponde ai codici d'ingresso e lascia al test le richieste che farebbe il sito.
 * `ask` manda una richiesta alla mod e aspetta la sua risposta di tipo `reply` (di solito lo stato delle skill).
 */
/** Il server finto del sito. `sysname` e `exitCode` decidono come rispondono il sistema e i programmi lanciati. */
export function fakeSite(on: On, { sysname = 'Linux', exitCode = 0 } = {}) {
  const runs: string[][] = []
  const lines: string[] = []
  const sent: SiteMessage[] = []
  const waiters: { type: string; resolve: (message: SiteMessage) => void }[] = []
  let wake: (() => void) | undefined
  const push = (message: unknown) => {
    lines.push(`${JSON.stringify(message)}\n`)
    wake?.()
  }

  on('process.open', () => ({ value: { pid: 1 } }))
  on('process.read', async () => {
    while (lines.length === 0) await new Promise<void>(resolve => (wake = resolve))
    return { value: { stream: 'stdout', text: lines.shift() ?? '' } } as never
  })
  on('process.send', (_, e) => {
    const message = JSON.parse(e.text) as SiteMessage
    sent.push(message)
    if (message.type === 'code') push({ type: 'code', code: 'codice' })
    const waiter = waiters.find(w => w.type === message.type)
    if (waiter) {
      waiters.splice(waiters.indexOf(waiter), 1)
      waiter.resolve(message)
    }
    return { value: undefined }
  })
  on('process.close', () => ({ value: undefined }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    return { value: { exitCode, stdout: '', stderr: '' } } as never
  })
  on('session.machine', () => ({ value: { sysname } }) as never)
  // L'attesa del codice non scade mai nei test.
  on('clock.sleep', () => new Promise<never>(() => undefined))
  push({ type: 'ready', port: 4000 })

  return {
    sent,
    /** I programmi lanciati con `$.process.run` (browser, gestore file). */
    runs,
    /** Manda una richiesta senza aspettare risposta. */
    tell: push,
    /** Aspetta il prossimo messaggio della mod di tipo `type`. */
    next: (type: string) => new Promise<SiteMessage>(resolve => waiters.push({ type, resolve })),
    ask(message: unknown, reply = 'skills') {
      const answer = new Promise<SiteMessage>(resolve => waiters.push({ type: reply, resolve }))
      push(message)
      return answer
    },
  }
}

export const runCommand = (command: string, args = '') => ({ command, args, origin: { kind: 'composer' }, presentation: 'text' }) as never

/** Una sessione con il sito aperto da /cervello: risponde il sito finto e il primo catalogo che la mod gli manda. */
export async function openCatalog($: Parameters<TestBody>[0], on: On) {
  mock.store(on, { 'apri-all-avvio': false })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const site = fakeSite(on)
  await $.session.start(startSession)
  const first = site.next('catalog')
  await $.command.run(runCommand('cervello'))
  return { site, catalog: await first }
}
