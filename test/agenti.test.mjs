// Gli agenti dal sito: si leggono, si creano, si cambiano e si cestinano i file di <claude>/agents senza rovinare il resto.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { parseAgente } from '../mod/hooks/agenti.ts'
import { cambiaSe, creaAgente, eliminaAgente, listaAgenti, salvaAgente, sceltaAgente } from '../mod/server/agenti.ts'
import * as fm from '../mod/server/frontmatter.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const REVISORE = `---
name: revisore
description: Rivede il codice appena scritto. Usalo dopo ogni modifica non banale.
tools: Read, Grep, Glob, Edit, Write, Bash
model: sonnet
effort: high
maxTurns: 30
color: red
hooks:
  PreToolUse:
    - matcher: "Edit|Write|Bash"
      hooks:
        - type: command
          command: 'python3 "/home/prova/.claude/hooks/revisore-guard.py"'
---
Sei un revisore senior.

## Metodo
- Trova, verifica, correggi.
`

const PIANIFICATORE = `---
name: pianificatore
description: >
  Trasforma una richiesta in un piano
  di implementazione concreto.
tools:
  - Read
  - Grep
model: inherit
---

Sei un architetto software.
`

let brain
let claude
let dove
let agenti

const leggi = (nome) => fs.readFile(path.join(agenti, `${nome}.md`), 'utf8')
const elenco = async () => (await listaAgenti(brain, claude, dove)).agents
const uno = async (name) => (await elenco()).find(a => a.name === name)
const tabella = async () => JSON.parse(await fs.readFile(path.join(brain, 'sistema', 'agenti.json'), 'utf8'))

beforeEach(async () => {
  const radice = await fs.mkdtemp(path.join(os.tmpdir(), 'agenti-'))
  brain = path.join(radice, 'cervello')
  claude = path.join(radice, 'claude')
  agenti = path.join(claude, 'agents')
  dove = { home: radice, configurazioni: path.join(radice, 'conf'), segreti: path.join(radice, 'segreti'), runtime: undefined, nascosti: [] }
  await fs.mkdir(path.join(brain, 'sistema'), { recursive: true })
  await fs.mkdir(agenti, { recursive: true })
  await fs.mkdir(dove.segreti, { recursive: true })
  await fs.writeFile(path.join(agenti, 'revisore.md'), REVISORE)
  await fs.writeFile(path.join(agenti, 'pianificatore.md'), PIANIFICATORE)
  await fs.writeFile(path.join(agenti, 'appunti.md'), 'Niente frontmatter qui.\n')
})

afterEach(() => fs.rm(path.dirname(brain), { recursive: true, force: true }))

test('frontmatter: legge scalari, blocchi, elenchi e valori tra virgolette', () => {
  const parts = fm.split('---\na: "Dice \\"ciao\\""\nb: \'it\'\'s\'\nc: >-\n  uno\n  due\nd:\n  - x\n  - "y z"\ne: semplice # nota\n---\nCorpo\n')
  const get = key => fm.readValue(parts.lines, fm.find(parts.lines, key))
  assert.equal(get('a'), 'Dice "ciao"')
  assert.equal(get('b'), "it's")
  assert.equal(get('c'), 'uno due')
  assert.equal(get('d'), 'x, y z')
  assert.equal(get('e'), 'semplice')
  assert.equal(parts.body, 'Corpo\n')
})

test('frontmatter: scalar scrive semplice quando YAML lo legge uguale, altrimenti JSON, e si rilegge uguale', () => {
  assert.equal(fm.scalar('Read, Grep, Glob'), 'Read, Grep, Glob')
  assert.equal(fm.scalar('mcp__x__*'), 'mcp__x__*')
  assert.equal(fm.scalar('Agent(a, b)'), 'Agent(a, b)')
  const ambigui = ['Usalo quando: serve', 'con # commento', '#ff0000', 'true', 'No', 'null', '~', '=', '<<', '123', '1.5', '12:30', '0x1f', '2026-01-01', '.inf', '- voce', '-1', '?x', ' spazio', 'fine ', '[lista]', '{a: b}', '*alias', '&ancora', '!tag', '@x', '%y', '|', '>', '', 'a\tb', 'a\u2028b']
  for (const value of ambigui) assert.match(fm.scalar(value), /^"/, value)
  for (const value of [...ambigui, 'dice "ciao"', "l'altro", 'a\\b', 'a,b', 'è 日本 😀', 'tre parole qui']) {
    const lines = ['name: x', `k: ${fm.scalar(value)}`]
    assert.equal(fm.readValue(lines, fm.find(lines, 'k')), value, value)
  }
})

test('frontmatter: setEntry cambia, toglie e aggiunge una voce e lascia le altre', () => {
  const lines = ['name: x', 'model: sonnet', 'hooks:', '  A:', '    - b', 'color: red']
  assert.deepEqual(fm.setEntry(lines, 'model', 'opus'), ['name: x', 'model: opus', 'hooks:', '  A:', '    - b', 'color: red'])
  assert.deepEqual(fm.setEntry(lines, 'hooks', undefined), ['name: x', 'model: sonnet', 'color: red'])
  assert.deepEqual(fm.setEntry(lines, 'effort', 'low', ['model', 'name']), ['name: x', 'model: sonnet', 'effort: low', 'hooks:', '  A:', '    - b', 'color: red'])
  assert.deepEqual(fm.setEntry(['name: x', ''], 'color', 'red'), ['name: x', 'color: red', ''])
  assert.deepEqual(fm.setEntry(lines, 'tools', undefined), lines)
})

test('frontmatter: setBody conserva le righe vuote iniziali e chiude con un a-capo', () => {
  const parts = fm.split('---\na: 1\n---\n\n\nVecchio\n')
  assert.equal(fm.compose(fm.setBody(parts, 'Nuovo\n\ndue righe\n\n')), '---\na: 1\n---\n\n\nNuovo\n\ndue righe\n')
  const crlf = fm.split('---\r\na: 1\r\n---\r\nVecchio\r\n')
  assert.equal(fm.compose(fm.setBody(crlf, 'Uno\nDue')), '---\r\na: 1\r\n---\r\nUno\r\nDue\r\n')
  assert.equal(fm.compose(fm.setBody(fm.split('---\na: 1\n---'), 'Testo')), '---\na: 1\n---\nTesto\n')
})

test('elenca gli agenti con la definizione, le altre voci e dove girano', async () => {
  const lista = await listaAgenti(brain, claude, dove)
  assert.deepEqual(lista.agents.map(a => a.name), ['pianificatore', 'revisore'])
  const revisore = lista.agents.find(a => a.name === 'revisore')
  assert.equal(revisore.model, 'sonnet')
  assert.equal(revisore.effort, 'high')
  assert.equal(revisore.maxTurns, 30)
  assert.equal(revisore.color, 'red')
  assert.equal(revisore.tools, 'Read, Grep, Glob, Edit, Write, Bash')
  assert.equal(revisore.prompt, 'Sei un revisore senior.\n\n## Metodo\n- Trova, verifica, correggi.')
  assert.deepEqual(revisore.altri, ['hooks'])
  assert.equal(revisore.backend, 'entrambi')
  assert.equal(revisore.maxSpesa, null)
  assert.equal(revisore.modificabile, true)
  assert.match(revisore.etag, /^[0-9a-f]{16}$/)
  const piano = lista.agents.find(a => a.name === 'pianificatore')
  assert.equal(piano.description, 'Trasforma una richiesta in un piano di implementazione concreto.')
  assert.equal(piano.tools, 'Read, Grep')
  assert.equal(piano.model, 'inherit')
  assert.equal(piano.effort, '')
  assert.equal(piano.maxTurns, null)
  assert.deepEqual(lista.profili, ['abbonamento', 'pizzarouter'])
  assert.ok(lista.efforts.includes('xhigh'))
})

test('i profili con chiave API compaiono tra quelli scelti', async () => {
  await fs.writeFile(path.join(dove.segreti, 'anthropic-lavoro.key'), 'x')
  assert.deepEqual((await listaAgenti(brain, claude, dove)).profili, ['abbonamento', 'pizzarouter', 'api:lavoro'])
})

test('cambiare il ragionamento tocca una riga sola: hooks, corpo e il resto restano com’erano', async () => {
  const prima = await uno('revisore')
  const dopo = await salvaAgente(brain, claude, { name: 'revisore', etag: prima.etag, effort: 'xhigh' })
  assert.equal(dopo.effort, 'xhigh')
  assert.equal(await leggi('revisore'), REVISORE.replace('effort: high', 'effort: xhigh'))
  assert.notEqual(dopo.etag, prima.etag)
})

test('una voce che manca si aggiunge al suo posto; vuota si toglie', async () => {
  let piano = await uno('pianificatore')
  piano = await salvaAgente(brain, claude, { name: 'pianificatore', etag: piano.etag, effort: 'high', maxTurns: 20, color: 'purple' })
  assert.equal(await leggi('pianificatore'), PIANIFICATORE.replace('model: inherit\n', 'model: inherit\neffort: high\nmaxTurns: 20\ncolor: purple\n'))
  assert.equal(piano.maxTurns, 20)
  const senza = await salvaAgente(brain, claude, { name: 'pianificatore', etag: piano.etag, effort: '', color: '', maxTurns: '' })
  assert.equal(await leggi('pianificatore'), PIANIFICATORE)
  assert.equal(senza.effort, '')
  assert.equal(senza.maxTurns, null)
})

test('le voci non cambiate non si riscrivono: elenco YAML, blocco > e model inherit restano', async () => {
  let piano = await uno('pianificatore')
  piano = await salvaAgente(brain, claude, { name: 'pianificatore', etag: piano.etag, description: piano.description, tools: piano.tools, model: piano.model, effort: 'low' })
  assert.equal(await leggi('pianificatore'), PIANIFICATORE.replace('model: inherit\n', 'model: inherit\neffort: low\n'))
  piano = await salvaAgente(brain, claude, { name: 'pianificatore', etag: piano.etag, tools: 'Read' })
  assert.match(await leggi('pianificatore'), /^tools: Read\nmodel: inherit\n/m)
  assert.match(await leggi('pianificatore'), /^description: >\n {2}Trasforma/m)
})

test('descrizione e istruzioni con virgolette, due punti e a capo si scrivono e si rileggono uguali, anche per il plugin', async () => {
  const descrizione = 'Usalo quando: serve "tanto"   e\nanche \'così\' # no'
  const istruzioni = 'Prima riga\n\n  rientrata\n---\nSeconda: "sì"\n'
  const prima = await uno('revisore')
  const dopo = await salvaAgente(brain, claude, { name: 'revisore', etag: prima.etag, description: descrizione, prompt: istruzioni })
  assert.equal(dopo.description, 'Usalo quando: serve "tanto" e anche \'così\' # no')
  assert.equal(dopo.prompt, istruzioni.trim())
  assert.equal((await uno('revisore')).description, dopo.description)
  const letto = parseAgente('revisore.md', await leggi('revisore'))
  assert.equal(letto.description, dopo.description)
  assert.match(await leggi('revisore'), /hooks:\n {2}PreToolUse:/)
})

test('un file con a-capo CRLF resta CRLF', async () => {
  const crlf = REVISORE.replace(/\n/g, '\r\n')
  await fs.writeFile(path.join(agenti, 'revisore.md'), crlf)
  const prima = await uno('revisore')
  await salvaAgente(brain, claude, { name: 'revisore', etag: prima.etag, effort: 'low', prompt: 'Una\nDue' })
  const testo = await leggi('revisore')
  assert.equal(testo, crlf.replace('effort: high', 'effort: low').replace(/Sei un revisore senior\.[\s\S]*$/, 'Una\r\nDue\r\n'))
  assert.ok(!/[^\r]\n/.test(testo))
})

test('il file ha lo stesso permesso di prima e non resta niente di temporaneo', { skip: SOLO_POSIX }, async () => {
  await fs.chmod(path.join(agenti, 'revisore.md'), 0o600)
  const prima = await uno('revisore')
  await salvaAgente(brain, claude, { name: 'revisore', etag: prima.etag, effort: 'low' })
  assert.equal((await fs.stat(path.join(agenti, 'revisore.md'))).mode & 0o777, 0o600)
  assert.deepEqual((await fs.readdir(agenti)).sort(), ['appunti.md', 'pianificatore.md', 'revisore.md'])
})

test('il file cambiato dopo la lettura dà 409 e non si tocca; senza etag è 400', async () => {
  const prima = await uno('revisore')
  await fs.appendFile(path.join(agenti, 'revisore.md'), 'Una riga in più.\n')
  const cambiato = await leggi('revisore')
  await assert.rejects(salvaAgente(brain, claude, { name: 'revisore', etag: prima.etag, effort: 'low' }), { status: 409 })
  await assert.rejects(salvaAgente(brain, claude, { name: 'revisore', effort: 'low' }), { status: 400 })
  assert.equal(await leggi('revisore'), cambiato)
  // Cambiare solo dove gira non tocca il file: non serve l'etag.
  const dopo = await salvaAgente(brain, claude, { name: 'revisore', backend: 'pizzarouter' })
  assert.equal(dopo.backend, 'pizzarouter')
  assert.equal(await leggi('revisore'), cambiato)
})

test('valori non validi si rifiutano senza scrivere niente', async () => {
  const prima = await uno('revisore')
  const male = { effort: 'turbo', model: 'gpt-4', maxTurns: 0, color: 'rosso' }
  for (const [campo, valore] of [...Object.entries(male), ['maxTurns', 101], ['maxTurns', 'abc'], ['maxTurns', 1.5], ['color', '#12345'], ['description', 'a'.repeat(1501)], ['description', 'riga\u0000nascosta'], ['prompt', ''], ['prompt', 'x'.repeat(50_001)], ['tools', 'a'.repeat(1001)], ['model', 'claude-x y'], ['effort', 3]]) {
    await assert.rejects(salvaAgente(brain, claude, { name: 'revisore', etag: prima.etag, [campo]: valore }), { status: 400 }, `${campo}=${String(valore).slice(0, 12)}`)
  }
  await assert.rejects(salvaAgente(brain, claude, { name: '../x', etag: prima.etag }), { status: 400 })
  await assert.rejects(salvaAgente(brain, claude, { name: 'non-esiste', etag: prima.etag, effort: 'low' }), { status: 404 })
  assert.equal(await leggi('revisore'), REVISORE)
  for (const body of [{ backend: 'altro' }, { modello: 'gpt' }, { modelloPizza: 'Non Valido' }, { modelloPizza: '../x' }, { profilo: 'api:Maiuscola' }, { profilo: 'x' }, { maxSpesa: 0 }, { maxSpesa: 21 }, { maxSpesa: '1,234' }, { maxSpesa: 'tanto' }]) {
    await assert.rejects(salvaAgente(brain, claude, { name: 'revisore', ...body }), { status: 400 }, JSON.stringify(body))
  }
  await assert.rejects(fs.stat(path.join(brain, 'sistema', 'agenti.json')))
})

test('modello, ragionamento e colore accettano i valori ammessi', async () => {
  let a = await uno('revisore')
  for (const model of ['haiku', 'opus', 'fable', 'inherit', 'claude-sonnet-4-5-20250929']) {
    a = await salvaAgente(brain, claude, { name: 'revisore', etag: a.etag, model })
    assert.equal(a.model, model)
  }
  for (const color of ['blue', 'cyan', '#a1B2c3']) {
    a = await salvaAgente(brain, claude, { name: 'revisore', etag: a.etag, color })
    assert.equal(a.color, color)
  }
  assert.equal(parseAgente('revisore.md', await leggi('revisore')).color, '#a1B2c3')
})

test('dove gira: backend, modello su opencode, profilo e budget finiscono in agenti.json, senza toccare le altre righe', async () => {
  await fs.writeFile(path.join(brain, 'sistema', 'agenti.json'), JSON.stringify({ ricercatore: { backend: 'pizzarouter' } }))
  const a = await salvaAgente(brain, claude, { name: 'revisore', backend: 'piano-claude', modello: 'opus', profilo: 'api:lavoro', maxSpesa: '2,5' })
  assert.deepEqual({ b: a.backend, m: a.modello, p: a.profilo, s: a.maxSpesa }, { b: 'piano-claude', m: 'opus', p: 'api:lavoro', s: 2.5 })
  assert.deepEqual(await tabella(), { ricercatore: { backend: 'pizzarouter' }, revisore: { backend: 'piano-claude', modello: 'opus', profilo: 'api:lavoro', maxSpesa: 2.5 } })
  const b = await salvaAgente(brain, claude, { name: 'revisore', modello: '', profilo: '', maxSpesa: null })
  assert.deepEqual({ b: b.backend, m: b.modello, p: b.profilo, s: b.maxSpesa }, { b: 'piano-claude', m: '', p: '', s: null })
  assert.deepEqual((await tabella()).revisore, { backend: 'piano-claude' })
  assert.equal(await leggi('revisore'), REVISORE)
})

test('scegliere «entrambi» per chi non ha scelte non scrive niente', async () => {
  await salvaAgente(brain, claude, { name: 'revisore', backend: 'entrambi' })
  await assert.rejects(fs.stat(path.join(brain, 'sistema', 'agenti.json')))
})

test('con agenti.json illeggibile il salvataggio dà 409 e nemmeno il file dell’agente cambia', async () => {
  await fs.writeFile(path.join(brain, 'sistema', 'agenti.json'), '{ rotto')
  const a = await uno('revisore')
  await assert.rejects(salvaAgente(brain, claude, { name: 'revisore', etag: a.etag, effort: 'low', backend: 'pizzarouter' }), { status: 409 })
  assert.equal(await leggi('revisore'), REVISORE)
  assert.equal(await fs.readFile(path.join(brain, 'sistema', 'agenti.json'), 'utf8'), '{ rotto')
  const solo = await salvaAgente(brain, claude, { name: 'revisore', etag: a.etag, effort: 'low' })
  assert.equal(solo.effort, 'low')
})

test('salvataggi in parallelo non si perdono', async () => {
  const nomi = Array.from({ length: 12 }, (_, i) => `a${i}`)
  await Promise.all(nomi.map(name => creaAgente(brain, claude, { name, description: `Agente ${name}`, prompt: 'Fai il tuo lavoro.' })))
  await Promise.all(nomi.map((name, i) => salvaAgente(brain, claude, { name, backend: i % 2 === 0 ? 'pizzarouter' : 'piano-claude', maxSpesa: i + 1 })))
  const t = await tabella()
  assert.equal(Object.keys(t).length, 12)
  assert.equal(t.a3.maxSpesa, 4)
  const a = await uno('revisore')
  await Promise.all([salvaAgente(brain, claude, { name: 'revisore', etag: a.etag, effort: 'low' }), salvaAgente(brain, claude, { name: 'revisore', etag: a.etag, effort: 'max' })].map(p => p.catch(err => err)))
  assert.match(await leggi('revisore'), /^effort: (low|max)$/m)
})

test('un agente nuovo nasce come file in agents con solo le voci date', async () => {
  const a = await creaAgente(brain, claude, { name: 'esperto', description: 'Risponde: sempre', prompt: 'Sei un esperto.\n\nDi tutto.', model: 'haiku', effort: 'low', tools: 'Read, Grep', maxTurns: 10, color: 'green', backend: 'pizzarouter', profilo: 'pizzarouter', maxSpesa: 0.5 })
  assert.equal(await leggi('esperto'), '---\nname: esperto\ndescription: "Risponde: sempre"\ntools: Read, Grep\nmodel: haiku\neffort: low\nmaxTurns: 10\ncolor: green\n---\nSei un esperto.\n\nDi tutto.\n')
  assert.equal(a.name, 'esperto')
  assert.equal(a.backend, 'pizzarouter')
  assert.equal(a.maxSpesa, 0.5)
  assert.deepEqual(await tabella(), { esperto: { backend: 'pizzarouter', profilo: 'pizzarouter', maxSpesa: 0.5 } })
  const letto = parseAgente('esperto.md', await leggi('esperto'))
  assert.equal(letto.name, 'esperto')
  assert.equal(letto.effort, 'low')
  const minimo = await creaAgente(brain, claude, { name: 'minimo', description: 'Fa poco', prompt: 'Poco.' })
  assert.equal(await leggi('minimo'), '---\nname: minimo\ndescription: Fa poco\n---\nPoco.\n')
  assert.equal(minimo.backend, 'entrambi')
})

test('un agente nuovo ha bisogno di nome valido, descrizione, istruzioni e di non esistere già', async () => {
  const buono = { name: 'nuovo', description: 'Descrizione', prompt: 'Istruzioni' }
  for (const [body, status] of [
    [{ ...buono, name: 'Maiuscola' }, 400],
    [{ ...buono, name: '../fuori' }, 400],
    [{ ...buono, name: '-x' }, 400],
    [{ ...buono, name: 'a'.repeat(65) }, 400],
    [{ ...buono, name: 'x:y' }, 400],
    [{ ...buono, description: '' }, 400],
    [{ ...buono, prompt: '   ' }, 400],
    [{ ...buono, effort: 'turbo' }, 400],
    [{ ...buono, name: 'revisore' }, 409],
    [{ ...buono, name: 'appunti' }, 409],
  ]) {
    await assert.rejects(creaAgente(brain, claude, body), { status }, JSON.stringify(body).slice(0, 60))
  }
  assert.deepEqual((await fs.readdir(agenti)).sort(), ['appunti.md', 'pianificatore.md', 'revisore.md'])
  await creaAgente(brain, claude, buono)
  await assert.rejects(creaAgente(brain, claude, buono), { status: 409 })
})

test('con agenti.json illeggibile la creazione che sceglie dove gira non scrive il file', async () => {
  await fs.writeFile(path.join(brain, 'sistema', 'agenti.json'), '[1]')
  await assert.rejects(creaAgente(brain, claude, { name: 'nuovo', description: 'D', prompt: 'P', backend: 'pizzarouter' }), { status: 409 })
  await assert.rejects(fs.stat(path.join(agenti, 'nuovo.md')))
})

test('eliminare sposta il file nel cestino del cervello e toglie la sua scelta', async () => {
  await salvaAgente(brain, claude, { name: 'revisore', backend: 'pizzarouter' })
  await salvaAgente(brain, claude, { name: 'pianificatore', backend: 'piano-claude' })
  const a = await uno('revisore')
  const { cestino } = await eliminaAgente(brain, claude, { name: 'revisore', etag: a.etag })
  assert.match(cestino, /^\.cestino\/[0-9T-]+Z$/)
  assert.equal(await fs.readFile(path.join(brain, cestino, 'agenti', 'revisore.md'), 'utf8'), REVISORE)
  await assert.rejects(fs.stat(path.join(agenti, 'revisore.md')))
  assert.deepEqual((await elenco()).map(x => x.name), ['pianificatore'])
  assert.deepEqual(await tabella(), { pianificatore: { backend: 'piano-claude' } })
  await assert.rejects(eliminaAgente(brain, claude, { name: 'revisore' }), { status: 404 })
  await assert.rejects(eliminaAgente(brain, claude, { name: 'pianificatore', etag: 'sbagliato' }), { status: 409 })
  await assert.rejects(eliminaAgente(brain, claude, { name: 'pianificatore' }), { status: 400 }, 'senza etag non si cestina')
  assert.ok(await uno('pianificatore'))
})

test('si elimina l’agente anche se il nome del file è diverso dal suo name', async () => {
  await fs.writeFile(path.join(agenti, 'vecchio-nome.md'), '---\nname: nuovo-nome\ndescription: D\n---\nP\n')
  await eliminaAgente(brain, claude, { name: 'nuovo-nome', etag: (await uno('nuovo-nome')).etag })
  await assert.rejects(fs.stat(path.join(agenti, 'vecchio-nome.md')))
  assert.ok(await uno('revisore'))
})

test('un collegamento simbolico si vede ma non si cambia né si cestina dal sito', async () => {
  const fuori = path.join(path.dirname(brain), 'fuori.md')
  await fs.writeFile(fuori, '---\nname: linkato\ndescription: D\n---\nP\n')
  await fs.symlink(fuori, path.join(agenti, 'linkato.md'))
  const a = await uno('linkato')
  assert.equal(a.modificabile, false)
  await assert.rejects(salvaAgente(brain, claude, { name: 'linkato', etag: a.etag, effort: 'low' }), { status: 409 })
  await assert.rejects(eliminaAgente(brain, claude, { name: 'linkato' }), { status: 409 })
  assert.equal(await fs.readFile(fuori, 'utf8'), '---\nname: linkato\ndescription: D\n---\nP\n')
  assert.ok((await fs.lstat(path.join(agenti, 'linkato.md'))).isSymbolicLink())
})

test('un agente che si chiama come una proprietà di Object non eredita una scelta che non ha', async () => {
  const creato = await creaAgente(brain, claude, { name: 'constructor', description: 'D', prompt: 'P' })
  assert.equal(creato.backend, 'entrambi')
  assert.equal(await sceltaAgente(brain, 'constructor'), undefined)
  assert.equal((await uno('constructor')).backend, 'entrambi')
  const scelto = await salvaAgente(brain, claude, { name: 'constructor', backend: 'pizzarouter' })
  assert.equal(scelto.backend, 'pizzarouter')
  assert.deepEqual(await sceltaAgente(brain, 'constructor'), { backend: 'pizzarouter' })
  assert.equal(await sceltaAgente(brain, 'revisore'), undefined)
  await eliminaAgente(brain, claude, { name: 'constructor', etag: scelto.etag })
  assert.equal(await sceltaAgente(brain, 'constructor'), undefined)
})

test('il modello di PizzaRouter di un agente si salva e si toglie', async () => {
  const a = await salvaAgente(brain, claude, { name: 'revisore', backend: 'pizzarouter', modelloPizza: 'glm-5.3' })
  assert.equal(a.modelloPizza, 'glm-5.3')
  assert.equal((await tabella()).revisore.modelloPizza, 'glm-5.3')
  const b = await salvaAgente(brain, claude, { name: 'revisore', modelloPizza: '' })
  assert.equal(b.modelloPizza, '')
  assert.equal((await tabella()).revisore.modelloPizza, undefined)
})

test('gli agenti di opencode: si sceglie solo il modello, e un file di Claude Code con lo stesso nome vince', async () => {
  assert.deepEqual((await listaAgenti(brain, claude, dove)).opencode.map(a => a.name), ['build', 'plan', 'general', 'explore'])
  const a = await salvaAgente(brain, claude, { name: 'build', backend: 'pizzarouter', modello: '', modelloPizza: 'glm-5.3', profilo: 'api:lavoro' })
  assert.deepEqual(a, { name: 'build', backend: 'pizzarouter', modello: '', modelloPizza: 'glm-5.3' })
  assert.deepEqual((await tabella()).build, { backend: 'pizzarouter', modelloPizza: 'glm-5.3' })
  await assert.rejects(salvaAgente(brain, claude, { name: 'plan', modelloPizza: '../x' }), { status: 400 })
  // La scheda di un file `general` che intanto è sparito: la definizione non va persa in silenzio.
  await assert.rejects(salvaAgente(brain, claude, { name: 'general', etag: 'vecchio', prompt: 'Nuove istruzioni' }), { status: 404 })
  await salvaAgente(brain, claude, { name: 'build', backend: 'entrambi', modello: '', modelloPizza: '' })
  assert.deepEqual((await tabella()).build, { backend: 'entrambi' })
  await fs.writeFile(path.join(agenti, 'plan.md'), REVISORE.replace('name: revisore', 'name: plan'))
  assert.ok(!(await listaAgenti(brain, claude, dove)).opencode.some(n => n.name === 'plan'))
})

// ---------- cambiaSe: una voce sola, solo se è ancora quella vista ----------

const originale = nome => fs.readFile(path.join(agenti, `${nome}.md`), 'utf8')

test('cambiaSe: cambia solo la voce chiesta e solo se ha ancora il valore atteso; il resto del file resta com’era', async () => {
  const prima = await originale('revisore')
  const dopo = await cambiaSe(brain, claude, { name: 'revisore', campo: 'maxTurns', atteso: '30', nuovo: '45' })
  assert.equal(dopo.maxTurns, 45)
  assert.equal(await originale('revisore'), prima.replace('maxTurns: 30', 'maxTurns: 45'), 'cambia una riga e nient’altro (anche hooks e istruzioni restano)')
  // Il valore non è più quello atteso: niente cambia.
  const ora = await originale('revisore')
  await assert.rejects(cambiaSe(brain, claude, { name: 'revisore', campo: 'maxTurns', atteso: '30', nuovo: '60' }), err => err.status === 409)
  assert.equal(await originale('revisore'), ora)
  // Il ragionamento.
  assert.equal((await cambiaSe(brain, claude, { name: 'revisore', campo: 'effort', atteso: 'high', nuovo: 'medium' })).effort, 'medium')
  assert.equal(await originale('revisore'), prima.replace('maxTurns: 30', 'maxTurns: 45').replace('effort: high', 'effort: medium'))
})

test('cambiaSe: una voce che non c’è si aggiunge e annullando sparisce, lasciando il file byte per byte com’era', async () => {
  const prima = await originale('pianificatore')
  assert.equal((await cambiaSe(brain, claude, { name: 'pianificatore', campo: 'maxTurns', atteso: '', nuovo: '45' })).maxTurns, 45)
  assert.match(await originale('pianificatore'), /^maxTurns: 45$/m)
  assert.equal((await cambiaSe(brain, claude, { name: 'pianificatore', campo: 'maxTurns', atteso: '45', nuovo: '' })).maxTurns, null)
  assert.equal(await originale('pianificatore'), prima)
})

test('cambiaSe: la spesa sta nella tabella, senza toccare il file, e annullando torna senza spesa', async () => {
  const prima = await originale('revisore')
  assert.equal((await cambiaSe(brain, claude, { name: 'revisore', campo: 'maxSpesa', atteso: '', nuovo: '1.5' })).maxSpesa, 1.5)
  assert.deepEqual((await tabella()).revisore, { backend: 'entrambi', maxSpesa: 1.5 })
  assert.equal(await originale('revisore'), prima)
  await assert.rejects(cambiaSe(brain, claude, { name: 'revisore', campo: 'maxSpesa', atteso: '1', nuovo: '2' }), err => err.status === 409)
  assert.equal((await cambiaSe(brain, claude, { name: 'revisore', campo: 'maxSpesa', atteso: '1.5', nuovo: '' })).maxSpesa, null)
  assert.deepEqual((await tabella()).revisore, { backend: 'entrambi' })
})

test('cambiaSe: solo le tre voci e valori ammessi; un agente che non c’è, o un file collegato, non si tocca', async () => {
  const prima = await originale('revisore')
  for (const campo of ['tools', 'disallowedTools', 'model', 'description', 'prompt', 'backend', 'profilo', 'modello', 'name', 'color', '__proto__', 'constructor', 'etag']) {
    // Con un valore che per una voce ammessa andrebbe bene (2): è il nome della voce a non essere ammesso.
    await assert.rejects(cambiaSe(brain, claude, { name: 'revisore', campo, atteso: '', nuovo: '2' }), err => err.status === 400, campo)
  }
  for (const [campo, atteso, nuovo] of [['maxTurns', '30', '0'], ['maxTurns', '30', '101'], ['maxTurns', '30', '4.5'], ['maxTurns', '30', 'x'], ['maxTurns', 'x', '40'], ['effort', 'high', 'ultra'], ['effort', 'high', 'Bash'], ['maxSpesa', '', '0'], ['maxSpesa', '', '20.01'], ['maxSpesa', '', '1.555'], ['maxSpesa', '', '1e1']]) {
    await assert.rejects(cambiaSe(brain, claude, { name: 'revisore', campo, atteso, nuovo }), err => err.status === 400, `${campo} ${nuovo}`)
  }
  await assert.rejects(cambiaSe(brain, claude, { name: 'non-esiste', campo: 'maxTurns', atteso: '', nuovo: '45' }), err => err.status === 404)
  await assert.rejects(cambiaSe(brain, claude, { name: '../revisore', campo: 'maxTurns', atteso: '30', nuovo: '45' }), err => err.status === 404, 'i nomi si cercano solo tra gli agenti che ci sono')
  assert.equal(await originale('revisore'), prima)
  await assert.rejects(fs.stat(path.join(brain, 'sistema', 'agenti.json')), { code: 'ENOENT' })

  // Un file che è un collegamento: le voci del file no, la spesa (che sta nella tabella) sì.
  const vero = path.join(path.dirname(agenti), 'altrove.md')
  await fs.rename(path.join(agenti, 'revisore.md'), vero)
  await fs.symlink(vero, path.join(agenti, 'revisore.md'))
  await assert.rejects(cambiaSe(brain, claude, { name: 'revisore', campo: 'maxTurns', atteso: '30', nuovo: '45' }), err => err.status === 409)
  assert.equal(await fs.readFile(vero, 'utf8'), prima)
  assert.equal((await cambiaSe(brain, claude, { name: 'revisore', campo: 'maxSpesa', atteso: '', nuovo: '2' })).maxSpesa, 2)
  assert.equal(await fs.readFile(vero, 'utf8'), prima)
})

test('cambiaSe: richieste insieme sulla stessa voce non si calpestano, la prima vince e le altre trovano un valore diverso', async () => {
  const esiti = await Promise.allSettled(Array.from({ length: 6 }, () => cambiaSe(brain, claude, { name: 'revisore', campo: 'maxTurns', atteso: '30', nuovo: '45' })))
  assert.deepEqual(esiti.map(e => e.status), ['fulfilled', ...Array(5).fill('rejected')])
  assert.ok(esiti.slice(1).every(e => e.reason.status === 409))
  assert.equal((await uno('revisore')).maxTurns, 45)
})
