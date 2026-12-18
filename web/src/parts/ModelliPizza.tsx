// I modelli che PizzaRouter offre adesso, e quali opencode vede già. I non Claude si usano solo se scelti a mano per un agente.
import { useState } from 'react'

import { call, useLive, type ElencoPizza } from '../api'
import { Empty } from './ui'

export function ModelliPizza() {
  const elenco = useLive<ElencoPizza>('/api/pizzarouter/modelli', 'catalog')
  const [aggiornato, setAggiornato] = useState<ElencoPizza>()
  const [isBusy, setBusy] = useState(false)
  const dati = aggiornato ?? elenco.data

  const aggiorna = async () => {
    setBusy(true)
    try {
      setAggiornato(await call<ElencoPizza>('GET', '/api/pizzarouter/modelli?aggiorna=1'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="section">
      <header className="section-head">
        <h2>Modelli di PizzaRouter</h2>
        <button type="button" className="link" disabled={isBusy} onClick={() => void aggiorna()}>
          {isBusy ? 'Chiedo…' : 'Chiedi di nuovo'}
        </button>
        <p className="muted">
          Quelli che PizzaRouter offre con la tua chiave. In opencode l’agente «pizza» (Tab) usa Claude, mai il piano; un modello non Claude si usa solo se lo scegli a mano nella scheda di un agente
        </p>
      </header>
      {dati === undefined ? (
        <Empty>{elenco.error ?? 'Chiedo a PizzaRouter…'}</Empty>
      ) : (
        <>
          {dati.errore !== '' && <p className="warn">{dati.errore}</p>}
          {dati.modelli.length > 0 && (
            <ul className="rows">
              {dati.modelli.map(m => (
                <li key={m.id} className="row">
                  <div className="row-main">
                    <strong>{m.id}</strong>
                    <span className="row-sub">
                      {m.claude ? (m.inOpencode ? 'Claude · in opencode' : 'Claude · non ancora in opencode') : m.inOpencode ? 'non Claude · in opencode, solo se scelto per un agente' : 'non Claude · non ancora in opencode'}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
