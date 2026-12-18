// Le skill dell'utente dal sito: leggere, creare, modificare e mettere nel cestino un `SKILL.md`.
// Solo in due radici (`~/.claude/skills` e, se esiste, `~/.agents/skills`), solo skill figlie dirette della radice, mai attraverso
// collegamenti: plugin, cache, skill sincronizzate e cartelle di opencode e OpenClaw restano in sola lettura.
// Lo fa il server, non la mod: funziona anche senza una sessione di Claude collegata. Le protezioni della mod restano: bloccano gli
// strumenti di Claude, non il sito.
import fs from 'node:fs/promises'
import path from 'node:path'

import { parseFrontmatter } from '../hooks/notes.ts'
import { HttpError, etagOf, moveTo, readRegular, stamp, writeAtomic } from './brain-files.ts'

export const RADICI_MODIFICABILI = ['claude', 'agents'] as const
export type RadiceModificabile = (typeof RADICI_MODIFICABILI)[number]

const NOME = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const MAX_SKILL = 200_000
const MAX_DESCRIZIONE = 1024

const hasCode = (err: unknown, code: string) => (err as NodeJS.ErrnoException | null)?.code === code

/** Una scrittura alla volta: due salvataggi con lo stesso etag, arrivati insieme, passerebbero entrambi il controllo. */
let coda: Promise<unknown> = Promise.resolve()
function inSerie<T>(lavoro: () => Promise<T>): Promise<T> {
  const esito = coda.then(lavoro)
  coda = esito.catch(() => undefined)
  return esito
}

function radiceDi(casa: string, id: unknown): { id: RadiceModificabile; percorso: string } {
  if (id === 'claude') return { id, percorso: path.join(casa, '.claude', 'skills') }
  if (id === 'agents') return { id, percorso: path.join(casa, '.agents', 'skills') }
  throw new HttpError(403, 'queste skill non si modificano dal sito: solo quelle in ~/.claude/skills e ~/.agents/skills')
}

function nomeDi(nome: unknown): string {
  if (typeof nome !== 'string' || !NOME.test(nome)) throw new HttpError(400, 'nome non valido: lettere minuscole, cifre, - e _, al massimo 64')
  if (nome === 'synced') throw new HttpError(403, '`synced` sono le skill di claude.ai: non si modificano dal sito')
  return nome
}

/** Una cartella vera (non un collegamento); false se non c'è. */
async function cartellaVera(percorso: string, cosa: string): Promise<boolean> {
  const info = await fs.lstat(percorso).catch((err: unknown) => (hasCode(err, 'ENOENT') ? undefined : Promise.reject(err)))
  if (info === undefined) return false
  if (!info.isDirectory()) throw new HttpError(409, `${cosa} è un collegamento o non è una cartella: modificala dove si trova`)
  return true
}

/** I percorsi di una skill, controllati: radice e cartella sono cartelle vere, `SKILL.md` (se c'è) un file vero. */
async function trova(casa: string, input: Record<string, unknown>, deveEsistere = true) {
  const radice = radiceDi(casa, input.root)
  const nome = nomeDi(input.name)
  if (!(await cartellaVera(radice.percorso, 'la cartella delle skill'))) {
    throw new HttpError(404, radice.id === 'agents' ? '~/.agents/skills non esiste' : '~/.claude/skills non esiste')
  }
  const cartella = path.join(radice.percorso, nome)
  const file = path.join(cartella, 'SKILL.md')
  const esiste = await cartellaVera(cartella, 'la skill')
  if (deveEsistere) {
    if (!esiste) throw new HttpError(404, 'skill non trovata')
    const info = await fs.lstat(file).catch(() => undefined)
    if (info === undefined) throw new HttpError(404, 'la skill non ha SKILL.md')
    if (!info.isFile()) throw new HttpError(409, 'SKILL.md è un collegamento: modificalo dove si trova')
  }
  return { radice, nome, cartella, file, esiste }
}

/** Un `SKILL.md` valido: frontmatter con `name` e `description` (un `name` diverso dalla cartella va bene: una copia tiene il nome dell'originale). */
function controllaTesto(testo: unknown): string {
  // Si contano i byte, come fa `readRegular`: un testo accentato più lungo del limite si salverebbe ma non si riaprirebbe più.
  if (typeof testo !== 'string' || Buffer.byteLength(testo, 'utf8') > MAX_SKILL) throw new HttpError(400, `testo non valido (al massimo ${MAX_SKILL} byte)`)
  const { fields } = parseFrontmatter(testo)
  if ((fields.name ?? '').trim() === '') throw new HttpError(400, 'il frontmatter deve iniziare il file e avere name')
  if ((fields.description ?? '').trim() === '') throw new HttpError(400, 'manca description: è la riga che dice a Claude quando usare la skill')
  return testo
}

export async function leggiSkill(casa: string, input: Record<string, unknown>): Promise<{ text: string; etag: string }> {
  const { file } = await trova(casa, input)
  const { text } = await readRegular(file, MAX_SKILL)
  return { text, etag: etagOf(text) }
}

export function salvaSkill(casa: string, input: Record<string, unknown>): Promise<{ etag: string }> {
  return inSerie(async () => {
    const { nome, file } = await trova(casa, input)
    const testo = controllaTesto(input.text)
    if (typeof input.etag !== 'string') throw new HttpError(400, 'manca etag: riapri la skill')
    if (etagOf((await readRegular(file, MAX_SKILL)).text) !== input.etag) {
      throw new HttpError(409, 'la skill è cambiata altrove: copia il tuo testo, chiudi e riapri la skill')
    }
    await writeAtomic(file, testo)
    return { etag: etagOf(testo) }
  })
}

/** Una descrizione su una riga, tra virgolette JSON (il frontmatter la legge così). */
function descrizioneDi(valore: unknown): string {
  const riga = typeof valore === 'string' ? valore.replace(/\s+/g, ' ').trim() : ''
  if (riga === '' || riga.length > MAX_DESCRIZIONE) throw new HttpError(400, `descrizione: una riga che dica quando usare la skill (al massimo ${MAX_DESCRIZIONE} caratteri)`)
  return riga
}

export function creaSkill(casa: string, input: Record<string, unknown>): Promise<{ text: string; etag: string }> {
  return inSerie(async () => {
    const { nome, cartella, file, esiste } = await trova(casa, input, false)
    const descrizione = descrizioneDi(input.description)
    if (esiste) throw new HttpError(409, 'esiste già una skill con questo nome')
    const testo = `---\nname: ${nome}\ndescription: ${JSON.stringify(descrizione)}\n---\n\n# ${nome}\n\nScrivi qui le istruzioni: quando serve, cosa fare passo per passo, cosa evitare.\n`
    try {
      await fs.mkdir(cartella, { mode: 0o755 })
    } catch (err) {
      if (hasCode(err, 'EEXIST')) throw new HttpError(409, 'esiste già una skill con questo nome')
      throw err
    }
    try {
      await fs.writeFile(file, testo, { encoding: 'utf8', flag: 'wx', mode: 0o644 })
    } catch (err) {
      // Una cartella vuota rimasta farebbe dire "esiste già" a ogni nuovo tentativo.
      await fs.rmdir(cartella).catch(() => undefined)
      throw err
    }
    return { text: testo, etag: etagOf(testo) }
  })
}

/**
 * Sposta la cartella della skill nel cestino del cervello (`.cestino/<data>/skill/<radice>/<nome>`). Serve `confirm` uguale al
 * nome e l'etag del `SKILL.md` mostrato. Si recupera rimettendo la cartella nella radice.
 */
export function eliminaSkill(casa: string, brain: string, input: Record<string, unknown>): Promise<{ cestino: string }> {
  return inSerie(async () => {
    const { radice, nome, cartella, file } = await trova(casa, input)
    if (input.confirm !== nome) throw new HttpError(400, 'per eliminarla riscrivi il nome della skill')
    if (typeof input.etag !== 'string' || etagOf((await readRegular(file, MAX_SKILL)).text) !== input.etag) {
      throw new HttpError(409, 'la skill è cambiata altrove: riaprila prima di eliminarla')
    }
    const bin = path.join(brain, '.cestino', stamp())
    try {
      await moveTo(cartella, path.join(bin, 'skill', radice.id, nome))
    } catch (err) {
      if (hasCode(err, 'EXDEV')) throw new HttpError(409, 'la skill è su un altro disco rispetto al cervello: spostala a mano')
      throw err
    }
    return { cestino: path.relative(brain, bin).split(path.sep).join('/') }
  })
}

/** Una copia si fa solo di cartelle piccole: una skill sono istruzioni e qualche script, non un progetto. */
const MAX_FILE_COPIA = 200
const MAX_BYTE_COPIA = 5 * 1024 * 1024

/** Il `SKILL.md` di una skill che Claude o il sito conoscono (catalogo della sessione o cartelle della casa): solo lettura. */
async function originale(file: unknown, ammessi: ReadonlySet<string>): Promise<string> {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.basename(file) !== 'SKILL.md' || !ammessi.has(path.normalize(file))) {
    throw new HttpError(404, 'skill sconosciuta: aggiorna l’elenco')
  }
  return path.normalize(file)
}

export async function leggiOriginale(file: unknown, ammessi: ReadonlySet<string>): Promise<{ text: string }> {
  const { text } = await readRegular(await originale(file, ammessi), MAX_SKILL)
  return { text }
}

/**
 * Copia la cartella di una skill (di claude.ai, di un plugin, di un progetto) in `~/.claude/skills/<nome>`: la copia è tua, la
 * puoi modificare dal sito e nessuna sincronizzazione la tocca. I collegamenti non si copiano; il nome è quello della cartella.
 */
export function copiaSkill(casa: string, input: Record<string, unknown>, ammessi: ReadonlySet<string>): Promise<{ root: 'claude'; name: string }> {
  return inSerie(async () => {
    const file = await originale(input.path, ammessi)
    const nome = nomeDi(path.basename(path.dirname(file)))
    // Una cartella collegata (come la segue Claude) si copia dal suo vero posto: `fs.cp` copierebbe il collegamento stesso.
    const sorgente = await fs.realpath(path.dirname(file)).catch((err: unknown) =>
      hasCode(err, 'ENOENT') ? Promise.reject(new HttpError(404, 'la skill originale non c’è più: aggiorna l’elenco')) : Promise.reject(err),
    )
    const md = await fs.lstat(path.join(sorgente, 'SKILL.md')).catch(() => undefined)
    if (md === undefined || !md.isFile()) throw new HttpError(409, 'il SKILL.md originale manca o è un collegamento: non si copia')
    const { cartella } = await trova(casa, { root: 'claude', name: nome }, false)
    // La cartella si crea qui, senza `recursive`: se compare altrove nel frattempo, la copia si ferma e la pulizia non tocca la cartella altrui.
    try {
      await fs.mkdir(cartella, { mode: 0o755 })
    } catch (err) {
      if (hasCode(err, 'EEXIST')) throw new HttpError(409, `hai già una skill «${nome}» in ~/.claude/skills: apri quella`)
      throw err
    }
    // I limiti si contano su ciò che si copia davvero; collegamenti e file speciali (fifo, socket) restano fuori.
    let quanti = 0
    let byte = 0
    try {
      await fs.cp(sorgente, cartella, {
        // Nella cartella appena creata e vuota: `force: false` non sovrascrive comunque nulla (`errorOnExist` la rifiuterebbe).
        recursive: true,
        force: false,
        filter: async origine => {
          const voce = await fs.lstat(origine)
          if (voce.isFile()) {
            quanti += 1
            byte += voce.size
            if (quanti > MAX_FILE_COPIA || byte > MAX_BYTE_COPIA) throw new HttpError(413, 'skill troppo grande da copiare dal sito')
          }
          return voce.isFile() || voce.isDirectory()
        },
      })
    } catch (err) {
      await fs.rm(cartella, { recursive: true, force: true })
      throw err
    }
    const info = await fs.lstat(path.join(cartella, 'SKILL.md')).catch(() => undefined)
    if (info === undefined || !info.isFile()) {
      await fs.rm(cartella, { recursive: true, force: true })
      throw new HttpError(409, 'la skill originale è cambiata durante la copia: riprova')
    }
    return { root: 'claude' as const, name: nome }
  })
}
