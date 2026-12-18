// Il prompt di sistema del cervello, che Claude riceve in ogni sessione. In cima, le cartelle da aprire
// nel gestore file del sistema (Esplora file, Finder o quello di Linux): solo quelle note alla mod.
import { useEffect, useRef, useState } from 'react'

import { call, num, type Brain } from '../api'
import { Icon, useNotice } from '../parts/ui'

const MAX_CHARS = 50_000
/** In UTF-8 un carattere occupa al massimo 4 byte: un file più grande ha per forza troppi caratteri. */
const MAX_FILE = MAX_CHARS * 4
const FOLDERS: [string, string][] = [
  ['cervello', 'Cervello'],
  ['sistema', 'Prompt di sistema'],
  ['scheda', 'Scheda del progetto'],
  ['progetto', 'Cartella del progetto'],
  ['skill', 'Skill'],
  ['agenti', 'Subagent'],
]

export function Prompt({ brain, reload }: { brain?: Brain; reload: () => Promise<void> }) {
  const [text, setText] = useState<string>()
  /** Il file scelto dal gestore file, finché il suo testo non è salvato. */
  const [source, setSource] = useState<string>()
  const picker = useRef<HTMLInputElement>(null)
  const show = useNotice()
  const saved = brain?.prompt
  const value = text ?? saved ?? ''
  const isDirty = text !== undefined && text !== saved

  // Il file si legge nel browser: non passa dal server finché non lo salvi come prompt.
  const load = async (file: File | undefined) => {
    if (!file) return
    if (file.size > MAX_FILE) {
      show(`${file.name} è troppo grande: il prompt arriva al massimo a 50.000 caratteri`, true)
      return
    }
    const content = await file.text()
    if (content.length > MAX_CHARS) {
      show(`${file.name} ha ${num(content.length)} caratteri: il massimo è 50.000`, true)
      return
    }
    setText(content)
    setSource(file.name)
    show(`Caricato ${file.name}: controlla il testo e salvalo`)
  }

  // Un salvataggio da un'altra parte aggiorna il testo, se qui non c'è niente di non salvato.
  useEffect(() => {
    if (!isDirty) {
      setText(undefined)
      setSource(undefined)
    }
  }, [saved, isDirty])

  const save = async () => {
    try {
      await call('POST', '/api/prompt', { text: value })
      setText(undefined)
      setSource(undefined)
      show('Prompt salvato: vale dalla prossima richiesta a Claude')
      await reload()
    } catch (err) {
      show((err as Error).message, true)
    }
  }

  const open = async (id: string) => {
    try {
      await call('POST', '/api/open-folder', { id })
    } catch (err) {
      show((err as Error).message, true)
    }
  }

  return (
    <section className="page">
      <header className="page-head">
        <h1>Prompt di sistema</h1>
        <p className="lead">Istruzioni che Claude riceve all’inizio di ogni sessione, oltre alle tue di CLAUDE.md</p>
      </header>
      <div className="prompt-source">
        <button type="button" className="primary" onClick={() => picker.current?.click()}>
          <Icon name="upload" />
          Scegli un file di prompt…
        </button>
        <input
          ref={picker}
          type="file"
          className="visually-hidden"
          accept=".md,.markdown,.txt,text/plain,text/markdown"
          tabIndex={-1}
          aria-hidden="true"
          onChange={event => {
            void load(event.target.files?.[0])
            event.target.value = ''
          }}
        />
        <span className="muted">{source ? `Dal file ${source}, non ancora salvato` : 'Un file .md o .txt dal tuo computer sostituisce il testo qui sotto'}</span>
      </div>
      <nav className="folder-bar" aria-label="Apri una cartella">
        <span className="folder-bar-label">Apri nel gestore file</span>
        {FOLDERS.map(([id, label]) => (
          <button key={id} type="button" onClick={() => void open(id)}>
            <Icon name="folder" />
            {label}
          </button>
        ))}
      </nav>
      <section className="panel">
        <textarea className="prompt-editor" value={value} spellCheck={false} rows={22} placeholder="Es. Rispondi in italiano e mostra il piano prima di modificare i file" aria-label="Testo del prompt di sistema" onChange={e => setText(e.target.value)} />
        <footer className="prompt-foot">
          <span className="meta">{num(value.length)} caratteri · massimo 50.000</span>
          {isDirty && (
            <button type="button" onClick={() => (setText(undefined), setSource(undefined))}>
              Annulla le modifiche
            </button>
          )}
          <button type="button" className="primary" disabled={!isDirty} onClick={() => void save()}>
            Salva il prompt
          </button>
        </footer>
      </section>
    </section>
  )
}
