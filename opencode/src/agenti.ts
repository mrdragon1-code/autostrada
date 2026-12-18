// Gli agenti di Claude Code (`~/.claude/agents`) visti da opencode, e la scelta del backend per ciascuno.
import { readFileSync } from 'node:fs'

import { isEffort, isModello, NOME, type Modello } from '../../mod/hooks/agenti.ts'
import { isModelloPizza, SU_PIZZAROUTER } from '../../mod/hooks/pizzarouter.ts'

export { EFFORT_LIVELLI, leggiAgenti, MODELLI, NATIVI_OPENCODE, parseAgente } from '../../mod/hooks/agenti.ts'
export type { AgenteClaude, Effort, Modello } from '../../mod/hooks/agenti.ts'

export const BACKENDS = ['piano-claude', 'pizzarouter', 'entrambi'] as const
export type Backend = (typeof BACKENDS)[number]

export interface Scelta {
  backend: Backend
  modello?: Modello
  /** Con `pizzarouter`: il modello di PizzaRouter scelto per questo agente, anche non Claude. Fuori da ogni catena. */
  modelloPizza?: string
}

export type Tabella = Record<string, Scelta>

const isBackend = (value: unknown): value is Backend => BACKENDS.includes(value as Backend)

/** La tabella salvata; vuota se il file manca o non è JSON. */
export function leggiTabellaFile(path: string): Tabella {
  try {
    return leggiTabella(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    return {}
  }
}

/** Il contenuto di agenti.json, scartando tutto ciò che non è una scelta valida. */
export function leggiTabella(raw: unknown): Tabella {
  const out: Tabella = {}
  if (typeof raw !== 'object' || raw === null) return out
  for (const [name, value] of Object.entries(raw)) {
    if (!NOME.test(name) || typeof value !== 'object' || value === null) continue
    const { backend, modello, modelloPizza } = value as Record<string, unknown>
    if (!isBackend(backend)) continue
    out[name] = {
      backend,
      ...(isModello(modello as string) ? { modello: modello as Modello } : {}),
      ...(isModelloPizza(modelloPizza) ? { modelloPizza } : {}),
    }
  }
  return out
}

/** La scelta per un agente: quella salvata, altrimenti `entrambi`. */
export const sceltaPer = (tabella: Tabella, name: string): Scelta => (Object.hasOwn(tabella, name) ? tabella[name]! : { backend: 'entrambi' })

export interface ModelloRef {
  providerID: string
  id: string
  variant?: string
}

/**
 * Il modello da usare. Cosa succede quando il piano Claude finisce dipende solo dal modello, non dall'agente:
 * - `entrambi`: `claude-agent/<m>` è in una catena di quota-router, che passa a PizzaRouter e torna dopo il reset;
 * - `piano-claude`: `claude-agent/<m>-solo` è un alias in nessuna catena, quindi non cambia mai;
 * - `pizzarouter`: il modello vero di PizzaRouter, anch'esso in nessuna catena (quelle usano gli alias `-riserva`).
 * L'effort (il ragionamento) è la variante del modello: tutti questi modelli hanno `low`, `medium`, `high`, `xhigh` e `max`;
 * una catena di quota-router la porta al modello di riserva quando cambia.
 */
export function modelloPer(scelta: Scelta, modello: Modello, effort: string | undefined): ModelloRef {
  const m = scelta.modello ?? modello
  const variant = isEffort(effort) ? { variant: effort } : {}
  if (scelta.backend === 'pizzarouter' && scelta.modelloPizza !== undefined) {
    // Un modello scelto a mano: l'effort è una variante dei modelli Claude, gli altri non ce l'hanno.
    return { providerID: 'pizzarouter', id: scelta.modelloPizza, ...(scelta.modelloPizza.startsWith('claude-') ? variant : {}) }
  }
  if (scelta.backend === 'pizzarouter') return { providerID: 'pizzarouter', id: SU_PIZZAROUTER[m], ...variant }
  return { providerID: 'claude-agent', id: scelta.backend === 'piano-claude' ? `${m}-solo` : m, ...variant }
}

/** Il modello scelto dal sito per un agente proprio di opencode; `undefined`: quello della sessione. */
export function modelloNativo(tabella: Tabella, name: string): ModelloRef | undefined {
  const scelta = Object.hasOwn(tabella, name) ? tabella[name]! : undefined
  if (scelta === undefined) return undefined
  if (scelta.modello === undefined && !(scelta.backend === 'pizzarouter' && scelta.modelloPizza !== undefined)) return undefined
  return modelloPer(scelta, scelta.modello ?? 'sonnet', undefined)
}

export interface Permesso {
  action: string
  resource: string
  effect: 'allow' | 'ask' | 'deny'
}

const STRUMENTI: Record<string, string[]> = {
  read: ['read', 'glob', 'grep'],
  grep: ['grep'],
  glob: ['glob'],
  edit: ['edit'],
  write: ['edit'],
  multiedit: ['edit'],
  bash: ['shell'],
  websearch: ['websearch'],
  webfetch: ['webfetch'],
  skill: ['skill'],
  task: ['subagent'],
  agent: ['subagent'],
}

/** Le azioni di opencode a cui corrispondono gli strumenti di Claude Code dati. */
function azioniDi(tools: string[]): Set<string> {
  const out = new Set<string>()
  for (const tool of tools) {
    const name = tool.toLowerCase()
    if (Object.hasOwn(STRUMENTI, name)) for (const action of STRUMENTI[name]!) out.add(action)
  }
  return out
}

/**
 * Dagli elenchi `tools` e `disallowedTools` di Claude Code ai permessi di opencode: con `tools` tutto è vietato
 * tranne l'elenco, poi i divieti di `disallowedTools` (che vincono, come l'ultima regola).
 */
export function permessiPer(tools: string[] | undefined, disallowed: string[] = []): Permesso[] | undefined {
  if (tools === undefined && disallowed.length === 0) return undefined
  const rules: Permesso[] = tools === undefined ? [] : [{ action: '*', resource: '*', effect: 'deny' }, ...[...azioniDi(tools)].map((action): Permesso => ({ action, resource: '*', effect: 'allow' }))]
  const denied = azioniDi(disallowed)
  if (tools === undefined && denied.size === 0) return undefined
  return [...rules, ...[...denied].map((action): Permesso => ({ action, resource: '*', effect: 'deny' }))]
}

/** L'agente predefinito delle deleghe: legge e basta (`explore` di opencode ha anche la shell, quindi può scrivere). */
export const LETTORE = 'autostrada-lettore'

/**
 * L'agente principale che lavora solo con le chiavi di PizzaRouter: si sceglie con Tab. Il suo modello sta solo nella catena
 * `pizza` di quota-router (vedi README), quindi resta su PizzaRouter anche quando il piano Claude si ricarica.
 */
export const PIZZA = 'pizza'
export const MODELLO_PIZZA = { providerID: 'pizzarouter', id: 'claude-sonnet-5-5' } as const
export const PERMESSI_LETTORE: Permesso[] = [
  ...permessiPer(['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'])!,
  { action: 'read', resource: '*.env', effect: 'deny' },
  { action: 'read', resource: '*.env.*', effect: 'deny' },
]
