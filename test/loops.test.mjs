import assert from 'node:assert/strict'
import { test } from 'node:test'

import { cercaCiclo, FINESTRA, ricorda, SOGLIA_GIRI, SOGLIA_UGUALI } from '../mod/server/loops.ts'

const ripeti = (passi, volte) => Array.from({ length: volte }, () => passi).flat()

test('lo stesso passo di fila si segnala alla soglia e non prima', () => {
  assert.equal(cercaCiclo(ripeti(['Read a.ts'], SOGLIA_UGUALI - 1)), null)
  assert.deepEqual(cercaCiclo(ripeti(['Read a.ts'], SOGLIA_UGUALI)), { passi: ['Read a.ts'], volte: SOGLIA_UGUALI })
  assert.deepEqual(cercaCiclo(['Grep x', ...ripeti(['Read a.ts'], SOGLIA_UGUALI + 2)]), { passi: ['Read a.ts'], volte: SOGLIA_UGUALI + 2 })
})

test('un passo diverso in mezzo interrompe la serie', () => {
  assert.equal(cercaCiclo([...ripeti(['Read a.ts'], SOGLIA_UGUALI - 1), 'Edit a.ts', 'Read a.ts']), null)
  assert.equal(cercaCiclo([...ripeti(['Read a.ts'], SOGLIA_UGUALI), 'Edit a.ts']), null)
})

test('due o tre passi che si alternano si segnalano dopo i giri della soglia', () => {
  assert.equal(cercaCiclo(ripeti(['Read a.ts', 'Edit a.ts'], SOGLIA_GIRI - 1)), null)
  assert.deepEqual(cercaCiclo(ripeti(['Read a.ts', 'Edit a.ts'], SOGLIA_GIRI)), { passi: ['Read a.ts', 'Edit a.ts'], volte: SOGLIA_GIRI })
  assert.deepEqual(cercaCiclo(['Glob', ...ripeti(['Read a.ts', 'Edit a.ts', 'Bash npm test'], SOGLIA_GIRI + 1)]), { passi: ['Read a.ts', 'Edit a.ts', 'Bash npm test'], volte: SOGLIA_GIRI + 1 })
})

test('il ciclo deve chiudere la serie: se l agente ne è uscito non si segnala più', () => {
  assert.equal(cercaCiclo([...ripeti(['A', 'B'], SOGLIA_GIRI), 'C']), null)
})

test('lo stesso passo ripetuto è un passo, non un ciclo di coppie', () => {
  assert.deepEqual(cercaCiclo(ripeti(['A'], SOGLIA_UGUALI * 2))?.passi, ['A'])
})

test('serie vuote o troppo corte non danno nulla', () => {
  assert.equal(cercaCiclo([]), null)
  assert.equal(cercaCiclo(['A']), null)
  assert.equal(cercaCiclo(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']), null)
})

test('la memoria dei passi resta entro la finestra e tiene i più recenti', () => {
  const passi = []
  for (let i = 0; i < FINESTRA * 3; i++) ricorda(passi, `passo ${i}`)
  assert.equal(passi.length, FINESTRA)
  assert.equal(passi.at(-1), `passo ${FINESTRA * 3 - 1}`)
  assert.equal(passi[0], `passo ${FINESTRA * 2}`)
})
