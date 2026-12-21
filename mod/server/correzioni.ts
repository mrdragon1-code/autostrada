// Le correzioni proposte: quello che il sito ha visto andare storto nelle corse degli agenti, in una coda che non scade (le richieste di permesso
// valgono pochi secondi, queste restano finché le leggi). Si vedono e si modificano dalla pagina Approvazioni. Da qui si applica qualcosa solo con
// `applica`, che il sito chiama dopo il tuo «Consenti»: cambia una voce della scheda dell'agente (vedi `rimedi.ts`) e si può annullare.
// Il file è `correzioni.json` accanto al registro delle corse (600): solo testo già oscurato, mai output di comandi né percorsi.
import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { redact } from '../hooks/redact.ts'
import { HttpError, readRegular, writeAtomic } from './brain-files.ts'
import { TIPI_PROPOSTA, type Proposta, type TipoProposta } from './proposte.ts'
import { CAMPI_RIMEDIO, valoreValido, type CampoRimedio, type Rimedio } from './rimedi.ts'

export type StatoCorrezione = 'proposta' | 'scartata' | 'applicata'

/** Quello che è stato cambiato nella scheda: serve per annullare. */
export interface Applicata extends Rimedio {
  quando: number
}

export interface Correzione {
  id: string
  agente: string
  tipo: TipoProposta
  /** Cosa fare, in una frase: quella del sito o quella che hai scritto tu. */
  testo: string
  /** Su quante corse si basa. */
  corse: number
  /** `true`: il testo l'hai scritto tu e il sito non lo riscrive più. */
  modificata: boolean
  stato: StatoCorrezione
  creata: number
  aggiornata: number
  /** C'è solo se `stato` è `applicata`. */
  applicata?: Applicata
}

export const MAX_TESTO_CORREZIONE = 600
const MAX_VOCI = 200
const MAX_AGENTE = 100
const MAX_FILE = 512 * 1024
const ID = /^c[0-9a-f]{12}$/
const STATI: readonly StatoCorrezione[] = ['proposta', 'scartata', 'applicata']

const CONTROLLO = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/
/**
 * Una riga sola, senza segreti né caratteri di controllo, lunga al più `max`. Si oscura prima e dopo aver fatto una riga: prima, perché un
 * segreto con dentro un carattere di controllo (`password=abc\u0001def`) diventato spazio sarebbe troppo corto per sembrarlo; dopo, perché un
 * carattere di controllo tra `Bearer` e il token non deve bastare a far passare il segreto.
 */
const pulisci = (testo: string, max: number) =>
  redact(redact(testo).replace(new RegExp(`${CONTROLLO.source}+`, 'g'), ' ').replace(/\s+/g, ' '))
    .slice(0, max)
    .trim()

/** Una riga già pulita (letta dal file). Non si ripulisce per confrontarla: il taglio a `max` può dare alla coda la forma di un segreto, che oscurato di nuovo cambierebbe. */
const rigaPulita = (r: string, max: number) => r !== '' && r.length <= max && r.trim() === r && !CONTROLLO.test(r) && !/\s\s/.test(r)

/** Un nome di agente che si può tenere com'è: corto, su una riga e senza segreti (altrimenti la lettura del file lo scarterebbe e ne uscirebbe una nuova ogni volta). */
const nomeValido = (agente: string) => agente !== '' && agente.length <= MAX_AGENTE && pulisci(agente, MAX_AGENTE) === agente
const chiaveDi = (v: { agente: string; tipo: string }) => `${v.agente}\0${v.tipo}`
const numero = (x: unknown, max: number) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= max ? Math.floor(x) : undefined)

/** La modifica fatta, se è com'è scritta da noi: una voce ammessa e due valori che la scheda può avere (`a` non vuoto: è ciò che è stato scritto). */
function leggiApplicata(x: unknown): Applicata | undefined {
  if (typeof x !== 'object' || x === null) return undefined
  const { campo, da, a, quando } = x as Record<string, unknown>
  const q = numero(quando, 1e15)
  if (typeof campo !== 'string' || !(CAMPI_RIMEDIO as readonly string[]).includes(campo) || typeof da !== 'string' || typeof a !== 'string' || q === undefined) return undefined
  const c = campo as CampoRimedio
  return a !== '' && a !== da && valoreValido(c, da) && valoreValido(c, a) ? { campo: c, da, a, quando: q } : undefined
}

/** Le correzioni valide nel testo del file: ciò che non vale si scarta, senza lanciare mai. */
function leggiVoci(testo: string): Correzione[] {
  let dati: unknown
  try {
    dati = JSON.parse(testo)
  } catch {
    return []
  }
  const ok = typeof dati === 'object' && dati !== null && !Array.isArray(dati) && (dati as { versione?: unknown }).versione === 1
  const lista = ok ? (dati as { voci?: unknown }).voci : undefined
  if (!Array.isArray(lista)) return []
  const out: Correzione[] = []
  const visti = new Set<string>()
  const chiavi = new Set<string>()
  for (const x of lista.slice(0, MAX_VOCI)) {
    if (typeof x !== 'object' || x === null) continue
    const { id, agente, tipo, testo: frase, corse, modificata, stato, creata, aggiornata, applicata } = x as Record<string, unknown>
    if (typeof id !== 'string' || !ID.test(id) || visti.has(id)) continue
    if (typeof agente !== 'string' || !nomeValido(agente)) continue
    if (typeof tipo !== 'string' || !(TIPI_PROPOSTA as readonly string[]).includes(tipo)) continue
    if (typeof frase !== 'string' || !rigaPulita(frase, MAX_TESTO_CORREZIONE)) continue
    if (typeof stato !== 'string' || !(STATI as readonly string[]).includes(stato)) continue
    const quante = numero(corse, 1e6)
    const nata = numero(creata, 1e15)
    const cambiata = numero(aggiornata, 1e15)
    if (quante === undefined || nata === undefined || cambiata === undefined || typeof modificata !== 'boolean') continue
    // Il registro di ciò che è stato cambiato c'è solo per le correzioni applicate, e per loro ci deve essere.
    const fatta = stato === 'applicata' ? leggiApplicata(applicata) : undefined
    if ((stato === 'applicata') !== (fatta !== undefined) || (stato !== 'applicata' && applicata !== undefined)) continue
    // Una per agente e tipo: la seconda sarebbe un doppione.
    if (chiavi.has(chiaveDi({ agente, tipo }))) continue
    visti.add(id)
    chiavi.add(chiaveDi({ agente, tipo }))
    out.push({ id, agente, tipo: tipo as TipoProposta, testo: frase, corse: quante, modificata, stato: stato as StatoCorrezione, creata: nata, aggiornata: cambiata, ...(fatta === undefined ? {} : { applicata: fatta }) })
  }
  return out
}

/** La coda delle correzioni in `file`. Ogni operazione legge il file, cambia e riscrive, una alla volta (anche tra richieste che arrivano insieme). */
export function creaCorrezioni({ file }: { file: string }) {
  let coda: Promise<unknown> = Promise.resolve()
  function inSerie<T>(lavoro: () => Promise<T>): Promise<T> {
    const esito = coda.then(lavoro)
    coda = esito.catch(() => undefined)
    return esito
  }
  const serializza = (voci: readonly Correzione[]) => `${JSON.stringify({ versione: 1, voci }, null, 2)}\n`
  const carica = async (): Promise<{ voci: Correzione[]; testo: string }> => {
    const testo = await readRegular(file, MAX_FILE, true).then(r => r.text, () => '')
    return { voci: leggiVoci(testo), testo }
  }
  const salva = async (voci: readonly Correzione[]) => {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    await writeAtomic(file, serializza(voci), 0o600)
  }
  /** Una correzione sola, se c'è. */
  const cerca = async (id: unknown): Promise<{ voci: Correzione[]; i: number }> => {
    if (typeof id !== 'string' || !ID.test(id)) throw new HttpError(400, 'correzione non valida')
    const { voci } = await carica()
    const i = voci.findIndex(v => v.id === id)
    if (i < 0) throw new HttpError(404, 'correzione non trovata: forse non serve più')
    return { voci, i }
  }
  /** Cambia una correzione sola, se c'è. */
  const cambia = (id: unknown, fa: (v: Correzione) => Correzione): Promise<Correzione> =>
    inSerie(async () => {
      const { voci, i } = await cerca(id)
      const nuova = fa(voci[i]!)
      if (nuova !== voci[i]) {
        voci[i] = nuova
        await salva(voci)
      }
      return nuova
    })
  /**
   * Cambia una correzione e, prima, la scheda dell'agente (`effetto`), tutto nello stesso turno. Se la correzione poi non si riesce a salvare,
   * la scheda torna com'era (`indietro`): non resta una modifica fatta che il registro non sa.
   */
  const cambiaConEffetto = <R>(id: unknown, effetto: (v: Correzione) => Promise<R>, indietro: (v: Correzione, r: R) => Promise<unknown>, fa: (v: Correzione, r: R) => Correzione): Promise<Correzione> =>
    inSerie(async () => {
      const { voci, i } = await cerca(id)
      const prima = voci[i]!
      const r = await effetto(prima)
      const nuova = fa(prima, r)
      voci[i] = nuova
      try {
        await salva(voci)
      } catch (err) {
        await indietro(prima, r).catch(() => {
          throw new HttpError(500, 'la scheda dell’agente è stata cambiata ma non sono riuscito a salvarlo né a rimetterla com’era: controllala dalla sua scheda')
        })
        throw err
      }
      return nuova
    })

  return {
    /**
     * Mette in coda le proposte di adesso e aggiorna quelle di prima: una sola per agente e tipo, quelle che hai scartato o applicato non tornano,
     * quelle che non hai toccato seguono i numeri nuovi, e sparisce ciò che non serve più (tranne quello che hai scritto tu e le modifiche fatte).
     */
    sincronizza(tutte: readonly Proposta[], ora: number): Promise<Correzione[]> {
      return inSerie(async () => {
        const { voci: prima, testo } = await carica()
        const proposte = tutte.filter(p => nomeValido(p.agente))
        const correnti = new Map(proposte.map(p => [chiaveDi(p), p]))
        const dopo: Correzione[] = []
        for (const v of prima) {
          const p = correnti.get(chiaveDi(v))
          if (p === undefined) {
            // Il registro di una modifica fatta non sparisce con il problema: serve per annullarla.
            if ((v.stato === 'proposta' && v.modificata) || v.stato === 'applicata') dopo.push(v)
            continue
          }
          const frase = pulisci(p.testo, MAX_TESTO_CORREZIONE)
          dopo.push(v.stato === 'proposta' && !v.modificata && (v.testo !== frase || v.corse !== p.corse) ? { ...v, testo: frase, corse: p.corse, aggiornata: ora } : v)
        }
        const presenti = new Set(dopo.map(chiaveDi))
        for (const p of proposte) {
          const frase = pulisci(p.testo, MAX_TESTO_CORREZIONE)
          if (presenti.has(chiaveDi(p)) || frase === '') continue
          dopo.push({ id: `c${randomBytes(6).toString('hex')}`, agente: p.agente, tipo: p.tipo, testo: frase, corse: p.corse, modificata: false, stato: 'proposta', creata: ora, aggiornata: ora })
        }
        const fine = dopo.slice(-MAX_VOCI)
        // Niente da tenere e niente scritto prima: leggere non crea il file.
        if (serializza(fine) !== testo && !(fine.length === 0 && testo === '')) await salva(fine)
        return fine
      })
    },

    /** Il testo lo scrivi tu: da allora il sito non lo riscrive. Solo per una correzione ancora proposta. */
    modifica: (id: unknown, testo: unknown, ora: number) =>
      cambia(id, v => {
        const frase = typeof testo === 'string' ? pulisci(testo, MAX_TESTO_CORREZIONE) : ''
        if (frase === '') throw new HttpError(400, 'il testo non può essere vuoto')
        if (v.stato !== 'proposta') throw new HttpError(409, v.stato === 'scartata' ? 'una correzione scartata non si modifica: ripristinala prima' : 'una correzione applicata non si modifica: annullala prima')
        return frase === v.testo && v.modificata ? v : { ...v, testo: frase, modificata: true, aggiornata: ora }
      }),

    scarta: (id: unknown, ora: number) =>
      cambia(id, v => {
        if (v.stato === 'applicata') throw new HttpError(409, 'una correzione applicata non si scarta: annullala prima')
        return v.stato === 'scartata' ? v : { ...v, stato: 'scartata', aggiornata: ora }
      }),

    ripristina: (id: unknown, ora: number) =>
      cambia(id, v => {
        if (v.stato === 'applicata') throw new HttpError(409, 'una correzione applicata non si ripristina: annullala')
        return v.stato === 'proposta' ? v : { ...v, stato: 'proposta', aggiornata: ora }
      }),

    /**
     * Applica una correzione ancora proposta: `effetto` cambia la scheda dell'agente e dice cosa ha cambiato (deve controllare lui che la scheda sia
     * ancora quella vista), `indietro` la rimette com'era se la correzione non si salva. Una volta sola: la seconda volta non è più una proposta.
     */
    applica: (id: unknown, ora: number, effetto: (v: Correzione) => Promise<Rimedio>, indietro: (v: Correzione, r: Rimedio) => Promise<unknown>) =>
      cambiaConEffetto(
        id,
        async v => {
          if (v.stato !== 'proposta') throw new HttpError(409, v.stato === 'applicata' ? 'questa correzione è già applicata' : 'una correzione scartata non si applica: ripristinala prima')
          return effetto(v)
        },
        indietro,
        (v, r) => ({ ...v, stato: 'applicata', aggiornata: ora, applicata: { campo: r.campo, da: r.da, a: r.a, quando: ora } }),
      ),

    /**
     * Toglie dal registro una correzione applicata che non si può più annullare (la scheda è cambiata dopo, o l'agente non c'è più): la scheda non si
     * tocca. `annullabile` lo dice il chiamante; se si può ancora annullare, la strada è `annulla`. Se il problema c'è ancora, la proposta torna nuova.
     */
    rimuovi: (id: unknown, annullabile: (v: Correzione) => Promise<boolean>): Promise<Correzione> =>
      inSerie(async () => {
        const { voci, i } = await cerca(id)
        const v = voci[i]!
        if (v.stato !== 'applicata') throw new HttpError(409, 'si toglie dal registro solo una correzione applicata')
        if (await annullabile(v)) throw new HttpError(409, 'la modifica si può ancora annullare: annullala')
        voci.splice(i, 1)
        await salva(voci)
        return v
      }),

    /** Rimette la scheda com'era prima (`effetto`, che controlla che non sia cambiata dopo) e la correzione torna una proposta. */
    annulla: (id: unknown, ora: number, effetto: (v: Correzione & { applicata: Applicata }) => Promise<unknown>, indietro: (v: Correzione & { applicata: Applicata }) => Promise<unknown>) => {
      const fatta = (v: Correzione): Correzione & { applicata: Applicata } => {
        if (v.stato !== 'applicata' || v.applicata === undefined) throw new HttpError(409, 'questa correzione non è applicata')
        return { ...v, applicata: v.applicata }
      }
      return cambiaConEffetto(
        id,
        v => effetto(fatta(v)),
        v => indietro(fatta(v)),
        v => {
          const { applicata, ...resto } = fatta(v)
          return { ...resto, stato: 'proposta', aggiornata: ora }
        },
      )
    },
  }
}
