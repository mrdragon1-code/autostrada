import { expect, test } from 'claude-code/testing'

import { esitoPermesso, etichettaPermesso } from './permessi'

test('si approva quello che gira davvero: il comando intero, il percorso, o gli argomenti', () => {
  expect(etichettaPermesso('Bash', { command: 'rm -rf build', description: 'pulisce' })).toBe('rm -rf build')
  expect(etichettaPermesso('Edit', { file_path: '/a/b.ts', old_string: 'x' })).toBe('/a/b.ts')
  expect(etichettaPermesso('mcp__x__y', { q: 1 })).toBe('{"q":1}')
  expect(etichettaPermesso('Bash', null)).toBe('{}')
  expect(etichettaPermesso('Bash', { command: 'make', dangerouslyDisableSandbox: true, run_in_background: true })).toBe('[senza sandbox] [in background] make')
})

test('dal sito valgono solo "once" e "reject"', () => {
  expect(esitoPermesso('once')).toBe('once')
  expect(esitoPermesso('reject')).toBe('reject')
  expect(esitoPermesso('always')).toBe(undefined)
  expect(esitoPermesso(undefined)).toBe(undefined)
})
