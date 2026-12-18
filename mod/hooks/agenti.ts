// Gli agenti di Claude Code (`~/.claude/agents`): come si leggono i file. Li usano il plugin di opencode e il sito.
import { existsSync, readdirSync, readFileSync } from 'node:fs'

import { parseFrontmatter } from './notes.ts'
import { join } from './paths.ts'

export const MODELLI = ['haiku', 'sonnet', 'opus', 'fable'] as const
export type Modello = (typeof MODELLI)[number]

export interface AgenteClaude {
  name: string
  description: string
  tools: string[] | undefined
  disallowedTools: string[] | undefined
  model: Modello
  /** Solo un livello valido: un valore strano nel file non arriva mai a opencode né a `--effort`. */
  effort: Effort | undefined
  maxTurns: number | undefined
  color: string | undefined
  body: string
}

export const NOME = /^[a-z0-9][a-z0-9_-]{0,63}$/
/** Gli agenti propri di opencode a cui dal sito si può dare un modello; senza una scelta usano quello della sessione. */
export const NATIVI_OPENCODE = ['build', 'plan', 'general', 'explore'] as const
export const isModello = (value: string | undefined): value is Modello => MODELLI.includes(value as Modello)

/** I livelli di effort di Claude Code (`--effort`, e `effort:` nel file di un agente). */
export const EFFORT_LIVELLI = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORT_LIVELLI)[number]
export const isEffort = (value: unknown): value is Effort => EFFORT_LIVELLI.includes(value as Effort)

/** Un campo di strumenti come `a, b`, `[a, b]` o elenco YAML a righe. Se il campo c'è, il risultato non è mai "tutto permesso". */
function elencoStrumenti(text: string, campo: string, value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined
  const voci =
    value !== ''
      ? value.replace(/^\[|\]$/g, '').split(',')
      : (new RegExp(`^${campo}:[ \\t]*\\r?\\n((?:[ \\t]*-.*(?:\\r?\\n|$))+)`, 'm').exec(text)?.[1] ?? '').split('\n').map(line => line.replace(/^\s*-/, ''))
  return voci.map(t => t.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
}

export function parseAgente(file: string, text: string): AgenteClaude | undefined {
  const { fields, body } = parseFrontmatter(text)
  const name = (fields.name || file.replace(/\.md$/i, '')).trim()
  if (!NOME.test(name)) return undefined
  const turns = Number.parseInt(fields.maxTurns ?? '', 10)
  return {
    name,
    description: fields.description ?? '',
    tools: elencoStrumenti(text, 'tools', fields.tools),
    disallowedTools: elencoStrumenti(text, 'disallowedTools', fields.disallowedTools),
    model: isModello(fields.model) ? fields.model : 'sonnet',
    effort: isEffort(fields.effort) ? fields.effort : undefined,
    maxTurns: Number.isFinite(turns) && turns > 0 ? turns : undefined,
    color: /^#[0-9a-f]{6}$/i.test(fields.color ?? '') ? fields.color : undefined,
    body: body.trim(),
  }
}

/** Gli agenti di una cartella `agents`; un file che non si legge si salta. */
export function leggiAgenti(dir: string): AgenteClaude[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter(file => file.endsWith('.md'))
    .flatMap(file => {
      try {
        return parseAgente(file, readFileSync(join(dir, file), 'utf8')) ?? []
      } catch {
        return []
      }
    })
}
