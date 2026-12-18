// Il catalogo per il sito, in sola lettura: tutte le skill che Claude vede (personali, del progetto, di claude.ai,
// dei plugin abilitati) e i server MCP collegati. Non scrive mai: le skill di claude.ai e dei plugin non si toccano.
import type { EngineInterface } from 'claude-code'

import { parseFrontmatter } from './notes'
import { join } from './paths'

export type SkillOrigin = 'personale' | 'progetto' | 'claude.ai' | 'plugin'

export interface SkillEntry {
  name: string
  description: string
  origin: SkillOrigin
  /** Il plugin che la porta (`nome@marketplace`), solo per l'origine "plugin". */
  plugin?: string
  path: string
  /** Solo le personali e quelle del progetto si migliorano con le proposte. */
  editable: boolean
}

export interface McpServer {
  name: string
  tools: string[]
}

const MAX_DESCRIPTION = 240
/** Un tetto alle skill di una cartella: una cartella enorme non deve rallentare la sessione. */
const MAX_PER_DIR = 200

const cut = (text: string) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > MAX_DESCRIPTION ? `${flat.slice(0, MAX_DESCRIPTION - 1)}…` : flat
}

const isHidden = (name: string) => name.startsWith('.')

async function readJson($: EngineInterface, path: string): Promise<unknown> {
  try {
    return JSON.parse(await $.fs.read(path)) as unknown
  } catch {
    return undefined
  }
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

/** La skill in `dir`, se c'è un SKILL.md vero (non un link). */
async function skillAt($: EngineInterface, dir: string, fallbackName: string, origin: SkillOrigin, plugin?: string): Promise<SkillEntry | undefined> {
  const inside = await $.fs.list(dir).catch(() => [])
  if (!inside.some(f => f.name === 'SKILL.md' && f.kind === 'file' && !f.isLink)) return undefined
  const path = join(dir, 'SKILL.md')
  const { fields } = parseFrontmatter(await $.fs.read(path).catch(() => ''))
  return {
    name: fields.name || fallbackName,
    description: cut(fields.description ?? ''),
    origin,
    ...(plugin === undefined ? {} : { plugin }),
    path,
    editable: origin === 'personale' || origin === 'progetto',
  }
}

/** Le skill di una cartella: `dir/SKILL.md` stessa, oppure una per sottocartella. */
async function skillsIn($: EngineInterface, dir: string, origin: SkillOrigin, plugin?: string): Promise<SkillEntry[]> {
  const own = await skillAt($, dir, dir.split('/').pop() ?? dir, origin, plugin)
  if (own) return [own]
  const entries = await $.fs.list(dir).catch(() => [])
  const found: SkillEntry[] = []
  for (const entry of entries.slice(0, MAX_PER_DIR)) {
    if (entry.kind !== 'dir' || entry.isLink || isHidden(entry.name)) continue
    const skill = await skillAt($, join(dir, entry.name), entry.name, origin, plugin)
    if (skill) found.push(skill)
  }
  return found
}

/** Le cartelle delle skill che il manifest del plugin dichiara (`skills`: stringa o lista); se no `skills/`. */
async function pluginSkillDirs($: EngineInterface, root: string): Promise<string[]> {
  let declared: unknown
  for (const folder of ['.claude-plugin', '.codex-plugin']) {
    const manifest = record(await readJson($, join(root, folder, 'plugin.json')))
    if (manifest.skills !== undefined) {
      declared = manifest.skills
      break
    }
  }
  const list = typeof declared === 'string' ? [declared] : Array.isArray(declared) ? declared.filter((d): d is string => typeof d === 'string') : ['skills']
  // Solo percorsi dentro il plugin: niente assoluti né "..".
  return list
    .map(d => d.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''))
    .filter(d => d !== '' && !d.startsWith('/') && !/^[a-z]:/i.test(d) && !d.split('/').includes('..'))
    .map(d => join(root, d))
}

/** I plugin abilitati con la loro cartella: da installed_plugins.json, più quelli sincronizzati da claude.ai. */
async function enabledPlugins($: EngineInterface, claudeDir: string): Promise<{ id: string; root: string }[]> {
  const enabled = record(await $.settings.read({ key: 'enabledPlugins' }).catch(() => undefined))
  const installed = record(record(await readJson($, join(claudeDir, 'plugins', 'installed_plugins.json'))).plugins)
  const roots: { id: string; root: string }[] = []
  for (const [id, entries] of Object.entries(installed)) {
    if (enabled[id] !== true || !Array.isArray(entries)) continue
    const path = record(entries[0]).installPath
    if (typeof path === 'string' && path !== '') roots.push({ id, root: path.replace(/\\/g, '/') })
  }
  const synced = join(claudeDir, 'plugins', 'synced')
  for (const group of await $.fs.list(synced).catch(() => [])) {
    if (group.kind !== 'dir' || group.isLink || isHidden(group.name)) continue
    for (const plugin of await $.fs.list(join(synced, group.name)).catch(() => [])) {
      if (plugin.kind !== 'dir' || plugin.isLink || isHidden(plugin.name)) continue
      const root = join(synced, group.name, plugin.name)
      const name = record(await readJson($, join(root, '.claude-plugin', 'plugin.json'))).name
      roots.push({ id: typeof name === 'string' && name !== '' ? `${name}@claude.ai` : 'claude.ai', root })
    }
  }
  return roots
}

/** Tutte le skill che Claude vede, in ordine di origine e poi di nome. */
export async function listSkills($: EngineInterface, claudeDir: string, root: string): Promise<SkillEntry[]> {
  const all: SkillEntry[] = []
  const personal = join(claudeDir, 'skills')
  // Personali e del progetto: una skill per sottocartella (un SKILL.md sciolto nella cartella non ne nasconde altre).
  for (const [dir, origin] of [
    [personal, 'personale'],
    [join(root, '.claude', 'skills'), 'progetto'],
  ] as const) {
    for (const entry of await $.fs.list(dir).catch(() => [])) {
      if (entry.kind !== 'dir' || entry.isLink || isHidden(entry.name) || (origin === 'personale' && entry.name === 'synced')) continue
      const skill = await skillAt($, join(dir, entry.name), entry.name, origin)
      if (skill) all.push(skill)
    }
  }
  // claude.ai: skills/synced/<gruppo>/<skill>/SKILL.md. `.trash` e i file col punto restano fuori.
  const synced = join(personal, 'synced')
  for (const group of await $.fs.list(synced).catch(() => [])) {
    if (group.kind !== 'dir' || group.isLink || isHidden(group.name)) continue
    all.push(...(await skillsIn($, join(synced, group.name), 'claude.ai')))
  }
  for (const plugin of await enabledPlugins($, claudeDir)) {
    for (const dir of await pluginSkillDirs($, plugin.root)) all.push(...(await skillsIn($, dir, 'plugin', plugin.id)))
  }
  const order: SkillOrigin[] = ['personale', 'progetto', 'claude.ai', 'plugin']
  return all.sort((a, b) => order.indexOf(a.origin) - order.indexOf(b.origin) || a.name.localeCompare(b.name))
}

/** I server MCP collegati, dai loro strumenti (`mcp__<server>__<strumento>`): nomi soltanto, mai argomenti. */
export async function listMcp($: EngineInterface): Promise<McpServer[]> {
  const tools = await $.tool.list().catch(() => [])
  const servers = new Map<string, string[]>()
  for (const tool of tools) {
    if (!tool.mcp) continue
    const match = /^mcp__(.+?)__(.+)$/.exec(tool.name)
    const server = match?.[1] ?? tool.name
    const name = match?.[2] ?? tool.name
    servers.set(server, [...(servers.get(server) ?? []), name])
  }
  return [...servers.entries()].map(([name, list]) => ({ name, tools: list.sort() })).sort((a, b) => a.name.localeCompare(b.name))
}
