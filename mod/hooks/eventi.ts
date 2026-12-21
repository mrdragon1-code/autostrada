// Gli eventi degli agenti per l'ufficio: una riga JSON per evento in `<cervello>/.eventi/<fonte>.jsonl`. Li scrivono i plugin
// di opencode e di OpenClaw (solo etichette brevi e redatte), li legge il sito. Il file non cresce oltre un megabyte.
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'

import { piattaforma } from '../server/piattaforma.ts'
import { join } from './paths.ts'

const MAX_BYTES = 1_000_000
const KEEP_LINES = 400

/** Le fonti che hanno un file di eventi, ciascuna con il prefisso dei suoi id di scrivania. */
export const FONTI = { opencode: 'oc-', openclaw: 'cw-' } as const
export type Fonte = keyof typeof FONTI

export interface Evento {
  kind: 'spawn' | 'report' | 'tool' | 'tool-end' | 'turn' | 'turn-end'
  t: number
  agent: string
  [key: string]: unknown
}

export const fileEventi = (brain: string, fonte: Fonte) => join(brain, '.eventi', `${fonte}.jsonl`)

/**
 * Aggiunge una riga. Il file si apre senza attendere e senza seguire collegamenti: una FIFO o un collegamento al posto del file
 * farebbero bloccare il processo che scrive (il Gateway di OpenClaw, per esempio), quindi si rifiutano.
 */
export function scriviEvento(brain: string, fonte: Fonte, event: Evento): void {
  const path = fileEventi(brain, fonte)
  mkdirSync(join(brain, '.eventi'), { recursive: true })
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | piattaforma.flagApertura.senzaSeguire | piattaforma.flagApertura.senzaBloccare, 0o666)
  let size: number
  try {
    const info = fstatSync(fd)
    if (!info.isFile()) throw new Error('il file degli eventi non è un file normale')
    // Una sola scrittura per riga: con O_APPEND due processi non si mescolano a metà riga.
    const line = Buffer.from(`${JSON.stringify(event)}\n`)
    writeSync(fd, line)
    size = info.size + line.length
  } finally {
    closeSync(fd)
  }
  if (size > MAX_BYTES) ruota(path)
}

/** Su Windows sostituire un file che qualcuno ha aperto in quel momento (il lettore del sito) fallisce per un attimo: si riprova brevemente. */
function rinomina(da: string, a: string): void {
  for (let tentativo = 1; ; tentativo++) {
    try {
      renameSync(da, a)
      return
    } catch (err) {
      const codice = (err as NodeJS.ErrnoException).code
      if (tentativo >= 40 || (codice !== 'EPERM' && codice !== 'EBUSY' && codice !== 'EACCES')) throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
    }
  }
}

/** Tiene le ultime righe. Con un file nuovo e un rename chi sta leggendo non vede mai il file a metà. */
function ruota(path: string): void {
  // Si legge al più la coda del file: uno diventato enorme non va caricato tutto nel processo che scrive.
  const fd = openSync(path, constants.O_RDONLY | piattaforma.flagApertura.senzaBloccare)
  let lines: string[]
  try {
    const { size } = fstatSync(fd)
    const start = Math.max(0, size - 2 * MAX_BYTES)
    const buffer = Buffer.alloc(size - start)
    const read = readSync(fd, buffer, 0, buffer.length, start)
    lines = buffer.toString('utf8', 0, read).split('\n').filter(Boolean)
    // Dopo un taglio la prima riga è quasi certamente a metà.
    if (start > 0) lines.shift()
  } finally {
    closeSync(fd)
  }
  const tmp = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, `${lines.slice(-KEEP_LINES).join('\n')}\n`)
    rinomina(tmp, path)
  } catch (err) {
    // Un file temporaneo a metà (disco pieno) non deve restare.
    try {
      unlinkSync(tmp)
    } catch {
      /* non c'è */
    }
    throw err
  }
}
