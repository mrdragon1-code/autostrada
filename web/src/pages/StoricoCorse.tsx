// Lo storico delle corse finite e quanto sono costate. Sta in un file, quindi resta anche dopo che il sito si spegne.
import { useState } from 'react'

import { num, shortModel, useLive, type StoricoData, type TotaleStorico, type VoceStorico } from '../api'
import { Empty, ModelTag } from '../parts/ui'

export const COSTO = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
const RIGHE = 15
const MOTIVI: Record<string, string> = {
  error_max_turns: 'turni finiti',
  error_max_budget_usd: 'spesa massima',
  error_during_execution: 'errore',
  aborted: 'interrotta dal sito',
  no_result: 'nessun risultato',
}

const quando = (t: number) => new Date(t).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const corse = (n: number) => (n === 1 ? '1 corsa' : `${num(n)} corse`)

function Cella({ titolo, totale }: { titolo: string; totale: TotaleStorico }) {
  return (
    <div className="costo-cella">
      <span className="stat-label">{titolo}</span>
      <span className="costo-valore">≈ {COSTO.format(totale.costo)} $</span>
      <span className="stat-hint">
        {corse(totale.corse)} · {num(totale.input)} token in · {num(totale.output)} out
      </span>
    </div>
  )
}

function consumi(v: VoceStorico) {
  if (v.consumi === null) return { testo: '—', dettaglio: 'Claude Code non ha detto quanti token ha usato' }
  const { input, output, cacheLetti, cacheScritti } = v.consumi
  return {
    testo: `${num(input)} in · ${num(output)} out`,
    dettaglio: `Ingresso ${num(input)} token (${num(cacheLetti)} letti dalla cache, ${num(cacheScritti)} scritti in cache), uscita ${num(output)}`,
  }
}

export function StoricoCorse({ etichetta }: { etichetta: (profilo: string) => string }) {
  const live = useLive<StoricoData>('/api/storico', 'storico')
  const [tutte, setTutte] = useState(false)
  const dati = live.data
  const voci = dati?.voci ?? []

  return (
    <section className="section" aria-labelledby="storico-titolo">
      <header className="section-head">
        <h2 id="storico-titolo">Storico e costi</h2>
        <p className="muted">Le corse finite restano scritte anche quando il sito si spegne</p>
      </header>
      {dati?.errore ? <p className="form-error" role="alert">{dati.errore}</p> : null}
      {live.error ? (
        <Empty>{live.error}</Empty>
      ) : dati === undefined ? (
        <Empty>Leggo lo storico…</Empty>
      ) : voci.length === 0 ? (
        <Empty>Nessuna corsa finita nel registro</Empty>
      ) : (
        <>
          <div className="costi">
            <Cella titolo="Oggi" totale={dati.riepilogo.oggi} />
            <Cella titolo="Ultimi 7 giorni" totale={dati.riepilogo.settimana} />
            <Cella titolo="Ultimi 30 giorni" totale={dati.riepilogo.mese} />
            <Cella titolo="Nel registro" totale={dati.riepilogo.sempre} />
          </div>
          <p className="meta costi-profili">
            Ultimi 30 giorni, per accesso:{' '}
            {dati.riepilogo.perProfilo.length === 0
              ? 'nessuna corsa'
              : dati.riepilogo.perProfilo.map(p => `${etichetta(p.profilo)} ≈ ${COSTO.format(p.costo)} $ (${corse(p.corse)})`).join(' · ')}
            . Col piano Pro il costo è una stima di Claude Code: non si paga a consumo.
          </p>
          <div className="table-scroll">
            <table className="table table-static">
              <caption className="visually-hidden">Corse finite, dalla più recente</caption>
              <thead>
                <tr>
                  <th scope="col">Quando</th>
                  <th scope="col">Agente</th>
                  <th scope="col">Progetto</th>
                  <th scope="col">Accesso</th>
                  <th scope="col">Modello</th>
                  <th scope="col">Esito</th>
                  <th scope="col" className="num">
                    Token
                  </th>
                  <th scope="col" className="num">
                    Costo
                  </th>
                </tr>
              </thead>
              <tbody>
                {voci.slice(0, tutte ? voci.length : RIGHE).map(v => {
                  const uso = consumi(v)
                  return (
                    <tr key={v.id}>
                      <td>{quando(v.fine)}</td>
                      <td>{v.agente === '' ? 'Claude' : v.agente}</td>
                      <td>
                        {v.progetto}
                        {v.copia && <span className="meta"> · copia isolata</span>}
                        {!v.sandbox && <span className="meta"> · senza sandbox</span>}
                      </td>
                      <td>{etichetta(v.profilo)}</td>
                      <td>
                        <ModelTag model={shortModel(v.modelloUsato === '' ? v.modello : v.modelloUsato)} effort={v.effort} />
                      </td>
                      <td>
                        <span className={`storico-esito is-${v.esito}`}>{v.esito}</span>
                        {v.esito === 'fallita' && v.errore !== '' && <span className="meta"> · {MOTIVI[v.errore] ?? v.errore}</span>}
                      </td>
                      <td className="num" title={uso.dettaglio}>
                        {uso.testo}
                        <span className="visually-hidden">: {uso.dettaglio}</span>
                      </td>
                      <td className="num">{v.costo === null ? '—' : `≈ ${COSTO.format(v.costo)} $`}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {voci.length > RIGHE && (
            <button type="button" className="link" onClick={() => setTutte(!tutte)}>
              {tutte ? 'Mostra meno' : `Mostra le ultime ${voci.length}`}
            </button>
          )}
        </>
      )}
    </section>
  )
}
