// Gli agenti di Claude Code come schede: si vedono, si impostano (istruzioni, modello, ragionamento, strumenti, dove girano),
// si creano e si eliminano. La definizione è il file ~/.claude/agents/<nome>.md, «dove gira» sta nel cervello.
import { useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react'

import { call, shortModel, useLive, type Agente, type Agenti, type ElencoPizza, type AgenteNativo } from '../api'
import { Dialog, Empty, Icon, ModelTag, useNotice } from '../parts/ui'

export const MODELS = [
  ['', 'Predefinito', 'il modello predefinito dei subagent'],
  ['inherit', 'Come la sessione', 'lo stesso del Claude principale'],
  ['haiku', 'Haiku', 'il più rapido'],
  ['sonnet', 'Sonnet', 'equilibrato'],
  ['opus', 'Opus', 'più attento'],
  ['fable', 'Fable', 'il più forte'],
] as const
export const EFFORTS = [
  ['', 'Della sessione'],
  ['low', 'low'],
  ['medium', 'medium'],
  ['high', 'high'],
  ['xhigh', 'xhigh'],
  ['max', 'max'],
] as const
const BACKENDS = [
  ['entrambi', 'Entrambi', 'piano Claude, poi PizzaRouter quando il piano finisce; torna al piano dopo il reset'],
  ['piano-claude', 'Solo piano Claude', 'mai PizzaRouter: se il piano finisce, l’agente si ferma'],
  ['pizzarouter', 'Solo PizzaRouter', 'mai il piano Claude'],
] as const

/** I colori che hanno un campione nello stile: un altro valore (o un #rrggbb) usa il colore d'accento. Il nome viene da un file che può scrivere anche un agente. */
const SWATCHES = ['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan']

type Option = readonly [value: string, label: string]
const withCurrent = (options: Option[], current: string): Option[] => (options.some(([value]) => value === current) ? options : [...options, [current, current]])
const labelOf = (table: readonly (readonly string[])[], value: string) => table.find(row => row[0] === value)?.[1] ?? value
const profiloLabel = (profilo: string) =>
  profilo === 'abbonamento'
    ? 'Piano Claude (abbonamento)'
    : profilo === 'pizzarouter'
      ? 'PizzaRouter'
      : profilo.startsWith('provider:')
        ? `Provider «${profilo.slice('provider:'.length)}»`
        : `Chiave API «${profilo.slice('api:'.length)}»`

/** Cosa si sta facendo nella scheda: un agente da cambiare, uno nuovo o niente. */
export type Modifica = Agente | 'nuovo' | undefined

const DEFINIZIONE = ['description', 'prompt', 'model', 'effort', 'tools', 'disallowedTools', 'color', 'maxTurns'] as const
const DOVE = ['backend', 'modello', 'modelloPizza', 'profilo', 'maxSpesa'] as const
type Campo = (typeof DEFINIZIONE)[number] | (typeof DOVE)[number]
type Bozza = Record<Campo | 'name', string>

const bozzaDi = (a?: Agente): Bozza => ({
  name: a?.name ?? '',
  description: a?.description ?? '',
  prompt: a?.prompt ?? '',
  model: a?.model ?? '',
  effort: a?.effort ?? '',
  tools: a?.tools ?? '',
  disallowedTools: a?.disallowedTools ?? '',
  color: a?.color ?? '',
  maxTurns: a?.maxTurns == null ? '' : String(a.maxTurns),
  backend: a?.backend ?? 'entrambi',
  modello: a?.modello ?? '',
  modelloPizza: a?.modelloPizza ?? '',
  profilo: a?.profilo ?? '',
  maxSpesa: a?.maxSpesa == null ? '' : String(a.maxSpesa),
})

/** Solo i campi diversi da come erano: il server tocca solo quelli. */
const cambiati = (bozza: Bozza, base: Bozza): Partial<Record<Campo, string>> =>
  Object.fromEntries([...DEFINIZIONE, ...DOVE].filter(campo => bozza[campo] !== base[campo]).map(campo => [campo, bozza[campo]]))

export function AgentiSezione({
  lista,
  error,
  reload,
  editing,
  onEdit,
}: {
  lista?: Agenti
  error?: string
  reload: () => Promise<void>
  editing: Modifica
  onEdit: (value: Modifica) => void
}) {
  const show = useNotice()
  const saved = async (message: string) => {
    await reload()
    onEdit(undefined)
    show(message)
  }
  const live = editing === undefined || editing === 'nuovo' ? undefined : lista?.agents.find(a => a.name === editing.name)

  return (
    <section className="section">
      <header className="section-head">
        <h2>Agenti</h2>
        <button type="button" className="primary section-action" onClick={() => onEdit('nuovo')} disabled={lista === undefined}>
          <Icon name="plus" />
          Nuovo agente
        </button>
        <p className="muted">
          Sono i file di ~/.claude/agents: valgono per Claude Code e per opencode, dal prossimo lancio. Il revisore non scende mai sotto il modello scritto qui
        </p>
      </header>
      {lista === undefined ? (
        <Empty>{error ?? 'Carico gli agenti…'}</Empty>
      ) : lista.agents.length === 0 ? (
        <Empty>Nessun agente in ~/.claude/agents: creane uno con «Nuovo agente»</Empty>
      ) : (
        <div className="agent-grid">
          {lista.agents.map(a => (
            <AgenteCard key={a.name} agent={a} onEdit={() => onEdit(a)} onDeleted={reload} />
          ))}
        </div>
      )}
      {lista !== undefined && lista.opencode.length > 0 && <Nativi lista={lista} reload={reload} />}
      {lista !== undefined && editing !== undefined && (
        <AgenteDialog
          key={editing === 'nuovo' ? 'nuovo' : `${editing.name}-${editing.etag}`}
          agent={editing === 'nuovo' ? undefined : editing}
          live={live}
          lista={lista}
          onClose={() => onEdit(undefined)}
          onSaved={saved}
          onReload={() => onEdit(live)}
        />
      )}
    </section>
  )
}

const COMPITI_NATIVI: Record<string, string> = {
  build: 'Scrive e modifica il codice: è quello con cui parli di solito.',
  plan: 'Prepara il piano senza modificare i file.',
  general: 'Fa i lavori a più passi che gli affidano gli altri.',
  explore: 'Cerca nel progetto.',
}

/** Gli agenti propri di opencode: non hanno un file, dal sito se ne sceglie solo il modello. */
function Nativi({ lista, reload }: { lista: Agenti; reload: () => Promise<void> }) {
  const pizza = useLive<ElencoPizza>('/api/pizzarouter/modelli', 'catalog')
  return (
    <>
      <h3>Agenti di opencode</h3>
      <p className="muted">
        Il modello vale solo in opencode. Claude passa dal piano o da PizzaRouter con la tua chiave; gli open source solo da PizzaRouter.
        {pizza.data?.errore ? ` Elenco di PizzaRouter non disponibile: ${pizza.data.errore}.` : ''}
      </p>
      <div className="agent-grid">
        {lista.opencode.map(a => (
          <NativoCard key={a.name} agent={a} claude={lista.models} pizza={pizza.data?.modelli ?? []} reload={reload} />
        ))}
      </div>
    </>
  )
}

function NativoCard({ agent, claude, pizza, reload }: { agent: AgenteNativo; claude: string[]; pizza: ElencoPizza['modelli']; reload: () => Promise<void> }) {
  // Il valore è «dove:modello»; vuoto: il modello scelto dentro opencode.
  const salvato =
    agent.backend === 'pizzarouter' && agent.modelloPizza !== '' ? `pizza:${agent.modelloPizza}` : agent.modello !== '' ? `${agent.backend}:${agent.modello}` : ''
  const [scelta, setScelta] = useState<string>()
  const [isBusy, setBusy] = useState(false)
  const show = useNotice()
  const valore = scelta ?? salvato

  const dalPiano = (backend: string): Option[] => claude.map(m => [`${backend}:${m}`, labelOf(MODELS, m)])
  const daPizza = (isClaude: boolean): Option[] => pizza.filter(m => m.claude === isClaude && m.inOpencode).map(m => [`pizza:${m.id}`, m.id])
  const gruppi: [string, Option[]][] = [
    ['Piano Claude, poi PizzaRouter quando finisce', dalPiano('entrambi')],
    ['Solo piano Claude', dalPiano('piano-claude')],
    ['Claude via PizzaRouter (tua chiave)', daPizza(true)],
    ['Open source via PizzaRouter (tua chiave)', daPizza(false)],
  ]
  // Una scelta salvata che non è tra le voci resta visibile.
  const isAltro = valore !== '' && !gruppi.some(([, voci]) => voci.some(v => v[0] === valore))

  const save = async () => {
    const [dove = '', modello = ''] = valore.split(/:(.*)/)
    const riga =
      dove === 'pizza' ? { backend: 'pizzarouter', modello: '', modelloPizza: modello } : { backend: dove || 'entrambi', modello, modelloPizza: '' }
    setBusy(true)
    try {
      await call('POST', '/api/agenti', { name: agent.name, ...riga })
      await reload()
      setScelta(undefined)
      show(`Modello di «${agent.name}» salvato`)
    } catch (err) {
      show((err as Error).message, true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="agent-card" aria-label={agent.name}>
      <header className="agent-head">
        <strong>{agent.name}</strong>
        <span className="meta">di opencode</span>
      </header>
      <p className="agent-desc">{COMPITI_NATIVI[agent.name]}</p>
      <div className="agent-fields">
        <label>
          <span>Modello</span>
          <select value={valore} onChange={e => setScelta(e.target.value)}>
            <option value="">Quello scelto in opencode</option>
            {gruppi.map(([titolo, voci]) => (
              <optgroup key={titolo} label={titolo}>
                {voci.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </optgroup>
            ))}
            {isAltro && <option value={valore}>{valore.replace(/^pizza:/, '')}</option>}
          </select>
        </label>
      </div>
      {valore !== salvato && (
        <footer className="agent-actions">
          <button type="button" className="primary" disabled={isBusy} onClick={() => void save()}>
            {isBusy ? 'Salvo…' : 'Salva'}
          </button>
          <button type="button" disabled={isBusy} onClick={() => setScelta(undefined)}>
            Annulla
          </button>
        </footer>
      )}
    </article>
  )
}

function AgenteCard({ agent, onEdit, onDeleted }: { agent: Agente; onEdit: () => void; onDeleted: () => Promise<void> }) {
  const [isAsking, setAsking] = useState(false)
  const [isBusy, setBusy] = useState(false)
  const show = useNotice()

  const remove = async () => {
    setBusy(true)
    try {
      await call('POST', '/api/agenti/elimina', { name: agent.name, etag: agent.etag })
      await onDeleted()
      show(`«${agent.name}» è nel cestino del cervello`)
    } catch (err) {
      show((err as Error).message, true)
      setAsking(false)
    } finally {
      setBusy(false)
    }
  }

  const pizza = agent.backend === 'pizzarouter' && agent.modelloPizza !== '' ? `opencode: ${agent.modelloPizza}` : undefined
  const facts = [pizza, labelOf(BACKENDS, agent.backend), agent.maxTurns === null ? undefined : `${agent.maxTurns} turni`, agent.tools === '' ? 'tutti gli strumenti' : `strumenti: ${agent.tools}`]
  return (
    <article className="agent-card" aria-label={agent.name}>
      <header className="agent-head">
        <strong>
          {agent.color !== '' && <span className={`swatch is-${SWATCHES.includes(agent.color) ? agent.color : 'custom'}`} aria-hidden="true" />}
          {agent.name}
        </strong>
        <ModelTag model={shortModel(agent.model)} effort={agent.effort} />
      </header>
      <p className="agent-desc">{agent.description}</p>
      <p className="meta agent-facts">{facts.filter(Boolean).join(' · ')}</p>
      {!agent.modificabile && <p className="meta">Il file è un collegamento: la definizione si cambia dove si trova</p>}
      <footer className="agent-actions">
        {isAsking ? (
          <>
            <span className="meta">Il file va nel cestino del cervello.</span>
            <button type="button" className="danger" disabled={isBusy} onClick={() => void remove()}>
              {isBusy ? 'Elimino…' : 'Sì, elimina'}
            </button>
            <button type="button" autoFocus disabled={isBusy} onClick={() => setAsking(false)}>
              No
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={onEdit}>
              <Icon name="settings" />
              Impostazioni
            </button>
            <button type="button" className="danger" disabled={!agent.modificabile} onClick={() => setAsking(true)} aria-label={`Elimina ${agent.name}`}>
              <Icon name="trash" />
              Elimina
            </button>
          </>
        )}
      </footer>
    </article>
  )
}

function Field({ label, hint, wide = false, children }: { label: string; hint?: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className={wide ? 'is-wide' : undefined}>
      <span>{label}</span>
      {children}
      {hint !== undefined && <small className="hint">{hint}</small>}
    </label>
  )
}

function AgenteDialog({
  agent,
  live,
  lista,
  onClose,
  onSaved,
  onReload,
}: {
  agent: Agente | undefined
  live: Agente | undefined
  lista: Agenti
  onClose: () => void
  onSaved: (message: string) => Promise<void>
  onReload: () => void
}) {
  const [base] = useState(() => bozzaDi(agent))
  const [bozza, setBozza] = useState(base)
  const pizza = useLive<ElencoPizza>('/api/pizzarouter/modelli', 'catalog')
  const [isBusy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const set = (campo: keyof Bozza) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setBozza(b => ({ ...b, [campo]: e.target.value }))
  const patch = cambiati(bozza, base)
  const isNew = agent === undefined
  const isStale = agent !== undefined && live !== undefined && live.etag !== agent.etag
  const isGone = agent !== undefined && live === undefined
  const isReady = isNew ? bozza.name.trim() !== '' && bozza.description.trim() !== '' && bozza.prompt.trim() !== '' : Object.keys(patch).length > 0
  const { limiti } = lista

  const models: Option[] = withCurrent([['', 'Predefinito'], ['inherit', 'Come la sessione'], ...lista.models.map((m): Option => [m, labelOf(MODELS, m)])], bozza.model)
  const efforts: Option[] = withCurrent([['', 'Della sessione'], ...lista.efforts.map((e): Option => [e, e])], bozza.effort)
  const colors: Option[] = withCurrent([['', 'Nessuno'], ...lista.colors.map((c): Option => [c, c])], bozza.color)
  const profili: Option[] = withCurrent([['', 'Lo scelgo a ogni lancio'], ...lista.profili.map((p): Option => [p, profiloLabel(p)])], bozza.profilo)
  const opencode: Option[] = [['', 'Quello scritto sopra'], ...lista.models.map((m): Option => [m, labelOf(MODELS, m)])]
  const fisso = bozza.backend === 'pizzarouter' ? bozza.modelloPizza : ''
  const elenco = pizza.data?.modelli ?? []
  // Un modello salvato che PizzaRouter non elenca più resta comunque visibile e scelto.
  const vociPizza = fisso === '' || elenco.some(m => m.id === fisso) ? elenco : [...elenco, { id: fisso, claude: fisso.startsWith('claude-'), inOpencode: true }]
  const gruppiPizza = [
    ['Open source, via PizzaRouter (solo opencode)', vociPizza.filter(m => !m.claude)],
    ['Claude via PizzaRouter (solo opencode)', vociPizza.filter(m => m.claude)],
  ] as const
  const notaModello =
    fisso !== ''
      ? `opencode userà ${fisso}. In Claude Code resta ${labelOf(MODELS, bozza.model) || 'il predefinito'}: lì PizzaRouter non si usa.`
      : pizza.data?.errore
        ? `Elenco di PizzaRouter non disponibile: ${pizza.data.errore}.`
        : (MODELS.find(m => m[0] === bozza.model)?.[2] ?? 'scritto nel file')

  // Un modello di PizzaRouter porta con sé il backend; tornando a un Claude torna il backend di prima.
  const scegliModello = (valore: string) =>
    setBozza(b => {
      if (valore.startsWith('pizza:')) return { ...b, backend: 'pizzarouter', modelloPizza: valore.slice('pizza:'.length) }
      // Un `modelloPizza` rimasto su un altro backend non conta: il backend resta quello, senza riaprire la via a PizzaRouter.
      if (b.backend !== 'pizzarouter' || b.modelloPizza === '') return { ...b, model: valore, modelloPizza: '' }
      const backend = base.backend === 'pizzarouter' && base.modelloPizza !== '' ? 'entrambi' : base.backend
      return { ...b, backend, model: valore, modelloPizza: '' }
    })

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(undefined)
    try {
      if (agent === undefined) await call('POST', '/api/agenti/nuovo', { name: bozza.name.trim(), ...patch })
      else await call('POST', '/api/agenti', { name: agent.name, etag: agent.etag, ...patch })
      await onSaved(agent === undefined ? `Agente «${bozza.name.trim()}» creato` : `«${agent.name}» salvato`)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog title={agent === undefined ? 'Nuovo agente' : `Impostazioni di ${agent.name}`} wide onClose={onClose}>
      {isStale && (
        <p className="form-note" role="status">
          Il file dell’agente è cambiato fuori da questa scheda.{' '}
          <button type="button" className="link" onClick={onReload}>
            Ricarica i valori dal file
          </button>
        </p>
      )}
      <form className="form agent-form" onSubmit={e => void submit(e)}>
        <fieldset>
          <legend>Come lavora</legend>
          {isNew && (
            <Field label="Nome" hint="Minuscole, numeri, - e _. È il nome con cui Claude lo chiama." wide>
              <input value={bozza.name} onChange={set('name')} required maxLength={64} pattern="[a-z0-9][a-z0-9_\-]{0,63}" autoComplete="off" spellCheck={false} />
            </Field>
          )}
          <Field label="Descrizione" hint="Dice a Claude quando chiamare questo agente." wide>
            <textarea rows={2} value={bozza.description} onChange={set('description')} maxLength={1500} required />
          </Field>
          <Field label="Istruzioni" hint="Come lavora e cosa consegna: è il prompt dell’agente." wide>
            <textarea className="prompt-editor" rows={12} value={bozza.prompt} onChange={set('prompt')} maxLength={50_000} required />
          </Field>
          <Field label="Modello" hint={notaModello}>
            <select value={fisso === '' ? bozza.model : `pizza:${fisso}`} onChange={e => scegliModello(e.target.value)}>
              <optgroup label="Claude (Claude Code e opencode)">
                {models.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </optgroup>
              {gruppiPizza.map(([titolo, voci]) => (
                <optgroup key={titolo} label={titolo}>
                  {voci.map(m => (
                    <option key={m.id} value={`pizza:${m.id}`} disabled={!m.inOpencode}>
                      {m.id}
                      {m.inOpencode ? '' : ' · manca in opencode'}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </Field>
          <Field label="Ragionamento" hint="Quanto ragiona prima di rispondere: più alto è più accurato ma più lento e costoso. I livelli dipendono dal modello.">
            <select value={bozza.effort} onChange={set('effort')}>
              {efforts.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Strumenti" hint="Separati da virgola, per esempio Read, Grep, Bash. Vuoto: tutti quelli della sessione.">
            <input value={bozza.tools} onChange={set('tools')} maxLength={1000} autoComplete="off" spellCheck={false} />
          </Field>
          <Field label="Strumenti vietati" hint="Separati da virgola: si tolgono da quelli sopra.">
            <input value={bozza.disallowedTools} onChange={set('disallowedTools')} maxLength={1000} autoComplete="off" spellCheck={false} />
          </Field>
          <Field label="Colore" hint="Lo usa Claude Code per distinguerlo.">
            <select value={bozza.color} onChange={set('color')}>
              {colors.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Turni massimi" hint={`Dopo questi turni si ferma. Vuoto: nessun limite nel file (i lanci dal sito usano ${limiti.maxTurni.predefinito}).`}>
            <input type="number" min={limiti.maxTurni.min} max={limiti.maxTurni.max} step={1} value={bozza.maxTurns} onChange={set('maxTurns')} />
          </Field>
        </fieldset>
        <fieldset>
          <legend>Dove gira</legend>
          {fisso === '' && (
            <Field label="Modello Claude su opencode" hint="Solo se su opencode ne vuoi uno diverso da quello scritto sopra." wide>
              <select value={bozza.modello} onChange={set('modello')}>
                {opencode.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Backend su opencode" hint={BACKENDS.find(b => b[0] === bozza.backend)?.[2]} wide>
            <select value={bozza.backend} onChange={e => setBozza(b => ({ ...b, backend: e.target.value, modelloPizza: e.target.value === 'pizzarouter' ? b.modelloPizza : '' }))}>
              {BACKENDS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Accesso dei lanci dal sito" hint="Con cosa parte dalla pagina Corse: piano, PizzaRouter o una chiave API.">
            <select value={bozza.profilo} onChange={set('profilo')}>
              {profili.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Spesa massima per lancio ($)" hint={`Vuoto: ${limiti.maxSpesa.predefinito} $. Al massimo ${limiti.maxSpesa.max} $.`}>
            <input type="number" min={limiti.maxSpesa.min} max={limiti.maxSpesa.max} step={0.01} value={bozza.maxSpesa} onChange={set('maxSpesa')} />
          </Field>
        </fieldset>
        {agent !== undefined && agent.altri.length > 0 && (
          <p className="meta">Nel file ci sono anche {agent.altri.join(', ')}: il sito non le cambia, restano come sono.</p>
        )}
        {isGone && (
          <p className="form-error" role="alert">
            Questo agente non c’è più nella cartella.
          </p>
        )}
        {error !== undefined && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-actions">
          <button type="button" onClick={onClose}>
            Annulla
          </button>
          <button type="submit" className="primary" disabled={!isReady || isBusy || isGone}>
            {isBusy ? 'Salvo…' : agent === undefined ? 'Crea agente' : 'Salva'}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}
