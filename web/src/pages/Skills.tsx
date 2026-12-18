// Le skill: prima le proposte da decidere (con le differenze), poi quelle aggiornate da qui, poi le tue skill da
// migliorare con le correzioni, e infine tutte le skill che Claude vede, per origine (in sola lettura).
import { useEffect, useMemo, useRef, useState } from 'react'

import { call, day, num, useLive, type Catalog, type LearnSkill, type Learning, type Proposal, type SkillEntry, type Strumento, type VistaSkill } from '../api'
import { Empty, ModelTag, useNotice } from '../parts/ui'
import { SkillTue, type SkillCliccata } from './SkillTue'

const MODELS = [
  ['sonnet', 'Sonnet'],
  ['opus', 'Opus'],
  ['fable', 'Fable'],
] as const
const MAX_CORRECTION = 300
const STRUMENTI: [Strumento, string][] = [
  ['claude-code', 'Claude Code'],
  ['opencode', 'opencode'],
  ['openclaw', 'OpenClaw'],
]
const ORIGINS: [SkillEntry['origin'], string][] = [
  ['personale', 'Tue, in ~/.claude/skills'],
  ['progetto', 'Del progetto'],
  ['claude.ai', 'Sincronizzate da claude.ai'],
  ['plugin', 'Dai plugin'],
]

/** Differenze riga per riga (sottosequenza comune più lunga): ' ' uguale, '-' tolta, '+' aggiunta. */
export function diffLines(before: string, after: string): [' ' | '-' | '+', string][] {
  const a = before.replace(/\s+$/, '').split('\n')
  const b = after.replace(/\s+$/, '').split('\n')
  const common = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      (common[i] as number[])[j] = a[i] === b[j] ? (common[i + 1]?.[j + 1] ?? 0) + 1 : Math.max(common[i + 1]?.[j] ?? 0, common[i]?.[j + 1] ?? 0)
  const out: [' ' | '-' | '+', string][] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push([' ', a[i] ?? ''])
      i++
      j++
    } else if ((common[i + 1]?.[j] ?? 0) >= (common[i]?.[j + 1] ?? 0)) out.push(['-', a[i++] ?? ''])
    else out.push(['+', b[j++] ?? ''])
  }
  while (i < a.length) out.push(['-', a[i++] ?? ''])
  while (j < b.length) out.push(['+', b[j++] ?? ''])
  return out
}

export function Skills({ catalog }: { catalog?: Catalog }) {
  const learning = useLive<Learning>('/api/skills', 'skills')
  const show = useNotice()
  const [isBusy, setBusy] = useState(false)
  const lastSeq = useRef<number>(undefined)
  /** Le correzioni scritte e non ancora salvate: un aggiornamento della pagina non le cancella. */
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [cliccata, setCliccata] = useState<SkillCliccata>()
  const savingDraft = useRef<string>(undefined)
  const data = learning.data

  // Un esito nuovo della mod chiude l'azione in corso e si mostra una volta.
  useEffect(() => {
    if (!data?.ready) return
    if (lastSeq.current !== undefined && data.seq !== lastSeq.current) {
      setBusy(false)
      const saved = savingDraft.current
      if (saved !== undefined && data.ok) setDrafts(d => Object.fromEntries(Object.entries(d).filter(([k]) => k !== saved)))
      savingDraft.current = undefined
      if (data.message) show(data.message, !data.ok)
    }
    lastSeq.current = data.seq
  }, [data, show])

  const act = async (action: string, body: unknown, waiting: string) => {
    if (isBusy) return
    setBusy(true)
    show(waiting)
    try {
      await call('POST', `/api/skills/${action}`, body)
    } catch (err) {
      setBusy(false)
      show((err as Error).message, true)
    }
  }

  const open = new Set(data?.ready ? data.proposals.map(p => p.skill) : [])
  const byOrigin = useMemo(() => {
    const groups = new Map<string, SkillEntry[]>()
    for (const s of catalog?.skills ?? []) groups.set(s.origin, [...(groups.get(s.origin) ?? []), s])
    return groups
  }, [catalog])

  return (
    <section className="page">
      <header className="page-head">
        <h1>Skill</h1>
        <p className="lead">Claude propone, tu decidi: nessuna skill cambia senza la tua approvazione</p>
      </header>

      <section className="section">
        <header className="section-head">
          <h2>Proposte da decidere</h2>
        </header>
        {!data?.ready ? (
          <Empty>In attesa della sessione di Claude Code…</Empty>
        ) : data.proposals.length === 0 ? (
          <Empty>Nessuna proposta da decidere. Scrivi una correzione su una tua skill e chiedi una proposta</Empty>
        ) : (
          data.proposals.map(p => <ProposalView key={p.id} proposal={p} isBusy={isBusy} act={act} />)
        )}
      </section>

      <section className="section">
        <header className="section-head">
          <h2>Aggiornate da qui</h2>
        </header>
        {!data?.ready || data.installs.length === 0 ? (
          <Empty>Ancora nessuna skill aggiornata da qui</Empty>
        ) : (
          <ul className="rows">
            {data.installs.map(i => (
              <li key={i.id} className="row">
                <span className="meta">{day(i.at)}</span>
                <span className="row-main">
                  <strong>{i.skill}</strong>
                </span>
                {i.undone ? (
                  <span className="meta">annullata</span>
                ) : (
                  <button type="button" disabled={isBusy} onClick={() => void act('undo', { id: i.id }, `Rimetto la versione precedente di ${i.skill}…`)}>
                    Annulla
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="section">
        <header className="section-head">
          <h2>Da migliorare</h2>
          <p className="muted">Le tue skill personali: scrivi cosa sbagliano, poi chiedi una proposta</p>
        </header>
        {data?.ready && <Settings learning={data} isBusy={isBusy} act={act} />}
        {!data?.ready ? null : data.skills.length === 0 ? (
          <Empty>Nessuna skill personale in ~/.claude/skills. Quelle di claude.ai e dei plugin sono qui sotto, in sola lettura</Empty>
        ) : (
          <div className="skill-grid">
            {data.skills.map(s => (
              <LearnCard
                key={s.name}
                skill={s}
                hasProposal={open.has(s.name)}
                isBusy={isBusy}
                draft={drafts[s.name] ?? ''}
                setDraft={text => setDrafts(d => ({ ...d, [s.name]: text }))}
                onSave={text => {
                  savingDraft.current = s.name
                  void act('correction', { skill: s.name, text }, 'Salvo la correzione…')
                }}
                onLearn={() => void act('learn', { skill: s.name }, `Chiedo una proposta per ${s.name}: può volerci un minuto…`)}
              />
            ))}
          </div>
        )}
      </section>

      <section className="section">
        <header className="section-head">
          <h2>Tutte le skill</h2>
          <button type="button" className="link" onClick={() => void call('POST', '/api/catalog/refresh', {})}>
            Aggiorna l’elenco
          </button>
        </header>
        {catalog === undefined ? (
          <Empty>In attesa della sessione di Claude Code…</Empty>
        ) : catalog.skills.length === 0 ? (
          <Empty>Claude non vede nessuna skill</Empty>
        ) : (
          ORIGINS.map(([origin, label]) => {
            const list = byOrigin.get(origin) ?? []
            return list.length === 0 ? null : (
              <section key={origin} className="skill-origin">
                <h3 className="sub-title">
                  {label} <span className="meta">{list.length}</span>
                </h3>
                <ul className="catalog-list">
                  {list.map(s => (
                    <li key={s.path}>
                      <button type="button" className="row-button" onClick={() => setCliccata({ nome: s.name, path: s.path, dove: label, tua: s.origin === 'personale' })}>
                        <span className="catalog-name">{s.name}</span>
                        {s.plugin && <span className="meta">{s.plugin}</span>}
                        <span className="catalog-desc">{s.description}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )
          })
        )}
      </section>

      <SkillTue learning={learning.data} cliccata={cliccata} onChiudi={() => setCliccata(undefined)} />
      <ChiVede onApri={setCliccata} />
    </section>
  )
}

/** Quali strumenti leggono le skill della casa: ognuno cerca in cartelle sue, e una skill messa nel posto sbagliato non la vede nessuno. */
function ChiVede({ onApri }: { onApri: (s: SkillCliccata) => void }) {
  const vista = useLive<VistaSkill>('/api/skills/vista', 'catalog')
  const v = vista.data
  const radici = useMemo(() => new Map((v?.radici ?? []).map(r => [r.id, r.etichetta])), [v])
  return (
    <section className="section">
      <header className="section-head">
        <h2>Chi vede cosa</h2>
        <button type="button" className="link" onClick={() => void vista.reload()}>
          Ricontrolla
        </button>
        <p className="muted">Le skill nelle cartelle della tua casa e quali strumenti le leggono. Una skill scritta per Claude (browser, computer…) può comparire altrove senza funzionare</p>
      </header>
      {v === undefined ? (
        <Empty>{vista.error ?? 'Guardo le cartelle…'}</Empty>
      ) : (
        <>
          <div className="table-scroll">
            <table className="table table-static">
              <caption className="visually-hidden">Dove cerca ciascuno strumento</caption>
              <thead>
                <tr>
                  <th scope="col">Cartella</th>
                  <th scope="col">Skill</th>
                  <th scope="col">Lette da</th>
                </tr>
              </thead>
              <tbody>
                {v.radici.map(r => (
                  <tr key={r.id}>
                    <td>
                      {r.etichetta} <span className="meta">{r.esiste ? '' : 'non esiste'}</span>
                    </td>
                    <td className="num">{r.skill}</td>
                    <td>{r.vedono.map(s => STRUMENTI.find(([id]) => id === s)?.[1] ?? s).join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {v.openclaw.comando !== undefined && (
            <div className="vista-comando">
              <p>
                OpenClaw non legge <code>~/.claude/skills</code>. Per fargliele vedere lancia questo comando: il sito non lo esegue, cambia la configurazione di OpenClaw
              </p>
              <pre aria-label="Comando per OpenClaw">
                <code>{v.openclaw.comando}</code>
              </pre>
            </div>
          )}
          {v.openclaw.config === 'illeggibile' && <p className="warn">La configurazione di OpenClaw non si legge: non so quali cartelle extra usi</p>}
          {v.skill.length === 0 ? (
            <Empty>Nessuna skill nelle cartelle della casa</Empty>
          ) : (
            <div className="table-scroll">
              <table className="table table-static">
                <caption className="visually-hidden">Quale strumento vede quale skill</caption>
                <thead>
                  <tr>
                    <th scope="col">Skill</th>
                    {STRUMENTI.map(([id, label]) => (
                      <th key={id} scope="col">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {v.skill.map(s => (
                    <tr key={s.id}>
                      <th scope="row" className="vista-head">
                        <div className="vista-skill">
                          <button
                            type="button"
                            className="link catalog-name"
                            disabled={s.posti.length === 0}
                            onClick={() => {
                              const p = s.posti[0]!
                              onApri({ nome: s.nome, path: `${p.percorso}/SKILL.md`, dove: radici.get(p.radice) ?? p.radice, tua: p.radice === 'claude' || p.radice === 'agents' })
                            }}
                          >
                            {s.nome}
                          </button>
                          {s.descrizione !== '' && <span className="catalog-desc">{s.descrizione}</span>}
                        </div>
                      </th>
                      {STRUMENTI.map(([id, label]) => {
                        const da = s.da[id]
                        return (
                          <td key={id}>
                            {da === null ? (
                              <span className="muted">
                                no<span className="visually-hidden">: {label} non la vede</span>
                              </span>
                            ) : (
                              <span className="vista-si">
                                sì<span className="visually-hidden">: {label} la legge da {radici.get(da) ?? da}</span>
                              </span>
                            )}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {v.troncata && <p className="warn">Troppe cartelle: l’elenco è parziale</p>}
        </>
      )}
    </section>
  )
}

type Act = (action: string, body: unknown, waiting: string) => Promise<void>

function ProposalView({ proposal: p, isBusy, act }: { proposal: Proposal; isBusy: boolean; act: Act }) {
  const lines = useMemo(() => diffLines(p.base, p.next), [p.base, p.next])
  return (
    <article className="proposal">
      <header className="proposal-head">
        <strong>{p.skill}</strong>
        <ModelTag model={p.model} />
        <span className="meta">
          {day(p.createdAt)} · {num(p.usage.in)} token in, {num(p.usage.out)} out · impronta {p.hash.slice(0, 12)}
        </span>
      </header>
      <pre className="diff" aria-label={`Differenze proposte per ${p.skill}`}>
        {lines.map(([kind, text], i) => (
          <span key={i} className={kind === '+' ? 'is-add' : kind === '-' ? 'is-del' : undefined}>
            {`${kind} ${text}\n`}
          </span>
        ))}
      </pre>
      <footer className="proposal-actions">
        <button type="button" disabled={isBusy} onClick={() => void act('reject', { id: p.id }, 'Rifiuto la proposta…')}>
          Rifiuta
        </button>
        <button type="button" className="primary" disabled={isBusy} onClick={() => void act('approve', { id: p.id, hash: p.hash }, `Installo la nuova versione di ${p.skill}…`)}>
          Approva e installa
        </button>
      </footer>
    </article>
  )
}

function Settings({ learning, isBusy, act }: { learning: Learning; isBusy: boolean; act: Act }) {
  const [model, setModel] = useState(learning.settings.model)
  const [perDay, setPerDay] = useState(learning.settings.perDay)
  const [protectAll, setProtectAll] = useState(learning.settings.protectAll)
  const key = JSON.stringify(learning.settings)
  useEffect(() => {
    const s = JSON.parse(key) as Learning['settings']
    setModel(s.model)
    setPerDay(s.perDay)
    setProtectAll(s.protectAll)
  }, [key])
  return (
    <div className="settings">
      <label>
        <span>Modello delle proposte</span>
        <select value={model} onChange={e => setModel(e.target.value)}>
          {MODELS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Proposte al giorno</span>
        <input type="number" min={1} max={20} value={perDay} onChange={e => setPerDay(Number(e.target.value))} />
      </label>
      <label className="check">
        <input type="checkbox" checked={protectAll} onChange={e => setProtectAll(e.target.checked)} />
        <span>Proteggi da Claude tutte le skill personali, non solo quelle aggiornate da qui</span>
      </label>
      <button type="button" disabled={isBusy} onClick={() => void act('settings', { model, perDay, protectAll }, 'Salvo le impostazioni…')}>
        Salva le impostazioni
      </button>
      <p className="meta">
        Oggi {learning.consumo.calls} di {learning.settings.perDay} proposte · {num(learning.consumo.in)} token in, {num(learning.consumo.out)} out
      </p>
    </div>
  )
}

interface LearnProps {
  skill: LearnSkill
  hasProposal: boolean
  isBusy: boolean
  draft: string
  setDraft: (text: string) => void
  onSave: (text: string) => void
  onLearn: () => void
}

function LearnCard({ skill, hasProposal, isBusy, draft, setDraft, onSave, onLearn }: LearnProps) {
  const show = useNotice()
  return (
    <article className="learn-card">
      <header className="learn-head">
        <strong>{skill.name}</strong>
        {skill.managed && <span className="meta">aggiornata da qui</span>}
        {skill.stale && <span className="warn">ferma da 60 giorni</span>}
      </header>
      <p className="meta">
        {skill.lastUsed ? `Ultimo uso ${day(skill.lastUsed)} · ${skill.count} usi` : 'Mai usata da quando c’è il plugin'} · {skill.tests} test riparati ·{' '}
        {skill.revisore} modifiche del revisore
      </p>
      {skill.corrections.length > 0 && (
        <ul className="corrections">
          {skill.corrections.map(c => (
            <li key={c.id}>
              <span className="meta">{day(c.t)}</span> {c.text}
            </li>
          ))}
        </ul>
      )}
      <textarea
        rows={2}
        maxLength={MAX_CORRECTION}
        value={draft}
        placeholder="Es. usa sempre pnpm"
        aria-label={`Correzione per ${skill.name}`}
        onChange={e => setDraft(e.target.value)}
      />
      <footer className="learn-actions">
        <button
          type="button"
          disabled={isBusy}
          onClick={() => (draft.trim() === '' ? show('Scrivi la correzione prima di salvarla', true) : onSave(draft.trim()))}
        >
          Aggiungi correzione
        </button>
        <button
          type="button"
          className="primary"
          disabled={isBusy || skill.corrections.length === 0 || hasProposal}
          title={skill.corrections.length === 0 ? 'Scrivi prima almeno una correzione' : hasProposal ? 'C’è già una proposta aperta' : undefined}
          onClick={onLearn}
        >
          Proponi un miglioramento
        </button>
      </footer>
    </article>
  )
}
