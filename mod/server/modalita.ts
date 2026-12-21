// Il consenso a lavorare senza sandbox, in `<cervello>/sistema/corse.json`: `{ "senzaSandbox": false }`. Serve solo su Windows nativo, dove
// il sandbox di Claude Code non esiste; su Linux il campo si ignora e il sandbox resta obbligatorio. Come le regole (`regole.ts`) è un
// file piccolo, validato, con un etag: chi lo cambia dalla pagina Corse non fa eseguire niente, e un salvataggio vecchio non passa.
import fs from 'node:fs/promises'
import path from 'node:path'

import { HttpError, etagOf, readRegular, writeAtomic } from './brain-files.ts'
import type { Piattaforma } from './piattaforma.ts'

export interface Modalita {
  senzaSandbox: boolean
}

export const MODALITA_PREDEFINITA: Readonly<Modalita> = Object.freeze({ senzaSandbox: false })

const MAX_FILE_MODALITA = 1024
const FILE = (brain: string) => path.join(brain, 'sistema', 'corse.json')

/** La modalità se vale, altrimenti perché no. Un solo campo, vero o falso: un campo in più è un errore di battitura. */
export function provaModalita(input: unknown): { modalita: Modalita } | { errore: string } {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { errore: 'la modalità deve essere un oggetto con senzaSandbox' }
  const dati = input as Record<string, unknown>
  for (const chiave of Object.keys(dati)) if (chiave !== 'senzaSandbox') return { errore: `campo sconosciuto: ${JSON.stringify(chiave.slice(0, 40))}` }
  if (typeof dati.senzaSandbox !== 'boolean') return { errore: 'senzaSandbox: vero o falso' }
  return { modalita: { senzaSandbox: dati.senzaSandbox } }
}

export interface StatoModalita extends Modalita {
  /** Dice a che versione del file si riferisce chi legge: un salvataggio con un etag vecchio non passa. */
  etag: string
  avviso?: string
}

const hasCode = (err: unknown, code: string) => typeof err === 'object' && err !== null && 'code' in err && err.code === code

/** La modalità di adesso: quella salvata se il file vale, altrimenti `senzaSandbox: false` (e, se il file c'è ma non vale, un avviso). Non lancia mai. */
export async function leggiModalita(brain: string): Promise<StatoModalita> {
  const predefinita = (etag: string, avviso?: string): StatoModalita => ({ ...MODALITA_PREDEFINITA, etag, ...(avviso === undefined ? {} : { avviso }) })
  let testo: string
  try {
    testo = (await readRegular(FILE(brain), MAX_FILE_MODALITA, true)).text
  } catch (err) {
    if (hasCode(err, 'ENOENT')) return predefinita(etagOf(''))
    return predefinita(etagOf('\0illeggibile'), 'Il file della modalità delle corse non si legge: si lavora con il sandbox')
  }
  let dati: unknown
  try {
    dati = JSON.parse(testo)
  } catch {
    return predefinita(etagOf(testo), 'Il file della modalità delle corse non è JSON: si lavora con il sandbox')
  }
  const esito = provaModalita(dati)
  if ('errore' in esito) return predefinita(etagOf(testo), `Il file della modalità delle corse non vale (${esito.errore}): si lavora con il sandbox`)
  return { ...esito.modalita, etag: etagOf(testo) }
}

/** Salva la modalità (file 600, scrittura atomica) se nel frattempo non è cambiata; chi chiama la serializza con gli altri salvataggi. */
export async function salvaModalita(brain: string, input: unknown, etag: unknown): Promise<StatoModalita> {
  const esito = provaModalita(input)
  if ('errore' in esito) throw new HttpError(400, esito.errore)
  if (typeof etag !== 'string') throw new HttpError(400, 'manca etag: riapri le impostazioni delle corse')
  if ((await leggiModalita(brain)).etag !== etag) throw new HttpError(409, 'le impostazioni delle corse sono cambiate da un’altra parte: ricaricale e rifai la modifica')
  await fs.mkdir(path.dirname(FILE(brain)), { recursive: true })
  await writeAtomic(FILE(brain), `${JSON.stringify(esito.modalita, null, 2)}\n`, 0o600)
  return leggiModalita(brain)
}

/** La rotta di salvataggio: dove il sandbox c'è non si può spegnere, e non si salva niente. */
export async function cambiaModalita(brain: string, p: Pick<Piattaforma, 'sandboxDisponibile'>, corpo: Record<string, unknown>): Promise<StatoModalita> {
  if (p.sandboxDisponibile) throw new HttpError(409, 'su questo sistema il sandbox dei comandi è sempre obbligatorio: non si può spegnere')
  return salvaModalita(brain, { senzaSandbox: corpo.senzaSandbox }, corpo.etag)
}
