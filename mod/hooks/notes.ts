// Le note del cervello: lettura del frontmatter, pertinenza per parole in comune, blocco da iniettare.
// Nessun modello: costa zero token e dà sempre lo stesso risultato.
import { collegamenti, RITIRATE } from './grafo.ts'

/** Da dove viene la nota nel cervello. */
export type NoteKind = 'memoria' | 'nota' | 'utente'

export interface Note {
  path: string
  project: string
  kind: NoteKind
  /** `metadata.type` della memoria nativa (user, feedback, project, reference), altrimenti `nota`. */
  type: string
  title: string
  description: string
  /** `status` (o `stato`) del frontmatter, minuscolo; vuoto se manca. */
  status: string
  body: string
  /** I destinatari dei suoi `[[collegamenti]]`, come scritti (si risolvono con `creaRisolutore`). */
  links: readonly string[]
  head: ReadonlySet<string>
  words: ReadonlySet<string>
}

/** Tetto del blocco iniettato a ogni prompt. */
export const MAX_BLOCK_CHARS = 1500
const MAX_EXCERPT = 280
/** Al massimo tante note per prompt: meglio poche giuste che il tetto pieno di quasi pertinenti. */
export const MAX_NOTES = 3
/** Almeno una parola in comune con titolo o descrizione: le parole trovate solo nel corpo sono quasi sempre rumore. */
const MIN_HEAD = 3
/** Una nota di un altro progetto che vale ovunque (feedback) entra solo se titolo e descrizione hanno due parole in comune. */
const MIN_HEAD_ALTROVE = 6
const STOPWORDS = new Set(
  (
    'alla alle anche ancora avere come con cosa così dalla dalle degli della delle dello dentro dopo ' +
    'essere fare fatto hanno loro molto nella nelle nello negli ogni oppure perché però poco prima ' +
    'quale quando quello questa queste questi questo sono sopra sotto stato sulla sulle tutti tutto ' +
    'about after also been before being both could does doing each from have here into just like ' +
    'more most only other over should some such than that their them then there these they this ' +
    'those through very want were what when where which while will with would your'
  ).split(' '),
)

/** Radice grossolana: prime sei lettere, così "progetto" e "progetti" coincidono. */
export const stem = (word: string) => (word.length > 6 ? word.slice(0, 6) : word)

export function words(text: string): Set<string> {
  const out = new Set<string>()
  for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length >= 4 && !STOPWORDS.has(raw)) out.add(stem(raw))
  }
  return out
}

export interface Parsed {
  fields: Record<string, string>
  body: string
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

/** Frontmatter YAML semplice: `chiave: valore` e un livello annidato (`metadata.type`). */
export function parseFrontmatter(text: string): Parsed {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!match) return { fields: {}, body: text }
  const fields: Record<string, string> = {}
  let section = ''
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const entry = /^(\s*)([\w.-]+):\s*(.*)$/.exec(line)
    if (!entry) continue
    const [, indent = '', key = '', rawValue = ''] = entry
    const value = unquote(rawValue.trim())
    if (indent === '') {
      section = value === '' ? key : ''
      fields[key] = value
    } else if (section !== '') {
      fields[`${section}.${key}`] = value
    }
  }
  return { fields, body: text.slice(match[0].length) }
}

export function toNote(path: string, project: string, kind: NoteKind, text: string): Note {
  const { fields, body } = parseFrontmatter(text)
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim()
  const fileName = path.split('/').pop()?.replace(/\.md$/i, '') ?? path
  const title = fields.name || heading || fileName
  const description = fields.description ?? ''
  const type = fields['metadata.type'] || fields.type || (kind === 'utente' ? 'user' : 'nota')
  return {
    path,
    project,
    kind,
    type,
    title,
    description,
    status: (fields.status || fields.stato || '').toLowerCase(),
    body: body.trim(),
    links: [...new Set(collegamenti(text))],
    head: words(`${title} ${description}`),
    words: words(body),
  }
}

/** Le note che valgono in ogni progetto. */
const isGlobal = (note: Note) => note.kind === 'utente' || note.type === 'user' || note.type === 'feedback'

/** Le note che possono entrare nel contesto del progetto corrente. */
export const inScope = (note: Note, project: string) => note.project.toLowerCase() === project.toLowerCase() || isGlobal(note)

export function score(note: Note, query: ReadonlySet<string>): number {
  return headScore(note, query) + bodyScore(note, query)
}

/** I punti dati da titolo e descrizione: 3 per parola. */
function headScore(note: Note, query: ReadonlySet<string>): number {
  let total = 0
  for (const word of query) if (note.head.has(word)) total += 3
  return total
}

/** I punti dati dal solo corpo: 1 per parola che non è già in titolo o descrizione. */
function bodyScore(note: Note, query: ReadonlySet<string>): number {
  let total = 0
  for (const word of query) if (!note.head.has(word) && note.words.has(word)) total += 1
  return total
}

/** Minuscolo, solo lettere e cifre separate da uno spazio, con uno spazio ai bordi: per cercare un nome intero. */
const piano = (text: string) => ` ${text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ')} `

/**
 * La nota è nominata nel testo: c'è il suo titolo intero o il nome del file (con i trattini come spazi). Serve un nome di
 * almeno due parole: una parola sola ("sandbox", il nome del progetto) comparirebbe spesso e lascerebbe fuori le altre note.
 */
function nominata(note: Note, testo: string): boolean {
  const file = note.path.split('/').pop()?.replace(/\.md$/i, '') ?? ''
  return [note.title, file].some(nome => {
    const cercato = piano(nome)
    return cercato.trim().split(' ').length >= 2 && testo.includes(cercato)
  })
}

function render(note: Note): string {
  const excerpt = note.body.replace(/\s+/g, ' ').trim()
  const cut = excerpt.length > MAX_EXCERPT ? `${excerpt.slice(0, MAX_EXCERPT).replace(/\s\S*$/, '')}…` : excerpt
  const about = note.description !== '' ? `: ${note.description}` : ''
  return `- ${note.title} [${note.type}, ${note.project}]${about}\n  ${cut}\n  (${note.path})`
}

export interface Pick {
  text: string
  paths: string[]
}

/**
 * Le note più pertinenti al testo, al massimo `MAX_NOTES` ed entro il tetto di caratteri. Un percorso preciso:
 * - se il testo **nomina** delle note (titolo o nome del file), entrano solo quelle, anche di altri progetti, anche idee;
 * - altrimenti entrano le note del progetto e quelle dell'utente con almeno una parola in comune con titolo o descrizione,
 *   i feedback di altri progetti con almeno due; le idee e le note ritirate (`status` superseded, stale, scartata...) restano fuori finché non le nomini.
 * `skip` sono i percorsi già dati in questa conversazione; `pocoUsate` le note date spesso e aperte quasi mai (vedi
 * `uso-note.ts`): come i feedback di altri progetti, entrano solo con due parole in comune con titolo o descrizione.
 */
export function relevant(
  notes: readonly Note[],
  project: string,
  text: string,
  skip: ReadonlySet<string> = new Set(),
  pocoUsate: ReadonlySet<string> = new Set(),
): Pick | undefined {
  const query = words(text)
  if (query.size === 0) return undefined
  const testo = piano(text)
  const libere = notes.filter(note => !skip.has(note.path))
  const nominate = libere.filter(note => nominata(note, testo))
  const ranked =
    nominate.length > 0
      ? nominate.map(note => ({ note, points: score(note, query) }))
      : libere
          .filter(note => inScope(note, project) && note.type !== 'idea' && !RITIRATE.has(note.status))
          .map(note => {
            const head = headScore(note, query)
            const altrove = note.project.toLowerCase() !== project.toLowerCase() && note.kind !== 'utente' && note.type !== 'user'
            return { note, head, points: head + bodyScore(note, query), minimo: altrove || pocoUsate.has(note.path) ? MIN_HEAD_ALTROVE : MIN_HEAD }
          })
          .filter(entry => entry.head >= entry.minimo)
  ranked.sort((a, b) => b.points - a.points || a.note.path.localeCompare(b.note.path))

  const header = 'Autostrada: note pertinenti dal cervello (apri il file per il testo intero).'
  const lines: string[] = []
  const paths: string[] = []
  let size = header.length
  for (const { note } of ranked) {
    if (lines.length === MAX_NOTES) break
    const line = render(note)
    if (size + line.length + 1 > MAX_BLOCK_CHARS) continue
    lines.push(line)
    paths.push(note.path)
    size += line.length + 1
  }
  return lines.length === 0 ? undefined : { text: [header, ...lines].join('\n'), paths }
}
