// Le proposte per gli agenti dallo storico delle corse: solo con abbastanza corse recenti, mai per Claude senza agente.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { proposteAgenti } from '../mod/server/proposte.ts'

const ORA = Date.parse('2026-12-15T12:00:00Z')
let n = 0
const voce = (campi = {}) => ({
  id: `corsa-${++n}`,
  inizio: ORA - 120_000,
  fine: ORA - 60_000,
  agente: 'revisore',
  profilo: 'abbonamento',
  progetto: 'alfa',
  modello: 'sonnet',
  modelloUsato: '',
  effort: '',
  esito: 'finita',
  errore: '',
  motivoFine: 'end_turn',
  turni: 5,
  costo: 0.1,
  consumi: null,
  sessione: 's',
  copia: false,
  ...campi,
})
const tipi = (proposte, agente) => proposte.filter(p => p.agente === agente).map(p => p.tipo)

test('un agente che va bene non ha proposte, e con meno di tre corse non si giudica', () => {
  assert.deepEqual(proposteAgenti([voce(), voce(), voce()], ORA), [])
  assert.deepEqual(proposteAgenti([voce({ esito: 'fallita' }), voce({ esito: 'fallita' })], ORA), [])
})

test('turni finiti, spesa finita, fallimenti e fermate diventano proposte', () => {
  const voci = [
    ...[1, 2, 3].map(() => voce({ agente: 'lungo', esito: 'fallita', errore: 'error_max_turns' })),
    voce({ agente: 'lungo' }),
    ...[1, 2].map(() => voce({ agente: 'caro', esito: 'fallita', errore: 'error_max_budget_usd' })),
    voce({ agente: 'caro' }),
    ...[1, 2].map(() => voce({ agente: 'fermato', esito: 'fermata', errore: 'stopped' })),
    voce({ agente: 'fermato' }),
  ]
  const proposte = proposteAgenti(voci, ORA)
  assert.deepEqual(tipi(proposte, 'lungo'), ['turni-finiti', 'fallisce-spesso'])
  assert.match(proposte.find(p => p.agente === 'lungo' && p.tipo === 'fallisce-spesso').testo, /3 corse su 4 falliscono \(più spesso: error_max_turns\)/)
  assert.deepEqual(tipi(proposte, 'caro'), ['spesa-finita', 'fallisce-spesso'])
  assert.deepEqual(tipi(proposte, 'fermato'), ['fermato-spesso'])
})

test('un agente che costa molto più degli altri: con opus si propone sonnet', () => {
  const voci = [
    ...[1, 2, 3].map(() => voce({ agente: 'grosso', modello: 'opus', costo: 1 })),
    ...[1, 2, 3].map(() => voce({ agente: 'piccolo', costo: 0.1 })),
    ...[1, 2, 3].map(() => voce({ agente: 'medio', costo: 0.2 })),
  ]
  const costoso = proposteAgenti(voci, ORA).filter(p => p.tipo === 'costoso')
  assert.deepEqual(costoso.map(p => p.agente), ['grosso'])
  assert.match(costoso[0].testo, /1\.00 \$ a corsa, 6\.7 volte gli altri agenti: prova sonnet/)
})

test('contano solo gli ultimi 30 giorni e le corse con un agente', () => {
  const vecchie = [1, 2, 3].map(() => voce({ esito: 'fallita', fine: ORA - 31 * 86_400_000 }))
  const senzaAgente = [1, 2, 3].map(() => voce({ agente: '', esito: 'fallita' }))
  assert.deepEqual(proposteAgenti([...vecchie, ...senzaAgente], ORA), [])
})
