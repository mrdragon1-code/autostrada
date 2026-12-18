// Una nota del cervello: si legge, e si modifica se il server dice che si può (non le copie della memoria).
import { useEffect, useState } from 'react'

import type { Reading } from '../App'
import { call, day, type Backlink, type Collegata } from '../api'
import { descriviCollegata, uriObsidian } from '../grafo'
import type { ChatRef } from '../pages/History'
import { Dialog, useNotice } from './ui'

interface Props {
  reading: Reading
  onClose: () => void
  onSaved: () => void
  onOpen: (reading: Reading) => void
  onSession: (ref: ChatRef) => void
  onGraph: (path: string) => void
}

export function NoteReader({ reading, onClose, onSaved, onOpen, onSession, onGraph }: Props) {
  const [note, setNote] = useState<{ path: string; text: string; etag: string; editable: boolean }>()
  const [draft, setDraft] = useState<string>()
  const [backlinks, setBacklinks] = useState<Backlink[]>([])
  const [collegate, setCollegate] = useState<Collegata[]>([])
  // Dove aprire questa nota in Obsidian: c'è solo se il cervello è tra i vault che Obsidian conosce.
  const [inObsidian, setInObsidian] = useState<string>()
  const show = useNotice()

  // `stale`: aprendo di fila due note (dai "Citata da"), la risposta della prima non deve coprire la seconda.
  useEffect(() => {
    let stale = false
    setNote(undefined)
    call<{ path: string; text: string; etag: string; editable: boolean }>('GET', `/api/note?path=${encodeURIComponent(reading.path)}`).then(
      n => {
        if (stale) return
        setNote(n)
        if (reading.edit && n.editable) setDraft(n.text)
      },
      (err: Error) => {
        if (stale) return
        show(err.message, true)
        onClose()
      },
    )
    return () => {
      stale = true
    }
  }, [reading, show, onClose])

  useEffect(() => {
    let stale = false
    setBacklinks([])
    call<{ links: Backlink[] }>('GET', `/api/backlinks?path=${encodeURIComponent(reading.path)}`).then(
      r => !stale && setBacklinks(r.links),
      () => undefined,
    )
    return () => {
      stale = true
    }
  }, [reading.path])

  // Le collegate (scritte e dedotte, con le sessioni) sono un di più: se mancano, la nota si legge lo stesso.
  useEffect(() => {
    let stale = false
    setCollegate([])
    setInObsidian(undefined)
    call<{ items: Collegata[]; obsidian?: string }>('GET', `/api/collegate?path=${encodeURIComponent(reading.path)}`).then(
      r => {
        if (stale) return
        setCollegate(r.items)
        setInObsidian(uriObsidian(r.obsidian))
      },
      () => undefined,
    )
    return () => {
      stale = true
    }
  }, [reading.path])

  // Chi cita questa nota sta già sotto «Citata da».
  const altreCollegate = collegate.filter(c => !(c.arco === 'link' && c.verso === 'entra' && backlinks.some(b => b.path === c.path)))

  const save = async () => {
    if (!note || draft === undefined) return
    try {
      await call('POST', '/api/note', { path: note.path, text: draft, etag: note.etag })
      show('Nota salvata')
      onSaved()
      onClose()
    } catch (err) {
      show((err as Error).message, true)
    }
  }

  return (
    <Dialog title={reading.title} onClose={onClose} wide>
      <code className="meta">{reading.path}</code>
      {note === undefined ? (
        <p className="empty">Apro la nota…</p>
      ) : draft === undefined ? (
        <pre className="note-text">{note.text}</pre>
      ) : (
        <textarea className="note-editor" value={draft} spellCheck={false} rows={22} autoFocus aria-label="Testo della nota" onChange={e => setDraft(e.target.value)} />
      )}
      {backlinks.length > 0 && draft === undefined && (
        <section aria-label="Note che rimandano a questa">
          <h3 className="sub-title">Citata da</h3>
          <ul className="plain-list">
            {backlinks.map(b => (
              <li key={b.path}>
                <button type="button" className="row-link" onClick={() => onOpen({ path: b.path, title: b.title })}>
                  {b.title}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {altreCollegate.length > 0 && draft === undefined && (
        <section aria-label="Collegate a questa nota">
          <h3 className="sub-title">Collegate</h3>
          <ul className="plain-list">
            {altreCollegate.map(c => (
              <li key={`${c.id}|${c.arco}|${c.verso}`}>
                {c.path || c.sessione ? (
                  <button type="button" className="row-link" onClick={() => (c.path ? onOpen({ path: c.path, title: c.titolo }) : c.sessione && onSession({ project: c.sessione.slug, id: c.sessione.id }))}>
                    {c.titolo}
                  </button>
                ) : uriObsidian(c.obsidian) ? (
                  <a className="row-link" href={uriObsidian(c.obsidian)} title="Si apre in Obsidian">
                    {c.titolo}
                  </a>
                ) : (
                  <span>{c.titolo}</span>
                )}
                <span className="meta"> — {c.sessione ? `sessione del ${day(c.sessione.fineMs)}, ` : ''}{descriviCollegata(c)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <footer className="dialog-actions">
        <button type="button" onClick={onClose}>
          Chiudi
        </button>
        <button type="button" onClick={() => onGraph(reading.path)}>
          Vedi nel grafo
        </button>
        {inObsidian && (
          <a className="button" href={inObsidian}>
            Apri in Obsidian
          </a>
        )}
        {note?.editable && draft === undefined && (
          <button type="button" onClick={() => setDraft(note.text)}>
            Modifica
          </button>
        )}
        {draft !== undefined && (
          <button type="button" className="primary" onClick={() => void save()}>
            Salva la nota
          </button>
        )}
      </footer>
    </Dialog>
  )
}
