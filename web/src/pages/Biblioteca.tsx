// La biblioteca delle note di Obsidian: gli scaffali per argomento a sinistra, il catalogo di quello scelto a destra, «Apri in Obsidian» su ogni nota.
// Si legge e basta: i cataloghi li scrive il sito (anche per Claude Code e opencode) in sistema/biblioteca/.
import { useEffect, useMemo, useState } from 'react'

import { call, useLive, type CatalogoBib, type VaultBib } from '../api'
import { dettaglio, filtraRighe, filtraScaffali, inFila } from '../biblioteca'
import { uriObsidian } from '../grafo'
import { Empty, Icon } from '../parts/ui'

interface Scelta {
  vault: string
  id: string
}

/** `aggiornato` cambia quando la pagina rilegge la biblioteca: il catalogo aperto si rilegge (e resta com'è, filtro compreso, finché non si cambia scaffale: lo ferma la `key` di chi lo usa). */
function Catalogo({ scelta, aggiornato, onScegli }: { scelta: Scelta; aggiornato: unknown; onScegli: (id: string) => void }) {
  const [catalogo, setCatalogo] = useState<CatalogoBib>()
  const [errore, setErrore] = useState<string>()
  const [filtro, setFiltro] = useState('')
  useEffect(() => {
    let attuale = true
    setErrore(undefined)
    call<CatalogoBib>('GET', `/api/biblioteca/scaffale?vault=${encodeURIComponent(scelta.vault)}&id=${encodeURIComponent(scelta.id)}`).then(
      dati => attuale && setCatalogo(dati),
      (err: unknown) => attuale && setErrore(err instanceof Error ? err.message : String(err)),
    )
    return () => {
      attuale = false
    }
  }, [scelta.vault, scelta.id, aggiornato])
  if (errore !== undefined) return <Empty>{errore}</Empty>
  if (catalogo === undefined) return <Empty>Apro lo scaffale…</Empty>
  const righe = filtraRighe(catalogo.righe, filtro)
  return (
    <>
      <header className="section-head">
        <h2>
          {catalogo.nome} <span className="meta">{catalogo.totale} note</span>
        </h2>
        <p className="muted">{catalogo.figli.length > 0 ? 'Contiene questi scaffali: scegline uno' : `Vault «${catalogo.vault}»`}</p>
      </header>
      {catalogo.figli.length > 0 ? (
        <ul className="rows">
          {catalogo.figli.map(f => (
            <li key={f.id} className="row">
              <button type="button" className="row-main row-button" onClick={() => onScegli(f.id)}>
                <strong>{f.nome}</strong>
                <span className="row-sub">{dettaglio(f)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <label className="field-inline">
            <Icon name="search" />
            <input type="search" value={filtro} placeholder="Cerca in questo scaffale" aria-label="Cerca nelle note di questo scaffale" onChange={e => setFiltro(e.target.value)} />
          </label>
          {righe.length === 0 ? (
            <Empty>{filtro ? `Nessuna nota per “${filtro}”` : 'Scaffale vuoto'}</Empty>
          ) : (
            <ul className="rows">
              {righe.map((r, n) => {
                const uri = uriObsidian(r.uri)
                return (
                  <li key={`${n}-${r.rel}`} className="row">
                    <div className="row-main">
                      <strong>{r.titolo}</strong>
                      {r.descrizione !== '' && <span className="row-sub">{r.descrizione}</span>}
                      <span className="row-sub">
                        {r.rel}
                        {uri !== undefined && (
                          <>
                            {' · '}
                            <a className="row-link" href={uri}>
                              Apri in Obsidian
                            </a>
                          </>
                        )}
                      </span>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          {catalogo.altre > 0 && <p className="muted">Altre {catalogo.altre} note di questo scaffale: cercale per titolo in Obsidian o chiedile a Claude (biblioteca_cerca).</p>}
        </>
      )}
    </>
  )
}

export function Biblioteca() {
  const { data, error, reload } = useLive<{ vault: VaultBib[] }>('/api/biblioteca', 'brain', 500)
  const [filtro, setFiltro] = useState('')
  const [scelta, setScelta] = useState<Scelta>()
  const vault = data?.vault
  const visibili = useMemo(() => (vault ?? []).map(v => ({ v, scaffali: filtraScaffali(v.scaffali, filtro) })), [vault, filtro])

  return (
    <section className="page">
      <header className="page-head">
        <h1>Biblioteca</h1>
        <p className="lead">Le note di Obsidian raggruppate per argomento: scegli uno scaffale, trova la nota</p>
      </header>
      {error ? (
        <Empty>{error}</Empty>
      ) : vault === undefined ? (
        <Empty>Carico la biblioteca…</Empty>
      ) : vault.length === 0 ? (
        <Empty>Nessun vault di Obsidian con note. I vault si dichiarano in sistema/obsidian.json nel cervello (vedi il README).</Empty>
      ) : (
        <div className="chat-layout">
          <section className="panel chat-list">
            <div className="chat-tools">
              <label className="field-inline">
                <Icon name="search" />
                <input type="search" value={filtro} placeholder="Cerca uno scaffale" aria-label="Cerca tra gli scaffali" onChange={e => setFiltro(e.target.value)} />
              </label>
              <button type="button" className="icon-button" aria-label="Aggiorna la biblioteca" title="Aggiorna la biblioteca" onClick={() => void reload()}>
                <Icon name="refresh" />
              </button>
            </div>
            {visibili.map(({ v, scaffali }) => {
              const uri = uriObsidian(v.uri)
              return (
                <div key={v.id}>
                  <p className="muted">
                    Vault «{v.nome}» · {v.note} note
                    {v.troncato && ' (ce ne sono di più: le altre non ci sono)'}
                    {uri !== undefined && (
                      <>
                        {' · '}
                        <a className="row-link" href={uri}>
                          Apri in Obsidian
                        </a>
                      </>
                    )}
                  </p>
                  {scaffali.length === 0 ? (
                    <Empty>{`Nessuno scaffale per “${filtro}”`}</Empty>
                  ) : (
                    <ul className="chat-items">
                      {inFila(scaffali).map(({ scaffale: s, livello }) => (
                        <li key={s.id} style={{ paddingLeft: livello * 14 }}>
                          <button type="button" className="chat-item" aria-current={scelta?.vault === v.id && scelta.id === s.id ? 'true' : undefined} onClick={() => setScelta({ vault: v.id, id: s.id })}>
                            <span className="chat-item-title">{s.nome}</span>
                            <span className="meta">{dettaglio(s)}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )
            })}
          </section>
          <section className="panel">{scelta === undefined ? <Empty>Scegli uno scaffale a sinistra</Empty> : <Catalogo key={`${scelta.vault}/${scelta.id}`} scelta={scelta} aggiornato={data} onScegli={id => setScelta({ vault: scelta.vault, id })} />}</section>
        </div>
      )}
    </section>
  )
}
