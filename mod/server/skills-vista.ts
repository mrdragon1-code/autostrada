// Chi vede quali skill. Claude Code, opencode e OpenClaw cercano le skill in cartelle diverse: qui si guardano quelle della casa,
// si legge l'intestazione di ogni SKILL.md e si dice chi la vede e, se un nome è doppio, da dove la prende ciascuno.
// Restano fuori le skill dei plugin e dei progetti: dipendono dalla sessione. Si legge soltanto, non si cambia niente.
import type { Dirent } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

import { redact } from '../hooks/redact.ts'
import { readRegular } from './brain-files.ts'
import { find, readValue, split } from './frontmatter.ts'

export const STRUMENTI = ['claude-code', 'opencode', 'openclaw'] as const
export type Strumento = (typeof STRUMENTI)[number]

/** Quanto in basso si cerca: opencode e OpenClaw si fermano a sei cartelle sotto la radice. */
const PROFONDITA = 6
const MAX_VOCI = 4000
const MAX_SKILL = 500
/** Una SKILL.md più grande non si legge (la skill si elenca lo stesso, senza descrizione). */
const MAX_SKILL_MD = 64 * 1024
const MAX_CONFIG = 1024 * 1024
const MAX_DESCRIZIONE = 240

interface Regola {
  /** Chi ha il rango più alto vince, quando due radici hanno una skill con lo stesso nome. */
  rango: number
  /** Quante cartelle sotto la radice può stare la skill (`1` = `<radice>/<nome>/SKILL.md`). */
  profondita: number
}

interface Definizione {
  id: string
  etichetta: string
  percorso: string
  regole: Partial<Record<Strumento, Regola>>
  /** Una cartella dentro la radice che non si guarda (ha la sua radice). */
  salta?: string
}

export interface Radice {
  id: string
  etichetta: string
  /** Con `~` al posto della casa. */
  percorso: string
  esiste: boolean
  vedono: Strumento[]
  skill: number
}

export interface Posto {
  radice: string
  percorso: string
  collegamento: boolean
}

export interface SkillVista {
  id: string
  nome: string
  descrizione: string
  posti: Posto[]
  /** Per ogni strumento, la radice da cui prende la skill; `null` se non la vede. */
  da: Record<Strumento, string | null>
}

export interface Vista {
  radici: Radice[]
  skill: SkillVista[]
  openclaw: {
    config: 'letta' | 'assente' | 'illeggibile'
    extraDirs: string[]
    /** Come far leggere a OpenClaw le skill di `~/.claude/skills`, se non le legge: non si esegue, lo lancia l'utente. */
    comando?: string
  }
  /** Troppe cartelle o troppe skill: l'elenco è parziale. */
  troncata: boolean
}

interface Trovata {
  segmenti: string[]
  collegamento: boolean
  nome: string
  descrizione: string
}

const dentro = (figlio: string, padre: string) => {
  const relativo = path.relative(padre, figlio)
  return relativo === '' || (relativo !== '..' && !relativo.startsWith(`..${path.sep}`) && !path.isAbsolute(relativo))
}

const conTilde = (percorso: string, casa: string) => (dentro(percorso, casa) ? path.join('~', path.relative(casa, percorso)) : percorso)

const espandi = (percorso: string, casa: string) => (percorso === '~' ? casa : percorso.startsWith('~/') ? path.join(casa, percorso.slice(2)) : percorso)

/** Le cartelle `skills.load.extraDirs` di OpenClaw, come sono scritte; la configurazione la scrive OpenClaw, qui si legge e basta. */
async function leggiExtraDirs(config: string): Promise<{ stato: Vista['openclaw']['config']; extraDirs: string[] }> {
  let testo: string
  try {
    testo = (await readRegular(config, MAX_CONFIG)).text
  } catch (err) {
    return { stato: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'assente' : 'illeggibile', extraDirs: [] }
  }
  try {
    const radice: unknown = JSON.parse(testo)
    const elenco = (radice as { skills?: { load?: { extraDirs?: unknown } } } | null)?.skills?.load?.extraDirs
    return { stato: 'letta', extraDirs: Array.isArray(elenco) ? elenco.filter((voce): voce is string => typeof voce === 'string' && voce !== '') : [] }
  } catch {
    return { stato: 'illeggibile', extraDirs: [] }
  }
}

async function intestazione(file: string): Promise<{ nome: string; descrizione: string }> {
  try {
    const parts = split((await readRegular(file, MAX_SKILL_MD)).text)
    if (parts === undefined) return { nome: '', descrizione: '' }
    const valore = (chiave: string) => {
      const blocco = find(parts.lines, chiave)
      return blocco === undefined ? '' : readValue(parts.lines, blocco)
    }
    return { nome: redact(valore('name')).slice(0, 80), descrizione: redact(valore('description')).replace(/\s+/g, ' ').slice(0, MAX_DESCRIZIONE) }
  } catch {
    return { nome: '', descrizione: '' }
  }
}

/** Le skill di una radice: una cartella con `SKILL.md` è una skill e non si guarda dentro; le cartelle nascoste e `node_modules` si saltano. */
async function cerca(radice: string, salta: string | undefined, conteggio: { voci: number; troncata: boolean }): Promise<Trovata[]> {
  const trovate: Trovata[] = []
  const visita = async (cartella: string, segmenti: string[], collegamento: boolean): Promise<void> => {
    if (conteggio.voci <= 0 || trovate.length >= MAX_SKILL) {
      conteggio.troncata = true
      return
    }
    conteggio.voci -= 1
    if (segmenti.length > 0) {
      const file = await fs.stat(path.join(cartella, 'SKILL.md')).catch(() => undefined)
      if (file?.isFile()) {
        trovate.push({ segmenti, collegamento, ...(await intestazione(path.join(cartella, 'SKILL.md'))) })
        return
      }
    }
    if (segmenti.length >= PROFONDITA) return
    let voci: Dirent[]
    try {
      voci = await fs.readdir(cartella, { withFileTypes: true })
    } catch {
      return
    }
    voci.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const voce of voci) {
      if (voce.name.startsWith('.') || voce.name === 'node_modules') continue
      if (segmenti.length === 0 && salta !== undefined && voce.name.toLowerCase() === salta) continue
      const figlia = path.join(cartella, voce.name)
      const eCartella = voce.isDirectory() || (voce.isSymbolicLink() && (await fs.stat(figlia).catch(() => undefined))?.isDirectory() === true)
      if (eCartella) await visita(figlia, [...segmenti, voce.name], voce.isSymbolicLink())
    }
  }
  await visita(radice, [], false)
  return trovate
}

/** Le radici da guardare, in ordine, con chi le legge e con che peso. */
function definizioni(casa: string, extraDirs: string[]): Definizione[] {
  const elenco: Definizione[] = [
    {
      id: 'claude',
      etichetta: 'Tue, in ~/.claude/skills',
      percorso: path.join(casa, '.claude', 'skills'),
      salta: 'synced',
      regole: { 'claude-code': { rango: 2, profondita: 1 }, opencode: { rango: 1, profondita: PROFONDITA } },
    },
    {
      id: 'claude-ai',
      etichetta: 'Sincronizzate da claude.ai',
      percorso: path.join(casa, '.claude', 'skills', 'synced'),
      regole: { 'claude-code': { rango: 1, profondita: PROFONDITA }, opencode: { rango: 1, profondita: PROFONDITA } },
    },
    {
      id: 'agents',
      etichetta: 'Condivise, in ~/.agents/skills',
      percorso: path.join(casa, '.agents', 'skills'),
      regole: { opencode: { rango: 2, profondita: PROFONDITA }, openclaw: { rango: 3, profondita: PROFONDITA } },
    },
    {
      id: 'opencode',
      etichetta: 'Di opencode, in ~/.config/opencode/skills',
      percorso: path.join(casa, '.config', 'opencode', 'skills'),
      regole: { opencode: { rango: 3, profondita: PROFONDITA } },
    },
    {
      id: 'openclaw',
      etichetta: 'Di OpenClaw, in ~/.openclaw/skills',
      percorso: path.join(casa, '.openclaw', 'skills'),
      regole: { openclaw: { rango: 2, profondita: PROFONDITA } },
    },
  ]
  const extra: Regola = { rango: 1, profondita: PROFONDITA }
  extraDirs.forEach((voce, i) => {
    const percorso = espandi(voce, casa)
    if (!path.isAbsolute(percorso)) return
    const coperte = elenco.filter(d => dentro(d.percorso, percorso))
    if (coperte.length > 0) {
      for (const d of coperte) d.regole.openclaw = { rango: Math.max(d.regole.openclaw?.rango ?? 0, extra.rango), profondita: PROFONDITA }
    } else elenco.push({ id: `extra-${i}`, etichetta: `Cartella extra di OpenClaw, ${conTilde(percorso, casa)}`, percorso, regole: { openclaw: extra } })
  })
  return elenco
}

/**
 * Chi vede cosa tra le skill della casa. `config` è la configurazione di OpenClaw (da lì si legge solo `skills.load.extraDirs`);
 * per OpenClaw si suppone lo stato predefinito (`~/.openclaw`), l'unico in cui legge `~/.agents/skills`.
 */
export async function vistaSkill(casa: string, config = path.join(casa, '.openclaw', 'openclaw.json')): Promise<Vista> {
  const { stato, extraDirs } = await leggiExtraDirs(config)
  const defs = definizioni(casa, extraDirs)
  const conteggio = { voci: MAX_VOCI, troncata: false }
  const perRadice = new Map<string, Trovata[]>()
  for (const def of defs) perRadice.set(def.id, await cerca(def.percorso, def.salta, conteggio))

  const radici: Radice[] = await Promise.all(
    defs.map(async def => ({
      id: def.id,
      etichetta: def.etichetta,
      percorso: conTilde(def.percorso, casa),
      esiste: (await fs.stat(def.percorso).catch(() => undefined))?.isDirectory() === true,
      vedono: STRUMENTI.filter(s => def.regole[s] !== undefined),
      skill: perRadice.get(def.id)?.length ?? 0,
    })),
  )

  const perId = new Map<string, { def: Definizione; trovata: Trovata }[]>()
  for (const def of defs) {
    for (const trovata of perRadice.get(def.id) ?? []) {
      const id = trovata.segmenti[trovata.segmenti.length - 1] ?? ''
      perId.set(id, [...(perId.get(id) ?? []), { def, trovata }])
    }
  }
  const skill: SkillVista[] = [...perId.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, copie]) => {
      const da = { 'claude-code': null, opencode: null, openclaw: null } as Record<Strumento, string | null>
      for (const strumento of STRUMENTI) {
        let migliore: { rango: number; radice: string } | undefined
        for (const { def, trovata } of copie) {
          const regola = def.regole[strumento]
          if (regola === undefined || trovata.segmenti.length > regola.profondita) continue
          if (migliore === undefined || regola.rango > migliore.rango) migliore = { rango: regola.rango, radice: def.id }
        }
        da[strumento] = migliore?.radice ?? null
      }
      const prima = copie[0]!.trovata
      return {
        id,
        nome: prima.nome === '' ? id : prima.nome,
        descrizione: copie.map(c => c.trovata.descrizione).find(d => d !== '') ?? '',
        posti: copie.map(({ def, trovata }) => ({
          radice: def.id,
          percorso: conTilde(path.join(def.percorso, ...trovata.segmenti), casa),
          collegamento: trovata.collegamento,
        })),
        da,
      }
    })

  const manca = radici.some(r => (r.id === 'claude' || r.id === 'claude-ai') && r.skill > 0 && !r.vedono.includes('openclaw'))
  const nuove = [...extraDirs, '~/.claude/skills']
  // Il valore va tra apici: una voce con un apice nel nome non si può scrivere in modo sicuro, e allora il comando non si propone.
  const comando = manca && stato !== 'illeggibile' && nuove.every(voce => !voce.includes("'")) ? `openclaw config set skills.load.extraDirs '${JSON.stringify(nuove)}' --strict-json` : undefined
  return { radici, skill, openclaw: { config: stato, extraDirs, ...(comando === undefined ? {} : { comando }) }, troncata: conteggio.troncata }
}
