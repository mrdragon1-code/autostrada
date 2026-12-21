// Cosa una correzione può cambiare nella scheda di un agente: solo tre voci, sempre dentro i limiti, mai a caso.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { TIPI_PROPOSTA } from '../mod/server/proposte.ts'
import { CAMPI_RIMEDIO, rimedioPer, valoreDi, valoreValido, vistaRimedio } from '../mod/server/rimedi.ts'

const scheda = (campi = {}) => ({ maxTurns: null, maxSpesa: null, effort: '', modificabile: true, ...campi })

test('turni finiti: la metà in più, mai oltre il limite, e niente se è già al limite', () => {
  assert.deepEqual(rimedioPer('turni-finiti', scheda()), { campo: 'maxTurns', da: '', a: '45' })
  assert.deepEqual(rimedioPer('turni-finiti', scheda({ maxTurns: 30 })), { campo: 'maxTurns', da: '30', a: '45' })
  assert.deepEqual(rimedioPer('turni-finiti', scheda({ maxTurns: 1 })), { campo: 'maxTurns', da: '1', a: '2' })
  assert.deepEqual(rimedioPer('turni-finiti', scheda({ maxTurns: 41 })), { campo: 'maxTurns', da: '41', a: '62' })
  assert.deepEqual(rimedioPer('turni-finiti', scheda({ maxTurns: 70 })), { campo: 'maxTurns', da: '70', a: '100' })
  assert.deepEqual(rimedioPer('turni-finiti', scheda({ maxTurns: 99 })), { campo: 'maxTurns', da: '99', a: '100' })
  assert.equal(rimedioPer('turni-finiti', scheda({ maxTurns: 100 })), null)
  assert.equal(rimedioPer('turni-finiti', scheda({ modificabile: false })), null, 'un collegamento non si cambia dal sito')
})

test('spesa finita: la metà in più con due decimali, mai oltre il limite, e vale anche se il file è un collegamento (sta nella tabella)', () => {
  assert.deepEqual(rimedioPer('spesa-finita', scheda()), { campo: 'maxSpesa', da: '', a: '1.5' })
  assert.deepEqual(rimedioPer('spesa-finita', scheda({ maxSpesa: 1 })), { campo: 'maxSpesa', da: '1', a: '1.5' })
  assert.deepEqual(rimedioPer('spesa-finita', scheda({ maxSpesa: 0.01 })), { campo: 'maxSpesa', da: '0.01', a: '0.02' })
  assert.deepEqual(rimedioPer('spesa-finita', scheda({ maxSpesa: 0.1 })), { campo: 'maxSpesa', da: '0.1', a: '0.15' })
  assert.deepEqual(rimedioPer('spesa-finita', scheda({ maxSpesa: 0.07 })), { campo: 'maxSpesa', da: '0.07', a: '0.11' })
  assert.deepEqual(rimedioPer('spesa-finita', scheda({ maxSpesa: 15 })), { campo: 'maxSpesa', da: '15', a: '20' })
  assert.deepEqual(rimedioPer('spesa-finita', scheda({ maxSpesa: 19.99 })), { campo: 'maxSpesa', da: '19.99', a: '20' })
  assert.equal(rimedioPer('spesa-finita', scheda({ maxSpesa: 20 })), null)
  assert.equal(rimedioPer('spesa-finita', scheda({ maxSpesa: 2.555 })), null, 'una spesa con tre decimali (scritta a mano) non si potrebbe confermare: niente pulsante che fallisce sempre')
  assert.deepEqual(rimedioPer('spesa-finita', scheda({ modificabile: false })), { campo: 'maxSpesa', da: '', a: '1.5' })
})

test('costoso: un gradino in meno di ragionamento, solo se la scheda ne ha uno scelto', () => {
  assert.deepEqual(rimedioPer('costoso', scheda({ effort: 'high' })), { campo: 'effort', da: 'high', a: 'medium' })
  assert.deepEqual(rimedioPer('costoso', scheda({ effort: 'max' })), { campo: 'effort', da: 'max', a: 'xhigh' })
  assert.deepEqual(rimedioPer('costoso', scheda({ effort: 'medium' })), { campo: 'effort', da: 'medium', a: 'low' })
  assert.equal(rimedioPer('costoso', scheda({ effort: 'low' })), null, 'già al minimo')
  assert.equal(rimedioPer('costoso', scheda({ effort: '' })), null, 'quello ereditato non si tocca')
  assert.equal(rimedioPer('costoso', scheda({ effort: 'ultra' })), null, 'un valore che non è un livello non si tocca')
  assert.equal(rimedioPer('costoso', scheda({ effort: 'high', modificabile: false })), null)
})

test('fallisce-spesso e fermato-spesso non hanno un rimedio in automatico: si rivedono le istruzioni a mano', () => {
  for (const tipo of ['fallisce-spesso', 'fermato-spesso']) {
    assert.equal(rimedioPer(tipo, scheda({ maxTurns: 10, maxSpesa: 1, effort: 'high' })), null, tipo)
  }
})

test('qualunque scheda e proposta: la voce è una delle tre, il valore cambia, vale per la scheda e non esce dai limiti', () => {
  const turni = [null, 1, 2, 3, 29, 30, 31, 66, 67, 99, 100]
  const spese = [null, 0.01, 0.02, 0.07, 0.5, 1, 2.35, 13.33, 13.34, 19.99, 20]
  const efforts = ['', 'low', 'medium', 'high', 'xhigh', 'max', 'altro']
  let visti = 0
  for (const tipo of TIPI_PROPOSTA) {
    for (const maxTurns of turni) {
      for (const maxSpesa of spese) {
        for (const effort of efforts) {
          for (const modificabile of [true, false]) {
            const s = scheda({ maxTurns, maxSpesa, effort, modificabile })
            const r = rimedioPer(tipo, s)
            if (r === null) continue
            visti++
            assert.ok(CAMPI_RIMEDIO.includes(r.campo), `${tipo} ${JSON.stringify(s)}`)
            assert.equal(r.da, valoreDi(s, r.campo))
            assert.notEqual(r.a, r.da)
            assert.ok(r.a !== '' && valoreValido(r.campo, r.a), `${tipo} ${JSON.stringify(s)} → ${r.a}`)
            if (r.campo !== 'effort') assert.ok(Number(r.a) > Number(r.da === '' ? (r.campo === 'maxTurns' ? 30 : 1) : r.da), 'si alza e basta')
            if (!modificabile) assert.equal(r.campo, 'maxSpesa', 'un file collegato si cambia solo dove sta la tabella')
          }
        }
      }
    }
  }
  assert.ok(visti > 1000)
})

test('i valori ammessi per ogni voce', () => {
  for (const ok of ['', '1', '30', '100']) assert.ok(valoreValido('maxTurns', ok), ok)
  for (const no of ['0', '101', '-1', '1.5', 'x', ' 5', '1000', '045x']) assert.ok(!valoreValido('maxTurns', no), no)
  for (const ok of ['', '0.01', '1', '1.5', '20', '19.99']) assert.ok(valoreValido('maxSpesa', ok), ok)
  for (const no of ['0', '0.00', '20.01', '21', '1.555', '-1', '1,5', 'x', '1e1', '100']) assert.ok(!valoreValido('maxSpesa', no), no)
  for (const ok of ['', 'low', 'medium', 'high', 'xhigh', 'max']) assert.ok(valoreValido('effort', ok), ok)
  for (const no of ['LOW', 'ultra', 'constructor', '__proto__', ' high']) assert.ok(!valoreValido('effort', no), no)
})

test('la vista per la pagina: il rimedio per le proposte, "annullabile" per le applicate solo se la scheda ha ancora il valore scritto', () => {
  const applicata = { campo: 'maxTurns', a: '45' }
  assert.deepEqual(vistaRimedio({ stato: 'proposta', tipo: 'turni-finiti' }, scheda()), { rimedio: { campo: 'maxTurns', da: '', a: '45' }, annullabile: false })
  assert.deepEqual(vistaRimedio({ stato: 'proposta', tipo: 'turni-finiti' }, undefined), { rimedio: null, annullabile: false })
  assert.deepEqual(vistaRimedio({ stato: 'scartata', tipo: 'turni-finiti' }, scheda()), { rimedio: null, annullabile: false })
  assert.deepEqual(vistaRimedio({ stato: 'applicata', tipo: 'turni-finiti', applicata }, scheda({ maxTurns: 45 })), { rimedio: null, annullabile: true })
  assert.equal(vistaRimedio({ stato: 'applicata', tipo: 'turni-finiti', applicata }, scheda({ maxTurns: 50 })).annullabile, false)
  assert.equal(vistaRimedio({ stato: 'applicata', tipo: 'turni-finiti', applicata }, scheda({ maxTurns: 45, modificabile: false })).annullabile, false)
  assert.equal(vistaRimedio({ stato: 'applicata', tipo: 'turni-finiti', applicata }, undefined).annullabile, false)
  assert.equal(vistaRimedio({ stato: 'scartata', tipo: 'turni-finiti', applicata }, scheda({ maxTurns: 45 })).annullabile, false, 'si annulla solo ciò che è applicato')
  assert.equal(vistaRimedio({ stato: 'applicata', tipo: 'spesa-finita', applicata: { campo: 'maxSpesa', a: '1.5' } }, scheda({ maxSpesa: 1.5, modificabile: false })).annullabile, true)
})
