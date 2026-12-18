// Gli eventi di opencode per l'ufficio: una riga JSON per evento in `<cervello>/.eventi/opencode.jsonl`, solo etichette brevi e redatte.
import { basename } from 'node:path'

import { fileEventi as fileDi, scriviEvento as scrivi, type Evento } from '../../mod/hooks/eventi.ts'
import { redact } from '../../mod/hooks/redact.ts'

export type { Evento }

export const fileEventi = (brain: string) => fileDi(brain, 'opencode')

export const scriviEvento = (brain: string, event: Evento): void => scrivi(brain, 'opencode', event)

const REGISTRO = '__autostradaScrittori'

/**
 * Ogni posizione di opencode carica il plugin e riceve gli eventi di tutte le altre: con due posizioni vive ogni evento
 * finirebbe due volte nel file. Scrive la più anziana tra le istanze vive per quel file; se se ne va, tocca alla successiva.
 */
export function prenotaScrittore(brain: string): { tocca(): boolean; rilascia(): void } {
  const globale = globalThis as Record<string, unknown>
  const registro = (globale[REGISTRO] ??= new Map<string, Set<symbol>>()) as Map<string, Set<symbol>>
  const file = fileEventi(brain)
  const coda = registro.get(file) ?? new Set<symbol>()
  registro.set(file, coda)
  const io = Symbol('scrittore')
  coda.add(io)
  return {
    tocca: () => coda.values().next().value === io,
    rilascia: () => void coda.delete(io),
  }
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** L'etichetta breve di uno strumento: mai il contenuto di un file, solo comando o nome. */
export function etichetta(name: string, input: unknown): string {
  const data = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const command = typeof data.command === 'string' ? data.command : undefined
  const file = [data.filePath, data.path, data.file].find((value): value is string => typeof value === 'string')
  if (command !== undefined) return cut(redact(`${name}: ${command}`.replace(/\s+/g, ' ')), 80)
  if (file !== undefined) return cut(`${name}: ${basename(file)}`, 80)
  return name
}

/** Un id corto e stabile per la scrivania di una sessione opencode. */
export const idScrivania = (sessionID: string) => `oc-${sessionID.slice(-8)}`

interface Sessione {
  agent: string
  parent: string
  model: string
  label: string
  /** Agente e modello dell'ultimo `spawn` scritto. */
  annunciato?: string
}

export interface EventoOpencode {
  type: string
  created?: number
  data?: Record<string, any>
}

const modelloTesto = (m: any) => (m ? `${m.providerID}/${m.id}${m.variant && m.variant !== 'default' ? `#${m.variant}` : ''}` : '')

/** Traduce gli eventi di opencode in quelli dell'ufficio, ricordando sessioni e strumenti. */
export function creaTraduttore() {
  const sessioni = new Map<string, Sessione>()
  const strumenti = new Map<string, string>()

  return (ev: EventoOpencode): Evento[] => {
    const data = ev.data ?? {}
    const sid: string | undefined = data.sessionID
    if (sid === undefined) return []
    const t = ev.created ?? Date.now()
    const agent = idScrivania(sid)
    const info = sessioni.get(sid)
    const spawn = (s: Sessione): Evento => {
      s.annunciato = `${s.agent} ${s.model}`
      sessioni.set(sid, s)
      return { kind: 'spawn', t, agent, parent: s.parent, type: s.agent, model: s.model, effort: '', label: s.label }
    }
    switch (ev.type) {
      case 'session.created':
        return [
          spawn({
            agent: data.agent ?? 'build',
            parent: data.parentID ? idScrivania(data.parentID) : '',
            model: modelloTesto(data.model),
            label: cut(redact(String(data.title ?? '')), 80),
          }),
        ]
      case 'session.step.started': {
        // La sessione principale può nascere prima del plugin: senza `session.created` la scrivania prende il nome qui.
        const next: Sessione = { parent: '', label: '', ...info, agent: data.agent ?? info?.agent ?? 'build', model: modelloTesto(data.model) }
        if (next.annunciato === `${next.agent} ${next.model}`) return []
        return [spawn(next)]
      }
      case 'session.execution.started':
        return [{ kind: 'turn', t, agent }]
      case 'session.tool.input.started':
        strumenti.set(String(data.id), String(data.name ?? 'strumento'))
        return []
      case 'session.tool.called':
        return [{ kind: 'tool', t, agent, id: String(data.id), label: etichetta(strumenti.get(String(data.id)) ?? 'strumento', data.input) }]
      case 'session.tool.success':
      case 'session.tool.failed':
      case 'session.tool.error':
        strumenti.delete(String(data.id))
        return [{ kind: 'tool-end', t, agent, id: String(data.id), ok: ev.type === 'session.tool.success' }]
      case 'session.execution.succeeded':
      case 'session.execution.failed':
      case 'session.execution.interrupted':
        return [{ kind: 'turn-end', t, agent, ok: ev.type === 'session.execution.succeeded' }]
      default:
        return []
    }
  }
}
