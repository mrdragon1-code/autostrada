import { describe, expect, test } from 'bun:test'

import { leggiTabella, modelloPer, parseAgente, PERMESSI_LETTORE, permessiPer, sceltaPer, modelloNativo } from './agenti.ts'

const REVISORE = `---
name: revisore
description: Rivede il codice.
tools: Read, Grep, Glob, Edit, Write, Bash
model: sonnet
effort: high
maxTurns: 30
color: red
---
Sei un revisore.
`

describe('parseAgente', () => {
  test('legge i campi di Claude Code', () => {
    expect(parseAgente('revisore.md', REVISORE)).toEqual({
      name: 'revisore',
      description: 'Rivede il codice.',
      tools: ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'],
      model: 'sonnet',
      effort: 'high',
      maxTurns: 30,
      color: undefined,
      body: 'Sei un revisore.',
    })
  })
  test('rifiuta nomi non validi e usa sonnet se il modello è ignoto', () => {
    expect(parseAgente('x.md', '---\nname: ../evil\n---\nciao')).toBeUndefined()
    expect(parseAgente('x.md', '---\nname: x\nmodel: inherit\n---\nciao')?.model).toBe('sonnet')
  })
})

describe('strumenti dell’agente', () => {
  const tools = (field: string) => parseAgente('x.md', `---\nname: x\n${field}\nmodel: haiku\n---\nciao`)?.tools
  test('un elenco YAML limita come quello con le virgole', () => {
    expect(tools('tools: [Read, "Grep"]')).toEqual(['Read', 'Grep'])
    expect(tools('tools:\n  - Read\n  - Grep')).toEqual(['Read', 'Grep'])
  })
  test('un campo vuoto non dà tutto', () => {
    expect(tools('tools:')).toEqual([])
    expect(permessiPer([])).toEqual([{ action: '*', resource: '*', effect: 'deny' }])
  })
  test('il lettore non modifica e non esegue', () => {
    const allowed = PERMESSI_LETTORE.filter(r => r.effect === 'allow').map(r => r.action)
    expect(allowed).not.toContain('shell')
    expect(allowed).not.toContain('edit')
    expect(allowed).not.toContain('subagent')
  })
})

describe('scelta del backend', () => {
  test('senza scelta vale entrambi', () => {
    expect(sceltaPer({}, 'revisore').backend).toBe('entrambi')
    expect(sceltaPer({ revisore: { backend: 'pizzarouter' } }, 'revisore').backend).toBe('pizzarouter')
  })
  test('modello per ogni backend', () => {
    expect(modelloPer({ backend: 'piano-claude' }, 'sonnet', 'high')).toEqual({ providerID: 'claude-agent', id: 'sonnet-solo', variant: 'high' })
    expect(modelloPer({ backend: 'entrambi' }, 'sonnet', 'high')).toEqual({ providerID: 'claude-agent', id: 'sonnet', variant: 'high' })
    expect(modelloPer({ backend: 'entrambi', modello: 'opus' }, 'sonnet', undefined)).toEqual({ providerID: 'claude-agent', id: 'opus' })
    expect(modelloPer({ backend: 'pizzarouter' }, 'haiku', 'high')).toEqual({ providerID: 'pizzarouter', id: 'claude-sonnet-5', variant: 'high' })
    expect(modelloPer({ backend: 'pizzarouter' }, 'opus', undefined)).toEqual({ providerID: 'pizzarouter', id: 'claude-sonnet-5-5' })
  })
  test('un modello di PizzaRouter scelto a mano: fisso, e senza effort se non è Claude', () => {
    expect(modelloPer({ backend: 'pizzarouter', modelloPizza: 'glm-5.3' }, 'sonnet', 'high')).toEqual({ providerID: 'pizzarouter', id: 'glm-5.3' })
    expect(modelloPer({ backend: 'pizzarouter', modelloPizza: 'claude-sonnet-5' }, 'opus', 'high')).toEqual({ providerID: 'pizzarouter', id: 'claude-sonnet-5', variant: 'high' })
    // Vale solo con PizzaRouter: con il piano si ignora.
    expect(modelloPer({ backend: 'entrambi', modelloPizza: 'glm-5.3' }, 'sonnet', undefined)).toEqual({ providerID: 'claude-agent', id: 'sonnet' })
    expect(leggiTabella({ a: { backend: 'pizzarouter', modelloPizza: 'kimi-k3.1-pro' }, b: { backend: 'pizzarouter', modelloPizza: '../x' } })).toEqual({
      a: { backend: 'pizzarouter', modelloPizza: 'kimi-k3.1-pro' },
      b: { backend: 'pizzarouter' },
    })
  })
  test('un agente di opencode cambia modello solo se scelto', () => {
    expect(modelloNativo({}, 'build')).toBeUndefined()
    expect(modelloNativo({ build: { backend: 'entrambi' } }, 'build')).toBeUndefined()
    expect(modelloNativo({ build: { backend: 'entrambi', modello: 'opus' } }, 'build')).toEqual({ providerID: 'claude-agent', id: 'opus' })
    expect(modelloNativo({ plan: { backend: 'piano-claude', modello: 'sonnet' } }, 'plan')).toEqual({ providerID: 'claude-agent', id: 'sonnet-solo' })
    expect(modelloNativo({ plan: { backend: 'pizzarouter', modelloPizza: 'glm-5.3' } }, 'plan')).toEqual({ providerID: 'pizzarouter', id: 'glm-5.3' })
  })
  test('un effort che non è un livello valido non diventa mai una variante', () => {
    for (const backend of ['piano-claude', 'entrambi', 'pizzarouter'] as const) {
      expect(modelloPer({ backend }, 'sonnet', 'turbo')).not.toHaveProperty('variant')
      expect(modelloPer({ backend }, 'sonnet', '')).not.toHaveProperty('variant')
    }
    expect(parseAgente('x.md', '---\nname: x\neffort: turbo\n---\nCorpo')?.effort).toBeUndefined()
    expect(parseAgente('x.md', '---\nname: x\neffort: xhigh\n---\nCorpo')?.effort).toBe('xhigh')
  })
  test('la tabella scarta le voci non valide', () => {
    expect(leggiTabella({ a: { backend: 'entrambi', modello: 'opus' }, b: { backend: 'boh' }, '../c': { backend: 'entrambi' }, d: 3 })).toEqual({ a: { backend: 'entrambi', modello: 'opus' } })
    expect(leggiTabella(null)).toEqual({})
  })
})

describe('permessiPer', () => {
  test('disallowedTools vieta le azioni, anche da solo, e vince su tools', () => {
    expect(permessiPer(undefined, ['Bash', 'Write'])).toEqual([
      { action: 'shell', resource: '*', effect: 'deny' },
      { action: 'edit', resource: '*', effect: 'deny' },
    ])
    expect(permessiPer(['Read', 'Bash'], ['Bash'])?.at(-1)).toEqual({ action: 'shell', resource: '*', effect: 'deny' })
    expect(permessiPer(undefined, ['Boh'])).toBeUndefined()
    expect(parseAgente('x.md', '---\nname: x\ndisallowedTools: Edit, Write\n---\nciao')?.disallowedTools).toEqual(['Edit', 'Write'])
  })
  test('senza elenco non cambia nulla', () => expect(permessiPer(undefined)).toBeUndefined())
  test('vieta tutto tranne gli strumenti elencati', () => {
    const rules = permessiPer(['Read', 'WebSearch'])
    expect(rules?.[0]).toEqual({ action: '*', resource: '*', effect: 'deny' })
    expect(rules?.slice(1).map(r => r.action)).toEqual(['read', 'glob', 'grep', 'websearch'])
  })
})
