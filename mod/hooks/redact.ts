// Toglie i segreti dal testo prima che finisca nel cervello o nel contesto del modello.
// Riduce il rischio, non lo elimina: un segreto senza forma riconoscibile passa.

export const REDACTED = '[REDATTO]'

const PATTERNS: readonly RegExp[] = [
  // Chiavi con un prefisso noto.
  /\bsk-ant-[A-Za-z0-9_-]{16,}/g,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/g,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  // JWT.
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
]

/**
 * Blocchi di chiavi private, anche PGP (`PRIVATE KEY BLOCK`). Un blocco troncato senza END finisce alla prima riga vuota o in fondo,
 * dopo aver saltato le intestazioni (`Version: x`) e la riga vuota che nell'armatura le separa dal corpo.
 * Non è una sola espressione regolare: con `BEGIN…` ripetuti, ognuno cercherebbe l'END fino in fondo al testo (tempo quadratico).
 * Gli END si cercano una volta sola e si scorrono in ordine insieme ai BEGIN.
 */
const KEY_BEGIN = /-----BEGIN [A-Z ]*PRIVATE KEY[A-Z ]*-----/g
const KEY_END = /-----END [A-Z ]*PRIVATE KEY[A-Z ]*-----/g
const KEY_TRUNCATED = /(?:(?:\r?\n[A-Za-z][A-Za-z0-9-]*:[^\r\n]*)*\r?\n[ \t]*(?=\r?\n))?[\s\S]*?(?=\r?\n[ \t]*\r?\n|$)/y

function redactPrivateKeys(text: string): string {
  const found = Array.from(text.matchAll(KEY_END), m => ({ start: m.index, end: m.index + m[0].length }))
  let out = ''
  let copied = 0
  let next = 0
  KEY_BEGIN.lastIndex = 0
  for (let begin = KEY_BEGIN.exec(text); begin !== null; begin = KEY_BEGIN.exec(text)) {
    const bodyFrom = begin.index + begin[0].length
    while ((found[next]?.start ?? bodyFrom) < bodyFrom) next++
    let stop = found[next]?.end
    if (stop === undefined) {
      KEY_TRUNCATED.lastIndex = bodyFrom
      stop = bodyFrom + (KEY_TRUNCATED.exec(text)?.[0].length ?? 0)
    }
    out += text.slice(copied, begin.index) + REDACTED
    copied = stop
    KEY_BEGIN.lastIndex = stop
  }
  return out + text.slice(copied)
}

/**
 * `Bearer x`, `Authorization: Basic x`, e `Basic x` solo se x ha cifre o `=` come il base64:
 * così "basic configuration" resta com'è.
 */
const BEARER = /\b(Bearer|Authorization:\s*Basic|Basic(?=\s+[A-Za-z0-9+/]*[0-9=]))\s+[A-Za-z0-9._~+/=-]{12,}/gi
/**
 * Credenziali dentro un URL: `scheme://utente:password@host`; la password può contenere `@`.
 * Lo schema è corto (al massimo 41 caratteri): con una corsa senza limite, un testo come `a.a.a.a.…` ripartirebbe da ogni `a` e richiederebbe minuti.
 */
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]{0,40}:\/\/)([^\s:/@]+):([^\s/]+)@/gi
/**
 * `password = x`, `"api_key": "x"`, `TOKEN=x`, anche con un valore tra virgolette che contiene spazi.
 * Il nome parte dalla parola chiave (ciò che la precede resta fuori dal pezzo sostituito) e ciò che la segue è al massimo 60 caratteri:
 * così ogni parola chiave costa poco, anche in un testo fatto solo di `password.password.password…`.
 */
const ASSIGNMENT =
  /((?:password|passwd|passphrase|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|cookie)[A-Za-z0-9_.-]{0,60}["']?\s*[:=]\s*)(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"',;]{6,}))/gi

export function redact(text: string): string {
  let out = redactPrivateKeys(text)
  for (const pattern of PATTERNS) out = out.replace(pattern, REDACTED)
  out = out.replace(BEARER, (_m, kind: string) => `${kind} ${REDACTED}`)
  out = out.replace(URL_CREDENTIALS, (_m, scheme: string, user: string) => `${scheme}${user}:${REDACTED}@`)
  out = out.replace(ASSIGNMENT, (match, key: string, double?: string, single?: string, bare?: string) => {
    const value = double ?? single ?? bare ?? ''
    if (value === REDACTED) return match
    if (double !== undefined) return `${key}"${REDACTED}"`
    if (single !== undefined) return `${key}'${REDACTED}'`
    return `${key}${REDACTED}`
  })
  return out
}
