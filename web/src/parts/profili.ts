// Il profilo con cui lanciare una corsa dal sito, scelto una volta e ricordato per la sessione (la stessa scelta della pagina Corse).
import { useEffect, useState } from 'react'

import { call, type ProfiloVisto } from '../api'
import { useRemembered } from './ui'

/** I profili noti, quello scelto (vuoto finché non si sa) e come cambiarlo. Il primo proposto: PizzaRouter se è pronto, altrimenti il primo pronto. */
export function useProfili() {
  const [profili, setProfili] = useState<ProfiloVisto[]>()
  const [scelto, setProfilo] = useRemembered('corse.profilo')
  useEffect(() => {
    call<{ profili: ProfiloVisto[] }>('GET', '/api/profiles').then(
      r => setProfili(r.profili),
      () => setProfili([]),
    )
  }, [])
  const profilo = profili?.find(p => p.profilo === scelto)?.profilo ?? ''
  useEffect(() => {
    if (profilo !== '' || profili === undefined) return
    const pronti = profili.filter(p => p.stato === 'pronto')
    setProfilo((pronti.find(p => p.profilo === 'pizzarouter') ?? pronti[0] ?? profili[0])?.profilo ?? '')
  }, [profili, profilo, setProfilo])
  return { profili: profili ?? [], profilo, setProfilo }
}
