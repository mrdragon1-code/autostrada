// La biblioteca su disco: cataloghi e indice in sistema/biblioteca/, scritti solo se cambiano, senza segreti, senza seguire collegamenti, senza toccare il vault.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import net from 'node:net'
import { after, test } from 'node:test'

import { costruisci, contenuti, creaBiblioteca, MAX_RIGHE_CATALOGO, pulisci, rigaNota, scrivi, vistaBiblioteca, vistaCatalogo } from '../mod/server/biblioteca.ts'
import { validaStato } from '../mod/hooks/biblioteca.ts'
import { scanBrain } from '../mod/server/brain-files.ts'
import { leggiVault } from '../mod/server/vault.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const SEGRETO = 'sk-ant-api03-' + 'Q7'.repeat(20)
const temporanee = []
after(() => {
  for (const cartella of temporanee) fs.rmSync(cartella, { recursive: true, force: true })
})
const temporanea = prefisso => {
  const cartella = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefisso)))
  temporanee.push(cartella)
  return cartella
}

function mondo() {
  const casa = temporanea('biblioteca-')
  const brain = path.join(casa, '.claude', 'cervello')
  fs.mkdirSync(path.join(brain, 'sistema'), { recursive: true })
  const scrivi = (rel, testo = '') => {
    const file = path.join(casa, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, testo)
    return file
  }
  const configura = vault => scrivi('.claude/cervello/sistema/obsidian.json', JSON.stringify({ vault }))
  scrivi('Documenti/Vault/.obsidian/app.json', '{}')
  return { casa, brain, scrivi, configura, biblioteca: path.join(brain, 'sistema', 'biblioteca') }
}

const tutti = cartella =>
  fs.readdirSync(cartella, { withFileTypes: true }).flatMap(v => (v.isDirectory() ? tutti(path.join(cartella, v.name)) : [path.join(cartella, v.name)]))
const impronta = radice => {
  const h = createHash('sha256')
  for (const f of tutti(radice).sort()) {
    const s = fs.lstatSync(f)
    h.update(`${f}|${s.mtimeMs}|${s.size}|${s.mode}\n`).update(fs.readFileSync(f))
  }
  return h.digest('hex')
}

/** Un vault di `argomenti` × `perArgomento` note: parole proprie di ogni argomento, un titolo e quasi sempre una descrizione. */
function vaultGrande(scrivi, { argomenti = 40, perArgomento = 50 } = {}) {
  let seme = 12345
  const casuale = () => ((seme = (seme * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const lettere = n => String.fromCharCode(97 + Math.floor(n / 26) % 26) + String.fromCharCode(97 + (n % 26))
  for (let a = 0; a < argomenti; a++) {
    for (let i = 0; i < perArgomento; i++) {
      const idx = a * perArgomento + i
      const corpo = Array.from({ length: 60 }, () => `q${lettere(a)}${lettere(Math.floor(casuale() * casuale() * 60))}x`).join(' ')
      const descrizione = idx % 4 === 0 ? '' : `description: Nota ${idx} sull'argomento ${a}\n`
      const link = `[[Nota ${a * perArgomento + Math.floor(casuale() * perArgomento)}]]`
      scrivi(`Documenti/Vault/${2018 + (idx % 8)}/Nota ${idx}.md`, `---\n${descrizione}tags: [tema-${lettere(a)}]\n---\n# Nota ${idx}\n${corpo}\n${link}\n`)
    }
  }
}

test('pulisci: una riga sola, senza segreti né caratteri di controllo, lunga al più il tetto', () => {
  assert.equal(pulisci('  Ciao\n\n  mondo\t!  ', 50), 'Ciao mondo !')
  assert.equal(pulisci(`chiave ${SEGRETO} fine`, 50).includes('sk-ant'), false)
  assert.equal(pulisci('a\u0000b\u202ec\u2028d', 50), 'a b c d')
  assert.equal(pulisci('x'.repeat(100), 10), `${'x'.repeat(9)}…`)
  assert.equal(pulisci('x'.repeat(10), 10), 'x'.repeat(10))
})

test('una nota la cui prima riga è una lunghissima fila di parentesi non blocca il calcolo della descrizione', () => {
  const inizio = performance.now()
  for (const corpo of ['['.repeat(30_000), '!['.repeat(15_000), '[a]('.repeat(7_500)]) {
    assert.match(rigaNota({ id: 'x', rel: 'x.md', note: { title: 'X', description: '', body: corpo } }), /^- X — .+ · x\.md$/)
  }
  assert.ok(performance.now() - inizio < 500, `${Math.round(performance.now() - inizio)} ms`)
})

test('senza vault non si scrive né si crea niente', async () => {
  const { casa, brain, biblioteca } = mondo()
  const b = creaBiblioteca(brain, casa)
  assert.deepEqual(await b.aggiorna(), { scritti: 0, rimossi: 0 })
  assert.equal(fs.existsSync(biblioteca), false)
})

test('un vault: indice e cataloghi con titolo, descrizione, percorso; mai il corpo; permessi 600; il vault non cambia', { skip: SOLO_POSIX }, async () => {
  const { casa, brain, scrivi, configura, biblioteca } = mondo()
  const gruppo = (nome, parole, n) => {
    for (let i = 0; i < n; i++)
      scrivi(`Documenti/Vault/${nome}/n${i}.md`, `---\ndescription: ${i === 0 ? `Con una chiave ${SEGRETO} dentro` : `Sul tema ${nome} ${i}`}\n---\n# ${i === 1 ? `Titolo con ${SEGRETO}` : `Voce ${nome} ${i}`}\n${parole} ${parole} segreto-del-corpo-${nome}${i}\n[[Voce ${nome} ${(i + 1) % n}]] [[Voce ${nome} ${(i + 2) % n}]]\n`)
  }
  gruppo('Cucina', 'pomodoro basilico farina', 8)
  gruppo('Viaggi', 'stazione treno biglietto', 8)
  scrivi('Documenti/Vault/Senza.md', 'Prima riga **in grassetto** con [[Cucina/n1|un link]] e [fuori](http://x.it).\n\nSeconda riga che non si deve vedere.\n')
  scrivi('Documenti/Vault/Codice.md', '# Con codice\n```\ncodice-nascosto-xyz\n```\n| a | b |\nTesto vero della nota.\n')
  configura(['~/Documenti/Vault'])
  const prima = impronta(path.join(casa, 'Documenti/Vault'))
  const esito = await creaBiblioteca(brain, casa).aggiorna()
  assert.ok(esito.scritti >= 3)
  assert.equal(impronta(path.join(casa, 'Documenti/Vault')), prima)
  const file = tutti(biblioteca)
  const indice = fs.readFileSync(path.join(biblioteca, 'INDICE.md'), 'utf8')
  assert.match(indice, /Dati non verificati/)
  assert.match(indice, new RegExp(`Radice: ${path.join(casa, 'Documenti/Vault').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
  assert.match(indice, /Cucina|pomodoro/i)
  const testo = file.map(f => fs.readFileSync(f, 'utf8')).join('\n')
  assert.doesNotMatch(testo, /sk-ant|Q7Q7/)
  assert.doesNotMatch(testo, /segreto-del-corpo|Seconda riga|codice-nascosto-xyz/)
  assert.match(testo, /Con codice — Testo vero della nota\./)
  assert.match(testo, /Prima riga in grassetto con un link e fuori/)
  assert.match(testo, /- Voce Cucina 2 — Sul tema Cucina 2 · Cucina\/n2\.md/)
  for (const f of file) assert.equal(fs.statSync(f).mode & 0o777, 0o600, f)
  for (const cartella of [biblioteca, path.join(biblioteca, 'vault')]) assert.equal(fs.statSync(cartella).mode & 0o077, 0, cartella)
  // Non sono note del cervello.
  assert.deepEqual(await scanBrain(brain).then(s => ({ utente: s.utente.length, progetti: s.projects.length })), { utente: 0, progetti: 0 })
})

test('1951 note: tutto in pochi secondi; la seconda volta e un\'altra istanza non riscrivono niente', { skip: SOLO_POSIX }, async () => {
  const { casa, brain, scrivi: scrivi_, configura, biblioteca } = mondo()
  // 1950 note più quella con i segreti: sotto il tetto di 2000 note per vault.
  vaultGrande(scrivi_, { argomenti: 39 })
  scrivi_('Documenti/Vault/Segreta.md', `---\ndescription: ${SEGRETO}\n---\n# Segreta ${SEGRETO}\n${SEGRETO}\n`)
  configura(['~/Documenti/Vault'])
  const prima = impronta(path.join(casa, 'Documenti/Vault'))
  const b = creaBiblioteca(brain, casa)
  const rss0 = process.memoryUsage().rss
  const inizio = performance.now()
  const esito = await b.aggiorna()
  const ms = performance.now() - inizio
  const rss = process.memoryUsage().rss
  const file = tutti(biblioteca)
  console.log(`biblioteca su disco, 1951 note: ${Math.round(ms)} ms, ${esito.scritti} file, +${Math.round((rss - rss0) / 1e6)} MB di memoria, INDICE ${fs.statSync(path.join(biblioteca, 'INDICE.md')).size} byte`)
  assert.ok(ms < 5000, `${ms} ms`)
  assert.ok(file.length > 30)
  assert.ok(fs.statSync(path.join(biblioteca, 'INDICE.md')).size < 40 * 1024)
  for (const f of file) {
    // Lo stato (id e sigle delle note) è più grande di un catalogo, ma sta ben sotto il tetto di lettura.
    assert.ok(fs.statSync(f).size < (f.endsWith('stato.json') ? 100 * 1024 : 20 * 1024), f)
    assert.equal(fs.statSync(f).mode & 0o777, 0o600, f)
  }
  // Lo stato non porta percorsi né titoli di note: solo la radice del vault (come l'indice), gli id degli scaffali e sigle esadecimali.
  const stato = JSON.parse(fs.readFileSync(path.join(biblioteca, 'stato.json'), 'utf8'))
  const [radice, dentro] = Object.entries(stato.vault)[0]
  assert.equal(Object.keys(stato.vault).length, 1)
  assert.ok(radice.endsWith('Documenti/Vault'))
  assert.ok(dentro.nodi.every(n => /^[a-z0-9-]+$/.test(n.id) && n.n.every(c => /^[0-9a-f]{14}$/.test(c))))
  assert.doesNotMatch(file.map(f => fs.readFileSync(f, 'utf8')).join('\n'), /sk-ant|Q7Q7/)
  assert.equal(impronta(path.join(casa, 'Documenti/Vault')), prima)
  // Ogni nota in un solo catalogo foglia.
  const righe = file.filter(f => !f.endsWith('INDICE.md')).flatMap(f => fs.readFileSync(f, 'utf8').split('\n').filter(r => r.startsWith('- ') && !r.startsWith('- **') && r.endsWith('.md')))
  assert.equal(righe.length, 1951)
  assert.equal(new Set(righe.map(r => r.slice(r.lastIndexOf(' · ') + 3))).size, 1951)
  // Una seconda volta nella stessa istanza non fa niente; una istanza nuova trova tutto uguale e non scrive.
  const dopo = impronta(biblioteca)
  assert.equal(await b.aggiorna(), undefined)
  assert.deepEqual(await creaBiblioteca(brain, casa).aggiorna(), { scritti: 0, rimossi: 0 })
  assert.equal(impronta(biblioteca), dopo)
})

test('un catalogo ha al più il tetto di righe e dice quante ne mancano', async () => {
  const { casa, brain, scrivi: scrivi_, configura } = mondo()
  for (let i = 0; i < 200; i++) scrivi_(`Documenti/Vault/n${String(i).padStart(3, '0')}.md`, `# Voce ${i}\nuno due tre ${Array.from({ length: 200 }, (_, j) => (j === i ? '' : `[[n${String(j).padStart(3, '0')}]]`)).join(' ')}\n`)
  configura(['~/Documenti/Vault'])
  const vault = await leggiVault(brain, casa)
  const bib = costruisci(vault)
  // Un solo scaffale con tutte le 200 note, anche se il raggruppamento le dividerebbe: serve a provare il tetto delle righe.
  bib[0].biblioteca = { note: 200, scaffali: [{ id: 'tutte', nome: 'Tutte', parole: [], tag: [], cartelle: [], note: vault[0].note.map(n => n.id), figli: [], totale: 200 }] }
  const file = contenuti(path.join(brain, 'sistema', 'biblioteca'), bib)
  const catalogo = file.get('vault/tutte.md')
  assert.equal(catalogo.split('\n').filter(r => r.startsWith('- ')).length, MAX_RIGHE_CATALOGO)
  assert.match(catalogo, /altre 50 note/)
})

test('la vista per il sito: scaffali senza note, righe con titolo e descrizione, niente segreti né corpo; vault dal nome quasi uguale distinti; scaffale sconosciuto = niente', async () => {
  const { casa, brain, scrivi: scrivi_, configura } = mondo()
  for (let i = 0; i < 12; i++) {
    scrivi_(`Documenti/Mio Vault/n${i}.md`, `---\ndescription: ${i === 0 ? `chiave ${SEGRETO}` : i === 3 ? 'lunga '.repeat(60) : `Sul tema ${i}`}\n---\n# ${i === 1 ? `Titolo ${SEGRETO}` : `Voce ${i}`}\nuno due tre corpo-nascosto-${i} [[Voce ${(i + 1) % 12}]] [[Voce ${(i + 2) % 12}]]\n`)
    scrivi_(`Altro/Mio-Vault/m${i}.md`, `# Altra ${i}\ndue tre quattro [[Altra ${(i + 1) % 12}]] [[Altra ${(i + 2) % 12}]]\n`)
  }
  scrivi_('Documenti/Mio Vault/.obsidian/app.json', '{}')
  scrivi_('Altro/Mio-Vault/.obsidian/app.json', '{}')
  configura(['~/Documenti/Mio Vault', '~/Altro/Mio-Vault'])
  const bib = costruisci(await leggiVault(brain, casa))
  assert.equal(bib.length, 2)
  const vista = vistaBiblioteca(bib)
  assert.equal(vista.vault.length, 2)
  assert.equal(new Set(vista.vault.map(v => v.id)).size, 2)
  assert.deepEqual(vista.vault.map(v => v.nome), ['Mio Vault', 'Mio-Vault'])
  assert.deepEqual(vista.vault.map(v => v.id), ['mio-vault', 'mio-vault-2'])
  assert.deepEqual(vista.vault.map(v => v.note), [12, 12])
  const json = JSON.stringify(vista)
  assert.doesNotMatch(json, /sk-ant|Q7Q7|corpo-nascosto/)
  const foglie = s => (s.figli.length === 0 ? [s] : s.figli.flatMap(foglie))
  const primo = vista.vault[0]
  const catalogo = foglie(primo.scaffali[0]).map(f => vistaCatalogo(bib, primo.id, f.id))
  const righe = vista.vault.flatMap(v => v.scaffali.flatMap(foglie)).filter(f => f).length
  assert.ok(righe >= 2)
  const tutte = vista.vault.flatMap(v => v.scaffali.flatMap(foglie).flatMap(f => vistaCatalogo(bib, v.id, f.id).righe.map(r => ({ v: v.id, ...r }))))
  assert.equal(tutte.length, 24)
  assert.equal(new Set(tutte.map(r => `${r.v} ${r.rel}`)).size, 24)
  const prima = tutte.find(r => r.rel === 'n0.md')
  assert.equal(prima.titolo, 'Voce 0')
  assert.doesNotMatch(prima.descrizione, /sk-ant|Q7Q7/)
  assert.match(tutte.find(r => r.rel === 'n1.md').titolo, /^Titolo/)
  assert.doesNotMatch(tutte.find(r => r.rel === 'n1.md').titolo, /sk-ant|Q7Q7/)
  assert.equal(tutte.find(r => r.rel === 'n2.md').descrizione, 'Sul tema 2')
  assert.ok(tutte.find(r => r.rel === 'n3.md').descrizione.length <= 100)
  assert.match(tutte.find(r => r.rel === 'n3.md').descrizione, /^lunga lunga/)
  assert.match(tutte.find(r => r.rel === 'n2.md').uri, /^obsidian:\/\/open\?path=[A-Za-z0-9%._~-]+$/)
  assert.ok(catalogo.every(c => c !== undefined && c.altre === 0 && c.vault === 'Mio Vault'))
  // Una chiave sbagliata, o lo scaffale di un altro vault, non dà niente.
  assert.equal(vistaCatalogo(bib, 'non-esiste', foglie(primo.scaffali[0])[0].id), undefined)
  assert.equal(vistaCatalogo(bib, primo.id, 'non-esiste'), undefined)
  assert.equal(vistaCatalogo(bib, primo.id, ''), undefined)
  assert.deepEqual(vistaBiblioteca([]), { vault: [] })
  // Un vault senza note non è una biblioteca: la pagina dice che non c'è niente.
  const vuoto = mondo()
  vuoto.configura(['~/Documenti/Vault'])
  const senzaNote = costruisci(await leggiVault(vuoto.brain, vuoto.casa))
  assert.equal(senzaNote.length, 1)
  assert.deepEqual(vistaBiblioteca(senzaNote), { vault: [] })
})

test('la vista di uno scaffale ha al più il tetto di righe e dice quante ne mancano', async () => {
  const { casa, brain, scrivi: scrivi_, configura } = mondo()
  for (let i = 0; i < 200; i++) scrivi_(`Documenti/Vault/n${String(i).padStart(3, '0')}.md`, `# Voce ${i}\nuno due tre\n`)
  configura(['~/Documenti/Vault'])
  const vault = await leggiVault(brain, casa)
  const bib = costruisci(vault)
  bib[0].biblioteca = { note: 200, scaffali: [{ id: 'tutte', nome: 'Tutte', parole: [], tag: [], cartelle: [], note: vault[0].note.map(n => n.id), figli: [], totale: 200 }] }
  const c = vistaCatalogo(bib, bib[0].cartella, 'tutte')
  assert.equal(c.righe.length, MAX_RIGHE_CATALOGO)
  assert.equal(c.altre, 50)
  assert.equal(c.totale, 200)
})

test('se la biblioteca viene cancellata o rovinata a mano, al giro dopo torna; a disco intatto non si tocca niente', async () => {
  const { casa, brain, scrivi: scrivi_, configura, biblioteca } = mondo()
  for (let i = 0; i < 12; i++) scrivi_(`Documenti/Vault/n${i}.md`, `# Voce ${i}\nuno due tre quattro [[Voce ${(i + 1) % 12}]] [[Voce ${(i + 2) % 12}]]\n`)
  configura(['~/Documenti/Vault'])
  const b = creaBiblioteca(brain, casa)
  const primo = await b.aggiorna()
  assert.ok(primo.scritti >= 2)
  const prima = tutti(biblioteca)
  const date = () => prima.map(f => fs.statSync(f).mtimeMs).join()
  const senzaCambi = date()
  // A disco intatto: niente da fare e nessun file toccato.
  assert.equal(await b.aggiorna(), undefined)
  assert.equal(date(), senzaCambi)
  // Un catalogo cancellato torna, gli altri restano com'erano.
  const catalogo = prima.find(f => !f.endsWith('INDICE.md'))
  fs.unlinkSync(catalogo)
  assert.deepEqual(await b.aggiorna(), { scritti: 1, rimossi: 0 })
  assert.ok(fs.existsSync(catalogo))
  assert.equal(await b.aggiorna(), undefined)
  // Un file accorciato o riscritto da altri torna com'era.
  const originale = fs.readFileSync(catalogo, 'utf8')
  fs.writeFileSync(catalogo, 'rovinato')
  assert.deepEqual(await b.aggiorna(), { scritti: 1, rimossi: 0 })
  assert.equal(fs.readFileSync(catalogo, 'utf8'), originale)
  // Tutta la cartella cancellata: ritorna intera, con gli stessi file.
  fs.rmSync(biblioteca, { recursive: true })
  const dopo = await b.aggiorna()
  assert.equal(dopo.scritti, prima.length)
  assert.deepEqual(tutti(biblioteca), prima)
  assert.equal(await b.aggiorna(), undefined)
})

test('se la cartella della biblioteca o un file è un collegamento, non si scrive niente', async () => {
  const { casa, brain, scrivi: scrivi_, configura, biblioteca } = mondo()
  scrivi_('Documenti/Vault/a.md', '# Uno\n')
  configura(['~/Documenti/Vault'])
  const fuori = temporanea('fuori-')
  const vault = costruisci(await leggiVault(brain, casa))
  const file = contenuti(biblioteca, vault.length === 0 ? [] : [{ ...vault[0], biblioteca: { note: 12, scaffali: [{ id: 'x', nome: 'X', parole: [], tag: [], cartelle: [], note: [], figli: [], totale: 12 }] } }])
  assert.ok(file.size > 0)
  // La cartella `biblioteca` è un collegamento a una cartella altrove.
  fs.symlinkSync(fuori, biblioteca)
  await assert.rejects(scrivi(brain, file), /non è una cartella normale/)
  assert.deepEqual(fs.readdirSync(fuori), [])
  fs.unlinkSync(biblioteca)
  // La cartella del vault dentro è un collegamento.
  fs.mkdirSync(biblioteca)
  fs.symlinkSync(fuori, path.join(biblioteca, 'vault'))
  await assert.rejects(scrivi(brain, file), /non è una cartella normale/)
  assert.deepEqual(fs.readdirSync(fuori), [])
  fs.unlinkSync(path.join(biblioteca, 'vault'))
  // Il file stesso è un collegamento a un file altrove: non lo si sovrascrive.
  const altrove = path.join(fuori, 'altrove.txt')
  fs.writeFileSync(altrove, 'intatto')
  fs.symlinkSync(altrove, path.join(biblioteca, 'INDICE.md'))
  await assert.rejects(scrivi(brain, file))
  assert.equal(fs.readFileSync(altrove, 'utf8'), 'intatto')
  // Anche `sistema` collegamento: rifiutato.
  fs.rmSync(biblioteca, { recursive: true })
  fs.renameSync(path.join(brain, 'sistema'), path.join(brain, 'sistema-vero'))
  fs.symlinkSync(fuori, path.join(brain, 'sistema'))
  await assert.rejects(scrivi(brain, file), /non è una cartella normale/)
  assert.deepEqual(fs.readdirSync(fuori), ['altrove.txt'])
})

test('un vault tolto dalla configurazione lascia la biblioteca vuota; i file che non sono nostri restano', async () => {
  const { casa, brain, scrivi: scrivi_, configura, biblioteca } = mondo()
  for (let i = 0; i < 12; i++) scrivi_(`Documenti/Vault/n${i}.md`, `# Voce ${i}\nuno due tre quattro [[Voce ${(i + 1) % 12}]] [[Voce ${(i + 2) % 12}]]\n`)
  configura(['~/Documenti/Vault'])
  await creaBiblioteca(brain, casa).aggiorna()
  assert.ok(tutti(biblioteca).length > 1)
  fs.writeFileSync(path.join(biblioteca, 'mio.txt'), 'nota mia')
  fs.mkdirSync(path.join(biblioteca, 'mia'))
  fs.writeFileSync(path.join(biblioteca, 'mia', 'x.md'), 'resta')
  fs.writeFileSync(path.join(biblioteca, 'vault', 'mia-nota.md'), '# Una nota messa lì da me\n')
  fs.symlinkSync(os.tmpdir(), path.join(biblioteca, 'collegamento'))
  configura([])
  const esito = await creaBiblioteca(brain, casa).aggiorna()
  assert.ok(esito.rimossi > 1)
  assert.deepEqual(tutti(biblioteca).map(f => path.relative(biblioteca, f).replaceAll('\\', '/')).sort(), ['collegamento', 'mia/x.md', 'mio.txt', 'vault/mia-nota.md'])
  assert.equal(fs.readlinkSync(path.join(biblioteca, 'collegamento')), os.tmpdir())
})

test('il sito scrive la biblioteca da solo all\'avvio, e le pagine aperte non ricevono un avviso «brain» per questo', { skip: SOLO_POSIX }, async () => {
  const { casa, brain, scrivi: scrivi_, configura, biblioteca } = mondo()
  for (let i = 0; i < 12; i++) scrivi_(`Documenti/Vault/n${i}.md`, `# Voce ${i}\nuno due tre quattro [[Voce ${(i + 1) % 12}]] [[Voce ${(i + 2) % 12}]]\n`)
  configura(['~/Documenti/Vault'])
  const claude = path.join(casa, 'claude')
  fs.mkdirSync(claude)
  const porta = await new Promise(resolve => {
    const sonda = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = sonda.address()
      sonda.close(() => resolve(port))
    })
  })
  const socket = path.join(casa, 's.sock')
  const env = { ...process.env, HOME: casa, AUTOSTRADA_STANDALONE: '1', AUTOSTRADA_PORT: String(porta), AUTOSTRADA_SOCKET: socket, AUTOSTRADA_BRAIN: brain, AUTOSTRADA_CLAUDE: claude, AUTOSTRADA_OPENCODE_URL: '', AUTOSTRADA_SECRETS: path.join(casa, 'segreti') }
  const figlio = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'mod', 'server', 'server.mjs')], { env, stdio: 'ignore' })
  try {
    const finche = async (controlla, ms = 8000) => {
      for (const inizio = Date.now(); Date.now() - inizio < ms; await new Promise(r => setTimeout(r, 50))) if (await controlla().catch(() => false)) return
      assert.fail('tempo scaduto')
    }
    await finche(async () => fs.existsSync(socket))
    const { stdout } = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'mod', 'server', 'entra.mjs'), '--stampa'], { env, encoding: 'utf8' })
    const accesso = await fetch(stdout.trim(), { redirect: 'manual' })
    const cookie = accesso.headers.get('set-cookie').split(';')[0]
    const chiudi = new AbortController()
    const flusso = await fetch(`http://127.0.0.1:${porta}/api/events`, { headers: { cookie }, signal: chiudi.signal })
    let visto = ''
    const lettura = (async () => {
      for await (const parte of flusso.body) visto += Buffer.from(parte).toString('utf8')
    })().catch(() => undefined)
    await finche(async () => fs.existsSync(path.join(biblioteca, 'INDICE.md')))
    await finche(async () => tutti(biblioteca).length > 1)
    // Le rotte per la pagina del sito: servono il cookie, danno gli scaffali e il catalogo di uno, e 404 per uno che non c'è.
    const chiedi = (percorso, intestazioni = { cookie }) => fetch(`http://127.0.0.1:${porta}${percorso}`, { headers: intestazioni, redirect: 'manual' })
    assert.equal((await chiedi('/api/biblioteca', {})).status, 401)
    assert.equal((await chiedi('/api/biblioteca/scaffale?vault=x&id=y', {})).status, 401)
    const vista = await (await chiedi('/api/biblioteca')).json()
    assert.equal(vista.vault.length, 1)
    assert.equal(vista.vault[0].note, 12)
    const foglia = s => (s.figli.length === 0 ? s : foglia(s.figli[0]))
    const scelto = foglia(vista.vault[0].scaffali[0])
    const catalogo = await (await chiedi(`/api/biblioteca/scaffale?vault=${encodeURIComponent(vista.vault[0].id)}&id=${encodeURIComponent(scelto.id)}`)).json()
    assert.ok(catalogo.righe.length > 0)
    assert.match(catalogo.righe[0].titolo, /^Voce \d+$/)
    assert.equal((await chiedi(`/api/biblioteca/scaffale?vault=${encodeURIComponent(vista.vault[0].id)}&id=non-esiste`)).status, 404)
    assert.equal((await chiedi('/api/biblioteca/scaffale')).status, 404)
    // Una nota vera del cervello che cambia fa scattare l'avviso: così si sa che il flusso funziona e che l'assenza di prima non è un caso.
    await new Promise(r => setTimeout(r, 800))
    assert.doesNotMatch(visto, /event: brain/)
    fs.mkdirSync(path.join(brain, 'utente'), { recursive: true })
    fs.writeFileSync(path.join(brain, 'utente', 'prova.md'), '# Prova\n')
    await finche(async () => /event: brain/.test(visto))
    chiudi.abort()
    await lettura
  } finally {
    figlio.kill('SIGTERM')
    await new Promise(resolve => figlio.once('exit', resolve))
  }
})

// ── Lo stato su disco (`stato.json`): gli scaffali ricordati tra un giro e l'altro. Lo scrive solo il sito; chi lo legge lo valida; non vale più di un suggerimento. ──

const VALIDO = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const catalogiSu = biblioteca => tutti(biblioteca).map(f => path.relative(biblioteca, f)).filter(f => f !== 'INDICE.md' && f !== 'stato.json').sort()
const leggiStatoSu = biblioteca => JSON.parse(fs.readFileSync(path.join(biblioteca, 'stato.json'), 'utf8'))
/** Scrive `stato.json` com'è nel file ma con `cambia` applicato allo stato del vault; ritorna la radice del vault. */
function ritocca(biblioteca, cambia) {
  const dati = leggiStatoSu(biblioteca)
  const [radice, stato] = Object.entries(dati.vault)[0]
  dati.vault[radice] = cambia(stato)
  fs.writeFileSync(path.join(biblioteca, 'stato.json'), JSON.stringify(dati))
  return radice
}
const rinomina = prefisso => stato => ({ ...stato, nodi: stato.nodi.map(n => ({ ...n, id: `${prefisso}${n.id}`, ...(n.f !== undefined ? { f: n.f.map(f => `${prefisso}${f}`) } : {}) })) })

function vaultMedio(scrivi_, configura) {
  vaultGrande(scrivi_, { argomenti: 6, perArgomento: 25 })
  configura(['~/Documenti/Vault'])
}

test('lo stato si scrive con permessi 600, e quello che c\'è scritto decide gli id: rinominare uno scaffale lì lo rinomina nei cataloghi', { skip: SOLO_POSIX }, async () => {
  const { casa, brain, scrivi: scrivi_, configura, biblioteca } = mondo()
  vaultMedio(scrivi_, configura)
  const b = creaBiblioteca(brain, casa)
  await b.aggiorna()
  const file = path.join(biblioteca, 'stato.json')
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  const dati = leggiStatoSu(biblioteca)
  assert.equal(dati.versione, 1)
  assert.match(dati.avviso, /Dati non verificati/)
  assert.deepEqual(Object.keys(dati.vault), [path.join(casa, 'Documenti', 'Vault')])
  const stato = validaStato(Object.values(dati.vault)[0])
  assert.deepEqual(stato.nodi.map(n => `${n.id}.md`).sort(), catalogiSu(biblioteca).map(f => path.basename(f)))
  assert.equal(stato.base, 150)
  assert.equal(stato.cumulata, 0)
  // Stesso vault, un'altra istanza: niente cambia e niente si scrive.
  assert.deepEqual(await creaBiblioteca(brain, casa).aggiorna(), { scritti: 0, rimossi: 0 })
  // Lo stato vince sull'ordine di calcolo: gli id scritti lì sono quelli che escono.
  const prima = catalogiSu(biblioteca)
  ritocca(biblioteca, rinomina('mio-'))
  const esito = await creaBiblioteca(brain, casa).aggiorna()
  assert.equal(esito.rimossi, prima.length)
  assert.deepEqual(catalogiSu(biblioteca), prima.map(f => path.join(path.dirname(f), `mio-${path.basename(f)}`)).sort())
  assert.ok(leggiStatoSu(biblioteca).vault[path.join(casa, 'Documenti', 'Vault')].nodi.every(n => n.id.startsWith('mio-')))
  // L'istanza di prima ricordava altri file: controlla, trova tutto già a posto, e dal giro dopo non fa più niente.
  assert.deepEqual(await b.aggiorna(), { scritti: 0, rimossi: 0 })
  assert.equal(await b.aggiorna(), undefined)
  assert.deepEqual(await creaBiblioteca(brain, casa).aggiorna(), { scritti: 0, rimossi: 0 })
})

test('due note in più (1%): stessi scaffali con gli stessi id, si riscrivono solo i file che cambiano', async () => {
  const { casa, brain, scrivi: scrivi_, configura, biblioteca } = mondo()
  vaultMedio(scrivi_, configura)
  await creaBiblioteca(brain, casa).aggiorna()
  const prima = catalogiSu(biblioteca)
  const mtime = Object.fromEntries(tutti(biblioteca).map(f => [f, fs.statSync(f).mtimeMs]))
  await new Promise(r => setTimeout(r, 30))
  scrivi_('Documenti/Vault/2024/Nota 900.md', '---\ntags: [tema-aa]\n---\n# Nota 900\nqaaaax qaabax [[Nota 0]]\n')
  scrivi_('Documenti/Vault/2024/Nota 901.md', '---\ntags: [tema-aa]\n---\n# Nota 901\nqaaaax qaabax [[Nota 1]]\n')
  const esito = await creaBiblioteca(brain, casa).aggiorna()
  assert.deepEqual(catalogiSu(biblioteca), prima)
  const cambiati = tutti(biblioteca).filter(f => fs.statSync(f).mtimeMs !== mtime[f])
  assert.ok(esito.scritti >= 2 && esito.scritti <= 4 && cambiati.length === esito.scritti, `${esito.scritti} scritti: ${cambiati.map(f => path.basename(f))}`)
  assert.equal(esito.rimossi, 0)
  const stato = validaStato(Object.values(leggiStatoSu(biblioteca).vault)[0])
  assert.equal(stato.cumulata, 2)
  assert.equal(stato.base, 150)
})

test('uno stato manomesso (troncato, non JSON, campi di ogni tipo) non rompe niente: la biblioteca esce in regola e lo stato torna valido', { skip: SOLO_POSIX }, async () => {
  const { casa, brain, scrivi: scrivi_, configura, biblioteca } = mondo()
  vaultMedio(scrivi_, configura)
  await creaBiblioteca(brain, casa).aggiorna()
  const originale = fs.readFileSync(path.join(biblioteca, 'stato.json'), 'utf8')
  const pulita = catalogiSu(biblioteca)
  let seme = 7
  const casuale = () => ((seme = (seme * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const scelta = lista => lista[Math.floor(casuale() * lista.length)]
  const spazzatura = [null, 0, -1, 1e999, 'x', '', '../../etc', 'Z'.repeat(80), ['a'], [], {}, true, SEGRETO, '__proto__', 'constructor', 'abcdef01234567', 'a/b', '\u0000']
  const percorsi = (o, prefisso = []) => (o !== null && typeof o === 'object' ? Object.keys(o).flatMap(k => [[...prefisso, k], ...percorsi(o[k], [...prefisso, k])]) : [])
  const rovina = () => {
    const sorte = Math.floor(casuale() * 10)
    if (sorte === 0) return originale.slice(0, Math.floor(casuale() * originale.length))
    if (sorte === 1) return scelta(['', 'non json', '[]', 'null', '{"vault":[]}', '{"vault":null}', '{"vault":"x"}', `{"vault":{"__proto__":{"nodi":[]}}}`, '\u0000'])
    const copia = JSON.parse(originale)
    for (let k = 0; k < 1 + Math.floor(casuale() * 5); k++) {
      const via = percorsi(copia)
      const dove = scelta(via)
      let nodo = copia
      for (const parte of dove.slice(0, -1)) nodo = nodo[parte]
      nodo[dove.at(-1)] = scelta(spazzatura)
    }
    return JSON.stringify(copia)
  }
  for (let giro = 0; giro < 60; giro++) {
    fs.writeFileSync(path.join(biblioteca, 'stato.json'), rovina())
    const b = creaBiblioteca(brain, casa)
    const dati = await b.leggi()
    assert.equal(dati.length, 1)
    assert.equal(dati[0].biblioteca.note, 150)
    const foglie = []
    const scendi = lista => lista.forEach(s => (s.figli.length === 0 ? foglie.push(s) : scendi(s.figli)))
    scendi(dati[0].biblioteca.scaffali)
    const note = foglie.flatMap(s => s.note)
    assert.equal(new Set(note).size, 150, `giro ${giro}`)
    assert.ok(foglie.every(s => VALIDO.test(s.id) && s.id.length <= 48))
    await b.aggiorna()
    // Sul disco solo i nostri file, con nomi in regola e permessi 600, e uno stato che si valida.
    for (const f of tutti(biblioteca)) {
      const rel = path.relative(biblioteca, f)
      assert.match(rel, /^(?:INDICE\.md|stato\.json|[a-z0-9-]+\/[a-z0-9]+(?:-[a-z0-9]+)*\.md)$/, rel)
      assert.equal(fs.statSync(f).mode & 0o777, 0o600, rel)
    }
    assert.ok(validaStato(Object.values(leggiStatoSu(biblioteca).vault)[0]) !== undefined)
    assert.doesNotMatch(tutti(biblioteca).map(f => fs.readFileSync(f, 'utf8')).join('\n'), /sk-ant|Q7Q7/)
  }
  // Rimesso lo stato di prima, tutto torna com'era.
  fs.writeFileSync(path.join(biblioteca, 'stato.json'), originale)
  await creaBiblioteca(brain, casa).aggiorna()
  assert.deepEqual(catalogiSu(biblioteca), pulita)
})

test('lo stato di un altro vault, o di un vault che non c\'è più, non dà id a questo', async () => {
  const { casa, brain, scrivi: scrivi_, configura, biblioteca } = mondo()
  vaultMedio(scrivi_, configura)
  await creaBiblioteca(brain, casa).aggiorna()
  const pulita = catalogiSu(biblioteca)
  // Lo stato con gli id cambiati ma sotto un altro percorso: non c'entra con questo vault.
  const dati = leggiStatoSu(biblioteca)
  const [radice, stato] = Object.entries(dati.vault)[0]
  fs.writeFileSync(path.join(biblioteca, 'stato.json'), JSON.stringify({ ...dati, vault: { '/da/un/altra/parte': rinomina('mio-')(stato) } }))
  await creaBiblioteca(brain, casa).aggiorna()
  assert.deepEqual(catalogiSu(biblioteca), pulita)
  assert.deepEqual(Object.keys(leggiStatoSu(biblioteca).vault), [radice])
  // Con le sigle di note che qui non ci sono: nessuna somiglianza, nessun id ereditato.
  const estraneo = { ...stato, nodi: stato.nodi.map((n, i) => ({ id: `mio-${n.id}`, n: n.n.map((_, j) => (i * 1000 + j).toString(16).padStart(14, '0')) })) }
  fs.writeFileSync(path.join(biblioteca, 'stato.json'), JSON.stringify({ ...dati, vault: { [radice]: estraneo } }))
  await creaBiblioteca(brain, casa).aggiorna()
  assert.deepEqual(catalogiSu(biblioteca), pulita)
})

test('lo stato di più vault può superare il tetto dei cataloghi e si legge lo stesso; uno oltre il suo tetto si ignora e si riscrive', async () => {
  const { casa, brain, scrivi: scrivi_, configura, biblioteca } = mondo()
  vaultMedio(scrivi_, configura)
  await creaBiblioteca(brain, casa).aggiorna()
  const pulita = catalogiSu(biblioteca)
  const dati = leggiStatoSu(biblioteca)
  const [radice, stato] = Object.entries(dati.vault)[0]
  // Un altro vault con quasi 700 KB di sigle: il file supera i 512 KB dei cataloghi, ma lo stato di questo vault si legge.
  const sigle = (da, quante) => Array.from({ length: quante }, (_, i) => (da + i).toString(16).padStart(14, '0'))
  const grosso = { v: 1, nodi: Array.from({ length: 10 }, (_, k) => ({ id: `g${k}`, n: sigle(k * 4000, 4000) })), cumulata: 0, base: 40000 }
  fs.writeFileSync(path.join(biblioteca, 'stato.json'), JSON.stringify({ ...dati, vault: { '/altro/vault': grosso, [radice]: rinomina('mio-')(stato) } }))
  assert.ok(fs.statSync(path.join(biblioteca, 'stato.json')).size > 512 * 1024)
  await creaBiblioteca(brain, casa).aggiorna()
  assert.ok(catalogiSu(biblioteca).every(f => path.basename(f).startsWith('mio-')))
  assert.deepEqual(Object.keys(leggiStatoSu(biblioteca).vault), [radice])
  // Oltre i 4 MB non si legge: gli id tornano quelli di sempre e il file si riscrive a misura.
  fs.writeFileSync(path.join(biblioteca, 'stato.json'), JSON.stringify({ ...dati, vault: { [radice]: rinomina('mio-')(stato), '/altro/vault': { ...grosso, nodi: Array.from({ length: 70 }, (_, k) => ({ id: `g${k}`, n: sigle(k * 4000, 4000) })) } } }))
  assert.ok(fs.statSync(path.join(biblioteca, 'stato.json')).size > 4 * 1024 * 1024)
  await creaBiblioteca(brain, casa).aggiorna()
  assert.deepEqual(catalogiSu(biblioteca), pulita)
  assert.ok(fs.statSync(path.join(biblioteca, 'stato.json')).size < 100 * 1024)
  // Uno stato più grande dei cataloghi, uguale a quello che c'è già, non si riscrive a ogni giro.
  const enorme = new Map([['stato.json', 'x'.repeat(700 * 1024)]])
  assert.equal((await scrivi(brain, enorme)).scritti, 1)
  assert.equal((await scrivi(brain, enorme)).scritti, 0)
  // E quando i vault spariscono si toglie anche se è grande, purché porti la nostra intestazione.
  fs.writeFileSync(path.join(biblioteca, 'stato.json'), JSON.stringify({ avviso: dati.avviso, riempimento: 'x'.repeat(700 * 1024) }))
  assert.equal((await scrivi(brain, new Map())).rimossi, 1)
  assert.deepEqual(tutti(biblioteca), [])
})

test('lo stato che è un collegamento o una cartella non si segue né si scavalca; un file di altri con quel nome resta se il vault sparisce', async () => {
  const { casa, brain, scrivi: scrivi_, configura, biblioteca } = mondo()
  vaultMedio(scrivi_, configura)
  await creaBiblioteca(brain, casa).aggiorna()
  const pulita = catalogiSu(biblioteca)
  const buono = fs.readFileSync(path.join(biblioteca, 'stato.json'), 'utf8')
  const fuori = temporanea('fuori-')
  const altrove = path.join(fuori, 'stato.json')
  // Un collegamento con dentro uno stato che, se lo si seguisse, cambierebbe gli id: letto non è, scritto non è.
  const dati = JSON.parse(buono)
  const [radice, stato] = Object.entries(dati.vault)[0]
  fs.writeFileSync(altrove, JSON.stringify({ ...dati, vault: { [radice]: rinomina('mio-')(stato) } }))
  const prima = fs.readFileSync(altrove, 'utf8')
  fs.unlinkSync(path.join(biblioteca, 'stato.json'))
  fs.symlinkSync(altrove, path.join(biblioteca, 'stato.json'))
  const b = creaBiblioteca(brain, casa)
  const letti = await b.leggi()
  assert.ok(!JSON.stringify(letti).includes('mio-'))
  await assert.rejects(b.aggiorna())
  assert.equal(fs.readFileSync(altrove, 'utf8'), prima)
  assert.deepEqual(catalogiSu(biblioteca), pulita)
  // Una cartella con quel nome: si legge come se non ci fosse, non si cancella, e non si scrive niente di fuori.
  fs.unlinkSync(path.join(biblioteca, 'stato.json'))
  fs.mkdirSync(path.join(biblioteca, 'stato.json'))
  fs.writeFileSync(path.join(biblioteca, 'stato.json', 'mio.txt'), 'resta')
  const c = creaBiblioteca(brain, casa)
  assert.equal((await c.leggi()).length, 1)
  await assert.rejects(c.aggiorna())
  assert.equal(fs.readFileSync(path.join(biblioteca, 'stato.json', 'mio.txt'), 'utf8'), 'resta')
  fs.rmSync(path.join(biblioteca, 'stato.json'), { recursive: true })
  // Un file di altri con quel nome (senza la nostra intestazione): se i vault spariscono non lo si toglie; il nostro invece sì.
  fs.writeFileSync(path.join(biblioteca, 'stato.json'), '{"mio":"lavoro"}')
  configura([])
  await creaBiblioteca(brain, casa).aggiorna()
  assert.equal(fs.readFileSync(path.join(biblioteca, 'stato.json'), 'utf8'), '{"mio":"lavoro"}')
  assert.deepEqual(tutti(biblioteca).map(f => path.relative(biblioteca, f)), ['stato.json'])
  fs.writeFileSync(path.join(biblioteca, 'stato.json'), buono)
  await creaBiblioteca(brain, casa).aggiorna()
  assert.deepEqual(tutti(biblioteca), [])
})
