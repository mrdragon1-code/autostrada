// La voce nella barra laterale: "Cosa stai facendo?" (pulsante o Ctrl+Maiusc+V) e, se attivi, gli avvisi importanti a voce.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { call, useLive, type Approval, type Corsa, type Office } from '../api'
import { avvisi, riassunto } from '../voce'

const CHIAVE = 'autostrada.avvisi-a-voce'

/** La voce italiana migliore tra quelle del sistema: prima una locale (offline), poi qualunque italiana. */
function voceItaliana(): SpeechSynthesisVoice | undefined {
  const voci = window.speechSynthesis.getVoices().filter(v => v.lang.toLowerCase().startsWith('it'))
  return voci.find(v => v.localService) ?? voci[0]
}

const browserParla = () => typeof window !== 'undefined' && 'speechSynthesis' in window

/**
 * Dice un testo; con `interrompi` toglie quello che stava dicendo (una domanda diretta passa avanti agli avvisi).
 * Prima la voce del computer: Firefox su Linux senza speech-dispatcher non parla. Se il sito non può, il browser.
 */
function parla(testo: string, interrompi = false) {
  if (testo === '') return
  call('POST', '/api/voce', { testo, interrompi }).catch(() => parlaNelBrowser(testo, interrompi))
}

function parlaNelBrowser(testo: string, interrompi: boolean) {
  if (!browserParla()) return
  if (interrompi) window.speechSynthesis.cancel()
  const frase = new SpeechSynthesisUtterance(testo)
  frase.lang = 'it-IT'
  const voce = voceItaliana()
  if (voce) frase.voice = voce
  window.speechSynthesis.speak(frase)
}

const zitto = () => {
  call('POST', '/api/voce/zitto').catch(() => undefined)
  if (browserParla()) window.speechSynthesis.cancel()
}

/** `approvazioni` e `corse` sono undefined finché il sito non le ha caricate. */
export function Voce({ approvazioni: caricate, corse: caricati }: { approvazioni: Approval[] | undefined; corse: Corsa[] | undefined }) {
  const office = useLive<Office>('/api/office', 'office', 500)
  const approvazioni = useMemo(() => caricate ?? [], [caricate])
  const corse = useMemo(() => caricati ?? [], [caricati])
  const pronto = office.data !== undefined && caricate !== undefined && caricati !== undefined
  const [attivi, setAttivi] = useState(() => localStorage.getItem(CHIAVE) === '1')
  /** Gli avvisi già detti: un avviso si dice una volta finché resta vero. */
  const detti = useRef<Set<string> | undefined>(undefined)

  useEffect(() => {
    // Finché manca un dato quello che c'è già non si può distinguere da quello che arriva: si aspetta.
    if (!pronto) return
    const correnti = avvisi(office.data, corse, approvazioni)
    const chiavi = new Set(correnti.map(a => a.chiave))
    // Al primo giro (o appena attivati) quello che c'è già non si annuncia: si annuncia solo ciò che arriva dopo.
    if (detti.current === undefined || !attivi) {
      detti.current = chiavi
      return
    }
    for (const a of correnti) if (!detti.current.has(a.chiave)) parla(a.testo)
    detti.current = chiavi
  }, [pronto, office.data, corse, approvazioni, attivi])

  const racconta = useCallback(() => parla(riassunto(office.data, corse, approvazioni), true), [office.data, corse, approvazioni])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Dentro un campo di testo Ctrl+Maiusc+V è "incolla senza formattazione": non si ruba. Tenuto premuto non si ripete.
      const target = event.target instanceof HTMLElement ? event.target : undefined
      if (target?.isContentEditable || target?.closest('input:not([type=checkbox]), textarea, select')) return
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'v' && !event.repeat) {
        event.preventDefault()
        racconta()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [racconta])

  return (
    <>
      <button type="button" onClick={racconta} title="Ctrl+Maiusc+V">
        Cosa stai facendo?
      </button>
      <label className="check">
        <input
          type="checkbox"
          checked={attivi}
          onChange={event => {
            const on = event.target.checked
            setAttivi(on)
            localStorage.setItem(CHIAVE, on ? '1' : '0')
            if (!on) zitto()
          }}
        />
        <span>Avvisi a voce (permessi, giri in tondo, errori)</span>
      </label>
    </>
  )
}
