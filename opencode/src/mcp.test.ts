import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { parseAgente } from './agenti.ts'
import { argomenti, erroreDa, testoDa } from './mcp.ts'

const dir = mkdtempSync(join(tmpdir(), 'autostrada-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const claude = [parseAgente('revisore.md', '---\nname: revisore\nmodel: sonnet\neffort: high\n---\nx')!]

describe('argomenti', () => {
  test('senza agente parla con il lettore e non sceglie un modello', () => {
    const { args } = argomenti({ compito: 'ciao' }, claude, {})
    expect(args).toContain('autostrada-lettore')
    expect(args).not.toContain('--model')
    expect(args.at(-1)).toBe('ciao')
  })
  test('un agente di Claude prende il backend salvato', () => {
    const { args } = argomenti({ compito: 'x', agente: 'revisore' }, claude, { revisore: { backend: 'pizzarouter' } })
    expect(args[args.indexOf('--model') + 1]).toBe('pizzarouter/claude-sonnet-5-5#high')
  })
  test('il backend chiesto batte quello salvato', () => {
    const { args } = argomenti({ compito: 'x', agente: 'revisore', backend: 'piano-claude' }, claude, { revisore: { backend: 'pizzarouter' } })
    expect(args[args.indexOf('--model') + 1]).toBe('claude-agent/sonnet-solo#high')
  })
  test('il modello chiesto vince su quello di PizzaRouter scelto nel sito, restando su PizzaRouter', () => {
    const scelte = { revisore: { backend: 'pizzarouter' as const, modelloPizza: 'glm-5.3' } }
    expect(argomenti({ compito: 'x', agente: 'revisore' }, claude, scelte).args).toContain('pizzarouter/glm-5.3')
    const chiesto = argomenti({ compito: 'x', agente: 'revisore', modello: 'opus' }, claude, scelte).args.join(' ')
    expect(chiesto).toContain('pizzarouter/claude-sonnet-5-5')
    expect(chiesto).not.toContain('glm')
  })
  test('un compito che sembra un’opzione resta un messaggio', () => {
    const { args } = argomenti({ compito: '--auto' }, claude, {})
    expect(args.slice(-2)).toEqual(['--', '--auto'])
  })
  test('rifiuta richieste non valide', () => {
    expect(() => argomenti({ compito: '  ' }, claude, {})).toThrow('compito')
    expect(() => argomenti({ compito: 'x', agente: '../x' }, claude, {})).toThrow('agente')
    expect(() => argomenti({ compito: 'x', backend: 'boh' as never }, claude, {})).toThrow('Backend')
    expect(() => argomenti({ compito: 'x', cartella: '/non/esiste/mai' }, claude, {})).toThrow('cartella')
  })
})

test('testoDa prende solo le parti di testo', () => {
  const out = ['{"type":"step_start"}', 'avviso', '{"type":"text","part":{"type":"text","text":"uno"}}', '{"type":"text","part":{"type":"text","text":"due"}}'].join('\n')
  expect(testoDa(out)).toBe('uno\n\ndue')
  expect(erroreDa(`${out}\n{"type":"error","error":{"message":"Agent not found"}}`)).toBe('Agent not found')
})

test('il server risponde al protocollo e delega a opencode', async () => {
  const fake = join(dir, 'opencode')
  writeFileSync(fake, '#!/bin/sh\necho "{\\"type\\":\\"text\\",\\"part\\":{\\"type\\":\\"text\\",\\"text\\":\\"fatto: $*\\"}}"\n')
  chmodSync(fake, 0o755)
  const input = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'opencode_esegui', arguments: { compito: 'ciao' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'opencode_esegui', arguments: {} } },
  ]
    .map(m => JSON.stringify(m))
    .join('\n')
  const proc = Bun.spawn(['node', join(import.meta.dir, 'mcp.ts')], {
    stdin: new TextEncoder().encode(`${input}\n`),
    stdout: 'pipe',
    stderr: 'ignore',
    env: { ...process.env, AUTOSTRADA_OPENCODE: fake, AUTOSTRADA_CERVELLO: dir, AUTOSTRADA_AGENTI: dir },
  })
  const replies = (await new Response(proc.stdout).text()).trim().split('\n').map(l => JSON.parse(l))
  const byId = (id: number) => replies.find(r => r.id === id)
  expect(byId(1).result.serverInfo.name).toBe('autostrada-opencode')
  expect(byId(2).result.tools.map((t: { name: string }) => t.name)).toEqual(['opencode_agenti', 'opencode_esegui'])
  expect(byId(3).result.content[0].text).toContain('fatto: run --format json --agent autostrada-lettore')
  expect(byId(4).result.isError).toBe(true)
})
