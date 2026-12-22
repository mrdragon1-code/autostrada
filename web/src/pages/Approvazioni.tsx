// Le richieste di permesso degli agenti: ogni richiesta si consente una volta, si nega o ferma l'agente.
// Se nessuno decide in tempo la richiesta scade e non viene mai consentita da sola.
import { useEffect, useState } from 'react'

import { call, useLive, type Approval, type Correzione, type Rimedio } from '../api'
import { Empty, Icon, useNotice } from '../parts/ui'

const SOURCES: Record<Approval['fonte'], string> = { opencode: 'opencode', claude: 'Claude Code' }

const TIPI: Record<Correzione['tipo'], string> = {
  'turni-finiti': 'turni finiti',
  'spesa-finita': 'spesa finita',
  'fallisce-spesso': 'fallisce spesso',
  'fermato-spesso': 'fermato spesso',
  costoso: 'costoso',
}

const VOCI = { maxTurns: 'Turni massimi', maxSpesa: 'Spesa massima', effort: 'Ragionamento' } as const
const PREDEFINITI = { maxTurns: 'predefiniti', maxSpesa: 'predefinita', effort: 'non impostato' } as const
/** Un valore della scheda come lo si legge: con l'unità, e con il predefinito se la voce non c'è. */
const mostra = (campo: Rimedio['campo'], valore: string) => (valore === '' ? PREDEFINITI[campo] : campo === 'maxSpesa' ? `${valore} $` : valore)
const cambio = (r: Rimedio) => `${VOCI[r.campo]}: ${mostra(r.campo, r.da)} → ${mostra(r.campo, r.a)}`

/** Le correzioni che il sito propone per gli agenti: restano finché le leggi, il testo si modifica e quelle scartate non tornano finché il problema c'è. Solo «Consenti e applica» cambia una scheda. */
function CorrezioniProposte() {
  const live = useLive<{ correzioni: Correzione[] }>('/api/correzioni', 'storico', 500)
  const show = useNotice()
  const [occupata, setOccupata] = useState<string>()
  const [inModifica, setInModifica] = useState<{ id: string; testo: string }>()
  const tutte = live.data?.correzioni
  const proposte = (tutte ?? []).filter(c => c.stato === 'proposta')
  const scartate = (tutte ?? []).filter(c => c.stato === 'scartata')
  const applicate = (tutte ?? []).filter(c => c.stato === 'applicata')

  const agisci = async (id: string, azione: 'modifica' | 'scarta' | 'ripristina' | 'applica' | 'annulla' | 'rimuovi', extra: Record<string, string> = {}) => {
    setOccupata(id)
    try {
      await call('POST', '/api/correzioni', { id, azione, ...extra })
      if (azione === 'modifica') setInModifica(undefined)
      if (azione === 'applica') show('Modifica applicata alla scheda dell’agente')
      if (azione === 'annulla') show('Modifica annullata: la scheda è tornata com’era')
      if (azione === 'rimuovi') show('Tolta dal registro: la scheda non è stata toccata')
    } catch (err) {
      show((err as Error).message, true)
    } finally {
      setOccupata(undefined)
      live.reload()
    }
  }

  return (
    <section className="section">
      <header className="section-head">
        <h2>
          <Icon name="wrench" /> Correzioni proposte <span className="meta">{proposte.length}</span>
        </h2>
        <p className="muted">Cosa il sito ha visto andare storto nelle corse degli agenti. Restano finché le leggi: il testo si modifica, e quelle scartate non tornano finché il problema c’è. Con «Consenti e applica» il sito cambia una sola voce della scheda dell’agente (turni, spesa o ragionamento), e la modifica si può annullare. Il resto si fa a mano dalla scheda, nell’Ufficio</p>
      </header>
      {live.error ? (
        <Empty>{live.error}</Empty>
      ) : tutte === undefined ? (
        <Empty>Leggo le correzioni…</Empty>
      ) : proposte.length === 0 ? (
        <Empty>Nessuna correzione proposta</Empty>
      ) : (
        <ul className="rows" aria-live="polite">
          {proposte.map(c => (
            <li key={c.id} className="row approval">
              <div className="row-main">
                <strong>
                  <Icon name="wrench" /> {c.agente}{' '}
                  <span className="meta">
                    · {TIPI[c.tipo]} · {c.corse} corse{c.modificata ? ' · testo tuo' : ''}
                  </span>
                </strong>
                {inModifica?.id === c.id ? (
                  <textarea
                    aria-label={`Testo della correzione per ${c.agente}`}
                    rows={3}
                    maxLength={600}
                    value={inModifica.testo}
                    onChange={e => setInModifica({ id: c.id, testo: e.target.value })}
                  />
                ) : (
                  <span className="row-sub">{c.testo}</span>
                )}
                {c.rimedio ? (
                  <span className="row-sub">
                    <strong>Cosa cambia nella scheda:</strong> {cambio(c.rimedio)}
                  </span>
                ) : (
                  <span className="row-sub">Da fare a mano dalla scheda dell’agente: il sito non la applica da solo</span>
                )}
              </div>
              <div className="detail-actions">
                {inModifica?.id === c.id ? (
                  <>
                    <button type="button" className="primary" disabled={occupata === c.id || inModifica.testo.trim() === ''} onClick={() => void agisci(c.id, 'modifica', { testo: inModifica.testo })}>
                      Salva il testo
                    </button>
                    <button type="button" disabled={occupata === c.id} onClick={() => setInModifica(undefined)}>
                      Annulla
                    </button>
                  </>
                ) : (
                  <>
                    {c.rimedio && (
                      <button type="button" className="primary" disabled={occupata === c.id} onClick={() => void agisci(c.id, 'applica', { ...c.rimedio! })}>
                        Consenti e applica
                      </button>
                    )}
                    <button type="button" disabled={occupata === c.id} onClick={() => setInModifica({ id: c.id, testo: c.testo })}>
                      Modifica il testo
                    </button>
                    <button type="button" disabled={occupata === c.id} onClick={() => void agisci(c.id, 'scarta')}>
                      Scarta
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {applicate.length > 0 && (
        <details>
          <summary>Applicate ({applicate.length})</summary>
          <ul className="rows">
            {applicate.map(c => (
              <li key={c.id} className="row">
                <div className="row-main">
                  <strong>
                    {c.agente} <span className="meta">· {TIPI[c.tipo]}</span>
                  </strong>
                  <span className="row-sub">{c.applicata ? cambio(c.applicata) : ''}</span>
                  {!c.annullabile && <span className="row-sub">La scheda è stata cambiata dopo: non la tocco più da qui. Se il problema c’è ancora, la proposta torna nuova</span>}
                </div>
                <div className="detail-actions">
                  {c.annullabile ? (
                    <button type="button" disabled={occupata === c.id} onClick={() => void agisci(c.id, 'annulla')}>
                      Annulla la modifica
                    </button>
                  ) : (
                    <button type="button" disabled={occupata === c.id} onClick={() => void agisci(c.id, 'rimuovi')}>
                      Togli dal registro
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
      {scartate.length > 0 && (
        <details>
          <summary>Scartate ({scartate.length})</summary>
          <ul className="rows">
            {scartate.map(c => (
              <li key={c.id} className="row">
                <div className="row-main">
                  <strong>
                    {c.agente} <span className="meta">· {TIPI[c.tipo]}</span>
                  </strong>
                  <span className="row-sub">{c.testo}</span>
                </div>
                <div className="detail-actions">
                  <button type="button" disabled={occupata === c.id} onClick={() => void agisci(c.id, 'ripristina')}>
                    Ripristina
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

const useNow = (active: boolean) => {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])
  return now
}

export function Approvazioni() {
  const live = useLive<{ approvals: Approval[] }>('/api/approvals', 'approvals')
  const show = useNotice()
  const [isBusy, setBusy] = useState<string>()
  const list = live.data?.approvals
  const now = useNow((list?.length ?? 0) > 0)

  const decide = async (id: string, decision: 'once' | 'reject' | 'stop') => {
    setBusy(id)
    try {
      await call('POST', '/api/approvals', { id, decision })
    } catch (err) {
      show((err as Error).message, true)
    } finally {
      setBusy(undefined)
      live.reload()
    }
  }

  return (
    <section className="page">
      <header className="page-head">
        <h1>Approvazioni</h1>
        <p className="lead">Cosa gli agenti chiedono di fare. Consenti vale per questa sola richiesta; se non decidi, non viene consentita. Sotto, le correzioni proposte per gli agenti</p>
      </header>
      {live.error ? (
        <Empty>{live.error}</Empty>
      ) : list === undefined ? (
        <Empty>Leggo le richieste…</Empty>
      ) : list.length === 0 ? (
        <Empty>Nessuna richiesta in attesa</Empty>
      ) : (
        <ul className="rows" aria-live="polite">
          {list.map(a => {
            const left = a.scade === null ? undefined : Math.max(0, Math.round((a.scade - now) / 1000))
            return (
              <li key={a.id} className="row approval">
                <div className="row-main">
                  <strong>
                    {a.strumento} <span className="meta">· {SOURCES[a.fonte]} · {a.agente}</span>
                  </strong>
                  <code className="approval-text">{a.etichetta || '(nessun dettaglio)'}</code>
                  {a.parziale && <span className="row-sub">Non si vede per intero (troppo lunga o con parti nascoste): da qui si può solo negare</span>}
                  <span className="row-sub">{left === undefined ? 'resta qui finché l’agente aspetta' : `scade tra ${left} s`}</span>
                </div>
                <div className="detail-actions">
                  <button type="button" className="primary" disabled={isBusy === a.id || a.parziale} onClick={() => void decide(a.id, 'once')}>
                    Consenti una volta
                  </button>
                  <button type="button" disabled={isBusy === a.id} onClick={() => void decide(a.id, 'reject')}>
                    Nega
                  </button>
                  {a.fermabile && (
                    <button type="button" className="danger" disabled={isBusy === a.id} onClick={() => void decide(a.id, 'stop')}>
                      Ferma l’agente
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      <CorrezioniProposte />
    </section>
  )
}
