// Su Windows il sandbox dei comandi di Claude Code non esiste: le corse partono solo se lo si accetta qui. Su Linux questo riquadro non compare.
import { useCallback, useEffect, useState } from 'react'

import { call, type ModalitaCorse } from '../api'
import { useNotice } from '../parts/ui'

export function ModalitaSenzaSandbox({ ricarica }: { ricarica: () => void }) {
  const show = useNotice()
  const [stato, setStato] = useState<ModalitaCorse>()
  const [error, setError] = useState<string>()
  const [isBusy, setBusy] = useState(false)

  const carica = useCallback(async () => {
    try {
      setStato(await call<ModalitaCorse>('GET', '/api/corse/config'))
      setError(undefined)
    } catch (err) {
      setError((err as Error).message)
    }
  }, [])
  useEffect(() => {
    void carica()
  }, [carica])

  const cambia = async (senzaSandbox: boolean) => {
    if (stato === undefined) return
    setBusy(true)
    try {
      setStato(await call<ModalitaCorse>('POST', '/api/corse/config', { senzaSandbox, etag: stato.etag }))
      setError(undefined)
      show(senzaSandbox ? 'Corse senza sandbox attivate' : 'Corse senza sandbox spente')
      ricarica()
    } catch (err) {
      setError((err as Error).message)
      void carica()
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="section">
      <header className="section-head">
        <h2>Corse senza sandbox</h2>
      </header>
      <p className="form-error" role="alert">
        Windows: il sandbox di Claude Code non esiste. Con questa modalità i comandi possono leggere e scrivere ovunque nel tuo profilo: ogni comando e ogni modifica chiede il tuo consenso in Approvazioni, ma il sistema non lo
        impone con un confine. Usala solo se ti fidi di quello che approvi.
      </p>
      {stato?.avviso !== undefined && <p className="form-note">{stato.avviso}</p>}
      {error !== undefined && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <label className="check">
        <input type="checkbox" checked={stato?.senzaSandbox ?? false} disabled={stato === undefined || isBusy} onChange={e => void cambia(e.target.checked)} />
        <span>Lavora senza sandbox (le corse non partono senza)</span>
      </label>
    </section>
  )
}
