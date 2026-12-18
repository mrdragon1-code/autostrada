// Gli eventi di OpenClaw per l'ufficio. Si traducono quelli dell'agente e degli hook di osservazione nella stessa forma di opencode.
// Niente testo di conversazioni, niente parametri degli strumenti, niente chiavi di sessione (che portano canali e interlocutori):
// la scrivania è un hash della chiave, le etichette sono nomi brevi e redatti, gli errori diventano un sì o un no.
import { createHash } from 'node:crypto'

import type { Evento } from '../../mod/hooks/eventi.ts'
import { redact } from '../../mod/hooks/redact.ts'

const MAX_SCHEDE = 300
const MAX_STRUMENTI = 500
const NOME = 'openclaw'

export type { Evento }

type Dati = Record<string, unknown>
const dati = (valore: unknown): Dati => (typeof valore === 'object' && valore !== null ? (valore as Dati) : {})
const testo = (valore: unknown, max: number): string => {
  if (typeof valore !== 'string') return ''
  // Si redige solo l'inizio: un testo enorme non deve costare tempo nel gateway, e il risultato è comunque cortissimo.
  const pulito = redact(valore.slice(0, max * 8)).replace(/\s+/g, ' ').trim()
  return pulito.length > max ? `${pulito.slice(0, max - 1)}…` : pulito
}
const nome = (valore: unknown): string | undefined => (typeof valore === 'string' && valore !== '' ? valore : undefined)
/** Un istante di OpenClaw vale solo se è vicino a adesso (millisecondi): un'altra unità o un orologio diverso falserebbero l'ufficio. */
const istante = (valore: unknown, adesso: number) => (typeof valore === 'number' && Number.isFinite(valore) && Math.abs(valore - adesso) < 10 * 60_000 ? valore : adesso)

/** Un id corto e stabile per la scrivania di una sessione; la chiave vera non esce mai. */
export const idScrivania = (chiave: string) => `cw-${createHash('sha256').update(chiave).digest('hex').slice(0, 8)}`

interface Scheda {
  tipo: string
  genitore: string
  modello: string
  etichetta: string
  annunciata: string
}

export interface Contesto {
  agentId?: unknown
  sessionKey?: unknown
  sessionId?: unknown
  runId?: unknown
  requesterSessionKey?: unknown
}

const ESITO: Record<string, 'completed' | 'failed' | 'stopped'> = {
  ok: 'completed',
  error: 'failed',
  timeout: 'failed',
  killed: 'stopped',
  reset: 'stopped',
  deleted: 'stopped',
}

/** Traduce gli eventi di OpenClaw in quelli dell'ufficio, ricordando sessioni e strumenti. Ogni metodo risponde una lista, mai un errore. */
export function creaTraduttore(adesso: () => number = Date.now) {
  const schede = new Map<string, Scheda>()
  const perId = new Map<string, string>()
  const avviati = new Set<string>()

  const chiave = (c: Contesto): string | undefined => {
    const k = nome(c.sessionKey)
    const id = nome(c.sessionId)
    if (k !== undefined && id !== undefined) {
      if (perId.size >= MAX_SCHEDE) perId.clear()
      perId.set(id, k)
    }
    return k ?? (id !== undefined ? (perId.get(id) ?? id) : nome(c.runId))
  }

  const tipoDi = (agentId: unknown) => {
    const id = nome(agentId)
    return id === undefined || id === 'main' ? NOME : testo(id, 40)
  }

  /** Dice all'ufficio chi è la scrivania (e con quale modello) solo quando cambia qualcosa. */
  function annuncia(k: string, t: number, cambia: Partial<Omit<Scheda, 'annunciata'>>): Evento[] {
    let scheda = schede.get(k)
    if (scheda === undefined) {
      if (schede.size >= MAX_SCHEDE) schede.clear()
      scheda = { tipo: NOME, genitore: '', modello: '', etichetta: '', annunciata: '' }
      schede.set(k, scheda)
    }
    Object.assign(scheda, cambia)
    const firma = `${scheda.tipo}|${scheda.genitore}|${scheda.modello}|${scheda.etichetta}`
    if (firma === scheda.annunciata) return []
    scheda.annunciata = firma
    return [{ kind: 'spawn', t, agent: idScrivania(k), parent: scheda.genitore, type: scheda.tipo, model: scheda.modello, effort: '', label: scheda.etichetta }]
  }

  return {
    /** Un evento dell'agente (flussi `lifecycle` e `tool`, già ridotti ai soli metadati). */
    agente(evento: unknown): Evento[] {
      const e = dati(evento)
      const d = dati(e.data)
      const t = istante(e.ts, adesso())
      const k = chiave(e as Contesto)
      if (k === undefined) return []
      const agent = idScrivania(k)
      const id = nome(d.toolCallId) ?? nome(d.itemId)
      let corpo: Evento[] = []
      if (e.stream === 'lifecycle') {
        // Solo l'esito definitivo chiude il turno: un tentativo fallito può essere seguito da un altro.
        if (d.phase === 'start') corpo = [{ kind: 'turn', t, agent }]
        else if (d.phase === 'end' && d.executionSettled === true) corpo = [{ kind: 'turn-end', t, agent, ok: true }]
        else if (d.phase === 'error' && d.executionSettled === true) corpo = [{ kind: 'report', t, agent, status: 'failed' }]
      } else if (e.stream === 'tool' && d.phase === 'start' && id !== undefined) {
        if (avviati.size >= MAX_STRUMENTI) avviati.clear()
        avviati.add(id)
        corpo = [{ kind: 'tool', t, agent, id, label: testo(d.name, 80) || 'strumento' }]
      }
      return corpo.length === 0 ? [] : [...annuncia(k, t, e.agentId === undefined ? {} : { tipo: tipoDi(e.agentId) }), ...corpo]
    },

    /** Uno strumento è finito (hook `after_tool_call`); se non se n'era visto l'inizio, lo si racconta per intero. */
    strumentoFinito(evento: unknown, ctx: unknown): Evento[] {
      const e = dati(evento)
      const id = nome(e.toolCallId)
      const k = chiave({ ...dati(ctx), runId: dati(ctx).runId ?? e.runId })
      if (id === undefined || k === undefined) return []
      const t = adesso()
      const agent = idScrivania(k)
      const visto = avviati.delete(id)
      const inizio: Evento[] = visto ? [] : [...annuncia(k, t, {}), { kind: 'tool', t, agent, id, label: testo(e.toolName, 80) || 'strumento' }]
      return [...inizio, { kind: 'tool-end', t, agent, id, ok: e.error === undefined }]
    },

    /** Un subagent nasce (hook `subagent_spawned`): la scrivania sta sotto quella di chi lo ha chiesto. */
    subagentNato(evento: unknown, ctx: unknown): Evento[] {
      const e = dati(evento)
      const figlio = nome(e.childSessionKey)
      if (figlio === undefined) return []
      const richiedente = nome(dati(ctx).requesterSessionKey)
      return annuncia(figlio, adesso(), {
        tipo: tipoDi(e.agentId),
        genitore: richiedente === undefined || richiedente === figlio ? '' : idScrivania(richiedente),
        modello: testo(e.resolvedModel, 60),
        etichetta: testo(e.label, 80),
      })
    },

    /** Un subagent è finito (hook `subagent_ended`). */
    subagentFinito(evento: unknown): Evento[] {
      const e = dati(evento)
      const k = nome(e.targetSessionKey)
      if (k === undefined) return []
      return [{ kind: 'report', t: istante(e.endedAt, adesso()), agent: idScrivania(k), status: ESITO[nome(e.outcome) ?? 'ok'] ?? 'completed' }]
    },

    /** Una sessione parte (hook `session_start`). */
    sessioneAvviata(evento: unknown, ctx: unknown): Evento[] {
      const k = chiave({ ...dati(ctx), ...dati(evento) })
      if (k === undefined) return []
      const agentId = dati(ctx).agentId
      return annuncia(k, adesso(), agentId === undefined ? {} : { tipo: tipoDi(agentId) })
    },

    /** Una sessione finisce (hook `session_end`): la scrivania risulta finita e si può congedare. */
    sessioneFinita(evento: unknown, ctx: unknown): Evento[] {
      const k = chiave({ ...dati(ctx), ...dati(evento) })
      if (k === undefined) return []
      schede.delete(k)
      return [{ kind: 'report', t: adesso(), agent: idScrivania(k), status: 'completed' }]
    },

    /** Una chiamata al modello parte (hook `model_call_started`): serve a sapere con quale modello lavora la scrivania. */
    modello(evento: unknown, ctx: unknown): Evento[] {
      const e = dati(evento)
      const k = chiave({ ...dati(ctx), ...e })
      const provider = testo(e.provider, 30)
      const id = testo(e.model, 40)
      if (k === undefined || id === '') return []
      return annuncia(k, adesso(), { modello: provider === '' ? id : `${provider}/${id}` })
    },
  }
}
