// Apre ogni pagina del sito in un browser vero, su un cervello temporaneo, e fallisce su errori di console,
// eccezioni o violazioni della CSP. È la rete di sicurezza per le modifiche alla pagina.
import { expect, test, type Page } from '@playwright/test'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const SERVER = path.join(import.meta.dirname, '..', 'mod', 'server', 'server.mjs')
const ENTRA = path.join(import.meta.dirname, '..', 'mod', 'server', 'entra.mjs')
const FALSO_CLAUDE = path.join(import.meta.dirname, '..', 'test', 'fixtures', 'falso-claude.mjs')
const PAGES = ['panoramica', 'progetti', 'ufficio', 'corse', 'approvazioni', 'cronologia', 'skill', 'mcp', 'idee', 'grafo', 'salute', 'prompt']

let root: string
let child: ChildProcess
let env: NodeJS.ProcessEnv

const freePort = () =>
  new Promise<number>(resolve => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => resolve(port))
    })
  })

test.beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'autostrada-e2e-'))
  const brain = path.join(root, 'cervello')
  const claude = path.join(root, 'claude')
  const notes = path.join(brain, 'progetti', 'demo', 'note')
  await fs.mkdir(notes, { recursive: true })
  await fs.mkdir(path.join(brain, 'sistema'), { recursive: true })
  await fs.mkdir(path.join(claude, 'agents'), { recursive: true })
  await fs.mkdir(path.join(root, 'segreti'), { recursive: true })
  await fs.mkdir(path.join(root, 'lavoro'), { recursive: true })
  await fs.mkdir(path.join(root, 'casa', '.claude', 'skills', 'prova'), { recursive: true })
  await fs.writeFile(path.join(root, 'casa', '.claude', 'skills', 'prova', 'SKILL.md'), '---\nname: prova\ndescription: Una skill di prova.\n---\nIstruzioni.\n')
  await fs.writeFile(path.join(root, 'segreti', 'pizzarouter.key'), 'chiave-di-prova\n', { mode: 0o600 })
  await fs.chmod(FALSO_CLAUDE, 0o755)
  await fs.writeFile(path.join(brain, 'progetti', 'demo', 'progetto.md'), `---\nstato: attivo\ncartella: ${path.join(root, 'lavoro')}\n---\n`)
  const repo = path.join(root, 'lavoro-git')
  await fs.mkdir(path.join(brain, 'progetti', 'repo-git'), { recursive: true })
  await fs.mkdir(repo, { recursive: true })
  await fs.writeFile(path.join(brain, 'progetti', 'repo-git', 'progetto.md'), `---\nstato: attivo\ncartella: ${repo}\n---\n`)
  await fs.writeFile(path.join(repo, 'a.txt'), 'uno\n')
  const gitEnv = { PATH: process.env.PATH, HOME: repo, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Prova', GIT_AUTHOR_EMAIL: 'prova@esempio.test', GIT_COMMITTER_NAME: 'Prova', GIT_COMMITTER_EMAIL: 'prova@esempio.test' }
  for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '-m', 'base']]) {
    const esito = spawnSync('git', args, { cwd: repo, env: gitEnv, encoding: 'utf8' })
    if (esito.status !== 0) throw new Error(`git ${args[0]}: ${esito.stderr}`)
  }
  await fs.writeFile(path.join(notes, 'a.md'), '---\nname: Alfa\ndescription: prima nota\n---\nVedi [[Beta]] e [[Mancante]].\n')
  await fs.writeFile(path.join(notes, 'b.md'), '---\nname: Beta\ndescription: seconda\ntype: idea\nstato: grezza\nvalore: 4\nsforzo: 2\n---\nUna idea.\n')
  await fs.writeFile(path.join(brain, 'sistema', 'prompt.md'), 'Prompt di prova\n')
  await fs.writeFile(path.join(claude, 'agents', 'revisore.md'), '---\nname: revisore\ndescription: Rivede.\nmodel: sonnet\n---\nx\n')
  const port = await freePort()
  env = {
    ...process.env,
    AUTOSTRADA_OPENCODE_URL: '',
    AUTOSTRADA_STANDALONE: '1',
    AUTOSTRADA_PORT: String(port),
    AUTOSTRADA_SOCKET: path.join(root, 's.sock'),
    AUTOSTRADA_BRAIN: brain,
    AUTOSTRADA_CLAUDE: claude,
    AUTOSTRADA_CLAUDE_BIN: FALSO_CLAUDE,
    AUTOSTRADA_SECRETS: path.join(root, 'segreti'),
    AUTOSTRADA_PROFILES: path.join(root, 'profili'),
    HOME: path.join(root, 'casa'),
  }
  child = spawn(process.execPath, [SERVER], { env, stdio: 'ignore' })
  for (let i = 0; i < 100; i++) {
    if (await fs.stat(env.AUTOSTRADA_SOCKET!).then(() => true, () => false)) return
    await new Promise(r => setTimeout(r, 50))
  }
  throw new Error('il server non è partito')
})

test.afterAll(async () => {
  child.kill('SIGTERM')
  await fs.rm(root, { recursive: true, force: true })
})

/** Entra con il link monouso e raccoglie tutto quello che non dovrebbe succedere. */
async function enter(page: Page): Promise<string[]> {
  const problems: string[] = []
  page.on('console', m => m.type() === 'error' && problems.push(`console: ${m.text()}`))
  page.on('pageerror', e => problems.push(`eccezione: ${e.message}`))
  page.on('requestfailed', r => !r.url().endsWith('/api/events') && problems.push(`richiesta fallita: ${r.url()}`))
  const { stdout } = spawnSync(process.execPath, [ENTRA, '--stampa'], { env, encoding: 'utf8' })
  await page.goto(stdout.trim())
  await expect(page.locator(".sidebar")).toBeVisible()
  return problems
}

test('ogni pagina si apre senza errori né violazioni della CSP', async ({ page }) => {
  const problems = await enter(page)
  for (const id of PAGES) {
    await page.goto(`${page.url().split('#')[0]}#${id}`)
    await page.reload()
    await expect(page.locator("main.content h1").first(), `${id}: ${problems.join(" / ")}`).toBeVisible()
    await page.waitForLoadState('networkidle')
  }
  expect(problems).toEqual([])
})

test('la pagina Skill dice chi vede quali skill e propone il comando per OpenClaw', async ({ page }) => {
  const problems = await enter(page)
  await page.getByRole('button', { name: 'Skill', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Chi vede cosa' })).toBeVisible()
  const riga = page.getByRole('row', { name: /prova/ })
  await expect(riga).toContainText('Claude Code la legge da Tue, in ~/.claude/skills')
  await expect(riga).toContainText('OpenClaw non la vede')
  await expect(page.getByLabel('Comando per OpenClaw')).toContainText('openclaw config set skills.load.extraDirs \'["~/.claude/skills"]\' --strict-json')
  expect(problems).toEqual([])
})

test('la ricerca trova il testo delle note e la salute segnala il collegamento rotto', async ({ page }) => {
  const problems = await enter(page)
  await page.keyboard.press('Control+k')
  await page.getByRole('textbox', { name: 'Cerca' }).fill('idea')
  await expect(page.getByRole('option', { name: /Beta/ }).first()).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Salute' }).click()
  await expect(page.getByText('[[Mancante]] non esiste')).toBeVisible()
  expect(problems).toEqual([])
})

test('un’idea si valuta dalla tabella e il punteggio segue', async ({ page }) => {
  const problems = await enter(page)
  await page.getByRole('button', { name: 'Idee' }).click()
  await page.getByRole('button', { name: 'Tabella' }).click()
  await expect(page.getByRole('row', { name: /Beta/ })).toContainText('1,0')
  await page.getByLabel('Stato di Beta').selectOption('pronta')
  await expect(page.getByLabel('Stato di Beta')).toHaveValue('pronta')
  await page.getByRole('button', { name: 'Matrice' }).click()
  await expect(page.getByRole('button', { name: /Beta: valore 4, sforzo 2/ })).toBeVisible()
  expect(problems).toEqual([])
})

test('dall’Ufficio un agente si imposta, si crea e si elimina; le scrivanie finite si congedano', async ({ page }) => {
  const problems = await enter(page)
  await page.goto(`${page.url().split('#')[0]}#ufficio`)
  await page.reload()
  const agents = path.join(root, 'claude', 'agents')
  const table = path.join(root, 'cervello', 'sistema', 'agenti.json')

  await page.getByRole('article', { name: 'revisore', exact: true }).getByRole('button', { name: 'Impostazioni' }).click()
  const settings = page.getByRole('dialog', { name: 'Impostazioni di revisore' })
  await settings.getByLabel('Ragionamento').selectOption('xhigh')
  await settings.getByLabel('Turni massimi').fill('12')
  await settings.getByLabel('Backend su opencode').selectOption('pizzarouter')
  await settings.getByRole('button', { name: 'Salva' }).click()
  await expect(settings).toBeHidden()
  await expect.poll(() => fs.readFile(path.join(agents, 'revisore.md'), 'utf8')).toBe('---\nname: revisore\ndescription: Rivede.\nmodel: sonnet\neffort: xhigh\nmaxTurns: 12\n---\nx\n')
  expect(JSON.parse(await fs.readFile(table, 'utf8'))).toEqual({ revisore: { backend: 'pizzarouter' } })

  await page.getByRole('button', { name: 'Nuovo agente' }).click()
  const created = page.getByRole('dialog', { name: 'Nuovo agente' })
  await created.getByLabel('Nome', { exact: false }).first().fill('cuoco')
  await created.getByLabel('Descrizione').fill('Cucina: sempre')
  await created.getByLabel('Istruzioni').fill('Sei un cuoco.')
  await created.getByLabel('Ragionamento').selectOption('low')
  await created.getByRole('button', { name: 'Crea agente' }).click()
  const card = page.getByRole('article', { name: 'cuoco', exact: true })
  await expect(card).toBeVisible()
  expect(await fs.readFile(path.join(agents, 'cuoco.md'), 'utf8')).toBe('---\nname: cuoco\ndescription: "Cucina: sempre"\neffort: low\n---\nSei un cuoco.\n')

  await card.getByRole('button', { name: 'Elimina cuoco' }).click()
  await card.getByRole('button', { name: 'Sì, elimina' }).click()
  await expect(card).toBeHidden()
  await expect.poll(() => fs.stat(path.join(agents, 'cuoco.md')).then(() => true, () => false)).toBe(false)

  const events = path.join(root, 'cervello', '.eventi')
  await fs.mkdir(events, { recursive: true })
  const line = (event: object) => `${JSON.stringify(event)}\n`
  const t = Date.now()
  // opencode.jsonl accetta solo scrivanie con il prefisso della sua fonte (`oc-`).
  const finished = (name: string, status: string) => {
    const agent = `oc-${name}`
    return line({ kind: 'spawn', t, agent, parent: '', type: name, model: 'sonnet', label: name }) + line({ kind: 'report', t, agent, type: name, status, text: '' })
  }
  await fs.appendFile(path.join(events, 'opencode.jsonl'), finished('uno', 'completed') + finished('due', 'failed') + finished('tre', 'stopped'))
  const desk = (name: string) => page.getByRole('article', { name: new RegExp(`^${name}: `) })
  await expect(desk('uno')).toBeVisible()
  await desk('uno').getByRole('button', { name: 'Congeda' }).click()
  await expect(desk('uno')).toBeHidden()
  await page.getByRole('button', { name: /Pulisci i finiti \(2\)/ }).click()
  await expect(desk('due')).toBeHidden()
  await expect(desk('tre')).toBeHidden()
  await expect(page.getByRole('button', { name: 'Pulisci i finiti' })).toBeDisabled()
  expect(problems).toEqual([])
})

test('dalle Corse si lancia Claude Code: il permesso si approva, il risultato si legge, una corsa lunga si ferma', async ({ page }) => {
  const problems = await enter(page)
  await page.goto(`${page.url().split('#')[0]}#corse`)
  await page.reload()
  await expect(page.getByLabel(/^Con cosa parte/)).toHaveValue('pizzarouter')
  await expect(page.getByRole('button', { name: 'Avvia la corsa' })).toBeDisabled()

  await page.getByLabel(/^Agente/).selectOption('revisore')
  await page.getByLabel(/^Progetto/).selectOption('demo')
  await page.getByLabel('Ragionamento').selectOption('high')
  const scenario = { passi: [{ strumento: 'Bash', input: { command: 'npm test' }, chiedi: true }, { risultato: { result: 'Tutto a posto: 3 test passati', num_turns: 2, total_cost_usd: 0.0123 } }] }
  await page.getByLabel('Cosa deve fare').fill(JSON.stringify(scenario))
  await page.getByRole('button', { name: 'Avvia la corsa' }).click()
  await expect(page.getByText('Corsa avviata')).toBeVisible()

  await page.getByRole('button', { name: /^Approvazioni/ }).click()
  await expect(page.getByText('npm test')).toBeVisible()
  await page.getByRole('button', { name: 'Consenti una volta' }).click()

  await page.getByRole('button', { name: /^Corse/ }).click()
  const prima = page.getByRole('listitem').filter({ hasText: 'finita' }).first()
  await expect(prima).toBeVisible()
  await expect(prima).toContainText('revisore')
  await expect(prima).toContainText('2 turni')
  await prima.getByText('Risultato', { exact: true }).click()
  await expect(prima.getByText('Tutto a posto: 3 test passati', { exact: true })).toBeVisible()

  await page.getByLabel('Cosa deve fare').fill(JSON.stringify({ passi: [{ strumento: 'Read', input: { file_path: '/x/a.ts' } }, { attendi: 60_000 }] }))
  await page.getByRole('button', { name: 'Avvia la corsa' }).click()
  const lunga = page.getByRole('listitem').filter({ hasText: 'in corso' }).first()
  await expect(lunga).toBeVisible()
  await lunga.getByRole('button', { name: 'Ferma' }).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'fermata' }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Ferma' })).toHaveCount(0)

  const storico = page.getByRole('region', { name: 'Storico e costi' })
  await expect(storico.getByRole('row').filter({ hasText: 'revisore' }).filter({ hasText: 'finita' })).toContainText('≈ 0,0123 $')
  await expect(storico.getByRole('row').filter({ hasText: 'fermata' })).toBeVisible()
  await expect(storico.getByText('Oggi', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Ufficio' }).click()
  await expect(page.getByRole('article', { name: /^revisore: / }).first()).toBeVisible()
  expect(problems).toEqual([])
})

test('dalle Corse una corsa su una copia isolata: le modifiche si leggono e si tengono in un ramo', async ({ page }) => {
  const problems = await enter(page)
  await page.getByRole('button', { name: /^Corse/ }).click()
  await page.getByLabel(/^Progetto/).selectOption('repo-git')
  await page.getByLabel('Su una copia isolata dei file').check()
  const scenario = { passi: [{ file: { 'a.txt': 'due\n', 'nuovo.txt': 'ciao\n' } }, { risultato: { result: 'Fatto', num_turns: 1 } }] }
  await page.getByLabel('Cosa deve fare').fill(JSON.stringify(scenario))
  await page.getByRole('button', { name: 'Avvia la corsa' }).click()
  await expect(page.getByText('Corsa avviata')).toBeVisible()

  const copia = page.getByRole('listitem').filter({ hasText: 'corsa finita' }).first()
  await expect(copia).toBeVisible()
  await expect(copia.getByRole('button', { name: 'Tieni sul ramo' })).toBeEnabled()
  await copia.getByRole('button', { name: 'Modifiche', exact: true }).click()
  await copia.getByRole('button', { name: /nuovo\.txt/ }).click()
  await expect(copia.getByLabel('Differenze di nuovo.txt')).toContainText('+ciao')
  await copia.getByRole('button', { name: 'Tieni sul ramo' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'nel ramo' })).toContainText('autostrada/')
  await expect(page.getByText('Nessuna copia isolata')).toBeVisible()

  await page.getByLabel('Cosa deve fare').fill(JSON.stringify({ passi: [{ file: { 'altro.txt': 'x\n' } }, { risultato: { result: 'Fatto', num_turns: 1 } }] }))
  await page.getByRole('button', { name: 'Avvia la corsa' }).click()
  const altra = page.getByRole('listitem').filter({ hasText: 'corsa finita' }).first()
  const scarta = altra.getByRole('button', { name: 'Scarta', exact: true })
  await expect(scarta).toBeEnabled()
  await scarta.click()
  await altra.getByRole('button', { name: 'No', exact: true }).click()
  await expect(scarta).toBeFocused()
  await scarta.click()
  await altra.getByRole('button', { name: 'Sì, scarta', exact: true }).click()
  await expect(page.getByText('Copia scartata', { exact: true })).toBeVisible()
  await expect(page.getByText('Nessuna copia isolata')).toBeVisible()
  expect(problems).toEqual([])
})

test('l Ufficio dice da dove viene ogni scrivania e avvisa se una gira in tondo', async ({ page }) => {
  const problems = await enter(page)
  await page.getByRole('button', { name: 'Ufficio', exact: true }).click()
  const events = path.join(root, 'cervello', '.eventi')
  await fs.mkdir(events, { recursive: true })
  const line = (event: object) => `${JSON.stringify(event)}\n`
  const t = Date.now()
  const tondo = 'oc-tondo'
  let giri = line({ kind: 'spawn', t, agent: tondo, parent: '', type: 'tondo', model: 'sonnet', label: 'Rilegge sempre lo stesso file' })
  for (let i = 0; i < 6; i++) giri += line({ kind: 'tool', t: t + i, agent: tondo, id: `t${i}`, label: 'Read a.ts' }) + line({ kind: 'tool-end', t: t + i, agent: tondo, id: `t${i}`, ok: true })
  await fs.appendFile(path.join(events, 'opencode.jsonl'), giri)
  await fs.appendFile(path.join(events, 'openclaw.jsonl'), line({ kind: 'spawn', t, agent: 'cw-1a2b3c4d', parent: '', type: 'conversazione', model: 'sonnet', label: 'Chat' }))

  const girano = page.getByRole('article', { name: /^tondo: / })
  await expect(girano).toBeVisible()
  await expect(girano.getByText('opencode', { exact: true })).toBeVisible()
  await expect(girano.getByRole('status')).toHaveText('Gira in tondo: Read a.ts (6 volte)')
  const normale = page.getByRole('article', { name: /^conversazione: / })
  await expect(normale.getByText('OpenClaw', { exact: true })).toBeVisible()
  await expect(normale.getByRole('status')).toHaveCount(0)
  expect(problems).toEqual([])
})
