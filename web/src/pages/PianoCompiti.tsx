// Il piano dei compiti di un progetto: un elenco di compiti (da un agente o una verifica) che il sito esegue uno alla volta, in ordine, in una sola copia
// isolata. Il piano è un JSON che puoi scrivere tu o far proporre all'orchestratore (che propone soltanto: la bozza la controlli, la salvi e la lanci tu).
// Ogni compito riceve solo le note del progetto che indichi; ogni modifica e ogni comando chiedono il tuo consenso in Approvazioni; il piano si ferma al
// primo intoppo. Alla fine la copia si tiene o si scarta dalle Copie isolate (pagina Corse).
import { useEffect, useState } from 'react'

import { call, clock, day, useLive, type CompitoEseguito, type EsecuzionePiano, type PianiData } from '../api'
import { useProfili } from '../parts/profili'
import { Empty, Icon, useNotice } from '../parts/ui'

const STATI: Record<EsecuzionePiano['stato'], string> = { 'in-corso': 'in corso', completato: 'completato', 'non-completato': 'non completato', interrotto: 'interrotto' }
const STATI_COMPITO: Record<CompitoEseguito['stato'], string> = { 'in-attesa': 'in attesa', 'in-corso': 'in corso', fatto: 'fatto', fallito: 'fallito', fermato: 'fermato', saltato: 'saltato' }
const dollari = (n: number) => `${n.toFixed(2)} $`

function Compiti({ esecuzione }: { esecuzione: EsecuzionePiano }) {
  return (
    <ul className="plain-list">
      {esecuzione.compiti.map((c, i) => (
        <li key={c.id}>
          {i + 1}. {c.titolo} · {c.tipo === 'verifica' ? 'verifica' : 'agente'} · {STATI_COMPITO[c.stato]}
          {c.costo > 0 ? ` · ${dollari(c.costo)}` : ''}
          {c.motivo !== '' && <span className="row-sub"> {c.motivo}</span>}
        </li>
      ))}
    </ul>
  )
}

export function PianoCompiti({ progetto }: { progetto: string }) {
  const live = useLive<PianiData>(`/api/piani?progetto=${encodeURIComponent(progetto)}`, 'storico', 500)
  const show = useNotice()
  const { profili, profilo, setProfilo } = useProfili()
  const [bozza, setBozza] = useState('')
  const [modificata, setModificata] = useState(false)
  const [obiettivo, setObiettivo] = useState('')
  const [occupato, setOccupato] = useState(false)
  const dati = live.data?.progetto === progetto ? live.data : undefined
  const salvato = dati === undefined ? undefined : dati.piano === null ? '' : JSON.stringify(dati.piano, null, 2)

  useEffect(() => {
    if (salvato !== undefined && !modificata) setBozza(salvato)
  }, [salvato, modificata])

  const inCorso = dati?.inCorso ?? null
  const qui = inCorso?.progetto === progetto ? inCorso : null

  const agisci = async (azione: () => Promise<void>) => {
    setOccupato(true)
    try {
      await azione()
    } catch (err) {
      show((err as Error).message, true)
    } finally {
      setOccupato(false)
      void live.reload()
    }
  }
  const salva = () =>
    agisci(async () => {
      let piano: unknown
      try {
        piano = JSON.parse(bozza)
      } catch {
        throw new Error('il testo del piano non è un JSON valido')
      }
      await call('POST', '/api/piani', { progetto, piano, etag: dati?.etag })
      setModificata(false)
      show('Piano salvato')
    })
  const proponi = () =>
    agisci(async () => {
      const { bozza: proposta } = await call<{ bozza: unknown }>('POST', '/api/piani/proponi', { progetto, profilo, obiettivo })
      setBozza(JSON.stringify(proposta, null, 2))
      setModificata(true)
      show('Bozza pronta: controllala, poi salvala')
    })
  const avvia = () =>
    agisci(async () => {
      await call('POST', '/api/piani/avvia', { progetto, profilo })
      show('Piano avviato: le modifiche e i comandi chiedono il tuo consenso in Approvazioni')
    })
  const ferma = () =>
    agisci(async () => {
      await call('POST', '/api/piani/ferma', {})
      show('Piano fermato')
    })
  const creaOrchestratore = () =>
    agisci(async () => {
      await call('POST', '/api/piani/agente', {})
      show('Agente orchestratore creato')
    })

  return (
    <section className="section">
      <header className="section-head">
        <h2>
          <Icon name="play" /> Piano dei compiti
        </h2>
        <p className="muted">
          Un elenco di compiti (da 1 a 8) che il sito esegue uno alla volta, in ordine, in una sola copia isolata: il progetto vero non si tocca. Ogni compito riceve solo le note del progetto che
          indichi tu. Si ferma al primo intoppo (stop, tetto di spesa, una verifica che non dà «ok»). Ogni modifica e ogni comando chiedono il tuo consenso in Approvazioni. L’orchestratore propone
          soltanto una bozza: la salvi e la lanci tu.
        </p>
      </header>
      {live.error ? (
        <Empty>{live.error}</Empty>
      ) : dati === undefined ? (
        <Empty>Leggo il piano…</Empty>
      ) : (
        <>
          {dati.avviso !== undefined && <p className="run-text run-error">{dati.avviso}</p>}
          {qui !== null ? (
            <div className="row">
              <span className="live-dot" aria-hidden="true" />
              <div className="row-main">
                <strong>
                  Piano in corso <span className="meta">· speso {dollari(qui.speso)} di {dollari(qui.maxSpesa)}</span>
                </strong>
                <span className="row-sub">{qui.attivita === '' ? 'aspetto…' : qui.attivita}. I comandi e le modifiche chiedono il tuo consenso in Approvazioni.</span>
                <Compiti esecuzione={qui} />
              </div>
              <div className="detail-actions">
                <button type="button" className="danger" disabled={occupato} onClick={() => void ferma()}>
                  Ferma il piano
                </button>
              </div>
            </div>
          ) : inCorso !== null ? (
            <Empty>Un piano di un altro progetto è in corso: uno alla volta</Empty>
          ) : (
            <>
              <label>
                Piano (JSON){' '}
                <textarea
                  rows={14}
                  spellCheck={false}
                  value={bozza}
                  placeholder='{"versione":1,"obiettivo":"…","maxSpesa":3,"compiti":[…]}'
                  onChange={e => {
                    setBozza(e.target.value)
                    setModificata(true)
                  }}
                />
              </label>
              <p className="muted">
                Agenti: {dati.agenti.length === 0 ? 'nessuno' : dati.agenti.map(a => a.name).join(', ')}. Controlli delle verifiche: test, typecheck, lint. Le note del contesto sono percorsi come
                progetti/{progetto}/note/nome.md.
              </p>
              <div className="detail-actions">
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
                <button type="button" disabled={occupato || !modificata || bozza.trim() === ''} onClick={() => void salva()}>
                  Salva il piano
                </button>
                <button type="button" className="primary" disabled={occupato || modificata || dati.piano === null || profilo === ''} onClick={() => void avvia()}>
                  Esegui in una copia isolata
                </button>
                {modificata && <span className="muted">Salva le modifiche prima di eseguire.</span>}
              </div>
              {!dati.orchestratore ? (
                <div className="detail-actions">
                  <button type="button" disabled={occupato} onClick={() => void creaOrchestratore()}>
                    Crea l’agente orchestratore
                  </button>
                  <span className="muted">Serve una volta, solo se vuoi una bozza proposta: legge soltanto, non cambia né lancia niente.</span>
                </div>
              ) : (
                <form
                  className="detail-actions"
                  onSubmit={e => {
                    e.preventDefault()
                    void proponi()
                  }}
                >
                  <label>
                    Obiettivo{' '}
                    <input type="text" value={obiettivo} maxLength={300} placeholder="cosa deve ottenere il piano" onChange={e => setObiettivo(e.target.value)} />
                  </label>
                  <button type="submit" disabled={occupato || obiettivo.trim() === '' || profilo === ''}>
                    {occupato ? 'Aspetta la bozza…' : 'Fai proporre una bozza'}
                  </button>
                </form>
              )}
            </>
          )}
          {dati.errore !== '' && <p className="run-text run-error">{dati.errore}</p>}
          {dati.storia.length > 0 && (
            <ul className="rows" aria-label="Piani finiti">
              {dati.storia.map(p => (
                <li key={p.id} className="row">
                  <span className={`state-dot${p.stato === 'completato' ? ' is-completed' : p.stato === 'interrotto' ? ' is-failed' : ''}`} aria-hidden="true" />
                  <div className="row-main">
                    <strong>
                      {STATI[p.stato]}{' '}
                      <span className="meta">
                        · {p.compiti.length} {p.compiti.length === 1 ? 'compito' : 'compiti'} · {dollari(p.speso)} · {day(p.inizio)} {clock(p.inizio)}
                      </span>
                    </strong>
                    {p.motivo !== '' && <span className="row-sub">{p.motivo}</span>}
                    {p.copia !== '' && <span className="row-sub">Il lavoro è nella copia isolata {p.copia.slice(0, 8)}: tienila o scartala da Corse → Copie isolate (se c’è ancora).</span>}
                    <Compiti esecuzione={p} />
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
