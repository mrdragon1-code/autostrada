// Le copie isolate: una copia dei file dell'ultimo commit su cui lavora la corsa; poi si vedono le differenze e si tengono (un
// ramo nel repo) o si scartano. Qui si prova il modulo con repo veri; la parte più importante è che quello che scrive
// l'agente nella copia (un `.git` suo, `.gitattributes`, file speciali) non faccia mai eseguire niente a git.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { createCopie } from '../mod/server/copie.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const eRoot = process.getuid?.() === 0

let base, repo, radice, home, copie

const ambiente = () => ({
  PATH: process.env.PATH,
  HOME: home,
  GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'),
  GIT_CONFIG_NOSYSTEM: '1',
  LC_ALL: 'C',
})
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ambiente(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const scrivi = async (cartella, nome, testo) => {
  await fs.mkdir(path.dirname(path.join(cartella, nome)), { recursive: true })
  await fs.writeFile(path.join(cartella, nome), testo)
}
const esiste = p => fs.lstat(p).then(() => true, () => false)
const rifiuta = (promessa, stato, parte) =>
  assert.rejects(promessa, err => {
    assert.equal(err.status, stato, `stato ${err.status}: ${err.message}`)
    if (parte !== undefined) assert.match(err.message, parte)
    return true
  })
const nuova = (extra = {}, cartella = repo) => copie.crea({ progetto: 'uno', cartella, attivita: 'Sistema il file', ...extra })
const cartellaCopia = meta => path.join(radice, meta.id)

beforeEach(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'copie-')))
  repo = path.join(base, 'repo')
  radice = path.join(base, 'copie')
  home = path.join(base, 'home')
  await fs.mkdir(home, { recursive: true })
  await fs.writeFile(path.join(home, '.gitconfig'), '[user]\n\tname = Sasha Prova\n\temail = sasha@esempio.test\n')
  await fs.mkdir(repo)
  git(repo, 'init', '-q', '-b', 'main')
  await scrivi(repo, 'a.txt', 'uno\ndue\n')
  await scrivi(repo, 'm.py', 'x = 1\n')
  await scrivi(repo, 'src/y.c', 'int y;\n')
  await scrivi(repo, 'app/web/index.html', '<p>ciao</p>\n')
  await fs.writeFile(path.join(repo, 'bin.dat'), Buffer.from([0, 1, 2, 3, 0, 255]))
  await fs.symlink('a.txt', path.join(repo, 'collegamento'))
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  copie = createCopie({ radice, home })
})
afterEach(async () => {
  await fs.chmod(base, 0o700).catch(() => undefined)
  // Se un test fallisce a metà può lasciare un albero che Node non sa togliere (troppo profondo, o con cartelle chiuse).
  await fs.rm(base, { recursive: true, force: true }).catch(() => {
    try {
      execFileSync('chmod', ['-R', 'u+rwX', '--', base], { stdio: 'ignore' })
    } catch {
      // chmod può non riuscire su qualcosa; rm dice se l'albero è davvero rimasto
    }
    execFileSync('rm', ['-rf', '--', base])
  })
})

test('la copia ha i file dell ultimo commit, senza git, e non tocca il repo', { skip: SOLO_POSIX }, async () => {
  await scrivi(repo, 'a.txt', 'cambiato e non salvato\n')
  await scrivi(repo, 'segreto.env', 'CHIAVE=1\n')
  const prima = git(repo, 'status', '--porcelain')
  const { meta, cwd } = await nuova()
  assert.equal(cwd, cartellaCopia(meta))
  assert.equal(meta.base, git(repo, 'rev-parse', 'HEAD'))
  assert.equal(meta.ramo, `autostrada/${meta.id}`)
  assert.equal(meta.prefisso, '')
  assert.equal(await fs.readFile(path.join(cwd, 'a.txt'), 'utf8'), 'uno\ndue\n')
  assert.equal(await fs.readFile(path.join(cwd, 'src', 'y.c'), 'utf8'), 'int y;\n')
  assert.equal(await fs.readlink(path.join(cwd, 'collegamento')), 'a.txt')
  assert.equal(await esiste(path.join(cwd, 'segreto.env')), false)
  assert.equal(await esiste(path.join(cwd, '.git')), false)
  assert.equal(git(repo, 'status', '--porcelain'), prima)
  assert.equal((await fs.stat(radice)).mode & 0o777, 0o700)
  assert.deepEqual((await copie.elenco()).map(c => c.id), [meta.id])
})

test('una cartella dentro il repo: la copia ha tutto l albero e il lavoro parte dalla sottocartella', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova({}, path.join(repo, 'app'))
  assert.equal(meta.prefisso, 'app')
  assert.equal(cwd, path.join(cartellaCopia(meta), 'app'))
  assert.equal(await fs.readFile(path.join(cwd, 'web', 'index.html'), 'utf8'), '<p>ciao</p>\n')
  assert.equal(await esiste(path.join(cartellaCopia(meta), 'a.txt')), true)
})

test('senza un repo git con commit la copia non parte, e non lascia resti', { skip: SOLO_POSIX }, async () => {
  const fuori = path.join(base, 'senza-git')
  await fs.mkdir(fuori)
  await rifiuta(nuova({}, fuori), 409, /repo git/)
  const vuoto = path.join(base, 'vuoto')
  await fs.mkdir(vuoto)
  git(vuoto, 'init', '-q')
  await rifiuta(nuova({}, vuoto), 409, /commit/)
  assert.deepEqual(await fs.readdir(radice), [])
})

test('git mancante: errore chiaro', { skip: SOLO_POSIX }, async () => {
  const senzaGit = createCopie({ radice, home, git: path.join(base, 'non-esiste') })
  await rifiuta(senzaGit.crea({ progetto: 'uno', cartella: repo, attivita: 'x' }), 503, /git/)
})

test('un progetto troppo grande per la copia si rifiuta e si ripulisce', { skip: SOLO_POSIX }, async () => {
  const stretto = createCopie({ radice, home, limiti: { fileCopia: 3 } })
  await rifiuta(stretto.crea({ progetto: 'uno', cartella: repo, attivita: 'x' }), 413, /troppo grande/)
  assert.deepEqual(await fs.readdir(radice), [])
})

test('un tetto alle copie contemporanee', { skip: SOLO_POSIX }, async () => {
  const due = createCopie({ radice, home, limiti: { copie: 2 } })
  const a = await due.crea({ progetto: 'uno', cartella: repo, attivita: 'a' })
  await due.crea({ progetto: 'uno', cartella: repo, attivita: 'b' })
  await rifiuta(due.crea({ progetto: 'uno', cartella: repo, attivita: 'c' }), 429, /2 copie/)
  await due.scarta(a.meta.id)
  await due.crea({ progetto: 'uno', cartella: repo, attivita: 'd' })
})

test('modifiche: cambiati, nuovi, cancellati, nomi strani, binari e collegamenti', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  assert.deepEqual((await copie.modifiche(meta.id)).file, [])
  await fs.appendFile(path.join(cwd, 'a.txt'), 'tre\n')
  await fs.rm(path.join(cwd, 'm.py'))
  await scrivi(cwd, 'nuovo.txt', 'nuovo\nnuovo\n')
  await scrivi(cwd, '[x]*?.txt', 'p\n')
  await scrivi(cwd, ':(top)strano', 'q\n')
  await scrivi(cwd, "con spazi e 'apici'.txt", 'r\n')
  await scrivi(cwd, 'src/dentro/profondo.txt', 's\n')
  await fs.writeFile(path.join(cwd, 'bin.dat'), Buffer.from([9, 0, 9, 0]))
  await fs.rm(path.join(cwd, 'collegamento'))
  await fs.symlink('/etc/passwd', path.join(cwd, 'collegamento'))
  await fs.symlink('/etc/hostname', path.join(cwd, 'nuovo-link'))
  await fs.mkdir(path.join(cwd, '.claude', '.cc-writes'), { recursive: true })
  await fs.writeFile(path.join(cwd, '.claude', '.cc-writes', 'x'), 'resto di claude')

  const { file, troncato, annidati, base: baseVista } = await copie.modifiche(meta.id)
  assert.equal(baseVista, meta.base)
  assert.equal(troncato, false)
  assert.deepEqual(annidati, [])
  const per = nome => file.find(f => f.path === nome)
  assert.deepEqual(file.map(f => f.path), [...file.map(f => f.path)].sort())
  assert.deepEqual(per('a.txt'), { path: 'a.txt', stato: 'modificato', aggiunte: 1, rimosse: 0, binario: false })
  assert.equal(per('m.py').stato, 'cancellato')
  assert.equal(per('m.py').rimosse, 1)
  assert.deepEqual(per('nuovo.txt'), { path: 'nuovo.txt', stato: 'nuovo', aggiunte: 2, rimosse: 0, binario: false })
  assert.equal(per('[x]*?.txt').stato, 'nuovo')
  assert.equal(per(':(top)strano').stato, 'nuovo')
  assert.equal(per("con spazi e 'apici'.txt").stato, 'nuovo')
  assert.equal(per('src/dentro/profondo.txt').stato, 'nuovo')
  assert.equal(per('bin.dat').binario, true)
  assert.equal(per('bin.dat').aggiunte, null)
  assert.equal(per('nuovo-link').stato, 'nuovo')
  assert.ok(per('collegamento'))
  assert.equal(file.some(f => f.path.startsWith('.claude')), false, 'i resti di Claude Code non sono modifiche')
  assert.equal(file.length, 10)
})

test('patch: il testo di un file, i collegamenti non si seguono, i percorsi strani si rifiutano', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  await fs.appendFile(path.join(cwd, 'a.txt'), 'tre\n')
  await scrivi(cwd, 'nuovo.txt', 'ciao\n')
  await fs.rm(path.join(cwd, 'collegamento'))
  await fs.symlink('/etc/passwd', path.join(cwd, 'collegamento'))
  await fs.writeFile(path.join(cwd, 'bin.dat'), Buffer.from([7, 0, 7]))

  const a = await copie.patch(meta.id, 'a.txt')
  assert.equal(a.file, 'a.txt')
  assert.match(a.testo, /^diff --git a\/a\.txt b\/a\.txt/m)
  assert.match(a.testo, /^\+tre$/m)
  assert.equal(a.troncato, false)
  assert.equal(a.binario, false)
  assert.match((await copie.patch(meta.id, 'nuovo.txt')).testo, /^\+ciao$/m)
  const link = await copie.patch(meta.id, 'collegamento')
  assert.match(link.testo, /^\+\/etc\/passwd$/m)
  assert.doesNotMatch(link.testo, /root:/, 'il contenuto del file puntato non si legge')
  assert.equal((await copie.patch(meta.id, 'bin.dat')).binario, true)

  await rifiuta(copie.patch(meta.id, 'src/y.c'), 404, /non risulta modificato/)
  for (const strano of ['', '../fuori', 'src/../a.txt', '/etc/passwd', 'a.txt/', './a.txt', 'a\0b', 5, undefined]) {
    await rifiuta(copie.patch(meta.id, strano), 400, /non valido/)
  }
})

test('patch: un file molto lungo si taglia a una riga intera', { skip: SOLO_POSIX }, async () => {
  const corto = createCopie({ radice, home, limiti: { bytePatch: 300 } })
  const { meta, cwd } = await corto.crea({ progetto: 'uno', cartella: repo, attivita: 'x' })
  await scrivi(cwd, 'lungo.txt', Array.from({ length: 200 }, (_, i) => `riga numero ${i}`).join('\n') + '\n')
  const patch = await corto.patch(meta.id, 'lungo.txt')
  assert.equal(patch.troncato, true)
  assert.ok(patch.testo.length <= 300)
  assert.ok(patch.testo.split('\n').at(-1) === '' || patch.testo.endsWith('\n') || /^\+riga numero \d+$/.test(patch.testo.split('\n').at(-1)))
  assert.equal(patch.testo.includes('\0'), false)
})

test('patch: le chiavi nei file si oscurano', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  await scrivi(cwd, 'config.txt', 'token = sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH\n')
  const patch = await copie.patch(meta.id, 'config.txt')
  assert.doesNotMatch(patch.testo, /abcdefghijklmnopqrstuvwxyz0123456789/)
})

test('con più file di quelli che si mostrano, si dice', { skip: SOLO_POSIX }, async () => {
  const stretto = createCopie({ radice, home, limiti: { fileElenco: 2 } })
  const { meta, cwd } = await stretto.crea({ progetto: 'uno', cartella: repo, attivita: 'x' })
  for (const nome of ['n1', 'n2', 'n3']) await scrivi(cwd, nome, 'x\n')
  const viste = await stretto.modifiche(meta.id)
  assert.equal(viste.file.length, 2)
  assert.equal(viste.troncato, true)
  await rifiuta(stretto.tieni(meta.id), 413, /troppe/)
})

test('un repo git dentro la copia si vede, e non si tiene', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  await fs.mkdir(path.join(cwd, 'dentro'))
  git(path.join(cwd, 'dentro'), 'init', '-q')
  await scrivi(cwd, 'dentro/x.txt', 'x\n')
  assert.deepEqual((await copie.modifiche(meta.id)).annidati, ['dentro'])
  await rifiuta(copie.tieni(meta.id), 409, /altro repo git/)
  assert.equal(await esiste(cartellaCopia(meta)), true)
})

test('un file speciale al posto di uno del progetto non blocca la vista, e impedisce di tenere', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  await scrivi(cwd, 'ok.txt', 'ok\n')
  await fs.appendFile(path.join(cwd, 'm.py'), 'y = 2\n')
  await fs.rm(path.join(cwd, 'a.txt'))
  execFileSync('mkfifo', [path.join(cwd, 'a.txt')])
  const { file } = await copie.modifiche(meta.id)
  assert.deepEqual(
    file.map(f => `${f.stato}:${f.path}`),
    ['speciale:a.txt', 'modificato:m.py', 'nuovo:ok.txt'],
  )
  assert.deepEqual(await copie.patch(meta.id, 'a.txt'), { file: 'a.txt', testo: '', troncato: false, binario: false })
  assert.match((await copie.patch(meta.id, 'm.py')).testo, /^\+y = 2$/m)
  await rifiuta(copie.tieni(meta.id), 409, /file speciale/)
  assert.equal(await esiste(path.join(cwd, 'ok.txt')), true)
})

test('un file speciale nuovo non è un file del progetto: non si vede e non si tiene', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  await scrivi(cwd, 'ok.txt', 'ok\n')
  execFileSync('mkfifo', [path.join(cwd, 'tubo')])
  assert.deepEqual((await copie.modifiche(meta.id)).file.map(f => f.path), ['ok.txt'])
  const { commit } = await copie.tieni(meta.id)
  assert.equal(git(repo, 'ls-tree', '-r', '--name-only', commit).split('\n').includes('tubo'), false)
})

test('una modifica della stessa lunghezza, fatta subito dopo la copia, si vede e si tiene anche guardandola il secondo dopo', { skip: SOLO_POSIX }, async () => {
  const secondo = () => Math.floor(Date.now() / 1000)
  let copia
  for (let prova = 0; prova < 10 && !copia; prova++) {
    const inizio = secondo()
    const { meta, cwd } = await nuova()
    await fs.writeFile(path.join(cwd, 'm.py'), 'x = 2\n')
    if (secondo() === inizio) copia = meta
    else await copie.scarta(meta.id)
  }
  assert.ok(copia, 'la copia e la modifica cadono nello stesso secondo')
  await new Promise(resolve => setTimeout(resolve, 1100 - (Date.now() % 1000)))

  const { file } = await copie.modifiche(copia.id)
  assert.deepEqual(file.map(f => [f.path, f.stato]), [['m.py', 'modificato']])
  const tenuta = await copie.tieni(copia.id)
  assert.equal(git(repo, 'show', `${tenuta.commit}:m.py`), 'x = 2')
})

test('tenere: un ramo nel repo con le modifiche, e la copia sparisce', { skip: SOLO_POSIX }, async () => {
  const testaPrima = git(repo, 'rev-parse', 'HEAD')
  const rami = git(repo, 'branch', '--list')
  const { meta, cwd } = await nuova({ attivita: '\n  Sistema   il file \nsecondo rigo' })
  await fs.appendFile(path.join(cwd, 'a.txt'), 'tre\n')
  await fs.rm(path.join(cwd, 'm.py'))
  await scrivi(cwd, 'nuovo/dentro.txt', 'nuovo\n')
  await fs.rm(path.join(cwd, 'collegamento'))
  await fs.symlink('/etc/passwd', path.join(cwd, 'collegamento'))
  await fs.chmod(path.join(cwd, 'src', 'y.c'), 0o755)
  await fs.mkdir(path.join(cwd, '.claude', '.cc-writes'), { recursive: true })
  await fs.writeFile(path.join(cwd, '.claude', '.cc-writes', 'x'), 'resto')

  const tenuta = await copie.tieni(meta.id)
  assert.equal(tenuta.ramo, `autostrada/${meta.id}`)
  assert.equal(tenuta.repo, repo)
  assert.equal(tenuta.file, 5)
  assert.equal(git(repo, 'rev-parse', `refs/heads/${tenuta.ramo}`), tenuta.commit)
  assert.equal(git(repo, 'rev-parse', `${tenuta.commit}^`), meta.base)
  assert.equal(git(repo, 'show', `${tenuta.commit}:a.txt`), 'uno\ndue\ntre')
  assert.equal(git(repo, 'show', `${tenuta.commit}:nuovo/dentro.txt`), 'nuovo')
  assert.equal(git(repo, 'show', `${tenuta.commit}:collegamento`), '/etc/passwd')
  assert.equal(git(repo, 'ls-tree', tenuta.commit, 'm.py'), '')
  assert.equal(git(repo, 'ls-tree', tenuta.commit, 'src/y.c').slice(0, 6), '100755')
  assert.equal(git(repo, 'ls-tree', '-r', '--name-only', tenuta.commit).split('\n').some(p => p.startsWith('.claude')), false)
  assert.equal(git(repo, 'log', '-1', '--format=%an|%ae|%cn|%ce|%s', tenuta.commit), 'Sasha Prova|sasha@esempio.test|Sasha Prova|sasha@esempio.test|Autostrada: Sistema il file')
  assert.equal(git(repo, 'log', '-1', '--format=%B', tenuta.commit).includes(meta.id), true)

  assert.equal(git(repo, 'rev-parse', 'HEAD'), testaPrima, 'il ramo in uso non si muove')
  assert.equal(git(repo, 'status', '--porcelain'), '')
  assert.equal(git(repo, 'branch', '--list').replace(/^\s+/gm, '').split('\n').filter(r => !rami.includes(r.replace(/^[* ]+/, ''))).length, 1)
  assert.deepEqual(await fs.readdir(radice), [])
  await rifiuta(copie.modifiche(meta.id), 404, /non trovata/)
  await rifiuta(copie.tieni(meta.id), 404, /non trovata/)
})

test('tenere senza un nome in git: usa quello di Autostrada', { skip: SOLO_POSIX }, async () => {
  await fs.rm(path.join(home, '.gitconfig'))
  const { meta, cwd } = await nuova()
  await scrivi(cwd, 'x.txt', 'x\n')
  const { commit } = await copie.tieni(meta.id)
  assert.equal(git(repo, 'log', '-1', '--format=%an|%ae', commit), 'Autostrada|autostrada@localhost')
})

test('tenere senza modifiche, o con il ramo già preso, non fa niente e la copia resta', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  await rifiuta(copie.tieni(meta.id), 409, /nessuna modifica|non ha modifiche/)
  await scrivi(cwd, 'x.txt', 'x\n')
  git(repo, 'branch', meta.ramo)
  await rifiuta(copie.tieni(meta.id), 409, /esiste già/)
  assert.equal(await esiste(path.join(cwd, 'x.txt')), true)
  assert.equal((await copie.modifiche(meta.id)).file.length, 1)
})

test('un file troppo grande non si tiene da qui', { skip: SOLO_POSIX }, async () => {
  const piccolo = createCopie({ radice, home, limiti: { byteFile: 10 } })
  const { meta, cwd } = await piccolo.crea({ progetto: 'uno', cartella: repo, attivita: 'x' })
  await scrivi(cwd, 'grande.txt', 'x'.repeat(100))
  await rifiuta(piccolo.tieni(meta.id), 413, /troppo grande/)
})

test('tenere due volte insieme: una sola riesce', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  await scrivi(cwd, 'x.txt', 'x\n')
  const esiti = await Promise.allSettled([copie.tieni(meta.id), copie.tieni(meta.id)])
  assert.equal(esiti.filter(e => e.status === 'fulfilled').length, 1)
  assert.equal(esiti.find(e => e.status === 'rejected').reason.status, 404)
})

test('scartare toglie la copia e il suo git, anche con cartelle in sola lettura', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  await scrivi(cwd, 'cache/mod/x.go', 'package x\n')
  await fs.chmod(path.join(cwd, 'cache', 'mod'), 0o500)
  await fs.chmod(path.join(cwd, 'cache'), 0o500)
  await copie.scarta(meta.id)
  assert.deepEqual(await fs.readdir(radice), [])
  await rifiuta(copie.scarta(meta.id), 404, /non trovata/)
  for (const strano of ['', '../x', 'abc', 5, undefined, '0123456789abcdeg']) await rifiuta(copie.scarta(strano), 404)
})

test('scartare funziona anche se la scheda è rotta', { skip: SOLO_POSIX }, async () => {
  const { meta } = await nuova()
  await fs.writeFile(path.join(radice, `${meta.id}.json`), '{non è json')
  assert.deepEqual(await copie.elenco(), [])
  await copie.scarta(meta.id)
  assert.deepEqual(await fs.readdir(radice), [])
})

test('l elenco mostra le copie dalla più recente, ignora le schede che non quadrano', { skip: SOLO_POSIX }, async () => {
  const a = await nuova({ attivita: 'prima' })
  await new Promise(resolve => setTimeout(resolve, 5))
  const b = await nuova({ attivita: 'seconda' })
  await fs.writeFile(path.join(radice, 'ffffffffffffffff.json'), JSON.stringify({ ...b.meta, id: 'ffffffffffffffff' }))
  await fs.writeFile(path.join(radice, '0000000000000000.json'), '{}')
  const elenco = await copie.elenco()
  assert.deepEqual(elenco.map(c => c.attivita), ['seconda', 'prima'])
  assert.equal(elenco[0].repo, repo)
})

test('una scheda con un ramo o un percorso diversi da quelli attesi non si usa', { skip: SOLO_POSIX }, async () => {
  const { meta } = await nuova()
  const scheda = path.join(radice, `${meta.id}.json`)
  const originale = JSON.parse(await fs.readFile(scheda, 'utf8'))
  for (const guasto of [{ ramo: 'main' }, { ramo: 'autostrada/../main' }, { base: 'HEAD' }, { repo: 'relativo' }, { prefisso: '../fuori' }, { formato: 'md5' }]) {
    await fs.writeFile(scheda, JSON.stringify({ ...originale, ...guasto }))
    await rifiuta(copie.modifiche(meta.id), 404, /non trovata/)
  }
})

test('quello che scrive l agente non fa partire niente: filtri, .git suo, monitor, hook, programmi di confronto', { skip: SOLO_POSIX }, async () => {
  const trappola = path.join(base, 'trappola.sh')
  const marcatore = path.join(base, 'MARCATORE')
  await fs.writeFile(trappola, `#!/bin/sh\ntouch ${marcatore}\ncat\n`, { mode: 0o755 })
  await scrivi(repo, '.gitattributes', '* filter=vero diff=vero\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'attributi')
  // la configurazione dell'utente e quella del repo: cose che l'utente potrebbe aver messo, ma che non devono girare
  await fs.appendFile(
    path.join(home, '.gitconfig'),
    `[filter "vero"]\n\tclean = ${trappola}\n\tsmudge = ${trappola}\n\tprocess = ${trappola}\n\trequired = true\n[diff "vero"]\n\ttextconv = ${trappola}\n\tcommand = ${trappola}\n[core]\n\tfsmonitor = ${trappola}\n\thooksPath = ${base}\n\tpager = ${trappola}\n[diff]\n\texternal = ${trappola}\n`,
  )
  await fs.appendFile(
    path.join(repo, '.git', 'config'),
    `[core]\n\tfsmonitor = ${trappola}\n[diff]\n\texternal = ${trappola}\n[filter "vero"]\n\tclean = ${trappola}\n\tsmudge = ${trappola}\n`,
  )

  const { meta, cwd } = await nuova()
  await fs.appendFile(path.join(cwd, 'a.txt'), 'tre\n')
  await scrivi(cwd, 'nuovo.txt', 'x\n')
  await scrivi(cwd, '.gitattributes', '* filter=vero diff=vero text eol=crlf\n*.txt export-subst\n')
  // un .git "suo": un repo con configurazione ostile, un file puntatore, un collegamento
  await scrivi(cwd, '.git/config', `[core]\n\tfsmonitor = ${trappola}\n\thooksPath = ${base}\n[filter "vero"]\n\tclean = ${trappola}\n`)
  await scrivi(cwd, '.git/HEAD', 'ref: refs/heads/x\n')
  await scrivi(cwd, 'src/.git', `gitdir: ${repo}/.git\n`)
  await fs.symlink(path.join(repo, '.git'), path.join(cwd, 'altro.git'))
  await scrivi(cwd, '.git/hooks/pre-commit', `#!/bin/sh\ntouch ${marcatore}\n`)
  await fs.chmod(path.join(cwd, '.git', 'hooks', 'pre-commit'), 0o755)
  await scrivi(cwd, '.git/hooks/reference-transaction', `#!/bin/sh\ntouch ${marcatore}\n`)
  await fs.chmod(path.join(cwd, '.git', 'hooks', 'reference-transaction'), 0o755)

  const viste = await copie.modifiche(meta.id)
  assert.ok(viste.file.some(f => f.path === 'a.txt'))
  assert.equal(viste.file.some(f => f.path.split('/').includes('.git')), false, 'un .git dell agente non è un file del progetto')
  assert.match((await copie.patch(meta.id, 'a.txt')).testo, /^\+tre$/m)
  assert.match((await copie.patch(meta.id, 'nuovo.txt')).testo, /^\+x$/m)
  await rifiuta(copie.patch(meta.id, '.git/config'), 404)
  const tenuta = await copie.tieni(meta.id)
  assert.equal(await esiste(marcatore), false, 'nessun programma dell agente o dell utente è partito')
  const elencati = git(repo, 'ls-tree', '-r', '--name-only', tenuta.commit).split('\n')
  assert.equal(elencati.some(p => p.split('/').includes('.git')), false)
  assert.equal(await esiste(marcatore), false)
  assert.equal(git(repo, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'main'))
})

test('le regole di fine riga del repo non creano differenze che non ci sono', { skip: SOLO_POSIX }, async () => {
  await scrivi(repo, '.gitattributes', '*.txt text eol=crlf\n*.py text eol=lf\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'eol')
  const { meta, cwd } = await nuova()
  assert.deepEqual((await copie.modifiche(meta.id)).file, [])
  await scrivi(cwd, 'nuovo.txt', 'a\nb\n')
  const { file } = await copie.modifiche(meta.id)
  assert.deepEqual(file.map(f => `${f.stato}:${f.path}`), ['nuovo:nuovo.txt'])
})

test('un file che diventa cartella, e una cartella che diventa file', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  await fs.rm(path.join(cwd, 'a.txt'))
  await scrivi(cwd, 'a.txt/dentro.txt', 'x\n')
  await fs.rm(path.join(cwd, 'src'), { recursive: true })
  await fs.writeFile(path.join(cwd, 'src'), 'ora sono un file\n')
  const { file } = await copie.modifiche(meta.id)
  const stati = Object.fromEntries(file.map(f => [f.path, f.stato]))
  assert.equal(stati['a.txt'], 'cancellato')
  assert.equal(stati['a.txt/dentro.txt'], 'nuovo')
  assert.equal(stati['src/y.c'], 'cancellato')
  assert.equal(stati['src'], 'nuovo')
  const { commit } = await copie.tieni(meta.id)
  assert.equal(git(repo, 'show', `${commit}:a.txt/dentro.txt`), 'x')
  assert.equal(git(repo, 'show', `${commit}:src`), 'ora sono un file')
})

test('il repo con un ramo che si chiama come la copia: il suo ramo non si tocca', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  await scrivi(cwd, 'x.txt', 'x\n')
  git(repo, 'branch', meta.ramo)
  const prima = git(repo, 'rev-parse', meta.ramo)
  await rifiuta(copie.tieni(meta.id), 409, /esiste già/)
  assert.equal(git(repo, 'rev-parse', meta.ramo), prima)
})

test('un repo SHA-256 si copia e si tiene', { skip: SOLO_POSIX }, async t => {
  const sha256 = path.join(base, 'repo256')
  await fs.mkdir(sha256)
  try {
    git(sha256, 'init', '-q', '--object-format=sha256', '-b', 'main')
  } catch {
    t.skip('questo git non sa fare repo SHA-256')
    return
  }
  await scrivi(sha256, 'a.txt', 'uno\n')
  git(sha256, 'add', '-A')
  git(sha256, 'commit', '-q', '-m', 'base')
  const { meta, cwd } = await copie.crea({ progetto: 'uno', cartella: sha256, attivita: 'x' })
  assert.equal(meta.formato, 'sha256')
  assert.equal(meta.base.length, 64)
  await fs.appendFile(path.join(cwd, 'a.txt'), 'due\n')
  const { commit } = await copie.tieni(meta.id)
  assert.equal(git(sha256, 'show', `${commit}:a.txt`), 'uno\ndue')
})

test('nomi strani: che iniziano con un trattino, con a capo, virgolette e UTF-8, e un file vuoto', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  const nomi = ['-rf', '--help', 'a\nb', 'é"q\\r.txt', 'vuoto']
  for (const nome of nomi.slice(0, 4)) await scrivi(cwd, nome, 'x\n')
  await scrivi(cwd, 'vuoto', '')
  const { file } = await copie.modifiche(meta.id)
  assert.deepEqual(file.map(f => f.path), [...nomi].sort())
  assert.match((await copie.patch(meta.id, '--help')).testo, /^\+x$/m)
  assert.match((await copie.patch(meta.id, 'a\nb')).testo, /^\+x$/m)
  assert.equal((await copie.patch(meta.id, 'vuoto')).testo.includes('new file mode'), true)
  const { commit } = await copie.tieni(meta.id)
  assert.deepEqual(git(repo, 'ls-tree', '-r', '--name-only', '-z', commit).split('\0').filter(n => nomi.includes(n)).sort(), [...nomi].sort())
})

test('un file con lo stesso nome del commit di partenza non rompe il confronto', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  await scrivi(cwd, meta.base, 'x\n')
  assert.deepEqual((await copie.modifiche(meta.id)).file.map(f => f.path), [meta.base])
})

test('un nome che git rifiuta (.GIT, GIT~1, un .gitmodules collegamento) non rompe la vista e non si tiene', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  await scrivi(cwd, 'ok.txt', 'ok\n')
  await scrivi(cwd, '.GIT/x', 'x\n')
  await scrivi(cwd, 'GIT~1/x', 'x\n')
  await fs.symlink('/etc/passwd', path.join(cwd, '.gitmodules'))
  const { file } = await copie.modifiche(meta.id)
  assert.deepEqual(file.map(f => `${f.stato}:${f.path}`), ['speciale:.GIT/x', 'speciale:.gitmodules', 'speciale:GIT~1/x', 'nuovo:ok.txt'])
  assert.deepEqual(await copie.patch(meta.id, '.GIT/x'), { file: '.GIT/x', testo: '', troncato: false, binario: false })
  await rifiuta(copie.tieni(meta.id), 409, /file speciale/)
})

test('un collegamento fisico a un file di fuori non si legge e non si tiene', { skip: SOLO_POSIX }, async () => {
  const segreto = path.join(base, 'segreto')
  await fs.writeFile(segreto, 'CONTENUTO-PRIVATO\n')
  const { meta, cwd } = await nuova()
  await fs.link(segreto, path.join(cwd, 'nuovo-link-fisico'))
  await fs.rm(path.join(cwd, 'a.txt'))
  await fs.link(segreto, path.join(cwd, 'a.txt'))
  const { file } = await copie.modifiche(meta.id)
  assert.deepEqual(file.map(f => `${f.stato}:${f.path}`), ['speciale:a.txt', 'speciale:nuovo-link-fisico'])
  for (const nome of ['a.txt', 'nuovo-link-fisico']) assert.equal((await copie.patch(meta.id, nome)).testo, '')
  await rifiuta(copie.tieni(meta.id), 409, /file speciale/)
  assert.deepEqual(git(repo, 'branch', '--list', 'autostrada/*'), '')
})

test('un file illeggibile, o dentro una cartella resa inaccessibile, non rompe la vista né sembra cancellato', { skip: SOLO_POSIX || (eRoot && 'da root i permessi non limitano') }, async () => {
  const { meta, cwd } = await nuova()
  await scrivi(cwd, 'nuovo.txt', 'x\n')
  await fs.chmod(path.join(cwd, 'nuovo.txt'), 0)
  await fs.appendFile(path.join(cwd, 'm.py'), 'y = 2\n')
  await fs.chmod(path.join(cwd, 'm.py'), 0)
  await fs.chmod(path.join(cwd, 'src'), 0)
  try {
    const { file } = await copie.modifiche(meta.id)
    assert.deepEqual(file.map(f => `${f.stato}:${f.path}`), ['speciale:m.py', 'speciale:nuovo.txt', 'speciale:src/y.c'])
    await rifiuta(copie.tieni(meta.id), 409, /file speciale/)
  } finally {
    await fs.chmod(path.join(cwd, 'src'), 0o700)
  }
})

test('una cartella sostituita da un collegamento: i suoi file risultano tolti, anche se nella destinazione ce ne sono di uguali', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  const fuori = path.join(base, 'fuori')
  await scrivi(fuori, 'y.c', 'int y;\n')
  await fs.rm(path.join(cwd, 'src'), { recursive: true })
  await fs.symlink(fuori, path.join(cwd, 'src'))
  const { file } = await copie.modifiche(meta.id)
  assert.deepEqual(file.map(f => `${f.stato}:${f.path}`), ['nuovo:src', 'cancellato:src/y.c'].sort((a, b) => (a.split(':')[1] < b.split(':')[1] ? -1 : 1)))
})

test('un sottomodulo resta com era: un repo messo dall agente nella sua cartella non entra nel ramo e non fa partire niente', { skip: SOLO_POSIX }, async () => {
  const sub = path.join(base, 'repo-con-sottomodulo')
  await fs.mkdir(sub)
  git(sub, 'init', '-q', '-b', 'main')
  await scrivi(sub, 'a.txt', 'uno\n')
  git(sub, 'add', '-A')
  git(sub, 'update-index', '--add', '--cacheinfo', '160000,1234567890123456789012345678901234567890,modulo')
  git(sub, 'commit', '-q', '-m', 'base')
  const { meta, cwd } = await copie.crea({ progetto: 'uno', cartella: sub, attivita: 'x' })
  const trappola = path.join(base, 'trappola.sh')
  const marcatore = path.join(base, 'MARCATORE')
  await fs.writeFile(trappola, `#!/bin/sh\ntouch ${marcatore}\n`, { mode: 0o755 })
  const dentro = path.join(cwd, 'modulo')
  git(dentro, 'init', '-q')
  await scrivi(dentro, 'f', 'x')
  git(dentro, 'add', 'f')
  git(dentro, 'commit', '-q', '-m', 'dell agente')
  await fs.appendFile(path.join(dentro, '.git', 'config'), `[core]\n\tfsmonitor = ${trappola}\n`)
  await scrivi(cwd, 'nuovo.txt', 'x\n')

  assert.deepEqual((await copie.modifiche(meta.id)).file.map(f => f.path), ['nuovo.txt'])
  const { commit } = await copie.tieni(meta.id)
  assert.equal(git(sub, 'ls-tree', commit, 'modulo'), '160000 commit 1234567890123456789012345678901234567890\tmodulo')
  assert.equal(await esiste(marcatore), false)
})

test('il progetto raggiunto con un collegamento si copia, e uno che non esiste si dice', { skip: SOLO_POSIX }, async () => {
  const collegamento = path.join(base, 'collegamento-al-progetto')
  await fs.symlink(repo, collegamento)
  const { meta } = await nuova({}, collegamento)
  assert.equal(meta.prefisso, '')
  await rifiuta(nuova({}, path.join(base, 'non-esiste')), 409, /non esiste/)
})

test('il repo sparito prima di tenere: errore chiaro, la copia resta', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  await scrivi(cwd, 'x.txt', 'x\n')
  await fs.rename(repo, path.join(base, 'spostato'))
  await rifiuta(copie.tieni(meta.id), 409, /non c’è più/)
  assert.equal(await esiste(path.join(cwd, 'x.txt')), true)
})

test('i file della copia sono privati: git 0700, scheda 0600', { skip: SOLO_POSIX }, async () => {
  const { meta } = await nuova()
  assert.equal((await fs.stat(path.join(radice, `${meta.id}.git`))).mode & 0o777, 0o700)
  assert.equal((await fs.stat(path.join(radice, `${meta.id}.json`))).mode & 0o777, 0o600)
  assert.equal((await fs.stat(path.join(radice, meta.id))).mode & 0o777, 0o700)
})

test('crearne tante insieme non supera il tetto', { skip: SOLO_POSIX }, async () => {
  const due = createCopie({ radice, home, limiti: { copie: 2 } })
  const esiti = await Promise.allSettled([1, 2, 3, 4].map(n => due.crea({ progetto: 'uno', cartella: repo, attivita: `n${n}` })))
  assert.equal(esiti.filter(e => e.status === 'fulfilled').length, 2)
  assert.deepEqual(esiti.filter(e => e.status === 'rejected').map(e => e.reason.status), [429, 429])
  assert.equal((await due.elenco()).length, 2)
})

test('le modifiche da tenere hanno un tetto di dimensione complessiva', { skip: SOLO_POSIX }, async () => {
  const stretto = createCopie({ radice, home, limiti: { byteCopia: 100 } })
  const { meta, cwd } = await stretto.crea({ progetto: 'uno', cartella: repo, attivita: 'x' })
  await scrivi(cwd, 'a.dat', 'x'.repeat(60))
  await scrivi(cwd, 'b.dat', 'x'.repeat(60))
  await rifiuta(stretto.tieni(meta.id), 413, /troppo grandi/)
})

const gitFinto = async (comando, corpo) => {
  const finto = path.join(base, 'git-finto')
  await fs.writeFile(finto, `#!/bin/sh\ncase " $* " in\n*" ${comando} "*) ${corpo};;\n*) exec git "$@";;\nesac\n`, { mode: 0o755 })
  return finto
}

test('un git che ci mette troppo si ferma insieme a quello che ha avviato, e non lascia resti', { skip: SOLO_POSIX }, async () => {
  const lento = createCopie({ radice, home, git: await gitFinto('ls-tree', 'sleep 30 & wait'), limiti: { attesaMs: 300 } })
  const inizio = Date.now()
  await rifiuta(lento.crea({ progetto: 'uno', cartella: repo, attivita: 'x' }), 504, /troppo/)
  assert.ok(Date.now() - inizio < 10_000, 'non aspetta i processi figli')
  assert.deepEqual(await fs.readdir(radice), [])
})

test('un elenco di git troppo lungo si ferma, e non lascia resti', { skip: SOLO_POSIX }, async () => {
  const corto = createCopie({ radice, home, limiti: { byteElenco: 20 } })
  await rifiuta(corto.crea({ progetto: 'uno', cartella: repo, attivita: 'x' }), 413, /troppi dati/)
  assert.deepEqual(await fs.readdir(radice), [])
})

test('scartare toglie anche un albero più profondo di PATH_MAX', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  execFileSync(process.execPath, ['-e', "process.chdir(process.argv[1]); for (let i = 0; i < 6000; i++) { require('node:fs').mkdirSync('xxxxxxxxxx'); process.chdir('xxxxxxxxxx') }", cwd])
  await copie.scarta(meta.id)
  assert.deepEqual(await fs.readdir(radice), [])
})

test('scartare toglie un albero più profondo di PATH_MAX anche se in mezzo ci sono cartelle chiuse o in sola lettura', { skip: SOLO_POSIX }, async () => {
  const { meta, cwd } = await nuova()
  const costruisci = `
    const fs = require('node:fs')
    process.chdir(process.argv[1])
    for (let i = 0; i < 6000; i++) { fs.mkdirSync('xxxxxxxxxx'); fs.writeFileSync('file.txt', 'x'); process.chdir('xxxxxxxxxx') }
    for (let i = 6000; i > 0; i--) { process.chdir('..'); if (i === 5000) fs.chmodSync('xxxxxxxxxx', 0); if (i === 3000) fs.chmodSync('xxxxxxxxxx', 0o500); if (i === 100) fs.chmodSync('xxxxxxxxxx', 0o100) }
  `
  execFileSync(process.execPath, ['-e', costruisci, cwd])
  await copie.scarta(meta.id)
  assert.deepEqual(await fs.readdir(radice), [])
})

test('una copia non ancora pronta si vede nell elenco ma non si guarda né si tiene, solo si scarta', { skip: SOLO_POSIX }, async () => {
  const lenta = createCopie({ radice, home, git: await gitFinto('checkout-index', 'sleep 1; exec git "$@"') })
  const creazione = lenta.crea({ progetto: 'uno', cartella: repo, attivita: 'x' })
  let id
  for (let i = 0; i < 100 && id === undefined; i++) {
    id = (await lenta.elenco())[0]?.id
    if (id === undefined) await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.ok(id, 'la scheda c è prima che i file siano pronti')
  assert.equal((await lenta.elenco())[0].completa, false)
  await rifiuta(lenta.modifiche(id), 409, /non è ancora pronta/)
  await rifiuta(lenta.patch(id, 'a.txt'), 409, /non è ancora pronta/)
  await rifiuta(lenta.tieni(id), 409, /non è ancora pronta/)
  const { meta, cwd } = await creazione
  assert.equal(meta.id, id)
  assert.equal(meta.completa, true)
  assert.equal((await lenta.elenco())[0].completa, true)
  assert.deepEqual((await lenta.modifiche(id)).file, [])
  assert.equal(await esiste(path.join(cwd, 'a.txt')), true)
})

test('una copia rimasta a metà (preparazione interrotta) si ritrova nell elenco e si scarta', { skip: SOLO_POSIX }, async () => {
  const { meta } = await nuova()
  const scheda = path.join(radice, `${meta.id}.json`)
  await fs.writeFile(scheda, JSON.stringify({ ...JSON.parse(await fs.readFile(scheda, 'utf8')), completa: false }))
  assert.deepEqual((await copie.elenco()).map(c => [c.id, c.completa]), [[meta.id, false]])
  await rifiuta(copie.tieni(meta.id), 409, /non è ancora pronta/)
  await copie.scarta(meta.id)
  assert.deepEqual(await fs.readdir(radice), [])
})

test('scartare una copia mentre la si prepara: la scheda non risorge', { skip: SOLO_POSIX }, async () => {
  const lenta = createCopie({ radice, home, git: await gitFinto('checkout-index', 'sleep 1; exec git "$@"') })
  const creazione = lenta.crea({ progetto: 'uno', cartella: repo, attivita: 'x' })
  let id
  for (let i = 0; i < 100 && id === undefined; i++) {
    id = (await lenta.elenco())[0]?.id
    if (id === undefined) await new Promise(resolve => setTimeout(resolve, 20))
  }
  await lenta.scarta(id)
  await assert.rejects(creazione)
  assert.deepEqual(await fs.readdir(radice), [])
})

test('una scheda di prima del campo «completa» si vede nell elenco come non pronta, e si scarta', { skip: SOLO_POSIX }, async () => {
  const { meta } = await nuova()
  const scheda = path.join(radice, `${meta.id}.json`)
  const { completa, ...vecchia } = JSON.parse(await fs.readFile(scheda, 'utf8'))
  await fs.writeFile(scheda, JSON.stringify(vecchia))
  assert.deepEqual((await copie.elenco()).map(c => [c.id, c.completa]), [[meta.id, false]])
  await rifiuta(copie.modifiche(meta.id), 409, /non è ancora pronta/)
  await copie.scarta(meta.id)
  assert.deepEqual(await fs.readdir(radice), [])
})

test('apri: una copia che c’è già, solo se completa e dello stesso progetto; la stessa cartella di lavoro di prima, senza toccare niente', { skip: SOLO_POSIX }, async () => {
  const a = await nuova()
  const aperta = await copie.apri(a.meta.id, 'uno')
  assert.deepEqual([aperta.meta.id, aperta.cwd, aperta.radice, aperta.cartellaCopia], [a.meta.id, a.cwd, a.radice, a.cartellaCopia])
  assert.equal(await fs.readFile(path.join(aperta.cwd, 'a.txt'), 'utf8'), 'uno\ndue\n')
  // Con una sottocartella del repo la cartella di lavoro è quella, come alla creazione.
  await scrivi(repo, 'lavoro/x.txt', 'x\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'sottocartella')
  const dentro = await nuova({}, path.join(repo, 'lavoro'))
  assert.equal((await copie.apri(dentro.meta.id, 'uno')).cwd, dentro.cwd)
  // Di un altro progetto no, e una copia che non c'è (o un id strano) no.
  await rifiuta(copie.apri(a.meta.id, 'due'), 409, /altro progetto/)
  for (const id of ['0000000000000000', 'x', '', '../x', undefined, null, 7, {}]) await rifiuta(copie.apri(id, 'uno'), 404, /non trovata/)
  // Dopo lo scarto non si riapre più.
  await copie.scarta(a.meta.id)
  await rifiuta(copie.apri(a.meta.id, 'uno'), 404, /non trovata/)
  // Una copia di cui la scheda c'è ma la cartella no non si apre.
  const orfana = await nuova()
  await fs.rm(orfana.cartellaCopia, { recursive: true, force: true })
  await rifiuta(copie.apri(orfana.meta.id, 'uno'), 404, /non c’è più/)
  // Una copia a metà (scheda non completa) non si apre.
  const metaFile = path.join(radice, `${dentro.meta.id}.json`)
  const scheda = JSON.parse(await fs.readFile(metaFile, 'utf8'))
  await fs.writeFile(metaFile, JSON.stringify({ ...scheda, completa: false }))
  await rifiuta(copie.apri(dentro.meta.id, 'uno'), 409, /non è ancora pronta/)
})
