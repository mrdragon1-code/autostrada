// Le regole con cui il sito propone di migliorare gli agenti: solo numeri dentro i loro limiti, un file 600 che non si segue se è un collegamento,
// e soglie che cambiano davvero cosa viene proposto (con i valori predefiniti, tutto come prima).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

import { HttpError } from '../mod/server/brain-files.ts'
import { proposteAgenti } from '../mod/server/proposte.ts'
import { LIMITI_REGOLE, REGOLE_PREDEFINITE, leggiRegole, provaRegole, salvaRegole } from '../mod/server/regole.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const temporanee = []
after(() => {
  for (const cartella of temporanee) fs.rmSync(cartella, { recursive: true, force: true })
})
const cervello = () => {
  const cartella = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'regole-')))
  temporanee.push(cartella)
  return cartella
}
const file = brain => path.join(brain, 'sistema', 'regole-errori.json')
const modo = f => fs.statSync(f).mode & 0o777

test('le regole predefinite valgono e sono quelle di sempre', () => {
  assert.deepEqual(provaRegole(REGOLE_PREDEFINITE), { regole: REGOLE_PREDEFINITE })
  assert.deepEqual({ ...REGOLE_PREDEFINITE }, { finestraGiorni: 30, ultime: 20, minCorse: 3, minRipetizioni: 2, quotaProblemi: 0.5, moltiplicatoreCosto: 2 })
  assert.throws(() => (REGOLE_PREDEFINITE.minCorse = 9), TypeError)
})

test('ogni regola ha il suo minimo e il suo massimo; fuori no, e i numeri strani nemmeno', () => {
  for (const [chiave, { min, max, intero }] of Object.entries(LIMITI_REGOLE)) {
    const con = valore => provaRegole({ ...REGOLE_PREDEFINITE, ...(chiave === 'minCorse' ? { ultime: 100 } : {}), [chiave]: valore })
    assert.ok('regole' in con(min), `${chiave} al minimo`)
    assert.ok('regole' in con(max), `${chiave} al massimo`)
    assert.match(con(min - (intero ? 1 : 0.01)).errore, new RegExp(chiave), `${chiave} sotto il minimo`)
    assert.match(con(max + (intero ? 1 : 0.01)).errore, new RegExp(chiave), `${chiave} sopra il massimo`)
    for (const strano of [Number.NaN, Infinity, -Infinity, '5', null, undefined, [5], {}, true]) assert.match(con(strano).errore, /serve un numero/, `${chiave} = ${String(strano)}`)
    if (intero) assert.match(con(min + 0.5).errore, /intero/)
  }
  // Ne servono sei, né una di più né una di meno: una voce sbagliata nel file o dal modulo è un errore, non un valore ignorato.
  const { finestraGiorni, ...mancante } = REGOLE_PREDEFINITE
  assert.match(provaRegole(mancante).errore, /finestraGiorni/)
  for (const chiave of ['finestra', '__proto__', 'constructor', 'x'.repeat(500)]) {
    const esito = provaRegole(JSON.parse(`{"${chiave}": 1, "finestraGiorni":30,"ultime":20,"minCorse":3,"minRipetizioni":2,"quotaProblemi":0.5,"moltiplicatoreCosto":2}`))
    assert.match(esito.errore, /sconosciuta/, chiave)
    assert.ok(esito.errore.length < 100)
  }
  for (const non of [null, undefined, 3, 'x', []]) assert.ok('errore' in provaRegole(non))
  // Per non avere agenti mai giudicati: le corse minime non superano quelle guardate.
  assert.match(provaRegole({ ...REGOLE_PREDEFINITE, ultime: 5, minCorse: 6 }).errore, /minCorse/)
  assert.ok('regole' in provaRegole({ ...REGOLE_PREDEFINITE, ultime: 5, minCorse: 5 }))
  // I decimali si fermano a due.
  assert.deepEqual(provaRegole({ ...REGOLE_PREDEFINITE, quotaProblemi: 0.3333, moltiplicatoreCosto: 2.456 }).regole, { ...REGOLE_PREDEFINITE, quotaProblemi: 0.33, moltiplicatoreCosto: 2.46 })
})

test('senza file valgono le predefinite; si salva con permessi 600, si rilegge, e un salvataggio con l\'etag vecchio non passa', { skip: SOLO_POSIX }, async () => {
  const brain = cervello()
  const prima = await leggiRegole(brain)
  assert.deepEqual([prima.regole, prima.personalizzate, prima.avviso], [REGOLE_PREDEFINITE, false, undefined])
  assert.ok(!fs.existsSync(path.join(brain, 'sistema')), 'leggere non crea niente')
  prima.regole.minCorse = 9
  assert.equal((await leggiRegole(brain)).regole.minCorse, 3, 'le predefinite non si cambiano da fuori')

  const nuove = { ...REGOLE_PREDEFINITE, finestraGiorni: 7, quotaProblemi: 0.3 }
  const salvate = await salvaRegole(brain, nuove, prima.etag)
  assert.deepEqual([salvate.regole, salvate.personalizzate], [nuove, true])
  assert.notEqual(salvate.etag, prima.etag)
  assert.equal(modo(file(brain)), 0o600)
  assert.deepEqual(JSON.parse(fs.readFileSync(file(brain), 'utf8')), { versione: 1, regole: nuove })
  assert.deepEqual((await leggiRegole(brain)).regole, nuove)
  assert.deepEqual(fs.readdirSync(path.join(brain, 'sistema')), ['regole-errori.json'], 'nessun file temporaneo')

  // Chi ha letto prima (etag vecchio) non cancella la modifica di un altro.
  await assert.rejects(salvaRegole(brain, { ...nuove, ultime: 40 }, prima.etag), err => err instanceof HttpError && err.status === 409)
  assert.equal((await leggiRegole(brain)).regole.ultime, 20)
  // Valori che non valgono e etag che manca: il file resta com'è.
  const contenuto = fs.readFileSync(file(brain), 'utf8')
  await assert.rejects(salvaRegole(brain, { ...nuove, minCorse: 1 }, salvate.etag), err => err instanceof HttpError && err.status === 400)
  await assert.rejects(salvaRegole(brain, nuove, undefined), err => err instanceof HttpError && err.status === 400)
  await assert.rejects(salvaRegole(brain, nuove, 5), err => err instanceof HttpError && err.status === 400)
  assert.equal(fs.readFileSync(file(brain), 'utf8'), contenuto)
  // Con l'etag giusto si riscrive.
  assert.equal((await salvaRegole(brain, { ...nuove, ultime: 40 }, salvate.etag)).regole.ultime, 40)
})

test('un file che non vale (rovinato, di un\'altra versione, fuori limite, troppo grande) non rompe: valgono le predefinite, con un avviso, e si può sovrascrivere', async () => {
  const brain = cervello()
  fs.mkdirSync(path.join(brain, 'sistema'))
  const buono = { versione: 1, regole: { ...REGOLE_PREDEFINITE, ultime: 50 } }
  const casi = {
    'non è JSON': '{non json',
    vuoto: '',
    'è un array': '[]',
    'è null': 'null',
    'versione diversa': JSON.stringify({ ...buono, versione: 2 }),
    'senza versione': JSON.stringify({ regole: buono.regole }),
    'senza regole': JSON.stringify({ versione: 1 }),
    'fuori limite': JSON.stringify({ versione: 1, regole: { ...REGOLE_PREDEFINITE, finestraGiorni: 1e9 } }),
    'una regola in più': JSON.stringify({ versione: 1, regole: { ...REGOLE_PREDEFINITE, nuova: 1 } }),
    'troppo grande': JSON.stringify({ ...buono, riempimento: 'x'.repeat(10_000) }),
  }
  for (const [nome, testo] of Object.entries(casi)) {
    fs.writeFileSync(file(brain), testo)
    const letto = await leggiRegole(brain)
    assert.deepEqual([letto.regole, letto.personalizzate], [REGOLE_PREDEFINITE, false], nome)
    assert.match(letto.avviso, /valgono quelle predefinite/, nome)
    // Si può sistemare dal sito: l'etag è quello del file com'è.
    assert.equal((await salvaRegole(brain, buono.regole, letto.etag)).regole.ultime, 50, nome)
  }
  fs.writeFileSync(file(brain), JSON.stringify(buono))
  assert.equal((await leggiRegole(brain)).regole.ultime, 50)
})

test('se il file delle regole è un collegamento o una cartella non si segue né si scrive', async () => {
  const brain = cervello()
  const fuori = path.join(cervello(), 'fuori.json')
  const elsewhere = { versione: 1, regole: { ...REGOLE_PREDEFINITE, ultime: 77 } }
  fs.writeFileSync(fuori, JSON.stringify(elsewhere))
  fs.mkdirSync(path.join(brain, 'sistema'))
  fs.symlinkSync(fuori, file(brain))
  const letto = await leggiRegole(brain)
  assert.deepEqual([letto.regole.ultime, letto.personalizzate], [20, false])
  assert.match(letto.avviso, /non si legge/)
  await assert.rejects(salvaRegole(brain, REGOLE_PREDEFINITE, letto.etag), err => err instanceof HttpError && err.status === 409)
  assert.deepEqual(JSON.parse(fs.readFileSync(fuori, 'utf8')), elsewhere)
  fs.unlinkSync(file(brain))
  fs.mkdirSync(file(brain))
  assert.equal((await leggiRegole(brain)).personalizzate, false)
  await assert.rejects(salvaRegole(brain, REGOLE_PREDEFINITE, (await leggiRegole(brain)).etag))
  assert.ok(fs.statSync(file(brain)).isDirectory())
})

// ── Cosa cambia nelle proposte ──
const ORA = Date.parse('2026-12-15T12:00:00Z')
const GIORNO = 24 * 60 * 60_000
let n = 0
const voce = (campi = {}) => ({
  id: `corsa-${++n}`, inizio: ORA - 120_000, fine: ORA - 60_000, agente: 'revisore', profilo: 'abbonamento', progetto: 'alfa', modello: 'sonnet', modelloUsato: '', effort: '',
  esito: 'finita', errore: '', motivoFine: 'end_turn', turni: 5, costo: 0.1, consumi: null, sessione: 's', copia: false, ...campi,
})
const tipi = (voci, regole) => proposteAgenti(voci, ORA, regole).map(p => `${p.agente}:${p.tipo}`)
const con = campi => ({ ...REGOLE_PREDEFINITE, ...campi })

test('le soglie cambiano davvero cosa viene proposto; con le predefinite (o senza) è tutto come prima', () => {
  const finiti = k => [...Array.from({ length: k }, () => voce({ esito: 'fallita', errore: 'error_max_turns' })), ...Array.from({ length: 12 - k }, () => voce())]
  const voci = finiti(2)
  assert.deepEqual(tipi(voci), ['revisore:turni-finiti'])
  assert.deepEqual(proposteAgenti(voci, ORA, REGOLE_PREDEFINITE), proposteAgenti(voci, ORA))
  // minRipetizioni: con 2 corse finite su 12, a 3 non basta.
  assert.deepEqual(tipi(voci, con({ minRipetizioni: 3 })), [])
  assert.deepEqual(tipi(finiti(3), con({ minRipetizioni: 3 })), ['revisore:turni-finiti'])
  assert.deepEqual(tipi(voci, con({ minRipetizioni: 1 })), ['revisore:turni-finiti'])
  // Anche la spesa finita segue minRipetizioni.
  const spesa = k => [...Array.from({ length: k }, () => voce({ esito: 'fallita', errore: 'error_max_budget_usd' })), ...Array.from({ length: 12 - k }, () => voce())]
  assert.deepEqual(tipi(spesa(2)), ['revisore:spesa-finita'])
  assert.deepEqual(tipi(spesa(2), con({ minRipetizioni: 3 })), [])
  assert.deepEqual(tipi(spesa(1)), [])
  assert.deepEqual(tipi(spesa(1), con({ minRipetizioni: 1 })), ['revisore:spesa-finita'])
  // minCorse: due sole corse non si giudicano, a meno che la soglia scenda.
  const due = [voce({ errore: 'error_max_turns', esito: 'fallita' }), voce({ errore: 'error_max_turns', esito: 'fallita' })]
  assert.deepEqual(tipi(due), [])
  assert.deepEqual(tipi(due, con({ minCorse: 2 })).sort(), ['revisore:fallisce-spesso', 'revisore:turni-finiti'])
  // ultime: guardando solo le ultime 3, le vecchie corse finite non contano.
  const vecchie = [...Array.from({ length: 4 }, (_, i) => voce({ fine: ORA - (10 + i) * 60_000, esito: 'fallita', errore: 'error_max_turns' })), ...Array.from({ length: 10 }, () => voce())]
  assert.deepEqual(tipi(vecchie), ['revisore:turni-finiti'])
  assert.deepEqual(tipi(vecchie, con({ ultime: 3 })), [])
  // finestraGiorni: una corsa di 10 giorni fa conta con 30 giorni, non con 5.
  const datate = [voce(), voce(), voce({ fine: ORA - 10 * GIORNO })]
  assert.deepEqual(tipi([...datate.slice(0, 2), voce({ fine: ORA - 10 * GIORNO, esito: 'fermata' }), voce({ fine: ORA - 11 * GIORNO, esito: 'fermata' })], con({ finestraGiorni: 5, minCorse: 2, ultime: 20 })), [])
  assert.deepEqual(tipi([voce({ esito: 'fermata' }), voce({ fine: ORA - 10 * GIORNO, esito: 'fermata' }), voce({ fine: ORA - 12 * GIORNO, esito: 'fermata' })]), ['revisore:fermato-spesso'])
  assert.deepEqual(tipi([voce({ esito: 'fermata' }), voce({ fine: ORA - 10 * GIORNO, esito: 'fermata' }), voce({ fine: ORA - 12 * GIORNO, esito: 'fermata' })], con({ finestraGiorni: 5 })), [])
  // quotaProblemi: 3 fermate su 10 sono il 30%.
  const fermate = k => [...Array.from({ length: k }, () => voce({ esito: 'fermata' })), ...Array.from({ length: 10 - k }, () => voce())]
  assert.deepEqual(tipi(fermate(3)), [])
  assert.deepEqual(tipi(fermate(3), con({ quotaProblemi: 0.3 })), ['revisore:fermato-spesso'])
  assert.deepEqual(tipi(fermate(2), con({ quotaProblemi: 0.3 })), [])
  assert.deepEqual(tipi(fermate(5)), ['revisore:fermato-spesso'])
  assert.deepEqual(tipi(fermate(5), con({ quotaProblemi: 0.6 })), [])
  // moltiplicatoreCosto: un agente che costa 2,5 volte gli altri è costoso con 2 e 2,4, non con 2,6 né 3.
  const costi = (agente, costo) => Array.from({ length: 3 }, () => voce({ agente, costo }))
  const piano = [...costi('a', 0.25), ...costi('b', 0.1), ...costi('c', 0.1)]
  assert.deepEqual(tipi(piano), ['a:costoso'])
  assert.deepEqual(tipi(piano, con({ moltiplicatoreCosto: 3 })), [])
  // Il costo si confronta solo per gli agenti con abbastanza corse: con due sole corse, a è giudicato solo se minCorse scende a 2.
  const pochi = [...Array.from({ length: 2 }, () => voce({ agente: 'a', costo: 0.25 })), ...costi('b', 0.1), ...costi('c', 0.1)]
  assert.deepEqual(tipi(pochi), [])
  assert.deepEqual(tipi(pochi, con({ minCorse: 2 })), ['a:costoso'])
  assert.deepEqual(tipi(piano, con({ moltiplicatoreCosto: 2.4 })), ['a:costoso'])
  assert.deepEqual(tipi(piano, con({ moltiplicatoreCosto: 2.6 })), [])
})

test('la quota non si perde nei decimali: 7 fallite su 100 sono il 7%', () => {
  const cento = [...Array.from({ length: 7 }, () => voce({ esito: 'fallita' })), ...Array.from({ length: 93 }, () => voce())]
  assert.equal(0.07 * 100 > 7, true, 'il prodotto in virgola mobile supera 7')
  assert.deepEqual(tipi(cento, con({ quotaProblemi: 0.07, ultime: 100 })), ['revisore:fallisce-spesso'])
  assert.deepEqual(tipi(cento, con({ quotaProblemi: 0.08, ultime: 100 })), [])
})
