// Porta nel sito le richieste di permesso di opencode e ne rimanda la risposta. Parla solo con il servizio locale
// (127.0.0.1) con la sua password; non si risponde mai "always": una scelta qui vale una volta sola.
import type { Approvals, Decision } from './approvazioni.ts'

export const OPENCODE_URL = 'http://127.0.0.1:49374'
const MAX_LINE = 256 * 1024
const MAX_LOCATIONS = 20

interface Location {
  directory?: string
}
interface PermissionData {
  id?: unknown
  sessionID?: unknown
  action?: unknown
  resources?: unknown
  message?: unknown
}
interface EventData {
  id?: unknown
  sessionID?: unknown
  requestID?: unknown
}
interface ServerEvent {
  type?: unknown
  location?: Location
  data?: PermissionData & EventData
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/
const text = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback)

export interface FollowOptions {
  approvals: Approvals
  /** La password del servizio (utente `opencode`); senza, nessuna autenticazione. */
  password?: string
  base?: string
  fetchFn?: typeof fetch
  /** Attesa prima di riconnettersi, in ms (cresce fino a 30 s). */
  retryMs?: number
}

const query = (location?: Location) => (location?.directory ? `?location%5Bdirectory%5D=${encodeURIComponent(location.directory)}` : '')

/** Si collega al flusso di eventi e si risincronizza a ogni connessione. Fermare un agente (non c'è una pausa) passa da `ferma` della richiesta. */
export function followOpencodePermissions({ approvals, password, base = OPENCODE_URL, fetchFn = fetch, retryMs = 1000 }: FollowOptions) {
  const headers: Record<string, string> = password ? { Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` } : {}
  const controller = new AbortController()
  const locations = new Map<string, Location>()

  const post = async (path: string, location: Location | undefined, body?: unknown) => {
    const res = await fetchFn(`${base}${path}${query(location)}`, {
      method: 'POST',
      headers: { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    })
    // 404: la richiesta non c'è più (risposta altrove): va bene così.
    if (!res.ok && res.status !== 404) throw new Error(`opencode ha risposto ${res.status}`)
  }

  const ask = (data: PermissionData, location: Location | undefined) => {
    if (!SAFE_ID.test(text(data.id)) || !SAFE_ID.test(text(data.sessionID))) return
    const id = text(data.id)
    const sessionID = text(data.sessionID)
    if (location?.directory && locations.size < MAX_LOCATIONS) locations.set(location.directory, location)
    const resources = Array.isArray(data.resources) ? data.resources.filter((r): r is string => typeof r === 'string') : []
    approvals.add({
      key: `opencode:${id}`,
      allaScadenza: 'lascia',
      fonte: 'opencode',
      agente: sessionID,
      strumento: text(data.action, 'azione'),
      etichetta: [resources.join(' '), text(data.message)].filter(Boolean).join(' · ') || text(data.action),
      rispondi: (decision: Decision) => post(`/api/session/${sessionID}/permission/${id}/reply`, location, { decision }),
      ferma: () => post(`/api/session/${sessionID}/interrupt`, location),
    })
  }

  const resync = async () => {
    for (const location of [undefined, ...locations.values()]) {
      const res = await fetchFn(`${base}/api/permission/request${query(location)}`, { headers, signal: AbortSignal.timeout(10_000) })
      if (!res.ok) continue
      const body = (await res.json()) as { location?: Location; data?: PermissionData[] }
      for (const item of Array.isArray(body.data) ? body.data : []) ask(item, body.location ?? location)
    }
  }

  const handle = (event: ServerEvent) => {
    if (event.type === 'permission.asked' && event.data) ask(event.data, event.location)
    else if (event.type === 'permission.replied' && event.data) approvals.forget(`opencode:${text(event.data.requestID)}`)
  }

  async function run() {
    let wait = retryMs
    while (!controller.signal.aborted) {
      try {
        const res = await fetchFn(`${base}/api/event`, { headers, signal: controller.signal })
        if (!res.ok || !res.body) throw new Error(`eventi: ${res.status}`)
        wait = retryMs
        await resync().catch(() => undefined)
        const decoder = new TextDecoder()
        let buffer = ''
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          buffer += decoder.decode(chunk, { stream: true })
          if (buffer.length > MAX_LINE * 4) buffer = buffer.slice(-MAX_LINE)
          let end: number
          while ((end = buffer.indexOf('\n\n')) !== -1) {
            const block = buffer.slice(0, end)
            buffer = buffer.slice(end + 2)
            const data = block
              .split('\n')
              .filter(line => line.startsWith('data:'))
              .map(line => line.slice(5).trimStart())
              .join('\n')
            if (data === '' || data.length > MAX_LINE) continue
            try {
              handle(JSON.parse(data) as ServerEvent)
            } catch {
              // Un evento che non si legge si salta.
            }
          }
        }
      } catch {
        // Servizio spento o connessione caduta: si riprova.
      }
      if (controller.signal.aborted) return
      await new Promise(resolve => setTimeout(resolve, wait).unref())
      wait = Math.min(wait * 2, 30_000)
    }
  }
  void run()

  return { stop: () => controller.abort() }
}
