// L'apertura del sito dalla TUI di opencode: chiede un link d'ingresso nuovo e lo apre nel browser.
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { piattaforma } from '../../mod/server/piattaforma.ts'

const LINK = /^http:\/\/127\.0\.0\.1:\d{2,5}\/\?c=[A-Za-z0-9_-]+$/
const TIMEOUT_MS = 5000

export const comandoSito = () => join(homedir(), '.local', 'bin', piattaforma.windows ? 'autostrada-sito.cmd' : 'autostrada-sito')

/** Il browser si apre da solo solo in una sessione grafica locale, non via SSH né senza schermo. */
export const sessioneGrafica = (env: NodeJS.ProcessEnv): boolean => !env.SSH_CONNECTION && !env.SSH_TTY && (piattaforma.windows || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY))

/** Il link d'ingresso è solo quello locale del sito: qualsiasi altra cosa stampata dal comando non si apre. */
export const linkValido = (output: string): string | undefined => {
  const link = output.trim().split('\n')[0]?.trim() ?? ''
  return LINK.test(link) ? link : undefined
}

/** Chiede al sito acceso un link nuovo (vale una volta, 5 minuti). Rifiuta se il sito è spento o risponde altro. */
export const chiediLink = (comando = comandoSito()): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(comando, ['--stampa'], { timeout: TIMEOUT_MS, encoding: 'utf8' }, (err, stdout) => {
      const link = err ? undefined : linkValido(stdout)
      if (link) resolve(link)
      else reject(new Error(`il sito non è acceso: ${piattaforma.comandoAvvioSito}`))
    })
  })

export const apriNelBrowser = (url: string): void => {
  piattaforma.apriBrowser(url)
}
