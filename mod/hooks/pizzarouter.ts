// PizzaRouter: l'indirizzo per Claude Code e il modello vero per ogni alias di Claude. Lo usano opencode e `claude -p`.

/** Senza `/v1`: Claude Code aggiunge da solo `/v1/messages`. */
export const PIZZAROUTER_URL = 'https://app.pizzarouter.xyz'

export const SU_PIZZAROUTER: Record<'haiku' | 'sonnet' | 'opus' | 'fable', string> = {
  haiku: 'claude-sonnet-5',
  sonnet: 'claude-sonnet-5-5',
  opus: 'claude-sonnet-5-5',
  fable: 'claude-sonnet-5-5',
}

/** Un modello di PizzaRouter scelto per un agente (anche non Claude): un id come lo dà `/v1/models`. */
export const MODELLO_PIZZA = /^[A-Za-z0-9][\w.:/-]{0,99}$/
export const isModelloPizza = (value: unknown): value is string => typeof value === 'string' && MODELLO_PIZZA.test(value)
