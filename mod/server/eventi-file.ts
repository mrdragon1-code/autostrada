// Gli eventi degli agenti di opencode e di OpenClaw: i loro plugin li scrivono in `<cervello>/.eventi/<fonte>.jsonl`, qui entrano nell'ufficio.
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

import { FONTI, type Fonte } from '../hooks/eventi.ts'
import type { OfficeEvent } from './office.ts'
import { piattaforma } from './piattaforma.ts'

const BACKLOG_MS = 60 * 60_000
const MAX_CHUNK = 1024 * 1024
/** Una riga più lunga non è un evento (sono etichette brevi): si salta senza analizzarla. */
const MAX_LINE = 64 * 1024

/** Un file parla solo per le sue scrivanie: l'id (e il genitore, se c'è) porta il prefisso della fonte, così non si spaccia per la scrivania principale né per un'altra fonte. */
const suo = (event: OfficeEvent, prefisso: string) =>
  typeof event === 'object' &&
  event !== null &&
  typeof event.agent === 'string' &&
  event.agent.startsWith(prefisso) &&
  (event.parent === undefined || event.parent === '' || (typeof event.parent === 'string' && event.parent.startsWith(prefisso)))

/**
 * Segue il file di una fonte e passa ogni evento nuovo a `onEvent`; all'inizio rilegge solo l'ultima ora. Risponde `stop`.
 * Il file si apre senza attendere e senza seguire collegamenti, e deve essere un file normale: una FIFO bloccherebbe per sempre
 * un thread del sito. Se il file viene sostituito (la rotazione del plugin) si riprende dall'ultima riga già letta.
 */
export function followEventi(brain: string, fonte: Fonte, onEvent: (event: OfficeEvent) => void, intervalMs = 1000): () => void {
  const target = path.join(brain, '.eventi', `${fonte}.jsonl`)
  const prefisso = FONTI[fonte]
  let offset: number | undefined
  let inode: number | undefined
  /** L'ultima riga passata all'ufficio: dopo una rotazione serve a non ripetere ciò che si è già visto. */
  let ultima = ''
  let busy = false
  const feed = (lines: string[], minT = 0) => {
    for (const line of lines) {
      if (line === '' || line.length > MAX_LINE) continue
      try {
        const event: OfficeEvent = JSON.parse(line)
        if (suo(event, prefisso) && (typeof event.t !== 'number' || !Number.isFinite(event.t) || event.t >= minT)) onEvent(event)
      } catch {
        // Una riga storta si salta.
      }
    }
    if (lines.length > 0) ultima = lines.at(-1) ?? ultima
  }
  /** Le righe complete di un pezzo di file, e quanti byte occupano. */
  const complete = (buffer: Buffer) => {
    const end = buffer.lastIndexOf('\n') + 1
    return { lines: buffer.subarray(0, end).toString('utf8').split('\n').filter(line => line !== ''), end }
  }
  async function poll() {
    if (busy) return
    busy = true
    let handle: fs.FileHandle | undefined
    try {
      await piattaforma.rifiutaCollegamento(target)
      handle = await fs.open(target, constants.O_RDONLY | piattaforma.flagApertura.senzaBloccare | piattaforma.flagApertura.senzaSeguire)
      const info = await handle.stat()
      if (!info.isFile()) return
      const { size } = info
      if (offset === undefined || info.ino !== inode || size < offset) {
        // Prima lettura, o un file nuovo al posto del vecchio.
        const first = offset === undefined
        const start = Math.max(0, size - MAX_CHUNK)
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(size - start), 0, size - start, start)
        const { lines, end } = complete(buffer.subarray(0, bytesRead))
        // Dopo un taglio la prima riga è a metà.
        if (start > 0) lines.shift()
        if (first) feed(lines, Date.now() - BACKLOG_MS)
        else {
          const seen = lines.lastIndexOf(ultima)
          feed(seen >= 0 ? lines.slice(seen + 1) : lines)
        }
        offset = start + end
        inode = info.ino
      } else if (size > offset) {
        const length = Math.min(size - offset, MAX_CHUNK)
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, offset)
        const { lines, end } = complete(buffer.subarray(0, bytesRead))
        // Un pezzo pieno senza un a capo è una riga enorme: si salta, altrimenti il file non avanzerebbe più.
        if (end === 0 && bytesRead === MAX_CHUNK) offset += bytesRead
        else {
          feed(lines)
          offset += end
        }
      }
    } catch {
      // Il file non c'è ancora (nessun agente di questa fonte ha lavorato) o non è leggibile.
    } finally {
      await handle?.close().catch(() => undefined)
      busy = false
    }
  }
  void poll()
  const timer = setInterval(() => void poll(), intervalMs)
  timer.unref()
  return () => clearInterval(timer)
}
