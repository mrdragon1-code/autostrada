// Il registro delle corse finite: cosa si scrive (con i nomi di OpenTelemetry), cosa non entra mai, come si comporta con un file
// storto, pieno o sostituito da un collegamento, e come si sommano i costi.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { createStorico, riepilogo } from '../mod/server/storico.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const RISERVATO = 'TESTO-RISERVATO-7e2c91-NON-DEVE-USCIRE'
const ORA = new Date(2026, 11, 14, 15, 0, 0).getTime()
const ORE = 60 * 60_000

const cartella = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'storico-')))
const voce = (extra = {}) => ({
  id: 'corsa-0001',
  inizio: Date.parse('2026-12-14T10:00:00Z'),
  fine: Date.parse('2026-12-14T10:01:00Z'),
  agente: 'revisore',
  profilo: 'pizzarouter',
  progetto: 'uno',
  modello: 'claude-sonnet-5-5',
  modelloUsato: 'claude-sonnet-5',
  effort: 'high',
  esito: 'finita',
  errore: '',
  motivoFine: 'end_turn',
  turni: 3,
  costo: 0.0123,
  consumi: { input: 1000, output: 50, cacheLetti: 700, cacheScritti: 200 },
  sessione: 'sess-1',
  copia: false,
  sandbox: true,
  ...extra,
})
const righe = file => fs.readFileSync(file, 'utf8').split('\n').filter(r => r !== '')
const con = async prova => {
  const dir = cartella()
  try {
    await prova(dir, path.join(dir, '.storico', 'corse.jsonl'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('una corsa finita diventa una riga con i nomi di OpenTelemetry, in un file privato', { skip: SOLO_POSIX }, () =>
  con(async (_dir, file) => {
    const storico = createStorico({ file })
    await storico.registra(voce())
    assert.equal(righe(file).length, 1)
    assert.deepEqual(JSON.parse(righe(file)[0]), {
      timestamp: '2026-12-14T10:01:00.000Z',
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.provider.name': 'anthropic',
      'gen_ai.request.model': 'claude-sonnet-5-5',
      'gen_ai.response.model': 'claude-sonnet-5',
      'gen_ai.request.reasoning.level': 'high',
      'gen_ai.agent.name': 'revisore',
      'gen_ai.conversation.id': 'sess-1',
      'gen_ai.usage.input_tokens': 1000,
      'gen_ai.usage.output_tokens': 50,
      'gen_ai.usage.cache_read.input_tokens': 700,
      'gen_ai.usage.cache_write.input_tokens': 200,
      'gen_ai.response.finish_reasons': ['end_turn'],
      'autostrada.run.id': 'corsa-0001',
      'autostrada.start': '2026-12-14T10:00:00.000Z',
      'autostrada.profile': 'pizzarouter',
      'autostrada.project': 'uno',
      'autostrada.status': 'finita',
      'autostrada.turns': 3,
      'autostrada.cost_usd': 0.0123,
      'autostrada.isolated_copy': false,
    })
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700)
    assert.deepEqual(await storico.leggi(), [voce()], 'quello che si scrive si rilegge uguale')
    assert.equal(storico.errore(), '')
  }))

test('nel registro entrano solo i campi previsti: mai la richiesta, il risultato, un percorso; i testi lunghi si accorciano', () =>
  con(async (dir, file) => {
    const storico = createStorico({ file })
    await storico.registra(
      voce({
        prompt: RISERVATO,
        risultato: RISERVATO,
        attivita: RISERVATO,
        cartella: path.join(dir, RISERVATO),
        progetto: `uno\n${'p'.repeat(500)}`,
        agente: `${'a'.repeat(500)}\u0000`,
      }),
    )
    const testo = fs.readFileSync(file, 'utf8')
    assert.ok(!testo.includes(RISERVATO), 'il testo riservato non compare')
    assert.ok(!testo.includes(dir), 'nessun percorso del disco compare')
    assert.equal(righe(file).length, 1, 'un a capo nel testo non spezza la riga')
    const riga = JSON.parse(righe(file)[0])
    assert.equal(riga['gen_ai.agent.name'].length, 64)
    assert.equal(riga['autostrada.project'].length, 100)
    assert.ok(!riga['autostrada.project'].includes('\n'))
    assert.deepEqual(
      Object.keys(riga).filter(k => !k.startsWith('gen_ai.') && !k.startsWith('autostrada.') && k !== 'timestamp' && k !== 'error.type'),
      [],
    )
  }))

test('una corsa fermata non ha consumi né costo: quei campi non si scrivono, l errore sì', () =>
  con(async (_dir, file) => {
    const storico = createStorico({ file })
    await storico.registra(voce({ esito: 'fermata', errore: 'stopped', consumi: null, costo: null, turni: null, motivoFine: '', modelloUsato: '', sessione: '', effort: '', agente: '' }))
    assert.deepEqual(JSON.parse(righe(file)[0]), {
      timestamp: '2026-12-14T10:01:00.000Z',
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.provider.name': 'anthropic',
      'gen_ai.request.model': 'claude-sonnet-5-5',
      'error.type': 'stopped',
      'autostrada.run.id': 'corsa-0001',
      'autostrada.start': '2026-12-14T10:00:00.000Z',
      'autostrada.profile': 'pizzarouter',
      'autostrada.project': 'uno',
      'autostrada.status': 'fermata',
      'autostrada.isolated_copy': false,
    })
    const [letta] = await storico.leggi()
    assert.deepEqual({ consumi: letta.consumi, costo: letta.costo, turni: letta.turni, errore: letta.errore, esito: letta.esito }, { consumi: null, costo: null, turni: null, errore: 'stopped', esito: 'fermata' })
  }))

test('una riga storta, troppo lunga o con i tipi sbagliati si salta; le altre si leggono', () =>
  con(async (_dir, file) => {
    const storico = createStorico({ file })
    await storico.registra(voce())
    const buona = JSON.parse(righe(file)[0])
    const variante = extra => JSON.stringify({ ...buona, ...extra })
    fs.writeFileSync(
      file,
      [
        '{non è json',
        '[]',
        'null',
        '"testo"',
        '42',
        variante({ 'autostrada.run.id': '../x' }),
        variante({ 'autostrada.run.id': 7 }),
        variante({ timestamp: 'ieri' }),
        variante({ 'autostrada.start': undefined }),
        variante({ 'autostrada.status': 'boh' }),
        'x'.repeat(9000),
        variante({ 'autostrada.run.id': 'corsa-0003', riempimento: 'y'.repeat(9000) }),
        variante({ 'autostrada.run.id': 'corsa-0002', 'gen_ai.usage.input_tokens': '5', 'gen_ai.usage.output_tokens': -1, 'autostrada.cost_usd': -3, 'autostrada.turns': 'tre', 'gen_ai.conversation.id': '../etc' }),
        JSON.stringify(buona),
        '',
      ].join('\n') + '\n',
    )
    const lette = await storico.leggi()
    assert.deepEqual(lette.map(v => v.id).sort(), ['corsa-0001', 'corsa-0002'], 'una riga oltre i limiti non si legge, anche se è fatta bene')
    const strana = lette.find(v => v.id === 'corsa-0002')
    assert.deepEqual({ consumi: strana.consumi, costo: strana.costo, turni: strana.turni, sessione: strana.sessione }, { consumi: null, costo: null, turni: null, sessione: '' })
  }))

test('di un file enorme si legge la fine: la riga tagliata a metà non rovina niente', () =>
  con(async (_dir, file) => {
    const storico = createStorico({ file })
    await storico.registra(voce())
    const modello = righe(file)[0]
    const tutte = Array.from({ length: 20_000 }, (_, i) => modello.replace('corsa-0001', `corsa-${String(i).padStart(6, '0')}`).replace('2026-12-14T10:01:00.000Z', new Date(Date.UTC(2026, 11, 1) + i * 1000).toISOString()))
    fs.writeFileSync(file, `${tutte.join('\n')}\n`)
    assert.ok(fs.statSync(file).size > 4 * 1024 * 1024)
    const lette = await storico.leggi()
    assert.ok(lette.length > 1000 && lette.length < 20_000, `se ne leggono ${lette.length}`)
    assert.equal(lette[0].id, 'corsa-019999', 'la più recente c è')
    assert.ok(!lette.some(v => v.id === 'corsa-000000'), 'la più vecchia no')
  }))

test('quando il file supera il limite diventa .1 e se ne comincia uno nuovo; leggendo si trova tutto, dalla più recente', () =>
  con(async (_dir, file) => {
    const storico = createStorico({ file })
    await storico.registra(voce({ id: 'corsa-vecchia', fine: Date.parse('2026-12-10T10:00:00Z'), inizio: Date.parse('2026-12-10T09:00:00Z') }))
    fs.appendFileSync(file, `${'x'.repeat(1000)}\n`.repeat(2200))
    assert.ok(fs.statSync(file).size > 2 * 1024 * 1024)
    await storico.registra(voce({ id: 'corsa-nuova' }))
    assert.equal(righe(file).length, 1, 'il file nuovo ha solo la nuova')
    assert.ok(fs.existsSync(`${file}.1`))
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
    assert.deepEqual((await storico.leggi()).map(v => v.id), ['corsa-nuova', 'corsa-vecchia'])

    fs.appendFileSync(file, `${'y'.repeat(1000)}\n`.repeat(2200))
    await storico.registra(voce({ id: 'corsa-ultima', fine: Date.parse('2026-12-14T11:00:00Z') }))
    const ids = (await storico.leggi()).map(v => v.id)
    assert.deepEqual(ids, ['corsa-ultima', 'corsa-nuova'], 'il .1 precedente è stato sostituito')
  }))

test('tante scritture insieme si accodano senza mescolarsi', () =>
  con(async (_dir, file) => {
    let avvisi = 0
    const storico = createStorico({ file, onChange: () => void avvisi++ })
    await Promise.all(Array.from({ length: 60 }, (_, i) => storico.registra(voce({ id: `corsa-${String(i).padStart(4, '0')}` }))))
    const scritte = righe(file).map(r => JSON.parse(r)['autostrada.run.id'])
    assert.deepEqual(scritte, Array.from({ length: 60 }, (_, i) => `corsa-${String(i).padStart(4, '0')}`), 'tutte, intere, nell ordine in cui sono arrivate')
    assert.equal(avvisi, 60)
  }))

test('se il registro non si può scrivere la corsa non ne risente: registra non fallisce, errore() dice perché e passa alla scrittura dopo', () =>
  con(async dir => {
    let avvisi = 0
    const storico = createStorico({ file: path.join(dir, 'occupato', 'corse.jsonl'), onChange: () => void avvisi++ })
    fs.writeFileSync(path.join(dir, 'occupato'), 'sono un file, non una cartella')
    await storico.registra(voce())
    assert.match(storico.errore(), /il registro delle corse non si scrive/)
    assert.equal(avvisi, 0)
    assert.deepEqual(await storico.leggi(), [])

    fs.rmSync(path.join(dir, 'occupato'))
    await storico.registra(voce())
    assert.equal(storico.errore(), '')
    assert.equal(avvisi, 1)
    assert.equal((await storico.leggi()).length, 1)
  }))

test('chi ascolta le scritture non può rompere la coda: se onChange fallisce le corse dopo si scrivono lo stesso', () =>
  con(async (_dir, file) => {
    const storico = createStorico({
      file,
      onChange: () => {
        throw new Error('ascoltatore rotto')
      },
    })
    await storico.registra(voce({ id: 'corsa-0001' }))
    await storico.registra(voce({ id: 'corsa-0002' }))
    assert.deepEqual(righe(file).map(r => JSON.parse(r)['autostrada.run.id']), ['corsa-0001', 'corsa-0002'])
    assert.equal(storico.errore(), '')
  }))

test('un collegamento al posto del file non si segue, né in scrittura né in lettura', () =>
  con(async (dir, file) => {
    const vero = createStorico({ file: path.join(dir, 'vero', 'corse.jsonl') })
    await vero.registra(voce())
    const altro = path.join(dir, 'altro.txt')
    fs.copyFileSync(path.join(dir, 'vero', 'corse.jsonl'), altro)
    const prima = fs.readFileSync(altro, 'utf8')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.symlinkSync(altro, file)

    const storico = createStorico({ file })
    assert.deepEqual(await storico.leggi(), [], 'un collegamento a un file con una riga buona non si legge')
    await storico.registra(voce({ id: 'corsa-0002' }))
    assert.equal(fs.readFileSync(altro, 'utf8'), prima, 'il file puntato non è stato toccato')
    assert.match(storico.errore(), /non si scrive/)
    assert.equal((await vero.leggi()).length, 1, 'lo stesso file, senza il collegamento, si legge')
  }))

test('una pipe al posto del file non blocca niente', { skip: SOLO_POSIX }, () =>
  con(async (_dir, file) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    execFileSync('mkfifo', [file])
    const storico = createStorico({ file })
    const esito = await Promise.race([storico.registra(voce()).then(() => 'finito'), new Promise(resolve => setTimeout(() => resolve('bloccato'), 3000))])
    assert.equal(esito, 'finito')
    assert.match(storico.errore(), /non si scrive/)
    assert.deepEqual(await storico.leggi(), [])
  }))

test('i totali: oggi, 7 giorni, 30 giorni e tutto, e gli ultimi 30 giorni per accesso', () => {
  const fine = ore => ORA - ore * ORE
  const v = (id, ore, extra) => voce({ id, fine: fine(ore), inizio: fine(ore) - 60_000, ...extra })
  const voci = [
    v('corsa-0001', 2, { costo: 0.5, consumi: { input: 100, output: 10, cacheLetti: 0, cacheScritti: 0 } }),
    v('corsa-0002', 20, { costo: 0.25, profilo: 'abbonamento', consumi: null }),
    v('corsa-0003', 8 * 24, { costo: 0.1, consumi: { input: 1000, output: 100, cacheLetti: 0, cacheScritti: 0 } }),
    v('corsa-0004', 40 * 24, { costo: 1, profilo: 'api:lavoro', consumi: { input: 5000, output: 500, cacheLetti: 0, cacheScritti: 0 } }),
    v('corsa-0005', 3, { costo: null, profilo: 'abbonamento', esito: 'fermata', consumi: null }),
    v('corsa-0006', 1, { costo: 0.2, consumi: { input: 1, output: 1, cacheLetti: 0, cacheScritti: 0 } }),
  ]
  const r = riepilogo(voci, ORA)
  assert.deepEqual(r.oggi, { corse: 3, costo: 0.7, input: 101, output: 11 })
  assert.deepEqual(r.settimana, { corse: 4, costo: 0.95, input: 101, output: 11 })
  assert.deepEqual(r.mese, { corse: 5, costo: 1.05, input: 1101, output: 111 })
  assert.deepEqual(r.sempre, { corse: 6, costo: 2.05, input: 6101, output: 611 })
  assert.deepEqual(r.perProfilo, [
    { profilo: 'pizzarouter', corse: 3, costo: 0.8, input: 1101, output: 111 },
    { profilo: 'abbonamento', corse: 2, costo: 0.25, input: 0, output: 0 },
  ])
  assert.deepEqual(riepilogo([], ORA), { oggi: { corse: 0, costo: 0, input: 0, output: 0 }, settimana: { corse: 0, costo: 0, input: 0, output: 0 }, mese: { corse: 0, costo: 0, input: 0, output: 0 }, sempre: { corse: 0, costo: 0, input: 0, output: 0 }, perProfilo: [] })
  assert.equal(riepilogo([v('corsa-0007', 1, { costo: 0.1 }), v('corsa-0008', 1, { costo: 0.2 })], ORA).oggi.costo, 0.3, 'la somma dei decimali non lascia code')
})
