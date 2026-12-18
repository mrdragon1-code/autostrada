// La cronologia delle chat di Claude Code: a sinistra le sessioni di tutti i progetti, a destra la conversazione
// scelta (i tuoi messaggi e le risposte di Claude, con gli strumenti usati). Sola lettura.
import { useEffect, useMemo, useState } from 'react'

import { ago, call, clock, day, num, shortModel, type ChatMessage, type ChatSession, type History as HistoryData } from '../api'
import { Empty, Icon, ModelTag, useNotice } from '../parts/ui'

export interface ChatRef {
  project: string
  id: string
}

interface Props {
  history?: HistoryData
  error?: string
  selected?: ChatRef
  onSelect: (ref: ChatRef) => void
  reload: () => Promise<void>
}

export function History({ history, error, selected, onSelect, reload }: Props) {
  const [filter, setFilter] = useState('')
  const sessions = useMemo(() => {
    const f = filter.trim().toLowerCase()
    return (history?.sessions ?? []).filter(s => f === '' || s.title.toLowerCase().includes(f) || s.folder.toLowerCase().includes(f))
  }, [history, filter])
  const chosen = history?.sessions.find(s => s.project === selected?.project && s.id === selected?.id)

  return (
    <section className="page">
      <header className="page-head">
        <h1>Cronologia</h1>
        <p className="lead">Le tue chat con Claude Code in tutti i progetti, dalla più recente</p>
      </header>
      <div className="chat-layout">
        <section className="panel chat-list">
          <div className="chat-tools">
            <label className="field-inline">
              <Icon name="search" />
              <input type="search" value={filter} placeholder="Cerca per titolo o cartella" aria-label="Cerca nelle chat" onChange={e => setFilter(e.target.value)} />
            </label>
            <button type="button" className="icon-button" aria-label="Aggiorna l’elenco" title="Aggiorna l’elenco" onClick={() => void reload()}>
              <Icon name="refresh" />
            </button>
          </div>
          {error ? (
            <Empty>{error}</Empty>
          ) : history === undefined ? (
            <Empty>Leggo le chat…</Empty>
          ) : sessions.length === 0 ? (
            <Empty>{filter ? `Nessuna chat per “${filter}”` : 'Ancora nessuna chat salvata'}</Empty>
          ) : (
            <ul className="chat-items">
              {sessions.map(s => (
                <li key={`${s.project}/${s.id}`}>
                  <button type="button" className="chat-item" aria-current={s === chosen ? 'true' : undefined} onClick={() => onSelect({ project: s.project, id: s.id })}>
                    <span className="chat-item-title">{s.title}</span>
                    <span className="meta">
                      {s.folder} · {num(s.prompts)} {s.prompts === 1 ? 'richiesta' : 'richieste'} · {ago(s.updatedMs)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        {chosen ? <Conversation key={`${chosen.project}/${chosen.id}`} session={chosen} /> : (
          <section className="panel chat-view">
            <Empty>Scegli una chat per rileggerla</Empty>
          </section>
        )}
      </div>
    </section>
  )
}

function Conversation({ session }: { session: ChatSession }) {
  const [messages, setMessages] = useState<ChatMessage[]>()
  const [total, setTotal] = useState(0)
  const show = useNotice()
  useEffect(() => {
    const query = new URLSearchParams({ project: session.project, id: session.id })
    call<{ messages: ChatMessage[]; total: number }>('GET', `/api/history/session?${query}`).then(
      r => {
        setMessages(r.messages)
        setTotal(r.total)
      },
      (err: Error) => show(err.message, true),
    )
  }, [session.project, session.id, session.updatedMs, show])

  return (
    <section className="panel chat-view">
      <header className="chat-head">
        <h2>{session.title}</h2>
        <p className="meta">
          {session.folder} · {day(session.startedMs)} {clock(session.startedMs)} {session.model && <ModelTag model={shortModel(session.model)} />}
        </p>
      </header>
      {messages === undefined ? (
        <Empty>Apro la chat…</Empty>
      ) : (
        <ol className="messages">
          {total > messages.length && <li className="meta">Mostro gli ultimi {num(messages.length)} messaggi di {num(total)}</li>}
          {messages.map((m, i) => (
            <li key={i} className={`message is-${m.role}`}>
              <header className="message-head">
                <strong>{m.role === 'tu' ? 'Tu' : 'Claude'}</strong>
                {m.t > 0 && <time className="meta">{clock(m.t)}</time>}
              </header>
              {m.text && <p className="message-text">{m.text}</p>}
              {m.tools.length > 0 && (
                <p className="message-tools">
                  {m.tools.map(t => (
                    <code key={t}>{t.replace(/^mcp__/, '').replace(/__/g, ' · ')}</code>
                  ))}
                </p>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
