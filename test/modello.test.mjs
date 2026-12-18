// Il nome del modello nell'Ufficio: leggibile, con da dove passa.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { nomeModello } from '../web/src/modello.ts'

test('opencode, Claude Code e alias diventano nomi leggibili con la via', () => {
  assert.deepEqual(nomeModello('claude-agent/sonnet#medium'), { nome: 'Sonnet', via: 'piano Claude', variante: 'medium' })
  assert.deepEqual(nomeModello('claude-agent/sonnet-solo'), { nome: 'Sonnet', via: 'solo piano Claude', variante: '' })
  assert.deepEqual(nomeModello('pizzarouter/claude-sonnet-5-5-riserva'), { nome: 'Sonnet 5.5', via: 'PizzaRouter', variante: '' })
  assert.deepEqual(nomeModello('pizzarouter/glm-5.3'), { nome: 'glm-5.3', via: 'PizzaRouter', variante: '' })
  assert.deepEqual(nomeModello('claude-opus-5-5[1m]'), { nome: 'Opus 5.5 (1M)', via: '', variante: '' })
  assert.deepEqual(nomeModello('claude-haiku-5-5-20261001'), { nome: 'Haiku 5.5', via: '', variante: '' })
  assert.deepEqual(nomeModello('sonnet'), { nome: 'Sonnet', via: '', variante: '' })
  assert.deepEqual(nomeModello('openai/gpt-x'), { nome: 'gpt-x', via: 'openai', variante: '' })
  assert.deepEqual(nomeModello(''), { nome: '', via: '', variante: '' })
})
