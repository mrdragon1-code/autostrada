// Le regole con cui il sito riconosce cosa non va nelle corse degli agenti (vedi `proposte.ts`). Sono solo numeri, ognuno con un minimo e un
// massimo, in `<cervello>/sistema/regole-errori.json`: chi le cambia dalla pagina Salute non fa eseguire niente e non scrive codice.
import fs from 'node:fs/promises'
import path from 'node:path'

import { HttpError, etagOf, readRegular, writeAtomic } from './brain-files.ts'

export interface Regole {
  /** Si guardano solo le corse degli ultimi tanti giorni. */
  finestraGiorni: number
  /** Al massimo le ultime tante corse per agente. */
  ultime: number
  /** Sotto questo numero di corse un agente non si giudica. */
  minCorse: number
  /** Turni o spesa finiti in almeno tante corse. */
  minRipetizioni: number
  /** Corse fallite o fermate da te: almeno questa parte delle corse (da 0,1 a 1). */
  quotaProblemi: number
  /** Un agente che costa in media almeno tante volte la mediana degli altri è «costoso». */
  moltiplicatoreCosto: number
}

export const REGOLE_PREDEFINITE: Readonly<Regole> = Object.freeze({ finestraGiorni: 30, ultime: 20, minCorse: 3, minRipetizioni: 2, quotaProblemi: 0.5, moltiplicatoreCosto: 2 })

export const LIMITI_REGOLE: Readonly<Record<keyof Regole, { min: number; max: number; intero: boolean }>> = Object.freeze({
  finestraGiorni: { min: 1, max: 365, intero: true },
  ultime: { min: 3, max: 100, intero: true },
  minCorse: { min: 2, max: 20, intero: true },
  minRipetizioni: { min: 1, max: 20, intero: true },
  quotaProblemi: { min: 0.1, max: 1, intero: false },
  moltiplicatoreCosto: { min: 1.2, max: 10, intero: false },
})

const CHIAVI = Object.keys(REGOLE_PREDEFINITE) as (keyof Regole)[]
const MAX_FILE_REGOLE = 4096
const FILE = (brain: string) => path.join(brain, 'sistema', 'regole-errori.json')

/** Le regole se valgono, altrimenti perché no. Servono tutte e sei, dentro i loro limiti, e niente di più: una regola sconosciuta è un errore di battitura. */
export function provaRegole(input: unknown): { regole: Regole } | { errore: string } {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { errore: 'le regole devono essere un oggetto con sei numeri' }
  const dati = input as Record<string, unknown>
  for (const chiave of Object.keys(dati)) if (!Object.hasOwn(REGOLE_PREDEFINITE, chiave)) return { errore: `regola sconosciuta: ${JSON.stringify(chiave.slice(0, 40))}` }
  const regole: Regole = { ...REGOLE_PREDEFINITE }
  for (const chiave of CHIAVI) {
    const valore = dati[chiave]
    const { min, max, intero } = LIMITI_REGOLE[chiave]
    if (typeof valore !== 'number' || !Number.isFinite(valore)) return { errore: `${chiave}: serve un numero` }
    if (valore < min || valore > max) return { errore: `${chiave}: deve stare tra ${min} e ${max}` }
    if (intero && !Number.isInteger(valore)) return { errore: `${chiave}: serve un numero intero` }
    regole[chiave] = intero ? valore : Math.round(valore * 100) / 100
  }
  if (regole.minCorse > regole.ultime) return { errore: 'minCorse non può superare ultime: nessun agente avrebbe mai abbastanza corse' }
  return { regole }
}

export interface StatoRegole {
  regole: Regole
  /** Dice a che versione del file si riferisce chi legge: un salvataggio con un etag vecchio non passa. */
  etag: string
  /** `false`: il file non c'è o non vale, e valgono quelle predefinite. */
  personalizzate: boolean
  avviso?: string
}

const hasCode = (err: unknown, code: string) => typeof err === 'object' && err !== null && 'code' in err && err.code === code

/** Le regole di adesso: quelle salvate se il file vale, altrimenti le predefinite (e, se il file c'è ma non vale, un avviso). Non lancia mai. */
export async function leggiRegole(brain: string): Promise<StatoRegole> {
  const predefinite = (etag: string, avviso?: string): StatoRegole => ({ regole: { ...REGOLE_PREDEFINITE }, etag, personalizzate: false, ...(avviso === undefined ? {} : { avviso }) })
  let testo: string
  try {
    testo = (await readRegular(FILE(brain), MAX_FILE_REGOLE, true)).text
  } catch (err) {
    if (hasCode(err, 'ENOENT')) return predefinite(etagOf(''))
    return predefinite(etagOf('\0illeggibile'), 'Il file delle regole non si legge: valgono quelle predefinite')
  }
  let dati: unknown
  try {
    dati = JSON.parse(testo)
  } catch {
    return predefinite(etagOf(testo), 'Il file delle regole non è JSON: valgono quelle predefinite')
  }
  const ok = typeof dati === 'object' && dati !== null && !Array.isArray(dati) && (dati as { versione?: unknown }).versione === 1
  const esito = provaRegole(ok ? (dati as { regole?: unknown }).regole : undefined)
  if ('errore' in esito) return predefinite(etagOf(testo), `Il file delle regole non vale (${esito.errore}): valgono quelle predefinite`)
  return { regole: esito.regole, etag: etagOf(testo), personalizzate: true }
}

/** Salva le regole (file 600, scrittura atomica) se nel frattempo non sono cambiate; chi chiama le serializza con gli altri salvataggi. */
export async function salvaRegole(brain: string, input: unknown, etag: unknown): Promise<StatoRegole> {
  const esito = provaRegole(input)
  if ('errore' in esito) throw new HttpError(400, esito.errore)
  if (typeof etag !== 'string') throw new HttpError(400, 'manca etag: riapri le regole')
  if ((await leggiRegole(brain)).etag !== etag) throw new HttpError(409, 'le regole sono cambiate da un’altra parte: ricaricale e rifai la modifica')
  await fs.mkdir(path.dirname(FILE(brain)), { recursive: true })
  await writeAtomic(FILE(brain), `${JSON.stringify({ versione: 1, regole: esito.regole }, null, 2)}\n`, 0o600)
  return leggiRegole(brain)
}
