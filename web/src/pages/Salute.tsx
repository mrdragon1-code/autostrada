// La salute del cervello: note orfane, collegamenti rotti, note senza descrizione o ferme da tempo, doppioni; e le proposte
// per gli agenti ricavate dallo storico delle corse. Sono solo proposte: il sito non riscrive mai una nota né un agente da solo.
import { useEffect, useState, type FormEvent } from 'react'

import { call, useLive, type LintIssue, type LintKind, type Proposta, type Regole, type RegoleData } from '../api'
import type { Reading } from '../App'
import { Campo, Empty, useNotice } from '../parts/ui'

const GROUPS: { kind: LintKind; title: string; hint: string }[] = [
  { kind: 'collegamento-rotto', title: 'Collegamenti rotti', hint: 'Un [[collegamento]] che non porta a nessuna nota: crea la nota o correggi il nome' },
  { kind: 'orfana', title: 'Note orfane', hint: 'Nessuno le collega e non collegano niente: aggiungi un [[collegamento]] o cancellale' },
  { kind: 'senza-descrizione', title: 'Senza descrizione', hint: 'La riga description serve a ritrovare la nota e a dire ad Claude quando leggerla' },
  { kind: 'vecchia', title: 'Ferme da tempo', hint: 'Attive ma non aggiornate da oltre 180 giorni: rivedile, o segnale come stale o superseded' },
  { kind: 'doppione', title: 'Forse doppie', hint: 'Titolo e descrizione quasi uguali a un’altra nota: uniscile, o segna la vecchia come superseded' },
  { kind: 'collegamento-mancante', title: 'Collegamenti mancanti', hint: 'Il testo nomina un’altra nota senza collegarla: aggiungi il [[collegamento]]' },
]

const CAMPI: { chiave: keyof Regole; label: string; hint: string; step: number }[] = [
  { chiave: 'finestraGiorni', label: 'Giorni da guardare', hint: 'Contano solo le corse degli ultimi giorni.', step: 1 },
  { chiave: 'ultime', label: 'Corse da guardare per agente', hint: 'Di ogni agente, al massimo le sue ultime corse.', step: 1 },
  { chiave: 'minCorse', label: 'Corse minime per giudicare', hint: 'Sotto questo numero un agente non si giudica.', step: 1 },
  { chiave: 'minRipetizioni', label: 'Corse con turni o spesa finiti', hint: 'Da quante corse in su si propone di alzare turni o spesa.', step: 1 },
  { chiave: 'quotaProblemi', label: 'Quota di corse fallite o fermate', hint: 'Da 0,1 a 1: 0,5 vuol dire la metà delle corse.', step: 0.05 },
  { chiave: 'moltiplicatoreCosto', label: 'Costo rispetto agli altri (volte)', hint: 'Costoso se costa almeno tante volte la mediana degli altri agenti.', step: 0.1 },
]

type Bozza = Record<keyof Regole, string>
const comeTesto = (r: Regole): Bozza => Object.fromEntries(CAMPI.map(c => [c.chiave, String(r[c.chiave])])) as Bozza
const uguali = (a: Regole, b: Regole) => CAMPI.every(c => a[c.chiave] === b[c.chiave])

/** La bozza come regole, se vale (stessi controlli del server, che li rifà); altrimenti perché no. */
function leggiBozza(bozza: Bozza, limiti: RegoleData['limiti']): { regole: Regole } | { errore: string } {
  const regole = {} as Regole
  for (const c of CAMPI) {
    const { min, max, intero } = limiti[c.chiave]
    const valore = bozza[c.chiave].trim() === '' ? Number.NaN : Number(bozza[c.chiave])
    if (!Number.isFinite(valore)) return { errore: `${c.label}: serve un numero` }
    if (valore < min || valore > max) return { errore: `${c.label}: deve stare tra ${min} e ${max}` }
    if (intero && !Number.isInteger(valore)) return { errore: `${c.label}: serve un numero intero` }
    regole[c.chiave] = intero ? valore : Math.round(valore * 100) / 100
  }
  if (regole.minCorse > regole.ultime) return { errore: 'Le corse minime non possono superare quelle da guardare: nessun agente avrebbe abbastanza corse' }
  return { regole }
}

/** Le soglie con cui si propone di migliorare un agente: solo numeri con un minimo e un massimo, con l'anteprima di cosa cambierebbe. */
function RegoleErrori({ live, attuali }: { live: { data?: RegoleData; error?: string; reload: () => Promise<void> }; attuali: number }) {
  const show = useNotice()
  const dati = live.data
  const [letta, setLetta] = useState<string>()
  const [bozza, setBozza] = useState<Bozza>()
  const [anteprima, setAnteprima] = useState<Proposta[]>()
  const [occupato, setOccupato] = useState(false)
  // La bozza riparte dal file solo quando il file è davvero un altro (altro etag): un ricaricamento uguale non cancella quello che stai scrivendo.
  if (dati !== undefined && letta !== dati.etag) {
    setLetta(dati.etag)
    setBozza(comeTesto(dati.regole))
  }
  const esito = dati === undefined || bozza === undefined ? undefined : leggiBozza(bozza, dati.limiti)
  const regole = esito !== undefined && 'regole' in esito ? esito.regole : undefined
  const cambiata = regole !== undefined && dati !== undefined && !uguali(regole, dati.regole)
  const chiave = cambiata ? JSON.stringify(regole) : ''

  useEffect(() => {
    if (chiave === '') {
      setAnteprima(undefined)
      return
    }
    let attuale = true
    const timer = window.setTimeout(() => {
      call<{ proposte: Proposta[] }>('POST', '/api/regole/anteprima', { regole: JSON.parse(chiave) as Regole }).then(
        r => attuale && setAnteprima(r.proposte),
        () => attuale && setAnteprima(undefined),
      )
    }, 400)
    return () => {
      attuale = false
      window.clearTimeout(timer)
    }
  }, [chiave])

  const salva = async (e: FormEvent) => {
    e.preventDefault()
    if (regole === undefined || dati === undefined) return
    setOccupato(true)
    try {
      await call('POST', '/api/regole', { regole, etag: dati.etag })
      show('Regole salvate')
    } catch (err) {
      show((err as Error).message, true)
    } finally {
      // I pulsanti restano spenti finché non arriva l'etag nuovo: un secondo clic con quello vecchio darebbe un falso conflitto.
      await live.reload()
      setOccupato(false)
    }
  }

  return (
    <section className="section">
      <header className="section-head">
        <h2>Regole di rilevamento</h2>
        <p className="muted">Quando il sito propone di migliorare un agente. Sono solo numeri, con un minimo e un massimo: non eseguono niente</p>
      </header>
      {live.error ? (
        <Empty>{live.error}</Empty>
      ) : dati === undefined || bozza === undefined ? (
        <Empty>Leggo le regole…</Empty>
      ) : (
        <form className="form run-form" onSubmit={e => void salva(e)}>
          {dati.avviso !== undefined && (
            <p className="form-note" role="status">
              {dati.avviso}
            </p>
          )}
          <fieldset>
            <legend>{dati.personalizzate ? 'Soglie (le tue)' : 'Soglie (predefinite)'}</legend>
            {CAMPI.map(c => (
              <Campo key={c.chiave} label={c.label} hint={c.hint}>
                <input
                  type="number"
                  inputMode="decimal"
                  min={dati.limiti[c.chiave].min}
                  max={dati.limiti[c.chiave].max}
                  step={c.step}
                  value={bozza[c.chiave]}
                  onChange={e => setBozza({ ...bozza, [c.chiave]: e.target.value })}
                />
              </Campo>
            ))}
          </fieldset>
          {esito !== undefined && 'errore' in esito && (
            <p className="form-error" role="alert">
              {esito.errore}
            </p>
          )}
          {anteprima !== undefined && (
            <div className="form-note" role="status">
              Con queste regole: {anteprima.length === 0 ? 'nessuna proposta' : `${anteprima.length} ${anteprima.length === 1 ? 'proposta' : 'proposte'}`} (ora {attuali}).
              {anteprima.length > 0 && (
                <ul className="rows">
                  {anteprima.map(p => (
                    <li key={`${p.agente}-${p.tipo}`} className="row">
                      <div className="row-main">
                        <strong>{p.agente}</strong>
                        <span className="row-sub">{p.testo}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="detail-actions">
            <button type="submit" className="primary" disabled={occupato || !cambiata}>
              Salva le regole
            </button>
            <button type="button" disabled={occupato || !cambiata} onClick={() => setBozza(comeTesto(dati.regole))}>
              Annulla le modifiche
            </button>
            <button type="button" disabled={occupato} onClick={() => setBozza(comeTesto(dati.predefinite))}>
              Usa i valori predefiniti
            </button>
          </div>
        </form>
      )}
    </section>
  )
}

export function Salute({ onRead }: { onRead: (reading: Reading) => void }) {
  const lint = useLive<{ issues: LintIssue[] }>('/api/lint', 'brain', 500)
  const issues = lint.data?.issues
  const proposte = useLive<{ proposte: Proposta[] }>('/api/proposte', 'storico', 500).data?.proposte ?? []
  const regole = useLive<RegoleData>('/api/regole', 'storico')
  const giorni = regole.data?.regole.finestraGiorni ?? 30

  return (
    <section className="page">
      <header className="page-head">
        <h1>Salute del cervello</h1>
        <p className="lead">Cosa sistemare perché le note si ritrovino e restino vere</p>
      </header>
      {lint.error ? (
        <Empty>{lint.error}</Empty>
      ) : issues === undefined ? (
        <Empty>Controllo le note…</Empty>
      ) : issues.length === 0 ? (
        <Empty>Tutto in ordine: nessun problema trovato</Empty>
      ) : (
        GROUPS.map(g => {
          const list = issues.filter(i => i.kind === g.kind)
          if (list.length === 0) return null
          return (
            <section className="section" key={g.kind}>
              <header className="section-head">
                <h2>
                  {g.title} <span className="meta">{list.length}</span>
                </h2>
                <p className="muted">{g.hint}</p>
              </header>
              <ul className="rows">
                {list.map((i, n) => (
                  <li key={`${i.path}-${n}`} className="row">
                    <button type="button" className="row-main row-button" onClick={() => onRead({ path: i.path, title: i.title })}>
                      <strong>{i.title}</strong>
                      <span className="row-sub">
                        {i.path} · {i.detail}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )
        })
      )}
      {proposte.length > 0 && (
        <section className="section">
          <header className="section-head">
            <h2>
              Agenti da migliorare <span className="meta">{proposte.length}</span>
            </h2>
            <p className="muted">Dalle corse degli ultimi {giorni} giorni: le impostazioni si cambiano dalla scheda dell’agente, nell’Ufficio</p>
          </header>
          <ul className="rows">
            {proposte.map(p => (
              <li key={`${p.agente}-${p.tipo}`} className="row">
                <div className="row-main">
                  <strong>{p.agente}</strong>
                  <span className="row-sub">{p.testo}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <RegoleErrori live={regole} attuali={proposte.length} />
    </section>
  )
}
