// Percorsi: tutto con la barra in avanti, che $.fs accetta anche su Windows.

export const norm = (path: string) => path.replace(/\\/g, '/').replace(/(?<=.)\/+$/, '')

export const join = (...parts: string[]) =>
  parts
    .filter(part => part !== '')
    .map((part, i) => (i === 0 ? norm(part) : norm(part).replace(/^\/+/, '')))
    .join('/')

export const parent = (path: string) => norm(path).replace(/\/[^/]*$/, '')

export const base = (path: string) => norm(path).split('/').pop() ?? ''

/** Come Claude Code chiama la cartella di un progetto in `~/.claude/projects`. */
export const projectSlug = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, '-')

/** La cartella di Claude Code (`~/.claude`), ricavata da quella dati del plugin (`<claude>/plugins/data/<id>`). */
export function claudeDirFromPluginData(pluginData: string): string | undefined {
  const match = /^(.*)\/plugins\/data\/[^/]+$/.exec(norm(pluginData))
  return match?.[1]
}

/** Un nome valido come cartella su Windows, macOS e Linux. */
export function safeName(name: string): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/[. ]+$/, '')
    .trim()
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned) ? `${cleaned}-` : cleaned
}

/**
 * Un percorso pulito per un confronto: barre in avanti, minuscole, senza il prefisso `//?/`
 * di Windows e con `.` e `..` risolti, così `a/x/../b` vale come `a/b`. Come fa Windows, le barre
 * doppie contano come una e i punti e gli spazi in fondo a un nome non contano.
 */
export function cleanPath(path: string): string {
  const parts: string[] = []
  for (const raw of norm(path).replace(/^\/\/[?.]\//, '').toLowerCase().split('/')) {
    const part = raw === '..' ? raw : raw.replace(/[. ]+$/, '')
    if (part === '' && parts.length > 0) continue
    if (part === '..' && parts.length > 1) parts.pop()
    else if (part !== '..') parts.push(part)
  }
  return parts.join('/')
}

/** Stessa cartella anche se cambiano barre o maiuscole (Windows non le distingue). */
export const samePath = (a: string, b: string) => norm(a).toLowerCase() === norm(b).toLowerCase()

/** Hash breve e stabile (FNV-1a), per distinguere due progetti con lo stesso nome. */
export function shortHash(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 6)
}
