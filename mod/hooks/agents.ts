// I subagent dell'utente e del progetto (`.claude/agents/*.md`): il sito li mostra e ne cambia solo `model` ed `effort`.
// Il resto del file resta com'è, a-capo compresi. Il percorso lo decide la mod, mai il sito.
import type { EngineInterface } from 'claude-code'

import { parseFrontmatter } from './notes'
import { join } from './paths'

export type AgentScope = 'utente' | 'progetto'

export interface AgentDef {
  name: string
  /** Il nome del file senza `.md`: il sito lo rimanda per salvare, anche quando `name` nel frontmatter è diverso. */
  file: string
  scope: AgentScope
  description: string
  /** Com'è scritto nel file; '' quando manca (vale il modello predefinito dei subagent). */
  model: string
  /** Com'è scritto nel file; '' quando manca (vale quello della sessione). */
  effort: string
  tools: string
  color: string
}

export const AGENT_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const MODELS = ['inherit', 'haiku', 'sonnet', 'opus', 'fable'] as const
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
/** Un modello che si può scrivere: un alias noto o un id completo. */
const MODEL_VALUE = /^(?:inherit|haiku|sonnet|opus|fable|claude-[a-z0-9.-]{1,60})$/
const MAX_DESCRIPTION = 240

export interface AgentDirs {
  user: string
  project: string
}

export const agentDirs = (claudeDir: string, root: string): AgentDirs => ({ user: join(claudeDir, 'agents'), project: join(root, '.claude', 'agents') })
const dirOf = (dirs: AgentDirs, scope: AgentScope) => (scope === 'utente' ? dirs.user : dirs.project)

const cut = (text: string) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > MAX_DESCRIPTION ? `${flat.slice(0, MAX_DESCRIPTION - 1)}…` : flat
}

/** I subagent delle due cartelle: quelli del progetto prima, come li sceglie Claude. */
export async function listAgents($: EngineInterface, dirs: AgentDirs): Promise<AgentDef[]> {
  const found: AgentDef[] = []
  for (const scope of ['progetto', 'utente'] as const) {
    const dir = dirOf(dirs, scope)
    for (const entry of await $.fs.list(dir).catch(() => [])) {
      const file = entry.name.replace(/\.md$/, '')
      if (entry.kind !== 'file' || entry.isLink || !entry.name.endsWith('.md') || !AGENT_NAME.test(file)) continue
      const { fields } = parseFrontmatter(await $.fs.read(join(dir, entry.name)).catch(() => ''))
      found.push({
        name: fields.name || file,
        file,
        scope,
        description: cut(fields.description ?? ''),
        model: fields.model ?? '',
        effort: fields.effort ?? '',
        tools: fields.tools ?? '',
        color: fields.color ?? '',
      })
    }
  }
  return found
}

/**
 * Il testo con `key: value` nel frontmatter: la riga si sostituisce, si aggiunge in fondo al frontmatter,
 * o si toglie quando `value` è ''. Gli a-capo restano quelli del file. `undefined` se il file non ha frontmatter.
 */
export function setField(text: string, key: string, value: string): string | undefined {
  const match = /^---(\r?\n)([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!match) return undefined
  const eol = match[1] ?? '\n'
  const lines = (match[2] ?? '').split(/\r?\n/)
  const at = lines.findIndex(line => new RegExp(`^${key}[ \\t]*:`).test(line))
  if (value === '') {
    if (at >= 0) lines.splice(at, 1)
  } else if (at >= 0) lines[at] = `${key}: ${value}`
  else lines.push(`${key}: ${value}`)
  const head = `---${eol}${lines.join(eol)}${eol}---`
  return head + text.slice(match[0].replace(/(?:\r?\n)$/, '').length)
}

export interface AgentChange {
  scope: AgentScope
  name: string
  model: string
  effort: string
}

/** Controlla una richiesta del sito: nome, cartella, modello ed effort fra i valori ammessi ('' toglie la riga). */
export function parseChange(value: unknown): AgentChange | undefined {
  const v = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  const scope = v.scope === 'utente' || v.scope === 'progetto' ? v.scope : undefined
  const name = typeof v.name === 'string' && AGENT_NAME.test(v.name) ? v.name : undefined
  const model = typeof v.model === 'string' && (v.model === '' || MODEL_VALUE.test(v.model)) ? v.model : undefined
  const effort = typeof v.effort === 'string' && (v.effort === '' || (EFFORTS as readonly string[]).includes(v.effort)) ? v.effort : undefined
  if (scope === undefined || name === undefined || model === undefined || effort === undefined) return undefined
  return { scope, name, model, effort }
}

/**
 * Scrive modello ed effort nel file del subagent. Solo un file vero (non un link) già esistente, e solo se nessuno
 * l'ha cambiato fra la lettura e la scrittura: altrimenti non scrive e lo dice.
 */
export async function saveAgent($: EngineInterface, dirs: AgentDirs, change: AgentChange): Promise<{ ok: boolean; text: string }> {
  const path = join(dirOf(dirs, change.scope), `${change.name}.md`)
  const stat = await $.fs.stat(path).catch(() => undefined)
  if (!stat || stat.kind !== 'file' || stat.isLink || stat.version === undefined) return { ok: false, text: `Il subagent "${change.name}" non è un file che si può modificare.` }
  const text = await $.fs.read(path)
  const withModel = setField(text, 'model', change.model)
  const next = withModel === undefined ? undefined : setField(withModel, 'effort', change.effort)
  if (next === undefined) return { ok: false, text: `Il file di "${change.name}" non ha un frontmatter: non lo tocco.` }
  if (next === text) return { ok: true, text: `"${change.name}" era già così.` }
  const result = await $.fs.write(path, next, { ifVersion: stat.version })
  if (!result.isSet) return { ok: false, text: `Il file di "${change.name}" è cambiato nel frattempo: ricarica e riprova.` }
  const model = change.model === '' ? 'predefinito' : change.model
  const effort = change.effort === '' ? 'della sessione' : change.effort
  return { ok: true, text: `"${change.name}": modello ${model}, effort ${effort}. Vale per i prossimi lanci.` }
}
