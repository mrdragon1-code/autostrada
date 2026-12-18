// La salute del cervello: note orfane, collegamenti rotti, note senza descrizione o ferme da tempo, doppioni; e le proposte
// per gli agenti ricavate dallo storico delle corse. Sono solo proposte: il sito non riscrive mai una nota né un agente da solo.
import { useLive, type LintIssue, type LintKind, type Proposta } from '../api'
import type { Reading } from '../App'
import { Empty } from '../parts/ui'

const GROUPS: { kind: LintKind; title: string; hint: string }[] = [
  { kind: 'collegamento-rotto', title: 'Collegamenti rotti', hint: 'Un [[collegamento]] che non porta a nessuna nota: crea la nota o correggi il nome' },
  { kind: 'orfana', title: 'Note orfane', hint: 'Nessuno le collega e non collegano niente: aggiungi un [[collegamento]] o cancellale' },
  { kind: 'senza-descrizione', title: 'Senza descrizione', hint: 'La riga description serve a ritrovare la nota e a dire ad Claude quando leggerla' },
  { kind: 'vecchia', title: 'Ferme da tempo', hint: 'Attive ma non aggiornate da oltre 180 giorni: rivedile, o segnale come stale o superseded' },
  { kind: 'doppione', title: 'Forse doppie', hint: 'Titolo e descrizione quasi uguali a un’altra nota: uniscile, o segna la vecchia come superseded' },
  { kind: 'collegamento-mancante', title: 'Collegamenti mancanti', hint: 'Il testo nomina un’altra nota senza collegarla: aggiungi il [[collegamento]]' },
]

export function Salute({ onRead }: { onRead: (reading: Reading) => void }) {
  const lint = useLive<{ issues: LintIssue[] }>('/api/lint', 'brain', 500)
  const issues = lint.data?.issues
  const proposte = useLive<{ proposte: Proposta[] }>('/api/proposte', 'storico', 500).data?.proposte ?? []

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
            <p className="muted">Dalle corse degli ultimi 30 giorni: le impostazioni si cambiano dalla scheda dell’agente, nell’Ufficio</p>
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
    </section>
  )
}
