// Lo stato dell'ufficio, ricostruito dagli eventi che la mod manda: chi c'è, cosa fa, quanto ha lavorato.
import { FONTI } from '../hooks/eventi.ts'
import { cercaCiclo, ricorda, type Ciclo } from './loops.ts'

export const MAIN = 'main'
/** Dopo questo silenzio un agente senza strumenti in corso dorme. */
export const IDLE_MS = 20_000
const RECENT = 5
const MINUTES = 15
const MAX_AGENTS = 60
/** Gli strumenti in corso di una scrivania: oltre, si dimentica il più vecchio (uno che non finisce mai non deve riempire la memoria). */
const MAX_RUNNING = 50
const MAX_REPORTS = 10
const KINDS = new Set(['spawn', 'report', 'tool', 'tool-end', 'turn', 'turn-end'])

/** Un evento come arriva dalla mod o dal plugin: i campi sono tutti da controllare. */
export type OfficeEvent = Record<string, unknown>
type Status = 'running' | 'completed' | 'failed' | 'stopped'
interface Desk {
  id: string
  parent: string | null
  type: string
  model: string
  effort: string
  task: string
  status: Status
  running: Map<string, { label: string; t: number }>
  turn: boolean
  recent: { label: string; ok: boolean; t: number }[]
  lastActive: number
  minutes: Map<number, number>
  /** Gli ultimi passi (le etichette degli strumenti), per accorgersi di chi gira in tondo. */
  steps: string[]
  loop: Ciclo | null
  order: number
}
export interface DeskView {
  id: string
  parent: string | null
  type: string
  model: string
  effort: string
  task: string
  state: 'lavora' | 'errore' | 'finito' | 'fermato' | 'dorme'
  isAsleep: boolean
  monitor: string
  since: number | null
  recent: Desk['recent']
  activity: number[]
  /** Da quale programma arriva la scrivania, dal prefisso del suo id. */
  origin: 'claude' | 'opencode' | 'openclaw'
  /** Se l'agente ripete gli stessi passi: solo un avviso, niente si ferma. */
  loop: Ciclo | null
}
export interface Report {
  agent: string
  t: number
  status: Status
  model: string
  effort: string
  text: string
}
export interface OfficeSnapshot {
  agents: DeskView[]
  reports: Report[]
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : '')

/** Lavora se ha uno strumento in corso, o un turno aperto con attività recente. */
const isBusy = (a: Desk, now: number) => a.running.size > 0 || (a.turn && now - a.lastActive < IDLE_MS)

export function createOffice() {
  const agents = new Map<string, Desk>()
  const reports: Report[] = []
  let next = 0

  /** Troppe scrivanie: lascia il posto quella attiva da più tempo, di preferenza una che non sta lavorando. Gli eventi non sono verificati: la memoria ha un tetto in ogni caso. */
  function makeRoom(keep: string) {
    const now = Date.now()
    const others = [...agents.values()].filter(x => x.id !== MAIN && x.id !== keep)
    const resting = others.filter(x => !isBusy(x, now))
    let oldest: Desk | undefined
    for (const x of resting.length > 0 ? resting : others) if (oldest === undefined || x.lastActive < oldest.lastActive) oldest = x
    if (oldest !== undefined) dismiss(oldest.id)
  }

  /** `keep` è una scrivania che non deve cedere il posto: quella che l'evento in corso sta usando. */
  function agent(id: string, keep = ''): Desk {
    let a = agents.get(id)
    if (!a) {
      if (agents.size >= MAX_AGENTS) makeRoom(keep)
      a = {
        id,
        parent: id === MAIN ? null : MAIN,
        type: id === MAIN ? 'Claude' : 'agente',
        model: '',
        effort: '',
        task: '',
        status: 'running',
        running: new Map(),
        turn: false,
        recent: [],
        lastActive: 0,
        minutes: new Map(),
        steps: [],
        loop: null,
        order: next++,
      }
      agents.set(id, a)
    }
    return a
  }

  function count(a: Desk, t: number) {
    const minute = Math.floor(t / 60_000)
    a.minutes.set(minute, (a.minutes.get(minute) ?? 0) + 1)
    for (const key of a.minutes.keys()) if (key < minute - MINUTES) a.minutes.delete(key)
    // Istanti fuori ordine non fanno crescere la mappa: si tengono solo i minuti più recenti.
    while (a.minutes.size > MINUTES * 2) a.minutes.delete(Math.min(...a.minutes.keys()))
  }

  /** Il genitore dichiarato da un evento, se non chiude un cerchio (sé stesso o un suo discendente); altrimenti la principale. */
  function parentFor(id: string, declared: string): string {
    let cursor: string | null | undefined = declared
    for (let i = 0; i <= MAX_AGENTS && cursor !== undefined && cursor !== null; i++) {
      if (cursor === id) return MAIN
      cursor = agents.get(cursor)?.parent
    }
    return declared
  }

  /** Applica un evento; risponde false se non è un evento valido. */
  function apply(event: OfficeEvent | null | undefined): boolean {
    if (!event || typeof event.kind !== 'string' || !KINDS.has(event.kind) || typeof event.agent !== 'string' || event.agent === '') return false
    // Un istante nel futuro terrebbe la scrivania sveglia e al sicuro dallo sfratto per sempre: oltre un minuto da adesso non vale.
    const now = Date.now()
    const t = typeof event.t === 'number' && Number.isFinite(event.t) ? Math.min(event.t, now + 60_000) : now
    const a = agent(text(event.agent, 80))
    a.lastActive = Math.max(a.lastActive, t)
    switch (event.kind) {
      case 'spawn':
        a.parent = parentFor(a.id, text(event.parent, 80) || MAIN)
        a.type = text(event.type, 60) || 'agente'
        a.model = text(event.model, 60)
        a.effort = text(event.effort, 20)
        a.task = text(event.label, 120)
        a.status = 'running'
        a.steps = []
        a.loop = null
        agent(a.parent, a.id)
        break
      case 'report':
        a.status = event.status === 'failed' || event.status === 'stopped' ? event.status : 'completed'
        a.running.clear()
        a.turn = false
        a.loop = null
        if (a.type === 'agente') a.type = text(event.type, 60) || 'agente'
        if (event.type === 'revisore') {
          reports.unshift({ agent: a.id, t, status: a.status, model: a.model, effort: a.effort, text: text(event.text, 6000) })
          reports.length = Math.min(reports.length, MAX_REPORTS)
        }
        break
      case 'tool':
        if (a.running.size >= MAX_RUNNING) a.running.delete(a.running.keys().next().value as string)
        a.running.set(text(event.id, 120), { label: text(event.label, 120), t })
        a.status = 'running'
        count(a, t)
        if (text(event.label, 120) !== '') {
          ricorda(a.steps, text(event.label, 120))
          a.loop = cercaCiclo(a.steps)
        }
        break
      case 'tool-end': {
        const id = text(event.id, 120)
        const done = a.running.get(id)
        a.running.delete(id)
        if (done) {
          a.recent.unshift({ label: done.label, ok: event.ok !== false, t })
          a.recent.length = Math.min(a.recent.length, RECENT)
        }
        break
      }
      case 'turn':
        a.turn = true
        if (a.id === MAIN) a.status = 'running'
        // Il modello può cambiare a metà sessione (/model, un ripiego): vale quello del turno.
        if (typeof event.model === 'string' && event.model !== '') a.model = text(event.model, 60)
        break
      case 'turn-end':
        a.turn = false
        a.running.clear()
        break
    }
    return true
  }

  /** Quello che la pagina disegna: per ogni agente lo stato, il monitor, le ultime azioni e l'attività per minuto. */
  function snapshot(now = Date.now()): OfficeSnapshot {
    const minute = Math.floor(now / 60_000)
    const list = [...agents.values()].sort((x, y) => x.order - y.order).map((a): DeskView => {
      const current = [...a.running.values()].at(-1)
      const busy = isBusy(a, now)
      const state = busy ? 'lavora' : a.status === 'failed' ? 'errore' : a.status === 'completed' ? 'finito' : a.status === 'stopped' ? 'fermato' : 'dorme'
      return {
        id: a.id,
        parent: a.parent,
        type: a.type,
        model: a.model,
        effort: a.effort,
        task: a.task,
        state,
        isAsleep: !busy,
        monitor: current?.label ?? '',
        since: current?.t ?? null,
        recent: a.recent,
        activity: Array.from({ length: MINUTES }, (_, i) => a.minutes.get(minute - MINUTES + 1 + i) ?? 0),
        origin: a.id.startsWith(FONTI.opencode) ? 'opencode' : a.id.startsWith(FONTI.openclaw) ? 'openclaw' : 'claude',
        loop: a.loop === null ? null : { passi: [...a.loop.passi], volte: a.loop.volte },
      }
    })
    return { agents: list, reports }
  }

  /** Toglie una scrivania (mai quella principale). Chi lavorava per lei passa sotto la principale; se l'agente è ancora vivo e manda eventi, ricompare. */
  function dismiss(id: string): boolean {
    if (id === MAIN || !agents.delete(id)) return false
    for (const a of agents.values()) if (a.parent === id) a.parent = MAIN
    return true
  }

  /** Toglie le scrivanie di chi ha finito (riuscito, fallito o fermato); risponde quante. */
  function clearFinished(): number {
    const done = [...agents.values()].filter(a => a.id !== MAIN && a.status !== 'running')
    for (const a of done) dismiss(a.id)
    return done.length
  }

  return { apply, snapshot, dismiss, clearFinished }
}
