// I controlli di un progetto (test, typecheck, lint): si sceglie quali far fare, li esegue l'agente verificatore con il tuo consenso comando per
// comando, e qui restano gli esiti che dichiara. Il sito non rifà il controllo: se il rapporto non torna, l'esito è «non verificato».
import { useState } from 'react'

import { call, clock, day, useLive, type ControlliData, type EsitoVisto } from '../api'
import { useProfili } from '../parts/profili'
import { Empty, Icon, useNotice } from '../parts/ui'
import { Correzione } from './Correzione'

const ESITI: Record<EsitoVisto['esito'], string> = { ok: 'ok', errori: 'errori', 'non-eseguito': 'non eseguito', 'non-verificato': 'non verificato' }

export function Controlli({ progetto }: { progetto: string }) {
  const live = useLive<ControlliData>(`/api/controlli?progetto=${encodeURIComponent(progetto)}`, 'storico', 500)
  const show = useNotice()
  const { profili, profilo, setProfilo } = useProfili()
  const [esclusi, setEsclusi] = useState<Set<string>>(new Set())
  const [copiaIsolata, setCopiaIsolata] = useState(true)
  const [occupato, setOccupato] = useState(false)
  // Cambiando progetto, i dati del precedente (anche una risposta arrivata in ritardo) non si mostrano né si usano per lanciare.
  const dati = live.data?.progetto === progetto ? live.data : undefined

  const agisci = async (rotta: string, corpo: Record<string, unknown>, fatto: string) => {
    setOccupato(true)
    try {
      await call('POST', rotta, corpo)
      show(fatto)
    } catch (err) {
      show((err as Error).message, true)
    } finally {
      setOccupato(false)
      void live.reload()
    }
  }

  const scelti = (dati?.controlli ?? []).filter(c => !esclusi.has(c.nome))
  const inCorso = dati?.inCorso != null
  const tocca = (nome: string) =>
    setEsclusi(prima => {
      const dopo = new Set(prima)
      if (dopo.has(nome)) dopo.delete(nome)
      else dopo.add(nome)
      return dopo
    })

  return (
    <section className="section">
      <header className="section-head">
        <h2>
          <Icon name="shield" /> Controlli
        </h2>
        <p className="muted">
          Li esegue l’agente verificatore in una corsa normale: senza rete, con il tuo consenso in Approvazioni per ogni comando e con un tetto di turni e di spesa. L’esito lo dichiara
          lui: se il rapporto non torna, resta «non verificato», mai «ok».
        </p>
      </header>
      {live.error ? (
        <Empty>{live.error}</Empty>
      ) : dati === undefined ? (
        <Empty>Leggo i controlli…</Empty>
      ) : dati.motivo !== '' ? (
        <Empty>{dati.motivo}</Empty>
      ) : dati.controlli.length === 0 ? (
        <Empty>Il progetto non ha script test, typecheck o lint nel suo package.json</Empty>
      ) : (
        <>
          <ul className="rows">
            {dati.controlli.map(c => (
              <li key={c.nome} className="row">
                <label className="row-main">
                  <strong>
                    <input type="checkbox" checked={!esclusi.has(c.nome)} disabled={inCorso || occupato} onChange={() => tocca(c.nome)} /> {c.nome}{' '}
                    <code className="meta">{c.comando}</code>
                  </strong>
                  <span className="row-sub">fa partire: {c.script}</span>
                </label>
              </li>
            ))}
          </ul>
          {!dati.agente ? (
            <div className="detail-actions">
              <button type="button" disabled={occupato} onClick={() => void agisci('/api/controlli/agente', {}, 'Agente verificatore creato')}>
                Crea l’agente verificatore
              </button>
              <span className="muted">Serve una volta: un agente che può solo leggere e lanciare i comandi che gli indichi (niente Edit né Write).</span>
            </div>
          ) : (
            <form
              className="detail-actions"
              onSubmit={e => {
                e.preventDefault()
                void agisci('/api/controlli/verifica', { progetto, controlli: scelti.map(c => c.nome), profilo, copiaIsolata }, 'Verifica avviata: i comandi chiedono il tuo consenso in Approvazioni')
              }}
            >
              <label>
                Con{' '}
                <select value={profilo} onChange={e => setProfilo(e.target.value)} required>
                  {profili.map(p => (
                    <option key={p.profilo} value={p.profilo} disabled={p.stato !== 'pronto'}>
                      {p.etichetta}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <input type="checkbox" checked={copiaIsolata} onChange={e => setCopiaIsolata(e.target.checked)} /> In una copia isolata
              </label>
              <button type="submit" className="primary" disabled={occupato || inCorso || scelti.length === 0 || profilo === ''}>
                {inCorso ? 'Verifica in corso…' : 'Lancia i controlli'}
              </button>
              <span className="muted">
                {copiaIsolata
                  ? 'La copia parte dall’ultimo commit e non ha le dipendenze installate (node_modules): i controlli che ne hanno bisogno risulteranno «non eseguito».'
                  : 'Senza copia i comandi lavorano nella cartella vera del progetto e possono scriverci.'}
              </span>
            </form>
          )}
          {dati.errore !== '' && <p className="run-text run-error">{dati.errore}</p>}
          {dati.esiti.length > 0 && (
            <ul className="rows" aria-label="Esiti dei controlli">
              {dati.esiti.map(e => (
                <li key={e.id} className="row">
                  <span className={`state-dot${e.esito === 'ok' ? ' is-completed' : e.esito === 'errori' ? ' is-failed' : ''}`} aria-hidden="true" />
                  <div className="row-main">
                    <strong>
                      {e.controllo} <span className="meta">· {ESITI[e.esito]}{e.errori > 0 ? ` · ${e.errori} ${e.errori === 1 ? 'errore' : 'errori'}` : ''} · {day(e.quando)} {clock(e.quando)}{e.ciclo ? ' · ciclo di correzione' : e.copia ? ' · copia isolata' : ''}</span>
                    </strong>
                    {e.righe.length > 0 && <pre className="note-text">{e.righe.join('\n')}</pre>}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <Correzione progetto={progetto} esiti={dati.esiti} />
        </>
      )}
    </section>
  )
}
