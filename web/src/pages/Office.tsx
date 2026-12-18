// L'Ufficio: una scrivania per ogni agente della sessione, con il monitor su cosa sta facendo e il modello con
// cui lavora; sotto, gli agenti di Claude Code, che si impostano (modello, ragionamento, strumenti, dove girano),
// si creano e si eliminano; in fondo i report del revisore.
import { useEffect, useState } from 'react'

import { call, clock, num, useLive, type AgentDef, type Agenti, type Catalog, type Office as OfficeData, type OfficeAgent, type RunningAgent } from '../api'
import { Empty, Icon, ModelTag, useNotice } from '../parts/ui'
import { nomeModello } from '../modello'
import { ModelliPizza } from '../parts/ModelliPizza'
import { AgentiSezione, EFFORTS, MODELS, type Modifica } from './Agenti'

const STATE_LABEL: Record<string, string> = {
  lavora: 'lavora',
  dorme: 'in pausa',
  finito: 'finito',
  errore: 'errore',
  fermato: 'fermato',
}
const ORIGIN_LABEL: Record<OfficeAgent['origin'], string> = {
  claude: '',
  opencode: 'opencode',
  openclaw: 'OpenClaw',
}
const KNOWN_TYPES = new Set(['Claude', 'revisore', 'pianificatore', 'ricercatore'])
/** La scrivania di Claude: non si congeda. */
const MAIN = 'main'
/** Gli stati di chi non sta più lavorando per sempre: le scrivanie che «Pulisci i finiti» toglie. */
const FINISHED = new Set(['finito', 'errore', 'fermato'])

export function Office({ catalog }: { catalog?: Catalog }) {
  const office = useLive<OfficeData>('/api/office', 'office')
  const lista = useLive<Agenti>('/api/agenti', 'brain')
  const [editing, setEditing] = useState<Modifica>()
  const show = useNotice()
  const agents = office.data?.agents ?? []
  const names = new Map(agents.map(a => [a.id, a.type]))
  const definitions = new Map((lista.data?.agents ?? []).map(a => [a.name, a]))
  const projectAgents = (catalog?.agents ?? []).filter(a => a.scope === 'progetto')
  const done = agents.filter(a => a.id !== MAIN && FINISHED.has(a.state)).length
  const now = useNow(15_000)
  const running = (catalog?.running ?? []).filter(a => a.status === 'running' || a.status === 'pending')
  const finished = (catalog?.running ?? []).filter(a => a.status !== 'running' && a.status !== 'pending').reverse()
  const working = agents.filter(a => a.state === 'lavora').length
  const actions = agents.reduce((n, a) => n + a.activity.reduce((x, y) => x + y, 0), 0)
  const models = [...new Set(agents.map(a => nomeModello(a.model).nome).filter(Boolean))]

  const dismiss = async (id: string) => {
    try {
      await call('POST', '/api/office/dismiss', { id })
      await office.reload()
    } catch (err) {
      show((err as Error).message, true)
    }
  }
  const clear = async () => {
    try {
      const { removed } = await call<{ removed: number }>('POST', '/api/office/clear', {})
      await office.reload()
      show(removed === 1 ? 'Tolta 1 scrivania' : `Tolte ${num(removed)} scrivanie`)
    } catch (err) {
      show((err as Error).message, true)
    }
  }

  return (
    <section className="page">
      <header className="page-head">
        <h1>Ufficio</h1>
        <p className="lead">Chi lavora in questa sessione, con quale modello e con che ragionamento; e gli agenti che puoi impostare, creare ed eliminare</p>
      </header>

      <dl className="strip">
        <div>
          <dt>Al lavoro</dt>
          <dd>
            {num(working)} di {num(agents.length)}
          </dd>
        </div>
        <div>
          <dt>Azioni negli ultimi 15 minuti</dt>
          <dd>{num(actions)}</dd>
        </div>
        <div>
          <dt>Modelli in uso</dt>
          <dd className="strip-models">{models.length === 0 ? '–' : models.map(m => <ModelTag key={m} model={m} />)}</dd>
        </div>
        <div>
          <dt>Report del revisore</dt>
          <dd>{num(office.data?.reports.length ?? 0)}</dd>
        </div>
      </dl>

      <section className="section">
        <header className="section-head">
          <h2>Scrivanie</h2>
          <button type="button" className="section-action" disabled={done === 0} onClick={() => void clear()}>
            <Icon name="trash" />
            {done === 0 ? 'Pulisci i finiti' : `Pulisci i finiti (${num(done)})`}
          </button>
        </header>
        <div className="floor" aria-label="Scrivanie">
          {office.data === undefined ? (
            <Empty>Carico l’Ufficio…</Empty>
          ) : agents.length === 0 ? (
            <Empty>Ancora nessun agente: appena Claude lavora, compare la sua scrivania</Empty>
          ) : (
            rows(agents).map((group, i) => (
              <div className="floor-row" key={i}>
                {group.map(a => {
                  const definition = definitions.get(a.type)
                  return (
                    <Desk
                      key={a.id}
                      agent={a}
                      parent={a.parent && a.parent !== a.id ? names.get(a.parent) : undefined}
                      onSettings={definition === undefined ? undefined : () => setEditing(definition)}
                      onDismiss={a.id === MAIN || a.state === 'lavora' ? undefined : () => void dismiss(a.id)}
                    />
                  )
                })}
              </div>
            ))
          )}
        </div>
      </section>

      <div className="split-even">
        <RunList title="In corso" agents={running} now={now} empty="Nessun subagent in corso" />
        <RunList title="Finiti" agents={finished} now={now} empty="Nessun subagent finito in questa sessione" />
      </div>

      <AgentiSezione lista={lista.data} error={lista.error} reload={lista.reload} editing={editing} onEdit={setEditing} />

      <ModelliPizza />

      {projectAgents.length > 0 && (
        <section className="section">
          <header className="section-head">
            <h2>Agenti del progetto</h2>
            <p className="muted">Stanno nella cartella .claude/agents del progetto aperto in Claude Code: da qui se ne scelgono modello e ragionamento</p>
          </header>
          <div className="agent-grid">
            {projectAgents.map(a => (
              <AgentCard key={a.file} agent={a} />
            ))}
          </div>
        </section>
      )}

      <section className="section">
        <header className="section-head">
          <h2>Report del revisore</h2>
        </header>
        {(office.data?.reports ?? []).length === 0 ? (
          <Empty>I report del revisore compaiono qui quando finisce</Empty>
        ) : (
          <div className="reports">
            {office.data?.reports.map(r => (
              <details key={`${r.agent}-${r.t}`} className="report">
                <summary>
                  <span className="meta">{clock(r.t)}</span>
                  <span>{r.status === 'completed' ? 'completato' : r.status}</span>
                  <ModelloAgente model={r.model} effort={r.effort} />
                </summary>
                <pre>{r.text}</pre>
              </details>
            ))}
          </div>
        )}
      </section>
    </section>
  )
}

/** L'ora, aggiornata ogni `every` ms: per le durate che scorrono. */
function useNow(every: number) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), every)
    return () => window.clearInterval(timer)
  }, [every])
  return now
}

const duration = (ms: number) => {
  const minutes = Math.max(0, Math.round(ms / 60_000))
  return minutes < 1 ? 'meno di 1 min' : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}
const STATUS: Record<string, string> = {
  running: 'in corso',
  pending: 'in attesa',
  completed: 'completato',
  failed: 'fallito',
  killed: 'fermato',
  paused: 'in pausa',
}

/** Un elenco di subagent della sessione, come nel pannello Subagents di OpenClaw: tipo, compito, modello, durata. */
function RunList({ title, agents, now, empty }: { title: string; agents: RunningAgent[]; now: number; empty: string }) {
  return (
    <section className="panel">
      <header className="panel-head">
        <h2>{title}</h2>
        <span className="meta">{num(agents.length)}</span>
      </header>
      {agents.length === 0 ? (
        <Empty>{empty}</Empty>
      ) : (
        <ul className="rows">
          {agents.slice(0, 12).map(a => (
            <li key={a.id} className="row">
              <span className={a.status === 'running' ? 'live-dot' : `state-dot is-${a.status}`} aria-label={STATUS[a.status] ?? a.status} />
              <span className="row-main">
                <strong>{a.type}</strong>
                <span className="row-sub">{a.label}</span>
              </span>
              <ModelloAgente model={a.model} effort={a.effort} />
              <span className="meta">{a.status === 'running' ? duration(now - a.startTime) : (STATUS[a.status] ?? a.status)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** File di scrivanie: Claude in cima, poi chi è stato lanciato da lui, e così via. */
function rows(agents: OfficeAgent[]) {
  const byId = new Map(agents.map(a => [a.id, a]))
  const depth = (a: OfficeAgent) => {
    let d = 0
    let cur = a
    const seen = new Set<string>()
    while (cur.parent && byId.has(cur.parent) && !seen.has(cur.parent) && cur.parent !== cur.id) {
      seen.add(cur.id)
      cur = byId.get(cur.parent) as OfficeAgent
      d += 1
    }
    return d
  }
  const out: OfficeAgent[][] = []
  for (const a of agents) (out[depth(a)] ??= []).push(a)
  return out.filter(Boolean)
}

/** Il modello che l'agente sta usando, per esteso, e da dove passa (piano Claude, PizzaRouter…). */
function ModelloAgente({ model, effort = '' }: { model: string; effort?: string }) {
  const m = nomeModello(model)
  if (m.nome === '') return <span className="model-tag is-muted">modello non ancora noto</span>
  const livello = effort || m.variante
  return (
    <span className="model-tag" title={model}>
      {m.nome}
      {m.via !== '' && <span className="model-tag-effort"> · {m.via}</span>}
      {livello !== '' && <span className="model-tag-effort"> · {livello}</span>}
    </span>
  )
}

function Desk({ agent, parent, onSettings, onDismiss }: { agent: OfficeAgent; parent?: string; onSettings?: () => void; onDismiss?: () => void }) {
  const kind = KNOWN_TYPES.has(agent.type) ? agent.type.toLowerCase() : 'altro'
  const total = agent.activity.reduce((a, b) => a + b, 0)
  const max = Math.max(1, ...agent.activity)
  return (
    <article className={`desk is-${agent.state}${agent.isAsleep ? ' is-asleep' : ''}`} aria-label={`${agent.type}: ${STATE_LABEL[agent.state] ?? agent.state}`}>
      <div className="scene" aria-hidden="true">
        <span className={`person is-${kind}`}>
          <span className="person-head" />
          <span className="person-body" />
        </span>
        <span className="screen">
          <span className="screen-text">{agent.monitor || (agent.isAsleep ? '' : '…')}</span>
          {!agent.isAsleep && <span className="caret" />}
        </span>
      </div>
      <header className="desk-head">
        <strong>{agent.type}</strong>
        <span className={`desk-state is-${agent.state}`}>{STATE_LABEL[agent.state] ?? agent.state}</span>
      </header>
      <ModelloAgente model={agent.model} effort={agent.effort} />
      {ORIGIN_LABEL[agent.origin] !== '' && <span className="meta">{ORIGIN_LABEL[agent.origin]}</span>}
      {agent.task && <p className="desk-task">{agent.task}</p>}
      {agent.loop && (
        <p className="warn" role="status">
          Gira in tondo: {agent.loop.passi.join(' → ')} ({agent.loop.volte} volte)
        </p>
      )}
      {parent && <p className="meta">lanciato da {parent}</p>}
      {agent.recent.length > 0 && (
        <ol className="recent">
          {agent.recent.map(r => (
            <li key={`${r.t}-${r.label}`} className={r.ok ? 'is-ok' : 'is-ko'}>
              <span className="recent-mark">{r.ok ? '✓' : '✕'}</span>
              <span className="recent-what">{r.label}</span>
              <time className="meta">{clock(r.t)}</time>
            </li>
          ))}
        </ol>
      )}
      <figure className="activity">
        <svg viewBox="0 0 150 24" width="150" height="24" role="img" aria-label={`${total} azioni negli ultimi 15 minuti`}>
          {agent.activity.map((value, i) => {
            const h = value === 0 ? 1 : Math.max(3, (value / max) * 22)
            const ago = agent.activity.length - 1 - i
            return (
              <rect key={i} x={i * 10} y={24 - h} width={8} height={h} rx={value === 0 ? 0 : 2} className={value === 0 ? 'is-empty' : 'is-full'}>
                <title>{`${value} ${value === 1 ? 'azione' : 'azioni'} · ${ago === 0 ? 'questo minuto' : `${ago} min fa`}`}</title>
              </rect>
            )
          })}
        </svg>
        <figcaption className="meta">azioni al minuto · 15 min</figcaption>
      </figure>
      {(onSettings !== undefined || onDismiss !== undefined) && (
        <footer className="desk-actions">
          {onSettings !== undefined && (
            <button type="button" className="link" onClick={onSettings}>
              Impostazioni
            </button>
          )}
          {onDismiss !== undefined && (
            <button type="button" className="link" onClick={onDismiss}>
              Congeda
            </button>
          )}
        </footer>
      )}
    </article>
  )
}

function AgentCard({ agent }: { agent: AgentDef }) {
  const [model, setModel] = useState(agent.model)
  const [effort, setEffort] = useState(agent.effort)
  const [isSaving, setSaving] = useState(false)
  const show = useNotice()
  // Un cambio dal file (o da un'altra finestra) aggiorna la scheda, se non c'è una scelta in sospeso.
  useEffect(() => {
    setModel(agent.model)
    setEffort(agent.effort)
  }, [agent.model, agent.effort])
  const isDirty = model !== agent.model || effort !== agent.effort
  const modelOptions = MODELS.some(m => m[0] === agent.model) ? MODELS : [...MODELS, [agent.model, agent.model, 'scritto nel file'] as const]

  const save = async () => {
    setSaving(true)
    try {
      await call('POST', '/api/agents', {
        scope: agent.scope,
        name: agent.file,
        model,
        effort,
      })
    } catch (err) {
      show((err as Error).message, true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <article className="agent-card">
      <header className="agent-head">
        <strong>{agent.name}</strong>
        <span className="meta">del progetto</span>
      </header>
      {agent.description && <p className="agent-desc">{agent.description}</p>}
      <div className="agent-fields">
        <label>
          <span>Modello</span>
          <select value={model} onChange={e => setModel(e.target.value)}>
            {modelOptions.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Effort</span>
          <select value={effort} onChange={e => setEffort(e.target.value)}>
            {EFFORTS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
            {!EFFORTS.some(e => e[0] === agent.effort) && <option value={agent.effort}>{agent.effort}</option>}
          </select>
        </label>
      </div>
      <p className="meta">{MODELS.find(m => m[0] === model)?.[2] ?? 'modello scritto nel file'}</p>
      {agent.tools && <p className="meta">Strumenti: {agent.tools}</p>}
      <footer className="agent-actions">
        <button type="button" className="primary" disabled={!isDirty || isSaving} onClick={() => void save()}>
          {isSaving ? 'Salvo…' : 'Salva'}
        </button>
        {isDirty && (
          <button type="button" onClick={() => (setModel(agent.model), setEffort(agent.effort))}>
            Annulla
          </button>
        )}
      </footer>
    </article>
  )
}
