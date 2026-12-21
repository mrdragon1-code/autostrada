// Le differenze tra Linux e Windows (vedi `piattaforma.ts`), provate con un sistema, un ambiente, un file system e dei comandi finti:
// nessun programma vero parte, e Windows si prova anche da Linux.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { creaPiattaforma, esecutoreVero } from '../mod/server/piattaforma.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const COSTANTI = { X_OK: 1, O_NOFOLLOW: 256, O_NONBLOCK: 2048 }
const SYSTEM = 'NT AUTHORITY\\SYSTEM'
const ADMIN = 'BUILTIN\\Administrators'
/** Su Windows i programmi di sistema si lanciano con il percorso intero (Node cerca prima nella cartella corrente). */
const SYS32 = nome => `C:\\Windows\\System32\\${nome}.exe`

/** Un mondo finto: i file che esistono, i comandi lanciati (con cosa rispondere) e i file scritti. */
function mondo({ sistema = 'win32', env = {}, file = [], cartelle = [], risposte = () => ({ code: 0, stdout: '' }), casa } = {}) {
  const windows = sistema === 'win32'
  const registro = { comandi: [], avviati: [], scritture: [], tolti: [], cartelle: [], kill: [], chmod: [] }
  const esiste = new Set(file)
  const dir = new Set(cartelle)
  const info = p => (esiste.has(p) ? { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false } : dir.has(p) ? { isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false } : undefined)
  const dip = {
    os: {
      platform: () => sistema,
      homedir: () => casa ?? (windows ? 'C:\\Users\\sasha' : '/home/sasha'),
      tmpdir: () => (windows ? 'C:\\Temp' : '/tmp'),
      userInfo: () => ({ username: 'sasha' }),
      devNull: windows ? '\\\\.\\nul' : '/dev/null',
    },
    env,
    fs: {
      constants: COSTANTI,
      accessSync: p => {
        if (!esiste.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      },
      statSync: p => info(p),
      promises: {
        writeFile: async (p, dati, opz) => void registro.scritture.push({ p, dati, opz }),
        mkdir: async (p, opz) => void registro.cartelle.push({ p, opz }),
        rm: async (p, opz) => void registro.tolti.push({ p, opz }),
        lstat: async p => info(p) ?? Promise.reject(new Error('ENOENT')),
        readdir: async p => [...esiste, ...dir].filter(f => f.startsWith(`${p}\\`) && !f.slice(p.length + 1).includes('\\')).map(f => f.slice(p.length + 1)),
        chmod: async (p, modo) => void registro.chmod.push({ p, modo }),
      },
    },
    esecutore: {
      esegui: async (f, a, e, ms, cwd) => {
        registro.comandi.push({ file: f, args: a, env: e, ms, ...(cwd === undefined ? {} : { cwd }) })
        return risposte(f, a)
      },
      eseguiSync: (f, a) => {
        registro.comandi.push({ file: f, args: a })
        return risposte(f, a)
      },
      avvia: (f, a, opz) => void registro.avviati.push({ file: f, args: a, ...opz }),
    },
    kill: (pid, segnale) => void registro.kill.push({ pid, segnale }),
  }
  return { p: creaPiattaforma(dip), registro }
}

// ---------- Cartelle ----------

test('Windows: socket, dati e worktrees stanno in LOCALAPPDATA, la configurazione in APPDATA', () => {
  const { p } = mondo({ env: { LOCALAPPDATA: 'C:\\Users\\sasha\\AppData\\Local', APPDATA: 'D:\\Roaming' } })
  assert.equal(p.cartelle.dati(), 'C:\\Users\\sasha\\AppData\\Local')
  assert.equal(p.cartelle.config(), 'D:\\Roaming')
  assert.equal(p.cartelle.worktrees(), 'C:\\Users\\sasha\\AppData\\Local\\autostrada\\worktrees')
  assert.equal(p.cartelle.runtime(), 'C:\\Users\\sasha\\AppData\\Local\\autostrada\\run')
  assert.equal(p.cartelle.home(), 'C:\\Users\\sasha')
  assert.equal(p.cartelle.configOpencode(), 'C:\\Users\\sasha\\.config\\opencode')
})

test('Windows: senza le variabili si ricade sulle cartelle della casa; con un\'altra casa non valgono quelle dell\'utente vero', () => {
  const { p } = mondo({ env: {} })
  assert.equal(p.cartelle.dati(), 'C:\\Users\\sasha\\AppData\\Local')
  assert.equal(p.cartelle.config(), 'C:\\Users\\sasha\\AppData\\Roaming')
  const altra = mondo({ env: { LOCALAPPDATA: 'D:\\L', APPDATA: 'D:\\R' } }).p
  assert.equal(altra.cartelle.worktrees('C:\\prova'), 'C:\\prova\\AppData\\Local\\autostrada\\worktrees')
  assert.equal(altra.cartelle.config('C:\\prova'), 'C:\\prova\\AppData\\Roaming')
})

test('Windows: i nomi delle variabili non distinguono le maiuscole', () => {
  const { p } = mondo({ env: { localappdata: 'E:\\L' } })
  assert.equal(p.cartelle.dati(), 'E:\\L')
})

test('Linux: le cartelle sono quelle di sempre', () => {
  const { p } = mondo({ sistema: 'linux', env: { XDG_RUNTIME_DIR: '/run/user/1000' } })
  assert.equal(p.cartelle.runtime(), '/run/user/1000')
  assert.equal(p.cartelle.config(), '/home/sasha/.config')
  assert.equal(p.cartelle.dati(), '/home/sasha/.local/share')
  assert.equal(p.cartelle.worktrees(), '/home/sasha/.local/share/autostrada/worktrees')
  assert.equal(p.cartelle.worktrees('/altra'), '/altra/.local/share/autostrada/worktrees')
  assert.equal(p.cartelle.configOpencode('/altra'), '/altra/.config/opencode')
  assert.equal(mondo({ sistema: 'linux' }).p.cartelle.runtime(), '/tmp')
  assert.equal(p.claudePredefinito(), '/home/sasha/.local/bin/claude')
  assert.equal(p.claudePredefinito('/x'), '/x/.local/bin/claude')
})

test('Windows: claude sta in .local\\bin\\claude.exe della casa', () => {
  const { p } = mondo()
  assert.equal(p.claudePredefinito(), 'C:\\Users\\sasha\\.local\\bin\\claude.exe')
})

test('nullDevice, ambiente minimo e casa finta per piattaforma', () => {
  const w = mondo({ env: { Path: 'C:\\Git\\cmd', SystemRoot: 'C:\\Windows', SystemDrive: 'D:', PATHEXT: '.EXE', SECRET: 'x' } }).p
  assert.equal(w.nullDevice, '\\\\.\\nul')
  assert.deepEqual(w.ambienteSistema(), { PATH: 'C:\\Git\\cmd', SystemRoot: 'C:\\Windows', PATHEXT: '.EXE' })
  assert.equal(w.homeFinta().HOME, 'D:\\nonexistent')
  assert.equal(w.homeFinta().APPDATA, 'D:\\nonexistent')
  assert.equal(mondo({ env: { SystemRoot: 'C:\\Windows' } }).p.percorsoProgrammi(), 'C:\\Windows\\System32;C:\\Windows')
  const l = mondo({ sistema: 'linux', env: { PATH: '/opt/bin', SECRET: 'x' } }).p
  assert.equal(l.nullDevice, '/dev/null')
  assert.deepEqual(l.ambienteSistema(), { PATH: '/opt/bin' })
  assert.deepEqual(l.homeFinta(), { HOME: '/nonexistent', XDG_CONFIG_HOME: '/nonexistent' })
  assert.equal(mondo({ sistema: 'linux' }).p.percorsoProgrammi(), '/usr/local/bin:/usr/bin:/bin')
})

test('~ e ~/ si espandono sotto la casa, ~\\ solo su Windows', () => {
  const w = mondo().p
  assert.equal(w.espandiCasa('~'), 'C:\\Users\\sasha')
  assert.equal(w.espandiCasa('~/skills'), 'C:\\Users\\sasha\\skills')
  assert.equal(w.espandiCasa('~\\skills\\x', 'D:\\casa'), 'D:\\casa\\skills\\x')
  assert.equal(w.espandiCasa('~altro/x'), undefined)
  assert.equal(w.espandiCasa('C:\\x'), undefined)
  const l = mondo({ sistema: 'linux' }).p
  assert.equal(l.espandiCasa('~/skills'), '/home/sasha/skills')
  assert.equal(l.espandiCasa('~\\skills'), undefined)
  assert.equal(l.espandiCasa('~'), '/home/sasha')
})

// ---------- Percorsi ----------

test('Windows: dentroA ignora maiuscole e tipo di barra, e non si fa ingannare da prefissi simili o da ..', () => {
  const { p } = mondo()
  assert.equal(p.dentroA('C:\\Users\\x', 'c:/users/X/progetto/file.txt'), true)
  assert.equal(p.dentroA('C:\\Users\\x', 'C:\\Users\\x'), true)
  assert.equal(p.dentroA('C:\\Users\\x', 'C:\\Users\\xy\\file'), false)
  assert.equal(p.dentroA('C:\\Users\\x', 'C:\\Users\\x\\..\\y\\file'), false)
  assert.equal(p.dentroA('C:\\Users\\x', 'C:\\Users\\x\\a\\..\\b'), true)
  assert.equal(p.dentroA('C:\\Users\\x', 'D:\\Users\\x\\file'), false)
  assert.equal(p.dentroA('C:\\Users\\x\\', 'C:\\Users\\X'), true)
  assert.equal(p.dentroA('C:\\Users\\x', 'C:\\Users'), false)
  assert.equal(p.dentroA('C:\\Users\\x', 'C:\\Users\\x\\..foo'), true)
})

test('Linux: dentroA distingue le maiuscole e non si fa ingannare da prefissi simili o da ..', () => {
  const { p } = mondo({ sistema: 'linux' })
  assert.equal(p.dentroA('/home/x', '/home/x/progetto/file'), true)
  assert.equal(p.dentroA('/home/x', '/home/x'), true)
  assert.equal(p.dentroA('/home/x', '/home/X/file'), false)
  assert.equal(p.dentroA('/home/x', '/home/xy/file'), false)
  assert.equal(p.dentroA('/home/x', '/home/x/../y'), false)
  assert.equal(p.dentroA('/home/x', '/home'), false)
  assert.equal(p.dentroA('/', '/etc'), true)
})

test('normalizza: Windows toglie maiuscole e barre miste, Linux lascia le maiuscole', () => {
  const w = mondo().p
  assert.equal(w.normalizza('C:\\Users\\x'), w.normalizza('c:/users/X/'))
  assert.equal(w.normalizza('C:\\Users\\x\\a\\..\\b'), w.normalizza('c:/USERS/x/b'))
  assert.notEqual(w.normalizza('C:\\Users\\x'), w.normalizza('C:\\Users\\xy'))
  const l = mondo({ sistema: 'linux' }).p
  assert.equal(l.normalizza('/a/b/../c/'), '/a/c')
  assert.notEqual(l.normalizza('/a/B'), l.normalizza('/a/b'))
})

test('nomeSicuro: su Windows rifiuta nomi riservati, flussi, caratteri speciali e punto o spazio finale; su Linux accetta tutto', () => {
  const w = mondo().p
  for (const bene of ['nota.md', 'con-fusione.md', 'console.md', 'COM10.md', 'a b.md', 'nul2', 'lptx']) assert.equal(w.nomeSicuro(bene), true, bene)
  for (const male of ['CON', 'con.md', 'NUL.txt', 'Aux.x.y', 'prn', 'COM1', 'lpt9.md', 'COM¹', 'CONIN$', 'a:b', 'a:stream', 'a\\b', 'a*', 'a?', 'a"b', 'a<b', 'a>b', 'a|b', 'a.', 'a ', 'a\u0001']) assert.equal(w.nomeSicuro(male), false, male)
  const l = mondo({ sistema: 'linux' }).p
  for (const nome of ['CON', 'a:b', 'a.', 'nul.md']) assert.equal(l.nomeSicuro(nome), true, nome)
})

// ---------- Apertura dei file ----------

test('flagApertura: su Linux O_NOFOLLOW e O_NONBLOCK, su Windows niente', () => {
  assert.deepEqual({ ...mondo({ sistema: 'linux' }).p.flagApertura }, { senzaSeguire: 256, senzaBloccare: 2048 })
  assert.deepEqual({ ...mondo().p.flagApertura }, { senzaSeguire: 0, senzaBloccare: 0 })
})

// ---------- Programmi ----------

test('Windows: trovaEseguibile usa PATH e PATHEXT, salta i .cmd e le cartelle relative', () => {
  const { p } = mondo({
    env: { Path: 'relativo;C:\\Utili;C:\\Git\\cmd', PATHEXT: '.COM;.EXE;.BAT;.CMD' },
    file: ['C:\\Git\\cmd\\git.exe', 'C:\\Utili\\solo.cmd', 'C:\\Utili\\claude.EXE', 'relativo\\git.exe'],
  })
  assert.equal(p.trovaEseguibile('git'), 'C:\\Git\\cmd\\git.exe')
  assert.equal(p.trovaEseguibile('git.exe'), 'C:\\Git\\cmd\\git.exe')
  assert.equal(p.trovaEseguibile('solo'), undefined)
  assert.equal(p.trovaEseguibile('manca'), undefined)
  assert.equal(p.trovaEseguibile('git', { path: 'C:\\Git\\cmd', pathext: '.exe;.com' }), 'C:\\Git\\cmd\\git.exe')
})

test('Windows: senza PATHEXT valgono .com e .exe', () => {
  const { p } = mondo({ env: { PATH: 'C:\\b' }, file: ['C:\\b\\tar.exe'] })
  assert.equal(p.trovaEseguibile('tar'), 'C:\\b\\tar.exe')
})

test('Linux: trovaEseguibile vuole il bit di esecuzione e salta le cartelle relative', () => {
  const { p } = mondo({ sistema: 'linux', env: { PATH: 'relativo:/opt/bin:/usr/bin' }, file: ['/usr/bin/espeak-ng', 'relativo/espeak-ng'] })
  assert.equal(p.trovaEseguibile('espeak-ng'), '/usr/bin/espeak-ng')
  assert.equal(p.trovaEseguibile('altro'), undefined)
  assert.equal(p.trovaEseguibile('espeak-ng', { PATH: '/nulla' }), undefined)
})

// ---------- Processi ----------

test('Windows: chiudiAlbero lancia taskkill /PID n /T /F senza shell, e se fallisce ferma il processo', async () => {
  const { p, registro } = mondo({ risposte: () => ({ code: 128, stdout: '' }) })
  let fermato = 0
  p.chiudiAlbero({ pid: 4242, kill: () => ++fermato }, 'SIGTERM')
  await new Promise(r => setImmediate(r))
  assert.deepEqual(registro.comandi.map(c => [c.file, c.args]), [[SYS32('taskkill'), ['/PID', '4242', '/T', '/F']]])
  assert.equal(fermato, 1)
  assert.deepEqual(registro.kill, [])
  const bene = mondo()
  let ancora = 0
  bene.p.chiudiAlbero({ pid: 7, kill: () => ++ancora })
  bene.p.chiudiAlbero(8)
  await new Promise(r => setImmediate(r))
  assert.deepEqual(bene.registro.comandi.map(c => c.args), [['/PID', '7', '/T', '/F'], ['/PID', '8', '/T', '/F']])
  assert.equal(ancora, 0)
})

test('Windows: chiudiAlbero non tocca un processo già uscito (il suo numero può essere di un altro programma)', async () => {
  const { p, registro } = mondo()
  let fermato = 0
  p.chiudiAlbero({ pid: 99, kill: () => ++fermato, exitCode: 0, signalCode: null })
  p.chiudiAlbero({ pid: 98, kill: () => ++fermato, exitCode: null, signalCode: 'SIGKILL' })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(registro.comandi, [])
  assert.equal(fermato, 0)
  p.chiudiAlbero({ pid: 97, kill: () => ++fermato, exitCode: null, signalCode: null })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(registro.comandi.map(c => c.args), [['/PID', '97', '/T', '/F']])
})

test('Linux: chiudiAlbero manda il segnale al gruppo (pid negativo), o solo al processo con gruppo: false', () => {
  const { p, registro } = mondo({ sistema: 'linux' })
  p.chiudiAlbero(100)
  p.chiudiAlbero({ pid: 200, kill: () => assert.fail('si usa il gruppo') }, 'SIGTERM')
  assert.deepEqual(registro.kill, [{ pid: -100, segnale: 'SIGKILL' }, { pid: -200, segnale: 'SIGTERM' }])
  const visti = []
  p.chiudiAlbero({ pid: 300, kill: s => visti.push(s) }, 'SIGTERM', { gruppo: false })
  p.chiudiAlbero({ pid: undefined, kill: s => visti.push(s) }, 'SIGKILL')
  assert.deepEqual(visti, ['SIGTERM', 'SIGKILL'])
  assert.equal(registro.kill.length, 2)
  assert.deepEqual(registro.comandi, [])
})

test('Linux: un errore del segnale arriva a chi chiama', () => {
  const l = creaPiattaforma({ os: { platform: () => 'linux', homedir: () => '/h', tmpdir: () => '/tmp', userInfo: () => ({ username: 'u' }), devNull: '/dev/null' }, kill: () => { throw Object.assign(new Error('x'), { code: 'ESRCH' }) } })
  assert.throws(() => l.chiudiAlbero(5), { code: 'ESRCH' })
})

test('opzioni dei figli e segnali graduali per piattaforma', () => {
  assert.deepEqual({ ...mondo({ sistema: 'linux' }).p.opzioniFiglio }, { detached: true, windowsHide: true })
  assert.deepEqual({ ...mondo().p.opzioniFiglio }, { detached: false, windowsHide: true })
  assert.equal(mondo({ sistema: 'linux' }).p.segnaliGraduali, true)
  assert.equal(mondo().p.segnaliGraduali, false)
})

test('alberoVivo: il segnale 0 al gruppo su Linux, al processo su Windows; EPERM vuol dire vivo', () => {
  const l = mondo({ sistema: 'linux' })
  assert.equal(l.p.alberoVivo(10), true)
  assert.deepEqual(l.registro.kill, [{ pid: -10, segnale: 0 }])
  const w = mondo()
  assert.equal(w.p.alberoVivo(10), true)
  assert.deepEqual(w.registro.kill, [{ pid: 10, segnale: 0 }])
  const errore = codice => creaPiattaforma({ kill: () => { throw Object.assign(new Error(codice), { code: codice }) } })
  assert.equal(errore('EPERM').alberoVivo(1), true)
  assert.equal(errore('ESRCH').alberoVivo(1), false)
})

test('rimuoviForzato su Windows toglie la sola lettura a tutto l\'albero e poi lo toglie; su Linux chmod e rm senza shell', async () => {
  const w = mondo({ cartelle: ['C:\\c', 'C:\\c\\sotto'], file: ['C:\\c\\a.txt', 'C:\\c\\sotto\\b.txt'] })
  await w.p.rimuoviForzato('C:\\c')
  assert.deepEqual(w.registro.chmod.map(c => [c.p, c.modo]).sort(), [['C:\\c', 0o777], ['C:\\c\\a.txt', 0o666], ['C:\\c\\sotto', 0o777], ['C:\\c\\sotto\\b.txt', 0o666]])
  assert.deepEqual(w.registro.tolti.map(t => [t.p, t.opz.recursive, t.opz.force]), [['C:\\c', true, true]])
  const l = mondo({ sistema: 'linux', env: { PATH: '/bin' } })
  await l.p.rimuoviForzato('/tmp/x')
  assert.deepEqual(l.registro.comandi.map(c => [c.file, c.args, c.env]), [['chmod', ['-R', 'u+rwX', '--', '/tmp/x'], { PATH: '/bin' }], ['rm', ['-rf', '--', '/tmp/x'], { PATH: '/bin' }]])
  assert.deepEqual(l.registro.comandi.map(c => c.ms), [10 * 60_000, 10 * 60_000], 'rm su un albero grande non si ferma a 20 s')
  const rotto = mondo({ sistema: 'linux', risposte: f => ({ code: f === 'rm' || f === process.execPath ? 1 : 0, stdout: '' }) })
  await assert.rejects(rotto.p.rimuoviForzato('/tmp/x'), /non riesco a togliere/)
  const profondo = mondo({ sistema: 'linux', risposte: f => ({ code: f === 'rm' ? 1 : 0, stdout: '' }) })
  await profondo.p.rimuoviForzato('/tmp/x')
  assert.deepEqual(profondo.registro.comandi.map(c => c.file), ['chmod', 'rm', process.execPath], 'se rm non riesce, si scende un livello alla volta')
})

test('rimuoviForzato: se rm non riesce, un albero più profondo di PATH_MAX con cartelle chiuse si toglie lo stesso', { skip: process.platform === 'win32' }, async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'profondo-'))
  const costruisci = `
    const fs = require('node:fs')
    process.chdir(process.argv[1])
    for (let i = 0; i < 6000; i++) { fs.mkdirSync('xxxxxxxxxx'); fs.writeFileSync('file.txt', 'x'); process.chdir('xxxxxxxxxx') }
    for (let i = 6000; i > 0; i--) { process.chdir('..'); if (i === 5000) fs.chmodSync('xxxxxxxxxx', 0); if (i === 3000) fs.chmodSync('xxxxxxxxxx', 0o500) }
  `
  execFileSync(process.execPath, ['-e', costruisci, base])
  const p = creaPiattaforma({ esecutore: { ...esecutoreVero, esegui: (f, a, e, ms, cwd) => (f === 'rm' || f === 'chmod' ? Promise.resolve({ code: 1, stdout: '' }) : esecutoreVero.esegui(f, a, e, ms, cwd)) } })
  await p.rimuoviForzato(base)
  await assert.rejects(fs.stat(base), { code: 'ENOENT' })
})

// ---------- Browser e cartelle ----------

test('Windows: il browser si apre con rundll32, l\'indirizzo è un solo argomento e niente cmd', () => {
  const { p, registro } = mondo()
  assert.equal(p.apriBrowser('http://127.0.0.1:47400/?c=abc_DEF-1'), true)
  assert.deepEqual(registro.avviati, [{ file: SYS32('rundll32'), args: ['url.dll,FileProtocolHandler', 'http://127.0.0.1:47400/?c=abc_DEF-1'], detached: false }])
  for (const cattivo of ['calc.exe', 'C:\\Windows\\System32\\calc.exe', 'file:///C:/x', 'javascript:alert(1)', 'http://a/ & calc', 'http://a/"b', 'http://a/|b', 'http://a/^b', '']) {
    assert.equal(p.apriBrowser(cattivo), false, cattivo)
  }
  assert.equal(registro.avviati.length, 1)
  assert.ok(!registro.avviati.some(a => a.file.toLowerCase().includes('cmd')))
  const altro = mondo({ env: { systemroot: 'D:\\WIN' } })
  altro.p.apriBrowser('https://a.it/')
  assert.equal(altro.registro.avviati[0].file, 'D:\\WIN\\System32\\rundll32.exe')
})

test('Linux: il browser si apre con xdg-open staccato', () => {
  const { p, registro } = mondo({ sistema: 'linux' })
  assert.equal(p.apriBrowser('http://127.0.0.1:1/?c=x'), true)
  assert.deepEqual(registro.avviati, [{ file: 'xdg-open', args: ['http://127.0.0.1:1/?c=x'], detached: true }])
})

test('apriCartella: su Windows solo una cartella assoluta che esiste; su Linux xdg-open', () => {
  const w = mondo({ cartelle: ['C:\\Mie cose & altre'], file: ['C:\\x.exe'] })
  assert.equal(w.p.apriCartella('C:\\Mie cose & altre'), true)
  assert.deepEqual(w.registro.avviati, [{ file: SYS32('rundll32'), args: ['url.dll,FileProtocolHandler', 'C:\\Mie cose & altre'], detached: false }])
  assert.equal(w.p.apriCartella('C:\\x.exe'), false)
  assert.equal(w.p.apriCartella('C:\\manca'), false)
  assert.equal(w.p.apriCartella('relativa'), false)
  assert.equal(w.registro.avviati.length, 1)
  const l = mondo({ sistema: 'linux' })
  assert.equal(l.p.apriCartella('/home/x'), true)
  assert.deepEqual(l.registro.avviati, [{ file: 'xdg-open', args: ['/home/x'], detached: true }])
})

test('comando per accendere il sito', () => {
  assert.equal(mondo({ sistema: 'linux' }).p.comandoAvvioSito, 'systemctl --user start autostrada-sito')
  assert.equal(mondo().p.comandoAvvioSito, 'autostrada-sito --avvia')
})

// ---------- Permessi privati ----------

test('Windows: scriviPrivato crea il file vuoto, lo restringe con icacls e solo dopo ci scrive', async () => {
  const { p, registro } = mondo({ env: { USERNAME: 'sasha' } })
  await p.scriviPrivato('C:\\segreti\\k.key', 'chiave')
  assert.deepEqual(registro.comandi.map(c => [c.file, c.args]), [[SYS32('icacls'), ['C:\\segreti\\k.key', '/inheritance:r', '/grant:r', 'sasha:F']]])
  assert.deepEqual(registro.scritture.map(s => [s.p, s.dati]), [['C:\\segreti\\k.key', ''], ['C:\\segreti\\k.key', 'chiave']])
})

test('Windows: se icacls fallisce scriviPrivato dà errore, toglie il file e il contenuto non è mai scritto', async () => {
  const { p, registro } = mondo({ env: { USERNAME: 'sasha' }, risposte: () => ({ code: 5, stdout: '' }) })
  await assert.rejects(p.scriviPrivato('C:\\segreti\\k.key', 'chiave'), /non riesco a rendere privato/)
  assert.ok(!registro.scritture.some(s => s.dati === 'chiave'))
  assert.deepEqual(registro.tolti.map(t => t.p), ['C:\\segreti\\k.key'])
})

test('Windows: creaCartellaPrivata restringe la cartella (e quello che ci nasce) e se icacls fallisce dà errore', async () => {
  const { p, registro } = mondo({ env: { USERNAME: 'sasha' } })
  await p.creaCartellaPrivata('C:\\run')
  assert.deepEqual(registro.comandi.map(c => c.args), [['C:\\run', '/inheritance:r', '/grant:r', 'sasha:(OI)(CI)F']])
  const rotto = mondo({ risposte: () => ({ code: 1, stdout: '' }) })
  await assert.rejects(rotto.p.creaCartellaPrivata('C:\\run'), /non riesco a rendere privato/)
})

test('Linux: scriviPrivato e creaCartellaPrivata usano 0o600 e 0o700 senza icacls', async () => {
  const { p, registro } = mondo({ sistema: 'linux' })
  await p.scriviPrivato('/x/k', 'chiave')
  await p.creaCartellaPrivata('/x/d')
  assert.deepEqual(registro.scritture.map(s => [s.p, s.dati, s.opz]), [['/x/k', 'chiave', { mode: 0o600 }]])
  assert.deepEqual(registro.cartelle, [{ p: '/x/d', opz: { recursive: true, mode: 0o700 } }])
  assert.deepEqual(registro.comandi, [])
})

const icacls = (file, ...ace) => `${file} ${ace[0]}\n${ace.slice(1).map(a => `${' '.repeat(file.length + 1)}${a}`).join('\n')}\n\nSuccessfully processed 1 files; Failed processing 0 files\n`
const FILE = 'C:\\segreti\\k.key'
const verifica = (uscita, modo, env = { USERNAME: 'sasha' }) => mondo({ env, risposte: () => ({ code: 0, stdout: uscita }) }).p.verificaPrivato(FILE, { uid: 0, mode: 0 }, modo)

test('Windows: verificaPrivato accetta solo l\'utente, SYSTEM e gli amministratori', async () => {
  assert.equal(await verifica(icacls(FILE, `${SYSTEM}:(F)`, `${ADMIN}:(F)`, 'PC\\sasha:(F)')), undefined)
  assert.equal(await verifica(icacls(FILE, 'sasha:(F)')), undefined)
  assert.equal(await verifica(icacls(FILE, `${ADMIN}:(I)(F)`, `${SYSTEM}:(I)(F)`, 'DOM\\SASHA:(I)(M)')), undefined)
  assert.equal(await verifica(icacls(FILE, 'BUILTIN\\Amministratori:(F)', 'NT AUTHORITY\\Sistema:(F)', 'PC\\sasha:(F)')), undefined)
  assert.equal(await verifica(icacls(FILE, 'S-1-5-18:(F)', 'S-1-5-32-544:(F)', 'PC\\sasha:(F)')), undefined, 'SYSTEM e Administrators scritti come SID')
  assert.equal(await verifica(icacls('C:\\segreti\\k.key', 'PC\\sasha:(F)').replace('C:\\segreti\\k.key', 'c:\\SEGRETI\\K.KEY')), undefined, 'il percorso in testa alla prima riga non conta come utente')
})

test('Windows: verificaPrivato rifiuta Everyone, Users, Authenticated Users e chiunque altro', async () => {
  for (const altro of ['Everyone:(R)', 'BUILTIN\\Users:(RX)', 'NT AUTHORITY\\Authenticated Users:(M)', 'PC\\mario:(F)', 'S-1-5-21-1-2-3-1001:(F)', 'S-1-5-18x:(F)', 'S-1-5-32-545:(F)']) {
    assert.equal(await verifica(icacls(FILE, 'PC\\sasha:(F)', altro)), 'esposto', altro)
    assert.equal(await verifica(icacls(FILE, altro, 'PC\\sasha:(F)')), 'esposto', altro)
  }
})

test('Windows: in scrittura una lettura da parte di altri è tollerata, un diritto di modifica no; DENY non dà accesso', async () => {
  const lettore = icacls(FILE, 'PC\\sasha:(F)', 'BUILTIN\\Users:(RX)')
  assert.equal(await verifica(lettore, 'scrittura'), undefined)
  assert.equal(await verifica(lettore, 'lettura'), 'esposto')
  for (const diritto of ['BUILTIN\\Users:(M)', 'BUILTIN\\Users:(I)(F)', 'Everyone:(OI)(CI)(RX,W)', 'Everyone:(WDAC)']) {
    assert.equal(await verifica(icacls(FILE, 'PC\\sasha:(F)', diritto), 'scrittura'), 'esposto', diritto)
  }
  assert.equal(await verifica(icacls(FILE, 'PC\\sasha:(F)', 'Everyone:(DENY)(W)'), 'scrittura'), undefined)
})

test('Windows: se icacls non risponde o non si capisce, il file non è verificabile', async () => {
  const fallito = await mondo({ risposte: () => ({ code: 5, stdout: '' }) }).p.verificaPrivato(FILE, { uid: 0, mode: 0 })
  assert.equal(fallito, 'non-verificabile')
  assert.equal(await verifica('niente di leggibile\n'), 'non-verificabile')
  assert.equal(await verifica(''), 'non-verificabile')
  const nonParte = creaPiattaforma({ os: { platform: () => 'win32', homedir: () => 'C:\\u', tmpdir: () => 'C:\\t', userInfo: () => ({ username: 'u' }), devNull: 'NUL' }, env: {}, esecutore: { esegui: () => Promise.reject(new Error('manca')), eseguiSync: () => ({ code: null, stdout: '' }), avvia: () => undefined } })
  assert.equal(await nonParte.verificaPrivato(FILE, { uid: 0, mode: 0 }), 'non-verificabile')
})

test('Windows: la versione sincrona dà lo stesso giudizio e chiama icacls con il solo percorso', () => {
  const { p, registro } = mondo({ env: { USERNAME: 'sasha' }, risposte: () => ({ code: 0, stdout: icacls(FILE, 'PC\\sasha:(F)', 'Everyone:(R)') }) })
  assert.equal(p.verificaPrivatoSync(FILE, { uid: 0, mode: 0 }), 'esposto')
  assert.deepEqual(registro.comandi, [{ file: SYS32('icacls'), args: [FILE] }])
})

test('Linux: verificaPrivato guarda proprietario e permessi, senza icacls', { skip: SOLO_POSIX }, async () => {
  const { p, registro } = mondo({ sistema: 'linux' })
  const mio = process.getuid()
  assert.equal(await p.verificaPrivato('/k', { uid: mio, mode: 0o100600 }), undefined)
  assert.equal(await p.verificaPrivato('/k', { uid: mio, mode: 0o100640 }), 'esposto')
  assert.equal(await p.verificaPrivato('/k', { uid: mio, mode: 0o100604 }), 'esposto')
  assert.equal(await p.verificaPrivato('/k', { uid: mio + 1, mode: 0o100600 }), 'non-tuo')
  assert.equal(p.verificaPrivatoSync('/k', { uid: mio, mode: 0o100644 }, 'scrittura'), undefined)
  assert.equal(p.verificaPrivatoSync('/k', { uid: mio, mode: 0o100664 }, 'scrittura'), 'esposto')
  assert.equal(p.verificaPrivatoSync('/k', { uid: mio, mode: 0o100602 }, 'scrittura'), 'esposto')
  assert.equal(p.verificaPrivatoSync('/k', { uid: mio + 1, mode: 0o100600 }, 'scrittura'), 'non-tuo')
  assert.deepEqual(registro.comandi, [])
})

test('il rimedio suggerito: chmod su Linux, icacls su Windows', () => {
  assert.equal(mondo({ sistema: 'linux' }).p.rimedioPrivato('/k'), 'chmod 600')
  assert.equal(mondo({ env: { USERNAME: 'sasha' } }).p.rimedioPrivato(FILE), `icacls "${FILE}" /inheritance:r /grant:r "sasha:F"`)
})

// ---------- Con il sistema vero ----------

test('con il sistema vero: la piattaforma predefinita è quella in cui gira', async () => {
  const { piattaforma } = await import('../mod/server/piattaforma.ts')
  assert.equal(piattaforma.windows, process.platform === 'win32')
  assert.equal(piattaforma.nullDevice, os.devNull)
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'piatt-'))
  try {
    const file = path.join(dir, 'chiave')
    await piattaforma.scriviPrivato(file, 'x')
    assert.equal(await fs.readFile(file, 'utf8'), 'x')
    if (process.platform !== 'win32') assert.equal((await fs.stat(file)).mode & 0o777, 0o600)
    assert.equal(await piattaforma.verificaPrivato(file, await fs.lstat(file)), undefined)
    await fs.chmod(file, 0o644)
    if (process.platform !== 'win32') assert.equal(await piattaforma.verificaPrivato(file, await fs.lstat(file)), 'esposto')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
