// Il plugin OpenClaw per l'ufficio: osserva e scrive eventi in `<cervello>/.eventi/openclaw.jsonl`. Non blocca e non cambia niente
// (solo hook di osservazione, mai `before_*` né `reply_dispatch`) e ogni gestore ignora i propri errori: il gateway non ne risente.
import { homedir } from 'node:os'

import { scriviEvento } from '../../mod/hooks/eventi.ts'
import { join } from '../../mod/hooks/paths.ts'
import { creaTraduttore, type Evento } from './eventi.ts'

/** Oltre questo numero di eventi al minuto si scarta: un guasto non deve riempire il disco. */
export const AL_MINUTO = 300
/** Gli eventi che chiudono qualcosa passano anche oltre il tetto, fino al doppio: scartarli lascerebbe una scrivania a "lavora" per sempre. */
const CHIUSURE = new Set(['tool-end', 'turn-end', 'report'])

type Gestore = (evento: unknown, ctx?: unknown) => void

/** Quello che serve dell'API dei plugin di OpenClaw. */
export interface ApiPlugin {
  registrationMode?: string
  pluginConfig?: unknown
  logger?: { warn?: (messaggio: string) => void }
  on(hook: string, gestore: Gestore): void
  agent?: {
    events?: {
      registerAgentEventSubscription?: (sottoscrizione: { id: string; streams: string[]; phases: string[]; payload: 'metadata'; handle: Gestore }) => unknown
    }
  }
}

export const cartellaCervello = (config: unknown): string => {
  const scelta = typeof config === 'object' && config !== null ? (config as Record<string, unknown>).cervello : undefined
  return typeof scelta === 'string' && scelta !== '' ? scelta : process.env.AUTOSTRADA_CERVELLO || join(homedir(), '.claude', 'cervello')
}

export function registra(api: ApiPlugin, scrivi: (brain: string, evento: Evento) => void = (brain, evento) => scriviEvento(brain, 'openclaw', evento)): void {
  // Negli altri modi (metadati della riga di comando, scoperta) il plugin non gira: non si registra niente.
  if (api.registrationMode !== undefined && api.registrationMode !== 'full') return
  const brain = cartellaCervello(api.pluginConfig)
  const traduttore = creaTraduttore()
  let minuto = 0
  let scritti = 0
  let avvisato = false

  const sicuro =
    (traduci: (evento: unknown, ctx: unknown) => Evento[]): Gestore =>
    (evento, ctx) => {
      try {
        for (const e of traduci(evento, ctx)) {
          const ora = Math.floor(Date.now() / 60_000)
          if (ora !== minuto) {
            minuto = ora
            scritti = 0
          }
          if (scritti < (CHIUSURE.has(e.kind) ? 2 * AL_MINUTO : AL_MINUTO)) {
            scritti++
            scrivi(brain, e)
          }
        }
      } catch (err) {
        if (!avvisato) {
          avvisato = true
          api.logger?.warn?.(`autostrada-eventi: non riesco a scrivere gli eventi (${err instanceof Error ? err.message.slice(0, 120) : 'errore'})`)
        }
      }
    }

  api.on('session_start', sicuro(traduttore.sessioneAvviata))
  api.on('session_end', sicuro(traduttore.sessioneFinita))
  api.on('after_tool_call', sicuro(traduttore.strumentoFinito))
  api.on('subagent_spawned', sicuro(traduttore.subagentNato))
  api.on('subagent_ended', sicuro(traduttore.subagentFinito))
  api.on('model_call_started', sicuro(traduttore.modello))
  api.agent?.events?.registerAgentEventSubscription?.({
    id: 'autostrada-eventi',
    streams: ['lifecycle', 'tool'],
    phases: ['start', 'end', 'error'],
    payload: 'metadata',
    handle: sicuro(evento => traduttore.agente(evento)),
  })
}
