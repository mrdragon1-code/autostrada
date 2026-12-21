import { afterAll, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import { chiediLink, comandoSito, linkValido, sessioneGrafica } from './sito.ts'

const dir = mkdtempSync(join(tmpdir(), 'sito-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test('si apre solo il link locale del sito', () => {
  expect(linkValido('http://127.0.0.1:47400/?c=abc_DEF-123\n')).toBe('http://127.0.0.1:47400/?c=abc_DEF-123')
  for (const bad of ['', 'http://evil.example/?c=abc', 'http://127.0.0.1:47400/?c=abc&x=1', 'file:///etc/passwd', 'http://127.0.0.1:47400/?c=a b', 'javascript:alert(1)']) {
    expect(linkValido(bad)).toBeUndefined()
  }
})

test('il browser non si apre via SSH né senza schermo', () => {
  expect(sessioneGrafica({ WAYLAND_DISPLAY: 'wayland-1' })).toBe(true)
  expect(sessioneGrafica({ DISPLAY: ':0' })).toBe(true)
  expect(sessioneGrafica({ DISPLAY: ':0', SSH_CONNECTION: '1.2.3.4 1 5.6.7.8 22' })).toBe(false)
  expect(sessioneGrafica({ DISPLAY: ':0', SSH_TTY: '/dev/pts/1' })).toBe(false)
  expect(sessioneGrafica({})).toBe(false)
})

test('il link si chiede al comando e un comando che fallisce o risponde altro dà errore', async () => {
  const script = (name: string, body: string) => {
    const file = join(dir, name)
    writeFileSync(file, `#!/bin/sh\n${body}\n`)
    chmodSync(file, 0o755)
    return file
  }
  expect(await chiediLink(script('ok', 'echo http://127.0.0.1:1234/?c=xyz'))).toBe('http://127.0.0.1:1234/?c=xyz')
  await expect(chiediLink(script('ko', 'exit 1'))).rejects.toThrow('non è acceso')
  await expect(chiediLink(script('altro', 'echo http://evil.example/'))).rejects.toThrow('non è acceso')
  await expect(chiediLink(join(dir, 'non-esiste'))).rejects.toThrow('non è acceso')
})

test('il comando del sito: su Linux quello in ~/.local/bin, su Windows node con entra.mjs (un .cmd senza shell non parte)', () => {
  expect(comandoSito({ windows: false, trovaEseguibile: () => undefined }, '/home/x')).toEqual({ file: join('/home/x', '.local', 'bin', 'autostrada-sito'), args: [] })
  const w = comandoSito({ windows: true, trovaEseguibile: nome => `C:\\nodejs\\${nome}.exe` })
  expect(w.file).toBe('C:\\nodejs\\node.exe')
  expect(w.args).toHaveLength(1)
  expect(basename(w.args[0] ?? '')).toBe('entra.mjs')
  expect(existsSync(w.args[0] ?? '')).toBe(true)
  expect(comandoSito({ windows: true, trovaEseguibile: () => undefined }).file).toBe('node')
})

test('chiediLink accetta anche un comando con argomenti: li passa prima di --stampa', async () => {
  const file = join(dir, 'con-argomenti')
  writeFileSync(file, '#!/bin/sh\necho "http://127.0.0.1:1234/?c=$1"\n')
  chmodSync(file, 0o755)
  expect(await chiediLink({ file, args: ['abc'] })).toBe('http://127.0.0.1:1234/?c=abc')
})
