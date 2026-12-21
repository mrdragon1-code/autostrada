// I canali privati del sito (vedi `canale.ts`): gli indirizzi per piattaforma, il token di sessione che ogni connessione deve
// mostrare (su Windows sempre, qui anche su Linux con un socket Unix), e i tre client che lo mandano. Windows si prova da Linux
// con una piattaforma finta: nessuna named pipe vera, e `icacls` finto.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { creaCanali } from '../mod/server/canale.ts'
import { impostazioni } from '../mod/server/lancio.ts'
import { creaPiattaforma } from '../mod/server/piattaforma.ts'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const SERVER = path.join(import.meta.dirname, '..', 'mod', 'server')
const TOKEN_A = 'a'.repeat(64)
const TOKEN_B = 'b'.repeat(64)

/** Una cartella per prova, tolta alla fine. */
async function inCartella(prova) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canale-')))
  try {
    return await prova(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** Una piattaforma finta: `icacls` non c'è, e dice che i file sono privati (o, con `esposto`, che li legge anche Everyone). */
function finta({ sistema = 'win32', env = {}, esposto = false } = {}) {
  const windows = sistema === 'win32'
  const acl = percorso => `${path.win32.normalize(percorso)} PC\\sasha:(F)\n${esposto ? '                      Everyone:(R)\n' : ''}\nElaborati 1 file.\n`
  return creaPiattaforma({
    os: {
      platform: () => sistema,
      homedir: () => (windows ? 'C:\\Users\\sasha' : '/home/sasha'),
      tmpdir: () => (windows ? 'C:\\Temp' : '/tmp'),
      userInfo: () => ({ username: 'sasha' }),
      devNull: windows ? '\\\\.\\nul' : '/dev/null',
    },
    env,
    esecutore: {
      esegui: async () => ({ code: 0, stdout: '' }),
      eseguiSync: (_file, args) => ({ code: 0, stdout: acl(args[0]) }),
      avvia: () => undefined,
    },
  })
}

/** Un client: scrive quello che gli si dice appena si collega e restituisce ciò che riceve fino alla chiusura. */
const alCanale = (indirizzo, scrivi = '', { chiudiTu = false } = {}) =>
  new Promise((resolve, reject) => {
    const conn = net.connect(indirizzo)
    let ricevuto = ''
    conn.setEncoding('utf8')
    conn.on('connect', () => {
      if (scrivi !== '') conn.write(scrivi)
      if (chiudiTu) conn.end()
    })
    conn.on('data', parte => (ricevuto += parte))
    conn.on('error', reject)
    conn.on('close', () => resolve(ricevuto))
  })

/** Un canale con token: il gestore risponde `ciao <quello che arriva dopo il token>` a ogni riga e conta le connessioni accettate. */
async function conCanale(dir, prova, { canali = creaCanali(), nome = 's.sock', attesaTokenMs = 200 } = {}) {
  const indirizzo = path.join(dir, nome)
  const fileToken = path.join(dir, 'token')
  const accettate = []
  const canale = await canali.apri(
    indirizzo,
    conn => {
      accettate.push(conn)
      conn.setEncoding('utf8')
      conn.on('error', () => undefined)
      conn.on('data', riga => conn.write(`ciao ${riga}`))
    },
    { richiediToken: true, fileToken, attesaTokenMs },
  )
  try {
    return await prova({ indirizzo, fileToken, accettate, canale, canali, token: () => fs.readFileSync(fileToken, 'utf8') })
  } finally {
    canale.chiudi()
  }
}

// ---------- Indirizzi ----------

test('Linux: gli indirizzi sono quelli di sempre, con le variabili che li cambiano', () => {
  const p = finta({ sistema: 'linux', env: { XDG_RUNTIME_DIR: '/run/user/1000' } })
  assert.equal(p.canale('codici'), '/run/user/1000/autostrada.sock')
  assert.equal(p.canale('sessioni'), '/run/user/1000/autostrada.sock.mod')
  assert.equal(p.canale('approva'), '/run/user/1000/autostrada-approva.sock')

  const senza = finta({ sistema: 'linux' })
  assert.equal(senza.canale('codici'), '/tmp/autostrada.sock')

  const dichiarato = finta({ sistema: 'linux', env: { XDG_RUNTIME_DIR: '/run/user/1000', AUTOSTRADA_SOCKET: '/x/s.sock' } })
  assert.deepEqual(['codici', 'sessioni', 'approva'].map(n => dichiarato.canale(n)), ['/x/s.sock', '/x/s.sock.mod', '/x/s.sock.approva'])

  const approva = finta({ sistema: 'linux', env: { AUTOSTRADA_SOCKET: '/x/s.sock', AUTOSTRADA_APPROVA_SOCKET: '/y/a.sock' } })
  assert.equal(approva.canale('approva'), '/y/a.sock')
  assert.equal(creaCanali(p, {}).richiediToken, false, 'su Linux il token non serve')
  assert.equal(creaCanali(p, { AUTOSTRADA_CANALE_TOKEN: '1' }).richiediToken, true)
})

test('Windows: gli indirizzi sono named pipe col nome dell utente, e il token sta accanto allo stato', () => {
  const p = finta({ env: { USERNAME: 'DOM user-1', LOCALAPPDATA: 'C:\\Users\\sasha\\AppData\\Local' } })
  assert.equal(p.canale('codici'), '\\\\.\\pipe\\autostrada-DOM_user_1-codici')
  assert.equal(p.canale('sessioni'), '\\\\.\\pipe\\autostrada-DOM_user_1-codici.mod')
  assert.equal(p.canale('approva'), '\\\\.\\pipe\\autostrada-DOM_user_1-approva')
  const token = n => p.fileToken(p.canale(n))
  assert.equal(token('codici'), 'C:\\Users\\sasha\\AppData\\Local\\autostrada\\run\\autostrada-codici.token')
  assert.equal(token('sessioni'), 'C:\\Users\\sasha\\AppData\\Local\\autostrada\\run\\autostrada-codici.mod.token')
  assert.equal(token('approva'), 'C:\\Users\\sasha\\AppData\\Local\\autostrada\\run\\autostrada-approva.token')

  const dichiarato = finta({ env: { AUTOSTRADA_SOCKET: '\\\\.\\pipe\\prova' } })
  assert.equal(dichiarato.canale('approva'), '\\\\.\\pipe\\prova.approva')
  assert.match(dichiarato.fileToken('\\\\.\\pipe\\prova'), /autostrada-prova-[0-9a-f]{8}\.token$/)
  assert.equal(creaCanali(p, {}).richiediToken, true, 'su Windows il token è sempre richiesto')
})

// ---------- Il token ----------

test('il token giusto apre il canale: quello che segue la riga arriva al gestore, nello stesso pacchetto o dopo', { skip: SOLO_POSIX }, async () => {
  await inCartella(dir =>
    conCanale(dir, async ({ indirizzo, token, accettate }) => {
      assert.match(token(), /^[0-9a-f]{64}$/)
      assert.equal(await alCanaleFino(indirizzo, `${token()}\nuno\n`, 'ciao uno\n'), 'ciao uno\n')
      assert.equal(await alCanaleFino(indirizzo, `${token()}\n`, 'ciao due\n', 'due\n'), 'ciao due\n')
      assert.equal(accettate.length, 2)
    }),
  )
})

/** Come `alCanale`, ma si ferma appena arriva `attesa` (il gestore tiene aperta la connessione); se c'è `dopo`, lo scrive 50 ms più tardi. */
function alCanaleFino(indirizzo, scrivi, attesa, dopo) {
  return new Promise((resolve, reject) => {
    const conn = net.connect(indirizzo)
    let ricevuto = ''
    conn.setEncoding('utf8')
    conn.on('connect', () => {
      conn.write(scrivi)
      if (dopo !== undefined) setTimeout(() => conn.write(dopo), 50)
    })
    conn.on('data', parte => {
      ricevuto += parte
      if (ricevuto.length >= attesa.length) {
        conn.destroy()
        resolve(ricevuto)
      }
    })
    conn.on('error', reject)
    conn.on('close', () => resolve(ricevuto))
  })
}

test('senza il token giusto la connessione si chiude subito, senza risposta e senza che il gestore la veda', { skip: SOLO_POSIX }, async () => {
  await inCartella(dir =>
    conCanale(dir, async ({ indirizzo, token, accettate }) => {
      const giusto = token()
      const sbagliato = `${giusto.slice(0, 63)}${giusto.endsWith('0') ? '1' : '0'}`
      const casi = {
        errato: `${sbagliato}\nuno\n`,
        'tutto un altro': `${TOKEN_B}\nuno\n`,
        assente: '{"run":"x","tool":"Bash","etichetta":"ls"}\n',
        vuoto: '\nuno\n',
        'troppo corto': `${giusto.slice(0, 63)}\nuno\n`,
        'troppo lungo': `${giusto}0\nuno\n`,
        'lunghissimo': `${'a'.repeat(5000)}\n`,
        'senza fine riga e troppo lungo': 'a'.repeat(5000),
        'giusto ma senza fine riga': giusto,
        maiuscole: `${giusto.toUpperCase()}\nuno\n`,
        'spazio davanti': ` ${giusto}\nuno\n`,
        'spazio dietro': `${giusto} \nuno\n`,
        'a capo di Windows': `${giusto}\r\nuno\n`,
        'riga vuota prima': `\n${giusto}\nuno\n`,
      }
      for (const [nome, scrivi] of Object.entries(casi)) assert.equal(await alCanale(indirizzo, scrivi, { chiudiTu: nome === 'giusto ma senza fine riga' }), '', nome)
      assert.equal(await alCanale(indirizzo), '', 'un client muto viene scollegato dopo il tempo breve')
      assert.equal(accettate.length, 0, 'nessuna è arrivata al gestore')
      assert.equal(await alCanaleFino(indirizzo, `${giusto}\nuno\n`, 'ciao uno\n'), 'ciao uno\n', 'e il canale funziona ancora per chi ha il token')
    }),
  )
})

test('il token a pezzi arriva intero; uno alla volta, un byte ogni tanto, non tiene la connessione aperta', { skip: SOLO_POSIX }, async () => {
  await inCartella(async dir => {
    await conCanale(dir, async ({ indirizzo, token, accettate }) => {
      const giusto = token()
      const conn = net.connect(indirizzo)
      conn.setEncoding('utf8')
      let ricevuto = ''
      conn.on('data', parte => (ricevuto += parte))
      conn.on('error', () => undefined)
      await new Promise(resolve => conn.once('connect', resolve))
      for (const pezzo of [giusto.slice(0, 1), giusto.slice(1, 40), giusto.slice(40), '\nuno\n']) {
        conn.write(pezzo)
        await new Promise(resolve => setTimeout(resolve, 30))
      }
      await new Promise(resolve => setTimeout(resolve, 50))
      conn.destroy()
      assert.equal(ricevuto, 'ciao uno\n')
      assert.equal(accettate.length, 1)

      const lento = net.connect(indirizzo)
      lento.on('error', () => undefined)
      await new Promise(resolve => lento.once('connect', resolve))
      const chiusa = new Promise(resolve => lento.once('close', resolve))
      const inizio = Date.now()
      const goccia = setInterval(() => lento.write(giusto.slice(0, 1)), 80)
      await chiusa
      clearInterval(goccia)
      assert.ok(Date.now() - inizio < 1000, 'chiusa dopo il tempo del token, anche se ogni pezzo arriva in tempo')
      assert.equal(accettate.length, 1)
    })
  })
})

test('un file del token rimasto o un collegamento messo al suo posto non si riempie: il file è nuovo e privato', { skip: SOLO_POSIX }, async () => {
  await inCartella(async dir => {
    const bersaglio = path.join(dir, 'bersaglio')
    fs.writeFileSync(bersaglio, 'intatto')
    const file = path.join(dir, 'token')
    fs.symlinkSync(bersaglio, file)
    await conCanale(dir, async ({ token }) => {
      assert.equal(fs.readFileSync(bersaglio, 'utf8'), 'intatto', 'il collegamento non si segue')
      assert.equal(fs.lstatSync(file).isSymbolicLink(), false)
      assert.match(token(), /^[0-9a-f]{64}$/)
    })
    fs.writeFileSync(file, TOKEN_A, { mode: 0o644 })
    fs.chmodSync(file, 0o644)
    await conCanale(dir, async ({ token }) => {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'un file largo lasciato da prima non resta largo')
      assert.notEqual(token(), TOKEN_A)
    })
  })
})

test('il file del token è nuovo a ogni avvio, privato, e sparisce alla chiusura', { skip: SOLO_POSIX }, async () => {
  await inCartella(async dir => {
    let primo
    await conCanale(dir, async ({ fileToken, canale }) => {
      primo = fs.readFileSync(fileToken, 'utf8')
      assert.equal(canale.fileToken, fileToken)
      assert.equal(fs.statSync(fileToken).mode & 0o777, 0o600)
    })
    assert.equal(fs.existsSync(path.join(dir, 'token')), false, 'il file sparisce alla chiusura')
    assert.equal(fs.existsSync(path.join(dir, 's.sock')), false)
    await conCanale(dir, async ({ token }) => assert.notEqual(token(), primo, 'un token nuovo a ogni avvio'))
  })
})

test('senza token richiesto il canale parla come sempre e non scrive nessun file', { skip: SOLO_POSIX }, async () => {
  await inCartella(async dir => {
    const indirizzo = path.join(dir, 's.sock')
    const canale = await creaCanali().apri(indirizzo, conn => conn.end('ciao\n'))
    try {
      assert.equal(canale.fileToken, undefined)
      assert.equal(await alCanale(indirizzo), 'ciao\n')
      assert.equal(fs.statSync(indirizzo).mode & 0o777, 0o600)
    } finally {
      canale.chiudi()
    }
    assert.equal(fs.existsSync(indirizzo), false)
  })
})

test('un secondo sito sullo stesso indirizzo non parte e non tocca il token del primo', { skip: SOLO_POSIX }, async () => {
  await inCartella(async dir => {
    for (const [nome, canali] of [['Linux', creaCanali()], ['Windows', creaCanali(finta())]]) {
      await conCanale(
        dir,
        async ({ indirizzo, fileToken, token }) => {
          const prima = token()
          await assert.rejects(() => canali.apri(indirizzo, () => undefined, { richiediToken: true, fileToken }), /un altro sito ascolta già su questo socket/, nome)
          assert.equal(token(), prima, `${nome}: il token di chi ascolta già non si riscrive`)
          assert.equal(await alCanaleFino(indirizzo, `${prima}\nuno\n`, 'ciao uno\n'), 'ciao uno\n', `${nome}: il primo funziona ancora`)
        },
        { canali, nome: `${nome}.sock` },
      )
    }
  })
})

test('Windows (finto): si ascolta senza permessi da guardare, il token si scrive col file privato e la chiusura non toglie altro', { skip: SOLO_POSIX }, async () => {
  await inCartella(async dir => {
    const canali = creaCanali(finta())
    assert.equal(canali.richiediToken, true)
    await conCanale(
      dir,
      async ({ indirizzo, token, accettate }) => {
        assert.match(token(), /^[0-9a-f]{64}$/)
        assert.equal(await alCanale(indirizzo, `${TOKEN_A}\nuno\n`), '')
        assert.equal(accettate.length, 0)
        assert.equal(await alCanaleFino(indirizzo, `${token()}\nuno\n`, 'ciao uno\n'), 'ciao uno\n')
        canali.puliscimi(indirizzo)
        assert.equal(fs.existsSync(indirizzo), true, 'su una pipe non c è un file da togliere')
      },
      { canali },
    )
  })
})

// ---------- Chi si collega ----------

test('il client legge il token solo da un file privato e valido', { skip: SOLO_POSIX }, async () => {
  await inCartella(async dir => {
    const file = path.join(dir, 'token')
    const canali = creaCanali()
    fs.writeFileSync(file, `${TOKEN_A}\n`, { mode: 0o600 })
    assert.equal(canali.leggiToken('x', file), TOKEN_A)
    assert.equal(canali.leggiToken('x'), undefined, 'senza file e senza richiesta non c è token')

    fs.chmodSync(file, 0o640)
    assert.throws(() => canali.leggiToken('x', file), /non è privato/)
    fs.chmodSync(file, 0o644)
    assert.throws(() => canali.leggiToken('x', file), /non è privato/)
    fs.chmodSync(file, 0o600)
    for (const contenuto of ['', 'abc', 'g'.repeat(64), `${TOKEN_A}0`, `${TOKEN_A}\n${TOKEN_B}`]) {
      fs.writeFileSync(file, contenuto)
      assert.throws(() => canali.leggiToken('x', file), /non è valido/, JSON.stringify(contenuto))
    }
    fs.rmSync(file)
    assert.throws(() => canali.leggiToken('x', file), /manca il file del token/)
    fs.mkdirSync(file)
    assert.throws(() => canali.leggiToken('x', file), /manca il file del token/, 'una cartella non è un token')
    fs.rmdirSync(file)
    fs.symlinkSync(path.join(dir, 'altro'), file)
    fs.writeFileSync(path.join(dir, 'altro'), TOKEN_A, { mode: 0o600 })
    assert.throws(() => canali.leggiToken('x', file), /manca il file del token/, 'un collegamento non si segue')

    const richiesto = creaCanali(creaPiattaforma(), { AUTOSTRADA_CANALE_TOKEN: '1' })
    assert.throws(() => richiesto.leggiToken(path.join(dir, 'non-esiste.sock')), /manca il file del token/)
  })
})

test('Windows (finto): su un indirizzo rimasto da un sito morto la pipe non si libera da fuori: listen dice che è occupata e il token non si scrive', { skip: SOLO_POSIX }, async () => {
  await inCartella(async dir => {
    const indirizzo = path.join(dir, 'rimasto.sock')
    const morto = spawn(process.execPath, ['-e', "require('node:net').createServer().listen(process.argv[1], () => console.log('pronto'))", indirizzo], { stdio: ['ignore', 'pipe', 'inherit'] })
    await new Promise(resolve => morto.stdout.once('data', resolve))
    morto.kill('SIGKILL')
    await new Promise(resolve => morto.once('exit', resolve))
    const fileToken = path.join(dir, 'token')
    await assert.rejects(() => creaCanali(finta()).apri(indirizzo, () => undefined, { fileToken }), /un altro sito ascolta già su questo socket/)
    assert.equal(fs.existsSync(fileToken), false)
  })
})

test('Windows (finto): se le ACL del file del token lasciano entrare altri, il client non lo usa', async () => {
  await inCartella(async dir => {
    const file = path.join(dir, 'token')
    fs.writeFileSync(file, TOKEN_A, { mode: 0o600 })
    assert.equal(creaCanali(finta()).leggiToken('x', file), TOKEN_A)
    assert.throws(() => creaCanali(finta({ esposto: true })).leggiToken('x', file), /non è privato/)
  })
})

/** Lancia uno script del sito come lo lancerebbe chi lo usa: l'ambiente decide dove sta il socket e se serve il token. */
function lancia(script, args, { dir, indirizzo, token = true, ingresso } = {}) {
  return new Promise(resolve => {
    const env = { PATH: process.env.PATH, XDG_RUNTIME_DIR: dir, AUTOSTRADA_SOCKET: indirizzo, ...(token ? { AUTOSTRADA_CANALE_TOKEN: '1' } : {}) }
    const figlio = spawn(process.execPath, [path.join(SERVER, script), ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    figlio.stdout.on('data', c => (stdout += c))
    figlio.stderr.on('data', c => (stderr += c))
    figlio.stdin.on('error', () => undefined)
    figlio.stdin.end(ingresso)
    const tempo = setTimeout(() => figlio.kill('SIGKILL'), 15_000)
    figlio.on('close', status => {
      clearTimeout(tempo)
      resolve({ status, stdout, stderr })
    })
  })
}

/** Un canale come lo apre il sito, ma col posto del token deciso dalla piattaforma (come lo cercano i client). */
async function sitoCon(dir, gestore, indirizzo) {
  const canali = creaCanali(creaPiattaforma({ env: { XDG_RUNTIME_DIR: dir } }), { AUTOSTRADA_CANALE_TOKEN: '1' })
  return { canali, canale: await canali.apri(indirizzo, gestore, { attesaTokenMs: 300 }), fileToken: canali.fileToken(indirizzo) }
}

test('entra: manda il token; senza, o con un file che altri leggono, non arriva al sito', { skip: SOLO_POSIX }, async () => {
  await inCartella(async dir => {
    const indirizzo = path.join(dir, 'codici.sock')
    let viste = 0
    const { canale, fileToken } = await sitoCon(dir, conn => {
      viste++
      conn.end(`${JSON.stringify({ code: 'abc', port: 4000 })}\n`)
    }, indirizzo)
    try {
      const buona = await lancia('entra.mjs', ['--stampa'], { dir, indirizzo })
      assert.equal(buona.status, 0, buona.stderr)
      assert.equal(buona.stdout.trim(), 'http://127.0.0.1:4000/?c=abc')
      assert.equal(viste, 1)

      const senza = await lancia('entra.mjs', ['--stampa'], { dir, indirizzo, token: false })
      assert.equal(senza.status, 1, 'un client che non manda il token non ottiene un codice')
      assert.equal(senza.stdout, '')
      assert.equal(viste, 1)

      fs.chmodSync(fileToken, 0o644)
      const aperto = await lancia('entra.mjs', ['--stampa'], { dir, indirizzo })
      assert.equal(aperto.status, 1)
      assert.match(aperto.stderr, /non è privato/)
      assert.equal(aperto.stdout, '')
      assert.equal(viste, 1, 'non si è nemmeno collegato')
    } finally {
      canale.chiudi()
    }
  })
})

test('ponte: manda il token e poi gira le righe nei due versi; con un file non privato non si collega', { skip: SOLO_POSIX }, async () => {
  await inCartella(async dir => {
    const indirizzo = path.join(dir, 'codici.sock')
    const sessioni = `${indirizzo}.mod`
    let viste = 0
    const { canale, fileToken } = await sitoCon(dir, conn => {
      viste++
      conn.setEncoding('utf8')
      conn.write('{"type":"ready","port":4000}\n')
      conn.on('data', riga => conn.write(`eco ${riga}`))
      conn.on('error', () => undefined)
    }, sessioni)
    try {
      const buono = await lancia('ponte.mjs', [], { dir, indirizzo, ingresso: 'uno\n' })
      assert.equal(buono.status, 0, buono.stderr)
      assert.equal(buono.stdout, '{"type":"ready","port":4000}\neco uno\n')

      const senza = await lancia('ponte.mjs', [], { dir, indirizzo, token: false, ingresso: 'uno\n' })
      assert.doesNotMatch(senza.stdout, /ready|eco/)
      assert.equal(viste, 1)

      fs.chmodSync(fileToken, 0o644)
      const aperto = await lancia('ponte.mjs', [], { dir, indirizzo, ingresso: 'uno\n' })
      assert.equal(aperto.status, 1)
      assert.match(aperto.stdout, /"type":"error".*non è privato/)
      assert.equal(viste, 1)
    } finally {
      canale.chiudi()
    }
  })
})

test('l hook delle approvazioni: col token del file privato ottiene la risposta, senza o con un file sbagliato nega', { skip: SOLO_POSIX }, async () => {
  await inCartella(async dir => {
    const indirizzo = path.join(dir, 'approva.sock')
    const richieste = []
    const { canale, fileToken } = await sitoCon(dir, conn => {
      conn.setEncoding('utf8')
      conn.on('error', () => undefined)
      conn.on('data', riga => {
        richieste.push(JSON.parse(riga))
        conn.end(`${JSON.stringify({ decision: 'allow' })}\n`)
      })
    }, indirizzo)
    try {
      const ingresso = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } })
      const hook = args => lancia('approva-hook.mjs', ['--socket', indirizzo, '--run', 'r1', '--wait', '5000', ...args], { dir, indirizzo, token: false, ingresso })
      const comportamento = esito => JSON.parse(esito.stdout).hookSpecificOutput.decision.behavior

      assert.equal(comportamento(await hook(['--token-file', fileToken])), 'allow')
      assert.deepEqual(richieste, [{ run: 'r1', tool: 'Bash', etichetta: 'ls' }], 'il token non si confonde con la richiesta')

      assert.equal(comportamento(await hook([])), 'deny', 'senza token il sito chiude e l hook nega')
      const altro = path.join(dir, 'altro.token')
      fs.writeFileSync(altro, TOKEN_B, { mode: 0o600 })
      assert.equal(comportamento(await hook(['--token-file', altro])), 'deny')
      fs.chmodSync(altro, 0o644)
      const aperto = await hook(['--token-file', altro])
      assert.equal(comportamento(aperto), 'deny')
      assert.match(aperto.stdout, /non è leggibile o non è privato/)
      assert.equal(richieste.length, 1, 'nessuna delle altre è arrivata al sito')
    } finally {
      canale.chiudi()
    }
  })
})

test('il lancio passa all hook solo il percorso del file del token, mai il token; su Linux gli argomenti restano quelli di sempre', { skip: SOLO_POSIX }, () => {
  const dove = { home: '/h', configurazioni: '/h/c', segreti: '/h/s', runtime: undefined, nascosti: [] }
  const accesso = { profilo: 'abbonamento', etichetta: 'Abbonamento', configDir: '/h/c/abbonamento' }
  const base = { node: '/usr/bin/node', script: '/sito/approva-hook.mjs', socket: '/run/a.sock', run: 'r1' }
  const argomenti = hook => impostazioni(accesso, dove, hook).hooks.PermissionRequest[0].hooks[0].args
  assert.deepEqual(argomenti(base), ['/sito/approva-hook.mjs', '--socket', '/run/a.sock', '--run', 'r1', '--wait', '130000'])
  const con = argomenti({ ...base, tokenFile: '/run/autostrada-approva.token' })
  assert.deepEqual(con.slice(-2), ['--token-file', '/run/autostrada-approva.token'])
  assert.equal(con.length, 9)
})

test('il sito intero con il token richiesto: i tre canali lo vogliono, i file sono privati e spariscono quando il sito si ferma', { skip: SOLO_POSIX }, async () => {
  await inCartella(async dir => {
    const porta = await new Promise(resolve => {
      const libero = net.createServer().listen(0, '127.0.0.1', () => {
        const { port } = libero.address()
        libero.close(() => resolve(port))
      })
    })
    const indirizzo = path.join(dir, 's.sock')
    const brain = path.join(dir, 'cervello')
    fs.mkdirSync(path.join(brain, '.eventi'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'claude'))
    const env = {
      PATH: process.env.PATH,
      HOME: dir,
      XDG_RUNTIME_DIR: dir,
      AUTOSTRADA_CANALE_TOKEN: '1',
      AUTOSTRADA_STANDALONE: '1',
      AUTOSTRADA_PORT: String(porta),
      AUTOSTRADA_SOCKET: indirizzo,
      AUTOSTRADA_BRAIN: brain,
      AUTOSTRADA_CLAUDE: path.join(dir, 'claude'),
      AUTOSTRADA_OPENCODE_URL: '',
      AUTOSTRADA_SECRETS: path.join(dir, 'segreti'),
      AUTOSTRADA_PROFILES: path.join(dir, 'profili'),
    }
    const sito = spawn(process.execPath, [path.join(SERVER, 'server.mjs')], { env, stdio: 'ignore' })
    const canali = creaCanali(creaPiattaforma({ env }), env)
    const indirizzi = [indirizzo, `${indirizzo}.mod`, `${indirizzo}.approva`]
    try {
      for (let i = 0; i < 100 && !indirizzi.every(a => fs.existsSync(a) && fs.existsSync(canali.fileToken(a))); i++) await new Promise(resolve => setTimeout(resolve, 100))
      const tokens = new Set()
      for (const a of indirizzi) {
        const file = canali.fileToken(a)
        assert.equal(fs.statSync(file).mode & 0o777, 0o600, a)
        tokens.add(fs.readFileSync(file, 'utf8'))
        assert.equal(await alCanale(a, '{"run":"x","tool":"Bash","etichetta":"ls"}\n'), '', `${a}: senza token niente risposta`)
      }
      assert.equal(tokens.size, 3, 'un token per canale')

      const entra = await lancia('entra.mjs', ['--stampa'], { dir, indirizzo })
      assert.equal(entra.status, 0, entra.stderr)
      assert.match(entra.stdout, new RegExp(`^http://127\\.0\\.0\\.1:${porta}/\\?c=`))
      assert.equal((await lancia('entra.mjs', ['--stampa'], { dir, indirizzo, token: false })).status, 1)
      const ponte = await lancia('ponte.mjs', [], { dir, indirizzo, ingresso: '' })
      assert.match(ponte.stdout, new RegExp(`"type":"ready","port":${porta}`))
    } finally {
      sito.kill('SIGTERM')
      await new Promise(resolve => sito.once('exit', resolve))
    }
    for (const a of indirizzi) {
      assert.equal(fs.existsSync(a), false, a)
      assert.equal(fs.existsSync(canali.fileToken(a)), false, `${a}: il file del token sparisce`)
    }
  })
})
