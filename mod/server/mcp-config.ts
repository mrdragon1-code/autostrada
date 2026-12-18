// La configurazione dei server MCP, in sola lettura e ridotta all'osso: nome, tipo, programma e host.
// `~/.claude.json` contiene anche account, token e variabili d'ambiente: qui passa solo un elenco consentito di
// campi, mai `env`, `headers`, gli argomenti del comando o la query di un URL.
import fs from 'node:fs/promises'
import path from 'node:path'

/** Oltre questa dimensione il file non si legge: è un file di configurazione, non un archivio. */
const MAX_FILE = 16 * 1024 * 1024
const NAME = /^[\w.@ -]{1,80}$/
const MAX_PROJECTS = 200

/**
 * Il nome del programma, senza cartella né argomenti: `C:\x\node.exe` → `node.exe`, `"C:\Program Files\x.exe" -a` → `x.exe`.
 * Un comando che comincia con un'assegnazione (`API_KEY=x node`) non mostra niente: la prima parola è il segreto.
 */
function programOf(command: unknown): string {
  if (typeof command !== 'string') return ''
  const text = command.trim()
  const first = text.startsWith('"') ? text.slice(1).split('"')[0] : text.split(/\s+/)[0]
  const name = (first ?? '').split(/[\\/]/).pop() ?? ''
  return name.includes('=') ? '' : name.slice(0, 60)
}

function hostOf(url: unknown): string {
  try {
    return new URL(String(url)).host.slice(0, 120)
  } catch {
    return ''
  }
}

/** Un server, ridotto ai campi sicuri. */
export interface McpServer {
  name: string
  source: string
  type: string
  program: string
  host: string
}

function project(name: string, server: unknown, source: string): McpServer {
  const s = (typeof server === 'object' && server !== null ? server : {}) as Record<string, unknown>
  const type = typeof s.type === 'string' && ['stdio', 'http', 'sse', 'ws', 'sdk'].includes(s.type) ? s.type : typeof s.url === 'string' ? 'http' : 'stdio'
  return { name, source, type, program: programOf(s.command), host: hostOf(s.url) }
}

function serversOf(value: unknown, source: string): McpServer[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return []
  return Object.entries(value)
    .filter(([name]) => NAME.test(name))
    .map(([name, server]) => project(name, server, source))
}

async function readJson(file: string): Promise<Record<string, any> | undefined> {
  try {
    const stat = await fs.stat(file)
    if (!stat.isFile() || stat.size > MAX_FILE) return undefined
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * Dove può stare la configurazione di Claude Desktop: le cartelle standard di Windows, macOS e Linux, e quelle
 * dell'app installata dallo Store di Windows (`%LOCALAPPDATA%\\Claude-Data\\claude_<id>`).
 */
async function desktopConfigs(home: string): Promise<string[]> {
  const files = [
    path.join(process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json'),
    path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'),
    path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'Claude', 'claude_desktop_config.json'),
  ]
  const store = path.join(process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'Claude-Data')
  for (const dir of await fs.readdir(store, { withFileTypes: true }).catch(() => [])) {
    if (dir.isDirectory() && /^claude_[\w]+$/i.test(dir.name)) files.push(path.join(store, dir.name, 'claude_desktop_config.json'))
  }
  return [...new Set(files)]
}

/**
 * I server configurati: quelli dell'utente (`~/.claude.json` → `mcpServers`), quelli di ogni progetto
 * (`projects[<cartella>].mcpServers`, con il nome della cartella) e quelli del `.mcp.json` dei progetti.
 */
export async function mcpConfig(claudeDir: string): Promise<McpServer[]> {
  const home = path.dirname(claudeDir)
  const config: Record<string, any> = (await readJson(path.join(home, '.claude.json'))) ?? {}
  const servers = [...serversOf(config.mcpServers, 'utente')]
  for (const file of await desktopConfigs(home)) servers.push(...serversOf((await readJson(file))?.mcpServers, 'Claude Desktop'))
  const projects = typeof config.projects === 'object' && config.projects !== null ? config.projects : {}
  // Un tetto ai progetti: ognuno può avere un `.mcp.json` da leggere.
  for (const [dir, entry] of Object.entries(projects).slice(0, MAX_PROJECTS)) {
    const label = path.basename(dir.replace(/[\\/]+$/, '')) || dir
    servers.push(...serversOf((entry as Record<string, unknown> | null)?.mcpServers, `progetto ${label}`))
    const shared = await readJson(path.join(dir, '.mcp.json'))
    servers.push(...serversOf(shared?.mcpServers, `.mcp.json di ${label}`))
  }
  return servers
}
