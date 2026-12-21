// I progetti del cervello: tabella a sinistra, scheda e note del progetto scelto a destra.
import { useMemo, useState } from 'react'

import type { Reading } from '../App'
import { call, day, type Brain, type Note } from '../api'
import { Dialog, Empty, Icon, useNotice } from '../parts/ui'
import { Controlli } from './Controlli'
import { PianoCompiti } from './PianoCompiti'

const STATI = ['attivo', 'in pausa', 'idea', 'finito']
const PRIORITA = ['alta', 'media', 'bassa']
const GROUPS: [string, string][] = [
  ['memoria', 'Memoria di Claude (copia)'],
  ['note', 'Note'],
  ['piani', 'Piani approvati'],
]
/** Il nome delle note valide in ogni progetto. */
const USER = ''
const ORDER: Record<string, number> = { alta: 0, media: 1, bassa: 2 }

interface Props {
  brain?: Brain
  selected?: string
  onSelect: (name: string) => void
  onRead: (r: Reading) => void
  reload: () => Promise<void>
}

export function Projects({ brain, selected, onSelect, onRead, reload }: Props) {
  const [filter, setFilter] = useState('')
  const projects = useMemo(() => {
    const f = filter.trim().toLowerCase()
    return [...(brain?.projects ?? [])]
      .filter(p => f === '' || p.name.toLowerCase().includes(f) || p.tag.some(t => t.toLowerCase().includes(f)))
      .sort((a, b) => (ORDER[a.priorita] ?? 1) - (ORDER[b.priorita] ?? 1) || b.ultimaAttivita.localeCompare(a.ultimaAttivita))
  }, [brain, filter])

  return (
    <section className="page">
      <header className="page-head">
        <h1>Progetti</h1>
        <p className="lead">Ogni progetto ha la sua scheda, le note e i piani approvati</p>
      </header>
      <div className="master-detail">
        <section className="panel">
          <label className="field-inline">
            <Icon name="search" />
            <input type="search" value={filter} placeholder="Filtra per nome o tag" aria-label="Filtra i progetti" onChange={e => setFilter(e.target.value)} />
          </label>
          <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Progetto</th>
                <th>Stato</th>
                <th>Priorità</th>
                <th>Ultima attività</th>
                <th className="num">Note</th>
              </tr>
            </thead>
            <tbody>
              {(filter === '' || 'note dell utente'.includes(filter.toLowerCase())) && (
                <tr aria-selected={selected === USER} onClick={() => onSelect(USER)}>
                  <td>Note dell’utente</td>
                  <td className="muted" colSpan={3}>
                    valgono in ogni progetto
                  </td>
                  <td className="num">{brain?.utente.length ?? '–'}</td>
                </tr>
              )}
              {projects.map(p => (
                <tr key={p.name} aria-selected={selected === p.name} onClick={() => onSelect(p.name)}>
                  <td>
                    <button type="button" className="row-link" onClick={() => onSelect(p.name)}>
                      {p.name}
                    </button>
                    {p.tag.length > 0 && <span className="tags">{p.tag.join(' · ')}</span>}
                  </td>
                  <td>
                    <span className={`status is-${STATI.includes(p.stato) ? p.stato.replace(' ', '-') : 'altro'}`}>{p.stato}</span>
                  </td>
                  <td className="muted">{p.priorita}</td>
                  <td className="meta">{p.ultimaAttivita}</td>
                  <td className="num">{p.notes.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          {brain && projects.length === 0 && filter !== '' && <Empty>Nessun progetto per “{filter}”</Empty>}
        </section>
        <Detail key={selected ?? "nessuno"} brain={brain} selected={selected} onRead={onRead} reload={reload} />
      </div>
    </section>
  )
}

function Detail({ brain, selected, onRead, reload }: Omit<Props, 'onSelect'>) {
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [isCreating, setCreating] = useState(false)
  const [isConfirming, setConfirming] = useState(false)
  const show = useNotice()
  if (!brain || selected === undefined) {
    return (
      <aside className="panel detail">
        <Empty>Scegli un progetto per vedere la scheda e le note</Empty>
      </aside>
    )
  }
  const isUser = selected === USER
  const project = isUser ? undefined : brain.projects.find(p => p.name === selected)
  const notes = isUser ? brain.utente : (project?.notes ?? [])
  const chosen = notes.filter(n => checked.has(n.path))

  const toggle = (note: Note) =>
    setChecked(prev => {
      const next = new Set(prev)
      if (next.has(note.path)) next.delete(note.path)
      else next.add(note.path)
      return next
    })

  const trash = async () => {
    try {
      const result = await call<{ moved: string[]; cestino: string }>('POST', '/api/delete', { paths: chosen.map(n => n.path) })
      setChecked(new Set())
      setConfirming(false)
      show(`${result.moved.length} note spostate in ${result.cestino}`)
      await reload()
    } catch (err) {
      show((err as Error).message, true)
    }
  }

  const list = (items: Note[]) => (
    <ul className="note-list">
      {[...items]
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .map(n => (
          <li key={n.path}>
            {n.deletable ? (
              <input type="checkbox" checked={checked.has(n.path)} onChange={() => toggle(n)} aria-label={`Seleziona ${n.title}`} />
            ) : (
              <span className="check-slot" />
            )}
            <button type="button" className="row-link" title={n.description || n.title} onClick={() => onRead({ path: n.path, title: n.title })}>
              {n.title}
            </button>
            <span className="meta">{day(n.mtimeMs)}</span>
          </li>
        ))}
    </ul>
  )

  return (
    <aside className="panel detail" key={selected}>
      {isUser ? (
        <header className="detail-head">
          <h2>Note dell’utente</h2>
          <p className="muted">Preferenze e regole che valgono in tutti i progetti</p>
        </header>
      ) : project ? (
        <>
          <header className="detail-head">
            <h2>{project.name}</h2>
            <code className="meta">{project.cartella || 'cartella sconosciuta'}</code>
          </header>
          <CardForm key={project.name} project={project.name} stato={project.stato} priorita={project.priorita} tag={project.tag} reload={reload} />
        </>
      ) : (
        <Empty>Il progetto non c’è più</Empty>
      )}
      {isUser
        ? list(notes)
        : GROUPS.map(([kind, label]) => {
            const group = notes.filter(n => n.kind === kind)
            return group.length === 0 ? null : (
              <section key={kind} className="note-group">
                <h3 className="sub-title">
                  {label} <span className="meta">{group.length}</span>
                </h3>
                {list(group)}
              </section>
            )
          })}
      {notes.length === 0 && <Empty>Ancora nessuna nota</Empty>}
      {project && <Controlli progetto={project.name} />}
      {project && <PianoCompiti key={project.name} progetto={project.name} />}
      <footer className="detail-actions">
        <button type="button" onClick={() => setCreating(true)}>
          <Icon name="plus" /> Nuova nota
        </button>
        <button type="button" className="danger" disabled={chosen.length === 0} onClick={() => setConfirming(true)}>
          <Icon name="trash" /> {chosen.length === 0 ? 'Sposta nel cestino' : `Sposta nel cestino (${chosen.length})`}
        </button>
      </footer>
      {isCreating && <NewNote project={isUser ? USER : selected} onClose={() => setCreating(false)} onCreated={onRead} reload={reload} />}
      {isConfirming && (
        <Dialog title={`Spostare ${chosen.length === 1 ? '1 nota' : `${chosen.length} note`} nel cestino?`} onClose={() => setConfirming(false)}>
          <p>
            Le note vanno in .cestino del cervello e si possono recuperare da lì.
            {chosen.some(n => n.kind === 'memoria') && ' Per le copie della memoria va nel cestino anche l’originale di Claude Code, che così smette di ricordarle.'}
          </p>
          <ul className="plain-list">
            {chosen.map(n => (
              <li key={n.path}>
                {n.title} <span className="meta">{n.path}</span>
              </li>
            ))}
          </ul>
          <footer className="dialog-actions">
            <button type="button" autoFocus onClick={() => setConfirming(false)}>
              Annulla
            </button>
            <button type="button" className="danger" onClick={() => void trash()}>
              Sposta nel cestino
            </button>
          </footer>
        </Dialog>
      )}
    </aside>
  )
}

function CardForm({ project, stato, priorita, tag, reload }: { project: string; stato: string; priorita: string; tag: string[]; reload: () => Promise<void> }) {
  const [s, setS] = useState(stato)
  const [p, setP] = useState(priorita)
  const [t, setT] = useState(tag.join(', '))
  const show = useNotice()
  const save = async () => {
    try {
      await call('POST', '/api/card', { project, stato: s, priorita: p, tag: t.split(',').map(x => x.trim()).filter(Boolean) })
      show('Scheda salvata')
      await reload()
    } catch (err) {
      show((err as Error).message, true)
    }
  }
  return (
    <div className="card-form">
      <label>
        <span>Stato</span>
        <select value={s} onChange={e => setS(e.target.value)}>
          {STATI.map(x => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      <label>
        <span>Priorità</span>
        <select value={p} onChange={e => setP(e.target.value)}>
          {PRIORITA.map(x => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      <label className="is-wide">
        <span>Tag</span>
        <input value={t} placeholder="es. web, cliente" onChange={e => setT(e.target.value)} />
      </label>
      <button type="button" onClick={() => void save()}>
        Salva la scheda
      </button>
    </div>
  )
}

function NewNote({ project, onClose, onCreated, reload }: { project: string; onClose: () => void; onCreated: (r: Reading) => void; reload: () => Promise<void> }) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const show = useNotice()
  const create = async () => {
    try {
      const { path } = await call<{ path: string }>('POST', '/api/note/new', { project, title, description })
      onClose()
      await reload()
      onCreated({ path, title, edit: true })
    } catch (err) {
      show((err as Error).message, true)
    }
  }
  return (
    <Dialog title="Nuova nota" onClose={onClose}>
      <form
        className="form"
        onSubmit={e => {
          e.preventDefault()
          void create()
        }}
      >
        <p className="muted">{project === USER ? 'In utente/: vale in tutti i progetti' : `In progetti/${project}/note/`}</p>
        <label>
          <span>Titolo</span>
          <input required maxLength={120} value={title} autoFocus onChange={e => setTitle(e.target.value)} />
        </label>
        <label>
          <span>Descrizione</span>
          <input maxLength={300} value={description} onChange={e => setDescription(e.target.value)} />
          <small className="muted">Una riga: aiuta Claude a trovarla</small>
        </label>
        <footer className="dialog-actions">
          <button type="button" onClick={onClose}>
            Annulla
          </button>
          <button type="submit" className="primary">
            Crea la nota
          </button>
        </footer>
      </form>
    </Dialog>
  )
}
