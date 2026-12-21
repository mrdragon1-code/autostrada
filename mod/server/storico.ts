// Il registro delle corse finite, perché costi e consumi non spariscano quando il sito si spegne: una riga JSON per corsa in
// `corse.jsonl`. I nomi degli attributi sono quelli delle convenzioni GenAI di OpenTelemetry (`gen_ai.*`, `error.type`), così il
// file si legge con gli strumenti di osservabilità; il resto sta sotto `autostrada.*`. Nel registro non entrano mai il testo della
// richiesta, il risultato né percorsi: solo chi ha lavorato, con cosa, quanto ha consumato e come è finita.
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

import { piattaforma } from './piattaforma.ts'

/** Oltre questa dimensione il file diventa `.1`, che sostituisce il precedente: restano le ultime migliaia di corse. */
const MAX_BYTE = 2 * 1024 * 1024
/** Di un file non si leggono più di questi byte (la fine): è il doppio di quanto il sito lo lascia crescere. */
const MAX_LETTURA = 4 * 1024 * 1024
/** Una riga vera è di poche centinaia di byte. */
const MAX_RIGA = 8 * 1024
const GIORNO_MS = 24 * 60 * 60_000
const ID = /^[A-Za-z0-9_-]{6,40}$/
const SESSIONE = /^[A-Za-z0-9_-]{1,80}$/
const ESITI = ['finita', 'fallita', 'fermata'] as const

export type EsitoCorsa = (typeof ESITI)[number]

export interface Consumi {
  /** Tutti i token in ingresso, anche quelli letti dalla cache o scritti in cache (come vuole OpenTelemetry). */
  input: number
  output: number
  cacheLetti: number
  cacheScritti: number
}

export interface VoceStorico {
  id: string
  inizio: number
  fine: number
  /** Vuoto: Claude senza agente. */
  agente: string
  profilo: string
  progetto: string
  /** Il modello chiesto e quello che ha risposto (vuoto se Claude Code non lo ha detto). */
  modello: string
  modelloUsato: string
  effort: string
  esito: EsitoCorsa
  /** Il tipo di errore (`error.type`); vuoto se è andata bene. */
  errore: string
  /** Perché il modello si è fermato, come lo dice Claude Code (`end_turn`…). */
  motivoFine: string
  turni: number | null
  costo: number | null
  consumi: Consumi | null
  sessione: string
  copia: boolean
  /** I comandi giravano nel sandbox. Falso solo su Windows nativo, con il consenso dell'utente; le righe di prima (solo Linux) valgono vero. */
  sandbox: boolean
}

export interface Totale {
  corse: number
  costo: number
  input: number
  output: number
}
export interface Riepilogo {
  oggi: Totale
  settimana: Totale
  mese: Totale
  sempre: Totale
  /** Gli ultimi 30 giorni divisi per accesso: la spesa vera (PizzaRouter, chiavi) e la stima del piano Pro non si mescolano. */
  perProfilo: Array<Totale & { profilo: string }>
}

const breve = (valore: string, max: number) => valore.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)
const intero = (valore: unknown): number | undefined => (typeof valore === 'number' && Number.isFinite(valore) && valore >= 0 && valore <= Number.MAX_SAFE_INTEGER ? Math.round(valore) : undefined)
const decimale = (valore: unknown): number | undefined => (typeof valore === 'number' && Number.isFinite(valore) && valore >= 0 && valore <= 1e9 ? valore : undefined)
const data = (valore: unknown): number | undefined => {
  const t = typeof valore === 'string' ? Date.parse(valore) : NaN
  return Number.isFinite(t) ? t : undefined
}
const iso = (t: number) => new Date(t).toISOString()

/** La riga di una voce, con i nomi di OpenTelemetry. */
function aRiga(v: VoceStorico): Record<string, unknown> {
  const riga: Record<string, unknown> = {
    timestamp: iso(v.fine),
    'gen_ai.operation.name': 'invoke_agent',
    'gen_ai.provider.name': 'anthropic',
    'gen_ai.request.model': breve(v.modello, 100),
  }
  const metti = (chiave: string, valore: unknown) => {
    if (valore !== undefined && valore !== '') riga[chiave] = valore
  }
  metti('gen_ai.response.model', breve(v.modelloUsato, 100))
  metti('gen_ai.request.reasoning.level', breve(v.effort, 20))
  metti('gen_ai.agent.name', breve(v.agente, 64))
  metti('gen_ai.conversation.id', SESSIONE.test(v.sessione) ? v.sessione : '')
  if (v.consumi !== null) {
    metti('gen_ai.usage.input_tokens', intero(v.consumi.input))
    metti('gen_ai.usage.output_tokens', intero(v.consumi.output))
    metti('gen_ai.usage.cache_read.input_tokens', intero(v.consumi.cacheLetti))
    metti('gen_ai.usage.cache_write.input_tokens', intero(v.consumi.cacheScritti))
  }
  metti('gen_ai.response.finish_reasons', v.motivoFine === '' ? undefined : [breve(v.motivoFine, 40)])
  metti('error.type', breve(v.errore, 60))
  riga['autostrada.run.id'] = v.id
  riga['autostrada.start'] = iso(v.inizio)
  riga['autostrada.profile'] = breve(v.profilo, 60)
  riga['autostrada.project'] = breve(v.progetto, 100)
  riga['autostrada.status'] = v.esito
  metti('autostrada.turns', v.turni === null ? undefined : intero(v.turni))
  metti('autostrada.cost_usd', v.costo === null ? undefined : decimale(v.costo))
  riga['autostrada.isolated_copy'] = v.copia
  if (!v.sandbox) riga['autostrada.sandbox'] = false
  return riga
}

/** Una riga letta dal file: quello che non torna (un tipo sbagliato, un campo che manca) la scarta. */
function daRiga(valore: unknown): VoceStorico | undefined {
  if (typeof valore !== 'object' || valore === null || Array.isArray(valore)) return undefined
  const r = valore as Record<string, unknown>
  const testo = (chiave: string, max: number) => {
    const valore = r[chiave]
    return typeof valore === 'string' ? breve(valore, max) : ''
  }
  const id = r['autostrada.run.id']
  const fine = data(r.timestamp)
  const inizio = data(r['autostrada.start'])
  const esito = ESITI.find(e => e === r['autostrada.status'])
  if (typeof id !== 'string' || !ID.test(id) || fine === undefined || inizio === undefined || esito === undefined) return undefined
  const input = intero(r['gen_ai.usage.input_tokens'])
  const output = intero(r['gen_ai.usage.output_tokens'])
  const motivi = r['gen_ai.response.finish_reasons']
  const sessione = r['gen_ai.conversation.id']
  return {
    id,
    inizio,
    fine,
    agente: testo('gen_ai.agent.name', 64),
    profilo: testo('autostrada.profile', 60),
    progetto: testo('autostrada.project', 100),
    modello: testo('gen_ai.request.model', 100),
    modelloUsato: testo('gen_ai.response.model', 100),
    effort: testo('gen_ai.request.reasoning.level', 20),
    esito,
    errore: testo('error.type', 60),
    motivoFine: Array.isArray(motivi) && typeof motivi[0] === 'string' ? breve(motivi[0], 40) : '',
    turni: intero(r['autostrada.turns']) ?? null,
    costo: decimale(r['autostrada.cost_usd']) ?? null,
    consumi:
      input === undefined || output === undefined
        ? null
        : { input, output, cacheLetti: intero(r['gen_ai.usage.cache_read.input_tokens']) ?? 0, cacheScritti: intero(r['gen_ai.usage.cache_write.input_tokens']) ?? 0 },
    sessione: typeof sessione === 'string' && SESSIONE.test(sessione) ? sessione : '',
    copia: r['autostrada.isolated_copy'] === true,
    sandbox: r['autostrada.sandbox'] !== false,
  }
}

/**
 * Le righe JSON di un file di registro, dalla più vecchia alla più recente (ciò che non è JSON o è troppo lungo si salta). Il file si apre senza
 * attendere e senza seguire collegamenti: deve essere un file normale. Serve anche ad altri registri (vedi `controlli.ts`).
 */
export async function leggiRigheJson(file: string): Promise<unknown[]> {
  let handle: fs.FileHandle | undefined
  try {
    await piattaforma.rifiutaCollegamento(file)
    handle = await fs.open(file, constants.O_RDONLY | piattaforma.flagApertura.senzaBloccare | piattaforma.flagApertura.senzaSeguire)
    const info = await handle.stat()
    if (!info.isFile()) return []
    const lunghezza = Math.min(info.size, MAX_LETTURA)
    const inizio = info.size - lunghezza
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(lunghezza), 0, lunghezza, inizio)
    let righe = buffer.subarray(0, bytesRead).toString('utf8').split('\n')
    // Dopo un taglio la prima riga è a metà.
    if (inizio > 0) righe = righe.slice(1)
    const voci: unknown[] = []
    for (const riga of righe) {
      if (riga === '' || riga.length > MAX_RIGA) continue
      try {
        voci.push(JSON.parse(riga))
      } catch {
        // Una riga storta si salta.
      }
    }
    return voci
  } catch {
    // Il file non c'è ancora (nessuna voce) o non è leggibile.
    return []
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

/** Le voci di un file, dalla più vecchia alla più recente. */
const leggiFile = async (file: string): Promise<VoceStorico[]> => (await leggiRigheJson(file)).flatMap(riga => daRiga(riga) ?? [])

/** Aggiunge una riga al file (che passa a `<file>.1` oltre i 2 MiB). Il file deve essere normale: un collegamento o una pipe si rifiutano. */
export async function aggiungiRiga(file: string, riga: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const attuale = await fs.lstat(file).catch(() => undefined)
  if (attuale?.isFile() === true && attuale.size > MAX_BYTE) await fs.rename(file, `${file}.1`)
  // Senza attendere: se al posto del file c'è una pipe senza chi legge, si fallisce invece di restare fermi.
  await piattaforma.rifiutaCollegamento(file)
  const handle = await fs.open(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | piattaforma.flagApertura.senzaSeguire | piattaforma.flagApertura.senzaBloccare, 0o600)
  try {
    if (!(await handle.stat()).isFile()) throw Object.assign(new Error('non è un file normale'), { code: 'ENOTFILE' })
    await handle.write(`${riga}\n`)
  } finally {
    await handle.close()
  }
}

const somma = (totale: Totale, v: VoceStorico) => {
  totale.corse++
  totale.costo += v.costo ?? 0
  totale.input += v.consumi?.input ?? 0
  totale.output += v.consumi?.output ?? 0
}
const vuoto = (): Totale => ({ corse: 0, costo: 0, input: 0, output: 0 })
const arrotonda = (t: Totale): Totale => ({ ...t, costo: Math.round(t.costo * 1e6) / 1e6 })

/** I totali di oggi (dalla mezzanotte), degli ultimi 7 e 30 giorni e di tutto il registro. */
export function riepilogo(voci: readonly VoceStorico[], ora: number): Riepilogo {
  const mezzanotte = new Date(ora)
  mezzanotte.setHours(0, 0, 0, 0)
  const periodi = [
    { totale: vuoto(), da: mezzanotte.getTime() },
    { totale: vuoto(), da: ora - 7 * GIORNO_MS },
    { totale: vuoto(), da: ora - 30 * GIORNO_MS },
    { totale: vuoto(), da: -Infinity },
  ]
  const profili = new Map<string, Totale>()
  for (const v of voci) {
    for (const { totale, da } of periodi) if (v.fine >= da) somma(totale, v)
    if (v.fine >= ora - 30 * GIORNO_MS) {
      const t = profili.get(v.profilo) ?? vuoto()
      somma(t, v)
      profili.set(v.profilo, t)
    }
  }
  const [oggi, settimana, mese, sempre] = periodi.map(p => arrotonda(p.totale)) as [Totale, Totale, Totale, Totale]
  return { oggi, settimana, mese, sempre, perProfilo: [...profili].map(([profilo, t]) => ({ profilo, ...arrotonda(t) })).sort((a, b) => b.costo - a.costo || b.corse - a.corse) }
}

export interface OpzioniStorico {
  /** Il file `corse.jsonl`. */
  file: string
  /** Una voce è stata scritta: le pagine aperte si aggiornano. */
  onChange?: () => void
}

export function createStorico({ file, onChange }: OpzioniStorico) {
  let coda: Promise<void> = Promise.resolve()
  let errore = ''

  const scrivi = (voce: VoceStorico) => aggiungiRiga(file, JSON.stringify(aRiga(voce)))

  return {
    /** Aggiunge una voce. Non fallisce mai: se il file non si scrive, la corsa non ne risente e il motivo si vede in `errore()`. */
    registra(voce: VoceStorico): Promise<void> {
      coda = coda.then(() => scrivi(voce)).then(
        () => {
          errore = ''
          try {
            onChange?.()
          } catch {
            // Chi ascolta non deve rompere la coda: le corse dopo si scrivono lo stesso.
          }
        },
        (err: unknown) => {
          errore = `il registro delle corse non si scrive (${(err as NodeJS.ErrnoException).code ?? 'errore'})`
        },
      )
      return coda
    },
    /** Tutte le voci che il file ricorda, dalla più recente. */
    async leggi(): Promise<VoceStorico[]> {
      const [vecchie, nuove] = await Promise.all([leggiFile(`${file}.1`), leggiFile(file)])
      return [...vecchie, ...nuove].sort((a, b) => b.fine - a.fine)
    },
    /** Perché l'ultima scrittura è fallita; vuoto se è andata bene. */
    errore: (): string => errore,
  }
}

export type Storico = ReturnType<typeof createStorico>
