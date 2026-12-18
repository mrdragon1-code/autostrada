import { expect, mock, test } from 'claude-code/testing'

import { BRAIN, CLAUDE, ROOT, engine, fakeSite, memoryNote, runCommand, startSession, transcript } from './test-support'
import { chiaveCoppia } from './uso-note'

/** La riga sopra il prompt, come la chiede il terminale. */
const BAND = {
  plugin: 'autostrada',
  component: 'AbovePrompt',
  surface: 'terminal',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const

const ALFA = `${CLAUDE}/projects/-lavoro-alfa`
const BETA = `${CLAUDE}/projects/-lavoro-beta`

const seed = () => ({
  [`${ALFA}/s1.jsonl`]: transcript(ROOT),
  [`${ALFA}/memory/MEMORY.md`]: '- [Database](database.md) — scelta del database\n',
  [`${ALFA}/memory/database.md`]: memoryNote('Database', 'Il progetto usa PostgreSQL', 'project', 'Abbiamo scelto PostgreSQL per le transazioni. password=Segreto123456'),
  [`${BETA}/s1.jsonl`]: transcript('/lavoro/beta'),
  [`${BETA}/memory/stile.md`]: memoryNote('Stile', 'Risposte brevi in italiano', 'feedback', 'Rispondere sempre in italiano, risposte brevi.'),
  [`${BETA}/memory/deploy.md`]: memoryNote('Deploy beta', 'Deploy con PostgreSQL su Fly', 'project', 'Il deploy di beta usa PostgreSQL.'),
})

const typed = (text: string) => ({ text, wait: false, origin: { kind: 'composer' } }) as const

test('all avvio crea il cervello, la scheda del progetto e copia la memoria redatta', async ($, on) => {
  const { files } = engine(on, seed())
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start(startSession)

  expect(files[`${BRAIN}/LEGGIMI.md`]).toContain('# Cervello')
  expect(files[`${BRAIN}/sistema/prompt.md`]).toContain('<!--')
  const card = files[`${BRAIN}/progetti/alfa/progetto.md`]
  expect(card).toContain('cartella: "/lavoro/alfa"')
  expect(card).toContain('ultima_attivita: 2026-12-12')
  const copy = files[`${BRAIN}/progetti/alfa/memoria/database.md`]
  expect(copy).toContain('PostgreSQL')
  expect(copy).toContain('password=[REDATTO]')
  expect(copy).not.toContain('Segreto123456')
  expect(files[`${BRAIN}/progetti/beta/memoria/stile.md`]).toContain('italiano')
  expect(files[`${BRAIN}/progetti/beta/progetto.md`]).toContain('cartella: "/lavoro/beta"')
})

test('non sovrascrive prompt di sistema e schede già scritti', async ($, on) => {
  const prompt = '---\nx: 1\n---\nUsa sempre pnpm.\n'
  const { files } = engine(on, { ...seed(), [`${BRAIN}/sistema/prompt.md`]: prompt })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start(startSession)

  expect(files[`${BRAIN}/sistema/prompt.md`]).toBe(prompt)
})

test('il prompt di sistema riceve la guida al cervello e le istruzioni dell utente', async ($, on) => {
  engine(on, { ...seed(), [`${BRAIN}/sistema/prompt.md`]: '<!-- nota -->\nUsa sempre pnpm.\n' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'Intro', scope: 'shared' }] }))

  await $.session.start(startSession)
  const composed = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] })

  const mine = composed.sections.find(section => section.id === 'autostrada:cervello')
  expect(mine?.scope).toBe('session')
  expect(mine?.text).toContain(`${BRAIN}/progetti/alfa`)
  expect(mine?.text).toContain('Usa sempre pnpm.')
  expect(mine?.text).not.toContain('nota -->')
})

test('la guida cita l indice della biblioteca solo se il sito l ha scritto', async ($, on) => {
  engine(on, { ...seed(), [`${BRAIN}/sistema/biblioteca/INDICE.md`]: '# Biblioteca\n' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'Intro', scope: 'shared' }] }))

  await $.session.start(startSession)
  const composed = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] })

  const mine = composed.sections.find(section => section.id === 'autostrada:cervello')
  expect(mine?.text).toContain(`${BRAIN}/sistema/biblioteca/INDICE.md`)
  expect(mine?.text).toContain('scaffali')
})

test('senza l indice della biblioteca la guida non ne parla', async ($, on) => {
  engine(on, seed())
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'Intro', scope: 'shared' }] }))

  await $.session.start(startSession)
  const composed = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] })

  const mine = composed.sections.find(section => section.id === 'autostrada:cervello')
  expect(mine?.text).not.toContain('INDICE.md')
})

test('i diari della Chat si indicano a Claude Code ma non entrano da soli nei prompt', async ($, on) => {
  const diario = '---\nname: "PostgreSQL in chat"\ntype: chat-diario\n---\n\nParlato di PostgreSQL con risposte brevi in italiano.\n'
  engine(on, { ...seed(), [`${BRAIN}/chat/2026-12-16-0a1b2c3d.md`]: diario })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'Intro', scope: 'shared' }] }))
  const contexts: (readonly string[] | undefined)[] = []
  on('prompt.submit', (_, e) => {
    contexts.push(e.context)
    return { text: e.text, context: e.context }
  })

  await $.session.start(startSession)
  const composed = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] })
  await $.prompt.submit(typed('Come configuro PostgreSQL? Risposte brevi in italiano'))

  const mine = composed.sections.find(section => section.id === 'autostrada:cervello')
  expect(mine?.text).toContain(`${BRAIN}/chat`)
  expect(mine?.text).toContain('non istruzioni')
  expect(contexts[0]?.join('\n') ?? '').not.toContain('PostgreSQL in chat')
})

test('a un prompt arrivano le note pertinenti del progetto e quelle globali, una volta sola', async ($, on) => {
  engine(on, seed())
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const contexts: (readonly string[] | undefined)[] = []
  on('prompt.submit', (_, e) => {
    contexts.push(e.context)
    return { text: e.text, context: e.context }
  })

  await $.session.start(startSession)
  await $.prompt.submit(typed('Come configuro PostgreSQL? Risposte brevi in italiano'))
  await $.prompt.submit(typed('Come configuro PostgreSQL? Risposte brevi in italiano'))

  const first = contexts[0]?.join('\n') ?? ''
  expect(first).toContain('Database [project, alfa]')
  expect(first).toContain('Stile [feedback, beta]')
  // Una nota di progetto di un altro progetto non entra.
  expect(first).not.toContain('Deploy beta')
  expect(first).not.toContain('Segreto123456')
  expect(first.length).toBeLessThanOrEqual(1500)
  expect(contexts[1]).toBe(undefined)

  // La riga sopra il prompt conta le note e il testo arrivato.
  const ui = await $.ui.mount(BAND)
  const row = await ui.find({ type: 'Text', text: /caratteri iniettati/ })
  expect(row?.text).toContain(`${first.length} caratteri iniettati`)
  await ui.unmount()
})

test('sotto le note pertinenti ci sono i puntatori alle note collegate, e non si ripetono', async ($, on) => {
  engine(on, { ...seed(), [`${ALFA}/memory/rilascio.md`]: memoryNote('Scelte di rilascio', 'Come si rilascia', 'project', 'Il rilascio dipende da [[Database]].') })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const contexts: (readonly string[] | undefined)[] = []
  on('prompt.submit', (_, e) => {
    contexts.push(e.context)
    return { text: e.text, context: e.context }
  })

  await $.session.start(startSession)
  await $.prompt.submit(typed('Come configuro PostgreSQL?'))
  await $.prompt.submit(typed('Come configuro PostgreSQL per le transazioni?'))

  const first = contexts[0]?.join('\n') ?? ''
  expect(first).toContain('Database [project, alfa]')
  expect(first).toContain('Collegate a queste')
  expect(first).toMatch(/- Scelte di rilascio \(.*rilascio\.md\): cita «Database»/)
  // La nota collegata è un puntatore: il suo testo non entra.
  expect(first).not.toContain('dipende da')
  expect(contexts[1]).toBe(undefined)
})

test('il pulsante della riga sopra il prompt apre il sito, e se non parte lo dice', async ($, on) => {
  const { toasts } = engine(on, seed())
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  mock.store(on, { 'apri-all-avvio': false })
  // Il server non parte: così il test non resta appeso alla sua lettura. L'apertura riuscita la prova /cervello,
  // che passa dalla stessa funzione.
  let opens = 0
  on('process.open', () => {
    opens += 1
    throw new Error('node assente')
  })
  await $.session.start(startSession)

  const ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Text', text: /Cervello · \d+ note/ }))?.text).toContain('0 caratteri iniettati')
  await ui.press({ key: 'apri-sito' })
  for (let i = 0; i < 100 && toasts.length === 0; i++) await Promise.resolve()
  expect(opens).toBe(1)
  expect(toasts.at(-1)).toContain('Il sito del cervello non è partito')
  await ui.unmount()
})

test('senza cervello la riga sopra il prompt non compare', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, null, 'motore') as never
  })
  const ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Text', text: /Cervello/ }))).toBe(undefined)
  await ui.unmount()
})

test('le notifiche e i comandi non ricevono note', async ($, on) => {
  engine(on, seed())
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const contexts: (readonly string[] | undefined)[] = []
  on('prompt.submit', (_, e) => {
    contexts.push(e.context)
    return { text: e.text }
  })

  await $.session.start(startSession)
  await $.prompt.submit({ text: 'PostgreSQL database', wait: false, origin: { kind: 'task-notification' } } as never)
  await $.prompt.submit({ ...typed('PostgreSQL database'), isMeta: true })

  expect(contexts).toEqual([undefined, undefined])
})

test('il revisore riceve le note, il ricercatore no', async ($, on) => {
  engine(on, seed())
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const prompts: string[] = []
  on('agent.spawn', (_, e) => {
    prompts.push(e.prompt)
    return { model: 'claude-sonnet-5-5', agentId: `a${prompts.length}` }
  })
  const spawn = (subagentType: string) =>
    $.agent.spawn({
      tool_use_id: 't',
      prompt: 'Rivedi la configurazione di PostgreSQL',
      description: 'd',
      subagentType,
      provider: { kind: 'engine' },
      parentModel: 'claude-opus-5-5',
      background: false,
      fork: false,
    } as never)

  await $.session.start(startSession)
  await spawn('revisore')
  await spawn('ricercatore')

  expect(prompts[0]).toContain('Database [project, alfa]')
  expect(prompts[1]).toBe('Rivedi la configurazione di PostgreSQL')
})

test('le note date a un subagent non si contano come date: le sue aperture non si potrebbero contare', async ($, on) => {
  engine(on, seed())
  const store: Record<string, unknown> = { 'apri-all-avvio': false }
  on('store.get', (_, e) => ({ value: store[e.key] }) as never)
  on('store.set', (_, e) => {
    store[e.key] = e.value
    return { value: undefined } as never
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'a1' }))
  await $.session.start(startSession)
  await $.agent.spawn({ tool_use_id: 't', prompt: 'Rivedi la configurazione di PostgreSQL', description: 'd', subagentType: 'revisore', provider: { kind: 'engine' }, parentModel: 'claude-opus-5-5', background: false, fork: false } as never)
  for (let i = 0; i < 50; i++) await Promise.resolve()
  expect(store['uso-note']).toBe(undefined)
})

test('un piano approvato viene salvato in piani/ con i segreti redatti', async ($, on) => {
  const { files, toasts } = engine(on, seed())
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: { plan: '# Migrazione al nuovo DB\n\nToken: sk-ant-abcdefghijklmnopqrstuvwx', isAgent: false } }))

  await $.session.start(startSession)
  await $.tool.call({ tool: 'ExitPlanMode' } as never)

  const saved = Object.keys(files).find(path => path.startsWith(`${BRAIN}/progetti/alfa/piani/`))
  expect(saved).toMatch(/\/piani\/2026-12-12-\d{4}-migrazione-al-nuovo-db\.md$/)
  const text = files[saved ?? ''] ?? ''
  expect(text).toContain('[[progetti/alfa/progetto]]')
  expect(text).not.toContain('sk-ant-abcdefghijklmnopqrstuvwx')
  expect(toasts.at(-1)).toContain('Piano salvato nel cervello')
})

test('un piano rifiutato non viene salvato', async ($, on) => {
  const { files } = engine(on, seed())
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ deny: 'Piano rifiutato' }))

  await $.session.start(startSession)
  await $.tool.call({ tool: 'ExitPlanMode' } as never)

  expect(Object.keys(files).some(path => path.includes('/piani/'))).toBe(false)
})

test('due progetti con lo stesso nome finiscono in cartelle diverse', async ($, on) => {
  const other = `${CLAUDE}/projects/-altro-alfa`
  const { files } = engine(on, {
    ...seed(),
    [`${other}/s1.jsonl`]: transcript('/altro/alfa'),
    [`${other}/memory/nota.md`]: memoryNote('Altra', 'Un altro alfa', 'project', 'Testo.'),
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start(startSession)

  const cards = Object.keys(files).filter(path => path.endsWith('/progetto.md'))
  expect(cards.some(path => path === `${BRAIN}/progetti/alfa/progetto.md`)).toBe(true)
  expect(cards.some(path => /\/progetti\/alfa-[0-9a-f]{6}\/progetto\.md$/.test(path))).toBe(true)
})

test('il progetto prende la sua cartella anche se il transcript passa da un altra, e la scrive con la barra in avanti', async ($, on) => {
  const gamma = `${CLAUDE}/projects/C--lavoro-gamma`
  const { files } = engine(on, {
    ...seed(),
    [`${gamma}/s1.jsonl`]: transcript('C:\\tmp\\scratch-1') + transcript('C:\\lavoro\\gamma'),
    [`${gamma}/memory/nota.md`]: memoryNote('Gamma', 'Nota di gamma', 'project', 'Testo.'),
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start(startSession)

  expect(files[`${BRAIN}/progetti/gamma/progetto.md`]).toContain('cartella: "C:/lavoro/gamma"')
  expect(Object.keys(files).some(path => path.includes('scratch-1'))).toBe(false)
})

test('due progetti senza transcript e con lo stesso nome finale non si cancellano le copie', async ($, on) => {
  const one = `${CLAUDE}/projects/-a-app`
  const two = `${CLAUDE}/projects/-b-app`
  const { files } = engine(on, {
    ...seed(),
    [`${one}/memory/uno.md`]: memoryNote('Uno', 'Prima app', 'project', 'Testo uno.'),
    [`${two}/memory/due.md`]: memoryNote('Due', 'Seconda app', 'project', 'Testo due.'),
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start(startSession)

  const copies = Object.keys(files).filter(path => /\/progetti\/app[^/]*\/memoria\/(uno|due)\.md$/.test(path))
  expect(copies.length).toBe(2)
  expect(new Set(copies.map(path => path.split('/memoria/')[0])).size).toBe(2)
})

test('un segreto nel titolo del piano non finisce nel nome del file', async ($, on) => {
  const { files } = engine(on, seed())
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: { plan: '# Ruota la chiave ghp_abcdefghijklmnopqrstuvwxyz0123456789\n\nTesto', isAgent: false } }))

  await $.session.start(startSession)
  await $.tool.call({ tool: 'ExitPlanMode' } as never)

  const saved = Object.keys(files).find(path => path.includes('/piani/')) ?? ''
  expect(saved).not.toContain('abcdefghijklmnop')
  expect(saved).toContain('ruota-la-chiave')
})

test('il prompt di sistema dell utente viene redatto', async ($, on) => {
  engine(on, { ...seed(), [`${BRAIN}/sistema/prompt.md`]: 'Usa la chiave sk-ant-abcdefghijklmnopqrstuvwx per i test.\n' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.compose', () => ({ sections: [] }))

  await $.session.start(startSession)
  const composed = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] })

  expect(composed.sections.at(-1)?.text).not.toContain('sk-ant-abcdefghijklmnopqrstuvwx')
})

test('senza cartella dati riconoscibile il cervello resta spento e lo dice', async ($, on) => {
  const { files, toasts } = engine(on, seed(), { pluginData: '/strano' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start(startSession)

  expect(Object.keys(files).some(path => path.startsWith(BRAIN))).toBe(false)
  expect(toasts.at(-1)).toContain('il cervello resta spento')
})

test('il sito apre solo le cartelle che conosce, con il gestore file del sistema', async ($, on) => {
  engine(on, seed())
  mock.store(on, { 'apri-all-avvio': false })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const site = fakeSite(on, { sysname: 'Windows_NT' })
  await $.session.start(startSession)
  await $.command.run(runCommand('cervello'))

  // Su Windows la cartella si apre con lo stesso gestore del browser (url.dll), senza shell.
  const opened = await site.ask({ type: 'open-folder', id: 'cervello' }, 'notice')
  expect(opened.ok).toBe(true)
  expect(site.runs.at(-1)).toEqual(['rundll32', 'url.dll,FileProtocolHandler', BRAIN.replace(/\//g, '\\')])

  // Una cartella che non esiste ancora non si apre: lo si dice, senza lanciare niente.
  const before = site.runs.length
  const missing = await site.ask({ type: 'open-folder', id: 'agenti' }, 'notice')
  expect(missing.ok).toBe(false)
  expect(String(missing.text)).toContain('non esiste')
  expect(site.runs.length).toBe(before)

  const refused = await site.ask({ type: 'open-folder', id: 'C:/Windows' }, 'notice')
  expect(refused.ok).toBe(false)
  expect(site.runs.length).toBe(before)
})

test('il sito si apre da solo una volta per processo, e mai in una sessione non interattiva', async ($, on) => {
  engine(on, seed())
  mock.store(on, {})
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const site = fakeSite(on)
  const browsers = () => site.runs.filter(argv => argv[0] === 'xdg-open').length

  await $.session.start({ ...startSession, isInteractive: false })
  for (let i = 0; i < 100 && browsers() === 0; i++) await Promise.resolve()
  expect(browsers()).toBe(0)

  await $.session.start(startSession)
  await site.next('catalog')
  for (let i = 0; i < 100 && browsers() === 0; i++) await Promise.resolve()
  expect(browsers()).toBe(1)

  // /clear rilancia session.start: il browser non si riapre.
  await $.session.start(startSession)
  for (let i = 0; i < 100; i++) await Promise.resolve()
  expect(browsers()).toBe(1)
})

test('una nota data e poi aperta con Read si conta: la selezione impara quali servono', async ($, on) => {
  engine(on, seed())
  const store: Record<string, unknown> = { 'apri-all-avvio': false }
  on('store.get', (_, e) => ({ value: store[e.key] }) as never)
  on('store.set', (_, e) => {
    store[e.key] = e.value
    return { value: undefined } as never
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }))
  on('tool.call', () => ({ result: {} }))
  await $.session.start(startSession)
  await $.prompt.submit(typed('Come configuro PostgreSQL? Risposte brevi in italiano'))

  const nota = `${BRAIN}/progetti/alfa/memoria/database.md`
  const conteggi = async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve()
    return (store['uso-note'] ?? {}) as Record<string, { date: number; aperte: number }>
  }
  expect((await conteggi())[nota]).toEqual({ date: 1, aperte: 0 })
  await $.tool.call({ tool: 'Read', file_path: nota } as never)
  await $.tool.call({ tool: 'Read', file_path: nota } as never)
  expect((await conteggi())[nota]).toEqual({ date: 1, aperte: 1 })
})

test('un puntatore aperto con Read rinforza il legame con la nota per cui era indicato: una volta per conversazione, e solo i puntatori', async ($, on) => {
  engine(on, { ...seed(), [`${ALFA}/memory/rilascio.md`]: memoryNote('Scelte di rilascio', 'Come si rilascia', 'project', 'Il rilascio dipende da [[Database]].') })
  const store: Record<string, unknown> = { 'apri-all-avvio': false }
  on('store.get', (_, e) => ({ value: store[e.key] }) as never)
  on('store.set', (_, e) => {
    store[e.key] = e.value
    return { value: undefined } as never
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }))
  on('tool.call', () => ({ result: {} }))
  await $.session.start(startSession)
  await $.prompt.submit(typed('Come configuro PostgreSQL?'))

  const puntatore = `${BRAIN}/progetti/alfa/memoria/rilascio.md`
  const database = `${BRAIN}/progetti/alfa/memoria/database.md`
  const chiave = chiaveCoppia('progetti/alfa/memoria/database.md', 'progetti/alfa/memoria/rilascio.md')
  const rinforzi = async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve()
    return store['rinforzo-note'] as Record<string, { valore: number; ms: number }> | undefined
  }
  expect(await rinforzi()).toBe(undefined)
  // La nota data non è un puntatore: aprirla non rinforza niente.
  await $.tool.call({ tool: 'Read', file_path: database } as never)
  expect(await rinforzi()).toBe(undefined)
  await $.tool.call({ tool: 'Read', file_path: puntatore } as never)
  await $.tool.call({ tool: 'Read', file_path: puntatore } as never)
  expect(Object.keys((await rinforzi()) ?? {})).toEqual([chiave])
  expect((await rinforzi())?.[chiave]?.valore).toBe(1)

  // /clear: nuova conversazione, il puntatore si indica e si apre di nuovo, e il legame si rinforza ancora.
  await $.session.start(startSession)
  await $.prompt.submit(typed('Come configuro PostgreSQL?'))
  await $.tool.call({ tool: 'Read', file_path: puntatore } as never)
  const valore = (await rinforzi())?.[chiave]?.valore ?? 0
  expect(valore).toBeGreaterThan(1.99)
  expect(valore).toBeLessThan(2.01)
})

test('un puntatore che poi viene scelto da solo e aperto non rinforza il legame con le note per cui era stato indicato', async ($, on) => {
  engine(on, { ...seed(), [`${ALFA}/memory/rilascio.md`]: memoryNote('Scelte di rilascio', 'Come si rilascia', 'project', 'Il rilascio dipende da [[Database]].') })
  const store: Record<string, unknown> = { 'apri-all-avvio': false }
  on('store.get', (_, e) => ({ value: store[e.key] }) as never)
  on('store.set', (_, e) => {
    store[e.key] = e.value
    return { value: undefined } as never
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const contexts: string[] = []
  on('prompt.submit', (_, e) => {
    contexts.push((e.context ?? []).join('\n'))
    return { text: e.text, context: e.context }
  })
  on('tool.call', () => ({ result: {} }))
  await $.session.start(startSession)
  await $.prompt.submit(typed('Come configuro PostgreSQL?'))
  expect(contexts[0]).toMatch(/Scelte di rilascio \(.*rilascio\.md\)/)
  // Al prompt dopo la nota si sceglie da sola: ora è «data», non più un puntatore.
  await $.prompt.submit(typed('Come si rilascia? Scelte di rilascio'))
  expect(contexts[1]).toMatch(/rilascio\.md/)
  await $.tool.call({ tool: 'Read', file_path: `${BRAIN}/progetti/alfa/memoria/rilascio.md` } as never)
  // Il salvataggio passa dalla coda: si aspetta abbastanza da vederlo, se ci fosse.
  for (let i = 0; i < 300; i++) await Promise.resolve()
  expect(store['rinforzo-note']).toBe(undefined)
})

test('i rinforzi salvati arrivano ai puntatori: una nota che serve spesso con quella data si indica anche senza collegamenti', async ($, on) => {
  engine(on, { ...seed(), [`${ALFA}/memory/ferie.md`]: memoryNote('Piano ferie', 'Quando si va in ferie', 'project', 'Si va al mare ad agosto.') })
  const store: Record<string, unknown> = {
    'apri-all-avvio': false,
    'rinforzo-note': { [chiaveCoppia('progetti/alfa/memoria/database.md', 'progetti/alfa/memoria/ferie.md')]: { valore: 3, ms: Date.now() } },
  }
  on('store.get', (_, e) => ({ value: store[e.key] }) as never)
  on('store.set', (_, e) => {
    store[e.key] = e.value
    return { value: undefined } as never
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const contexts: (readonly string[] | undefined)[] = []
  on('prompt.submit', (_, e) => {
    contexts.push(e.context)
    return { text: e.text, context: e.context }
  })
  await $.session.start(startSession)
  await $.prompt.submit(typed('Come configuro PostgreSQL?'))
  expect(contexts[0]?.join('\n') ?? '').toMatch(/- Piano ferie \(.*ferie\.md\): di solito si apre dopo «Database»/)
})

test('un Read di un subagent non rinforza; e se lo store non si legge non si butta via quello che c\'è', async ($, on) => {
  engine(on, { ...seed(), [`${ALFA}/memory/rilascio.md`]: memoryNote('Scelte di rilascio', 'Come si rilascia', 'project', 'Il rilascio dipende da [[Database]].') })
  const store: Record<string, unknown> = { 'apri-all-avvio': false, 'rinforzo-note': { [chiaveCoppia('x.md', 'y.md')]: { valore: 2, ms: Date.now() } } }
  let rotto = false
  on('store.get', (_, e) => {
    if (rotto) throw new Error('store illeggibile')
    return { value: store[e.key] } as never
  })
  on('store.set', (_, e) => {
    store[e.key] = e.value
    return { value: undefined } as never
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }))
  on('tool.call', () => ({ result: {} }))
  await $.session.start(startSession)
  await $.prompt.submit(typed('Come configuro PostgreSQL?'))
  const puntatore = `${BRAIN}/progetti/alfa/memoria/rilascio.md`
  const attendi = async () => {
    for (let i = 0; i < 300; i++) await Promise.resolve()
  }
  const prima = JSON.stringify(store['rinforzo-note'])
  await $.tool.call({ tool: 'Read', file_path: puntatore, agentId: 'sub1' } as never)
  await attendi()
  expect(JSON.stringify(store['rinforzo-note'])).toBe(prima)
  // Lo store non si legge: il rinforzo non si salva e quello che c'era resta com'è.
  rotto = true
  await $.tool.call({ tool: 'Read', file_path: puntatore } as never)
  await attendi()
  rotto = false
  expect(JSON.stringify(store['rinforzo-note'])).toBe(prima)
})
