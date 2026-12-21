// Pezzi comuni: icone a tratto (un solo set, 16px, tratto 1.5), l'avviso in basso, il dialogo modale.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'

const PATHS: Record<string, string> = {
  overview: 'M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z',
  projects: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  office: 'M4 18h16M6 18V9h12v9M9 13h6M12 5v4',
  skills: 'M12 3l2.5 5 5.5.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.5-.8z',
  mcp: 'M9 7V3M15 7V3M7 7h10v4a5 5 0 0 1-10 0zM12 16v5',
  graph: 'M6 6m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M18 8m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M9 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M8 7l8 1M7.5 8l1 8M16.5 9.5l-6 7',
  prompt: 'M4 5h16v14H4zM8 10l2 2-2 2M12 14h4',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  search: 'M11 11m-7 0a7 7 0 1 0 14 0a7 7 0 1 0-14 0M20 20l-4-4',
  plus: 'M12 5v14M5 12h14',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  close: 'M6 6l12 12M18 6L6 18',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  check: 'M5 12l5 5 9-10',
  shield: 'M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3z',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5H5V6h5',
  chat: 'M4 5h16v11H9l-5 4z',
  upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
  settings: 'M4 8h9M17 8h3M4 16h3M11 16h9M15 6v4M9 14v4',
  play: 'M7 4.5v15l12-7.5z',
  wrench: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z',
  book: 'M5 5a2 2 0 0 1 2-2h12v16H7a2 2 0 0 0-2 2zM5 19V5M9 7h6',
  idea: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z',
}

export function Icon({ name, label }: { name: keyof typeof PATHS | string; label?: string }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden={label === undefined} role={label === undefined ? undefined : 'img'} aria-label={label}>
      <path d={PATHS[name] ?? ''} />
    </svg>
  )
}

// ---------- Avviso ----------

interface Notice {
  text: string
  isError: boolean
  id: number
}
const NoticeContext = createContext<(text: string, isError?: boolean) => void>(() => undefined)
export const useNotice = () => useContext(NoticeContext)

/** Un campo di un modulo: l'etichetta si vede sempre, il suggerimento sta sotto. `wide` lo allarga su tutta la riga. */
export function Campo({ label, hint, wide = false, children }: { label: string; hint?: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className={wide ? 'is-wide' : undefined}>
      <span>{label}</span>
      {children}
      {hint !== undefined && <small className="hint">{hint}</small>}
    </label>
  )
}

/** Un solo avviso alla volta, in basso: gli errori restano finché non se ne mostra un altro. */
export function NoticeProvider({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<Notice>()
  const show = useCallback((text: string, isError = false) => setNotice(n => ({ text, isError, id: (n?.id ?? 0) + 1 })), [])
  useEffect(() => {
    if (!notice || notice.isError) return
    const timer = window.setTimeout(() => setNotice(n => (n?.id === notice.id ? undefined : n)), 5000)
    return () => window.clearTimeout(timer)
  }, [notice])
  return (
    <NoticeContext.Provider value={show}>
      {children}
      <div className="notice-slot" role="status" aria-live="polite">
        {notice && (
          <div className={`notice${notice.isError ? ' is-error' : ''}`} key={notice.id}>
            <span>{notice.text}</span>
            <button type="button" className="icon-button" onClick={() => setNotice(undefined)} aria-label="Chiudi l'avviso">
              <Icon name="close" />
            </button>
          </div>
        )}
      </div>
    </NoticeContext.Provider>
  )
}

// ---------- Dialogo ----------

/** Un `<dialog>` modale: Esc lo chiude, il fuoco torna dove era. */
export function Dialog({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    const before = document.activeElement as HTMLElement | null
    dialog.showModal()
    return () => before?.focus()
  }, [])
  return (
    <dialog ref={ref} className={wide ? 'is-wide' : undefined} aria-label={title} onClose={onClose} onCancel={onClose}>
      <header className="dialog-head">
        <h2>{title}</h2>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Chiudi">
          <Icon name="close" />
        </button>
      </header>
      {children}
    </dialog>
  )
}

/** Il segno distintivo del sito: modello ed effort in caratteri fissi, come li scrive Claude Code. */
export function ModelTag({ model, effort }: { model: string; effort?: string }) {
  if (model === '' && (effort ?? '') === '') return null
  return (
    <span className="model-tag">
      {model === '' ? 'predefinito' : model}
      {effort ? <span className="model-tag-effort"> · {effort}</span> : null}
    </span>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>
}

const TINTS = 6
/** Le sigle dei nomi composti: "claude_ai_Context7" → "C7", "fallback-copilot" → "FC". */
function initials(name: string) {
  const clean = name.replace(/^claude[._ ]ai[._ ]/i, '').replace(/^mcp[_-]/i, '')
  const words = clean.split(/[\s._-]+/).filter(Boolean)
  const digits = /\d/.exec(clean)?.[0]
  if (words.length >= 2) return `${words[0]?.[0] ?? ''}${words[1]?.[0] ?? ''}`.toUpperCase()
  const word = words[0] ?? '?'
  return `${word[0] ?? '?'}${digits ?? word[1] ?? ''}`.toUpperCase()
}

/** L'icona di un'app o di un server MCP: sigla su una tessera, sempre dello stesso tono per lo stesso nome. */
export function AppIcon({ name }: { name: string }) {
  let hash = 0
  for (const ch of name.replace(/^claude[._ ]ai[._ ]/i, '').toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return (
    <span className={`app-icon tint-${hash % TINTS}`} aria-hidden="true">
      {initials(name)}
    </span>
  )
}

/** Come `useState` per un testo, ma la scelta resta per la sessione del browser: tornando alla pagina non si riparte da zero. */
export function useRemembered(key: string): [string, (value: string) => void] {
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
