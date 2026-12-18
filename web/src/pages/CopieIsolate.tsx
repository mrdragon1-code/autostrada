// Le copie isolate delle corse: cosa ha cambiato l'agente rispetto all'ultimo commit, e la scelta di tenerlo (un ramo nel repo, mai
// quello in uso) o scartarlo. Il progetto vero non lo scrive nessuno finché non si sceglie.
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import { call, clock, type CopiaIsolata, type CopiaTenuta, type FileCopia, type ModificheCopia, type PatchCopia } from '../api'
import { Empty, useNotice } from '../parts/ui'

const STATO: Record<FileCopia['stato'], string> = { modificato: 'modificato', nuovo: 'nuovo', cancellato: 'cancellato', tipo: 'tipo cambiato', speciale: 'file speciale' }
const MAX_RIGHE = 2000
// Controlli e caratteri invisibili o che invertono la lettura: l'agente li può mettere in un nome o in una riga per ingannare chi legge.
const NASCOSTI = /[^\P{Cc}\t]|[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e0fff}]/gu

/** Il testo dell'agente com'è, ma con i caratteri nascosti scritti per esteso (‹U+202E›). */
const visibile = (testo: string) => testo.replace(NASCOSTI, c => `‹U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}›`)

/** Un percorso come si scrive nel terminale: tra apici, se serve. */
const nelTerminale = (valore: string) => (/^[\w@%+=:,./-]+$/.test(valore) ? valore : `'${valore.replace(/'/g, `'\\''`)}'`)

/** Le righe da mostrare, ognuna con il suo tipo: dentro un blocco conta solo il primo carattere, così una riga cancellata che comincia con «-- » non passa per intestazione. */
function righeDiff(testo: string) {
  const tutte = testo.replace(/\n$/, '').split('\n')
  let dentro = false
  const righe = tutte.slice(0, MAX_RIGHE).map(grezza => {
    const riga = grezza.replace(/\r$/, '')
    let tipo: string | undefined
    if (riga.startsWith('diff --git')) {
      dentro = false
      tipo = 'is-meta'
    } else if (riga.startsWith('@@')) {
      dentro = true
      tipo = 'is-hunk'
    } else if (!dentro || riga.startsWith('\\')) tipo = 'is-meta'
    else if (riga.startsWith('+')) tipo = 'is-add'
    else if (riga.startsWith('-')) tipo = 'is-del'
    return { tipo, testo: visibile(riga) }
  })
  return { righe, lunga: tutte.length > MAX_RIGHE }
}

function Differenza({ patch, file }: { patch: PatchCopia; file: FileCopia }) {
  const { righe, lunga } = useMemo(() => righeDiff(patch.testo), [patch.testo])
  if (file.stato === 'speciale') return <p className="meta">È un file speciale (non un file normale): non si può mostrare né tenere. Toglilo dalla copia, o scartala.</p>
  if (patch.binario) return <p className="meta">File binario, o troppo grande per mostrarlo: non si vede il contenuto.</p>
  if (patch.testo === '') return <p className="meta">Nessuna differenza da mostrare.</p>
  return (
    <>
      <pre className="diff" role="region" tabIndex={0} aria-label={`Differenze di ${visibile(patch.file)}`}>
        {righe.map((riga, i) => (
          <span key={i} className={riga.tipo}>
            {`${riga.testo}\n`}
          </span>
        ))}
      </pre>
      {(lunga || patch.troncato) && <p className="meta">La differenza è più lunga di quanto si mostra: il resto non si vede.</p>}
    </>
  )
}

function Modifiche({ copia, ricarica }: { copia: CopiaIsolata; ricarica: number }) {
  const [cambi, setCambi] = useState<ModificheCopia>()
  const [errore, setErrore] = useState<string>()
  const [scelto, setScelto] = useState<string>()
  const [patch, setPatch] = useState<PatchCopia>()
  const [patchErrore, setPatchErrore] = useState<string>()

  useEffect(() => {
    let attuale = true
    call<ModificheCopia>('GET', `/api/copie/modifiche?id=${encodeURIComponent(copia.id)}`).then(
      letto => {
        if (!attuale) return
        setCambi(letto)
        setErrore(undefined)
      },
      (err: unknown) => attuale && setErrore((err as Error).message),
    )
    return () => {
      attuale = false
    }
  }, [copia.id, copia.inCorso, ricarica])

  useEffect(() => {
    if (scelto === undefined) return
    let attuale = true
    call<PatchCopia>('GET', `/api/copie/patch?id=${encodeURIComponent(copia.id)}&file=${encodeURIComponent(scelto)}`).then(
      letta => {
        if (!attuale) return
        setPatch(letta)
        setPatchErrore(undefined)
      },
      (err: unknown) => attuale && setPatchErrore((err as Error).message),
    )
    return () => {
      attuale = false
    }
  }, [copia.id, copia.inCorso, ricarica, scelto])

  const scegli = (percorso: string) => {
    setScelto(percorso === scelto ? undefined : percorso)
    setPatch(undefined)
    setPatchErrore(undefined)
  }

  if (errore !== undefined) return <p className="form-error" role="alert">{visibile(errore)}</p>
  if (cambi === undefined) return <Empty>Leggo le modifiche…</Empty>
  const file = cambi.file.find(f => f.path === scelto)
  return (
    <div className="copia-cambi">
      {cambi.file.length === 0 ? (
        <p className="meta">Nessuna modifica{copia.inCorso ? ' per ora' : ''}.</p>
      ) : (
        <ul className="copia-file" aria-label="File cambiati">
          {cambi.file.map(f => (
            <li key={f.path}>
              <button type="button" className={`copia-voce${f.path === scelto ? ' is-selected' : ''}`} aria-pressed={f.path === scelto} onClick={() => scegli(f.path)}>
                <span className={`copia-stato is-${f.stato}`}>{STATO[f.stato]}</span>
                <span className="copia-nome">{visibile(f.path)}</span>
                {f.aggiunte !== null && f.rimosse !== null && (
                  <span className="meta">
                    +{f.aggiunte} −{f.rimosse}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {cambi.troncato && <p className="warn">Ci sono più file di quanti se ne mostrano: da qui non si possono tenere. Scarta la copia, o chiedi all’agente di fare meno.</p>}
      {cambi.annidati.length > 0 && (
        <p className="warn">
          Dentro la copia c’è un altro repo git ({cambi.annidati.slice(0, 3).map(visibile).join(', ')}): non si tiene da qui.
        </p>
      )}
      {file !== undefined && (
        <div className="copia-patch">
          {patchErrore !== undefined ? <p className="form-error" role="alert">{visibile(patchErrore)}</p> : patch === undefined ? <Empty>Leggo la differenza…</Empty> : <Differenza patch={patch} file={file} />}
        </div>
      )}
    </div>
  )
}

function Copia({ copia, onChange, onTenuta }: { copia: CopiaIsolata; onChange: () => void; onTenuta: (tenuta: CopiaTenuta) => void }) {
  const show = useNotice()
  const avviso = useId()
  const [aperta, setAperta] = useState(false)
  const [ricarica, setRicarica] = useState(0)
  const [occupata, setOccupata] = useState<'tieni' | 'scarta'>()
  const [chiede, setChiede] = useState(false)
  const [errore, setErrore] = useState<string>()
  const scarta = useRef<HTMLButtonElement>(null)
  const tornaAScarta = useRef(false)

  useEffect(() => {
    if (chiede || !tornaAScarta.current) return
    tornaAScarta.current = false
    scarta.current?.focus()
  }, [chiede])

  const annulla = () => {
    tornaAScarta.current = true
    setChiede(false)
  }

  const agisci = async (azione: 'tieni' | 'scarta') => {
    setOccupata(azione)
    setErrore(undefined)
    try {
      const esito = await call<CopiaTenuta | { ok: true }>('POST', `/api/copie/${azione}`, { id: copia.id })
      if (azione === 'tieni') onTenuta(esito as CopiaTenuta)
      else show('Copia scartata')
    } catch (err) {
      setErrore((err as Error).message)
      if (azione === 'scarta') annulla()
    } finally {
      setOccupata(undefined)
      onChange()
    }
  }

  return (
    <li className="row run copia">
      <span className={copia.inCorso ? 'live-dot' : 'state-dot'} aria-hidden="true" />
      <div className="row-main">
        <strong>
          {copia.progetto}{' '}
          <span className="meta">
            · {copia.inCorso ? 'la corsa ci sta lavorando' : 'corsa finita'} · {clock(copia.creata)} · parte da {copia.base.slice(0, 8)}
          </span>
        </strong>
        <span className="row-sub">{copia.attivita === '' ? 'Corsa senza descrizione' : copia.attivita}</span>
        {copia.inCorso && (
          <span className="run-text">
            {copia.completa ? 'Per tenere o scartare le modifiche aspetta che la corsa finisca, o fermala.' : 'La copia si sta ancora preparando: tra poco potrai vedere le modifiche.'}
          </span>
        )}
        {!copia.completa && !copia.inCorso && <span className="run-text">La preparazione di questa copia si è interrotta: si può solo scartarla.</span>}
        {aperta && <Modifiche copia={copia} ricarica={ricarica} />}
        {chiede && (
          <span className="run-text" id={avviso}>
            Le modifiche di questa copia vanno perse, e il progetto resta com’è.
          </span>
        )}
        {errore !== undefined && (
          <p className="form-error" role="alert">
            {visibile(errore)}
          </p>
        )}
      </div>
      <div className="run-side">
        <div className="copia-azioni">
          {aperta && (
            <button type="button" onClick={() => setRicarica(n => n + 1)}>
              Aggiorna
            </button>
          )}
          <button type="button" aria-expanded={aperta} disabled={!aperta && !copia.completa} onClick={() => setAperta(!aperta)}>
            {aperta ? 'Nascondi' : 'Modifiche'}
          </button>
        </div>
        <div className="copia-azioni">
          {chiede ? (
            <>
              <button key="si" type="button" className="danger" aria-describedby={avviso} disabled={occupata !== undefined} onClick={() => void agisci('scarta')}>
                {occupata === 'scarta' ? 'Scarto…' : 'Sì, scarta'}
              </button>
              <button key="no" type="button" autoFocus aria-describedby={avviso} disabled={occupata !== undefined} onClick={annulla}>
                No
              </button>
            </>
          ) : (
            <>
              <button key="tieni" type="button" className="primary" disabled={copia.inCorso || !copia.completa || occupata !== undefined} title={`Crea il ramo ${copia.ramo}`} onClick={() => void agisci('tieni')}>
                {occupata === 'tieni' ? 'Tengo…' : 'Tieni sul ramo'}
              </button>
              <button key="scarta" ref={scarta} type="button" className="danger" disabled={copia.inCorso || occupata !== undefined} onClick={() => setChiede(true)}>
                Scarta
              </button>
            </>
          )}
        </div>
      </div>
    </li>
  )
}

export function CopieIsolate({ copie, errore, ricarica }: { copie: CopiaIsolata[] | undefined; errore: string | undefined; ricarica: () => void }) {
  const [tenuta, setTenuta] = useState<CopiaTenuta>()
  return (
    <section className="section" aria-label="Copie isolate">
      <header className="section-head">
        <h2>Copie isolate</h2>
        <p className="muted">Le corse lanciate «su una copia isolata» lavorano su una copia dei file dell’ultimo commit: il progetto non cambia finché non scegli di tenere le modifiche (in un ramo nuovo) o di scartarle</p>
      </header>
      <div role="status">
        {tenuta !== undefined && (
          <p className="form-note">
            {tenuta.file === 1 ? 'Tenuto 1 file' : `Tenuti ${tenuta.file} file`} nel ramo <code>{tenuta.ramo}</code> del repo <code>{tenuta.repo}</code>. Per vederli: <code>git -C {nelTerminale(tenuta.repo)} diff HEAD...{tenuta.ramo}</code>
            ; per unirli: <code>git -C {nelTerminale(tenuta.repo)} merge {tenuta.ramo}</code>
          </p>
        )}
      </div>
      {errore !== undefined ? (
        <Empty>{errore}</Empty>
      ) : copie === undefined ? (
        <Empty>Leggo le copie…</Empty>
      ) : copie.length === 0 ? (
        <Empty>Nessuna copia isolata</Empty>
      ) : (
        <ul className="rows">
          {copie.map(c => (
            <Copia key={c.id} copia={c} onChange={ricarica} onTenuta={setTenuta} />
          ))}
        </ul>
      )}
    </section>
  )
}
