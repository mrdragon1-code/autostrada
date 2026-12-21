// Lettura e scrittura dei file del cervello per il server. Solo Node, nessuna dipendenza.
import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

import { collegamenti } from '../hooks/grafo.ts'
import { piattaforma } from './piattaforma.ts'

export const NOTE_FOLDERS = ['memoria', 'note', 'piani']
/** Cartelle in cui il sito può creare e modificare note: le altre sono copie automatiche o archivio. */
const EDITABLE = /^(utente\/[^/]+\.md|progetti\/[^/]+\/note\/[^/]+\.md|progetti\/[^/]+\/progetto\.md)$/
/** Cosa si può cancellare dal sito: note, copie della memoria e piani; mai schede o LEGGIMI. */
const DELETABLE = /^(utente\/[^/]+\.md|progetti\/[^/]+\/(memoria|note|piani)\/[^/]+\.md)$/
const PROTECTED_NAMES = new Set(['leggimi.md', 'memory.md'])

export const STATI = ['attivo', 'in pausa', 'idea', 'finito']
export const PRIORITA = ['alta', 'media', 'bassa']

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export type Fields = Record<string, string>
export interface NoteInfo {
  path: string
  project: string
  kind: string
  title: string
  description: string
  type: string
  mtimeMs: number
  size: number
  links: string[]
  /** L'id della sessione di Claude Code da cui nasce la nota (`originSessionId` nel frontmatter), se c'è. */
  origine: string
  editable: boolean
  deletable: boolean
}
export interface Card {
  name: string
  cartella: string
  slug: string
  stato: string
  priorita: string
  tag: string[]
  ultimaAttivita: string
}
export interface BrainScan {
  projects: (Card & { notes: NoteInfo[] })[]
  utente: NoteInfo[]
  /** I file che non sono note ma si possono citare con un collegamento: la scheda di ogni progetto e la sua MEMORY.md. */
  destinazioni: string[]
  prompt: string
}

const hasCode = (err: unknown, code: string) => typeof err === 'object' && err !== null && 'code' in err && err.code === code

export const toPosix = (p: string) => p.split(path.sep).join('/')

/** Il tetto di lettura di un file del cervello: più di qualunque nota scritta dal sito (500.000 caratteri). */
export const MAX_FILE = 2 * 1024 * 1024

/** L'impronta del testo di un file: chi lo modifica manda quella che ha letto, e se nel frattempo è cambiato il salvataggio si ferma. */
export const etagOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16)

/**
 * Legge un file normale di al più `max` byte. Nel cervello scrivono anche gli agenti: una FIFO bloccherebbe il sito per sempre,
 * un file enorme ne riempirebbe la memoria. Si apre senza aspettare e si guarda il file già aperto, così non si può cambiarlo a metà.
 */
export async function readRegular(full: string, max = MAX_FILE, senzaSeguire = false): Promise<{ text: string; mtimeMs: number; size: number }> {
  // `senzaSeguire`: se l'ultimo pezzo del percorso è un collegamento simbolico non si apre (per i vault, che non sono nostri).
  // Dove il sistema non sa aprire senza seguire i collegamenti (Windows) lo si guarda prima.
  if (senzaSeguire && piattaforma.flagApertura.senzaSeguire === 0 && (await fs.lstat(full)).isSymbolicLink()) throw new HttpError(409, 'è un collegamento')
  const handle = await fs.open(full, constants.O_RDONLY | piattaforma.flagApertura.senzaBloccare | (senzaSeguire ? piattaforma.flagApertura.senzaSeguire : 0))
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new HttpError(409, 'non è un file normale')
    if (info.size > max) throw new HttpError(413, 'file troppo grande')
    const buffer = Buffer.allocUnsafe(info.size + 1)
    // Una lettura può dare meno di quanto chiesto (non solo a fine file): si continua finché arriva qualcosa.
    let bytesRead = 0
    while (bytesRead < buffer.length) {
      const { bytesRead: chunk } = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead)
      if (chunk === 0) break
      bytesRead += chunk
    }
    // Un byte in più di quelli misurati: il file è cresciuto mentre lo si leggeva.
    if (bytesRead > info.size) throw new HttpError(413, 'il file sta cambiando')
    return { text: buffer.toString('utf8', 0, bytesRead), mtimeMs: info.mtimeMs, size: info.size }
  } finally {
    await handle.close()
  }
}

/**
 * Scrive in un file temporaneo accanto e lo rinomina: chi legge vede il file vecchio o il nuovo, mai uno a metà, e un collegamento
 * non viene seguito (il rinomina lo sostituisce). Un collegamento o un file speciale al posto del file si rifiutano: la
 * scrittura cambierebbe qualcosa di diverso da quello che l'utente ha scelto. Il file nuovo ha i permessi di quello vecchio.
 */
export async function writeAtomic(target: string, text: string, mode?: number): Promise<void> {
  const info = await fs.lstat(target).catch((err: unknown) => (hasCode(err, 'ENOENT') ? undefined : Promise.reject(err)))
  if (info !== undefined && !info.isFile()) throw new HttpError(409, 'non è un file normale (un collegamento?): non si modifica dal sito')
  const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  // Il filtro `umask` di `writeFile` toglierebbe permessi al file vecchio (0664 diventerebbe 0644): si rimettono quelli giusti. Un file nuovo è 0644 (meno la umask).
  const permessi = mode ?? (info === undefined ? undefined : info.mode & 0o777)
  try {
    await fs.writeFile(tmp, text, { encoding: 'utf8', flag: 'wx', mode: permessi ?? 0o644 })
    if (permessi !== undefined) await fs.chmod(tmp, permessi)
    await fs.rename(tmp, target)
  } catch (err) {
    await fs.rm(tmp, { force: true })
    throw err
  }
}

/** Un valore tra virgolette doppie si legge come stringa JSON (è come lo scrive il sito); altrimenti si tolgono le virgolette. */
function unquote(raw: string): string {
  if (raw.startsWith('"')) {
    try {
      const value: unknown = JSON.parse(raw)
      if (typeof value === 'string') return value
    } catch {
      // Non è una stringa JSON: vale il testo com'è.
    }
  }
  return raw.replace(/^(["'])(.*)\1$/, '$2')
}

/** Frontmatter YAML semplice: `chiave: valore` e un livello annidato. */
export function parseFrontmatter(text: string): { fields: Fields; body: string; head: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!match) return { fields: {}, body: text, head: '' }
  const fields: Fields = {}
  let section = ''
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const entry = /^(\s*)([\w.-]+):\s*(.*)$/.exec(line)
    if (!entry) continue
    const [, indent = '', key = '', raw = ''] = entry
    const value = unquote(raw.trim())
    if (indent === '') {
      section = value === '' ? key : ''
      fields[key] = value
    } else if (section !== '') {
      fields[`${section}.${key}`] = value
    }
  }
  return { fields, body: text.slice(match[0].length), head: match[0] }
}

/** I collegamenti `[[destinazione|testo]]` di una nota, senza quelli nel codice. */
export const wikiLinks = collegamenti

/**
 * Il percorso assoluto di un file del cervello, da uno relativo con la barra in avanti.
 * Rifiuta percorsi assoluti, `..`, `:` (lettere di unità e flussi NTFS), file non Markdown
 * e collegamenti che portano fuori, anche per un file che non esiste ancora.
 */
export async function resolveInBrain(brain: string, rel: unknown, { mustExist = true } = {}): Promise<string> {
  if (typeof rel !== 'string' || rel === '' || rel.length > 400) throw new HttpError(400, 'percorso mancante')
  if (rel.includes('\\') || rel.includes('\0') || rel.includes(':') || rel.startsWith('/')) throw new HttpError(400, 'percorso non valido')
  if (rel.split('/').some(part => part === '' || part === '.' || part === '..')) throw new HttpError(400, 'percorso non valido')
  if (!/\.md$/i.test(rel)) throw new HttpError(400, 'solo file Markdown')
  if (!rel.split('/').every(piattaforma.nomeSicuro)) throw new HttpError(400, 'percorso non valido')
  const full = path.resolve(brain, ...rel.split('/'))
  if (!piattaforma.dentroA(brain, full)) throw new HttpError(400, 'percorso fuori dal cervello')
  // Il file, o se non esiste ancora la cartella più vicina che esiste, seguendo i collegamenti deve restare nel cervello.
  const realBrain = await fs.realpath(brain)
  let probe = full
  let real = await fs.realpath(probe).catch(() => undefined)
  if (real === undefined && mustExist) throw new HttpError(404, 'file non trovato')
  while (real === undefined && probe !== brain) {
    probe = path.dirname(probe)
    real = await fs.realpath(probe).catch(() => undefined)
  }
  if (real === undefined || !piattaforma.dentroA(realBrain, real)) {
    throw new HttpError(400, 'percorso fuori dal cervello')
  }
  return full
}

export const isEditable = (rel: unknown): rel is string => typeof rel === 'string' && EDITABLE.test(rel)
export const isDeletable = (rel: unknown): rel is string =>
  typeof rel === 'string' && DELETABLE.test(rel) && !PROTECTED_NAMES.has((rel.split('/').pop() ?? '').toLowerCase())

async function listMarkdown(dir: string): Promise<string[]> {
  // Una cartella che è un collegamento (anche una junction di Windows) può portare fuori dal cervello.
  const info = await fs.lstat(dir).catch(() => undefined)
  if (!info?.isDirectory()) return []
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  return entries.filter(e => e.isFile() && /\.md$/i.test(e.name)).map(e => e.name)
}

/** Un id di sessione è fatto di lettere, cifre e trattini: qualunque altra cosa nel frontmatter non vale. */
const idSessione = (valore: string | undefined) => (valore !== undefined && /^[\w-]{8,64}$/.test(valore) ? valore : '')

async function readNote(brain: string, rel: string, kind: string, project: string): Promise<NoteInfo> {
  const { text, mtimeMs, size } = await readRegular(path.join(brain, ...rel.split('/')))
  const { fields, body } = parseFrontmatter(text)
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim()
  return {
    path: rel,
    project,
    kind,
    title: fields.name || heading || (rel.split('/').pop() ?? rel).replace(/\.md$/i, ''),
    description: fields.description ?? '',
    type: fields['metadata.type'] || fields.type || (kind === 'utente' ? 'user' : kind === 'piani' ? 'piano' : 'nota'),
    mtimeMs,
    size,
    links: wikiLinks(text),
    origine: idSessione(fields['metadata.originSessionId'] || fields.originSessionId),
    editable: isEditable(rel),
    deletable: isDeletable(rel),
  }
}

const card = (fields: Fields, name: string): Card => ({
  name,
  cartella: fields.cartella ?? '',
  slug: fields.slug ?? '',
  stato: fields.stato || 'attivo',
  priorita: fields.priorita || 'media',
  tag: (fields.tag ?? '')
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map(t => t.trim())
    .filter(Boolean),
  ultimaAttivita: fields.ultima_attivita ?? '',
})

/** Tutto quello che il sito mostra: progetti con schede e note, note dell'utente, prompt di sistema. */
export async function scanBrain(brain: string): Promise<BrainScan> {
  const projects: BrainScan['projects'] = []
  const destinazioni: string[] = []
  const dirs = await fs.readdir(path.join(brain, 'progetti'), { withFileTypes: true }).catch(() => [])
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue
    const name = dir.name
    const cardText = await readRegular(path.join(brain, 'progetti', name, 'progetto.md')).then(r => r.text, () => undefined)
    if (cardText !== undefined) destinazioni.push(`progetti/${name}/progetto.md`)
    const notes: NoteInfo[] = []
    for (const folder of NOTE_FOLDERS) {
      for (const file of await listMarkdown(path.join(brain, 'progetti', name, folder))) {
        if (folder === 'memoria' && file.toLowerCase() === 'memory.md') {
          destinazioni.push(`progetti/${name}/memoria/${file}`)
          continue
        }
        const note = await readNote(brain, `progetti/${name}/${folder}/${file}`, folder, name).catch(() => undefined)
        if (note) notes.push(note)
      }
    }
    projects.push({ ...card(parseFrontmatter(cardText ?? '').fields, name), notes })
  }
  const utente: NoteInfo[] = []
  for (const file of await listMarkdown(path.join(brain, 'utente'))) {
    if (file.toLowerCase() === 'leggimi.md') continue
    const note = await readNote(brain, `utente/${file}`, 'utente', '').catch(() => undefined)
    if (note) utente.push(note)
  }
  const prompt = await readRegular(path.join(brain, 'sistema', 'prompt.md')).then(r => r.text, () => '')
  return { projects, utente, destinazioni, prompt: parseFrontmatter(prompt).body }
}

/** Riscrive solo il corpo di un file, lasciando il frontmatter com'è. */
export async function writeBody(full: string, body: string): Promise<void> {
  const current = await readRegular(full).then(r => r.text, (err: unknown) => (hasCode(err, 'ENOENT') ? '' : Promise.reject(err)))
  const { head } = parseFrontmatter(current)
  await fs.mkdir(path.dirname(full), { recursive: true })
  await writeAtomic(full, head + body)
}

const yamlString = (value: string) => JSON.stringify(value)

/** Aggiorna stato, priorità e tag nel frontmatter della scheda, senza toccare il resto. */
export function updateCardText(text: string, { stato, priorita, tag }: { stato: unknown; priorita: unknown; tag: unknown }): string {
  if (typeof stato !== 'string' || !STATI.includes(stato)) throw new HttpError(400, 'stato non valido')
  if (typeof priorita !== 'string' || !PRIORITA.includes(priorita)) throw new HttpError(400, 'priorità non valida')
  if (!Array.isArray(tag) || tag.length > 12 || !tag.every(t => typeof t === 'string' && /^[\p{L}\p{N}_-]{1,30}$/u.test(t))) {
    throw new HttpError(400, 'tag non validi (lettere, cifre, - e _; al massimo 12)')
  }
  return setFields(text, { stato, priorita, tag: `[${tag.join(', ')}]` })
}

/** Imposta alcune righe del frontmatter (le crea se mancano) e lascia tutto il resto com'è. Le chiavi sono nomi fissi del codice. */
export function setFields(text: string, values: Record<string, string>): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!match) {
    const head = Object.entries(values).map(([k, v]) => `${k}: ${v}`).join('\n')
    return `---\n${head}\n---\n${text}`
  }
  let front = match[1] ?? ''
  for (const [key, value] of Object.entries(values)) {
    const line = new RegExp(`^${key}:.*$`, 'm')
    front = line.test(front) ? front.replace(line, () => `${key}: ${value}`) : `${front}${front === '' ? '' : '\n'}${key}: ${value}`
  }
  // Per posizione e non per ricerca: un frontmatter vuoto ('') si troverebbe all'inizio del file.
  const start = match[0].indexOf('\n') + 1
  return text.slice(0, start) + front + text.slice(start + (match[1] ?? '').length)
}

function slugify(text: string): string {
  return (
    text
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
      .replace(/-+$/, '') || 'nota'
  )
}

/** Crea una nota vuota in `utente/` o in `progetti/<p>/note/`; risponde il suo percorso relativo. */
export async function createNote(brain: string, { project, title, description }: { project: unknown; title: unknown; description: unknown }): Promise<string> {
  if (typeof title !== 'string' || title.trim() === '' || title.length > 120) throw new HttpError(400, 'titolo mancante o troppo lungo')
  if (typeof description !== 'string' || description.length > 300) throw new HttpError(400, 'descrizione troppo lunga')
  let folder: string
  if (project === '') folder = 'utente'
  else {
    const dirs = await fs.readdir(path.join(brain, 'progetti')).catch((): string[] => [])
    if (typeof project !== 'string' || !dirs.includes(project)) throw new HttpError(400, 'progetto sconosciuto')
    folder = `progetti/${project}/note`
  }
  const base = slugify(title)
  for (let i = 1; i < 100; i++) {
    const rel = `${folder}/${i === 1 ? base : `${base}-${i}`}.md`
    const full = await resolveInBrain(brain, rel, { mustExist: false })
    const text = `---\nname: ${yamlString(title.trim())}\ndescription: ${yamlString(description.trim())}\n---\n\n`
    await fs.mkdir(path.dirname(full), { recursive: true })
    try {
      await fs.writeFile(full, text, { encoding: 'utf8', flag: 'wx' })
      return rel
    } catch (err) {
      if (!hasCode(err, 'EEXIST')) throw err
    }
  }
  throw new HttpError(409, 'troppe note con questo titolo')
}

export const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')

export async function moveTo(source: string, target: string): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.rename(source, target)
}

/**
 * Sposta nel cestino (`.cestino/<data>/`) le note scelte. Per una copia della memoria sposta anche
 * l'originale di Claude Code e ne toglie la riga da MEMORY.md, altrimenti la copia tornerebbe.
 */
export async function trashNotes(brain: string, claudeDir: string, rels: unknown): Promise<{ moved: string[]; cestino: string }> {
  if (!Array.isArray(rels) || rels.length === 0 || rels.length > 500) throw new HttpError(400, 'nessuna nota scelta')
  for (const rel of rels) if (!isDeletable(rel)) throw new HttpError(400, `non cancellabile: ${rel}`)
  // Prima si controllano tutti i percorsi, poi si sposta: un percorso sbagliato non lascia il lavoro a metà.
  const chosen: [string, string][] = []
  for (const rel of new Set(rels)) chosen.push([rel, await resolveInBrain(brain, rel)])
  const bin = path.join(brain, '.cestino', stamp())
  const moved: string[] = []
  for (const [rel, full] of chosen) {
    const parts = rel.split('/')
    const [root, project = '', folder, file = ''] = parts
    if (root === 'progetti' && folder === 'memoria') await trashNative(brain, claudeDir, project, file, bin)
    await moveTo(full, path.join(bin, ...parts))
    moved.push(rel)
  }
  return { moved, cestino: toPosix(path.relative(brain, bin)) }
}

async function trashNative(brain: string, claudeDir: string, project: string, file: string, bin: string): Promise<void> {
  const cardText = await readRegular(path.join(brain, 'progetti', project, 'progetto.md')).then(r => r.text, () => '')
  const slug = parseFrontmatter(cardText).fields.slug ?? ''
  if (!/^[A-Za-z0-9-]+$/.test(slug)) return
  const memoryDir = path.join(claudeDir, 'projects', slug, 'memory')
  const original = path.join(memoryDir, file)
  if (!piattaforma.dentroA(memoryDir, original) || piattaforma.normalizza(original) === piattaforma.normalizza(memoryDir)) return
  if (await fs.stat(original).then(s => s.isFile(), () => false)) {
    await moveTo(original, path.join(bin, '_memoria-nativa', slug, file))
  }
  const index = path.join(memoryDir, 'MEMORY.md')
  const text = await readRegular(index).then(r => r.text, () => undefined)
  if (text === undefined) return
  const kept = text
    .split(/\r?\n/)
    .filter(line => !line.includes(`(${file})`))
    .join(text.includes('\r\n') ? '\r\n' : '\n')
  if (kept !== text) await writeAtomic(index, kept)
}
