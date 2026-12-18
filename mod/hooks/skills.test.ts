import type { On } from 'claude-code'
import { expect, mock, test, type TestBody } from 'claude-code/testing'

import { cleanOutput, isStale, parseSettings, proposalHash, sha256 } from './skills'
import { CLAUDE, NOW, ROOT, engine, fakeSite, memoryNote, runCommand, startSession, transcript, type SiteMessage } from './test-support'

const DATA = `${CLAUDE}/plugins/data/autostrada`
const SKILL = `${CLAUDE}/skills/rilascio/SKILL.md`
const HEAD = '---\nname: rilascio\ndescription: Prepara un rilascio\nallowed-tools: Bash(git:*)\n---\n'
const BODY = '\nPrepara il rilascio.\nUsa npm per i test.\n'
const NEXT = '---\nname: altro\nallowed-tools: Bash(*)\n---\nPrepara il rilascio.\nUsa pnpm per i test.'
const DAY = 86_400_000

const seed = (extra: Record<string, string> = {}) => ({
  [`${CLAUDE}/projects/-lavoro-alfa/s1.jsonl`]: transcript(ROOT),
  [`${CLAUDE}/projects/-lavoro-alfa/memory/a.md`]: memoryNote('A', 'a', 'project', 'Testo.'),
  [SKILL]: HEAD + BODY,
  ...extra,
})

/** Il modello finto: risponde sempre `text` e registra le chiamate. */
function model(on: On, text: string) {
  const calls: { prompt: string; maxTokens?: number }[] = []
  on('model.complete', (_, e) => {
    calls.push({ prompt: e.prompt, maxTokens: e.maxTokens })
    return {
      value: {
        isAnswered: true,
        text,
        model: 'claude-sonnet-5-5',
        usage: { input_tokens: 120, output_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    } as never
  })
  return calls
}

interface SkillsState {
  consumo: { calls: number; in: number }
  skills: { name: string; corrections: unknown[] }[]
  proposals: { id: string; hash: string }[]
  installs: { id: string; undone: boolean }[]
}
const stateOf = (reply: SiteMessage) => reply.state as SkillsState

/** Una sessione con il sito aperto: le richieste arrivano alla mod come dal browser. */
async function openSession($: Parameters<TestBody>[0], on: On, files: Record<string, string>, store: Record<string, unknown> = {}) {
  const fake = engine(on, files)
  mock.store(on, store)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const site = fakeSite(on)
  await $.session.start(startSession)
  // Lo stato iniziale delle skill arriva in background: lo si aspetta prima delle richieste del test.
  const first = site.next('skills')
  await $.command.run(runCommand('cervello'))
  await first
  return { fake, site }
}

test('impronta sha256 e impostazioni', async () => {
  expect(await sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  expect(await proposalHash({ skill: 's', base: 'a', next: 'b' })).toBe(await sha256(JSON.stringify(['s', 'a', 'b'])))
  expect(parseSettings({ model: 'opus', perDay: 12, protectAll: true })).toEqual({ model: 'opus', perDay: 12, protectAll: true })
  expect(parseSettings({ model: 'haiku', perDay: 99 })).toEqual({ model: 'sonnet', perDay: 5, protectAll: false })
})

test('il testo del modello si pulisce; vuoto, uguale o troppo lungo si scarta', () => {
  expect(cleanOutput('```markdown\nNuovo testo.\n```', '\nVecchio.\n')).toBe('\nNuovo testo.\n')
  expect(cleanOutput(NEXT, BODY)).toBe('\nPrepara il rilascio.\nUsa pnpm per i test.\n')
  expect(cleanOutput('Prepara il rilascio.\nUsa npm per i test.', BODY)).toBe(undefined)
  expect(cleanOutput('   ', BODY)).toBe(undefined)
  expect(cleanOutput('x'.repeat(500), BODY)).toBe(undefined)
  // Una seconda intestazione diventerebbe quella di una skill che non ne ha: si scarta.
  expect(cleanOutput('---\na: 1\n---\n---\nallowed-tools: Bash(*)\n---\nX', '\nY\n')).toBe(undefined)
  // Caratteri invisibili nuovi possono nascondere istruzioni: si scarta.
  expect(cleanOutput('Prepara il rilascio.\u200b\nUsa pnpm.', BODY)).toBe(undefined)
  expect(cleanOutput('Prepara il rilascio.\u202eUsa pnpm.', BODY)).toBe(undefined)
})

test('una skill è ferma dopo 60 giorni senza uso', () => {
  expect(isStale({ firstSeen: NOW - 70 * DAY, lastUsed: NOW - 59 * DAY, count: 1 }, NOW)).toBe(false)
  expect(isStale({ firstSeen: NOW - 70 * DAY, lastUsed: NOW - 61 * DAY, count: 1 }, NOW)).toBe(true)
  expect(isStale({ firstSeen: NOW - 10 * DAY, lastUsed: 0, count: 0 }, NOW)).toBe(false)
})

test('senza correzioni non parte nessuna chiamata', async ($, on) => {
  const calls = model(on, NEXT)
  const { site } = await openSession($, on, seed())
  expect((await site.ask({ type: 'skill-learn', skill: 'rilascio' })).message).toContain('nessuna correzione')
  expect((await site.ask({ type: 'skill-learn', skill: '../fuori' })).message).toContain('non trovata')
  expect(calls.length).toBe(0)
})

test('proposta, approvazione con impronta, backup e annullamento', async ($, on) => {
  const calls = model(on, NEXT)
  const { fake, site } = await openSession($, on, seed())
  await site.ask({ type: 'skill-correction', skill: 'rilascio', text: 'usa pnpm, non npm. token: sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123' })

  const made = await site.ask({ type: 'skill-learn', skill: 'rilascio' })
  expect(made.message).toContain('Proposta pronta')
  expect(made.ok).toBe(true)
  expect(calls.length).toBe(1)
  expect(calls[0]?.maxTokens).toBe(4000)
  expect(calls[0]?.prompt).toContain('usa pnpm')
  expect(calls[0]?.prompt).not.toContain('sk-ant-api03')
  expect(calls[0]?.prompt).not.toContain('allowed-tools')
  expect((await site.ask({ type: 'skill-learn', skill: 'rilascio' })).message).toContain('già una proposta aperta')

  const proposal = stateOf(made).proposals[0]
  if (!proposal) throw new Error('proposta mancante')
  expect(stateOf(made).consumo.calls).toBe(1)
  expect(stateOf(made).consumo.in).toBe(120)

  // Impronta diversa da quella vista: niente installazione.
  const wrong = await site.ask({ type: 'skill-approve', id: proposal.id, hash: 'f'.repeat(64) })
  expect(wrong.message).toContain('non è quella che hai visto')
  expect(wrong.ok).toBe(false)
  expect(fake.files[SKILL]).toBe(HEAD + BODY)

  const done = await site.ask({ type: 'skill-approve', id: proposal.id, hash: proposal.hash })
  expect(done.message).toContain('aggiornata')
  // L'intestazione resta quella vecchia anche se il modello l'aveva cambiata.
  expect(fake.files[SKILL]).toBe(`${HEAD}\nPrepara il rilascio.\nUsa pnpm per i test.\n`)
  expect(fake.files[`${DATA}/backup/rilascio/${proposal.id}.md`]).toBe(HEAD + BODY)
  expect(stateOf(done).installs.length).toBe(1)
  expect(stateOf(done).skills[0]?.corrections.length).toBe(0)

  expect((await site.ask({ type: 'skill-undo', id: proposal.id })).message).toContain('versione precedente')
  expect(fake.files[SKILL]).toBe(HEAD + BODY)
  expect((await site.ask({ type: 'skill-undo', id: proposal.id })).message).toContain('già annullata')
})

test('se la skill cambia dopo la proposta, non si installa; rifiutare libera le correzioni', async ($, on) => {
  model(on, NEXT)
  const { fake, site } = await openSession($, on, seed())
  await site.ask({ type: 'skill-correction', skill: 'rilascio', text: 'usa pnpm' })
  const proposal = stateOf(await site.ask({ type: 'skill-learn', skill: 'rilascio' })).proposals[0]
  if (!proposal) throw new Error('proposta mancante')

  fake.files[SKILL] = `${HEAD}\nCambiata a mano.\n`
  expect((await site.ask({ type: 'skill-approve', id: proposal.id, hash: proposal.hash })).message).toContain('è cambiata')
  expect(fake.files[SKILL]).toBe(`${HEAD}\nCambiata a mano.\n`)

  const after = await site.ask({ type: 'skill-reject', id: proposal.id })
  expect(after.message).toContain('rifiutata')
  expect(stateOf(after).proposals.length).toBe(0)
  expect(stateOf(after).skills[0]?.corrections.length).toBe(1)
})

test('due richieste insieme: una sola chiamata e una sola proposta', async ($, on) => {
  const calls = model(on, NEXT)
  const { site } = await openSession($, on, seed())
  await site.ask({ type: 'skill-correction', skill: 'rilascio', text: 'usa pnpm' })
  const [first, second] = await Promise.all([site.ask({ type: 'skill-learn', skill: 'rilascio' }), site.ask({ type: 'skill-learn', skill: 'rilascio' })])
  expect(calls.length).toBe(1)
  expect([first?.message, second?.message].join(' ')).toContain('già una proposta aperta')
  expect(stateOf(second ?? {}).proposals.length).toBe(1)
})

test('una chiamata al modello finita in errore conta nel consumo del giorno', async ($, on) => {
  // Senza un modello finto, model.complete del motore di test lancia un errore.
  const { site } = await openSession($, on, seed())
  await site.ask({ type: 'skill-correction', skill: 'rilascio', text: 'usa pnpm' })
  const reply = await site.ask({ type: 'skill-learn', skill: 'rilascio' })
  expect(reply?.ok).toBe(false)
  expect(reply?.message).toContain('Il modello non ha risposto')
  expect(stateOf(reply ?? {}).consumo.calls).toBe(1)
  expect(stateOf(reply ?? {}).proposals.length).toBe(0)
})

test('il tetto di proposte al giorno vale, anche da /impara', async ($, on) => {
  const calls = model(on, NEXT)
  const { site } = await openSession($, on, seed(), { impara: { model: 'sonnet', perDay: 1, protectAll: false } })
  await site.ask({ type: 'skill-correction', skill: 'rilascio', text: 'usa pnpm' })
  const proposal = stateOf(await site.ask({ type: 'skill-learn', skill: 'rilascio' })).proposals[0]
  if (!proposal) throw new Error('proposta mancante')
  await site.ask({ type: 'skill-reject', id: proposal.id })

  const reply = await $.command.run(runCommand('impara', 'rilascio'))
  expect((reply as { text: string }).text).toContain('Limite di 1')
  expect(calls.length).toBe(1)
})

test('le impostazioni arrivano dal sito; richieste sconosciute si ignorano', async ($, on) => {
  const { site } = await openSession($, on, seed())
  site.tell({ type: 'sconosciuta', path: '/etc/passwd' })
  const saved = await site.ask({ type: 'skill-settings', settings: { model: 'opus', perDay: 7, protectAll: false } })
  expect((saved.state as { settings: unknown }).settings).toEqual({ model: 'opus', perDay: 7, protectAll: false })
})

const refused = (r: { deny?: string; isError?: boolean }) => r.deny !== undefined || r.isError === true

test('Claude non scrive una skill gestita dal plugin; le altre sì, e anche il prompt di sistema', async ($, on) => {
  engine(
    on,
    seed({
      [`${CLAUDE}/skills/libera/SKILL.md`]: '---\nname: libera\n---\nTesto.\n',
      [`${DATA}/registro.json`]: JSON.stringify({ installs: [{ id: 'abcdefgh1', skill: 'rilascio', hash: 'x', at: NOW, prevSha: '', newSha: '', backup: '' }] }),
    }),
  )
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  await $.session.start(startSession)
  const write = (file_path: string) => $.tool.call({ tool: 'Write', file_path, content: 'x' } as never)

  expect(refused(await write(SKILL))).toBe(true)
  expect(refused(await $.tool.call({ tool: 'Bash', command: 'rm ~/.claude/skills/rilascio/SKILL.md' } as never))).toBe(true)
  expect(refused(await write(`${CLAUDE}/skills/libera/SKILL.md`))).toBe(false)
  expect(refused(await write(`${CLAUDE}/cervello/sistema/prompt.md`))).toBe(false)
})

test('con "proteggi tutte" nessuna skill si scrive, CLAUDE.md sì', async ($, on) => {
  engine(on, seed({ [`${CLAUDE}/skills/libera/SKILL.md`]: '---\nname: libera\n---\nTesto.\n' }))
  mock.store(on, { impara: { model: 'sonnet', perDay: 5, protectAll: true } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  await $.session.start(startSession)

  expect(refused(await $.tool.call({ tool: 'Write', file_path: `${CLAUDE}/skills/libera/SKILL.md`, content: 'x' } as never))).toBe(true)
  expect(refused(await $.tool.call({ tool: 'Write', file_path: `${ROOT}/CLAUDE.md`, content: 'x' } as never))).toBe(false)
})

test('uso della skill e test riparato mentre è attiva diventano segnali, senza testo', async ($, on) => {
  const fake = engine(on, seed())
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('skill.prompt', (_, e) => ({ text: e.text }))
  let fail = true
  on('tool.call', () => ({ result: {}, ...(fail ? { isError: true } : {}) }) as never)
  await $.session.start(startSession)

  await $.skill.prompt({ skill: 'rilascio', text: 'Prepara il rilascio.', source: 'userSettings' })
  await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)
  fail = false
  await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)
  // Segnali e usi si scrivono in background, per non fermare lo strumento: si lascia finire la coda.
  for (let i = 0; i < 200; i++) await Promise.resolve()

  const usage = JSON.parse(fake.files[`${DATA}/uso.json`] ?? '{}') as Record<string, { count: number }>
  expect(usage.rilascio?.count).toBe(1)
  const signals = JSON.parse(fake.files[`${DATA}/segnali.json`] ?? '[]') as { kind: string; skill: string; text?: string }[]
  expect(signals.map(s => [s.kind, s.skill])).toEqual([['test', 'rilascio']])
  expect(signals[0]?.text).toBe(undefined)
})
