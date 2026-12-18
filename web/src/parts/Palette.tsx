// La ricerca rapida (Ctrl+K): sezioni, progetti, note, skill e subagent. Frecce per scegliere, Invio per aprire.
import { useEffect, useMemo, useState } from 'react'

import { Dialog } from './ui'

export interface PaletteItem {
  key: string
  label: string
  hint: string
  run: () => void
}

const MAX_SHOWN = 40
const SEARCH_DELAY_MS = 200

export function Palette({ items, searchText, onClose }: { items: PaletteItem[]; searchText: (query: string) => Promise<PaletteItem[]>; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [inText, setInText] = useState<{ query: string; items: PaletteItem[] }>()
  const q = query.trim().toLowerCase()

  // Dopo una pausa nello scrivere si cerca anche dentro il testo delle note.
  useEffect(() => {
    if (q.length < 2) return
    let stale = false
    const timer = window.setTimeout(() => {
      searchText(q).then(
        found => !stale && setInText({ query: q, items: found }),
        () => undefined,
      )
    }, SEARCH_DELAY_MS)
    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [q, searchText])

  const shown = useMemo(() => {
    const found = q === '' ? items : items.filter(i => i.label.toLowerCase().includes(q) || i.hint.toLowerCase().includes(q))
    const known = new Set(found.map(i => i.key))
    const text = inText?.query === q ? inText.items.filter(i => !known.has(i.key)) : []
    return [...found.slice(0, MAX_SHOWN), ...text]
  }, [items, q, inText])

  const pick = (item: PaletteItem | undefined) => {
    if (!item) return
    onClose()
    item.run()
  }

  return (
    <Dialog title="Cerca" onClose={onClose}>
      <input
        className="palette-input"
        autoFocus
        value={query}
        placeholder="Progetti, note, skill, subagent"
        aria-label="Cerca"
        aria-controls="palette-list"
        onChange={event => {
          setQuery(event.target.value)
          setActive(0)
        }}
        onKeyDown={event => {
          if (event.key === 'ArrowDown') setActive(i => Math.min(i + 1, shown.length - 1))
          else if (event.key === 'ArrowUp') setActive(i => Math.max(i - 1, 0))
          else if (event.key === 'Enter') pick(shown[active])
          else return
          event.preventDefault()
        }}
      />
      <ul className="palette-list" id="palette-list" role="listbox" aria-label="Risultati">
        {shown.map((item, i) => (
          <li key={item.key} role="option" aria-selected={i === active}>
            <button type="button" onClick={() => pick(item)} onMouseEnter={() => setActive(i)}>
              <span className="palette-label">{item.label}</span>
              <span className="palette-hint">{item.hint}</span>
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="empty">Nessun risultato per “{query}”</li>}
      </ul>
    </Dialog>
  )
}
