// I vault di Obsidian: si leggono solo quelli dichiarati e veri, in sola lettura, senza seguire collegamenti simbolici né uscire dal vault.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

import { readRegular } from '../mod/server/brain-files.ts'
import { creaRisolutoreVault, leggiVault, MAX_BYTE_VAULT, MAX_NOTE_VAULT, MAX_VOCI_VAULT, uriFile, uriSeNelRegistro } from '../mod/server/vault.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const SEGRETO = 'sk-ant-api03-' + 'Q7'.repeat(20)
const STRETTO = /^obsidian:\/\/open\?(?:path|vault)=[A-Za-z0-9%._~-]+$/

/** Le cartelle temporanee dei test, tolte alla fine. */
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
  const casa = temporanea('vault-')
  const brain = path.join(casa, '.claude', 'cervello')
  const scrivi = (rel, testo = '') => {
    const file = path.join(casa, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, testo)
    return file
  }
  const configura = vault => scrivi('.claude/cervello/sistema/obsidian.json', JSON.stringify({ vault }))
  scrivi('Documenti/Vault/.obsidian/app.json', '{}')
  return { casa, brain, scrivi, configura }
}

/** Un'impronta di tutto l'albero: nomi, contenuti e date. Se un vault è stato toccato, cambia. */
function impronta(radice) {
  const h = createHash('sha256')
  const giro = dir => {
    for (const v of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const p = path.join(dir, v.name)
      const s = fs.lstatSync(p)
      h.update(`${p}|${s.mtimeMs}|${s.size}|${s.mode}\n`)
      if (v.isDirectory()) giro(p)
      else if (v.isFile()) h.update(fs.readFileSync(p))
    }
  }
  giro(radice)
  return h.digest('hex')
}

test('senza il file di configurazione, o con uno sbagliato, non si legge nessun vault', async () => {
  const { casa, brain, scrivi, configura } = mondo()
  scrivi('Documenti/Vault/Nota.md', '# Nota\n')
  assert.deepEqual(await leggiVault(brain, casa), [])
  for (const sbagliato of ['non json', '[]', '{"vault":"~/Documenti/Vault"}', '{"vault":[1,null,{}]}']) {
    fs.mkdirSync(path.join(brain, 'sistema'), { recursive: true })
    fs.writeFileSync(path.join(brain, 'sistema', 'obsidian.json'), sbagliato)
    assert.deepEqual(await leggiVault(brain, casa), [], sbagliato)
  }
  configura(['~/Documenti/Vault'])
  assert.equal((await leggiVault(brain, casa)).length, 1)
})

test('un vault dichiarato si legge: titoli, collegamenti, indirizzi; niente cartelle nascoste, file non md o troppo grandi', async () => {
  const { casa, brain, scrivi, configura } = mondo()
  scrivi('Documenti/Vault/Idee.md', '# Le idee\nVedi [[Altra]] e [[Sotto/Profonda|alias]].\n')
  scrivi('Documenti/Vault/Altra.md', '---\nname: Un\'altra nota\n---\ntesto\n')
  scrivi('Documenti/Vault/Sotto/Profonda.md', 'senza titolo')
  scrivi('Documenti/Vault/Sotto/Immagine.png', 'x')
  scrivi('Documenti/Vault/.trash/Vecchia.md', '# Cestino\n')
  scrivi('Documenti/Vault/.obsidian/Plugin.md', '# Config\n')
  scrivi('Documenti/Vault/Enorme.md', 'x'.repeat(256 * 1024 + 1))
  scrivi('Documenti/Vault/Senza nome (1)!.md', '')
  configura(['~/Documenti/Vault'])
  const [v] = await leggiVault(brain, casa)
  assert.equal(v.nome, 'Vault')
  assert.deepEqual(
    v.note.map(n => n.rel),
    ['Altra.md', 'Idee.md', 'Senza nome (1)!.md', 'Sotto/Profonda.md'],
  )
  const per = Object.fromEntries(v.note.map(n => [n.rel, n]))
  assert.equal(per['Idee.md'].note.title, 'Le idee')
  assert.equal(per['Altra.md'].note.title, "Un'altra nota")
  assert.equal(per['Sotto/Profonda.md'].note.title, 'Profonda')
  assert.deepEqual([...per['Idee.md'].note.links].sort(), ['Altra', 'Sotto/Profonda'])
  assert.equal(per['Idee.md'].id, 'obsidian/Vault/Idee.md')
  for (const n of v.note) {
    assert.match(n.uri, STRETTO, n.rel)
    assert.equal(decodeURIComponent(n.uri.split('path=')[1]), n.file)
    assert.equal(n.file, path.join(casa, 'Documenti/Vault', n.rel))
  }
  assert.match(v.uri, STRETTO)
  assert.equal(v.troncato, false)
})

test('un vault fuori dalla cartella personale, senza .obsidian, collegamento simbolico o non assoluto non si legge', async () => {
  const { casa, brain, scrivi, configura } = mondo()
  const fuori = temporanea('vault-fuori-')
  fs.mkdirSync(path.join(fuori, '.obsidian'))
  fs.writeFileSync(path.join(fuori, 'Segreto.md'), '# Fuori\n')
  scrivi('Documenti/SenzaConfig/Nota.md', '# Nota\n')
  fs.symlinkSync(fuori, path.join(casa, 'Documenti', 'Collegato'))
  fs.symlinkSync(path.join(casa, 'Documenti', 'Vault'), path.join(casa, 'Documenti', 'Alias'))
  scrivi('Documenti/Vault/Dentro.md', '# Dentro\n')
  configura([fuori, '~/Documenti/SenzaConfig', '~/Documenti/Collegato', '~/Documenti/Alias', 'Documenti/Vault', '~/Documenti/Non/Esiste', '~/..'])
  assert.deepEqual(await leggiVault(brain, casa), [])
  configura(['~/Documenti/Vault', '~/Documenti/Vault/', '~/Documenti/../Documenti/Vault'])
  assert.equal((await leggiVault(brain, casa)).length, 1)
})

test('un collegamento simbolico dentro il vault, a un file o a una cartella, non si segue', async () => {
  const { casa, brain, scrivi, configura } = mondo()
  const fuori = temporanea('vault-fuori-')
  fs.writeFileSync(path.join(fuori, 'Segreto.md'), `# Dal di fuori ${SEGRETO}\n`)
  fs.mkdirSync(path.join(fuori, 'cartella'))
  fs.writeFileSync(path.join(fuori, 'cartella', 'Altro.md'), '# Altro\n')
  scrivi('Documenti/Vault/Vera.md', '# Vera\n')
  fs.symlinkSync(path.join(fuori, 'Segreto.md'), path.join(casa, 'Documenti/Vault/Collegata.md'))
  fs.symlinkSync(path.join(fuori, 'cartella'), path.join(casa, 'Documenti/Vault/Cartella'))
  configura(['~/Documenti/Vault'])
  const [v] = await leggiVault(brain, casa)
  assert.deepEqual(v.note.map(n => n.rel), ['Vera.md'])
  // Anche se un collegamento comparisse tra il giro delle cartelle e la lettura, il file non si apre.
  await assert.rejects(readRegular(path.join(casa, 'Documenti/Vault/Collegata.md'), 1024, true))
  assert.match((await readRegular(path.join(casa, 'Documenti/Vault/Collegata.md'), 1024)).text, /Dal di fuori/)
})

test('i segreti nei titoli e nei link non escono', async () => {
  const { casa, brain, scrivi, configura } = mondo()
  scrivi('Documenti/Vault/Chiave.md', `# Chiave ${SEGRETO}\nVedi [[${SEGRETO}]]\n`)
  configura(['~/Documenti/Vault'])
  const [v] = await leggiVault(brain, casa)
  const testo = JSON.stringify(v.note.map(n => ({ t: n.note.title, l: n.note.links })))
  assert.doesNotMatch(testo, /sk-ant/)
})

test('le note cambiano e spariscono: si rilegge solo ciò che è cambiato', async () => {
  const { casa, brain, scrivi, configura } = mondo()
  const file = scrivi('Documenti/Vault/Mutevole.md', '# Prima\n')
  scrivi('Documenti/Vault/Fissa.md', '# Fissa\n')
  configura(['~/Documenti/Vault'])
  const primo = await leggiVault(brain, casa)
  assert.deepEqual(primo[0].note.map(n => n.note.title), ['Fissa', 'Prima'])
  const fissa = primo[0].note[0].note
  fs.writeFileSync(file, '# Dopo la modifica\n')
  const secondo = await leggiVault(brain, casa)
  assert.deepEqual(secondo[0].note.map(n => n.note.title), ['Fissa', 'Dopo la modifica'])
  assert.equal(secondo[0].note[0].note, fissa)
  fs.rmSync(file)
  assert.deepEqual((await leggiVault(brain, casa))[0].note.map(n => n.rel), ['Fissa.md'])
})

test('un vault enorme si taglia al tetto e lo dice', async () => {
  const { casa, brain, configura } = mondo()
  const dir = path.join(casa, 'Documenti/Vault/molte')
  fs.mkdirSync(dir, { recursive: true })
  for (let i = 0; i < MAX_NOTE_VAULT + 5; i++) fs.writeFileSync(path.join(dir, `n${String(i).padStart(5, '0')}.md`), '')
  configura(['~/Documenti/Vault'])
  const [v] = await leggiVault(brain, casa)
  assert.equal(v.note.length, MAX_NOTE_VAULT)
  assert.equal(v.troncato, true)
})

test('l ordine delle note è per unità di codice (maiuscole prima), quindi uguale in ogni lingua del sistema, anche per chi resta quando si taglia', async () => {
  const { casa, brain, scrivi, configura } = mondo()
  for (const nome of ['alfa.md', 'Zeta.md', 'Beta.md', 'a_b.md', 'a-b.md']) scrivi(`Documenti/Vault/${nome}`, '')
  configura(['~/Documenti/Vault'])
  assert.deepEqual((await leggiVault(brain, casa))[0].note.map(n => n.rel), ['Beta.md', 'Zeta.md', 'a-b.md', 'a_b.md', 'alfa.md'])
  // Oltre il tetto la visita si ferma: prima passano le maiuscole (B-), poi le minuscole (a-), che per `localeCompare` sarebbero all'inverso.
  const grande = mondo()
  const dir = path.join(grande.casa, 'Documenti/Vault/molte')
  fs.mkdirSync(dir, { recursive: true })
  const meta = MAX_NOTE_VAULT * 0.75
  for (let i = 0; i < meta; i++) {
    fs.writeFileSync(path.join(dir, `a-${String(i).padStart(4, '0')}.md`), '')
    fs.writeFileSync(path.join(dir, `B-${String(i).padStart(4, '0')}.md`), '')
  }
  grande.configura(['~/Documenti/Vault'])
  const [v] = await leggiVault(grande.brain, grande.casa)
  const rel = new Set(v.note.map(n => n.rel))
  assert.equal(v.troncato, true)
  assert.equal(v.note.length, MAX_NOTE_VAULT)
  assert.ok(rel.has(`molte/B-${meta - 1}.md`))
  assert.ok(!rel.has(`molte/a-${meta - 1}.md`))
})

test('leggere il vault non lo tocca', async () => {
  const { casa, brain, scrivi, configura } = mondo()
  scrivi('Documenti/Vault/Uno.md', '# Uno\n[[Due]]\n')
  scrivi('Documenti/Vault/Sotto/Due.md', '# Due\n')
  configura(['~/Documenti/Vault'])
  const prima = impronta(path.join(casa, 'Documenti/Vault'))
  await leggiVault(brain, casa)
  await leggiVault(brain, casa)
  assert.equal(impronta(path.join(casa, 'Documenti/Vault')), prima)
})

test('il risolutore del vault segue Obsidian: percorso, nome del file o titolo, senza badare alle maiuscole', async () => {
  const { casa, brain, scrivi, configura } = mondo()
  scrivi('Documenti/Vault/Idee autostrada.md', '# Idee autostrada\n')
  scrivi('Documenti/Vault/Sotto/Profonda.md', '---\nname: Titolo diverso\n---\n')
  configura(['~/Documenti/Vault'])
  const risolvi = creaRisolutoreVault(await leggiVault(brain, casa))
  for (const [target, rel] of [['Idee autostrada', 'Idee autostrada.md'], ['idee AUTOSTRADA.md', 'Idee autostrada.md'], ['Sotto/Profonda', 'Sotto/Profonda.md'], ['Profonda', 'Sotto/Profonda.md'], ['titolo diverso', 'Sotto/Profonda.md']]) {
    assert.equal(risolvi(target)?.rel, rel, target)
  }
  assert.equal(risolvi('Non esiste'), undefined)
  assert.equal(risolvi(''), undefined)
})

test('«Apri in Obsidian» c\'è solo per un file in un vault che Obsidian conosce', { skip: SOLO_POSIX }, async () => {
  const { casa, scrivi } = mondo()
  const nelVault = path.join(casa, '.claude/cervello/progetti/uno/note/x.md')
  assert.equal(await uriSeNelRegistro(nelVault, casa), undefined, 'senza registro')
  scrivi('.config/obsidian/obsidian.json', JSON.stringify({ vaults: { a1: { path: path.join(casa, 'Documenti/Altro') }, b2: { path: path.join(casa, '.claude/cervello'), open: true } } }))
  assert.equal(await uriSeNelRegistro(nelVault, casa), uriFile(nelVault))
  assert.equal(await uriSeNelRegistro(path.join(casa, 'Documenti/Fuori.md'), casa), undefined)
  // Il vault stesso non è un file di un vault, e un percorso vicino col nome uguale all'inizio non conta.
  assert.equal(await uriSeNelRegistro(path.join(casa, '.claude/cervello'), casa), undefined)
  assert.equal(await uriSeNelRegistro(path.join(casa, '.claude/cervello-vecchio/x.md'), casa), undefined)
  for (const rotto of ['non json', '{"vaults":5}', '{"vaults":{"a":{"path":7}}}', '[]']) {
    fs.writeFileSync(path.join(casa, '.config/obsidian/obsidian.json'), rotto)
    assert.equal(await uriSeNelRegistro(nelVault, casa), undefined, rotto)
  }
})

test('un vault con troppi byte si taglia al tetto e lo dice; il resto non si legge', async () => {
  const { casa, brain, configura } = mondo()
  const dir = path.join(casa, 'Documenti/Vault')
  const grande = 'x'.repeat(250_000)
  const quante = Math.ceil(MAX_BYTE_VAULT / grande.length) + 5
  for (let i = 0; i < quante; i++) fs.writeFileSync(path.join(dir, `n${String(i).padStart(3, '0')}.md`), grande)
  configura(['~/Documenti/Vault'])
  const [v] = await leggiVault(brain, casa)
  assert.equal(v.troncato, true)
  assert.ok(v.note.length < quante)
  assert.ok(v.note.length * grande.length <= MAX_BYTE_VAULT)
  assert.ok(v.note.length >= Math.floor(MAX_BYTE_VAULT / grande.length) - 1)
})

test('una cartella con moltissime voci non si esamina per intero', async () => {
  const { casa, brain, configura } = mondo()
  const dir = path.join(casa, 'Documenti/Vault/enorme')
  fs.mkdirSync(dir, { recursive: true })
  for (let i = 0; i < MAX_VOCI_VAULT + 50; i++) fs.writeFileSync(path.join(dir, `f${String(i).padStart(6, '0')}.txt`), '')
  configura(['~/Documenti/Vault'])
  const [v] = await leggiVault(brain, casa)
  assert.equal(v.troncato, true)
  assert.deepEqual(v.note, [])
})

test('il cervello, un vault dentro un altro e una cartella nascosta non sono vault', async () => {
  const { casa, brain, scrivi, configura } = mondo()
  scrivi('Documenti/Vault/Nota.md', '# Nota\n')
  scrivi('Documenti/Vault/Dentro/.obsidian/app.json', '{}')
  scrivi('Documenti/Vault/Dentro/Interna.md', '# Interna\n')
  scrivi('.dati/Nascosto/.obsidian/app.json', '{}')
  scrivi('.dati/Nascosto/Segreta.md', '# Segreta\n')
  scrivi('Documenti/.privata/Altro/.obsidian/app.json', '{}')
  // Il primo che vale vince: l'altro, dentro o attorno, resta fuori.
  configura(['~/Documenti/Vault', '~/Documenti/Vault/Dentro', '~/.dati/Nascosto', '~/Documenti/.privata/Altro'])
  let vault = await leggiVault(brain, casa)
  assert.deepEqual(vault.map(v => v.nome), ['Vault'])
  assert.deepEqual(vault[0].note.map(n => n.rel), ['Dentro/Interna.md', 'Nota.md'])
  configura(['~/Documenti/Vault/Dentro', '~/Documenti/Vault'])
  vault = await leggiVault(brain, casa)
  assert.deepEqual(vault.map(v => v.nome), ['Dentro'])
  assert.deepEqual(vault[0].note.map(n => n.rel), ['Interna.md'])
  // Il cervello dentro un vault, o un vault dentro il cervello: niente, sistema/ non diventa un insieme di note di Obsidian.
  const dentroVault = path.join(casa, 'Documenti/Vault/cervello')
  fs.mkdirSync(path.join(dentroVault, 'sistema'), { recursive: true })
  fs.writeFileSync(path.join(dentroVault, 'sistema/obsidian.json'), JSON.stringify({ vault: ['~/Documenti/Vault'] }))
  assert.deepEqual(await leggiVault(dentroVault, casa), [])
  const cervello = path.join(casa, 'Documenti/Altro')
  scrivi('Documenti/Altro/Vault/.obsidian/app.json', '{}')
  scrivi('Documenti/Altro/Vault/Nota.md', '# Nota\n')
  fs.mkdirSync(path.join(cervello, 'sistema'), { recursive: true })
  fs.writeFileSync(path.join(cervello, 'sistema/obsidian.json'), JSON.stringify({ vault: ['~/Documenti/Altro/Vault', '~/Documenti/Altro'] }))
  assert.deepEqual(await leggiVault(cervello, casa), [])
})

test('la memoria non scambia le note di due vault: stesso file, vault diverso, id e ambito diversi', async () => {
  const { casa, brain, scrivi, configura } = mondo()
  scrivi('Documenti/Vault/Sotto/Nota.md', '# Nota\nUn testo.\n')
  scrivi('Documenti/.obsidian/app.json', '{}')
  configura(['~/Documenti/Vault'])
  const [interno] = await leggiVault(brain, casa)
  assert.equal(interno.note[0].id, 'obsidian/Vault/Sotto/Nota.md')
  assert.equal(interno.note[0].note.project, 'obsidian:Vault')
  // Lo stesso file, ora dentro un altro vault (quello attorno): non è la stessa nota.
  configura(['~/Documenti'])
  const [esterno] = await leggiVault(brain, casa)
  assert.equal(esterno.nome, 'Documenti')
  const nota = esterno.note.find(n => n.rel === 'Vault/Sotto/Nota.md')
  assert.equal(nota.id, 'obsidian/Documenti/Vault/Sotto/Nota.md')
  assert.equal(nota.note.project, 'obsidian:Documenti')
})

test('vault con lo stesso inizio nel nome si leggono entrambi; con lo stesso nome vince il primo', async () => {
  const { casa, brain, scrivi, configura } = mondo()
  for (const v of ['Documenti/Vault', 'Documenti/Vault vecchio', 'Altro/Vault']) {
    scrivi(`${v}/.obsidian/app.json`, '{}')
    scrivi(`${v}/Nota.md`, '# Nota\n')
  }
  configura(['~/Documenti/Vault', '~/Documenti/../Documenti/Vault vecchio', '~/Altro/Vault'])
  const vault = await leggiVault(brain, casa)
  assert.deepEqual(vault.map(v => v.radice), [path.join(casa, 'Documenti/Vault'), path.join(casa, 'Documenti/Vault vecchio')])
  assert.deepEqual(vault.map(v => v.note.length), [1, 1])
})

test('i tag delle note si leggono, senza segreti, e restano uguali se la nota non cambia', async () => {
  const { casa, brain, scrivi, configura } = mondo()
  scrivi('Documenti/Vault/Ricetta.md', `---\ntags: [Cucina, pasta]\n---\n# Ricetta\nOggi #veloce e #idee/cena ${SEGRETO}\n`)
  scrivi('Documenti/Vault/Senza.md', '# Senza tag\nSolo testo e [[Ricetta#sezione]].\n')
  // Una chiave corta quanto basta perché il tag che la contiene stia nel tetto di lunghezza: senza oscuramento uscirebbe com'è.
  scrivi('Documenti/Vault/Chiave.md', `# Chiave\n#sk-ant-api03-${'Q7'.repeat(6)}\n`)
  configura(['~/Documenti/Vault'])
  const [primo] = await leggiVault(brain, casa)
  const per = rel => primo.note.find(n => n.rel === rel)
  assert.deepEqual(per('Ricetta.md').tags, ['cucina', 'pasta', 'veloce', 'idee/cena'])
  assert.deepEqual(per('Senza.md').tags, [])
  assert.doesNotMatch(JSON.stringify(primo.note.map(n => n.tags)), /sk-ant|q7q7/i)
  const [secondo] = await leggiVault(brain, casa)
  assert.equal(secondo.note.find(n => n.rel === 'Ricetta.md').tags, per('Ricetta.md').tags)
})

test('l\'impronta del vault cambia solo quando cambia qualcosa che conta', async () => {
  const { casa, brain, scrivi, configura } = mondo()
  const file = scrivi('Documenti/Vault/A.md', '# A\n')
  scrivi('Documenti/Vault/B.md', '# B\n')
  configura(['~/Documenti/Vault'])
  const una = async () => (await leggiVault(brain, casa))[0].impronta
  const prima = await una()
  assert.match(prima, /^[0-9a-f]{64}$/)
  assert.equal(await una(), prima)
  // Un file che non è una nota (un'immagine, un file nascosto) non cambia niente.
  scrivi('Documenti/Vault/figura.png', 'x')
  scrivi('Documenti/Vault/.nascosta.md', '# no\n')
  assert.equal(await una(), prima)
  // Una nota cambiata nel contenuto (data e dimensione), una nuova, una tolta: ogni volta un'impronta nuova.
  fs.writeFileSync(file, '# A modificata\n')
  const modificata = await una()
  assert.notEqual(modificata, prima)
  const nuova = scrivi('Documenti/Vault/C.md', '# C\n')
  const aggiunta = await una()
  assert.notEqual(aggiunta, modificata)
  fs.rmSync(nuova)
  assert.equal(await una(), modificata)
  // Una nota rinominata (stessa data e dimensione, e nello stesso posto dell'elenco) è un'altra nota per chi cataloga.
  const data = new Date('2026-01-02T03:04:05Z')
  for (const rel of ['A.md', 'B.md']) fs.utimesSync(path.join(casa, 'Documenti/Vault', rel), data, data)
  const ferma = await una()
  fs.renameSync(file, path.join(casa, 'Documenti/Vault/A2.md'))
  assert.notEqual(await una(), ferma)
  fs.renameSync(path.join(casa, 'Documenti/Vault/A2.md'), file)
  assert.equal(await una(), ferma)
  // Lo stesso vault in un'altra cartella (stesso nome, stesse note, stesse date) ha i percorsi sul disco diversi: un'altra impronta.
  scrivi('Documenti/Altro/Vault/.obsidian/app.json', '{}')
  for (const rel of ['A.md', 'B.md']) {
    const copia = scrivi(`Documenti/Altro/Vault/${rel}`, fs.readFileSync(path.join(casa, 'Documenti/Vault', rel), 'utf8'))
    fs.utimesSync(copia, data, data)
  }
  configura(['~/Documenti/Altro/Vault'])
  assert.notEqual(await una(), ferma)
})
