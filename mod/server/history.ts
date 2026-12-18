// La cronologia delle chat di Claude Code, in sola lettura: i file `~/.claude/projects/<cartella>/<sessione>.jsonl`.
// Dal file passano al sito solo il testo dei messaggi (tuo e di Claude), i nomi degli strumenti usati e pochi dati
// della sessione; niente richieste all'API, account, risultati degli strumenti o righe interne.
import fs from 'node:fs/promises'
import path from 'node:path'

import { HttpError } from './brain-files.ts'

/** Una cartella di progetto e un id di sessione sono nomi semplici: niente `..`, niente separatori. */
const NAME = /^[\w.-]{1,200}$/
/** Oltre questa dimensione un file di sessione non si legge. */
export const MAX_FILE = 64 * 1024 * 1024
export const MAX_SESSIONS = 300
export const MAX_MESSAGES = 600
export const MAX_TEXT = 8000
const DAYS = 30

interface Block {
  type?: string
  text?: unknown
  name?: unknown
}
/** Una riga del file di sessione, letta da JSON: solo i campi che servono, tutti da controllare. */
export interface Row {
  type?: string
  isSidechain?: boolean
  isMeta?: boolean
  timestamp?: string
  cwd?: unknown
  aiTitle?: unknown
  message?: { content?: unknown; model?: unknown }
}
export interface SessionSummary {
  project: string
  id: string
  title: string
  folder: string
  model: string
  startedMs: number
  updatedMs: number
  prompts: number[]
}
export interface HistoryMessage {
  role: 'tu' | 'claude'
  t: number
  text: string
  tools: string[]
  model: string
}

/** Riassunti già calcolati, per file: si rifanno solo quando cambiano dimensione o data. */
const summaries = new Map<string, { size: number; mtimeMs: number; value: SessionSummary | undefined }>()

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content
          .filter((block: Block) => block?.type === 'text' && typeof block.text === 'string')
          .map((block: Block) => String(block.text))
          .join('\n')
      : ''

/** Un messaggio scritto da te: non un risultato di strumento, non una riga di sistema o un comando interno. */
export function promptText(row: Row): string | undefined {
  if (row.type !== 'user' || row.isSidechain || row.isMeta) return undefined
  const text = textOf(row.message?.content).trim()
  if (text === '' || text.startsWith('<command-') || text.startsWith('<local-command') || text.startsWith('<system-reminder>')) return undefined
  if (text.startsWith('This session is being continued from a previous conversation')) return undefined
  return text
}

const day = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * Le righe che possono servire, già lette come JSON. Le altre si scartano guardando il testo, senza leggerle:
 * in un file di sessione quasi tutto il peso sono richieste all'API e risultati degli strumenti.
 */
function* rows(text: string, { assistant = true } = {}): Generator<Row> {
  for (const line of text.split('\n')) {
    if (line === '' || line.startsWith('{"type":"api-request') || line.startsWith('{"type":"data-flow')) continue
    const isTitle = line.startsWith('{"type":"ai-title"')
    const isUser = !isTitle && line.includes('"type":"user"') && !line.includes('"tool_result"')
    const isAssistant = assistant && !isTitle && !isUser && line.includes('"type":"assistant"')
    if (!isTitle && !isUser && !isAssistant) continue
    if (line.includes('"isSidechain":true')) continue
    try {
      yield JSON.parse(line)
    } catch {
      // Una riga a metà (la sessione sta scrivendo) si salta.
    }
  }
}

async function summary(file: string, project: string, id: string): Promise<SessionSummary | undefined> {
  const stat = await fs.stat(file).catch(() => undefined)
  if (!stat?.isFile() || stat.size > MAX_FILE) return undefined
  const cached = summaries.get(file)
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached.value
  const text = await fs.readFile(file, 'utf8').catch(() => '')
  let title = ''
  let first = ''
  let cwd = ''
  let started = 0
  const prompts: number[] = []
  for (const row of rows(text, { assistant: false })) {
    if (row.type === 'ai-title' && typeof row.aiTitle === 'string') title = row.aiTitle
    if (!cwd && typeof row.cwd === 'string') cwd = row.cwd
    const prompt = promptText(row)
    if (prompt !== undefined) {
      const t = Date.parse(row.timestamp ?? '') || stat.mtimeMs
      if (!first) first = prompt
      if (!started) started = t
      prompts.push(t)
    }
  }
  // Il modello: quello dell'ultima risposta, cercata dalla fine senza leggere tutte le altre.
  let model = ''
  const at = text.lastIndexOf('"type":"assistant"')
  if (at >= 0) {
    const start = text.lastIndexOf('\n', at) + 1
    const end = text.indexOf('\n', at)
    try {
      const row: Row = JSON.parse(text.slice(start, end === -1 ? undefined : end))
      if (typeof row.message?.model === 'string') model = row.message.model
    } catch {
      // Una riga a metà: senza modello.
    }
  }
  const value: SessionSummary | undefined =
    prompts.length === 0
      ? undefined
      : {
          project,
          id,
          // I tag del testo incollato (`<pasted_content …>`) non dicono niente: si toglie il segno, resta il testo.
          // Si guarda solo l'inizio: la regex dei tag su megabyte di `<a ` senza `>` costerebbe il quadrato.
          title: (title || first).slice(0, 2000).replace(/<\/?[\w-]+(?:\s[^>]*)?>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140),
          folder: cwd ? path.basename(cwd) : project,
          model,
          startedMs: started,
          updatedMs: stat.mtimeMs,
          prompts,
        }
  summaries.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, value })
  return value
}

/** Le sessioni più recenti di tutti i progetti, e quante richieste hai fatto ogni giorno negli ultimi 30 giorni. */
export async function listHistory(claudeDir: string, now = Date.now()) {
  const root = path.join(claudeDir, 'projects')
  const files: { full: string; project: string; id: string; mtimeMs: number }[] = []
  for (const dir of await fs.readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!dir.isDirectory() || !NAME.test(dir.name)) continue
    for (const entry of await fs.readdir(path.join(root, dir.name), { withFileTypes: true }).catch(() => [])) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const id = entry.name.slice(0, -'.jsonl'.length)
      if (!NAME.test(id)) continue
      const full = path.join(root, dir.name, entry.name)
      const stat = await fs.stat(full).catch(() => undefined)
      if (stat) files.push({ full, project: dir.name, id, mtimeMs: stat.mtimeMs })
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const sessions: SessionSummary[] = []
  for (const f of files.slice(0, MAX_SESSIONS)) {
    const s = await summary(f.full, f.project, f.id)
    if (s) sessions.push(s)
  }
  const counts = new Map<string, number>()
  for (let i = DAYS - 1; i >= 0; i--) counts.set(day(now - i * 86_400_000), 0)
  for (const s of sessions) for (const t of s.prompts) if (counts.has(day(t))) counts.set(day(t), (counts.get(day(t)) ?? 0) + 1)
  return {
    sessions: sessions.map(({ prompts, ...rest }) => ({ ...rest, prompts: prompts.length })),
    days: [...counts].map(([d, prompts]) => ({ day: d, prompts })),
  }
}

/** I messaggi di una sessione: i tuoi e le risposte di Claude, con gli strumenti che ha usato. */
export async function readHistory(claudeDir: string, project: unknown, id: unknown) {
  if (typeof project !== 'string' || typeof id !== 'string' || !NAME.test(project) || !NAME.test(id) || project.startsWith('.') || id.startsWith('.')) {
    throw new HttpError(400, 'sessione non valida')
  }
  const file = path.join(claudeDir, 'projects', project, `${id}.jsonl`)
  const stat = await fs.stat(file).catch(() => undefined)
  if (!stat?.isFile() || stat.size > MAX_FILE) throw new HttpError(404, 'sessione non trovata')
  const messages: HistoryMessage[] = []
  for (const row of rows(await fs.readFile(file, 'utf8'))) {
    const t = Date.parse(row.timestamp ?? '') || 0
    const prompt = promptText(row)
    if (prompt !== undefined) {
      messages.push({ role: 'tu', t, text: prompt.slice(0, MAX_TEXT), tools: [], model: '' })
      continue
    }
    const content = row.message?.content
    if (row.type !== 'assistant' || row.isSidechain || !Array.isArray(content)) continue
    const text = textOf(content).trim()
    const tools = content.filter((b: Block) => b?.type === 'tool_use' && typeof b.name === 'string').map((b: Block) => String(b.name).slice(0, 80))
    const last = messages.at(-1)
    // Le risposte di Claude arrivano a pezzi (testo, uno strumento, altro testo): si uniscono in un messaggio.
    if (last?.role === 'claude') {
      if (text) last.text = `${last.text}${last.text ? '\n\n' : ''}${text}`.slice(0, MAX_TEXT)
      last.tools.push(...tools)
    } else if (text || tools.length > 0) {
      messages.push({ role: 'claude', t, text: text.slice(0, MAX_TEXT), tools, model: typeof row.message?.model === 'string' ? row.message.model : '' })
    }
  }
  for (const m of messages) m.tools = [...new Set(m.tools)].slice(0, 30)
  return { project, id, messages: messages.slice(-MAX_MESSAGES), total: messages.length }
}
