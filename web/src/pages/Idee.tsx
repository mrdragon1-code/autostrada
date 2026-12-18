// Le idee: note con `type: idea`, valutate con valore, sforzo, rischio e confidenza. Quattro viste sugli stessi dati
// (triage, tabella, kanban, matrice). Il punteggio si calcola qui e non si scrive nel file.
import { useEffect, useMemo, useState } from 'react'

import { IDEA_STATES, call, score, useLive, type Brain, type Idea } from '../api'
import type { Reading } from '../App'
import { Dialog, Empty, useNotice } from '../parts/ui'

type View = 'triage' | 'tabella' | 'kanban' | 'matrice'
const VIEWS: { id: View; label: string }[] = [
  { id: 'triage', label: 'Triage' },
  { id: 'tabella', label: 'Tabella' },
  { id: 'kanban', label: 'Kanban' },
  { id: 'matrice', label: 'Matrice' },
]
const LEVELS = [1, 2, 3, 4, 5]
const CONFIDENCES = [0.5, 0.8, 1]
const fmt = (n: number) => n.toFixed(1).replace('.', ',')

export function Idee({ brain, onRead }: { brain?: Brain; onRead: (reading: Reading) => void }) {
  const live = useLive<{ ideas: Idea[] }>('/api/ideas', 'brain', 300)
  const show = useNotice()
  const [view, setView] = useState<View>('triage')
  const [open, setOpen] = useState<string>()
  const ideas = live.data?.ideas
  const ranked = useMemo(() => [...(ideas ?? [])].sort((a, b) => score(b) - score(a)), [ideas])
  const current = ideas?.find(i => i.path === open)

  const change = async (idea: Idea, patch: Partial<Omit<Idea, 'path'>>): Promise<boolean> => {
    try {
      await call('POST', '/api/ideas', { path: idea.path, ...patch })
      live.reload()
      return true
    } catch (err) {
      show((err as Error).message, true)
      return false
    }
  }

  return (
    <section className="page">
      <header className="page-head">
        <h1>Idee</h1>
        <p className="lead">Dalle idee grezze ai progetti: si valutano, si ordinano e si scelgono</p>
      </header>

      <NewIdea brain={brain} onCreated={live.reload} />

      <div className="idea-tabs" role="group" aria-label="Vista">
        {VIEWS.map(v => (
          <button key={v.id} type="button" aria-pressed={view === v.id} onClick={() => setView(v.id)}>
            {v.label}
          </button>
        ))}
      </div>

      {live.error ? (
        <Empty>{live.error}</Empty>
      ) : ideas === undefined ? (
        <Empty>Leggo le idee…</Empty>
      ) : ideas.length === 0 ? (
        <Empty>Nessuna idea ancora. Scrivine una qui sopra, oppure aggiungi `type: idea` al frontmatter di una nota</Empty>
      ) : (
        <>
          {view === 'triage' && <Triage ideas={ranked.filter(i => i.stato === 'grezza')} change={change} openIdea={setOpen} />}
          {view === 'tabella' && <Table ideas={ranked} change={change} openIdea={setOpen} />}
          {view === 'kanban' && <Kanban ideas={ranked} change={change} openIdea={setOpen} />}
          {view === 'matrice' && <Matrix ideas={ranked} openIdea={setOpen} />}
        </>
      )}

      {current && <Detail idea={current} onClose={() => setOpen(undefined)} onSave={patch => change(current, patch).then(ok => ok && setOpen(undefined))} onRead={onRead} />}
    </section>
  )
}

function NewIdea({ brain, onCreated }: { brain?: Brain; onCreated: () => void }) {
  const show = useNotice()
  const [title, setTitle] = useState('')
  const [problema, setProblema] = useState('')
  const [project, setProject] = useState('')
  const create = async () => {
    try {
      await call('POST', '/api/ideas/new', { title, problema, project })
      setTitle('')
      setProblema('')
      onCreated()
    } catch (err) {
      show((err as Error).message, true)
    }
  }
  return (
    <form
      className="card-form"
      onSubmit={event => {
        event.preventDefault()
        void create()
      }}
    >
      <label>
        <span>Nuova idea</span>
        <input value={title} maxLength={120} placeholder="Titolo" onChange={e => setTitle(e.target.value)} />
      </label>
      <label>
        <span>Dove</span>
        <select value={project} onChange={e => setProject(e.target.value)}>
          <option value="">Mie (utente)</option>
          {(brain?.projects ?? []).map(p => (
            <option key={p.name} value={p.name}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label className="is-wide">
        <span>Che problema risolve</span>
        <input value={problema} maxLength={200} onChange={e => setProblema(e.target.value)} />
      </label>
      <button type="submit" className="primary" disabled={title.trim() === ''}>
        Aggiungi
      </button>
    </form>
  )
}

interface ViewProps {
  ideas: Idea[]
  change: (idea: Idea, patch: Partial<Omit<Idea, 'path'>>) => Promise<boolean>
  openIdea: (path: string) => void
}

function StateSelect({ idea, change }: { idea: Idea; change: ViewProps['change'] }) {
  return (
    <select aria-label={`Stato di ${idea.title}`} value={idea.stato} onChange={e => void change(idea, { stato: e.target.value as Idea['stato'] })}>
      {IDEA_STATES.map(s => (
        <option key={s}>{s}</option>
      ))}
    </select>
  )
}

/** Le idee grezze una alla volta, dalla più promettente: 1 valuta, 2 scarta, 3 rimanda. */
function Triage({ ideas, change, openIdea }: ViewProps) {
  const first = ideas[0]
  useEffect(() => {
    if (!first) return
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || (event.target as HTMLElement).closest('input, select, textarea, dialog')) return
      const next = { '1': 'valutazione', '2': 'scartata', '3': 'in-pausa' }[event.key] as Idea['stato'] | undefined
      if (next) void change(first, { stato: next })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [first, change])

  if (!first) return <Empty>Niente da smistare: nessuna idea grezza</Empty>
  return (
    <article className="panel idea-triage">
      <p className="meta">
        {ideas.length} da smistare · {first.project || 'utente'}
      </p>
      <h2>{first.title}</h2>
      <p className="lead">{first.problema || 'Nessun problema descritto'}</p>
      <div className="detail-actions">
        <button type="button" className="primary" onClick={() => void change(first, { stato: 'valutazione' })}>
          Valuta <kbd>1</kbd>
        </button>
        <button type="button" onClick={() => void change(first, { stato: 'scartata' })}>
          Scarta <kbd>2</kbd>
        </button>
        <button type="button" onClick={() => void change(first, { stato: 'in-pausa' })}>
          Rimanda <kbd>3</kbd>
        </button>
        <button type="button" className="link" onClick={() => openIdea(first.path)}>
          Apri
        </button>
      </div>
    </article>
  )
}

function Table({ ideas, change, openIdea }: ViewProps) {
  return (
    <div className="table-scroll">
      <table className="table">
        <caption className="meta">Ordinate per punteggio (valore × confidenza ÷ sforzo)</caption>
        <thead>
          <tr>
            <th>Idea</th>
            <th>Stato</th>
            <th className="num">Valore</th>
            <th className="num">Sforzo</th>
            <th className="num">Rischio</th>
            <th className="num">Punteggio</th>
            <th>Prossimo passo</th>
          </tr>
        </thead>
        <tbody>
          {ideas.map(i => (
            <tr key={i.path}>
              <td>
                <button type="button" className="row-link" onClick={() => openIdea(i.path)}>
                  {i.title}
                </button>
              </td>
              <td>
                <StateSelect idea={i} change={change} />
              </td>
              <td className="num">{i.valore}</td>
              <td className="num">{i.sforzo}</td>
              <td className="num">{i.rischio}</td>
              <td className="num">{fmt(score(i))}</td>
              <td className="muted">{i.prossimoPasso || '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Kanban({ ideas, change, openIdea }: ViewProps) {
  return (
    <div className="kanban">
      {IDEA_STATES.map(state => {
        const column = ideas.filter(i => i.stato === state)
        return (
          <section key={state} className="kanban-col" aria-label={`${state}, ${column.length}`}>
            <h3 className="sub-title">
              {state} <span className="meta">{column.length}</span>
            </h3>
            {column.map(i => (
              <article key={i.path} className="idea-card">
                <button type="button" className="row-link" onClick={() => openIdea(i.path)}>
                  <strong>{i.title}</strong>
                </button>
                <span className="meta">punteggio {fmt(score(i))}</span>
                <StateSelect idea={i} change={change} />
              </article>
            ))}
          </section>
        )
      })}
    </div>
  )
}

const CELL = 64
const PAD = 40
const SIZE = PAD + CELL * 5

/** Sforzo in orizzontale, valore in verticale: in alto a sinistra le vittorie facili. La tabella è la stessa cosa a parole. */
function Matrix({ ideas, openIdea }: { ideas: Idea[]; openIdea: (path: string) => void }) {
  const active = ideas.filter(i => i.stato !== 'scartata' && i.stato !== 'fatta')
  const seen = new Map<string, number>()
  return (
    <div className="panel matrix">
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role="group" aria-label="Matrice valore e sforzo">
        {LEVELS.map(n => (
          <g key={n}>
            <text className="matrix-axis" x={PAD + (n - 0.5) * CELL} y={SIZE - 8} textAnchor="middle">
              {n}
            </text>
            <text className="matrix-axis" x={PAD - 10} y={(5 - n + 0.5) * CELL + 4} textAnchor="end">
              {n}
            </text>
          </g>
        ))}
        <rect className="matrix-win" x={PAD} y={0} width={CELL * 2.5} height={CELL * 2.5} />
        <rect className="matrix-frame" x={PAD} y={0} width={CELL * 5} height={CELL * 5} />
        <text className="matrix-label" x={PAD + 8} y={18}>
          Vittorie facili
        </text>
        <text className="matrix-label" x={SIZE - 8} y={18} textAnchor="end">
          Scommesse
        </text>
        <text className="matrix-label" x={PAD + 8} y={CELL * 5 - 8}>
          Riempitivi
        </text>
        <text className="matrix-label" x={SIZE - 8} y={CELL * 5 - 8} textAnchor="end">
          Da evitare
        </text>
        {active.map(i => {
          const key = `${i.sforzo}-${i.valore}`
          const n = seen.get(key) ?? 0
          seen.set(key, n + 1)
          const x = PAD + (i.sforzo - 0.5) * CELL + (n % 3) * 14 - 14
          const y = (5 - i.valore + 0.5) * CELL + Math.floor(n / 3) * 14
          return (
            <g
              key={i.path}
              className="matrix-dot"
              role="button"
              tabIndex={0}
              aria-label={`${i.title}: valore ${i.valore}, sforzo ${i.sforzo}`}
              onClick={() => openIdea(i.path)}
              onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), openIdea(i.path))}
            >
              <circle cx={x} cy={y} r={7} />
              <title>{i.title}</title>
            </g>
          )
        })}
      </svg>
      <p className="meta">Orizzontale: sforzo (1 poco, 5 molto). Verticale: valore. Le scartate e le finite non compaiono. L’elenco completo è nella Tabella.</p>
    </div>
  )
}

function Detail({ idea, onClose, onSave, onRead }: { idea: Idea; onClose: () => void; onSave: (patch: Partial<Omit<Idea, 'path'>>) => Promise<unknown>; onRead: (reading: Reading) => void }) {
  const [draft, setDraft] = useState({ ...idea, dipende: idea.dipendeDa.join(', ') })
  const set = <K extends keyof typeof draft>(key: K, value: (typeof draft)[K]) => setDraft(d => ({ ...d, [key]: value }))
  const level = (key: 'valore' | 'sforzo' | 'rischio', label: string) => (
    <label>
      <span>{label}</span>
      <select value={draft[key]} onChange={e => set(key, Number(e.target.value))}>
        {LEVELS.map(n => (
          <option key={n}>{n}</option>
        ))}
      </select>
    </label>
  )
  return (
    <Dialog title={idea.title} onClose={onClose} wide>
      <div className="card-form">
        <label>
          <span>Stato</span>
          <select value={draft.stato} onChange={e => set('stato', e.target.value as Idea['stato'])}>
            {IDEA_STATES.map(s => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Confidenza</span>
          <select value={draft.confidenza} onChange={e => set('confidenza', Number(e.target.value))}>
            {CONFIDENCES.map(n => (
              <option key={n} value={n}>
                {String(n).replace('.', ',')}
              </option>
            ))}
          </select>
        </label>
        {level('valore', 'Valore')}
        {level('sforzo', 'Sforzo')}
        {level('rischio', 'Rischio')}
        <p className="meta">Punteggio {fmt(score(draft))}</p>
        <label className="is-wide">
          <span>Problema</span>
          <input value={draft.problema} maxLength={200} onChange={e => set('problema', e.target.value)} />
        </label>
        <label className="is-wide">
          <span>Prossimo passo</span>
          <input value={draft.prossimoPasso} maxLength={200} onChange={e => set('prossimoPasso', e.target.value)} />
        </label>
        <label className="is-wide">
          <span>Dipende da (titoli di note, separati da virgola)</span>
          <input value={draft.dipende} onChange={e => set('dipende', e.target.value)} />
        </label>
      </div>
      <p className="meta">
        {idea.path}
        {idea.rivista && ` · rivista il ${idea.rivista}`}
      </p>
      <footer className="dialog-actions">
        <button type="button" onClick={() => (onClose(), onRead({ path: idea.path, title: idea.title }))}>
          Apri la nota
        </button>
        <button
          type="button"
          className="primary"
          onClick={() =>
            void onSave({
              stato: draft.stato,
              valore: draft.valore,
              sforzo: draft.sforzo,
              rischio: draft.rischio,
              confidenza: draft.confidenza,
              problema: draft.problema,
              prossimoPasso: draft.prossimoPasso,
              dipendeDa: draft.dipende
                .split(',')
                .map(n => n.trim())
                .filter(Boolean),
            })
          }
        >
          Salva
        </button>
      </footer>
    </Dialog>
  )
}
