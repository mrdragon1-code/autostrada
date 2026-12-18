// Il frontmatter di un file Markdown (quelli degli agenti), a righe: si legge una voce, si cambia, si toglie o si aggiunge
// senza toccare le altre, nemmeno i blocchi annidati come `hooks:`. Solo il pezzo di YAML che questi file usano.

const KEY = /^([A-Za-z][\w-]*)[ \t]*:(.*)$/
/** Una riga che continua la voce sopra: rientrata, o un elemento `- x` al margine. Righe vuote e commenti al margine non contano. */
const CONTINUES = /^(?:[ \t]+\S|-(?:\s|$))/

export interface Parts {
  /** L'a-capo del file, quello della prima riga. */
  eol: string
  /** Le righe tra i due `---`, senza a-capo. */
  lines: string[]
  /** La riga di chiusura `---` con il suo a-capo, se c'è. */
  close: string
  body: string
}

/** Una voce di primo livello: le righe da `from` a `to` (escluso). */
export interface Block {
  key: string
  from: number
  to: number
}

/** Il file diviso in frontmatter e corpo; `undefined` se non inizia con `---`. */
export function split(text: string): Parts | undefined {
  const match = /^---(\r?\n)((?:[\s\S]*?\r?\n)?)(---[ \t]*(?:\r?\n|$))/.exec(text)
  if (!match) return undefined
  const [all, eol = '\n', front = '', close = ''] = match
  return { eol, lines: front === '' ? [] : front.replace(/\r?\n$/, '').split(/\r?\n/), close, body: text.slice(all.length) }
}

export const compose = ({ eol, lines, close, body }: Parts): string => `---${eol}${lines.map(line => line + eol).join('')}${close}${body}`

export function blocks(lines: readonly string[]): Block[] {
  const out: Block[] = []
  lines.forEach((line, i) => {
    const key = KEY.exec(line)?.[1]
    if (key !== undefined) out.push({ key, from: i, to: i + 1 })
    else if (out.length > 0 && CONTINUES.test(line)) out[out.length - 1]!.to = i + 1
  })
  return out
}

export const find = (lines: readonly string[], key: string): Block | undefined => blocks(lines).find(block => block.key === key)

function unquote(raw: string): string {
  const double = /^("(?:[^"\\]|\\.)*")\s*(?:#.*)?$/.exec(raw)?.[1]
  if (double !== undefined) {
    try {
      const value: unknown = JSON.parse(double)
      if (typeof value === 'string') return value
    } catch {
      // Un'escape che JSON non conosce: vale il testo com'è.
    }
    return double.slice(1, -1)
  }
  const single = /^'((?:[^']|'')*)'\s*(?:#.*)?$/.exec(raw)?.[1]
  if (single !== undefined) return single.replace(/''/g, "'")
  return raw.replace(/\s+#.*$/, '').trim()
}

const indent = (line: string) => /^[ \t]*/.exec(line)![0].length

/** Il valore di una voce come testo: scalare (anche tra virgolette o su più righe), blocco `>` o `|`, elenco `- a` → `a, b`. */
export function readValue(lines: readonly string[], block: Block): string {
  const head = (KEY.exec(lines[block.from] ?? '')?.[2] ?? '').trim()
  const rest = lines.slice(block.from + 1, block.to)
  const filled = rest.filter(line => line.trim() !== '')
  const style = /^([>|])[+-]?\d*\s*(?:#.*)?$/.exec(head)?.[1]
  if (style !== undefined) {
    const margin = Math.min(...filled.map(indent))
    const text = rest.map(line => line.slice(Math.min(margin, indent(line)))).join('\n')
    return (style === '|' ? text : text.replace(/([^\n])\n(?=[^\n])/g, '$1 ')).trim()
  }
  if (head === '' && filled.length > 0 && filled.every(line => /^\s*-(\s|$)/.test(line))) {
    return filled.map(line => unquote(line.replace(/^\s*-\s*/, '').trim())).join(', ')
  }
  const first = unquote(head)
  // Un valore semplice può continuare sulle righe rientrate.
  return /^["']/.test(head) ? first : [first, ...filled.map(line => line.trim())].filter(Boolean).join(' ')
}

/** Parole e forme che certi YAML leggono come altro (booleani, null, numeri anche in base 60, chiavi speciali). */
const AMBIGUO = /^(?:true|false|null|yes|no|on|off|~|=|<<|[\d.+-][\w.+:-]*)$/i
/** Controlli, tabulazioni e a-capo Unicode: in una voce a riga singola non devono comparire se non scritti come escape. */
const SPECIALI = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

/** Il valore da scrivere dopo `chiave:`: com'è se YAML lo legge uguale, altrimenti tra virgolette (JSON, che YAML legge uguale). */
export function scalar(value: string): string {
  const plain = /^[^\s"'#&*!|>%@`[\]{},?:-]/.test(value) && !SPECIALI.test(value) && !/(?:^|\s)#|:(?:\s|$)|\s$/.test(value) && !AMBIGUO.test(value)
  return plain ? value : JSON.stringify(value).replace(/[\u0085\u2028\u2029]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

/**
 * Le righe con la voce `key` sostituita da `value`, tolta se `undefined`. Se mancava, si aggiunge dopo l'ultima delle voci
 * di `after` che c'è (la più vicina per prima), altrimenti in fondo.
 */
export function setEntry(lines: readonly string[], key: string, value: string | undefined, after: readonly string[] = []): string[] {
  const all = blocks(lines)
  const entry = value === undefined ? [] : [`${key}: ${value}`]
  const block = all.find(b => b.key === key)
  if (block) return [...lines.slice(0, block.from), ...entry, ...lines.slice(block.to)]
  if (entry.length === 0) return [...lines]
  const anchor = after.map(name => all.find(b => b.key === name)).find(b => b !== undefined)
  let at = anchor?.to ?? lines.length
  if (anchor === undefined) while (at > 0 && lines[at - 1]!.trim() === '') at -= 1
  return [...lines.slice(0, at), ...entry, ...lines.slice(at)]
}

/**
 * Il corpo nuovo: il testo (con gli a-capo del file) e una riga finale; le righe vuote tra `---` e il testo restano come erano.
 * Se la riga di chiusura non aveva a-capo (file senza corpo) se ne mette uno.
 */
export function setBody(parts: Parts, text: string): Parts {
  const content = text.replace(/\r\n/g, '\n').trim()
  if (content === '') return { ...parts, body: '' }
  const lead = /^(?:[ \t]*\r?\n)*/.exec(parts.body)![0]
  const close = /\r?\n$/.test(parts.close) ? parts.close : parts.close + parts.eol
  return { ...parts, close, body: `${lead}${(parts.eol === '\n' ? content : content.replace(/\n/g, parts.eol)) + parts.eol}` }
}
