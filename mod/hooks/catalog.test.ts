import { expect, test } from 'claude-code/testing'

import { CLAUDE, ROOT, engine, openCatalog, transcript } from './test-support'

interface Catalog {
  skills: { name: string; origin: string; editable: boolean; plugin?: string; description: string }[]
  mcp: { name: string; tools: string[] }[]
}
const SESSION = { [`${CLAUDE}/projects/-lavoro-alfa/s1.jsonl`]: transcript(ROOT) }

const skill = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\nTesto.\n`
const PLUGIN = '/plugins/cache/m/gusto/1.0.0'

test('le skill arrivano da tutte le origini; .trash, i file col punto e i plugin spenti restano fuori', async ($, on) => {
  engine(on, {
    ...SESSION,
    [`${CLAUDE}/skills/mia/SKILL.md`]: skill('mia', 'Una skill mia'),
    [`${CLAUDE}/skills/synced/g1_g2/docx/SKILL.md`]: skill('docx', 'Documenti Word'),
    [`${CLAUDE}/skills/synced/g1_g2/.trash/vecchia/SKILL.md`]: skill('vecchia', 'Cestinata'),
    [`${CLAUDE}/skills/synced/g1_g2/manifest.json`]: '{}',
    [`${ROOT}/.claude/skills/locale/SKILL.md`]: skill('locale', 'Del progetto'),
    [`${CLAUDE}/plugins/installed_plugins.json`]: JSON.stringify({
      version: 2,
      plugins: {
        'gusto@m': [{ installPath: PLUGIN }],
        'spento@m': [{ installPath: '/plugins/cache/m/spento/1.0.0' }],
      },
    }),
    [`${PLUGIN}/.claude-plugin/plugin.json`]: JSON.stringify({ name: 'gusto', skills: './skills/gusto' }),
    [`${PLUGIN}/skills/gusto/SKILL.md`]: skill('gusto', 'Dal plugin'),
    [`${PLUGIN}/skills/altra/SKILL.md`]: skill('altra', 'Non dichiarata'),
    ['/plugins/cache/m/spento/1.0.0/skills/spenta/SKILL.md']: skill('spenta', 'Plugin spento'),
  }, { settings: { enabledPlugins: { 'gusto@m': true, 'spento@m': false } } })

  const { skills } = (await openCatalog($, on)).catalog as unknown as Catalog
  expect(skills.map(s => [s.name, s.origin, s.editable])).toEqual([
    ['mia', 'personale', true],
    ['locale', 'progetto', true],
    ['docx', 'claude.ai', false],
    ['gusto', 'plugin', false],
  ])
  expect(skills.find(s => s.name === 'gusto')?.plugin).toBe('gusto@m')
  expect(skills.find(s => s.name === 'docx')?.description).toBe('Documenti Word')
})

test('un manifest che esce dalla cartella del plugin non porta skill', async ($, on) => {
  engine(on, {
    ...SESSION,
    [`${CLAUDE}/plugins/installed_plugins.json`]: JSON.stringify({ plugins: { 'furbo@m': [{ installPath: PLUGIN }] } }),
    [`${PLUGIN}/.claude-plugin/plugin.json`]: JSON.stringify({ skills: ['../../altro', '/assoluto', 'C:/x'] }),
    ['/plugins/cache/m/altro/SKILL.md']: skill('altro', 'Fuori'),
  }, { settings: { enabledPlugins: { 'furbo@m': true } } })
  expect(((await openCatalog($, on)).catalog as unknown as Catalog).skills).toEqual([])
})

test('gli MCP si raggruppano per server, con i soli nomi degli strumenti', async ($, on) => {
  engine(on, SESSION, {
    tools: [
      { name: 'Read', description: '', mcp: false },
      { name: 'mcp__claude_ai_Context7__query-docs', description: '', mcp: true },
      { name: 'mcp__claude_ai_Context7__resolve-library-id', description: '', mcp: true },
      { name: 'mcp__figma__use_figma', description: '', mcp: true },
    ],
  })
  expect(((await openCatalog($, on)).catalog as unknown as Catalog).mcp).toEqual([
    { name: 'claude_ai_Context7', tools: ['query-docs', 'resolve-library-id'] },
    { name: 'figma', tools: ['use_figma'] },
  ])
})
