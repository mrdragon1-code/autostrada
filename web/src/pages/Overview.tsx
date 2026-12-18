// La panoramica: quanto lavori con Claude (richieste al giorno), chi sta lavorando adesso e con quale modello,
// le chat recenti e il consumo delle proposte sulle skill.
import type { PageId } from '../App'
import { ago, num, shortModel, useLive, type Brain, type Catalog, type History, type Learning } from '../api'
import type { ChatRef } from './History'
import { Empty, ModelTag } from '../parts/ui'

const since = (ms: number) => {
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60_000))
  return minutes < 1 ? 'da adesso' : minutes < 60 ? `da ${minutes} min` : `da ${Math.round(minutes / 60)} h`
}

/** "+3 rispetto a ieri", "2 in meno rispetto a ieri", "come ieri": `to` è "a ieri", `same` è "come ieri". */
function versus(now: number, before: number, to: string, same: string) {
  const d = now - before
  return d === 0 ? same : d > 0 ? `+${num(d)} rispetto ${to}` : `${num(-d)} in meno rispetto ${to}`
}

interface Props {
  brain?: Brain
  catalog?: Catalog
  history?: History
  go: (id: PageId) => void
  openChat: (ref: ChatRef) => void
}

export function Overview({ brain, catalog, history, go, openChat }: Props) {
  const learning = useLive<Learning>('/api/skills', 'skills')
  const days = history?.days ?? []
  const today = days.at(-1)?.prompts
  const yesterday = days.at(-2)?.prompts ?? 0
  const week = days.slice(-7).reduce((n, d) => n + d.prompts, 0)
  const weekBefore = days.slice(-14, -7).reduce((n, d) => n + d.prompts, 0)
  const running = (catalog?.running ?? []).filter(a => a.status === 'running')
  const open = learning.data?.ready ? learning.data.proposals.length : undefined

  const stats: { label: string; value: string; hint: string; page: PageId }[] = [
    { label: 'Richieste oggi', value: today === undefined ? '–' : num(today), hint: today === undefined ? 'cronologia in lettura' : versus(today, yesterday, 'a ieri', 'come ieri'), page: 'cronologia' },
    { label: 'Richieste in 7 giorni', value: history ? num(week) : '–', hint: history ? versus(week, weekBefore, 'ai 7 giorni prima', 'come i 7 giorni prima') : '', page: 'cronologia' },
    { label: 'Subagent al lavoro', value: catalog ? num(running.length) : '–', hint: catalog ? `${num(catalog.agents.length)} subagent configurati` : '', page: 'ufficio' },
    {
      label: 'Proposte da decidere',
      value: open === undefined ? '–' : num(open),
      hint: catalog ? `${num(catalog.skills.length)} skill · ${num(catalog.mcp.length)} server MCP` : '',
      page: 'skill',
    },
  ]

  return (
    <section className="page">
      <header className="page-head">
        <h1>Panoramica</h1>
        <p className="lead">Cosa fai con Claude, chi sta lavorando adesso e cosa ricorda{brain ? `: ${num(brain.projects.length)} progetti` : ''}</p>
      </header>

      <div className="stats">
        {stats.map(s => (
          <button key={s.label} type="button" className="stat" onClick={() => go(s.page)}>
            <span className="stat-label">{s.label}</span>
            <span className="stat-value">{s.value}</span>
            <span className="stat-hint">{s.hint}</span>
          </button>
        ))}
      </div>

      <div className="split-2">
        <section className="panel">
          <header className="panel-head">
            <h2>Richieste al giorno</h2>
            <span className="meta">ultimi 30 giorni · oggi in evidenza</span>
          </header>
          {history ? <DaysChart days={days} /> : <Empty>Leggo la cronologia…</Empty>}
        </section>

        <section className="panel">
          <header className="panel-head">
            <h2>Al lavoro adesso</h2>
            <button type="button" className="link" onClick={() => go('ufficio')}>
              Apri l’Ufficio
            </button>
          </header>
          {catalog === undefined ? (
            <Empty>In attesa della sessione di Claude Code…</Empty>
          ) : running.length === 0 ? (
            <Empty>Nessun subagent in corso. Quando Claude ne lancia uno, compare qui con il suo modello</Empty>
          ) : (
            <ul className="rows">
              {running.map(a => (
                <li key={a.id} className="row">
                  <span className="live-dot" aria-label="in corso" />
                  <span className="row-main">
                    <strong>{a.type}</strong>
                    <span className="row-sub">{a.label}</span>
                  </span>
                  <ModelTag model={shortModel(a.model)} effort={a.effort} />
                  <span className="meta">{since(a.startTime)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="split-2">
        <section className="panel">
          <header className="panel-head">
            <h2>Chat recenti</h2>
            <button type="button" className="link" onClick={() => go('cronologia')}>
              Tutta la cronologia
            </button>
          </header>
          {history === undefined ? (
            <Empty>Leggo la cronologia…</Empty>
          ) : history.sessions.length === 0 ? (
            <Empty>Ancora nessuna chat salvata</Empty>
          ) : (
            <ul className="rows">
              {history.sessions.slice(0, 6).map(s => (
                <li key={`${s.project}/${s.id}`} className="row">
                  <button type="button" className="row-main row-button" onClick={() => openChat({ project: s.project, id: s.id })}>
                    <strong>{s.title}</strong>
                    <span className="row-sub">
                      {s.folder} · {num(s.prompts)} {s.prompts === 1 ? 'richiesta' : 'richieste'}
                    </span>
                  </button>
                  <span className="meta">{ago(s.updatedMs)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel">
          <header className="panel-head">
            <h2>Proposte sulle skill, oggi</h2>
          </header>
          {learning.data?.ready ? (
            <dl className="facts">
              <div>
                <dt>Chiamate al modello</dt>
                <dd>
                  {num(learning.data.consumo.calls)} di {num(learning.data.settings.perDay)}
                </dd>
              </div>
              <div>
                <dt>Token in entrata</dt>
                <dd>{num(learning.data.consumo.in)}</dd>
              </div>
              <div>
                <dt>Token in uscita</dt>
                <dd>{num(learning.data.consumo.out)}</dd>
              </div>
              <div>
                <dt>Modello</dt>
                <dd>
                  <ModelTag model={learning.data.settings.model} />
                </dd>
              </div>
            </dl>
          ) : (
            <Empty>Il consumo compare quando la sessione di Claude Code è collegata</Empty>
          )}
        </section>
      </div>
    </section>
  )
}

const W = 600
const H = 220
const PAD = { top: 12, right: 8, bottom: 24, left: 32 }

/** Barre delle richieste per giorno: oggi in ambra, gli altri giorni in grigio, griglia e assi discreti. */
function DaysChart({ days }: { days: { day: string; prompts: number }[] }) {
  const max = Math.max(4, ...days.map(d => d.prompts))
  const step = Math.ceil(max / 4)
  const top = step * 4
  const plotW = W - PAD.left - PAD.right
  const plotH = H - PAD.top - PAD.bottom
  const slot = plotW / Math.max(1, days.length)
  const total = days.reduce((n, d) => n + d.prompts, 0)
  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${total} richieste negli ultimi ${days.length} giorni`}>
        {[0, 1, 2, 3, 4].map(i => {
          const y = PAD.top + plotH - (plotH * i) / 4
          return (
            <g key={i}>
              <line className="chart-grid" x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} />
              <text className="chart-label" x={PAD.left - 8} y={y} textAnchor="end" dominantBaseline="middle">
                {step * i}
              </text>
            </g>
          )
        })}
        {days.map((d, i) => {
          const h = (d.prompts / top) * plotH
          const isToday = i === days.length - 1
          const date = new Date(`${d.day}T12:00:00`)
          return (
            <g key={d.day}>
              <rect
                className={isToday ? 'chart-bar is-today' : 'chart-bar'}
                x={PAD.left + i * slot + slot * 0.18}
                y={PAD.top + plotH - Math.max(h, d.prompts > 0 ? 2 : 0)}
                width={slot * 0.64}
                height={Math.max(h, d.prompts > 0 ? 2 : 0)}
                rx={2}
              >
                <title>{`${date.toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short' })}: ${d.prompts} richieste`}</title>
              </rect>
              {(i % 7 === (days.length - 1) % 7 || isToday) && (
                <text className="chart-label" x={PAD.left + i * slot + slot / 2} y={H - 6} textAnchor="middle">
                  {isToday ? 'oggi' : date.toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })}
                </text>
              )}
            </g>
          )
        })}
      </svg>
    </figure>
  )
}
