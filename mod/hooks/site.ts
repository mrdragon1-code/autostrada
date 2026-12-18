// Il sito locale del cervello: la mod avvia il server Node e gli parla con righe JSON su stdin e stdout.
import type { EngineInterface } from 'claude-code'

const READ_TIMEOUT_MS = 10_000

/** Il server in esecuzione: il token del processo e quello che ha scritto e non è ancora stato letto. */
export interface Site {
  token: Awaited<ReturnType<EngineInterface['process']['open']>>['token']
  port: number
  buffer: string
  /** Le richieste di un codice d'ingresso che aspettano la risposta, in ordine. */
  waiting: ((code: string | undefined) => void)[]
  /** Il server è uscito: il lettore si è fermato. */
  isClosed: boolean
  /** È il sito acceso da solo (systemd), raggiunto con il ponte: resta acceso anche dopo la sessione. */
  isShared: boolean
  /** Le richieste del sito (scelte e azioni della persona) non ancora smistate. */
  inbox: ServerMessage[]
  /** Sveglia chi aspetta una richiesta in `nextAction`. */
  wake: (() => void) | undefined
}

/** Una riga del server: `type` più campi da controllare prima di usarli. */
export interface ServerMessage {
  type: string
  [field: string]: unknown
}

/** La prossima riga JSON del server; ignora righe non JSON. Rifiuta se il server esce, o tace oltre `deadline`. */
async function nextMessage($: EngineInterface, site: Pick<Site, 'token' | 'buffer'>, deadline = Infinity): Promise<ServerMessage> {
  for (;;) {
    const newline = site.buffer.indexOf('\n')
    if (newline >= 0) {
      const line = site.buffer.slice(0, newline).trim()
      site.buffer = site.buffer.slice(newline + 1)
      try {
        return JSON.parse(line) as ServerMessage
      } catch {
        continue
      }
    }
    if (deadline !== Infinity && (await $.clock.now()) > deadline) throw new Error('il server non risponde')
    const piece = await $.process.read({ token: site.token })
    if ('exit' in piece) throw new Error(`il server si è chiuso (codice ${piece.exit.code ?? piece.exit.signal ?? '?'})`)
    if (piece.stream === 'stdout' && 'text' in piece) site.buffer += piece.text
  }
}

async function expect($: EngineInterface, site: Pick<Site, 'token' | 'buffer'>, type: string): Promise<ServerMessage> {
  const deadline = (await $.clock.now()) + READ_TIMEOUT_MS
  for (;;) {
    const message = await nextMessage($, site, deadline)
    if (message.type === 'error') throw new Error(typeof message.message === 'string' ? message.message : 'errore del server')
    if (message.type === type) return message
  }
}

/** Avvia un programma del sito con Node e ne aspetta il `ready`. */
async function launch($: EngineInterface, script: string, env: Record<string, string>): Promise<Site> {
  const opened = await $.process.open({ argv: ['node', `${$.plugin.root}/server/${script}`], env }).catch((err: unknown) => {
    throw new Error(`Node.js non si avvia (serve node nel PATH): ${err instanceof Error ? err.message : String(err)}`)
  })
  const pending = { token: opened.token, buffer: '' }
  try {
    const ready = await expect($, pending, 'ready')
    if (typeof ready.port !== 'number') throw new Error('porta mancante')
    return { ...pending, port: ready.port, waiting: [], isClosed: false, isShared: script === 'ponte.mjs', inbox: [], wake: undefined }
  } catch (err) {
    await $.process.close({ token: opened.token }).catch(() => undefined)
    throw err
  }
}

/**
 * Apre il sito con le variabili della sessione più i percorsi del cervello. Se il sito acceso da solo (porta fissa) c'è,
 * la sessione ci si collega con `ponte.mjs`: un solo sito, una sola porta. Altrimenti avvia un sito suo, come prima.
 * Se Node non parte non si riprova: il secondo tentativo fallirebbe allo stesso modo.
 */
export async function startSite($: EngineInterface, brain: string, claudeDir: string): Promise<Site> {
  const env = { ...(await $.process.hookEnv()), AUTOSTRADA_BRAIN: brain, AUTOSTRADA_CLAUDE: claudeDir }
  try {
    return await launch($, 'ponte.mjs', env)
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Node.js non si avvia')) throw err
  }
  return launch($, 'server.mjs', env)
}

/**
 * Legge quello che il server scrive finché resta acceso: i codici d'ingresso vanno a chi li ha chiesti
 * con `entryUrl`, il resto (le richieste del sito) in coda per `nextAction`.
 * È l'unico a leggere lo stdout del server dopo l'avvio.
 */
export async function pumpSite($: EngineInterface, site: Site) {
  try {
    for (;;) {
      const message = await nextMessage($, site)
      if (message.type === 'code') site.waiting.shift()?.(typeof message.code === 'string' ? message.code : undefined)
      else {
        site.inbox.push(message)
        site.wake?.()
      }
    }
  } catch {
    site.isClosed = true
    for (const answer of site.waiting.splice(0)) answer(undefined)
    site.wake?.()
  }
}

/** La prossima richiesta del sito, in ordine; undefined quando il server si è chiuso. */
export async function nextAction(site: Site): Promise<ServerMessage | undefined> {
  for (;;) {
    const message = site.inbox.shift()
    if (message) return message
    if (site.isClosed) return undefined
    await new Promise<void>(resolve => {
      site.wake = resolve
    })
    site.wake = undefined
  }
}

/** Un indirizzo d'ingresso nuovo: il codice vale una volta, per cinque minuti. Serve `pumpSite` in corso. */
export async function entryUrl($: EngineInterface, site: Site): Promise<string> {
  if (site.isClosed) throw new Error('il server si è chiuso')
  const answer = new Promise<string | undefined>(resolve => site.waiting.push(resolve))
  await $.process.send({ token: site.token, text: `${JSON.stringify({ type: 'code' })}\n` })
  const code = await Promise.race([answer, $.clock.sleep(READ_TIMEOUT_MS).then(() => undefined)])
  if (code === undefined) throw new Error('il server non ha dato il codice')
  return `http://127.0.0.1:${site.port}/?c=${encodeURIComponent(code)}`
}

export async function stopSite($: EngineInterface, site: Site) {
  await $.process.close({ token: site.token }).catch(() => undefined)
}

/** Apre il browser predefinito, senza shell. Se non ci riesce, l'indirizzo resta nel messaggio. */
export async function openBrowser($: EngineInterface, url: string): Promise<boolean> {
  const { sysname } = await $.session.machine()
  const argv = /windows/i.test(sysname)
    ? ['rundll32', 'url.dll,FileProtocolHandler', url]
    : /darwin/i.test(sysname)
      ? ['open', url]
      : ['xdg-open', url]
  return $.process.run(argv, { timeoutMs: 10_000 }).then(
    result => result.exitCode === 0,
    () => false,
  )
}

/**
 * Apre una cartella nel gestore file del sistema, senza shell: Esplora file, Finder o quello di Linux (xdg-open).
 * Su Windows passa dallo stesso gestore che apre il browser (`url.dll`): lanciato da qui, `explorer.exe` non
 * apriva nessuna finestra e usciva comunque con 1.
 */
export async function openFolder($: EngineInterface, path: string): Promise<boolean> {
  const { sysname } = await $.session.machine()
  const argv = /windows/i.test(sysname)
    ? ['rundll32', 'url.dll,FileProtocolHandler', path.replace(/\//g, '\\')]
    : /darwin/i.test(sysname)
      ? ['open', path]
      : ['xdg-open', path]
  return $.process.run(argv, { timeoutMs: 10_000 }).then(
    result => result.exitCode === 0,
    () => false,
  )
}

/** Manda un messaggio al server, senza aspettare: se il server non c'è più, il messaggio si perde. */
export function tellSite($: EngineInterface, site: Site, message: unknown) {
  void $.process.send({ token: site.token, text: `${JSON.stringify(message)}\n` }).catch(() => undefined)
}
