// Il nome del modello che un agente sta usando, come si legge nell'Ufficio: il modello e da dove passa.
// Arriva in forme diverse: opencode `provider/modello#variante`, Claude Code `claude-opus-5-5[1m]` o un alias (`sonnet`).

export interface NomeModello {
  /** Il modello, leggibile: «Sonnet 5.5», «GLM 5.3», «sonnet». */
  nome: string
  /** Da dove passa: «piano Claude», «PizzaRouter»…; vuoto se non si sa. */
  via: string
  /** La variante di opencode (l'effort), se c'è. */
  variante: string
}

const VIA: Record<string, string> = {
  'claude-agent': 'piano Claude',
  pizzarouter: 'PizzaRouter',
  anthropic: 'API Anthropic',
}

const maiuscola = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** `claude-sonnet-5-5` → «Sonnet 5.5»; `claude-opus-5-5[1m]` → «Opus 5.5 (1M)»; il resto com'è. */
function leggibile(id: string): string {
  const contesto = /\[1m\]$/i.test(id) ? ' (1M)' : ''
  const pulito = id.replace(/\[1m\]$/i, '')
  const claude = /^claude-(haiku|sonnet|opus|fable)-(\d{1,2})(?:-(\d{1,2}))?(?:-[a-z0-9]+)?$/.exec(pulito)
  if (claude) return `${maiuscola(claude[1]!)} ${claude[2]}${claude[3] === undefined ? '' : `.${claude[3]}`}${contesto}`
  if (/^(haiku|sonnet|opus|fable)(-solo)?$/.test(pulito)) return maiuscola(pulito.replace(/-solo$/, ''))
  return `${pulito}${contesto}`
}

export function nomeModello(model: string): NomeModello {
  if (model === '') return { nome: '', via: '', variante: '' }
  const [base = '', variante = ''] = model.split('#')
  const slash = base.indexOf('/')
  if (slash === -1) return { nome: leggibile(base), via: '', variante }
  const provider = base.slice(0, slash)
  const id = base.slice(slash + 1).replace(/-riserva$/, '')
  const via = VIA[provider] ?? provider
  return {
    nome: leggibile(id),
    via: id.endsWith('-solo') ? 'solo piano Claude' : via,
    variante,
  }
}
