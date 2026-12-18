// La voce del sito detta dal computer: il testo va a `espeak-ng` (voce italiana, nessuna rete), che parla dalle casse.
// Il browser non serve: su Linux Firefox parla solo con speech-dispatcher, che spesso non c'è.
// Una frase alla volta, in coda; "interrompi" toglie quella in corso e la coda (una domanda diretta passa avanti agli avvisi).
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { HttpError } from './brain-files.ts'

/** Una frase più lunga non è un avviso né un riassunto: si taglia. */
export const MAX_TESTO = 1000
/** Oltre tante frasi in attesa le nuove si scartano: meglio perdere un avviso che parlare per minuti. */
export const MAX_CODA = 8

/** Avvia la sintesi di un testo e risponde il processo; il testo va sullo standard input, mai negli argomenti. */
export type Avvia = (testo: string) => ChildProcess

/** Il programma della voce nel PATH (o quello di `AUTOSTRADA_VOCE_BIN`); undefined se non c'è. */
export function trovaEspeak(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.AUTOSTRADA_VOCE_BIN !== undefined) return env.AUTOSTRADA_VOCE_BIN === '' ? undefined : env.AUTOSTRADA_VOCE_BIN
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    const file = path.join(dir, 'espeak-ng')
    try {
      fs.accessSync(file, fs.constants.X_OK)
      return file
    } catch {
      // Non è in questa cartella.
    }
  }
  return undefined
}

export const avviaEspeak =
  (bin: string): Avvia =>
  testo => {
    const child = spawn(bin, ['-v', 'it', '-s', '160'], { stdio: ['pipe', 'ignore', 'ignore'] })
    child.on('error', () => undefined)
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(testo)
    return child
  }

/** Solo testo da leggere: niente caratteri di controllo, spazi ripuliti, lunghezza massima. */
export function pulisci(testo: unknown): string {
  if (typeof testo !== 'string') throw new HttpError(400, 'serve il testo da dire')
  const pulito = testo
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TESTO)
  if (pulito === '') throw new HttpError(400, 'il testo è vuoto')
  return pulito
}

export function createVoce(avvia: Avvia | undefined) {
  const coda: string[] = []
  let corrente: ChildProcess | undefined

  function prossima() {
    if (corrente !== undefined || avvia === undefined) return
    const testo = coda.shift()
    if (testo === undefined) return
    const child = avvia(testo)
    corrente = child
    const fine = () => {
      if (corrente !== child) return
      corrente = undefined
      prossima()
    }
    child.on('exit', fine)
    child.on('error', fine)
  }

  /** La frase in corso resta `corrente` finché il processo non è uscito: anche con tante interruzioni di fila ne vive uno solo. */
  function zitto() {
    coda.length = 0
    corrente?.kill('SIGTERM')
  }

  return {
    disponibile: avvia !== undefined,
    /** Mette in coda una frase; con `interrompi` prima tace. Risponde false se la coda è piena. */
    dici(testo: unknown, interrompi = false): boolean {
      if (avvia === undefined) throw new HttpError(503, 'manca espeak-ng: installalo per sentire la voce')
      const pulito = pulisci(testo)
      if (interrompi) zitto()
      if (coda.length >= MAX_CODA) return false
      coda.push(pulito)
      prossima()
      return true
    },
    zitto,
  }
}
