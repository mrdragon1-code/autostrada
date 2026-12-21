// L'indice leggero delle sessioni di Claude Code: per ognuna l'id, la cartella, le date, un titolo oscurato e quali note del cervello
// e quali file del progetto ha letto o scritto. Serve a collegare le note alle sessioni in cui sono nate o sono servite.
// Dai file `~/.claude/projects/<cartella>/<sessione>.jsonl` non esce testo di chat, né input o risultati degli strumenti: solo percorsi e date.
// Si legge a blocchi e solo ciò che è stato aggiunto dall'ultima volta; le righe a metà o rotte si saltano. L'indice
// (`<cervello>/sistema/sessioni.json`, 600) è derivato: si può cancellare e si rifà. Una chat cancellata sparisce anche da lì.
import fs from 'node:fs/promises'
import path from 'node:path'

import { redact } from '../hooks/redact.ts'
import { readRegular, writeAtomic, type BrainScan } from './brain-files.ts'
import { promptText, type Row } from './history.ts'

/** Una cartella di progetto e un id di sessione sono nomi semplici: niente `..`, niente separatori. */
const NOME = /^[\w.-]{1,200}$/
/** La chiave di un file nell'indice: `<cartella>/<id>`. */
const NOME_FILE = /^[\w.-]{1,200}\/[\w.-]{1,200}$/
const VERSIONE = 1
const MAX_SESSIONI = 2000
/** Note o file ricordati per sessione. */
const MAX_VOCI = 40
const MAX_TITOLO = 140
/** Quanto si legge in un colpo: una riga più lunga di un blocco si salta. */
const BLOCCO = 8 * 1024 * 1024
/** Quanti byte nuovi si leggono in una chiamata: la prima volta (centinaia di MB) si arriva in più riprese, dalle sessioni più recenti. */
export const BUDGET = 96 * 1024 * 1024
const NOTA_NEL_CERVELLO = /^(?:progetti\/[^/]+\/(?:memoria|note|piani)\/[^/]+\.md|progetti\/[^/]+\/progetto\.md|utente\/[^/]+\.md)$/
const SCRIVONO = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

export interface SessioneIdx {
  id: string
  /** La cartella di Claude Code (lo slug del progetto). */
  slug: string
  /** L'ultimo pezzo della cartella di lavoro. */
  cartella: string
  titolo: string
  titoloIA: boolean
  inizioMs: number
  fineMs: number
  /** Percorsi delle note del cervello (relativi al cervello). */
  lette: string[]
  scritte: string[]
  /** File del progetto modificati, relativi alla cartella di lavoro. */
  file: string[]
}
interface FileLetto {
  size: number
  mtimeMs: number
  ino: number
  /** Il momento dell'ultima modifica dell'inode: non si può rimettere indietro, quindi tradisce un file riscritto con stessa dimensione, data e numero di inode. Manca nelle cache vecchie. */
  ctimeMs?: number
  /** Fino a dove si è letto: dopo l'ultima riga intera. */
  offset: number
  /** Vero se non resta niente da leggere (a parte una riga ancora a metà): falso se il budget è finito prima. */
  fine: boolean
}
/** Le due tabelle non hanno prototipo: un id come `constructor` o `__proto__` è un nome qualunque. */
interface Stato {
  versione: number
  file: Record<string, FileLetto>
  sessioni: Record<string, SessioneIdx>
}
export interface Indice {
  sessioni: SessioneIdx[]
  /** Falso se il budget è finito prima di leggere tutto: richiamando si prosegue. */
  completo: boolean
}

interface Blocco {
  type?: string
  name?: unknown
  input?: { file_path?: unknown; notebook_path?: unknown }
}
const vuoto = (): Stato => ({ versione: VERSIONE, file: Object.create(null), sessioni: Object.create(null) })
const nuova = (id: string, slug: string): SessioneIdx => ({ id, slug, cartella: '', titolo: '', titoloIA: false, inizioMs: 0, fineMs: 0, lette: [], scritte: [], file: [] })

/** Il percorso relativo a `base`, con la barra dritta; niente se sta fuori o non è assoluto. */
function relativoA(base: string, assoluto: string): string | undefined {
  if (base === '' || !path.isAbsolute(assoluto)) return undefined
  const rel = path.relative(base, assoluto)
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return undefined
  return rel.split(path.sep).join('/')
}

/** Del testo di una richiesta si guarda solo l'inizio: la regex dei tag, su un testo incollato da megabyte con tanti `<a ` senza `>`, costerebbe il quadrato. */
const MAX_LETTO_TITOLO = 2000
/** Le chiusure che `redact` cerca in una stringa tagliata a metà (una password tra virgolette, un indirizzo). */
const CHIUSURE = '"\'@'

/** Il titolo: i tag del testo incollato non dicono niente; si oscura prima di tagliare, con le chiusure che `redact` cerca. */
function titoloDi(testo: string): string {
  const pulito = testo.slice(0, MAX_LETTO_TITOLO).replace(/<\/?[\w-]+(?:\s[^>]*)?>/g, ' ').replace(/\s+/g, ' ').trim()
  const tagliato = testo.length > MAX_LETTO_TITOLO || pulito.length > 400
  const oscurato = redact(tagliato ? `${pulito.slice(0, 400)}${CHIUSURE}` : pulito)
  return (tagliato && oscurato.endsWith(CHIUSURE) ? oscurato.slice(0, -CHIUSURE.length) : oscurato).slice(0, MAX_TITOLO)
}

const aggiungi = (lista: string[], valore: string) => {
  if (lista.length < MAX_VOCI && !lista.includes(valore)) lista.push(valore)
}

/** Aggiorna la sessione con le righe di un blocco di file. Delle righe resta solo ciò che serve all'indice. */
function applica(testo: string, s: SessioneIdx, brain: string): void {
  for (const line of testo.split('\n')) {
    if (line === '' || line.includes('"isSidechain":true')) continue
    const titolo = line.startsWith('{"type":"ai-title"')
    const utente = !titolo && line.includes('"type":"user"') && !line.includes('"tool_result"')
    const assistente = !titolo && !utente && line.includes('"type":"assistant"') && line.includes('"tool_use"')
    if (!titolo && !utente && !assistente) continue
    let riga: Row
    try {
      riga = JSON.parse(line)
    } catch {
      continue
    }
    if (titolo) {
      if (typeof riga.aiTitle === 'string') {
        s.titolo = titoloDi(riga.aiTitle)
        s.titoloIA = true
      }
      continue
    }
    const t = Date.parse(riga.timestamp ?? '') || 0
    if (utente) {
      const prompt = promptText(riga)
      if (prompt === undefined) continue
      if (s.cartella === '' && typeof riga.cwd === 'string') s.cartella = path.basename(riga.cwd).slice(0, 100)
      if (s.inizioMs === 0 && t > 0) s.inizioMs = t
      if (!s.titoloIA && s.titolo === '') s.titolo = titoloDi(prompt)
      if (t > s.fineMs) s.fineMs = t
      continue
    }
    if (t > s.fineMs) s.fineMs = t
    const contenuto = riga.message?.content
    if (riga.type !== 'assistant' || !Array.isArray(contenuto)) continue
    const lavoro = typeof riga.cwd === 'string' ? riga.cwd : ''
    for (const blocco of contenuto as Blocco[]) {
      if (blocco?.type !== 'tool_use' || typeof blocco.name !== 'string') continue
      const dato = blocco.input?.file_path ?? blocco.input?.notebook_path
      if (typeof dato !== 'string' || dato.length > 1000) continue
      const scrive = SCRIVONO.has(blocco.name)
      if (!scrive && blocco.name !== 'Read') continue
      const nota = relativoA(brain, dato)
      if (nota !== undefined) {
        if (NOTA_NEL_CERVELLO.test(nota)) aggiungi(scrive ? s.scritte : s.lette, nota)
      } else if (scrive) {
        const file = relativoA(lavoro, dato)
        if (file !== undefined) aggiungi(s.file, redact(file).slice(0, 200))
      }
    }
  }
}

/** Legge da `da` a `fino` a blocchi fermandosi all'ultima riga intera; dà dove è arrivato, quanto ha letto e se non resta altro da leggere. */
async function leggiFile(full: string, da: number, fino: number, budget: number, usa: (testo: string) => void): Promise<{ offset: number; letti: number; fine: boolean }> {
  const fh = await fs.open(full, 'r')
  try {
    let offset = da
    let letti = 0
    while (offset < fino) {
      if (letti >= budget) return { offset, letti, fine: false }
      const dimensione = Math.min(BLOCCO, fino - offset)
      const buf = Buffer.allocUnsafe(dimensione)
      const { bytesRead } = await fh.read(buf, 0, dimensione, offset)
      // Il file è diventato più corto mentre lo si leggeva: si riprova alla chiamata dopo.
      if (bytesRead === 0) return { offset, letti, fine: false }
      const parte = buf.subarray(0, bytesRead)
      const ultimo = parte.lastIndexOf(10)
      // Senza a-capo: o la riga non è finita (la sessione sta scrivendo: si riprende quando cresce) o è più lunga di un blocco (si salta).
      if (ultimo < 0 && offset + bytesRead >= fino) return { offset, letti, fine: true }
      const usati = ultimo >= 0 ? ultimo + 1 : bytesRead
      usa(parte.subarray(0, usati).toString('utf8'))
      offset += usati
      letti += usati
    }
    return { offset, letti, fine: true }
  } finally {
    await fh.close()
  }
}

/** L'indice su disco può essere stato toccato da altri: ogni voce si ricostruisce campo per campo, con i tipi giusti e i tetti. */
const MAX_INDICE = 64 * 1024 * 1024
const numero = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
const listaDi = (v: unknown, tetto: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length <= 300).slice(0, tetto) : [])
const oggetto = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

function sessioneDa(chiave: string, v: unknown): SessioneIdx | undefined {
  const s = oggetto(v)
  if (s.id !== chiave || !NOME.test(chiave) || typeof s.slug !== 'string' || !NOME.test(s.slug)) return undefined
  return {
    id: chiave,
    slug: s.slug,
    cartella: typeof s.cartella === 'string' ? s.cartella.slice(0, 100) : '',
    titolo: typeof s.titolo === 'string' ? s.titolo.slice(0, MAX_TITOLO) : '',
    titoloIA: s.titoloIA === true,
    inizioMs: numero(s.inizioMs),
    fineMs: numero(s.fineMs),
    lette: listaDi(s.lette, MAX_VOCI),
    scritte: listaDi(s.scritte, MAX_VOCI),
    file: listaDi(s.file, MAX_VOCI),
  }
}

async function caricaStato(file: string): Promise<Stato> {
  const stato = vuoto()
  try {
    // `readRegular` segue i collegamenti: un indice che non è un file vero non si legge.
    if (!(await fs.lstat(file)).isFile()) return stato
    const dato = oggetto(JSON.parse((await readRegular(file, MAX_INDICE)).text))
    if (dato.versione !== VERSIONE) return stato
    for (const [chiave, v] of Object.entries(oggetto(dato.sessioni))) {
      const s = sessioneDa(chiave, v)
      if (s !== undefined) stato.sessioni[chiave] = s
    }
    for (const [chiave, v] of Object.entries(oggetto(dato.file))) {
      const f = oggetto(v)
      const size = numero(f.size)
      const offset = Math.min(numero(f.offset), size)
      if (NOME_FILE.test(chiave)) stato.file[chiave] = { size, mtimeMs: numero(f.mtimeMs), ino: numero(f.ino), ...(typeof f.ctimeMs === 'number' ? { ctimeMs: f.ctimeMs } : {}), offset, fine: typeof f.fine === 'boolean' ? f.fine : offset >= size }
    }
  } catch {
    // Mancante, un collegamento, troppo grande o rotto: si rifà.
    return vuoto()
  }
  return stato
}

interface FileSessione {
  chiave: string
  full: string
  slug: string
  id: string
  size: number
  mtimeMs: number
  ino: number
  ctimeMs: number
}

/** I file di sessione veri (non collegamenti), dai più recenti. */
async function elencaFile(claudeDir: string): Promise<FileSessione[]> {
  const radice = path.join(claudeDir, 'projects')
  const out: FileSessione[] = []
  for (const dir of await fs.readdir(radice, { withFileTypes: true }).catch(() => [])) {
    if (!dir.isDirectory() || !NOME.test(dir.name) || dir.name.startsWith('.')) continue
    for (const voce of await fs.readdir(path.join(radice, dir.name), { withFileTypes: true }).catch(() => [])) {
      if (!voce.isFile() || !voce.name.endsWith('.jsonl')) continue
      const id = voce.name.slice(0, -'.jsonl'.length)
      if (!NOME.test(id) || id.startsWith('.')) continue
      const full = path.join(radice, dir.name, voce.name)
      const info = await fs.lstat(full).catch(() => undefined)
      if (info?.isFile()) out.push({ chiave: `${dir.name}/${id}`, full, slug: dir.name, id, size: info.size, mtimeMs: info.mtimeMs, ino: info.ino, ctimeMs: info.ctimeMs })
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs || a.chiave.localeCompare(b.chiave))
}

/**
 * Aggiorna l'indice con quello che c'è di nuovo nelle sessioni e lo dà, dalla più recente. Con `budget` si limita quanto si legge
 * (di default `BUDGET`); chi lo richiama prosegue da dove si era fermato.
 */
export async function indicizzaSessioni(claudeDir: string, brain: string, { budget = BUDGET }: { budget?: number } = {}): Promise<Indice> {
  const target = path.join(brain, 'sistema', 'sessioni.json')
  const stato = await caricaStato(target)
  const elenco = await elencaFile(claudeDir)
  const presenti = new Set(elenco.map(f => f.chiave))
  const ids = new Set(elenco.map(f => f.id))
  let cambiato = false
  // Una chat cancellata sparisce anche dall'indice.
  for (const chiave of Object.keys(stato.file)) {
    if (presenti.has(chiave)) continue
    delete stato.file[chiave]
    cambiato = true
  }
  for (const id of Object.keys(stato.sessioni)) {
    if (ids.has(id)) continue
    delete stato.sessioni[id]
    cambiato = true
  }

  let rimasto = budget
  let completo = true
  for (const f of elenco) {
    const prima = stato.file[f.chiave]
    if (prima !== undefined && prima.size === f.size && prima.mtimeMs === f.mtimeMs && prima.ino === f.ino && prima.fine && (prima.ctimeMs === undefined || prima.ctimeMs === f.ctimeMs)) continue
    if (rimasto <= 0) {
      completo = false
      continue
    }
    // Un file più corto di prima, o un altro file con lo stesso nome, è stato riscritto: si riparte da capo.
    const riparti = prima === undefined || f.size < prima.offset || prima.ino !== f.ino || (prima.size === f.size && prima.ctimeMs !== undefined && prima.ctimeMs !== f.ctimeMs)
    const sessione = riparti || stato.sessioni[f.id] === undefined ? nuova(f.id, f.slug) : stato.sessioni[f.id]!
    const letto = await leggiFile(f.full, riparti ? 0 : prima!.offset, f.size, rimasto, testo => applica(testo, sessione, brain)).catch(() => undefined)
    if (letto === undefined) continue
    rimasto -= letto.letti
    if (!letto.fine) completo = false
    if (sessione.fineMs === 0) sessione.fineMs = f.mtimeMs
    stato.sessioni[f.id] = sessione
    stato.file[f.chiave] = { size: f.size, mtimeMs: f.mtimeMs, ino: f.ino, ctimeMs: f.ctimeMs, offset: letto.offset, fine: letto.fine }
    cambiato = true
  }
  // Senza una richiesta tua non è una sessione di lavoro; oltre il tetto restano le più recenti.
  for (const [id, s] of Object.entries(stato.sessioni)) {
    if (s.inizioMs !== 0) continue
    delete stato.sessioni[id]
    cambiato = true
  }
  const tutte = Object.values(stato.sessioni).sort((a, b) => b.fineMs - a.fineMs || a.id.localeCompare(b.id))
  for (const s of tutte.slice(MAX_SESSIONI)) {
    delete stato.sessioni[s.id]
    cambiato = true
  }
  // Il cervello non si crea qui: se non c'è, l'indice resta in memoria.
  if (cambiato && (await fs.stat(path.join(brain, 'sistema')).then(i => i.isDirectory(), () => false))) {
    await writeAtomic(target, JSON.stringify(stato), 0o600).catch(() => undefined)
  }
  return { sessioni: tutte.slice(0, MAX_SESSIONI), completo }
}

/** Il nodo di una sessione nel grafo. */
export const nodoSessione = (id: string) => `sessione:${id}`

export interface ArcoSessione {
  da: string
  a: string
  tipo: 'sessione' | 'origine' | 'progetto'
  peso: number
  prova: string
}
const PESO_SCRITTA = 0.8
const PESO_LETTA = 0.5
const PESO_PROGETTO = 0.6

/** Gli archi tra sessioni e note: chi ha scritto o letto cosa, da quale sessione nasce una nota, a quale progetto appartiene la sessione. */
export function archiSessioni(sessioni: readonly SessioneIdx[], scan: BrainScan): ArcoSessione[] {
  const esistono = new Set([...scan.utente, ...scan.projects.flatMap(p => p.notes)].map(n => n.path))
  for (const d of scan.destinazioni) esistono.add(d)
  const perId = new Map(sessioni.map(s => [s.id, s]))
  const perSlug = new Map(scan.projects.filter(p => p.slug !== '').map(p => [p.slug.toLowerCase(), p.name]))
  const out: ArcoSessione[] = []
  for (const s of sessioni) {
    for (const rel of s.scritte) if (esistono.has(rel)) out.push({ da: nodoSessione(s.id), a: rel, tipo: 'sessione', peso: PESO_SCRITTA, prova: 'scritta' })
    for (const rel of s.lette) if (esistono.has(rel) && !s.scritte.includes(rel)) out.push({ da: nodoSessione(s.id), a: rel, tipo: 'sessione', peso: PESO_LETTA, prova: 'letta' })
    const progetto = perSlug.get(s.slug.toLowerCase())
    if (progetto !== undefined && esistono.has(`progetti/${progetto}/progetto.md`)) {
      out.push({ da: nodoSessione(s.id), a: `progetti/${progetto}/progetto.md`, tipo: 'progetto', peso: PESO_PROGETTO, prova: s.slug })
    }
  }
  for (const nota of [...scan.utente, ...scan.projects.flatMap(p => p.notes)]) {
    if (nota.origine !== '' && perId.has(nota.origine)) out.push({ da: nota.path, a: nodoSessione(nota.origine), tipo: 'origine', peso: 1, prova: 'originSessionId' })
  }
  return out
}

export interface SessioneDiNota {
  sessione: SessioneIdx
  come: 'origine' | 'scritta' | 'letta'
}

/** Le sessioni che riguardano una nota: quella da cui nasce, poi chi l'ha scritta, poi chi l'ha solo letta; a parità la più recente. */
export function sessioniDiNota(sessioni: readonly SessioneIdx[], rel: string, origine: string): SessioneDiNota[] {
  const ordine = { origine: 0, scritta: 1, letta: 2 }
  return sessioni
    .flatMap((sessione): SessioneDiNota[] => {
      const come = sessione.id === origine ? 'origine' : sessione.scritte.includes(rel) ? 'scritta' : sessione.lette.includes(rel) ? 'letta' : undefined
      return come === undefined ? [] : [{ sessione, come }]
    })
    .sort((a, b) => ordine[a.come] - ordine[b.come] || b.sessione.fineMs - a.sessione.fineMs || a.sessione.id.localeCompare(b.sessione.id))
}
