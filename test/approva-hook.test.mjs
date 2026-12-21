// L hook delle approvazioni di Claude Code: gira la richiesta al sito e aspetta. Qualunque cosa vada storta, nega.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const SOLO_POSIX = process.platform === 'win32' && 'presuppone Linux: permessi 0o600, FIFO, socket Unix o script #!/bin/sh'

const SCRIPT = path.join(import.meta.dirname, '..', 'mod', 'server', 'approva-hook.mjs')

/** Un sito finto sul socket: `comportamento(conn, richiesta)` decide cosa fare. */
async function conSito(comportamento, prova) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-'))
  const socket = path.join(dir, 's.sock')
  const viste = []
  const conns = new Set()
  const server = net.createServer(conn => {
    conns.add(conn)
    conn.on('error', () => undefined)
    let buf = ''
    conn.on('data', parte => {
      buf += parte
      const fine = buf.indexOf('\n')
      if (fine === -1) return
      const richiesta = JSON.parse(buf.slice(0, fine))
      viste.push(richiesta)
      buf = ''
      comportamento?.(conn, richiesta)
    })
  })
  await new Promise(resolve => server.listen(socket, resolve))
  try {
    return await prova({ socket, viste })
  } finally {
    for (const conn of conns) conn.destroy()
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** Esegue lo script come Claude Code: il payload su stdin, le opzioni in argv. Restituisce l uscita e il tempo impiegato. */
function esegui({ socket, input, wait = 2000, run = 'run1' }) {
  return new Promise(resolve => {
    const inizio = Date.now()
    const argomenti = [SCRIPT, '--socket', socket, ...(run === null ? [] : ['--run', run]), '--wait', String(wait)]
    const figlio = spawn(process.execPath, argomenti, { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    figlio.stdout.on('data', d => (stdout += d))
    figlio.stderr.on('data', d => (stderr += d))
    figlio.stdin.on('error', () => undefined)
    figlio.stdin.end(typeof input === 'string' ? input : JSON.stringify(input))
    figlio.on('close', code => resolve({ code, stdout, stderr, ms: Date.now() - inizio, decisione: stdout.trim() === '' ? undefined : JSON.parse(stdout).hookSpecificOutput }))
  })
}

const bash = comando => ({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: comando, description: 'x' } })
const nega = esito => {
  assert.equal(esito.code, 0)
  assert.equal(esito.decisione.hookEventName, 'PermissionRequest')
  assert.equal(esito.decisione.decision.behavior, 'deny')
  assert.equal(typeof esito.decisione.decision.message, 'string')
  assert.equal(esito.stdout.trim().split('\n').length, 1)
}
const riga = valore => `${JSON.stringify(valore)}\n`

test('consenti: la risposta del sito arriva a Claude Code, e il sito riceve corsa, strumento e comando', { skip: SOLO_POSIX }, async () => {
  await conSito(
    conn => conn.end(riga({ decision: 'allow' })),
    async ({ socket, viste }) => {
      const esito = await esegui({ socket, input: bash('touch a.txt') })
      assert.equal(esito.code, 0)
      assert.deepEqual(esito.decisione, { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } })
      assert.deepEqual(viste, [{ run: 'run1', tool: 'Bash', etichetta: 'touch a.txt' }])
    },
  )
})

test('nega: col messaggio del sito se c è, con quello di sempre altrimenti', { skip: SOLO_POSIX }, async () => {
  await conSito(
    conn => conn.end(riga({ decision: 'deny', message: 'Troppo lunga.' })),
    async ({ socket }) => {
      const esito = await esegui({ socket, input: bash('ls') })
      nega(esito)
      assert.equal(esito.decisione.decision.message, 'Troppo lunga.')
    },
  )
  await conSito(
    conn => conn.end(riga({ decision: 'deny' })),
    async ({ socket }) => nega(await esegui({ socket, input: bash('ls') })),
  )
})

test('ogni risposta che non sia esattamente "allow" è un rifiuto', { skip: SOLO_POSIX }, async () => {
  for (const risposta of [{ decision: 'ALLOW' }, { decision: true }, { decision: 'allow-always' }, { decision: ['allow'] }, { allow: true }, {}, [], 'allow', null, 7]) {
    await conSito(
      conn => conn.end(riga(risposta)),
      async ({ socket }) => nega(await esegui({ socket, input: bash('ls') })),
    )
  }
  for (const rovinata of ['non è json\n', '{"decision":"allow"\n', '\n', 'allow\n']) {
    await conSito(
      conn => conn.end(rovinata),
      async ({ socket }) => nega(await esegui({ socket, input: bash('ls') })),
    )
  }
})

test('il messaggio del sito si accorcia, e il testo che non è testo non passa', { skip: SOLO_POSIX }, async () => {
  await conSito(
    conn => conn.end(riga({ decision: 'deny', message: 'x'.repeat(900) })),
    async ({ socket }) => {
      const esito = await esegui({ socket, input: bash('ls') })
      nega(esito)
      assert.ok(esito.decisione.decision.message.length <= 300)
    },
  )
  await conSito(
    conn => conn.end(riga({ decision: 'deny', message: { a: 1 } })),
    async ({ socket }) => nega(await esegui({ socket, input: bash('ls') })),
  )
})

test('senza risposta in tempo nega: il sito tace, chiude, o non c è', { skip: SOLO_POSIX }, async () => {
  await conSito(undefined, async ({ socket }) => {
    const esito = await esegui({ socket, input: bash('ls'), wait: 300 })
    nega(esito)
    assert.ok(esito.ms >= 250 && esito.ms < 2500, `${esito.ms} ms`)
  })
  await conSito(
    conn => conn.destroy(),
    async ({ socket }) => nega(await esegui({ socket, input: bash('ls') })),
  )
  await conSito(
    conn => conn.end(),
    async ({ socket }) => nega(await esegui({ socket, input: bash('ls') })),
  )
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-'))
  try {
    nega(await esegui({ socket: path.join(dir, 'non-esiste.sock'), input: bash('ls') }))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('una risposta enorme senza fine riga non fa aspettare né consente', { skip: SOLO_POSIX }, async () => {
  await conSito(
    conn => conn.write('a'.repeat(5000)),
    async ({ socket }) => nega(await esegui({ socket, input: bash('ls'), wait: 1500 })),
  )
})

test('la prima risposta vince', { skip: SOLO_POSIX }, async () => {
  await conSito(
    conn => conn.end(riga({ decision: 'allow' }) + riga({ decision: 'deny' })),
    async ({ socket }) => assert.equal((await esegui({ socket, input: bash('ls') })).decisione.decision.behavior, 'allow'),
  )
  await conSito(
    conn => conn.end(riga({ decision: 'deny' }) + riga({ decision: 'allow' })),
    async ({ socket }) => nega(await esegui({ socket, input: bash('ls') })),
  )
})

test('una richiesta che non si legge o è incompleta si nega senza disturbare il sito', { skip: SOLO_POSIX }, async () => {
  await conSito(
    conn => conn.end(riga({ decision: 'allow' })),
    async ({ socket, viste }) => {
      for (const input of ['', 'non è json', '[]', 'null', '{}', JSON.stringify({ tool_name: '' }), JSON.stringify({ tool_name: 7 }), JSON.stringify({ tool_input: { command: 'ls' } })]) {
        nega(await esegui({ socket, input }))
      }
      nega(await esegui({ socket, input: bash('ls'), run: null }))
      assert.deepEqual(viste, [])
    },
  )
})

test('un comando troppo lungo da leggere si nega subito, senza chiedere al sito', { skip: SOLO_POSIX }, async () => {
  await conSito(
    conn => conn.end(riga({ decision: 'allow' })),
    async ({ socket, viste }) => {
      const esito = await esegui({ socket, input: bash(`echo ${'x'.repeat(1300)}`) })
      nega(esito)
      assert.match(esito.decisione.decision.message, /troppo lunga/)
      assert.deepEqual(viste, [])
      const grande = await esegui({ socket, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'x'.repeat(5 * 1024 * 1024) } }) })
      nega(grande)
      assert.deepEqual(viste, [])
    },
  )
})

test('quello che si approva dipende dallo strumento: il comando, il file, l indirizzo, altrimenti gli argomenti', { skip: SOLO_POSIX }, async () => {
  await conSito(
    conn => conn.end(riga({ decision: 'allow' })),
    async ({ socket, viste }) => {
      await esegui({ socket, input: { tool_name: 'Edit', tool_input: { file_path: '/p/a.ts', old_string: 'a', new_string: 'b' } } })
      await esegui({ socket, input: { tool_name: 'Write', tool_input: { file_path: '/p/b.ts', content: 'x'.repeat(100_000) } } })
      await esegui({ socket, input: { tool_name: 'NotebookEdit', tool_input: { notebook_path: '/p/n.ipynb' } } })
      await esegui({ socket, input: { tool_name: 'WebFetch', tool_input: { url: 'https://example.com/x?q=1', prompt: 'p' } } })
      await esegui({ socket, input: { tool_name: 'WebSearch', tool_input: { query: 'cose' } } })
      await esegui({ socket, input: { tool_name: 'Strano', tool_input: { a: 1 } } })
      await esegui({ socket, input: { tool_name: 'Senza' } })
      await esegui({ socket, input: { tool_name: 'Bash', tool_input: { command: 7 } } })
      assert.deepEqual(
        viste.map(v => [v.tool, v.etichetta]),
        [
          ['Edit', '/p/a.ts'],
          ['Write', '/p/b.ts'],
          ['NotebookEdit', '/p/n.ipynb'],
          ['WebFetch', 'https://example.com/x?q=1'],
          ['WebSearch', 'cose'],
          ['Strano', '{"a":1}'],
          ['Senza', '{}'],
          ['Bash', '{"command":7}'],
        ],
      )
    },
  )
})

test('un hook senza socket o senza corsa nega, anche con un sito pronto a consentire', { skip: SOLO_POSIX }, async () => {
  await conSito(
    conn => conn.end(riga({ decision: 'allow' })),
    async ({ viste }) => {
      const figlio = spawn(process.execPath, [SCRIPT], { stdio: ['pipe', 'pipe', 'pipe'] })
      let stdout = ''
      figlio.stdout.on('data', d => (stdout += d))
      figlio.stdin.end(JSON.stringify(bash('ls')))
      await new Promise(resolve => figlio.on('close', resolve))
      assert.equal(JSON.parse(stdout).hookSpecificOutput.decision.behavior, 'deny')
      assert.deepEqual(viste, [])
    },
  )
})
