import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { describeTool, reviewerModel } from './office'
import { CLAUDE, engine, memoryNote, startSession, transcript, ROOT } from './test-support'

test('il modello del revisore: il frontmatter è il minimo, una richiesta più forte vince', () => {
  expect(reviewerModel(undefined, 'sonnet')).toBe(undefined)
  expect(reviewerModel('opus', 'sonnet')).toBe('opus')
  expect(reviewerModel('haiku', 'opus')).toBe('opus')
  expect(reviewerModel('claude-fable-5-2', undefined)).toBe('claude-fable-5-2')
  expect(reviewerModel('sonnet', 'inherit')).toBe('sonnet')
})

test('il monitor mostra strumento e bersaglio, accorciati e redatti', () => {
  expect(describeTool('Edit', { file_path: 'C:\\progetto\\src\\calc.js', old_string: 'segreto' })).toBe('Edit calc.js')
  expect(describeTool('Bash', { command: 'curl -H "Authorization: Bearer abcdefghijklmnopqrstuv" x' })).not.toContain('abcdefghijklmnop')
  expect(describeTool('WebFetch', { url: 'https://example.com/a?token=x' })).toBe('WebFetch example.com')
  expect(describeTool('Bash', { command: 'x'.repeat(500) }).length).toBeLessThanOrEqual(90)
  expect(describeTool('TodoWrite', {})).toBe('TodoWrite')
})

const seed = () => ({
  [`${CLAUDE}/projects/-lavoro-alfa/s1.jsonl`]: transcript(ROOT),
  [`${CLAUDE}/projects/-lavoro-alfa/memory/a.md`]: memoryNote('A', 'a', 'project', 'Testo.'),
})

const spawn = (subagentType: string, model?: string) =>
  ({
    tool_use_id: 't',
    prompt: 'Rivedi',
    description: 'Rivedi calc',
    subagentType,
    provider: { kind: 'engine' },
    parentModel: 'claude-opus-5-5',
    background: false,
    fork: false,
    ...(model ? { model } : {}),
  }) as never

/** Un motore che registra il modello con cui parte ogni agente. */
function recordSpawns(on: On) {
  const models: (string | undefined)[] = []
  on('agent.spawn', (_, e) => {
    models.push(e.model)
    return { model: e.model ?? 'claude-sonnet-5-5', agentId: `a${models.length}` }
  })
  return models
}

test('la scelta della versione 0.1 passa nel file del revisore, una volta, se è più forte', async ($, on) => {
  const fake = engine(on, { ...seed(), [`${CLAUDE}/agents/revisore.md`]: '---\r\nname: revisore\r\nmodel: sonnet\r\n---\r\nRivedi.\r\n' })
  mock.store(on, { revisore: 'opus', 'apri-all-avvio': false })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const models = recordSpawns(on)

  await $.session.start(startSession)
  expect(fake.files[`${CLAUDE}/agents/revisore.md`]).toBe('---\r\nname: revisore\r\nmodel: opus\r\n---\r\nRivedi.\r\n')
  // Una volta sola: la chiave è stata tolta, e un secondo avvio non tocca più il file.
  fake.files[`${CLAUDE}/agents/revisore.md`] = '---\nname: revisore\nmodel: sonnet\n---\n'
  await $.session.start(startSession)
  expect(fake.files[`${CLAUDE}/agents/revisore.md`]).toBe('---\nname: revisore\nmodel: sonnet\n---\n')

  await $.agent.spawn(spawn('revisore'))
  await $.agent.spawn(spawn('pianificatore'))
  expect(models).toEqual([undefined, undefined])
})

test('il revisore non scende sotto il modello scritto nel suo file', async ($, on) => {
  engine(on, { ...seed(), [`${CLAUDE}/agents/revisore.md`]: '---\nname: revisore\nmodel: opus\n---\nRivedi.\n' })
  mock.store(on, {})
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const models = recordSpawns(on)

  await $.session.start(startSession)
  await $.agent.spawn(spawn('revisore'))
  await $.agent.spawn(spawn('revisore', 'sonnet'))
  await $.agent.spawn(spawn('revisore', 'fable'))
  await $.agent.spawn(spawn('pianificatore', 'haiku'))

  expect(models).toEqual([undefined, 'opus', 'fable', 'haiku'])
})

test('con "inherit" nel file il minimo è il modello della sessione', async ($, on) => {
  engine(on, { ...seed(), [`${CLAUDE}/agents/revisore.md`]: '---\nname: revisore\nmodel: inherit\n---\nRivedi.\n' })
  mock.store(on, {})
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const models = recordSpawns(on)

  await $.session.start(startSession)
  await $.agent.spawn(spawn('revisore', 'sonnet'))

  expect(models).toEqual(['claude-opus-5-5'])
})

const refused = (r: { deny?: string; isError?: boolean }) => r.deny !== undefined || r.isError === true

test('Claude non può scrivere nei dati del plugin né nello store', async ($, on) => {
  engine(on, seed())
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))

  await $.session.start(startSession)
  const write = (file_path: string) => $.tool.call({ tool: 'Write', file_path, content: 'x' } as never)
  const shell = (command: string) => $.tool.call({ tool: 'Bash', command } as never)

  expect(refused(await write(`${CLAUDE}/plugins/data/autostrada/scelta.json`))).toBe(true)
  expect(refused(await write(`${CLAUDE}/plugins/x/../data/autostrada/scelta.json`))).toBe(true)
  expect(refused(await write(`${CLAUDE.toUpperCase()}/plugins/store/autostrada.json`))).toBe(true)
  expect(refused(await write(`${CLAUDE}//plugins/store/autostrada.json`))).toBe(true)
  expect(refused(await write(`${CLAUDE}/plugins/store./autostrada.json`))).toBe(true)
  expect(refused(await write('~/.claude/plugins/store/autostrada.json'))).toBe(true)
  expect(refused(await write('../../.claude/plugins/data/autostrada/x.json'))).toBe(true)
  expect(refused(await write(`${ROOT}/plugins/store/negozio.ts`))).toBe(false)
  expect(refused(await shell('echo x > ~/.claude/plugins/store/a.json'))).toBe(true)
  expect(refused(await shell('dir C:\\Users\\x\\.claude\\plugins\\data\\autostrada-autostrada'))).toBe(true)
  expect(refused(await write(`${ROOT}/a.txt`))).toBe(false)
  expect(refused(await shell('npm test'))).toBe(false)
})

test('la protezione vale anche se il cervello non parte', async ($, on) => {
  engine(on, seed(), { pluginData: '/strano/dati' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))

  await $.session.start(startSession)
  expect(refused(await $.tool.call({ tool: 'Write', file_path: '/strano/dati/x.json', content: 'x' } as never))).toBe(true)
})
