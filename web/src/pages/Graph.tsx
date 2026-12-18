// Il grafo del cervello: progetti, note e sessioni, con i collegamenti scritti e quelli dedotti dal testo. Il disegno è quello di graph.js
// (canvas); qui i filtri per tipo di collegamento, la vista locale a uno o due salti attorno a una nota e il motivo di ogni collegamento.
import { useEffect, useMemo, useRef, useState } from 'react'

import type { Reading } from '../App'
import { day, useLive, type ArcoGrafo, type DatiGrafo, type NodoGrafo } from '../api'
import { COLORE_NODO, descriviArco, descriviCollegata, GRUPPI, TUTTI_I_GRUPPI, uriObsidian, vista } from '../grafo'
import { createGraph } from '../graph.js'
import { Empty } from '../parts/ui'
import type { ChatRef } from './History'

const LEGEND: [string, string][] = [
  ['progetto', 'Progetto'],
  ['memoria', 'Memoria di Claude'],
  ['note', 'Note'],
  ['piani', 'Piani'],
  ['utente', 'Note dell’utente'],
  ['sessione', 'Sessione di Claude Code'],
  ['vault', 'Vault di Obsidian'],
  ['obsidian', 'Nota di Obsidian'],
]

type Disegno = { update: (data: { nodi: NodoGrafo[]; archi: ArcoGrafo[] }, opzioni?: { centro?: string; etichette?: boolean; inquadra?: boolean }) => void; destroy: () => void }

export function Graph({ onRead, onSession, centro, onCentro }: { onRead: (r: Reading) => void; onSession: (ref: ChatRef) => void; centro?: string; onCentro: (id?: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const graph = useRef<Disegno | undefined>(undefined)
  const pick = useRef<(node: { id: string; path?: string; label: string; sessione?: { slug: string; id: string }; obsidian?: string }) => void>(() => undefined)
  const dati = useLive<DatiGrafo>('/api/grafo', 'brain', 300)
  const [gruppi, setGruppi] = useState<ReadonlySet<string>>(TUTTI_I_GRUPPI)
  const [salti, setSalti] = useState(1)
  const [evidenza, setEvidenza] = useState('')
  const labels = useRef(new Map<string, string>())

  const mostrato = useMemo(() => (dati.data ? vista(dati.data, gruppi, centro, salti) : undefined), [dati.data, gruppi, centro, salti])
  const inLocale = centro !== undefined && dati.data?.nodi.some(n => n.id === centro) === true
  pick.current = node => {
    if (node.path) onRead({ path: node.path, title: node.label })
    else if (node.sessione) onSession({ project: node.sessione.slug, id: node.sessione.id })
    // Una nota di Obsidian non si apre qui: si mette al centro, e da lì un collegamento la apre in Obsidian.
    else if (node.obsidian) onCentro(node.id)
  }

  useEffect(() => {
    if (!canvas.current) return
    graph.current = createGraph(
      canvas.current,
      (node: { id: string; path?: string; label: string; sessione?: { slug: string; id: string }; obsidian?: string }) => pick.current(node),
      (arco?: ArcoGrafo) => setEvidenza(arco ? descriviArco(arco, labels.current.get(arco.da) ?? arco.da, labels.current.get(arco.a) ?? arco.a) : ''),
    )
    return () => {
      graph.current?.destroy()
      graph.current = undefined
    }
  }, [])

  // Cambiando centro o salti la vista si rimette in quadro; cambiando solo i dati o i filtri resta dov'è.
  // Ogni evento del cervello dà un oggetto nuovo: se la vista è uguale non si ridisegna, perché le posizioni si rimetterebbero in moto.
  const vistaPrecedente = useRef('')
  const disegnata = useRef('')
  useEffect(() => {
    if (!mostrato || !dati.data) return
    labels.current = new Map(dati.data.nodi.map(n => [n.id, n.label]))
    const chiave = `${inLocale ? centro : ''}|${inLocale ? salti : 0}`
    const firma = `${chiave}|${JSON.stringify(mostrato)}`
    if (firma === disegnata.current) return
    graph.current?.update(mostrato, { centro: inLocale ? centro : undefined, etichette: inLocale, inquadra: chiave !== vistaPrecedente.current })
    vistaPrecedente.current = chiave
    disegnata.current = firma
  }, [mostrato, dati.data, inLocale, centro, salti])

  const accendi = (id: string, acceso: boolean) =>
    setGruppi(prima => {
      const dopo = new Set(prima)
      if (acceso) dopo.add(id)
      else dopo.delete(id)
      return dopo
    })

  const note = dati.data?.nodi.filter(n => n.path !== undefined || n.obsidian !== undefined).sort((a, b) => a.label.localeCompare(b.label)) ?? []
  const nodoCentro = inLocale ? dati.data?.nodi.find(n => n.id === centro) : undefined
  const apriInObsidian = uriObsidian(nodoCentro?.obsidian)
  const vicini = useMemo(() => {
    if (!mostrato || !inLocale) return []
    const nome = (id: string) => mostrato.nodi.find(n => n.id === id)
    return mostrato.archi
      .filter(a => a.da === centro || a.a === centro)
      .flatMap(a => {
        const altro = nome(a.da === centro ? a.a : a.da)
        if (altro === undefined) return []
        // Visto dal centro: «la cita», «nomina questa nota»… il titolo dell'altro sta già nel pulsante.
        const frase = descriviCollegata({ id: altro.id, titolo: altro.label, tipo: altro.tipo, arco: a.tipo, peso: a.peso, prova: a.prova, verso: a.da === centro ? 'esce' : 'entra' })
        return [{ altro, frase, chiave: `${a.da}|${a.a}|${a.tipo}` }]
      })
  }, [mostrato, inLocale, centro])

  return (
    <section className="page page-graph">
      <header className="page-head">
        <h1>Grafo</h1>
        <p className="lead">Come si collegano progetti, note, sessioni e note di Obsidian. Clic su una nota per aprirla (una di Obsidian si mette al centro, e da lì si apre in Obsidian), trascina per spostare, passa su un collegamento per vedere perché c’è</p>
      </header>
      <div className="graph-controls">
        <label className="graph-field">
          <span>Mostra</span>
          <select value={inLocale ? centro : ''} onChange={e => onCentro(e.target.value === '' ? undefined : e.target.value)}>
            <option value="">Tutto il cervello</option>
            {note.map(n => (
              <option key={n.id} value={n.id}>
                {n.progetto ? `${n.progetto} · ` : n.obsidian ? 'Obsidian · ' : ''}
                {n.label}
              </option>
            ))}
          </select>
        </label>
        {inLocale && (
          <label className="graph-field">
            <span>Fino a</span>
            <select value={salti} onChange={e => setSalti(Number(e.target.value))}>
              <option value={1}>1 salto</option>
              <option value={2}>2 salti</option>
            </select>
          </label>
        )}
        <fieldset className="graph-filters">
          <legend>Collegamenti</legend>
          {GRUPPI.map(g => (
            <label key={g.id} className="check graph-filter">
              <input type="checkbox" checked={gruppi.has(g.id)} onChange={e => accendi(g.id, e.target.checked)} />
              <span className="legend-line" style={{ background: g.colore }} aria-hidden="true" />
              {g.label}
            </label>
          ))}
        </fieldset>
      </div>
      <div className="graph-frame">
        <canvas ref={canvas} aria-label="Grafo del cervello: progetti, note e sessioni collegati" />
        {!dati.data && <Empty>{dati.error ?? 'Carico il cervello…'}</Empty>}
        <ul className="legend" aria-label="Legenda">
          {LEGEND.map(([kind, label]) => (
            <li key={kind}>
              <span className="legend-dot" style={{ background: COLORE_NODO[kind as keyof typeof COLORE_NODO] }} />
              {label}
            </li>
          ))}
        </ul>
      </div>
      <p className="graph-evidence">{evidenza || (dati.data && !dati.data.sessioniComplete ? 'Le sessioni di Claude Code si stanno ancora indicizzando: riapri la pagina tra poco.' : '')}</p>
      {inLocale && (
        <section aria-label="Collegamenti della nota scelta" className="graph-neighbors">
          <h2 className="sub-title">Collegamenti visibili</h2>
          {apriInObsidian && (
            <p>
              <a className="row-link" href={apriInObsidian}>
                Apri «{nodoCentro?.label}» in Obsidian
              </a>
            </p>
          )}
          {vicini.length === 0 ? (
            <p className="empty">Con questi filtri la nota non ha collegamenti.</p>
          ) : (
            <ul className="plain-list">
              {vicini.map(v => (
                <li key={v.chiave}>
                  {v.altro.path || v.altro.sessione || v.altro.obsidian ? (
                    <button type="button" className="row-link" onClick={() => pick.current(v.altro)}>
                      {v.altro.label}
                    </button>
                  ) : (
                    <span>{v.altro.label}</span>
                  )}
                  <span className="meta"> — {v.frase}</span>
                  {v.altro.sessione && <span className="meta"> ({day(v.altro.sessione.fineMs)})</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </section>
  )
}
