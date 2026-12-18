// Le richieste di permesso degli agenti: ogni richiesta si consente una volta, si nega o ferma l'agente.
// Se nessuno decide in tempo la richiesta scade e non viene mai consentita da sola.
import { useEffect, useState } from 'react'

import { call, useLive, type Approval } from '../api'
import { Empty, useNotice } from '../parts/ui'

const SOURCES: Record<Approval['fonte'], string> = { opencode: 'opencode', claude: 'Claude Code' }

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
        <p className="lead">Cosa gli agenti chiedono di fare. Consenti vale per questa sola richiesta; se non decidi, scade e non viene consentita</p>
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
            const left = Math.max(0, Math.round((a.scade - now) / 1000))
            return (
              <li key={a.id} className="row approval">
                <div className="row-main">
                  <strong>
                    {a.strumento} <span className="meta">· {SOURCES[a.fonte]} · {a.agente}</span>
                  </strong>
                  <code className="approval-text">{a.etichetta || '(nessun dettaglio)'}</code>
                  {a.parziale && <span className="row-sub">Non si vede per intero (troppo lunga o con parti nascoste): da qui si può solo negare</span>}
                  <span className="row-sub">scade tra {left} s</span>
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
    </section>
  )
}
