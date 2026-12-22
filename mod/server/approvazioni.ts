// Le richieste di permesso degli agenti, in attesa di una scelta dal sito. Ogni richiesta ha una scadenza: allo
// scadere (o se il sito si ferma) la risposta è sempre "rifiuta", mai "consenti".
import crypto from 'node:crypto'

import { redact } from '../hooks/redact.ts'

export const DEFAULT_TTL_MS = 120_000
/** Quello che si approva si deve leggere per intero: oltre questa lunghezza la richiesta si può solo rifiutare. */
export const MAX_LABEL = 2000
const MAX_PENDING = 50
/** Tetto a parte per quelle senza scadenza: una fonte che ne tiene molte aperte non deve togliere posto alle altre. */
const MAX_SENZA_SCADENZA = 50

export type Decision = 'once' | 'reject'
export type Source = 'opencode' | 'claude'

/** Quello che vede il sito: nessuna funzione e nessun testo non redatto. */
export interface Approval {
  id: string
  fonte: Source
  agente: string
  strumento: string
  etichetta: string
  /** Il testo mostrato non è tutto quello che l'agente chiede (troppo lungo, o con parti nascoste perché sembrano segreti): non si consente da qui. */
  parziale: boolean
  creata: number
  /** `null` se resta finché la fonte la tiene aperta. */
  scade: number | null
  /** Si può fermare l'agente da qui. */
  fermabile: boolean
}

export interface NewApproval {
  /** Chiave della richiesta nel sistema d'origine: una richiesta che si ripresenta (riconnessione) non si duplica. */
  key: string
  fonte: Source
  agente: string
  strumento: string
  etichetta: string
  /**
   * Cosa fare se nessuno decide in tempo (o se il sito si ferma): `rifiuta` risponde "rifiuta" a chi aspetta;
   * `lascia` toglie la richiesta dal sito e la lascia a chi l'ha fatta, che può averla anche altrove (la TUI di opencode).
   * `mai`: nessuna scadenza, la toglie (`forget`) chi segue la fonte quando lì non è più aperta.
   * Non esiste un modo di consentire da soli.
   */
  allaScadenza?: 'rifiuta' | 'lascia' | 'mai'
  /** Quanto resta in attesa questa richiesta, se diverso dal predefinito (mai di più). */
  ttlMs?: number
  /** Ferma l'agente che ha chiesto (stop, non pausa). Assente se non si può. */
  ferma?: () => Promise<void> | void
  /** Porta la scelta a chi aspetta (opencode, il processo di Claude). Se fallisce, la richiesta sparisce comunque. */
  rispondi: (decision: Decision) => Promise<void> | void
}

interface Entry extends Approval {
  key: string
  allaScadenza: NonNullable<NewApproval['allaScadenza']>
  rispondi: NewApproval['rispondi']
  ferma?: NewApproval['ferma']
  timer?: ReturnType<typeof setTimeout>
}

/** Caratteri di controllo e invisibili (inversione del testo, spazi a larghezza zero): cambierebbero ciò che si legge senza cambiare ciò che gira. */
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb\u115f\u1160\u2800\u3164\uffa0\u{e0000}-\u{e007f}]/gu

/** Nome dell'agente e dello strumento: una riga, breve e senza invisibili (un nome con l'inversione del testo si leggerebbe diverso da com'è). */
const clean = (text: string, max: number) => redact(text).replace(INVISIBLE, '\ufffd').replace(/\s+/g, ' ').trim().slice(0, max)

/**
 * Il testo da approvare. Le righe restano (separano i comandi) e i caratteri invisibili si vedono come �.
 * `redact` nasconde i segreti, ma può nascondere anche il resto di un comando: se cambia qualcosa, il testo è parziale.
 */
function readable(text: string): { testo: string; parziale: boolean } {
  const redacted = redact(text)
  const full = redacted.replace(/\r\n?/g, '\n').replace(INVISIBLE, '\ufffd').replace(/[ \t]+/g, ' ').trim()
  return { testo: full.slice(0, MAX_LABEL), parziale: redacted !== text || full.length > MAX_LABEL }
}

export function createApprovals({ ttlMs = DEFAULT_TTL_MS, now = Date.now, onChange = () => undefined }: { ttlMs?: number; now?: () => number; onChange?: () => void } = {}) {
  const pending = new Map<string, Entry>()

  const finish = (entry: Entry, decision: Decision | 'scaduta') => {
    if (pending.get(entry.id) !== entry) return
    clearTimeout(entry.timer)
    pending.delete(entry.id)
    onChange()
    if (decision === 'scaduta' && entry.allaScadenza !== 'rifiuta') return
    const answer = decision === 'scaduta' ? 'reject' : decision
    // Un errore di rete qui non deve fermare il sito: la richiesta è già tolta dalla lista.
    Promise.resolve()
      .then(() => entry.rispondi(answer))
      .catch(() => undefined)
  }

  return {
    /** Aggiunge una richiesta; con troppe richieste aperte, o se esiste già, restituisce `undefined` e rifiuta quella nuova. */
    add(input: NewApproval): string | undefined {
      for (const entry of pending.values()) if (entry.key === input.key) return entry.id
      const senzaScadenza = input.allaScadenza === 'mai'
      const occupate = [...pending.values()].filter(entry => (entry.scade === null) === senzaScadenza).length
      if (occupate >= (senzaScadenza ? MAX_SENZA_SCADENZA : MAX_PENDING)) {
        if ((input.allaScadenza ?? 'rifiuta') !== 'rifiuta') return undefined
        Promise.resolve()
          .then(() => input.rispondi('reject'))
          .catch(() => undefined)
        return undefined
      }
      const created = now()
      const durata = Math.min(input.ttlMs ?? ttlMs, ttlMs)
      const id = crypto.randomBytes(9).toString('base64url')
      const { testo, parziale } = readable(input.etichetta)
      const entry: Entry = {
        id,
        key: input.key,
        allaScadenza: input.allaScadenza ?? 'rifiuta',
        fonte: input.fonte,
        agente: clean(input.agente, 60),
        strumento: clean(input.strumento, 60),
        etichetta: testo,
        parziale,
        creata: created,
        scade: senzaScadenza ? null : created + durata,
        fermabile: input.ferma !== undefined,
        rispondi: input.rispondi,
        ferma: input.ferma,
      }
      if (entry.scade !== null) {
        entry.timer = setTimeout(() => finish(entry, 'scaduta'), durata)
        entry.timer.unref()
      }
      pending.set(id, entry)
      onChange()
      return id
    },
    /** La scelta dell'utente. `false` se la richiesta non c'è più (scaduta o già decisa), o se è parziale e si voleva consentire. */
    decide(id: string, decision: Decision): boolean {
      const entry = pending.get(id)
      if (decision !== 'once' && decision !== 'reject') return false
      if (!entry || (decision === 'once' && entry.parziale)) return false
      finish(entry, decision)
      return true
    },
    /** Ferma l'agente e toglie la richiesta, rifiutandola. `false` se la richiesta non c'è o l'agente non si può fermare. */
    async stop(id: string): Promise<boolean> {
      const entry = pending.get(id)
      if (!entry?.ferma) return false
      const stop = entry.ferma
      finish(entry, 'reject')
      await Promise.resolve()
        .then(stop)
        .catch(() => undefined)
      return true
    },
    /** La richiesta è stata chiusa da chi l'aveva fatta (per esempio risposta da un'altra interfaccia): si toglie senza rispondere. */
    forget(key: string): void {
      for (const entry of pending.values()) {
        if (entry.key !== key) continue
        clearTimeout(entry.timer)
        pending.delete(entry.id)
        onChange()
      }
    },
    rejectAll(): void {
      for (const entry of [...pending.values()]) finish(entry, 'scaduta')
    },
    list: (): Approval[] =>
      [...pending.values()].map(({ id, fonte, agente, strumento, etichetta, parziale, creata, scade, fermabile }) => ({ id, fonte, agente, strumento, etichetta, parziale, creata, scade, fermabile })),
  }
}

export type Approvals = ReturnType<typeof createApprovals>
