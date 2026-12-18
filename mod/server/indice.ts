// L'indice del cervello: ricerca, collegamenti e controlli. I file Markdown restano la fonte di verità;
// l'indice (`<cervello>/.indice/indice.db`) si può cancellare, si ricostruisce da solo.
import fs from 'node:fs/promises'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import path from 'node:path'

import { creaRisolutore, type NodoNota } from '../hooks/grafo.ts'
import { words } from '../hooks/notes.ts'
import { parseFrontmatter, readRegular, resolveInBrain, scanBrain, type NoteInfo } from './brain-files.ts'

const SCHEMA_VERSION = 1
const STALE_DAYS = 180
const MAX_HITS = 30
const MAX_QUERY = 200
/** Due note con titolo e descrizione che condividono almeno questa parte delle parole sono probabilmente la stessa cosa. */
const SOGLIA_DOPPIONE = 0.6
/** Un titolo più corto si trova per caso in troppi testi per dire che manca un collegamento. */
const MIN_TITOLO_CITATO = 8
/** Oltre questo numero di note i confronti a coppie costano troppo: doppioni e collegamenti mancanti non si cercano. */
const MAX_NOTE_CONFRONTO = 1500

export interface SearchHit {
  path: string
  title: string
  project: string
  kind: string
  snippet: string
}
export interface Backlink {
  path: string
  title: string
}
export type LintKind = 'orfana' | 'collegamento-rotto' | 'senza-descrizione' | 'vecchia' | 'doppione' | 'collegamento-mancante'
export interface LintIssue {
  kind: LintKind
  path: string
  title: string
  detail: string
}
export interface Indice {
  search(query: string): Promise<SearchHit[]>
  backlinks(rel: string): Promise<Backlink[]>
  lint(): Promise<LintIssue[]>
  /** Segna che qualcosa è cambiato: la prossima richiesta rilegge le note modificate. */
  touch(): void
  close(): void
}

/** Ogni parola tra virgolette, l'ultima come prefisso: niente operatori FTS dalla riga di ricerca. */
function ftsQuery(query: string): string {
  const words = query.slice(0, MAX_QUERY).match(/[\p{L}\p{N}_]+/gu) ?? []
  return words.map((w, i) => (i === words.length - 1 ? `"${w}"*` : `"${w}"`)).join(' ')
}

/** Le parole di un testo, minuscole, solo lettere e cifre: per cercare un titolo intero in un testo. */
const parole = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/** Quante parole hanno in comune due insiemi, sul totale delle parole di entrambi. */
function somiglianza(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let comuni = 0
  for (const parola of a) if (b.has(parola)) comuni++
  return comuni / (a.size + b.size - comuni)
}

/** L'indice sta dove scrivono anche gli agenti: un collegamento al posto della cartella o dei file di SQLite farebbe modificare un altro database. Si toglie il collegamento (non quello a cui punta): l'indice si ricostruisce. */
async function ripulisciIndice(dir: string): Promise<void> {
  const speciale = async (percorso: string, tipo: 'cartella' | 'file') => {
    const info = await fs.lstat(percorso).catch(() => undefined)
    if (info !== undefined && !(tipo === 'cartella' ? info.isDirectory() : info.isFile())) await fs.rm(percorso, { force: true })
  }
  await speciale(dir, 'cartella')
  await fs.mkdir(dir, { recursive: true })
  for (const name of ['indice.db', 'indice.db-wal', 'indice.db-shm', 'indice.db-journal']) await speciale(path.join(dir, name), 'file')
}

export async function openIndice(brain: string): Promise<Indice> {
  const dir = path.join(brain, '.indice')
  await ripulisciIndice(dir)
  const db = new DatabaseSync(path.join(dir, 'indice.db'))
  db.exec('PRAGMA journal_mode = WAL')
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
  if (version !== SCHEMA_VERSION) {
    db.exec('DROP TABLE IF EXISTS notes; DROP TABLE IF EXISTS links; DROP TABLE IF EXISTS notes_fts')
    db.exec(`
      CREATE TABLE notes (path TEXT PRIMARY KEY, mtime_ms REAL NOT NULL, size INTEGER NOT NULL, project TEXT NOT NULL,
        kind TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL, updated TEXT NOT NULL);
      CREATE TABLE links (from_path TEXT NOT NULL, target TEXT NOT NULL, resolved TEXT);
      CREATE INDEX links_from ON links(from_path);
      CREATE INDEX links_resolved ON links(resolved);
    `)
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
  }
  // FTS5 non c'è in ogni build di SQLite: senza, la ricerca ripiega su LIKE.
  let hasFts = true
  try {
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(path UNINDEXED, title, description, body, tokenize = 'unicode61 remove_diacritics 2')`)
  } catch {
    hasFts = false
    db.exec('CREATE TABLE IF NOT EXISTS notes_fts (path TEXT, title TEXT, description TEXT, body TEXT)')
  }

  let dirty = true
  let running: Promise<void> | undefined

  const sync = async (): Promise<void> => {
    dirty = false
    const scan = await scanBrain(brain)
    const found: NoteInfo[] = [...scan.projects.flatMap(p => p.notes), ...scan.utente]
    const known = new Map<string, { mtime_ms: number; size: number }>()
    for (const row of db.prepare('SELECT path, mtime_ms, size FROM notes').all()) {
      known.set(String(row.path), { mtime_ms: Number(row.mtime_ms), size: Number(row.size) })
    }
    const here = new Set(found.map(n => n.path))
    const changed: { note: NoteInfo; text: string }[] = []
    for (const note of found) {
      const old = known.get(note.path)
      if (old && old.mtime_ms === note.mtimeMs && old.size === note.size) continue
      const text = await resolveInBrain(brain, note.path).then(full => readRegular(full)).then(r => r.text, () => undefined)
      if (text !== undefined) changed.push({ note, text })
    }
    const deleteNote = db.prepare('DELETE FROM notes WHERE path = ?')
    const deleteLinks = db.prepare('DELETE FROM links WHERE from_path = ?')
    const deleteFts = db.prepare('DELETE FROM notes_fts WHERE path = ?')
    const insertNote = db.prepare('INSERT OR REPLACE INTO notes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    const insertLink = db.prepare('INSERT INTO links (from_path, target) VALUES (?, ?)')
    const insertFts = db.prepare('INSERT INTO notes_fts (path, title, description, body) VALUES (?, ?, ?, ?)')
    db.exec('BEGIN')
    try {
      for (const gone of known.keys()) {
        if (here.has(gone)) continue
        for (const stmt of [deleteNote, deleteLinks, deleteFts]) stmt.run(gone)
      }
      for (const { note, text } of changed) {
        const { fields, body } = parseFrontmatter(text)
        for (const stmt of [deleteLinks, deleteFts]) stmt.run(note.path)
        insertNote.run(note.path, note.mtimeMs, note.size, note.project, note.kind, note.title, note.description, fields.status || 'active', fields.updated ?? '')
        for (const target of new Set(note.links)) insertLink.run(note.path, target)
        insertFts.run(note.path, note.title, note.description, body)
      }
      // I collegamenti si risolvono sempre: una nota nuova può dare un destinatario a un collegamento vecchio.
      // Come in Obsidian: per percorso, per nome del file o per titolo (vedi `creaRisolutore`); la scheda di un progetto e la sua MEMORY.md si possono citare.
      const nodi: NodoNota[] = db.prepare('SELECT path, title FROM notes').all().map(row => ({ id: String(row.path), title: String(row.title) }))
      for (const id of scan.destinazioni) nodi.push({ id, title: '' })
      const risolvi = creaRisolutore(nodi)
      const setResolved = db.prepare('UPDATE links SET resolved = ? WHERE from_path = ? AND target = ?')
      for (const row of db.prepare('SELECT from_path, target FROM links').all()) {
        const from = String(row.from_path)
        setResolved.run(risolvi(String(row.target), from) ?? null, from, String(row.target))
      }
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      dirty = true
      throw err
    }
  }

  /** Una sola rilettura alla volta: chi arriva mentre si legge aspetta la stessa. */
  const ready = async (): Promise<void> => {
    while (dirty || running) {
      running ??= sync().finally(() => {
        running = undefined
      })
      await running
    }
  }

  const noteRow = (rel: string) => db.prepare('SELECT title FROM notes WHERE path = ?').get(rel)

  return {
    async search(query) {
      await ready()
      const match = ftsQuery(query)
      if (match === '') return []
      let rows: Record<string, unknown>[]
      if (hasFts) {
        rows = db
          .prepare(
            `SELECT n.path, n.title, n.project, n.kind, snippet(notes_fts, 3, '[', ']', '…', 12) AS snippet
             FROM notes_fts JOIN notes n ON n.path = notes_fts.path WHERE notes_fts MATCH ? ORDER BY rank LIMIT ?`,
          )
          .all(match, MAX_HITS)
      } else {
        const like = `%${query.slice(0, MAX_QUERY).replace(/[\\%_]/g, '\\$&')}%`
        rows = db
          .prepare(
            `SELECT n.path, n.title, n.project, n.kind, substr(f.body, 1, 120) AS snippet FROM notes_fts f JOIN notes n ON n.path = f.path
             WHERE f.title LIKE ?1 ESCAPE '\\' OR f.description LIKE ?1 ESCAPE '\\' OR f.body LIKE ?1 ESCAPE '\\' LIMIT ?2`,
          )
          .all(like, MAX_HITS)
      }
      return rows.map(r => ({ path: String(r.path), title: String(r.title), project: String(r.project), kind: String(r.kind), snippet: String(r.snippet).replace(/\s+/g, ' ').trim() }))
    },

    async backlinks(rel) {
      await ready()
      const args: SQLInputValue[] = [rel]
      return db
        .prepare('SELECT DISTINCT n.path, n.title FROM links l JOIN notes n ON n.path = l.from_path WHERE l.resolved = ? AND l.from_path != l.resolved ORDER BY n.title')
        .all(...args)
        .map(r => ({ path: String(r.path), title: String(r.title) }))
    },

    async lint() {
      await ready()
      const issues: LintIssue[] = []
      const issue = (kind: LintKind, rel: string, title: string, detail: string) => issues.push({ kind, path: rel, title, detail })
      // Le copie della memoria e i piani sono archivio: si controllano solo le note scritte a mano.
      const own = db.prepare("SELECT path, title, description, updated, status FROM notes WHERE kind IN ('note', 'utente') ORDER BY path").all()
      const linked = new Set(
        db
          .prepare('SELECT from_path AS p FROM links UNION SELECT resolved FROM links WHERE resolved IS NOT NULL AND resolved != from_path')
          .all()
          .map(r => String(r.p)),
      )
      const limit = Date.now() - STALE_DAYS * 86_400_000
      for (const row of own) {
        const rel = String(row.path)
        const title = String(row.title)
        if (!linked.has(rel)) issue('orfana', rel, title, 'nessun collegamento in entrata o in uscita')
        if (String(row.description) === '') issue('senza-descrizione', rel, title, 'manca la description nel frontmatter')
        const updated = Date.parse(String(row.updated))
        if (String(row.status) === 'active' && Number.isFinite(updated) && updated < limit) issue('vecchia', rel, title, `aggiornata il ${String(row.updated)}`)
      }
      const brokenSql = "SELECT DISTINCT l.from_path, l.target FROM links l JOIN notes n ON n.path = l.from_path WHERE l.resolved IS NULL AND n.kind IN ('note', 'utente')"
      for (const row of db.prepare(brokenSql).all()) {
        const rel = String(row.from_path)
        const title = noteRow(rel)?.title
        if (title !== undefined) issue('collegamento-rotto', rel, String(title), `[[${String(row.target)}]] non esiste`)
      }
      if (own.length <= MAX_NOTE_CONFRONTO) {
        const note = own.map(row => ({ rel: String(row.path), title: String(row.title), parole: words(`${String(row.title)} ${String(row.description)}`) }))
        // Doppioni: si segnala la seconda, con il nome della prima, così si sa con quale unirla.
        for (let i = 0; i < note.length; i++) {
          const a = note[i]!
          if (a.parole.size < 2) continue
          for (let j = i + 1; j < note.length; j++) {
            const b = note[j]!
            if (b.parole.size >= 2 && somiglianza(a.parole, b.parole) >= SOGLIA_DOPPIONE) issue('doppione', b.rel, b.title, `molto simile a «${a.title}» (${a.rel}): uniscile o collegale`)
          }
        }
        // Collegamenti mancanti: il testo nomina il titolo di un'altra nota ma non la collega.
        const collegati = new Set(
          db
            .prepare('SELECT from_path, resolved FROM links WHERE resolved IS NOT NULL')
            .all()
            .map(r => `${String(r.from_path)}\n${String(r.resolved)}`),
        )
        // I titoli si cercano per prima parola e ogni testo si legge una volta sola: niente confronto di ogni nota con ogni titolo.
        const citabili = note.filter(n => n.title.length >= MIN_TITOLO_CITATO).map(n => ({ ...n, nome: parole(n.title) })).filter(n => n.nome.length > 0)
        const perPrimaParola = new Map<string, number[]>()
        citabili.forEach((c, indice) => perPrimaParola.set(c.nome[0]!, [...(perPrimaParola.get(c.nome[0]!) ?? []), indice]))
        const corpo = db.prepare('SELECT body FROM notes_fts WHERE path = ?')
        for (const n of note) {
          const testo = parole(String(corpo.get(n.rel)?.body ?? ''))
          const nominate = new Set<number>()
          testo.forEach((parola, i) => {
            for (const indice of perPrimaParola.get(parola) ?? []) if (citabili[indice]!.nome.every((p, k) => testo[i + k] === p)) nominate.add(indice)
          })
          for (const indice of [...nominate].sort((a, b) => a - b)) {
            const c = citabili[indice]!
            if (c.rel !== n.rel && !collegati.has(`${n.rel}\n${c.rel}`)) issue('collegamento-mancante', n.rel, n.title, `nomina «${c.title}» senza collegarla: [[${c.rel.split('/').pop()?.replace(/\.md$/i, '')}]]`)
          }
        }
      }
      return issues
    },

    touch() {
      dirty = true
    },

    close() {
      db.close()
    },
  }
}
