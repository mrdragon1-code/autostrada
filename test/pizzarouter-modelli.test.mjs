// I modelli di PizzaRouter: si chiedono con la chiave dei segreti, che non esce mai; i Claude prima, poi gli altri.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { createModelliPizza } from '../mod/server/pizzarouter-modelli.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const CHIAVE = 'sk-segreta-di-prova-123'
let dir
let segreti
let config
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pizza-'))
  segreti = path.join(dir, 'segreti')
  await fs.mkdir(segreti)
  await fs.writeFile(path.join(segreti, 'pizzarouter.key'), `${CHIAVE}\n`, { mode: 0o600 })
  config = path.join(dir, 'opencode.json')
  await fs.writeFile(config, JSON.stringify({ providers: { pizzarouter: { models: { 'claude-sonnet-5-5': {}, 'alias-riserva': { modelID: 'claude-sonnet-5' } } } } }))
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

const risponde = (corpo, status = 200) => {
  const chiamate = []
  const fetchFn = async (url, opz) => {
    chiamate.push({ url, opz })
    return new Response(JSON.stringify(corpo), { status })
  }
  return { fetchFn, chiamate }
}

test('elenco: Claude prima, gli altri esclusi, e quali opencode conosce', async () => {
  const { fetchFn, chiamate } = risponde({ data: [{ id: 'glm-5.3' }, { id: 'claude-sonnet-5' }, { id: 'claude-sonnet-5-5' }, { id: 'claude-nuovo' }, { id: 'brutto id!' }] })
  const r = await createModelliPizza({ segreti, config, fetchFn })()
  assert.equal(r.errore, '')
  assert.deepEqual(r.modelli, [
    { id: 'claude-nuovo', claude: true, inOpencode: false },
    { id: 'claude-sonnet-5', claude: true, inOpencode: true },
    { id: 'claude-sonnet-5-5', claude: true, inOpencode: true },
    { id: 'glm-5.3', claude: false, inOpencode: false },
  ])
  assert.equal(chiamate[0].opz.headers.authorization, `Bearer ${CHIAVE}`)
  assert.ok(!JSON.stringify(r).includes(CHIAVE))
})

test('si chiede una volta ogni 10 minuti, salvo "chiedi di nuovo"', async () => {
  const { fetchFn, chiamate } = risponde({ data: [{ id: 'claude-sonnet-5' }] })
  let t = 0
  const elenco = createModelliPizza({ segreti, config, fetchFn, now: () => t })
  await elenco()
  t = 60_000
  await elenco()
  assert.equal(chiamate.length, 1)
  await elenco(true)
  assert.equal(chiamate.length, 2)
  // «Chiedi di nuovo» ripetuto subito non richiama PizzaRouter, e richieste insieme ne fanno una sola.
  t = 65_000
  await elenco(true)
  assert.equal(chiamate.length, 2)
  t = 200_000
  await Promise.all([elenco(true), elenco(true), elenco(true)])
  assert.equal(chiamate.length, 3)
})

test('gli errori di fetch e del JSON non escono: possono contenere la chiave o la risposta', async () => {
  const fetchFn = async (_url, opz) => {
    throw new TypeError(`invalid header value: ${opz.headers.authorization}`)
  }
  const r = await createModelliPizza({ segreti, config, fetchFn })()
  assert.equal(r.errore, 'PizzaRouter non risponde')
  assert.ok(!JSON.stringify(r).includes(CHIAVE))
  const html = async () => new Response(`<html>${CHIAVE}</html>`, { status: 200 })
  const s = await createModelliPizza({ segreti, config, fetchFn: html })()
  assert.equal(s.errore, 'PizzaRouter non risponde con JSON')
  assert.ok(!JSON.stringify(s).includes(CHIAVE))
})

test('chiave con caratteri non validi o come link: errore senza chiedere a PizzaRouter', async () => {
  const { fetchFn, chiamate } = risponde({ data: [] })
  await fs.writeFile(path.join(segreti, 'pizzarouter.key'), `${CHIAVE}\nseconda riga\n`, { mode: 0o600 })
  assert.match((await createModelliPizza({ segreti, config, fetchFn })()).errore, /caratteri non validi/)
  const vera = path.join(dir, 'vera.key')
  await fs.writeFile(vera, CHIAVE, { mode: 0o600 })
  await fs.rm(path.join(segreti, 'pizzarouter.key'))
  await fs.symlink(vera, path.join(segreti, 'pizzarouter.key'))
  assert.match((await createModelliPizza({ segreti, config, fetchFn })()).errore, /non è un file normale/)
  assert.equal(chiamate.length, 0)
})

test('errori senza la chiave: risposta negativa, chiave leggibile da altri, chiave mancante', { skip: SOLO_POSIX }, async () => {
  assert.equal((await createModelliPizza({ segreti, config, fetchFn: risponde({}, 403).fetchFn })()).errore, 'PizzaRouter risponde 403')
  await fs.chmod(path.join(segreti, 'pizzarouter.key'), 0o644)
  assert.match((await createModelliPizza({ segreti, config, fetchFn: risponde({}).fetchFn })()).errore, /chmod 600/)
  await fs.rm(path.join(segreti, 'pizzarouter.key'))
  const r = await createModelliPizza({ segreti, config, fetchFn: risponde({}).fetchFn })()
  assert.equal(r.errore, 'manca la chiave di PizzaRouter')
  assert.ok(!JSON.stringify(r).includes(CHIAVE))
})
