// Porta nel sito le richieste di permesso di opencode (CLI e app desktop usano lo stesso servizio) e ne rimanda la
// risposta. Parla solo con il servizio su questo computer con la sua password; non si risponde mai "always": una scelta
// qui vale una volta sola. Una richiesta resta sul sito finché è aperta in opencode: lo si ricontrolla a intervalli.
import fs from 'node:fs'

import type { Approvals, Decision } from './approvazioni.ts'

export const OPENCODE_URL = 'http://127.0.0.1:49374'
const MAX_LINE = 256 * 1024
const MAX_LOCATIONS = 20
/** Quante richieste si ricordano e quante sessioni al lavoro si interrogano a ogni ricontrollo. */
const MAX_VISTE = 200
const MAX_SESSIONI = 50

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

export interface Servizio {
  base: string
  /** La password del servizio (utente `opencode`); senza, nessuna autenticazione. */
  password?: string
}

/** Solo `http` verso questo computer: a quell'indirizzo si manda la password. */
function locale(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined
  try {
    const u = new URL(url)
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) ? u.origin : undefined
  } catch {
    return undefined
  }
}

/** Indirizzo e password dai `service.json` di opencode (il primo che ha il dato vince); `base` scelta a mano ha la precedenza, ma anch'essa solo se locale. */
export function leggiServizio(files: string[], base?: string): Servizio {
  let url = locale(base)
  let password: string | undefined
  for (const file of files) {
    try {
      const dati = JSON.parse(fs.readFileSync(file, 'utf8')) as { url?: unknown; password?: unknown }
      url ??= locale(dati.url)
      if (password === undefined && typeof dati.password === 'string' && dati.password !== '') password = dati.password
    } catch {
      // File assente o illeggibile: si passa al prossimo.
    }
  }
  return { base: url ?? OPENCODE_URL, password }
}

export interface FollowOptions extends Partial<Servizio> {
  approvals: Approvals
  /** Riletto a ogni connessione: il servizio può ripartire con un altro indirizzo. Ha la precedenza su `base` e `password`. */
  servizio?: () => Servizio
  fetchFn?: typeof fetch
  /** Attesa prima di riconnettersi, in ms (cresce fino a 30 s). */
  retryMs?: number
  /** Ogni quanto si ricontrolla che le richieste mostrate siano ancora aperte, in ms. */
  controlloMs?: number
}

const query = (location?: Location) => (location?.directory ? `?location%5Bdirectory%5D=${encodeURIComponent(location.directory)}` : '')

/** Si collega al flusso di eventi e si risincronizza a ogni connessione. Fermare un agente (non c'è una pausa) passa da `ferma` della richiesta. */
export function followOpencodePermissions({ approvals, password, base = OPENCODE_URL, servizio, fetchFn = fetch, retryMs = 1000, controlloMs = 15_000 }: FollowOptions) {
  let attuale: Servizio = { base, password }
  const headers = (): Record<string, string> => (attuale.password ? { Authorization: `Basic ${Buffer.from(`opencode:${attuale.password}`).toString('base64')}` } : {})
  const controller = new AbortController()
  const locations = new Map<string, Location>()
  const viste = new Map<string, { sessionID: string; location?: Location }>()
  /** Con il flusso di eventi caduto non si mostra niente: non si saprebbe se è ancora aperta né si potrebbe rispondere. */
  let connesso = false
  /** Quelle a cui si sta rispondendo da qui, e quelle chiuse durante un ricontrollo: un elenco già letto non le deve far ricomparire. */
  const rispondendo = new Set<string>()
  const chiuseNelGiro = new Set<string>()

  const post = async (path: string, location: Location | undefined, body?: unknown) => {
    const res = await fetchFn(`${attuale.base}${path}${query(location)}`, {
      method: 'POST',
      headers: { ...headers(), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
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
    if (!connesso || rispondendo.has(id) || chiuseNelGiro.has(id)) return
    // Si mostra solo ciò che si può ricontrollare (e quindi togliere): oltre il tetto di `viste` si aspetta.
    if (viste.size >= MAX_VISTE && !viste.has(id)) return
    if (location?.directory && locations.size < MAX_LOCATIONS) locations.set(location.directory, location)
    viste.set(id, { sessionID, location: location ?? viste.get(id)?.location })
    const resources = Array.isArray(data.resources) ? data.resources.filter((r): r is string => typeof r === 'string') : []
    approvals.add({
      key: `opencode:${id}`,
      allaScadenza: 'mai',
      fonte: 'opencode',
      agente: sessionID,
      strumento: text(data.action, 'azione'),
      etichetta: [resources.join(' '), text(data.message)].filter(Boolean).join(' · ') || text(data.action),
      rispondi: async (decision: Decision) => {
        rispondendo.add(id)
        try {
          await post(`/api/session/${sessionID}/permission/${id}/reply`, location, { decision })
        } catch (error) {
          // Non è andata: in opencode è ancora aperta e al prossimo ricontrollo torna sul sito.
          rispondendo.delete(id)
          throw error
        }
        rispondendo.delete(id)
        chiusa(id)
      },
      ferma: () => post(`/api/session/${sessionID}/interrupt`, location),
    })
  }

  function chiusa(id: string) {
    chiuseNelGiro.add(id)
    viste.delete(id)
    approvals.forget(`opencode:${id}`)
  }

  const get = (path: string, location?: Location) => fetchFn(`${attuale.base}${path}${query(location)}`, { headers: headers(), signal: AbortSignal.timeout(10_000) })
  /** Il campo `data` di una risposta, o `undefined` se non si legge. */
  const corpo = async (res: Response) => {
    if (!res.ok) return undefined
    return (await res.json().catch(() => undefined)) as { location?: Location; data?: unknown } | undefined
  }

  const resync = async () => {
    chiuseNelGiro.clear()
    // Prima quelle già viste: un 404 vuol dire che in opencode non è più aperta.
    for (const [id, { sessionID, location }] of [...viste]) {
      const res = await get(`/api/session/${sessionID}/permission/${id}`, location)
      if (res.status === 404) chiusa(id)
      else {
        const data = (await corpo(res))?.data as PermissionData | undefined
        if (data && viste.has(id)) ask(data, location)
      }
    }
    for (const location of [undefined, ...locations.values()]) {
      const body = await corpo(await get('/api/permission/request', location))
      for (const item of Array.isArray(body?.data) ? (body.data as PermissionData[]) : []) ask(item, body?.location ?? location)
    }
    // Le richieste aperte in cartelle che il sito non conosce ancora si trovano dalle sessioni al lavoro.
    const attive = (await corpo(await get('/api/session/active')))?.data
    for (const sessionID of Object.keys(attive ?? {}).filter(s => SAFE_ID.test(s)).slice(0, MAX_SESSIONI)) {
      const data = (await corpo(await get(`/api/session/${sessionID}/permission`)))?.data
      for (const item of Array.isArray(data) ? (data as PermissionData[]) : []) ask(item, undefined)
    }
  }

  let inCorso = false
  const controlla = async () => {
    if (inCorso) return
    inCorso = true
    await resync().catch(() => undefined)
    chiuseNelGiro.clear()
    inCorso = false
  }

  const handle = (event: ServerEvent) => {
    if (event.type === 'permission.asked' && event.data) ask(event.data, event.location)
    else if (event.type === 'permission.replied' && event.data) chiusa(text(event.data.requestID))
  }

  async function run() {
    let wait = retryMs
    while (!controller.signal.aborted) {
      let timer: ReturnType<typeof setInterval> | undefined
      try {
        if (servizio) attuale = servizio()
        const res = await fetchFn(`${attuale.base}/api/event`, { headers: headers(), signal: controller.signal })
        if (!res.ok || !res.body) throw new Error(`eventi: ${res.status}`)
        wait = retryMs
        connesso = true
        await controlla()
        timer = setInterval(() => void controlla(), controlloMs)
        timer.unref()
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
      clearInterval(timer)
      connesso = false
      // Senza collegamento non si sa cosa è ancora aperto né si può rispondere: si tolgono, e tornano alla riconnessione.
      for (const id of viste.keys()) approvals.forget(`opencode:${id}`)
      if (controller.signal.aborted) return
      await new Promise(resolve => setTimeout(resolve, wait).unref())
      wait = Math.min(wait * 2, 30_000)
    }
  }
  void run()

  return { stop: () => controller.abort() }
}
