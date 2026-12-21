// Il plugin OpenClaw senza il gateway: cosa traduce, cosa non scrive mai, come si registra, e come gli eventi arrivano all'ufficio.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { fileEventi, scriviEvento } from '../mod/hooks/eventi.ts'
import { createOffice } from '../mod/server/office.ts'
import { followEventi } from '../mod/server/eventi-file.ts'
import { creaTraduttore, idScrivania } from '../openclaw/src/eventi.ts'
import { AL_MINUTO, cartellaCervello, registra } from '../openclaw/src/registra.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const CHIAVE = 'agent:main:whatsapp:+393331234567'
const SEGRETO = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'
const adesso = 1_800_000_000_000
const nuovo = () => creaTraduttore(() => adesso)
const ciclo = (stream, data, extra = {}) => ({ runId: 'r1', seq: 1, stream, ts: adesso, data, sessionKey: CHIAVE, agentId: 'main', ...extra })

test('la scrivania è un hash della chiave di sessione: canali e interlocutori non escono', () => {
  const t = nuovo()
  const eventi = [...t.agente(ciclo('lifecycle', { phase: 'start' })), ...t.agente(ciclo('tool', { phase: 'start', name: 'exec', toolCallId: 'c1' }))]
  assert.ok(eventi.length >= 3)
  assert.match(eventi[0].agent, /^cw-[0-9a-f]{8}$/)
  assert.equal(eventi[0].agent, idScrivania(CHIAVE))
  const testo = JSON.stringify(eventi)
  assert.ok(!testo.includes('whatsapp') && !testo.includes('3331234567'))
})

test('un turno: spawn una volta sola, poi solo turn; chiude solo l esito definitivo', () => {
  const t = nuovo()
  const primo = t.agente(ciclo('lifecycle', { phase: 'start' }))
  assert.deepEqual(primo.map(e => e.kind), ['spawn', 'turn'])
  assert.equal(primo[0].type, 'openclaw')
  assert.deepEqual(t.agente(ciclo('lifecycle', { phase: 'start' })).map(e => e.kind), ['turn'])
  assert.deepEqual(t.agente(ciclo('lifecycle', { phase: 'error', error: 'tentativo fallito' })), [], 'un tentativo fallito non chiude il turno')
  assert.deepEqual(t.agente(ciclo('lifecycle', { phase: 'end' })), [], 'senza executionSettled non è l esito finale')
  assert.deepEqual(t.agente(ciclo('lifecycle', { phase: 'end', executionSettled: true })).map(e => e.kind), ['turn-end'])
  const errore = t.agente(ciclo('lifecycle', { phase: 'error', executionSettled: true, error: `401 ${SEGRETO}` }))
  assert.deepEqual(errore.map(e => [e.kind, e.status]), [['report', 'failed']])
  assert.ok(!JSON.stringify(errore).includes('401') && !JSON.stringify(errore).includes('abcdefghijkl'), 'il testo dell errore non esce')
})

test('gli strumenti: nome e basta, mai parametri né risultato; l inizio mancante si racconta per intero', () => {
  const t = nuovo()
  const inizio = t.agente(ciclo('tool', { phase: 'start', name: 'exec', toolCallId: 'c1', args: { command: `curl -H "Authorization: Bearer ${SEGRETO}"` } }))
  assert.deepEqual(inizio.map(e => [e.kind, e.label ?? '']), [['spawn', ''], ['tool', 'exec']])
  const fine = t.strumentoFinito({ toolName: 'exec', toolCallId: 'c1', params: { command: `echo ${SEGRETO}` }, result: SEGRETO, durationMs: 5 }, { sessionKey: CHIAVE })
  assert.deepEqual(fine.map(e => [e.kind, e.ok]), [['tool-end', true]])
  const senzaInizio = t.strumentoFinito({ toolName: 'read', toolCallId: 'c2', error: `boom ${SEGRETO}` }, { sessionKey: CHIAVE })
  assert.deepEqual(senzaInizio.map(e => [e.kind, e.ok ?? e.label]), [['tool', 'read'], ['tool-end', false]])
  assert.ok(!JSON.stringify([inizio, fine, senzaInizio]).includes('abcdefghijkl'))
  assert.deepEqual(t.strumentoFinito({ toolName: 'exec' }, { sessionKey: CHIAVE }), [], 'senza id non si può abbinare')
})

test('subagent: sta sotto chi lo ha chiesto, il titolo è redatto, l esito diventa lo stato', () => {
  const t = nuovo()
  const nato = t.subagentNato({ childSessionKey: 'agent:rev:sub:1', agentId: 'revisore', label: `rivedi password=SuperSegreto123 ${SEGRETO}`, resolvedModel: 'pizzarouter/claude-sonnet-5-5' }, { requesterSessionKey: CHIAVE })
  assert.equal(nato.length, 1)
  assert.equal(nato[0].parent, idScrivania(CHIAVE))
  assert.equal(nato[0].type, 'revisore')
  assert.equal(nato[0].model, 'pizzarouter/claude-sonnet-5-5')
  assert.ok(!JSON.stringify(nato).includes('SuperSegreto123') && !JSON.stringify(nato).includes('abcdefghijkl'))
  for (const [outcome, stato] of [['ok', 'completed'], ['error', 'failed'], ['timeout', 'failed'], ['killed', 'stopped'], ['deleted', 'stopped'], [undefined, 'completed']]) {
    const [fine] = t.subagentFinito({ targetSessionKey: 'agent:rev:sub:1', targetKind: 'subagent', reason: 'x', outcome, endedAt: adesso })
    assert.deepEqual([fine.kind, fine.status, fine.agent], ['report', stato, idScrivania('agent:rev:sub:1')])
  }
  assert.deepEqual(t.subagentNato({ agentId: 'x' }, {}), [])
  assert.equal(t.subagentNato({ childSessionKey: 'k', agentId: 'x' }, { requesterSessionKey: 'k' })[0].parent, '', 'non è genitore di se stesso')
})

test('il modello si annuncia solo quando cambia; la sessione che finisce risulta finita', () => {
  const t = nuovo()
  const m1 = t.modello({ runId: 'r', callId: 'c', provider: 'pizzarouter', model: 'claude-sonnet-5-5' }, { sessionKey: CHIAVE, agentId: 'main' })
  assert.deepEqual(m1.map(e => [e.kind, e.model]), [['spawn', 'pizzarouter/claude-sonnet-5-5']])
  assert.deepEqual(t.modello({ runId: 'r', callId: 'd', provider: 'pizzarouter', model: 'claude-sonnet-5-5' }, { sessionKey: CHIAVE }), [])
  assert.equal(t.modello({ runId: 'r', callId: 'e', provider: 'anthropic', model: 'claude-opus' }, { sessionKey: CHIAVE })[0].model, 'anthropic/claude-opus')
  assert.deepEqual(t.sessioneFinita({ sessionId: 's1', sessionKey: CHIAVE, messageCount: 3 }, { sessionId: 's1' }).map(e => [e.kind, e.status]), [['report', 'completed']])
  assert.equal(t.sessioneAvviata({ sessionId: 's2', sessionKey: CHIAVE }, { agentId: 'main', sessionId: 's2' }).length, 1, 'dopo la fine la scrivania si annuncia di nuovo')
})

test('una sessione data solo per id ritrova la scrivania che ha già la chiave', () => {
  const t = nuovo()
  t.sessioneAvviata({ sessionId: 'S9', sessionKey: CHIAVE }, { sessionId: 'S9', sessionKey: CHIAVE })
  const [fine] = t.sessioneFinita({ sessionId: 'S9', messageCount: 1 }, { sessionId: 'S9' })
  assert.equal(fine.agent, idScrivania(CHIAVE))
})

test('input storti non lanciano e non scrivono; un istante lontano da adesso vale adesso', () => {
  const t = nuovo()
  for (const storto of [null, undefined, 42, 'x', [], {}, { data: 5 }, { stream: 'tool', data: { phase: 'start' } }, { stream: 'lifecycle', data: { phase: 'start' } }]) {
    assert.deepEqual(t.agente(storto), [])
    assert.deepEqual(t.strumentoFinito(storto, storto), [])
    assert.deepEqual(t.subagentNato(storto, storto), [])
    assert.deepEqual(t.subagentFinito(storto), [])
    assert.deepEqual(t.sessioneAvviata(storto, storto), [])
    assert.deepEqual(t.sessioneFinita(storto, storto), [])
    assert.deepEqual(t.modello(storto, storto), [])
  }
  const [, turno] = t.agente(ciclo('lifecycle', { phase: 'start' }, { ts: 5 }))
  assert.equal(turno.t, adesso, 'un timestamp in un altra unità non si usa')
  assert.equal(t.agente(ciclo('lifecycle', { phase: 'end', executionSettled: true }, { ts: adesso - 1000 }))[0].t, adesso - 1000)
})

const apiFinta = (extra = {}) => {
  const hook = new Map()
  const sottoscrizioni = []
  const avvisi = []
  const api = {
    registrationMode: 'full',
    pluginConfig: {},
    logger: { warn: m => avvisi.push(m) },
    on: (nome, gestore) => hook.set(nome, gestore),
    agent: { events: { registerAgentEventSubscription: s => sottoscrizioni.push(s) } },
    ...extra,
  }
  return { api, hook, sottoscrizioni, avvisi }
}

test('si registrano solo hook di osservazione e una sottoscrizione ai soli metadati', () => {
  const { api, hook, sottoscrizioni } = apiFinta()
  registra(api, () => undefined)
  assert.deepEqual([...hook.keys()].sort(), ['after_tool_call', 'model_call_started', 'session_end', 'session_start', 'subagent_ended', 'subagent_spawned'])
  for (const vietato of ['before_tool_call', 'before_agent_run', 'before_model_request', 'reply_dispatch', 'agent_end', 'llm_input', 'llm_output', 'before_prompt_build']) assert.ok(!hook.has(vietato), vietato)
  assert.equal(sottoscrizioni.length, 1)
  assert.deepEqual(sottoscrizioni[0].streams, ['lifecycle', 'tool'])
  assert.deepEqual(sottoscrizioni[0].phases, ['start', 'end', 'error'])
  assert.equal(sottoscrizioni[0].payload, 'metadata')
})

test('fuori dal modo completo non si registra niente', () => {
  for (const modo of ['cli-metadata', 'discovery', 'setup-only', 'tool-discovery']) {
    const { api, hook, sottoscrizioni } = apiFinta({ registrationMode: modo })
    registra(api, () => undefined)
    assert.equal(hook.size + sottoscrizioni.length, 0, modo)
  }
})

test('un gestore non lancia mai: se scrivere fallisce avvisa una volta sola; oltre il tetto al minuto si scarta', () => {
  const guasto = apiFinta()
  registra(guasto.api, () => {
    throw new Error('disco pieno')
  })
  const inizio = { sessionId: 's', sessionKey: CHIAVE }
  assert.doesNotThrow(() => guasto.hook.get('session_start')(inizio, { agentId: 'main' }))
  assert.doesNotThrow(() => guasto.hook.get('session_start')({ sessionId: 's2', sessionKey: `${CHIAVE}2` }, { agentId: 'main' }))
  assert.equal(guasto.avvisi.length, 1)
  assert.match(guasto.avvisi[0], /disco pieno/)

  const scritti = []
  const folla = apiFinta()
  registra(folla.api, (_brain, evento) => scritti.push(evento))
  const reale = Date.now
  Date.now = () => adesso
  try {
    for (let i = 0; i < 2 * AL_MINUTO + 50; i++) folla.hook.get('after_tool_call')({ toolName: 'exec', toolCallId: `c${i}` }, { sessionKey: CHIAVE })
    const inizi = scritti.filter(e => e.kind === 'tool').length
    assert.ok(inizi > 100 && inizi <= AL_MINUTO / 2, 'oltre il tetto gli inizi si scartano')
    assert.equal(scritti.length, 2 * AL_MINUTO, 'le chiusure passano fino al doppio, poi anche loro si scartano')
    assert.equal(scritti.at(-1).kind, 'tool-end')
    Date.now = () => adesso + 61_000
    folla.hook.get('after_tool_call')({ toolName: 'exec', toolCallId: 'dopo' }, { sessionKey: CHIAVE })
    assert.equal(scritti.length, 2 * AL_MINUTO + 2, 'il minuto dopo si riprende')
  } finally {
    Date.now = reale
  }
})

test('il cervello è quello della configurazione, poi AUTOSTRADA_CERVELLO, poi ~/.claude/cervello', () => {
  assert.equal(cartellaCervello({ cervello: '/dati/cervello' }), '/dati/cervello')
  assert.ok(cartellaCervello({}).endsWith('/.claude/cervello') || process.env.AUTOSTRADA_CERVELLO !== undefined)
  assert.ok(cartellaCervello(undefined).length > 0)
})

test('dal plugin all ufficio: le scrivanie appaiono, e un file non può parlare per la principale né per un altra fonte', async () => {
  const brain = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-'))
  const stop = []
  try {
    const { api, hook, sottoscrizioni } = apiFinta({ pluginConfig: { cervello: brain } })
    registra(api)
    const subs = sottoscrizioni[0]
    subs.handle(ciclo('lifecycle', { phase: 'start' }, { ts: Date.now() }))
    subs.handle(ciclo('tool', { phase: 'start', name: 'exec', toolCallId: 'c1' }, { ts: Date.now() }))
    hook.get('subagent_spawned')({ childSessionKey: 'agent:rev:1', agentId: 'revisore', label: 'rivedi', runId: 'r2', mode: 'run' }, { requesterSessionKey: CHIAVE })

    // Righe che un file ostile potrebbe contenere.
    fs.appendFileSync(fileEventi(brain, 'openclaw'), `${JSON.stringify({ kind: 'tool', t: Date.now(), agent: 'main', id: 'x', label: 'finto' })}\n`)
    fs.appendFileSync(fileEventi(brain, 'openclaw'), `${JSON.stringify({ kind: 'spawn', t: Date.now(), agent: 'cw-aaaaaaaa', parent: 'main', type: 'x' })}\n`)
    fs.appendFileSync(fileEventi(brain, 'openclaw'), `${JSON.stringify({ kind: 'turn', t: Date.now(), agent: 'oc-bbbbbbbb' })}\n`)

    const office = createOffice()
    stop.push(followEventi(brain, 'openclaw', e => office.apply(e), 20))
    const limite = Date.now() + 4000
    while (office.snapshot().agents.length < 2 && Date.now() < limite) await new Promise(r => setTimeout(r, 20))
    const scrivanie = office.snapshot().agents
    const id = idScrivania(CHIAVE)
    const principale = scrivanie.find(a => a.id === id)
    assert.ok(principale, 'la sessione ha la sua scrivania')
    assert.equal(principale.state, 'lavora')
    assert.equal(principale.monitor, 'exec')
    const figlia = scrivanie.find(a => a.id === idScrivania('agent:rev:1'))
    assert.equal(figlia?.parent, id)
    assert.equal(figlia?.type, 'revisore')
    assert.deepEqual(scrivanie.map(a => a.id).sort(), ['main', id, idScrivania('agent:rev:1')].sort(), 'niente scrivanie spacciate per altre')
    assert.equal(scrivanie.find(a => a.id === 'main')?.monitor, '', 'la principale non ha ricevuto lo strumento finto')
  } finally {
    for (const s of stop) s()
    fs.rmSync(brain, { recursive: true, force: true })
  }
})

const aspetta = async (condizione, ms = 4000) => {
  const limite = Date.now() + ms
  while (!condizione() && Date.now() < limite) await new Promise(r => setTimeout(r, 15))
  return condizione()
}
const cartella = () => fs.mkdtempSync(path.join(os.tmpdir(), 'claw-'))
const riga = (agent, extra = {}) => ({ kind: 'turn', t: Date.now(), agent, ...extra })

test('lo scrittore rifiuta una FIFO o un collegamento al posto del file (non si blocca) e non lascia file temporanei', { skip: SOLO_POSIX }, () => {
  const brain = cartella()
  try {
    fs.mkdirSync(path.join(brain, '.eventi'))
    const file = fileEventi(brain, 'openclaw')
    execFileSync('mkfifo', [file])
    assert.throws(() => scriviEvento(brain, 'openclaw', riga('cw-1')), /ENXIO|non è un file normale/)
    fs.rmSync(file)
    fs.writeFileSync(path.join(brain, 'altro.txt'), 'x')
    fs.symlinkSync(path.join(brain, 'altro.txt'), file)
    assert.throws(() => scriviEvento(brain, 'openclaw', riga('cw-1')), /ELOOP/)
    assert.equal(fs.readFileSync(path.join(brain, 'altro.txt'), 'utf8'), 'x')
  } finally {
    fs.rmSync(brain, { recursive: true, force: true })
  }
})

test('lo scrittore tiene il file sotto il megabyte, ruota senza lasciare temporanei e conserva le ultime righe', () => {
  const brain = cartella()
  try {
    const grande = 'x'.repeat(2000)
    for (let i = 0; i < 700; i++) scriviEvento(brain, 'openclaw', riga('cw-1', { id: i, label: grande }))
    const file = fileEventi(brain, 'openclaw')
    assert.ok(fs.statSync(file).size <= 1_100_000)
    const righe = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(r => JSON.parse(r))
    assert.equal(righe.at(-1).id, 699, 'l ultima riga c è')
    assert.deepEqual(fs.readdirSync(path.join(brain, '.eventi')), ['openclaw.jsonl'])
  } finally {
    fs.rmSync(brain, { recursive: true, force: true })
  }
})

test('più processi che scrivono insieme: nessuna riga a metà, nessuna persa (sotto il tetto)', async () => {
  const brain = cartella()
  try {
    const url = new URL('../mod/hooks/eventi.ts', import.meta.url).href
    const codice = `import { scriviEvento } from ${JSON.stringify(url)}
for (let i = 0; i < 200; i++) scriviEvento(${JSON.stringify(brain)}, 'openclaw', { kind: 'turn', t: Date.now(), agent: 'cw-' + process.argv[1], i, pad: 'y'.repeat(300) })`
    await Promise.all(
      ['a', 'b', 'c', 'd'].map(
        nome =>
          new Promise((resolve, reject) =>
            execFile(process.execPath, ['--input-type=module', '-e', codice, nome], err => (err ? reject(err) : resolve())),
          ),
      ),
    )
    const righe = fs.readFileSync(fileEventi(brain, 'openclaw'), 'utf8').split('\n').filter(Boolean).map(r => JSON.parse(r))
    assert.equal(righe.length, 800)
    for (const nome of ['a', 'b', 'c', 'd']) assert.equal(righe.filter(r => r.agent === `cw-${nome}`).length, 200)
  } finally {
    fs.rmSync(brain, { recursive: true, force: true })
  }
})

test('il lettore: salta righe enormi e JSON ostile, non si blocca su una FIFO, ignora gli id senza prefisso', { skip: SOLO_POSIX }, async () => {
  const brain = cartella()
  const stop = []
  try {
    fs.mkdirSync(path.join(brain, '.eventi'))
    const file = fileEventi(brain, 'openclaw')
    const visti = []
    stop.push(followEventi(brain, 'openclaw', e => visti.push(e), 15))
    await new Promise(r => setTimeout(r, 60))
    const ostili = ['null', '5', '[]', '"cw-x"', '{"__proto__":{"agent":"cw-p"}}', '{"kind":"turn","agent":["cw-1"]}', '{"kind":"turn","agent":"cw-1","parent":7}', '{"kind":"turn","agent":"cw-1","parent":"main"}', '{"agent":"cw-2"', JSON.stringify({ ...riga('cw-big'), x: 'z'.repeat(100_000) })]
    fs.appendFileSync(file, `${ostili.join('\n')}\n${JSON.stringify(riga('cw-ok'))}\n`)
    assert.ok(await aspetta(() => visti.some(e => e.agent === 'cw-ok')))
    assert.deepEqual(visti.map(e => e.agent), ['cw-ok'], 'passa solo ciò che ha il prefisso e un genitore valido')

    // Una riga di oltre un megabyte non ferma il lettore.
    fs.appendFileSync(file, 'q'.repeat(1_200_000))
    fs.appendFileSync(file, `\n${JSON.stringify(riga('cw-dopo'))}\n`)
    assert.ok(await aspetta(() => visti.some(e => e.agent === 'cw-dopo')), 'dopo una riga enorme si riprende')

    // Il file diventa una FIFO: il lettore non si blocca e, tornato un file, riprende.
    fs.rmSync(file)
    execFileSync('mkfifo', [file])
    await new Promise(r => setTimeout(r, 100))
    fs.rmSync(file)
    fs.writeFileSync(file, `${JSON.stringify(riga('cw-rinato'))}\n`)
    assert.ok(await aspetta(() => visti.some(e => e.agent === 'cw-rinato')))
  } finally {
    for (const s of stop) s()
    fs.rmSync(brain, { recursive: true, force: true })
  }
})

// Su Windows scrittore e lettore stanno nello stesso processo: l'attesa sincrona della rinomina blocca il lettore, che non può chiudere il file.
test('il lettore: dopo la rotazione del file non perde le righe nuove né ripete le vecchie', { skip: process.platform === 'win32' && 'scrittore e lettore nello stesso processo' }, async () => {
  const brain = cartella()
  const stop = []
  try {
    const visti = []
    for (let i = 0; i < 5; i++) scriviEvento(brain, 'openclaw', riga('cw-r', { i }))
    stop.push(followEventi(brain, 'openclaw', e => visti.push(e.i), 15))
    assert.ok(await aspetta(() => visti.length === 5))
    const grande = 'x'.repeat(2000)
    // Si scrive tanto da ruotare più volte, un po' alla volta, come un agente vero.
    for (let i = 5; i < 1500; i++) {
      scriviEvento(brain, 'openclaw', riga('cw-r', { i, label: grande }))
      if (i % 50 === 0) await new Promise(r => setTimeout(r, 20))
    }
    assert.ok(await aspetta(() => visti.at(-1) === 1499))
    assert.equal(new Set(visti).size, visti.length, 'nessuna riga ripetuta')
    for (let k = 1; k < visti.length; k++) assert.equal(visti[k], visti[k - 1] + 1, 'in ordine e senza buchi')
  } finally {
    for (const s of stop) s()
    fs.rmSync(brain, { recursive: true, force: true })
  }
})

test('un titolo enorme si accorcia e si redige senza costare tempo', () => {
  const t = nuovo()
  const inizio = Date.now()
  const [nato] = t.subagentNato({ childSessionKey: 'k', agentId: 'x', label: `${SEGRETO} ${'a '.repeat(3_000_000)}` }, {})
  assert.ok(Date.now() - inizio < 500)
  assert.ok(nato.label.length <= 80 && !nato.label.includes('abcdefghijkl'))
})
