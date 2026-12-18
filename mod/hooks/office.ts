// L'ufficio: gli eventi degli agenti che la mod manda al sito. Solo etichette brevi e redatte, mai contenuti di file.
import { base } from './paths'
import { redact } from './redact'

export type OfficeEvent =
  | { kind: 'spawn'; t: number; agent: string; parent: string; type: string; model: string; effort: string; label: string }
  | { kind: 'report'; t: number; agent: string; type: string; status: string; text: string }
  | { kind: 'tool'; t: number; agent: string; id: string; label: string }
  | { kind: 'tool-end'; t: number; agent: string; id: string; ok: boolean }
  /** `model`: il modello con cui gira il turno, se lo si sa (per il Claude principale, come lo mostra `/model`). */
  | { kind: 'turn'; t: number; agent: string; model?: string }
  | { kind: 'turn-end'; t: number; agent: string }

/** Il Claude principale: ha questa sigla al posto di un agentId. */
export const MAIN = 'main'
/** Quanti eventi la mod tiene per il sito che si apre dopo. */
export const BACKLOG = 400
const MAX_LABEL = 90
/** Il testo intero dei report si tiene solo per il revisore, il cui esito si legge nel sito. */
const REPORT_CHARS = { revisore: 6000, other: 300 }

const cut = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

const field = (input: Record<string, unknown>, key: string) => (typeof input[key] === 'string' ? (input[key] as string) : '')

/** Cosa fa una chiamata, in poche parole: lo strumento e il suo bersaglio. */
export function describeTool(tool: string, input: Record<string, unknown>): string {
  const file = field(input, 'file_path') || field(input, 'notebook_path') || field(input, 'path')
  let target = ''
  if (tool === 'Bash' || tool === 'PowerShell') target = field(input, 'command')
  else if (tool === 'Grep' || tool === 'Glob') target = field(input, 'pattern')
  else if (tool === 'Agent' || tool === 'Task') target = field(input, 'description')
  else if (tool === 'WebFetch') target = hostOf(field(input, 'url'))
  else if (tool === 'WebSearch') target = field(input, 'query')
  else if (file !== '') target = base(file)
  return cut(redact(target === '' ? tool : `${tool} ${target}`), MAX_LABEL)
}

function hostOf(url: string) {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

/** L'incarico di un subagent, come lo descrive Claude lanciandolo. */
export const taskLabel = (description: string) => cut(redact(description), MAX_LABEL)

export function reportText(type: string, text: string) {
  return cut(redact(text), type === 'revisore' ? REPORT_CHARS.revisore : REPORT_CHARS.other)
}

// ---------- Modello del revisore ----------

/** La chiave dello store in cui la versione 0.1 teneva la scelta fatta nel sito: oggi si migra nel frontmatter. */
export const OLD_REVIEWER_KEY = 'revisore'

const RANK = ['haiku', 'sonnet', 'opus', 'fable']
const rank = (model: string) => RANK.findIndex(name => model.toLowerCase().includes(name))

/** Il più forte dei due modelli; uno sconosciuto (per esempio "inherit") non vince mai su uno noto. */
export function stronger(a: string | undefined, b: string | undefined) {
  if (a === undefined) return b
  if (b === undefined) return a
  return rank(b) > rank(a) ? b : a
}

/**
 * Il modello con cui parte il revisore: il frontmatter (`floor`) è il minimo. Senza richiesta di Claude
 * decide il frontmatter; una richiesta più debole non lo declassa, una più forte vince.
 */
export function reviewerModel(asked: string | undefined, floor: string | undefined): string | undefined {
  return asked === undefined ? undefined : stronger(asked, floor)
}
