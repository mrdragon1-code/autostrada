// I vault di Obsidian nel grafo, in sola lettura. Quali sono lo dice `<cervello>/sistema/obsidian.json` (`{ "vault": ["~/Documenti/Obsidian Vault"] }`):
// senza quel file non si legge niente. Un vault entra solo se sta nella tua cartella personale (non in una cartella nascosta), ha la sua `.obsidian`,
// non è un collegamento simbolico e non si sovrappone al cervello né a un altro vault già preso; dentro non si seguono collegamenti, non si entra nelle
// cartelle nascoste e non si scrive mai. Del testo restano titolo, `[[link]]` e tag, oscurati: il resto serve solo a dedurre i legami e non esce dal server
// (salvo la `prova` di un legame «file», un nome di file o di simbolo citato da due note, al più 60 caratteri, e la biblioteca, che scrive di ogni
// nota titolo, una riga di descrizione e il percorso nel vault: vedi `biblioteca.ts`).
// Limite noto: O_NOFOLLOW vale per l'ultimo pezzo del percorso, quindi una cartella del vault cambiata in un collegamento mentre la si visita verrebbe
// seguita; serve poter scrivere nel vault proprio in quel momento.
// I confronti tra percorsi (dentro la casa, cartelle nascoste, cervello, altri vault) sono sui nomi, senza `realpath`: scrivi i vault col percorso sotto la tua casa.
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { confronta } from '../hooks/archi.ts'
import { estraiTag } from '../hooks/biblioteca.ts'
import { creaRisolutore } from '../hooks/grafo.ts'
import { toNote, type Note } from '../hooks/notes.ts'
import { redact } from '../hooks/redact.ts'
import { readRegular } from './brain-files.ts'
import { piattaforma } from './piattaforma.ts'

/** Quanti vault, quante note per vault, quanto in fondo, quanto grande è una nota, quanti byte di note in tutto per vault e quante voci di cartella si esaminano: oltre si lascia stare. */
export const MAX_VAULT = 3
export const MAX_NOTE_VAULT = 2000
export const MAX_BYTE_NOTE = 256 * 1024
export const MAX_BYTE_VAULT = 32 * 1024 * 1024
export const MAX_VOCI_VAULT = 20_000
const MAX_PROFONDITA = 8
const MAX_CONFIG = 64 * 1024

export interface NotaVault {
  /** `obsidian/<vault>/<percorso nel vault>`: così non si confonde con una nota del cervello. */
  id: string
  /** Il percorso nel vault, con le barre in avanti: come lo scrive Obsidian nei suoi collegamenti. */
  rel: string
  /** Il percorso sul disco, per aprirla in Obsidian o dirlo all'IA. */
  file: string
  uri: string
  note: Note
  /** I tag di Obsidian (frontmatter e `#tag` nel testo), minuscoli, senza `#`. */
  tags: string[]
}
export interface Vault {
  nome: string
  radice: string
  /** Apre il vault in Obsidian. */
  uri: string
  note: NotaVault[]
  /** Vero se il vault ha più note, byte o voci del tetto: le altre non ci sono. */
  troncato: boolean
  /** Cambia quando cambia una nota (nome, percorso, data o dimensione), una nota entra o esce, o il tetto taglia: serve a non rifare ciò che dipende dal vault. */
  impronta: string
}

/** Come `encodeURIComponent`, ma senza lasciare scoperti `!'()*`: l'indirizzo ha solo lettere, cifre e `%xx`. */
const codifica = (testo: string) => encodeURIComponent(testo).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

/** L'indirizzo con cui Obsidian apre un file: `path` è il percorso intero e basta, senza dire il vault. */
export const uriFile = (file: string) => `obsidian://open?path=${codifica(file)}`
export const uriVault = (nome: string) => `obsidian://open?vault=${codifica(nome)}`

/** `file` sta dentro `radice` (e non è `radice`). */
const dentro = (radice: string, file: string) => piattaforma.dentroA(radice, file) && piattaforma.normalizza(radice) !== piattaforma.normalizza(file)

/** `~/…` diventa un percorso sotto `casa`; un percorso non assoluto non vale. */
function espandi(voce: string, casa: string): string | undefined {
  const p = piattaforma.espandiCasa(voce, casa) ?? voce
  return path.isAbsolute(p) ? path.resolve(p) : undefined
}

/** I percorsi scritti nella configurazione, ancora da controllare (sono assoluti, al più `MAX_VAULT`, senza doppioni). */
async function inConfigurazione(brain: string, casa: string): Promise<string[]> {
  let testo: string
  try {
    testo = (await readRegular(path.join(brain, 'sistema', 'obsidian.json'), MAX_CONFIG, true)).text
  } catch {
    return []
  }
  let dati: unknown
  try {
    dati = JSON.parse(testo)
  } catch {
    return []
  }
  const voci = typeof dati === 'object' && dati !== null && !Array.isArray(dati) ? (dati as { vault?: unknown }).vault : undefined
  if (!Array.isArray(voci)) return []
  const radici: string[] = []
  for (const v of voci) {
    const radice = typeof v === 'string' ? espandi(v.trim(), casa) : undefined
    if (radice !== undefined && !radici.includes(radice)) radici.push(radice)
  }
  return radici.slice(0, MAX_VAULT)
}

/** Un vault vero: dentro la cartella personale ma non in una nascosta, una cartella (non un collegamento) con la sua `.obsidian`. */
async function ePercorsoVero(radice: string, casa: string): Promise<boolean> {
  if (!dentro(casa, radice) || path.relative(casa, radice).split(path.sep).some(parte => parte.startsWith('.'))) return false
  const [cartella, obsidian] = await Promise.all([fs.lstat(radice).catch(() => undefined), fs.lstat(path.join(radice, '.obsidian')).catch(() => undefined)])
  return cartella?.isDirectory() === true && obsidian?.isDirectory() === true
}

/** Il testo che serve di una nota già letta, per non rileggere ciò che non è cambiato. La chiave è il file; `id` dice di quale vault era. */
const memoria = new Map<string, { id: string; mtimeMs: number; size: number; note: Note; tags: string[] }>()

/**
 * Le note `.md` del vault, in ordine di percorso. Cartelle e file nascosti, collegamenti simbolici contano come niente; le voci di cartella
 * esaminate sono al più `MAX_VOCI_VAULT` (una cartella enorme non si carica per intero) e le cartelle vuote o senza note pesano come le altre.
 */
async function elenca(radice: string): Promise<{ trovati: { file: string; rel: string }[]; troncato: boolean }> {
  const trovati: { file: string; rel: string }[] = []
  let esaminate = 0
  let troncato = false
  const visita = async (cartella: string, profondita: number): Promise<void> => {
    const voci: { name: string; isDirectory(): boolean; isFile(): boolean }[] = []
    try {
      for await (const voce of await fs.opendir(cartella)) {
        if (++esaminate > MAX_VOCI_VAULT) {
          troncato = true
          break
        }
        voci.push(voce)
      }
    } catch {
      // Una cartella che sparisce o non si legge: si tiene quel che si è letto.
    }
    voci.sort((a, b) => confronta(a.name, b.name))
    for (const voce of voci) {
      if (voce.name.startsWith('.')) continue
      if (trovati.length > MAX_NOTE_VAULT || esaminate > MAX_VOCI_VAULT) return
      const intero = path.join(cartella, voce.name)
      if (voce.isDirectory()) {
        if (profondita < MAX_PROFONDITA) await visita(intero, profondita + 1)
      } else if (voce.isFile() && voce.name.toLowerCase().endsWith('.md')) {
        trovati.push({ file: intero, rel: path.relative(radice, intero).split(path.sep).join('/') })
      }
    }
  }
  await visita(radice, 0)
  return { trovati: trovati.sort((a, b) => confronta(a.rel, b.rel)), troncato }
}

async function leggiUno(radice: string, nome: string): Promise<Vault> {
  const { trovati, troncato: troppeVoci } = await elenca(radice)
  let troncato = troppeVoci || trovati.length > MAX_NOTE_VAULT
  const note: NotaVault[] = []
  const viste = new Set<string>()
  const impronta = createHash('sha256').update(`${nome}\0${radice}\n`)
  let byte = 0
  for (const { file, rel } of trovati.slice(0, MAX_NOTE_VAULT)) {
    const info = await fs.lstat(file).catch(() => undefined)
    if (info === undefined || !info.isFile() || info.size > MAX_BYTE_NOTE) continue
    // Il tetto sui byte vale anche per ciò che è già in memoria: oltre, le note non si leggono e quelle già lette escono dalla memoria.
    if (byte + info.size > MAX_BYTE_VAULT) {
      troncato = true
      break
    }
    viste.add(file)
    const id = `obsidian/${nome}/${rel}`
    let nota = memoria.get(file)
    if (nota === undefined || nota.id !== id || nota.mtimeMs !== info.mtimeMs || nota.size !== info.size) {
      const letto = await readRegular(file, MAX_BYTE_NOTE, true).catch(() => undefined)
      if (letto === undefined) continue
      const testo = redact(letto.text)
      nota = { id, mtimeMs: letto.mtimeMs, size: letto.size, note: toNote(id, `obsidian:${nome}`, 'nota', testo), tags: estraiTag(testo) }
      memoria.set(file, nota)
    }
    // Si conta ciò che si è letto davvero: un file cresciuto dopo `lstat` non sposta il tetto (al più una nota oltre, poi ci si ferma).
    byte += nota.size
    note.push({ id, rel, file, uri: uriFile(file), note: nota.note, tags: nota.tags })
    impronta.update(`${id}\0${nota.mtimeMs}\0${nota.size}\n`)
  }
  for (const file of memoria.keys()) if (dentro(radice, file) && !viste.has(file)) memoria.delete(file)
  return { nome, radice, uri: uriVault(nome), note, troncato, impronta: impronta.update(`troncato=${troncato}`).digest('hex') }
}

/** I vault dichiarati e validi, con le loro note. Mai un errore: un vault che non va si salta. */
export async function leggiVault(brain: string, casa = os.homedir()): Promise<Vault[]> {
  const vault: Vault[] = []
  const cervello = path.resolve(brain)
  for (const radice of await inConfigurazione(brain, casa)) {
    const nome = path.basename(radice)
    // Il cervello e i vault già presi non si rileggono come vault: le note comparirebbero due volte e `sistema/` come note di Obsidian.
    const sovrapposto = radice === cervello || dentro(radice, cervello) || dentro(cervello, radice) || vault.some(v => v.nome === nome || dentro(v.radice, radice) || dentro(radice, v.radice))
    if (sovrapposto || !(await ePercorsoVero(radice, casa))) continue
    vault.push(await leggiUno(radice, nome).catch(() => ({ nome, radice, uri: uriVault(nome), note: [], troncato: false, impronta: '' })))
  }
  // Un vault tolto dalla configurazione non lascia niente in memoria.
  for (const file of memoria.keys()) if (!vault.some(v => dentro(v.radice, file))) memoria.delete(file)
  return vault
}

/** Come Obsidian dentro il vault: dal percorso, dal nome del file o dal titolo di una nota (a parità vince il percorso più corto). */
export function creaRisolutoreVault(vault: readonly Vault[]): (target: string) => NotaVault | undefined {
  const risolutori = vault.map(v => {
    const perRel = new Map(v.note.map(n => [n.rel, n]))
    const risolvi = creaRisolutore(v.note.map(n => ({ id: n.rel, title: n.note.title })))
    return (target: string) => {
      const rel = risolvi(target, '')
      return rel === undefined ? undefined : perRel.get(rel)
    }
  })
  return target => {
    for (const risolvi of risolutori) {
      const nota = risolvi(target)
      if (nota !== undefined) return nota
    }
    return undefined
  }
}

const REGISTRI = (casa: string) => [
  path.join(piattaforma.cartelle.config(casa), 'obsidian', 'obsidian.json'),
  ...(piattaforma.windows ? [] : [path.join(casa, '.var', 'app', 'md.obsidian.Obsidian', 'config', 'obsidian', 'obsidian.json')]),
]

/**
 * Se un file sta in un vault che Obsidian conosce (il suo registro dei vault), l'indirizzo che lo apre; altrimenti niente:
 * un file fuori da ogni vault Obsidian non lo apre. Del registro si guarda solo se contiene quel percorso, non si elenca niente.
 */
export async function uriSeNelRegistro(file: string, casa = os.homedir()): Promise<string | undefined> {
  for (const registro of REGISTRI(casa)) {
    let dati: unknown
    try {
      dati = JSON.parse((await readRegular(registro, MAX_CONFIG, true)).text)
    } catch {
      continue
    }
    const vault = typeof dati === 'object' && dati !== null ? (dati as { vaults?: unknown }).vaults : undefined
    if (typeof vault !== 'object' || vault === null) continue
    for (const v of Object.values(vault)) {
      const radice = typeof v === 'object' && v !== null ? (v as { path?: unknown }).path : undefined
      if (typeof radice === 'string' && path.isAbsolute(radice) && dentro(path.resolve(radice), file)) return uriFile(file)
    }
  }
  return undefined
}
