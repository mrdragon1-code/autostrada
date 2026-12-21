// La correzione degli errori dei controlli: un correttore lavora in una copia isolata e un verificatore ricontrolla, a turno, fino a che tutto è a posto o si
// deve smettere (tentativi, tetto di spesa, nessun miglioramento). Parte solo dal tuo clic; ogni modifica e ogni comando chiedono il tuo consenso in
// Approvazioni; il progetto vero non si tocca. Alla fine la copia si tiene o si scarta dalle Copie isolate (pagina Corse).
import { useState } from 'react'

import { call, clock, day, useLive, type CicliData, type CicloVisto, type EsitoVisto, type TentativoVisto } from '../api'
import { useProfili } from '../parts/profili'
import { Empty, Icon, useNotice } from '../parts/ui'

const STATI: Record<CicloVisto['stato'], string> = { 'in-corso': 'in corso', risolto: 'risolto', 'non-risolto': 'non risolto', interrotto: 'interrotto' }
const ESITI: Record<EsitoVisto['esito'], string> = { ok: 'ok', errori: 'errori', 'non-eseguito': 'non eseguito', 'non-verificato': 'non verificato' }
const dollari = (n: number) => `${n.toFixed(2)} $`

/** Com'è andato un tentativo, a parole: senza verifica non si sa, e non si scrive «0 errori». */
function esitoTentativo(t: TentativoVisto, ultimoInCorso: boolean) {
  if (!t.ricontrollato) return ultimoInCorso ? 'in corso' : 'non ricontrollato'
  if (t.nonOk === 0) return 'tutto a posto'
  return `${t.errori} ${t.errori === 1 ? 'errore' : 'errori'}, ${t.nonOk} ${t.nonOk === 1 ? 'controllo' : 'controlli'} non a posto`
}

function Resoconto({ ciclo }: { ciclo: CicloVisto }) {
  return (
    <>
      {ciclo.restano.length > 0 && (
        <div className="row-sub">
          <strong>{ciclo.stato === 'in-corso' ? 'Da correggere' : 'Resta da fare'}:</strong>
          <ul className="plain-list">
            {ciclo.restano.map(r => (
              <li key={r.controllo}>
                {r.controllo} · {ESITI[r.esito]}
                {r.errori > 0 ? ` · ${r.errori} ${r.errori === 1 ? 'errore' : 'errori'}` : ''}
                {r.righe.length > 0 && <pre className="note-text">{r.righe.join('\n')}</pre>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {ciclo.tentativi.length > 0 && (
        <span className="row-sub">
          {ciclo.tentativi.map((t, i) => `tentativo ${t.n}: ${esitoTentativo(t, ciclo.stato === 'in-corso' && i === ciclo.tentativi.length - 1)}`).join(' · ')}
        </span>
      )}
    </>
  )
}

export function Correzione({ progetto, esiti }: { progetto: string; esiti: EsitoVisto[] }) {
  const live = useLive<CicliData>(`/api/cicli?progetto=${encodeURIComponent(progetto)}`, 'storico', 500)
  const show = useNotice()
  const { profili, profilo, setProfilo } = useProfili()
  const [esclusi, setEsclusi] = useState<Set<string>>(new Set())
  const [tentativi, setTentativi] = useState('')
  const [spesa, setSpesa] = useState('')
  const [occupato, setOccupato] = useState(false)
  const dati = live.data?.progetto === progetto ? live.data : undefined

  // Si parte da ciò che l'ultima verifica ha trovato nel progetto: per ogni controllo conta l'esito più recente (gli esiti sono dal più recente), senza quelli dei cicli.
  const ultimi = new Map<string, EsitoVisto>()
  for (const e of esiti) if (!e.ciclo && !ultimi.has(e.controllo)) ultimi.set(e.controllo, e)
  const daCorreggere = [...ultimi.values()].filter(e => e.esito === 'errori').map(e => e.controllo)
  const scelti = daCorreggere.filter(nome => !esclusi.has(nome))
  const inCorso = dati?.inCorso ?? null
  const qui = inCorso?.progetto === progetto ? inCorso : null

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
          <Icon name="wrench" /> Correzione degli errori
        </h2>
        <p className="muted">
          Parte solo da un tuo clic. Un correttore lavora in una copia isolata (il progetto vero non si tocca) e un verificatore ricontrolla la stessa copia, a turno, fino a che tutto è a posto
          o si deve smettere. Ogni modifica e ogni comando chiedono il tuo consenso in Approvazioni. Alla fine tieni o scarti la copia da Corse → Copie isolate: guarda le differenze prima di
          tenerla, perché il sito non può sapere se un test è stato indebolito.
        </p>
      </header>
      {live.error ? (
        <Empty>{live.error}</Empty>
      ) : dati === undefined ? (
        <Empty>Leggo lo stato della correzione…</Empty>
      ) : (
        <>
          {qui !== null ? (
            <div className="row">
              <span className="live-dot" aria-hidden="true" />
              <div className="row-main">
                <strong>
                  Ciclo in corso <span className="meta">· tentativo {Math.max(1, qui.tentativi.length)} di {qui.maxTentativi} · speso {dollari(qui.speso)} di {dollari(qui.maxSpesa)}</span>
                </strong>
                <span className="row-sub">{qui.attivita === '' ? 'aspetto…' : qui.attivita}. I comandi e le modifiche chiedono il tuo consenso in Approvazioni.</span>
                <Resoconto ciclo={qui} />
              </div>
              <div className="detail-actions">
                <button type="button" className="danger" disabled={occupato} onClick={() => void agisci('/api/cicli/ferma', {}, 'Ciclo fermato')}>
                  Ferma il ciclo
                </button>
              </div>
            </div>
          ) : inCorso !== null ? (
            <Empty>Un ciclo di correzione di un altro progetto è in corso: uno alla volta</Empty>
          ) : !dati.correttore ? (
            <div className="detail-actions">
              <button type="button" disabled={occupato} onClick={() => void agisci('/api/cicli/agente', {}, 'Agente correttore creato')}>
                Crea l’agente correttore
              </button>
              <span className="muted">Serve una volta: può leggere, modificare file e lanciare comandi, ma solo con il tuo consenso e solo nella copia isolata.</span>
            </div>
          ) : !dati.verificatore ? (
            <Empty>Serve anche l’agente verificatore: crealo qui sopra, in Controlli</Empty>
          ) : daCorreggere.length === 0 ? (
            <Empty>Nessun controllo con errori: lancia prima i controlli qui sopra</Empty>
          ) : (
            <form
              className="detail-actions"
              onSubmit={e => {
                e.preventDefault()
                void agisci(
                  '/api/cicli',
                  {
                    progetto,
                    profilo,
                    controlli: scelti,
                    ...(tentativi === '' ? {} : { maxTentativi: Number(tentativi) }),
                    ...(spesa === '' ? {} : { maxSpesa: Number(spesa) }),
                  },
                  'Correzione avviata: le modifiche e i comandi chiedono il tuo consenso in Approvazioni',
                )
              }}
            >
              <fieldset>
                <legend>Da correggere</legend>
                {daCorreggere.map(nome => (
                  <label key={nome}>
                    <input type="checkbox" checked={!esclusi.has(nome)} disabled={occupato} onChange={() => tocca(nome)} /> {nome}{' '}
                  </label>
                ))}
              </fieldset>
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
                Tentativi{' '}
                <input type="number" inputMode="numeric" min={dati.limiti.tentativi.min} max={dati.limiti.tentativi.max} step={1} value={tentativi} placeholder={String(dati.limiti.tentativi.predefinito)} onChange={e => setTentativi(e.target.value)} />
              </label>
              <label>
                Tetto di spesa ($){' '}
                <input type="number" inputMode="decimal" min={dati.limiti.spesa.min} max={dati.limiti.spesa.max} step={0.01} value={spesa} placeholder={String(dati.limiti.spesa.predefinito)} onChange={e => setSpesa(e.target.value)} />
              </label>
              <button type="submit" className="primary" disabled={occupato || scelti.length === 0 || profilo === ''}>
                Correggi in una copia isolata
              </button>
            </form>
          )}
          {dati.errore !== '' && <p className="run-text run-error">{dati.errore}</p>}
          {dati.storia.length > 0 && (
            <ul className="rows" aria-label="Cicli di correzione finiti">
              {dati.storia.map(c => (
                <li key={c.id} className="row">
                  <span className={`state-dot${c.stato === 'risolto' ? ' is-completed' : c.stato === 'interrotto' ? ' is-failed' : ''}`} aria-hidden="true" />
                  <div className="row-main">
                    <strong>
                      {STATI[c.stato]}{' '}
                      <span className="meta">
                        · {c.controlli.join(', ')} · {c.tentativi.length} {c.tentativi.length === 1 ? 'tentativo' : 'tentativi'} · {dollari(c.speso)} · {day(c.inizio)} {clock(c.inizio)}
                      </span>
                    </strong>
                    {c.motivo !== '' && <span className="row-sub">{c.motivo}</span>}
                    {c.copia !== '' && <span className="row-sub">Il lavoro è nella copia isolata {c.copia.slice(0, 8)}: tienila o scartala da Corse → Copie isolate (se c’è ancora).</span>}
                    <Resoconto ciclo={c} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
