// L'ossatura: barra laterale con le sezioni, ricerca rapida (Ctrl+K) e la sezione scelta, tenuta nell'indirizzo (#ufficio).
import { useCallback, useEffect, useRef, useState } from 'react'

import { call, useLive, type Brain, type Catalog, type Corse as CorseData, type Correzione, type History as HistoryData, type SearchHit, type Approval } from './api'
import { History, type ChatRef } from './pages/History'
import { Office } from './pages/Office'
import { Overview } from './pages/Overview'
import { Projects } from './pages/Projects'
import { Skills } from './pages/Skills'
import { Mcp } from './pages/Mcp'
import { Approvazioni } from './pages/Approvazioni'
import { Corse } from './pages/Corse'
import { Biblioteca } from './pages/Biblioteca'
import { Graph } from './pages/Graph'
import { Idee } from './pages/Idee'
import { Prompt } from './pages/Prompt'
import { Salute } from './pages/Salute'
import { NoteReader } from './parts/NoteReader'
import { Palette, type PaletteItem } from './parts/Palette'
import { Icon, useNotice } from './parts/ui'
import { Voce } from './parts/Voce'

export const PAGES = [
  { id: 'panoramica', label: 'Panoramica', icon: 'overview' },
  { id: 'progetti', label: 'Progetti', icon: 'projects' },
  { id: 'ufficio', label: 'Ufficio', icon: 'office' },
  { id: 'corse', label: 'Corse', icon: 'play' },
  { id: 'approvazioni', label: 'Approvazioni', icon: 'shield' },
  { id: 'cronologia', label: 'Cronologia', icon: 'chat' },
  { id: 'skill', label: 'Skill', icon: 'skills' },
  { id: 'mcp', label: 'MCP', icon: 'mcp' },
  { id: 'idee', label: 'Idee', icon: 'idea' },
  { id: 'grafo', label: 'Grafo', icon: 'graph' },
  { id: 'biblioteca', label: 'Biblioteca', icon: 'book' },
  { id: 'salute', label: 'Salute', icon: 'check' },
  { id: 'prompt', label: 'Prompt di sistema', icon: 'prompt' },
] as const
export type PageId = (typeof PAGES)[number]['id']

const pageFromHash = (): PageId => {
  const id = location.hash.slice(1)
  return PAGES.some(p => p.id === id) ? (id as PageId) : 'panoramica'
}

export interface Reading {
  path: string
  title: string
  edit?: boolean
}

export function App() {
  const [page, setPage] = useState<PageId>(pageFromHash)
  const [reading, setReading] = useState<Reading>()
  const [isPaletteOpen, setPaletteOpen] = useState(false)
  const [project, setProject] = useState<string>()
  const [chat, setChat] = useState<ChatRef>()
  const [centro, setCentro] = useState<string>()
  const brain = useLive<Brain>('/api/brain', 'brain', 300)
  const catalog = useLive<Catalog>('/api/catalog', 'catalog')
  // Senza una sessione di Claude Code il server risponde `ready: false` e niente elenchi: le pagine lo trattano come "non c'è".
  const session = catalog.data?.ready ? catalog.data : undefined
  // La cronologia si rilegge quando l'Ufficio si ferma per 3 secondi: Claude ha finito di scrivere nel file.
  const chats = useLive<HistoryData>('/api/history', 'office', 3000)
  const notice = useLive<{ text: string; ok: boolean; seq: number }>('/api/notice', 'notice')
  const show = useNotice()
  /** L'ultimo avviso della mod già visto: quello presente all'apertura non si ripete. */
  const lastNotice = useRef<number>(undefined)
  /** Come `lastNotice`, per l'esito delle azioni sul catalogo (il salvataggio di un subagent). */
  const lastCatalog = useRef<number>(undefined)
  // Stabile: NoteReader la usa come dipendenza, e una funzione nuova a ogni render ricaricherebbe la nota.
  const closeReading = useCallback(() => setReading(undefined), [])

  useEffect(() => {
    const n = notice.data
    if (!n) return
    if (lastNotice.current !== undefined && n.seq !== lastNotice.current && n.text !== '') show(n.text, !n.ok)
    lastNotice.current = n.seq
  }, [notice.data, show])

  useEffect(() => {
    const c = catalog.data
    if (!c) return
    if (lastCatalog.current !== undefined && c.seq !== lastCatalog.current && c.message !== '') show(c.message, !c.ok)
    lastCatalog.current = c.seq
  }, [catalog.data, show])

  useEffect(() => {
    const err = brain.error ?? catalog.error
    if (err) show(err, true)
  }, [brain.error, catalog.error, show])

  const go = useCallback((id: PageId) => {
    setPage(id)
    history.replaceState(null, '', `#${id}`)
  }, [])

  const openChat = useCallback(
    (ref: ChatRef) => {
      setChat(ref)
      setReading(undefined)
      go('cronologia')
    },
    [go],
  )
  const showInGraph = useCallback(
    (path: string) => {
      setCentro(path)
      setReading(undefined)
      go('grafo')
    },
    [go],
  )

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen(open => !open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  /** La ricerca nel testo delle note: l'indice del server, non l'elenco già in pagina. */
  const searchText = useCallback(
    async (query: string): Promise<PaletteItem[]> => {
      const { hits } = await call<{ hits: SearchHit[] }>('GET', `/api/search?q=${encodeURIComponent(query)}`)
      return hits.map(h => ({ key: `n-${h.path}`, label: h.title, hint: h.snippet, run: () => setReading({ path: h.path, title: h.title }) }))
    },
    [],
  )

  const items: PaletteItem[] = [
    ...PAGES.map(p => ({ key: `p-${p.id}`, label: p.label, hint: 'Sezione', run: () => go(p.id) })),
    ...(brain.data?.projects ?? []).map(p => ({ key: `pr-${p.name}`, label: p.name, hint: 'Progetto', run: () => (setProject(p.name), go('progetti')) })),
    ...(brain.data ? [...brain.data.utente, ...brain.data.projects.flatMap(p => p.notes)] : []).map(n => ({
      key: `n-${n.path}`,
      label: n.title,
      hint: n.path,
      run: () => setReading({ path: n.path, title: n.title }),
    })),
    ...(session?.skills ?? []).map(s => ({ key: `s-${s.path}`, label: s.name, hint: `Skill · ${s.plugin ?? s.origin}`, run: () => go('skill') })),
    ...(chats.data?.sessions ?? []).slice(0, 100).map(s => ({
      key: `c-${s.project}/${s.id}`,
      label: s.title,
      hint: `Chat · ${s.folder}`,
      run: () => (setChat({ project: s.project, id: s.id }), go('cronologia')),
    })),
    ...(session?.agents ?? []).map(a => ({ key: `a-${a.scope}-${a.file}`, label: a.name, hint: 'Subagent', run: () => go('ufficio') })),
  ]

  const pending = useLive<{ approvals: Approval[] }>('/api/approvals', 'approvals')
  const runs = useLive<CorseData>('/api/runs', 'runs')
  const correzioni = useLive<{ correzioni: Correzione[] }>('/api/correzioni', 'storico', 500)
  const daLeggere = (correzioni.data?.correzioni ?? []).filter(c => c.stato === 'proposta').length
  const inCorso = (runs.data?.runs ?? []).filter(r => r.stato === 'in-corso').length
  const running = (session?.running ?? []).filter(a => a.status === 'running').length
  const counts: Partial<Record<PageId, number | undefined>> = {
    progetti: brain.data?.projects.length,
    ufficio: running > 0 ? running : undefined,
    corse: inCorso > 0 ? inCorso : undefined,
    approvazioni: (pending.data?.approvals.length ?? 0) + daLeggere > 0 ? (pending.data?.approvals.length ?? 0) + daLeggere : undefined,
    skill: session?.skills.length,
    mcp: session?.mcp.length,
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <span className="brand-name">Cervello</span>
        </div>
        <button type="button" className="search-button" onClick={() => setPaletteOpen(true)}>
          <Icon name="search" />
          <span>Cerca</span>
          <kbd>Ctrl K</kbd>
        </button>
        <nav aria-label="Sezioni">
          {PAGES.map(p => (
            <button key={p.id} type="button" className="nav-row" aria-current={page === p.id ? 'page' : undefined} onClick={() => go(p.id)}>
              <Icon name={p.icon} />
              <span>{p.label}</span>
              {counts[p.id] !== undefined && <span className="nav-count">{counts[p.id]}</span>}
            </button>
          ))}
        </nav>
        <footer className="sidebar-foot">
          <Voce approvazioni={pending.data?.approvals} corse={runs.data?.runs} />
          <label className="check">
            <input
              type="checkbox"
              checked={catalog.data?.autostart ?? true}
              disabled={!catalog.data?.ready}
              onChange={event => void call('POST', '/api/autostart', { on: event.target.checked }).catch((err: Error) => show(err.message, true))}
            />
            <span>Apri il sito all’avvio di Claude</span>
          </label>
          <p className="meta">Solo su questo computer</p>
        </footer>
      </aside>

      <main className="content">
        {page === 'panoramica' && (
          <Overview brain={brain.data} catalog={session} history={chats.data} go={go} openChat={ref => (setChat(ref), go('cronologia'))} />
        )}
        {page === 'progetti' && <Projects brain={brain.data} selected={project} onSelect={setProject} onRead={setReading} reload={brain.reload} />}
        {page === 'ufficio' && <Office catalog={session} />}
        {page === 'cronologia' && <History history={chats.data} error={chats.error} selected={chat} onSelect={setChat} reload={chats.reload} />}
        {page === 'skill' && <Skills catalog={session} />}
        {page === 'mcp' && <Mcp catalog={session} />}
        {page === 'biblioteca' && <Biblioteca />}
        {page === 'grafo' && <Graph onRead={setReading} onSession={openChat} centro={centro} onCentro={setCentro} />}
        {page === 'corse' && <Corse brain={brain.data} />}
        {page === 'approvazioni' && <Approvazioni />}
        {page === 'idee' && <Idee brain={brain.data} onRead={setReading} />}
        {page === 'salute' && <Salute onRead={setReading} />}
        {page === 'prompt' && <Prompt brain={brain.data} reload={brain.reload} />}
      </main>

      {isPaletteOpen && <Palette items={items} searchText={searchText} onClose={() => setPaletteOpen(false)} />}
      {reading && <NoteReader reading={reading} onClose={closeReading} onSaved={brain.reload} onOpen={setReading} onSession={openChat} onGraph={showInGraph} />}
    </div>
  )
}
