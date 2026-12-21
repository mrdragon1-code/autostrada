// L'esecuzione di un piano dei compiti: un compito alla volta, nella stessa copia, con tetti e fermate. Qui con collaboratori finti, senza corse vere.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

import { HttpError } from '../mod/server/brain-files.ts'
import { creaAttese } from '../mod/server/ciclo.ts'
import { creaEsecutorePiani, creaRegistroPiani } from '../mod/server/orchestratore.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const SEGRETO = 'sk-ant-api03-' + 'Q7'.repeat(20)
const COPIA = 'abcdef0123456789'
const T0 = Date.parse('2026-12-21T10:00:00Z')
const eHttp = stato => err => err instanceof HttpError && err.status === stato
const temporanee = []
after(() => {
  for (const c of temporanee) fs.rmSync(c, { recursive: true, force: true })
})

const agente = (id, campi = {}) => ({ id, titolo: `Compito ${id}`, tipo: 'agente', agente: 'scrittore', istruzioni: `Fai ${id}`, contesto: [], maxTurni: 10, maxSpesa: 0.5, ...campi })
const verifica = (id, campi = {}) => ({ id, titolo: `Verifica ${id}`, tipo: 'verifica', controlli: ['test'], maxSpesa: 0.5, ...campi })
const piano = (compiti, campi = {}) => ({ versione: 1, obiettivo: 'Sistemare', maxSpesa: 3, compiti, ...campi })
const finita = (campi = {}) => ({ stato: 'finita', costo: 0.2, errore: '', ...campi })
const esito = (controllo, tipo = 'ok') => ({ id: 'e1', quando: T0, progetto: 'alfa', controllo, esito: tipo, errori: tipo === 'ok' ? 0 : 1, righe: [], corsa: 'v', copia: true, ciclo: true })
const controllo = (nome, script = `script ${nome}`) => ({ nome, argv: ['npm', 'run', nome], comando: `npm run ${nome}`, script })

/**
 * Un mondo finto. `corse` e `verifiche` sono, nell'ordine, ciò che ogni corsa o verifica darà; senza indicazione una corsa finisce bene e una verifica dà «ok».
 * Con `a mano` le corse non finiscono da sole: le fa finire il test.
 */
function mondo(piano, { corse = [], verifiche = [], agenti = ['scrittore', 'revisore', 'verificatore'], note, scriptCopia, scritti = ['test', 'lint'], ostacolo, copiaNulla = false, aMano = false, salvato = piano } = {}) {
  const chiamate = { agente: [], verifica: [], ferma: [], note: [] }
  const registrati = []
  const corseFinite = creaAttese()
  const verificheFinite = creaAttese()
  let n = 0
  let finisce
  const fine = new Promise(resolve => (finisce = resolve))
  const script = new Map(scritti.map(nome => [nome, `script ${nome}`]))
  const dip = {
    piano: async () => structuredClone(salvato),
    agenti: async () => new Set(agenti),
    note: async (progetto, percorsi) => {
      chiamate.note.push([progetto, percorsi])
      if (note === 'manca') throw new HttpError(404, 'nota non trovata')
      return percorsi.map(p => ({ percorso: p, testo: `testo di ${p} ${SEGRETO}` }))
    },
    controlliProgetto: async () => scritti.map(nome => controllo(nome, script.get(nome))),
    controlliCopia: async () => scritti.map(nome => controllo(nome, scriptCopia?.get(nome) ?? script.get(nome))),
    ostacolo: () => ostacolo,
    avviaAgente: async args => {
      chiamate.agente.push(args)
      const i = chiamate.agente.length - 1
      const id = `ag-${++n}`
      if (!aMano) setImmediate(() => corseFinite.risolvi(id, corse[i] ?? finita()))
      return { id, copia: copiaNulla ? null : (args.copia ?? COPIA) }
    },
    avviaVerifica: async args => {
      chiamate.verifica.push(args)
      const i = chiamate.verifica.length - 1
      const id = `ver-${++n}`
      if (!aMano) {
        setImmediate(() => {
          const v = verifiche[i]
          verificheFinite.risolvi(id, { corsa: v?.corsa ?? finita({ costo: 0.1 }), esiti: v?.esiti ?? args.controlli.map(c => esito(c)) })
        })
      }
      return { id }
    },
    attendiCorsa: id => corseFinite.attendi(id),
    attendiVerifica: id => verificheFinite.attendi(id),
    ferma: id => (chiamate.ferma.push(id), true),
    registro: { registra: async e => (registrati.push(e), finisce(e)) },
    ora: () => T0,
  }
  return { dip, chiamate, registrati, corseFinite, verificheFinite, fine, piani: creaEsecutorePiani(dip) }
}
const richiesta = (campi = {}) => ({ progetto: 'alfa', profilo: 'pizzarouter', ...campi })
const stati = e => e.compiti.map(c => c.stato)
const arrotonda = n => Math.round(n * 100) / 100

test('un piano di tre compiti va in ordine, nella stessa copia e con lo stesso profilo, e la spesa si somma', async () => {
  const m = mondo(piano([agente('uno', { contesto: ['progetti/alfa/note/a.md'] }), verifica('due'), agente('tre', { agente: 'revisore' })]), { corse: [finita({ costo: 0.4 }), finita({ costo: 0.3 })], verifiche: [{ corsa: finita({ costo: 0.1 }), esiti: [esito('test')] }] })
  const avviata = await m.piani.avvia(richiesta())
  assert.deepEqual([avviata.stato, avviata.copia, avviata.maxSpesa, avviata.id.startsWith('p')], ['in-corso', '', 3, true])
  const e = await m.fine
  assert.deepEqual([e.stato, e.motivo, e.copia], ['completato', '', COPIA])
  assert.deepEqual(stati(e), ['fatto', 'fatto', 'fatto'])
  assert.equal(arrotonda(e.speso), 0.8)
  assert.deepEqual(e.compiti.map(c => arrotonda(c.costo)), [0.4, 0.1, 0.3])
  assert.deepEqual(m.chiamate.agente.map(a => [a.agente, a.copia, a.profilo, a.progetto, a.maxTurni]), [['scrittore', undefined, 'pizzarouter', 'alfa', 10], ['revisore', COPIA, 'pizzarouter', 'alfa', 10]])
  assert.deepEqual(m.chiamate.verifica.map(a => [a.controlli, a.copia, a.profilo]), [[['test'], COPIA, 'pizzarouter']])
  assert.equal(m.piani.inCorso(), null)
  // Il registro ha i titoli, gli stati e i costi, e della richiesta niente.
  assert.deepEqual(m.registrati.length, 1)
})

test('ogni compito riceve le sue note, ridotte a una riga e oscurate, e delle altre niente', async () => {
  const m = mondo(piano([agente('uno', { contesto: ['progetti/alfa/note/a.md'] }), agente('due', { contesto: ['progetti/alfa/note/b.md'] })]))
  await m.piani.avvia(richiesta())
  await m.fine
  const [uno, due] = m.chiamate.agente.map(a => a.prompt)
  assert.match(uno, /progetti\/alfa\/note\/a\.md: testo di progetti\/alfa\/note\/a\.md \[REDATTO\]/)
  assert.doesNotMatch(uno, /note\/b\.md/)
  assert.match(due, /note\/b\.md/)
  assert.doesNotMatch(due, /note\/a\.md|Fai uno/)
  assert.doesNotMatch(uno + due, /sk-ant|Q7Q7/)
})

test('il piano che gira è quello al clic: cambiare quello salvato dopo non lo tocca', async () => {
  const salvato = piano([agente('uno'), agente('due')])
  const m = mondo(salvato, { salvato, aMano: true })
  await m.piani.avvia(richiesta())
  salvato.compiti[1].istruzioni = 'ALTRO'
  salvato.compiti[1].agente = 'revisore'
  await new Promise(r => setImmediate(r))
  m.corseFinite.risolvi('ag-1', finita())
  await new Promise(r => setTimeout(r, 20))
  m.corseFinite.risolvi('ag-2', finita())
  await m.fine
  assert.deepEqual(m.chiamate.agente.map(a => a.agente), ['scrittore', 'scrittore'])
  assert.match(m.chiamate.agente[1].prompt, /Fai due/)
})

test('non parte senza un piano salvato, un profilo, o se mancano agenti, note o controlli; niente parte e niente resta in corso', async () => {
  const p = piano([agente('uno', { contesto: ['progetti/alfa/note/a.md'] }), verifica('due')])
  let m = mondo(p, { salvato: null })
  await assert.rejects(m.piani.avvia(richiesta()), eHttp(409))
  m = mondo(p)
  await assert.rejects(m.piani.avvia({ progetto: 'alfa', profilo: '' }), eHttp(400))
  await assert.rejects(m.piani.avvia({ progetto: '', profilo: 'x' }), eHttp(400))
  m = mondo(p, { agenti: ['revisore'] })
  await assert.rejects(m.piani.avvia(richiesta()), err => eHttp(409)(err) && /«scrittore»/.test(err.message))
  m = mondo(p, { agenti: ['scrittore'] })
  await assert.rejects(m.piani.avvia(richiesta()), err => eHttp(409)(err) && /verificatore/.test(err.message))
  m = mondo(p, { note: 'manca' })
  await assert.rejects(m.piani.avvia(richiesta()), eHttp(404))
  m = mondo(p, { scritti: ['lint'] })
  await assert.rejects(m.piani.avvia(richiesta()), err => eHttp(409)(err) && /«test»/.test(err.message))
  m = mondo(p, { ostacolo: 'un ciclo è in corso' })
  await assert.rejects(m.piani.avvia(richiesta()), err => eHttp(409)(err) && /ciclo/.test(err.message))
  for (const x of [m]) assert.deepEqual([x.chiamate.agente.length, x.piani.inCorso()], [0, null])
})

test('un piano alla volta, e si può lanciare di nuovo dopo la fine', async () => {
  const m = mondo(piano([agente('uno')]), { aMano: true })
  await m.piani.avvia(richiesta())
  await assert.rejects(m.piani.avvia(richiesta()), eHttp(409))
  await assert.rejects(m.piani.avvia(richiesta({ progetto: 'beta' })), eHttp(409))
  m.corseFinite.risolvi('ag-1', finita())
  await m.fine
  assert.equal(m.piani.inCorso(), null)
})

test('il piano che si restituisce è una copia: toccarla non cambia quello vero', async () => {
  const m = mondo(piano([agente('uno')]), { aMano: true })
  const e = await m.piani.avvia(richiesta())
  e.stato = 'completato'
  e.compiti.length = 0
  assert.equal(m.piani.inCorso().stato, 'in-corso')
  assert.equal(m.piani.inCorso().compiti.length, 1)
  await new Promise(r => setImmediate(r))
  m.corseFinite.risolvi('ag-1', finita())
  await m.fine
})

test('il tetto di spesa del piano ferma tutto: i compiti dopo diventano «saltato»', async () => {
  const m = mondo(piano([agente('uno'), agente('due'), agente('tre')], { maxSpesa: 1 }), { corse: [finita({ costo: 0.5 }), finita({ costo: 0.46 })] })
  await m.piani.avvia(richiesta())
  const e = await m.fine
  assert.deepEqual([e.stato, e.motivo], ['non-completato', 'il tetto di spesa è raggiunto'])
  assert.deepEqual(stati(e), ['fatto', 'fatto', 'saltato'])
  assert.equal(m.chiamate.agente.length, 2)
  // A ogni compito resta al massimo quello che rimane del piano.
  assert.deepEqual(m.chiamate.agente.map(a => a.maxSpesa), [0.5, 0.5])
})

test('a un compito non si dà più di quello che resta, e il costo non dichiarato conta per intero', async () => {
  const m = mondo(piano([agente('uno', { maxSpesa: 0.6 }), agente('due', { maxSpesa: 2 })], { maxSpesa: 1 }), { corse: [finita({ costo: null }), finita({ costo: 0.1 })] })
  await m.piani.avvia(richiesta())
  const e = await m.fine
  assert.deepEqual(m.chiamate.agente.map(a => a.maxSpesa), [0.6, 0.4])
  assert.equal(e.compiti[0].costo, 0.6)
  assert.equal(arrotonda(e.speso), 0.7)
  assert.equal(e.stato, 'completato')
})

test('sotto i cinque centesimi rimasti non parte più niente', async () => {
  const m = mondo(piano([agente('uno'), agente('due')], { maxSpesa: 0.5 }), { corse: [finita({ costo: 0.46 })] })
  await m.piani.avvia(richiesta())
  const e = await m.fine
  assert.deepEqual([e.stato, stati(e), m.chiamate.agente.length], ['non-completato', ['fatto', 'saltato'], 1])
})

test('una verifica che non dà «ok» ferma il piano: non-completato, con i controlli che mancano', async () => {
  for (const esiti of [[esito('test', 'errori')], [esito('test', 'non-eseguito')], [esito('test', 'non-verificato')], []]) {
    const m = mondo(piano([agente('uno'), verifica('due'), agente('tre')]), { verifiche: [{ corsa: finita(), esiti }] })
    await m.piani.avvia(richiesta())
    const e = await m.fine
    assert.deepEqual([e.stato, stati(e), m.chiamate.agente.length], ['non-completato', ['fatto', 'fallito', 'saltato'], 1], JSON.stringify(esiti))
    assert.match(e.motivo, /controlli non a posto/)
  }
  // Con due controlli, uno solo «ok» non basta.
  const m = mondo(piano([agente('uno'), verifica('due', { controlli: ['test', 'lint'] })]), { verifiche: [{ corsa: finita(), esiti: [esito('test'), esito('lint', 'errori')] }] })
  await m.piani.avvia(richiesta())
  const e = await m.fine
  assert.deepEqual([e.stato, e.motivo], ['non-completato', 'controlli non a posto: «lint»'])
})

test('una corsa che non finisce interrompe il piano', async () => {
  for (const [corsa, stato] of [[{ stato: 'fallita', errore: 'tempo massimo' }, 'fallito'], [{ stato: 'fermata' }, 'fermato']]) {
    const m = mondo(piano([agente('uno'), agente('due')]), { corse: [finita(corsa)] })
    await m.piani.avvia(richiesta())
    const e = await m.fine
    assert.deepEqual([e.stato, stati(e)], ['interrotto', [stato, 'saltato']])
    assert.match(e.motivo, /non ha finito/)
  }
  const m = mondo(piano([agente('uno'), verifica('due'), agente('tre')]), { verifiche: [{ corsa: finita({ stato: 'fallita', errore: 'boom' }), esiti: [] }] })
  await m.piani.avvia(richiesta())
  const e = await m.fine
  assert.deepEqual([e.stato, stati(e), e.motivo], ['interrotto', ['fatto', 'fallito', 'saltato'], 'la verifica non ha finito: boom'])
})

test('lo stop dell’utente ferma la corsa in corso e salta il resto; la copia resta', async () => {
  const m = mondo(piano([agente('uno'), agente('due')]), { aMano: true })
  await m.piani.avvia(richiesta())
  await new Promise(r => setImmediate(r))
  m.piani.ferma()
  assert.deepEqual(m.chiamate.ferma, ['ag-1'])
  m.corseFinite.risolvi('ag-1', finita({ stato: 'fermata' }))
  const e = await m.fine
  assert.deepEqual([e.stato, e.motivo, stati(e), e.copia], ['interrotto', 'lo hai fermato tu', ['fermato', 'saltato'], COPIA])
  assert.equal(m.chiamate.agente.length, 1)
  assert.throws(() => m.piani.ferma(), eHttp(404))
})

test('uno stop dato mentre la corsa parte la ferma subito, e il secondo compito non parte', async () => {
  const m = mondo(piano([agente('uno'), agente('due')]))
  const avviato = m.dip.avviaAgente
  m.dip.avviaAgente = async args => {
    const r = await avviato(args)
    m.piani.ferma()
    return r
  }
  await m.piani.avvia(richiesta())
  const e = await m.fine
  assert.ok(m.chiamate.ferma.includes('ag-1'))
  assert.deepEqual([e.stato, m.chiamate.agente.length, stati(e)], ['interrotto', 1, ['fermato', 'saltato']])
})

test('se l’agente di un compito non esiste più, quel compito non parte', async () => {
  const m = mondo(piano([agente('uno'), agente('due', { agente: 'revisore' })]), { aMano: true })
  await m.piani.avvia(richiesta())
  await new Promise(r => setImmediate(r))
  m.dip.agenti = async () => new Set(['scrittore'])
  m.corseFinite.risolvi('ag-1', finita())
  const e = await m.fine
  assert.deepEqual([e.stato, stati(e), m.chiamate.agente.length], ['non-completato', ['fatto', 'fallito'], 1])
  assert.match(e.compiti[1].motivo, /«revisore» non esiste più/)
})

test('uno script dei controlli cambiato nella copia interrompe il piano prima di ogni verifica', async () => {
  const m = mondo(piano([agente('uno'), verifica('due'), agente('tre')]), { scriptCopia: new Map([['test', 'exit 0']]) })
  await m.piani.avvia(richiesta())
  const e = await m.fine
  assert.deepEqual([e.stato, stati(e), m.chiamate.verifica.length], ['interrotto', ['fallito', 'saltato', 'saltato'], 0])
  assert.match(e.motivo, /lo script di «test» in package.json è cambiato/)
  // Uno script che il piano non usa non conta.
  const n = mondo(piano([agente('uno'), verifica('due')]), { scriptCopia: new Map([['lint', 'exit 0']]) })
  await n.piani.avvia(richiesta())
  assert.equal((await n.fine).stato, 'completato')
})

test('senza verifiche nel piano non si guardano gli script', async () => {
  const m = mondo(piano([agente('uno')]), { scriptCopia: new Map([['test', 'exit 0']]) })
  let guardati = 0
  m.dip.controlliCopia = async () => (guardati++, [])
  await m.piani.avvia(richiesta())
  assert.deepEqual([(await m.fine).stato, guardati], ['completato', 0])
})

test('se la copia non si crea il piano si ferma e non va avanti senza', async () => {
  const m = mondo(piano([agente('uno'), verifica('due')]), { copiaNulla: true })
  await m.piani.avvia(richiesta())
  const e = await m.fine
  assert.deepEqual([e.stato, stati(e), m.chiamate.verifica.length], ['interrotto', ['fallito', 'saltato'], 0])
})

test('un errore di un collaboratore interrompe il piano con il suo messaggio, senza lasciarlo in corso', async () => {
  const m = mondo(piano([agente('uno'), agente('due')]))
  m.dip.avviaAgente = async () => {
    throw new HttpError(400, 'scegli con cosa lanciare')
  }
  await m.piani.avvia(richiesta())
  const e = await m.fine
  assert.deepEqual([e.stato, e.motivo, stati(e)], ['interrotto', 'scegli con cosa lanciare', ['fallito', 'saltato']])
  assert.equal(m.piani.inCorso(), null)
})

test('la copia è «in uso» dal primo compito all’ultimo, anche tra un compito e l’altro', async () => {
  const m = mondo(piano([agente('uno'), agente('due')]), { aMano: true })
  await m.piani.avvia(richiesta())
  assert.equal(m.piani.usaCopia(COPIA), false, 'prima che esista')
  await new Promise(r => setImmediate(r))
  assert.deepEqual([m.piani.usaCopia(COPIA), m.piani.usaCopia(''), m.piani.usaCopia('altra')], [true, false, false])
  m.corseFinite.risolvi('ag-1', finita())
  await new Promise(r => setTimeout(r, 20))
  m.corseFinite.risolvi('ag-2', finita())
  await m.fine
  assert.equal(m.piani.usaCopia(COPIA), false)
})

test('il registro dei piani finiti è un file 600 con titoli, stati e costi, senza richieste né segreti, e scarta le righe che non tornano', { skip: SOLO_POSIX }, async () => {
  const cartella = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'registro-piani-')))
  temporanee.push(cartella)
  const file = path.join(cartella, '.storico', 'piani.jsonl')
  const registro = creaRegistroPiani({ file })
  const m = mondo(piano([agente('uno', { istruzioni: 'ISTRUZIONE SEGRETA', titolo: 'Scrivi' }), verifica('due')]), { verifiche: [{ corsa: finita({ stato: 'fallita', errore: `boom ${SEGRETO}` }), esiti: [] }] })
  const dip = { ...m.dip, registro: { registra: async e => (await registro.registra(e), m.dip.registro.registra(e)) } }
  await creaEsecutorePiani(dip).avvia(richiesta())
  const e = await m.fine
  const letti = await registro.leggi()
  assert.equal(letti.length, 1)
  assert.deepEqual([letti[0].id, letti[0].stato, letti[0].copia, letti[0].compiti.map(c => [c.titolo, c.stato])], [e.id, 'interrotto', COPIA, [['Scrivi', 'fatto'], ['Verifica due', 'fallito']]])
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  const testo = fs.readFileSync(file, 'utf8')
  assert.doesNotMatch(testo, /sk-ant|Q7Q7|ISTRUZIONE|prompt|istruzioni/)
  assert.match(testo, /\[REDATTO\]/)

  // Righe che non tornano si scartano: stato sconosciuto, titolo con a capo, id sbagliato, JSON rotto.
  const buona = JSON.parse(testo.trim())
  const cattive = [{ ...buona, stato: 'in-corso' }, { ...buona, id: 'x' }, { ...buona, compiti: [{ ...buona.compiti[0], titolo: 'a\nb' }] }, { ...buona, compiti: [] }, { ...buona, speso: -1 }, { ...buona, copia: '../x' }]
  fs.appendFileSync(file, `${cattive.map(c => JSON.stringify(c)).join('\n')}\n{rotto\n`)
  assert.equal((await registro.leggi()).length, 1)
  assert.equal(registro.errore(), '')
})
