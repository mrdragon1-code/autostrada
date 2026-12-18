// Le corse di Claude Code lanciate dal sito: si sceglie l'agente, con cosa parte (piano Pro, PizzaRouter o una chiave) e in quale
// progetto lavora. Ogni corsa ha le sue credenziali e gira in un sandbox; i permessi che chiede compaiono in Approvazioni.
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react'

import { call, clock, shortModel, useLive, type Agenti, type Brain, type Corsa, type Corse as CorseData, type CopieData, type ProfiloVisto } from '../api'
import { Empty, ModelTag, useNotice } from '../parts/ui'
import { EFFORTS, MODELS } from './Agenti'
import { CopieIsolate } from './CopieIsolate'
import { COSTO, StoricoCorse } from './StoricoCorse'

const MAX_PROMPT = 20_000
const CORSA_MODELS = MODELS.filter(([value]) => value !== '' && value !== 'inherit')
const STATI: Record<Corsa['stato'], string> = { 'in-corso': 'in corso', finita: 'finita', fallita: 'fallita', fermata: 'fermata' }

const useNow = (active: boolean) => {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])
  return now
}

/** Come `useState` per un testo, ma la scelta resta per la sessione del browser: tornando alla pagina non si riparte da zero. */
function useRemembered(key: string): [string, (value: string) => void] {
  const [value, setValue] = useState(() => {
    try {
      return sessionStorage.getItem(key) ?? ''
    } catch {
      return ''
    }
  })
  const set = useCallback(
    (next: string) => {
      setValue(next)
      try {
        sessionStorage.setItem(key, next)
      } catch {
        // Senza archivio la scelta vale solo finché la pagina è aperta.
      }
    },
    [key],
  )
  return [value, set]
}

/** "42 s", "3 min 05 s". */
function durata(ms: number) {
  const secondi = Math.max(0, Math.round(ms / 1000))
  return secondi < 60 ? `${secondi} s` : `${Math.floor(secondi / 60)} min ${String(secondi % 60).padStart(2, '0')} s`
}

function Campo({ label, hint, wide = false, children }: { label: string; hint?: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className={wide ? 'is-wide' : undefined}>
      <span>{label}</span>
      {children}
      {hint !== undefined && <small className="hint">{hint}</small>}
    </label>
  )
}

export function Corse({ brain }: { brain: Brain | undefined }) {
  const live = useLive<CorseData>('/api/runs', 'runs')
  const lista = useLive<Agenti>('/api/agenti', 'brain')
  const copie = useLive<CopieData>('/api/copie', 'runs')
  const show = useNotice()
  const [profili, setProfili] = useState<ProfiloVisto[]>()
  const [profiliError, setProfiliError] = useState<string>()
  const [agenteScelto, setAgente] = useRemembered('corse.agente')
  const [profiloScelto, setProfilo] = useRemembered('corse.profilo')
  const [progettoScelto, setProgetto] = useRemembered('corse.progetto')
  const [prompt, setPrompt] = useState('')
  const [modello, setModello] = useState('')
  const [effort, setEffort] = useState('')
  const [maxTurni, setMaxTurni] = useState('')
  const [maxSpesa, setMaxSpesa] = useState('')
  const [copiaIsolata, setCopiaIsolata] = useState(false)
  const [isBusy, setBusy] = useState(false)
  const [stopping, setStopping] = useState<string>()
  const [error, setError] = useState<string>()

  const runs = live.data?.runs ?? []
  const now = useNow(runs.some(r => r.stato === 'in-corso'))
  const abilitato = live.data?.abilitato ?? false
  const limiti = lista.data?.limiti
  const progetti = (brain?.projects ?? []).filter(p => p.cartella !== '')
  // Una scelta ricordata che non esiste più (agente tolto, chiave rimossa) conta come nessuna scelta.
  const definizione = lista.data?.agents.find(a => a.name === agenteScelto)
  const agente = definizione?.name ?? ''
  const scelto = profili?.find(p => p.profilo === profiloScelto)
  const profilo = scelto?.profilo ?? ''
  const progetto = progetti.find(p => p.name === progettoScelto)?.name ?? ''

  const caricaProfili = useCallback(async () => {
    try {
      setProfili((await call<{ profili: ProfiloVisto[] }>('GET', '/api/profiles')).profili)
      setProfiliError(undefined)
    } catch (err) {
      setProfiliError((err as Error).message)
    }
  }, [])
  useEffect(() => {
    void caricaProfili()
  }, [caricaProfili])

  // Il primo accesso proposto: PizzaRouter se è pronto, altrimenti il primo pronto.
  useEffect(() => {
    if (profilo !== '' || profili === undefined) return
    const pronti = profili.filter(p => p.stato === 'pronto')
    setProfilo((pronti.find(p => p.profilo === 'pizzarouter') ?? pronti[0] ?? profili[0])?.profilo ?? '')
  }, [profili, profilo, setProfilo])

  const scegliAgente = (nome: string) => {
    setAgente(nome)
    const proposto = lista.data?.agents.find(a => a.name === nome)?.profilo
    if (proposto !== undefined && proposto !== '' && profili?.some(p => p.profilo === proposto)) setProfilo(proposto)
  }

  const lancia = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(undefined)
    try {
      await call('POST', '/api/run', {
        profilo,
        progetto,
        prompt,
        ...(agente === '' ? {} : { agente }),
        ...(modello === '' ? {} : { modello }),
        ...(effort === '' ? {} : { effort }),
        ...(maxTurni === '' ? {} : { maxTurni: Number(maxTurni) }),
        ...(maxSpesa === '' ? {} : { maxSpesa: Number(maxSpesa) }),
        ...(copiaIsolata ? { copiaIsolata: true } : {}),
      })
      setPrompt('')
      show('Corsa avviata: i permessi che chiede li trovi in Approvazioni')
      live.reload()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const ferma = async (id: string) => {
    setStopping(id)
    try {
      await call('POST', '/api/run/stop', { id })
    } catch (err) {
      show((err as Error).message, true)
    } finally {
      setStopping(undefined)
      live.reload()
    }
  }

  const etichettaProfilo = (valore: string) => profili?.find(p => p.profilo === valore)?.etichetta ?? valore
  const pronto = scelto?.stato === 'pronto'
  const modelloDi = definizione === undefined || definizione.model === '' || definizione.model === 'inherit' ? 'sonnet' : shortModel(definizione.model)

  return (
    <section className="page">
      <header className="page-head">
        <h1>Corse</h1>
        <p className="lead">Claude Code lanciato da qui, con le sue credenziali e in un sandbox. Quello che chiede di fare e non è già permesso arriva in Approvazioni</p>
      </header>

      {!abilitato && live.data !== undefined && <p className="form-note">Le corse non sono disponibili: {live.data.motivo}</p>}

      <form className="form run-form" onSubmit={e => void lancia(e)}>
        <fieldset disabled={!abilitato}>
          <legend>Nuova corsa</legend>
          <Campo label="Agente" hint={definizione?.description ?? 'Senza agente è Claude Code con le sue istruzioni normali.'} wide>
            <select value={agente} onChange={e => scegliAgente(e.target.value)}>
              <option value="">Nessun agente</option>
              {(lista.data?.agents ?? []).map(a => (
                <option key={a.name} value={a.name}>
                  {a.name}
                </option>
              ))}
            </select>
          </Campo>
          <Campo label="Con cosa parte" hint="Ogni accesso ha la sua cartella di configurazione: il piano Pro, PizzaRouter e le chiavi non si mescolano.">
            <select value={profilo} onChange={e => setProfilo(e.target.value)} required>
              {profili === undefined && <option value="">{profiliError ?? 'Controllo gli accessi…'}</option>}
              {(profili ?? []).map(p => (
                <option key={p.profilo} value={p.profilo}>
                  {p.etichetta}
                  {p.stato === 'pronto' ? '' : ` · ${p.stato === 'da-collegare' ? 'da collegare' : 'errore'}`}
                </option>
              ))}
            </select>
          </Campo>
          <Campo label="Progetto" hint={progetti.length === 0 ? 'Nessun progetto ha una cartella di lavoro nella sua scheda.' : 'Lavora nella cartella del progetto, e legge le sue note.'}>
            <select value={progetto} onChange={e => setProgetto(e.target.value)} required>
              <option value="">Scegli…</option>
              {progetti.map(p => (
                <option key={p.name} value={p.name} title={p.cartella}>
                  {p.name}
                </option>
              ))}
            </select>
          </Campo>
          {scelto !== undefined && !pronto && (
            <div className="form-note is-wide" role="status">
              <p>{scelto.dettaglio}</p>
              {scelto.comando !== undefined && (
                <p>
                  Collegalo dal terminale: <code>{scelto.comando}</code>
                </p>
              )}
              <button type="button" className="link" onClick={() => void caricaProfili()}>
                Ricontrolla
              </button>
            </div>
          )}
          <Campo label="Cosa deve fare" hint={`${prompt.length.toLocaleString('it-IT')} / ${MAX_PROMPT.toLocaleString('it-IT')} caratteri`} wide>
            <textarea rows={6} value={prompt} onChange={e => setPrompt(e.target.value)} maxLength={MAX_PROMPT} required />
          </Campo>
          <Campo label="Modello">
            <select value={modello} onChange={e => setModello(e.target.value)}>
              <option value="">Quello dell’agente ({modelloDi})</option>
              {CORSA_MODELS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Campo>
          <Campo label="Ragionamento" hint="Quanto ragiona prima di rispondere: più alto è più accurato ma più lento e costoso.">
            <select value={effort} onChange={e => setEffort(e.target.value)}>
              <option value="">{definizione?.effort ? `Quello dell’agente (${definizione.effort})` : 'Predefinito di Claude'}</option>
              {EFFORTS.filter(([value]) => value !== '').map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Campo>
          <Campo label="Turni massimi" hint="Dopo questi turni la corsa si ferma.">
            <input
              type="number"
              min={limiti?.maxTurni.min}
              max={limiti?.maxTurni.max}
              step={1}
              value={maxTurni}
              placeholder={String(definizione?.maxTurns ?? limiti?.maxTurni.predefinito ?? '')}
              onChange={e => setMaxTurni(e.target.value)}
            />
          </Campo>
          <Campo label="Spesa massima ($)" hint="Oltre questa stima la corsa si ferma. Col piano Pro non si paga a consumo, ma il limite resta.">
            <input
              type="number"
              min={limiti?.maxSpesa.min}
              max={limiti?.maxSpesa.max}
              step={0.01}
              value={maxSpesa}
              placeholder={String(definizione?.maxSpesa ?? limiti?.maxSpesa.predefinito ?? '')}
              onChange={e => setMaxSpesa(e.target.value)}
            />
          </Campo>
          <div className="copia-scelta is-wide">
            <label className="check">
              <input type="checkbox" checked={copiaIsolata} onChange={e => setCopiaIsolata(e.target.checked)} />
              <span>Su una copia isolata dei file</span>
            </label>
            <small className="hint">
              Lavora su una copia dei file dell’ultimo commit: il progetto non cambia finché non tieni le modifiche (in un ramo nuovo) o le scarti. Serve un repo git con almeno un commit; non porta con sé node_modules, .env e i file ignorati.
            </small>
          </div>
        </fieldset>
        {error !== undefined && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="detail-actions">
          <button type="submit" className="primary" disabled={!abilitato || isBusy || !pronto || progetto === '' || prompt.trim() === ''}>
            {isBusy ? 'Avvio…' : 'Avvia la corsa'}
          </button>
        </footer>
      </form>

      <section className="section">
        <header className="section-head">
          <h2>Corse</h2>
          <p className="muted">Si vedono finché il sito è acceso: le ultime 30</p>
        </header>
        {live.error ? (
          <Empty>{live.error}</Empty>
        ) : live.data === undefined ? (
          <Empty>Leggo le corse…</Empty>
        ) : runs.length === 0 ? (
          <Empty>Nessuna corsa</Empty>
        ) : (
          <ul className="rows">
            {runs.map(c => (
              <li key={c.id} className="row run">
                <span className={c.stato === 'in-corso' ? 'live-dot' : `state-dot${c.stato === 'finita' ? ' is-completed' : c.stato === 'fallita' ? ' is-failed' : ''}`} aria-hidden="true" />
                <div className="row-main">
                  <strong>
                    {c.agente === '' ? 'Claude' : c.agente}{' '}
                    <span className="meta">
                      · {STATI[c.stato]} · {etichettaProfilo(c.profilo)} · {c.progetto}
                      {c.copia !== null && ' · copia isolata'}
                    </span>
                  </strong>
                  <span className="row-sub">{c.prompt}</span>
                  {c.stato === 'in-corso' && <span className="row-sub">{c.attivita === '' ? 'sta pensando…' : c.attivita}</span>}
                  {c.errore !== '' && <span className="run-text run-error">{c.errore}</span>}
                  {c.risultato !== '' && (
                    <details className="run-result">
                      <summary>Risultato</summary>
                      <pre className="note-text">{c.risultato}</pre>
                    </details>
                  )}
                </div>
                <div className="run-side">
                  <ModelTag model={shortModel(c.modello)} effort={c.effort} />
                  <span className="meta">
                    {clock(c.inizio)} · {durata((c.fine ?? now) - c.inizio)}
                  </span>
                  {(c.turni !== null || c.costo !== null) && (
                    <span className="meta" title="Stima di Claude Code: col piano Pro non si paga a consumo">
                      {c.turni === null ? '' : `${c.turni} turni`}
                      {c.turni !== null && c.costo !== null ? ' · ' : ''}
                      {c.costo === null ? '' : `≈ ${COSTO.format(c.costo)} $`}
                    </span>
                  )}
                  {c.stato === 'in-corso' && (
                    <button type="button" className="danger" disabled={stopping === c.id} onClick={() => void ferma(c.id)}>
                      {stopping === c.id ? 'Fermo…' : 'Ferma'}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {(abilitato || (copie.data?.copie.length ?? 0) > 0) && <CopieIsolate copie={copie.data?.copie} errore={copie.error} ricarica={() => void copie.reload()} />}

      <StoricoCorse etichetta={etichettaProfilo} />
    </section>
  )
}
