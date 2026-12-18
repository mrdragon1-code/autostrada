// Le tue skill, modificabili dal sito: quelle in ~/.claude/skills e ~/.agents/skills (figlie dirette, non collegamenti).
// Si crea, si modifica il SKILL.md e si mette nel cestino del cervello. Le skill protette restano bloccate per Claude, non per te.
import { useState, type FormEvent } from 'react'

import { call, useLive, type Learning, type VistaSkill } from '../api'
import { Dialog, Empty, Icon, useNotice } from '../parts/ui'

type Radice = 'claude' | 'agents'
interface Tua {
  radice: Radice
  nome: string
  descrizione: string
  percorso: string
}
const ETICHETTE: Record<Radice, string> = { claude: '~/.claude/skills', agents: '~/.agents/skills (anche opencode e OpenClaw)' }
const NOME = '[a-z0-9][a-z0-9_\\-]{0,63}'

/** Le skill che il sito sa modificare: nella radice giusta, una cartella sotto, non un collegamento. */
function tue(v: VistaSkill): Tua[] {
  const out: Tua[] = []
  for (const s of v.skill) {
    for (const p of s.posti) {
      if ((p.radice !== 'claude' && p.radice !== 'agents') || p.collegamento) continue
      const parti = p.percorso.split('/')
      const nome = parti.at(-1) ?? ''
      const base = p.radice === 'claude' ? '~/.claude/skills' : '~/.agents/skills'
      if (parti.slice(0, -1).join('/') !== base || !new RegExp(`^${NOME}$`).test(nome) || nome === 'synced') continue
      out.push({ radice: p.radice, nome, descrizione: s.descrizione, percorso: p.percorso })
    }
  }
  return out.sort((a, b) => a.nome.localeCompare(b.nome) || a.radice.localeCompare(b.radice))
}

/** Una skill cliccata altrove nella pagina: il suo `SKILL.md` (assoluto o con `~`). */
export interface SkillCliccata {
  nome: string
  path: string
  dove: string
  /** Viene da ~/.claude/skills o ~/.agents/skills (non da un progetto o da un plugin). */
  tua: boolean
}

/** La tua skill che sta in quel `SKILL.md`, se il sito la sa modificare. */
// Il percorso assoluto (dal catalogo) si confronta solo se la skill viene dalle tue cartelle: una skill di progetto con lo stesso
// nome finisce anche lei in `.../.claude/skills/<nome>/SKILL.md`.
const tuaDi = (lista: Tua[], c: SkillCliccata) => lista.find(t => c.path === `${t.percorso}/SKILL.md` || (c.tua && c.path.endsWith(`${t.percorso.slice(1)}/SKILL.md`)))

export function SkillTue({ learning, cliccata, onChiudi }: { learning?: Learning; cliccata?: SkillCliccata; onChiudi: () => void }) {
  const vista = useLive<VistaSkill>('/api/skills/vista', 'catalog')
  const [aperta, setAperta] = useState<Tua | 'nuova' | undefined>(undefined)
  const v = vista.data
  const lista = v === undefined ? [] : tue(v)
  const tuaCliccata = cliccata === undefined ? undefined : tuaDi(lista, cliccata)
  const chiudi = () => {
    setAperta(undefined)
    onChiudi()
  }
  const agentsEsiste = v?.radici.some(r => r.id === 'agents' && r.esiste) ?? false
  const protetta = (nome: string) => learning?.settings.protectAll === true || learning?.skills.some(s => s.name === nome && s.managed) === true

  return (
    <section className="section">
      <header className="section-head">
        <h2>Le tue skill</h2>
        <button type="button" className="primary section-action" onClick={() => setAperta('nuova')} disabled={v === undefined}>
          <Icon name="plus" />
          Nuova skill
        </button>
        <p className="muted">Crea, modifica o elimina le skill delle tue cartelle. Valgono dalla prossima sessione; eliminate finiscono nel cestino del cervello</p>
      </header>
      {v === undefined ? (
        <Empty>{vista.error ?? 'Guardo le cartelle…'}</Empty>
      ) : lista.length === 0 ? (
        <Empty>Nessuna skill tua: creane una con «Nuova skill»</Empty>
      ) : (
        <ul className="rows">
          {lista.map(t => (
            <li key={`${t.radice}-${t.nome}`} className="row">
              <button type="button" className="row-main row-button" onClick={() => setAperta(t)}>
                <strong>{t.nome}</strong>
                <span className="row-sub">
                  {t.percorso}
                  {protetta(t.nome) ? ' · Claude non può modificarla' : ''}
                  {t.descrizione !== '' ? ` · ${t.descrizione}` : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {aperta === 'nuova' && <NuovaSkill agentsEsiste={agentsEsiste} onClose={() => setAperta(undefined)} onCreata={async t => (await vista.reload(), setAperta(t))} />}
      {(aperta ?? tuaCliccata) !== undefined && aperta !== 'nuova' && (
        <ModificaSkill key={`${(aperta ?? tuaCliccata)!.radice}-${(aperta ?? tuaCliccata)!.nome}`} skill={(aperta ?? tuaCliccata)!} onClose={chiudi} onCambiata={() => vista.reload()} />
      )}
      {aperta === undefined && cliccata !== undefined && tuaCliccata === undefined && v !== undefined && (
        <SkillAltrui
          key={cliccata.path}
          skill={cliccata}
          onClose={chiudi}
          onCopiata={async nome => {
            await vista.reload()
            onChiudi()
            setAperta({ radice: 'claude', nome, descrizione: '', percorso: `~/.claude/skills/${nome}` })
          }}
        />
      )}
    </section>
  )
}

function NuovaSkill({ agentsEsiste, onClose, onCreata }: { agentsEsiste: boolean; onClose: () => void; onCreata: (t: Tua) => Promise<void> }) {
  const [radice, setRadice] = useState<Radice>('claude')
  const [nome, setNome] = useState('')
  const [descrizione, setDescrizione] = useState('')
  const [errore, setErrore] = useState<string>()
  const [isBusy, setBusy] = useState(false)
  const show = useNotice()

  const crea = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setErrore(undefined)
    try {
      await call('POST', '/api/skill-files/new', { root: radice, name: nome.trim(), description: descrizione })
      show(`Skill «${nome.trim()}» creata: scrivi le istruzioni`)
      await onCreata({ radice, nome: nome.trim(), descrizione, percorso: `${radice === 'claude' ? '~/.claude/skills' : '~/.agents/skills'}/${nome.trim()}` })
    } catch (err) {
      setErrore((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog title="Nuova skill" onClose={onClose}>
      <form className="form" onSubmit={e => void crea(e)}>
        {agentsEsiste && (
          <label>
            <span>Cartella</span>
            <select value={radice} onChange={e => setRadice(e.target.value as Radice)}>
              <option value="claude">{ETICHETTE.claude}</option>
              <option value="agents">{ETICHETTE.agents}</option>
            </select>
          </label>
        )}
        <label>
          <span>Nome</span>
          <input value={nome} onChange={e => setNome(e.target.value)} required maxLength={64} pattern={NOME} autoComplete="off" spellCheck={false} />
          <small className="hint">Minuscole, numeri, - e _: è anche il nome della cartella.</small>
        </label>
        <label>
          <span>Descrizione</span>
          <textarea rows={3} value={descrizione} onChange={e => setDescrizione(e.target.value)} maxLength={1024} required />
          <small className="hint">Dice a Claude quando usarla: «Usala quando…».</small>
        </label>
        {errore !== undefined && (
          <p className="form-error" role="alert">
            {errore}
          </p>
        )}
        <footer className="dialog-actions">
          <button type="button" onClick={onClose}>
            Annulla
          </button>
          <button type="submit" className="primary" disabled={isBusy}>
            {isBusy ? 'Creo…' : 'Crea skill'}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}

function ModificaSkill({ skill, onClose, onCambiata }: { skill: Tua; onClose: () => void; onCambiata: () => Promise<void> }) {
  const file = useLive<{ text: string; etag: string }>(`/api/skill-files?root=${skill.radice}&name=${encodeURIComponent(skill.nome)}`, 'catalog')
  const [testo, setTesto] = useState<string>()
  const [etag, setEtag] = useState<string>()
  const [conferma, setConferma] = useState<string>()
  const [errore, setErrore] = useState<string>()
  const [isBusy, setBusy] = useState(false)
  const show = useNotice()
  // Il testo si prende dal file una volta sola: le modifiche dopo restano tue finché non salvi.
  const bozza = testo ?? file.data?.text
  const base = etag ?? file.data?.etag

  const salva = async (e: FormEvent) => {
    e.preventDefault()
    if (bozza === undefined || base === undefined) return
    setBusy(true)
    setErrore(undefined)
    try {
      const r = await call<{ etag: string }>('POST', '/api/skill-files/save', { root: skill.radice, name: skill.nome, text: bozza, etag: base })
      setEtag(r.etag)
      setTesto(bozza)
      await onCambiata()
      show(`«${skill.nome}» salvata: vale dalla prossima sessione`)
    } catch (err) {
      setErrore((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const elimina = async () => {
    if (base === undefined) return
    setBusy(true)
    setErrore(undefined)
    try {
      const r = await call<{ cestino: string }>('POST', '/api/skill-files/trash', { root: skill.radice, name: skill.nome, etag: base, confirm: conferma })
      await onCambiata()
      show(`«${skill.nome}» è nel cestino del cervello (${r.cestino})`)
      onClose()
    } catch (err) {
      setErrore((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog title={`Skill ${skill.nome}`} wide onClose={onClose}>
      {bozza === undefined ? (
        <Empty>{file.error ?? 'Apro la skill…'}</Empty>
      ) : (
        <form className="form" onSubmit={e => void salva(e)}>
          <label className="is-wide">
            <span>{skill.percorso}/SKILL.md</span>
            <textarea
              className="prompt-editor"
              rows={20}
              value={bozza}
              onChange={e => {
                // L'etag resta quello del testo da cui sei partito: se il file cambia altrove mentre scrivi, il salvataggio si ferma.
                if (etag === undefined) setEtag(base)
                setTesto(e.target.value)
              }}
              maxLength={200_000}
              spellCheck={false}
            />
            <small className="hint">In cima resta il frontmatter con name: {skill.nome} e description.</small>
          </label>
          {conferma !== undefined && (
            <label>
              <span>Per eliminarla riscrivi il nome: {skill.nome}</span>
              <input value={conferma} onChange={e => setConferma(e.target.value)} autoFocus autoComplete="off" spellCheck={false} />
              <small className="hint">La cartella intera va nel cestino del cervello (.cestino/…/skill/); si recupera rimettendola in {skill.percorso.replace(/\/[^/]+$/, '')}.</small>
            </label>
          )}
          {errore !== undefined && (
            <p className="form-error" role="alert">
              {errore}
            </p>
          )}
          <footer className="dialog-actions">
            {conferma === undefined ? (
              <button type="button" className="danger" disabled={isBusy} onClick={() => setConferma('')}>
                Elimina…
              </button>
            ) : (
              <button type="button" className="danger" disabled={isBusy || conferma !== skill.nome} onClick={() => void elimina()}>
                {isBusy ? 'Elimino…' : 'Elimina la skill'}
              </button>
            )}
            <button type="button" onClick={onClose}>
              Chiudi
            </button>
            <button type="submit" className="primary" disabled={isBusy || testo === undefined}>
              {isBusy ? 'Salvo…' : 'Salva'}
            </button>
          </footer>
        </form>
      )}
    </Dialog>
  )
}

/** Una skill di claude.ai, di un plugin o di un progetto: si legge e, per cambiarla, se ne fa una copia tua. */
function SkillAltrui({ skill, onClose, onCopiata }: { skill: SkillCliccata; onClose: () => void; onCopiata: (nome: string) => Promise<void> }) {
  const file = useLive<{ text: string }>(`/api/skill-files/originale?path=${encodeURIComponent(skill.path)}`, 'catalog')
  const [errore, setErrore] = useState<string>()
  const [isBusy, setBusy] = useState(false)
  const show = useNotice()

  const copia = async () => {
    setBusy(true)
    setErrore(undefined)
    try {
      const r = await call<{ name: string }>('POST', '/api/skill-files/copia', { path: skill.path })
      show(`Copia di «${skill.nome}» creata in ~/.claude/skills/${r.name}: ora la puoi modificare`)
      await onCopiata(r.name)
    } catch (err) {
      setErrore((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog title={`Skill ${skill.nome}`} wide onClose={onClose}>
      <p className="meta">
        {skill.dove}: dal sito non si modifica qui, perché la riscrivono il plugin, claude.ai o lo strumento che la porta. Per cambiarla fanne una copia tua in ~/.claude/skills: Claude userà la tua
        {skill.dove.startsWith('Dai plugin') ? ' accanto a quella del plugin (che resta con il suo nome)' : ' al posto di questa'}, e nessuna sincronizzazione la tocca.
      </p>
      {file.data === undefined ? (
        <Empty>{file.error ?? 'Apro la skill…'}</Empty>
      ) : (
        <pre className="prompt-editor skill-sola-lettura" tabIndex={0} aria-label={`Testo di ${skill.nome}, in sola lettura`}>
          {file.data.text}
        </pre>
      )}
      {errore !== undefined && (
        <p className="form-error" role="alert">
          {errore}
        </p>
      )}
      <footer className="dialog-actions">
        <button type="button" onClick={onClose}>
          Chiudi
        </button>
        <button type="button" className="primary" disabled={isBusy || file.data === undefined} onClick={() => void copia()}>
          {isBusy ? 'Copio…' : 'Modifica una copia tua'}
        </button>
      </footer>
    </Dialog>
  )
}
