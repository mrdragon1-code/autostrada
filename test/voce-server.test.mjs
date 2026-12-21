// La voce detta dal computer: una frase alla volta, in coda, interrompibile; il testo ripulito va sullo stdin, mai negli argomenti.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { MAX_CODA, avviaEspeak, createVoce, pulisci } from '../mod/server/voce.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

/** Un finto espeak: registra i testi e finisce quando glielo si dice. */
function finto() {
  const detti = []
  const vivi = []
  const avvia = testo => {
    const child = new EventEmitter()
    child.kill = () => child.emit('exit', null, 'SIGTERM')
    detti.push(testo)
    vivi.push(child)
    return child
  }
  return { avvia, detti, finisci: () => vivi.at(-1).emit('exit', 0, null) }
}

test('le frasi si dicono una dopo l\'altra', () => {
  const f = finto()
  const voce = createVoce(f.avvia)
  voce.dici('uno')
  voce.dici('due')
  assert.deepEqual(f.detti, ['uno'])
  f.finisci()
  assert.deepEqual(f.detti, ['uno', 'due'])
})

test('interrompi toglie la frase in corso e la coda', () => {
  const f = finto()
  const voce = createVoce(f.avvia)
  voce.dici('lunga')
  voce.dici('in coda')
  voce.dici('subito', true)
  assert.deepEqual(f.detti, ['lunga', 'subito'])
  f.finisci()
  assert.deepEqual(f.detti, ['lunga', 'subito'])
})

test('la coda ha un limite e il testo si ripulisce', () => {
  const f = finto()
  const voce = createVoce(f.avvia)
  voce.dici('prima')
  for (let i = 0; i < MAX_CODA; i++) assert.equal(voce.dici(`f${i}`), true)
  assert.equal(voce.dici('troppo'), false)
  assert.equal(pulisci('  ciao\u0007\n  mondo‮ '), 'ciao mondo')
  assert.throws(() => pulisci('   '), /vuoto/)
  assert.throws(() => pulisci(3), /serve il testo/)
})

test('tante interruzioni di fila non fanno vivere più di un processo', () => {
  const avviati = []
  const voce = createVoce(testo => {
    const child = new EventEmitter()
    // Il processo esce quando vuole lui, non appena riceve il segnale.
    child.kill = () => true
    avviati.push({ testo, child })
    return child
  })
  voce.dici('prima')
  for (let i = 0; i < 50; i++) voce.dici(`subito ${i}`, true)
  assert.deepEqual(avviati.map(a => a.testo), ['prima'])
  avviati[0].child.emit('exit', null, 'SIGTERM')
  assert.deepEqual(avviati.map(a => a.testo), ['prima', 'subito 49'])
})

test('il testo va sullo stdin del programma, mai tra gli argomenti', { skip: SOLO_POSIX }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'voce-'))
  try {
    const bin = path.join(dir, 'finto-espeak')
    await fs.writeFile(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > "$0.args"\ncat > "$0.stdin"\n`, { mode: 0o755 })
    const child = avviaEspeak(bin)('-q --stdout; rm -rf $HOME')
    await new Promise(resolve => child.on('exit', resolve))
    assert.equal(await fs.readFile(`${bin}.args`, 'utf8'), '-v\nit\n-s\n160\n')
    assert.equal(await fs.readFile(`${bin}.stdin`, 'utf8'), '-q --stdout; rm -rf $HOME')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('senza espeak-ng il sito lo dice', { skip: SOLO_POSIX }, () => {
  assert.throws(() => createVoce(undefined).dici('ciao'), /manca espeak-ng/)
})
