// Gli MCP: i server collegati in questa sessione (con i loro strumenti) e quelli configurati nei file,
// ridotti a nome, tipo, programma e host. Nessun segreto arriva fin qui: il server lo toglie prima.
import { useLive, type Catalog, type McpConfigured } from '../api'
import { AppIcon, Empty } from '../parts/ui'

type Group = 'claude.ai' | 'plugin' | 'locale'
const GROUPS: { id: Group; title: string; hint: string }[] = [
  { id: 'claude.ai', title: 'Connettori di claude.ai', hint: 'Gli stessi del tuo account su claude.ai e in Claude Desktop, come Context7' },
  { id: 'plugin', title: 'Dai plugin', hint: 'Server che arrivano con un plugin installato' },
  { id: 'locale', title: 'Server tuoi', hint: 'Configurati in ~/.claude.json, nei progetti o in Claude Desktop' },
]
const groupOf = (name: string): Group => (/^claude[_.]ai[_ ]/i.test(name) ? 'claude.ai' : /^plugin[_-]/i.test(name) ? 'plugin' : 'locale')
/** Il nome come lo mostra /mcp: senza il prefisso del gruppo. */
const display = (name: string) => name.replace(/^claude[_.]ai[_ ]/i, '').replace(/^plugin[_-]/i, '').replace(/_/g, ' ')

function ServerGroup({ title, hint, servers }: { title: string; hint: string; servers: Catalog['mcp'] }) {
  if (servers.length === 0) return null
  return (
    <section className="section">
      <header className="section-head">
        <h2>
          {title} <span className="meta">{servers.length}</span>
        </h2>
        <p className="muted">{hint}</p>
      </header>
      <div className="mcp-grid">
        {servers.map(sv => (
          <details key={sv.name} className="mcp-card">
            <summary>
              <AppIcon name={display(sv.name)} />
              <span className="mcp-name">
                <strong>{display(sv.name)}</strong>
                <span className="meta">
                  <span className="live-dot is-small" aria-label="collegato" /> {sv.tools.length} {sv.tools.length === 1 ? 'strumento' : 'strumenti'}
                </span>
              </span>
            </summary>
            <ul className="tool-list">
              {sv.tools.map(t => (
                <li key={t}>
                  <code>{t}</code>
                </li>
              ))}
            </ul>
          </details>
        ))}
      </div>
    </section>
  )
}

export function Mcp({ catalog }: { catalog?: Catalog }) {
  const configured = useLive<{ servers: McpConfigured[] }>('/api/mcp-config', 'catalog')
  const connected = new Set((catalog?.mcp ?? []).map(s => s.name))

  return (
    <section className="page">
      <header className="page-head">
        <h1>MCP</h1>
        <p className="lead">I server di strumenti che Claude usa in questa sessione</p>
      </header>

      {catalog === undefined ? (
        <Empty>In attesa della sessione di Claude Code…</Empty>
      ) : catalog.mcp.length === 0 ? (
        <Empty>Nessun server MCP collegato. Si aggiungono con /mcp in Claude Code</Empty>
      ) : (
        GROUPS.map(g => <ServerGroup key={g.id} title={g.title} hint={g.hint} servers={catalog.mcp.filter(sv => groupOf(sv.name) === g.id)} />)
      )}

      <section className="section">
        <header className="section-head">
          <h2>Configurati nei file</h2>
          <p className="muted">Da ~/.claude.json, dai .mcp.json dei progetti e da Claude Desktop. I connettori di claude.ai non stanno nei file</p>
        </header>
        {configured.error ? (
          <Empty>{configured.error}</Empty>
        ) : configured.data === undefined ? (
          <Empty>Leggo la configurazione…</Empty>
        ) : configured.data.servers.length === 0 ? (
          <Empty>Nessun server MCP nei file di configurazione</Empty>
        ) : (
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>Server</th>
                  <th>Dove</th>
                  <th>Tipo</th>
                  <th>Programma o host</th>
                  <th>Stato</th>
                </tr>
              </thead>
              <tbody>
                {/* L'indice nella chiave: due progetti con lo stesso nome di cartella danno la stessa origine. */}
                {configured.data.servers.map((s, i) => (
                  <tr key={`${i}-${s.source}-${s.name}`}>
                    <td>
                      <span className="name-with-icon">
                        <AppIcon name={s.name} />
                        {s.name}
                      </span>
                    </td>
                    <td className="muted">{s.source}</td>
                    <td className="meta">{s.type}</td>
                    <td className="meta">{s.program || s.host || '–'}</td>
                    {/* Collegato col suo nome, o con un prefisso (`plugin_<plugin>_<nome>`): "github" non vale per "mygithub". */}
                    <td>{[...connected].some(c => c === s.name || c.endsWith(`_${s.name}`)) ? <span className="status is-attivo">collegato</span> : <span className="muted">non in questa sessione</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  )
}
