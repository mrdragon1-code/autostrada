// Il cervello per opencode: stesse note, stessa pertinenza e stesso prompt di Claude Code, letti con `mod/hooks/brain.ts`.
import { homedir } from 'node:os'

import { ensureBrain, ensureCard, indiceBiblioteca, isoDay, loadNotes, newProjects, projectFor, systemSection, touchActivity, userPrompt, type Project } from '../../mod/hooks/brain.ts'
import { collegate } from '../../mod/hooks/grafo.ts'
import { relevant, type Note } from '../../mod/hooks/notes.ts'
import { join, projectSlug } from '../../mod/hooks/paths.ts'
import { motore } from './motore.ts'

export const cartellaCervello = (override?: string) => override || process.env.AUTOSTRADA_CERVELLO || join(homedir(), '.claude', 'cervello')

export interface Cervello {
  brain: string
  project: Project
  /** La sezione fissa da aggiungere al prompt di sistema. */
  sezione: string
  /** Le note pertinenti a un testo, senza ripetere quelle già date a quella sessione. */
  pertinenti(session: string, testo: string): Promise<string | undefined>
  dimentica(session: string): void
}

/** Apre il cervello per una cartella di lavoro: crea la scheda se manca e segna l'attività di oggi. */
export async function apriCervello(cwd: string, brainDir?: string): Promise<Cervello> {
  const brain = cartellaCervello(brainDir)
  const claudeDir = join(brain, '..')
  await ensureBrain(motore, brain)
  const projects = newProjects(claudeDir, brain)
  const project = await projectFor(motore, projects, projectSlug(cwd), cwd)
  await ensureCard(motore, projects, project, isoDay(Date.now()))
  await touchActivity(motore, project, isoDay(Date.now()))
  const sezione = systemSection(brain, project, await userPrompt(motore, brain), await motore.fs.exists(indiceBiblioteca(brain)))

  const cache = new Map()
  const date = new Map<string, Set<string>>()
  /** Le note collegate già indicate come puntatori a quella sessione. */
  const indicate = new Map<string, Set<string>>()
  return {
    brain,
    project,
    sezione,
    async pertinenti(session, testo) {
      const notes: Note[] = await loadNotes(motore, brain, cache)
      const given = date.get(session) ?? new Set<string>()
      const pick = relevant(notes, project.name, testo, given)
      if (!pick) return undefined
      for (const path of pick.paths) given.add(path)
      date.set(session, given)
      const gia = indicate.get(session) ?? new Set<string>()
      const vicine = collegate(notes, brain, pick.paths, new Set([...given, ...gia]))
      if (!vicine) return pick.text
      for (const path of vicine.paths) gia.add(path)
      indicate.set(session, gia)
      return `${pick.text}\n${vicine.text}`
    },
    dimentica: session => {
      date.delete(session)
      indicate.delete(session)
    },
  }
}
