// Le idee: note con `type: idea` nel frontmatter e i campi per valutarle. Il punteggio non si salva: lo calcola la pagina.
import { HttpError, createNote, isEditable, parseFrontmatter, readRegular, resolveInBrain, scanBrain, setFields, writeAtomic } from './brain-files.ts'

export const IDEA_STATES = ['grezza', 'valutazione', 'pronta', 'in-corso', 'in-pausa', 'fatta', 'scartata']
const CONFIDENCE = ['0.5', '0.8', '1']
const NAME = /^[\p{L}\p{N} _.-]{1,80}$/u
const MAX_LINE = 200
const MAX_DEPENDS = 10

export interface Idea {
  path: string
  title: string
  project: string
  stato: string
  problema: string
  valore: number
  sforzo: number
  rischio: number
  confidenza: number
  dipendeDa: string[]
  prossimoPasso: string
  rivista: string
}

const scale = (value: string | undefined, fallback: number) => {
  const n = Number(value)
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : fallback
}

const list = (value: string | undefined) =>
  (value ?? '')
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map(item => item.trim().replace(/^\[\[|\]\]$/g, ''))
    .filter(Boolean)

/** Tutte le idee del cervello, anche quelle con campi mancanti (valori di partenza neutri). */
export async function listIdeas(brain: string): Promise<Idea[]> {
  const scan = await scanBrain(brain)
  const ideas: Idea[] = []
  for (const note of [...scan.projects.flatMap(p => p.notes), ...scan.utente]) {
    if (note.type !== 'idea' || !isEditable(note.path)) continue
    const text = await resolveInBrain(brain, note.path).then(full => readRegular(full)).then(r => r.text, () => undefined)
    if (text === undefined) continue
    const { fields } = parseFrontmatter(text)
    const confidence = Number(fields.confidenza)
    ideas.push({
      path: note.path,
      title: note.title,
      project: note.project,
      stato: IDEA_STATES.includes(fields.stato ?? '') ? (fields.stato ?? 'grezza') : 'grezza',
      problema: fields.problema ?? note.description,
      valore: scale(fields.valore, 3),
      sforzo: scale(fields.sforzo, 3),
      rischio: scale(fields.rischio, 3),
      confidenza: CONFIDENCE.includes(String(confidence)) ? confidence : 0.5,
      dipendeDa: list(fields.dipende_da),
      prossimoPasso: fields.prossimo_passo ?? '',
      rivista: fields.rivista ?? '',
    })
  }
  return ideas
}

const line = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || value.length > MAX_LINE || /[\r\n\0]/.test(value)) throw new HttpError(400, `${label} non valido (una riga, al massimo ${MAX_LINE} caratteri)`)
  return JSON.stringify(value.trim())
}

const level = (value: unknown, label: string): string => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 5) throw new HttpError(400, `${label}: serve un numero da 1 a 5`)
  return String(value)
}

/** Controlla i campi ricevuti e li trasforma nelle righe del frontmatter. I campi assenti non cambiano. */
function toFields(patch: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  if (patch.stato !== undefined) {
    if (typeof patch.stato !== 'string' || !IDEA_STATES.includes(patch.stato)) throw new HttpError(400, 'stato non valido')
    out.stato = patch.stato
  }
  if (patch.problema !== undefined) out.problema = line(patch.problema, 'problema')
  if (patch.prossimoPasso !== undefined) out.prossimo_passo = line(patch.prossimoPasso, 'prossimo passo')
  for (const key of ['valore', 'sforzo', 'rischio'] as const) if (patch[key] !== undefined) out[key] = level(patch[key], key)
  if (patch.confidenza !== undefined) {
    if (typeof patch.confidenza !== 'number' || !CONFIDENCE.includes(String(patch.confidenza))) throw new HttpError(400, 'confidenza: 0.5, 0.8 o 1')
    out.confidenza = String(patch.confidenza)
  }
  if (patch.dipendeDa !== undefined) {
    const names = patch.dipendeDa
    if (!Array.isArray(names) || names.length > MAX_DEPENDS || !names.every(n => typeof n === 'string' && NAME.test(n))) {
      throw new HttpError(400, 'dipendenze non valide (nomi di note, senza virgole; al massimo 10)')
    }
    out.dipende_da = `[${names.map(n => n.trim()).join(', ')}]`
  }
  return out
}

const today = () => new Date().toISOString().slice(0, 10)

/** Cambia i campi di una idea. La data di revisione si aggiorna da sola a ogni modifica. */
export async function updateIdea(brain: string, rel: unknown, patch: Record<string, unknown>): Promise<void> {
  if (!isEditable(rel)) throw new HttpError(403, 'questa nota non si modifica dal sito')
  const values = toFields(patch)
  const full = await resolveInBrain(brain, rel)
  const { text } = await readRegular(full)
  if (parseFrontmatter(text).fields.type !== 'idea') throw new HttpError(400, 'non è una idea')
  await writeAtomic(full, setFields(text, { ...values, rivista: today() }))
}

/** Crea una idea nuova, in stato "grezza". */
export async function createIdea(brain: string, { project, title, problema }: { project: unknown; title: unknown; problema: unknown }): Promise<string> {
  const problem = typeof problema === 'string' ? problema : ''
  const checked = line(problem, 'problema')
  const rel = await createNote(brain, { project, title, description: problem })
  const full = await resolveInBrain(brain, rel)
  const { text } = await readRegular(full)
  await writeAtomic(full, setFields(text, { type: 'idea', stato: 'grezza', problema: checked, valore: '3', sforzo: '3', rischio: '3', confidenza: '0.5', rivista: today() }))
  return rel
}
