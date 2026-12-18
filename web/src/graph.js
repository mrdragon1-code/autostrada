// Il grafo del cervello su canvas: nodi e archi arrivano dal server (`/api/grafo`) già risolti e filtrati dalla pagina; qui si
// disegnano con una simulazione a forze semplice. Il colore dell'arco dice di che tipo è, il suo peso quanto tiene vicini i nodi.
import { COLORE_ARCO, COLORE_NODO } from './grafo'

const RAGGIO = { progetto: 9, vault: 9, sessione: 5 }

/** Nodi e archi per il disegno, dai dati del server; un arco verso un nodo che non c'è si scarta. */
function build(data) {
  const nodes = data.nodi.map(n => ({ id: n.id, label: n.label, kind: n.tipo, r: RAGGIO[n.tipo] ?? 4.5, path: n.path, sessione: n.sessione, obsidian: n.obsidian }))
  const byId = new Map(nodes.map(n => [n.id, n]))
  const edges = data.archi
    .map(a => ({ a: byId.get(a.da), b: byId.get(a.a), kind: a.tipo, peso: a.peso, prova: a.prova }))
    .filter(e => e.a && e.b)
  return { nodes, edges }
}

/** La distanza di un punto da un segmento. */
function distanceToSegment(p, a, b) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/** `onPick(nodo)` al clic su un nodo; `onEdge(arco | undefined)` quando il puntatore passa sopra un collegamento o lo lascia. */
export function createGraph(canvas, onPick, onEdge = () => {}) {
  const ctx = canvas.getContext('2d')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const view = { x: 0, y: 0, k: 1 }
  let graph = { nodes: [], edges: [] }
  let heat = 0
  let hover
  let hoverEdge
  /** L'id del nodo al centro della vista locale, se c'è. */
  let center
  let labelAll = false
  let drag
  let frame
  /** Finché la persona non sposta o ingrandisce la vista, la vista segue il grafo e lo tiene tutto in quadro. */
  let isFitting = true
  // Un'istanza chiusa non deve più ascoltare il canvas (React può montare la pagina due volte).
  const abort = new AbortController()
  const { signal } = abort

  function resize() {
    const ratio = devicePixelRatio || 1
    canvas.width = canvas.clientWidth * ratio
    canvas.height = canvas.clientHeight * ratio
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    fit()
    draw()
  }

  function step() {
    const { nodes, edges } = graph
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i]
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j]
        let dx = a.x - b.x
        let dy = a.y - b.y
        const d2 = dx * dx + dy * dy || 0.01
        const force = 900 / d2
        dx *= force
        dy *= force
        a.vx += dx
        a.vy += dy
        b.vx -= dx
        b.vy -= dy
      }
    }
    for (const e of edges) {
      const dx = e.b.x - e.a.x
      const dy = e.b.y - e.a.y
      const d = Math.hypot(dx, dy) || 0.01
      // Un legame forte tiene i nodi più vicini; l'appartenenza a un progetto resta un raggruppamento lasco.
      const rest = e.kind === 'membro' ? 55 : 70 + (1 - e.peso) * 60
      const pull = ((d - rest) / d) * 0.04
      e.a.vx += dx * pull
      e.a.vy += dy * pull
      e.b.vx -= dx * pull
      e.b.vy -= dy * pull
    }
    for (const n of nodes) {
      n.vx -= n.x * 0.01
      n.vy -= n.y * 0.01
      if (n === drag?.node) continue
      n.x += Math.max(-20, Math.min(20, n.vx * heat))
      n.y += Math.max(-20, Math.min(20, n.vy * heat))
      n.vx *= 0.55
      n.vy *= 0.55
    }
    heat *= 0.985
  }

  function draw() {
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    ctx.clearRect(0, 0, w, h)
    ctx.save()
    ctx.translate(w / 2 + view.x, h / 2 + view.y)
    ctx.scale(view.k, view.k)
    for (const e of graph.edges) {
      const strong = e === hoverEdge
      ctx.globalAlpha = strong ? 1 : e.kind === 'membro' ? 0.35 : 0.3 + 0.5 * e.peso
      ctx.strokeStyle = COLORE_ARCO[e.kind] ?? '#8b939b'
      ctx.lineWidth = (strong ? 3 : 1 + e.peso) / view.k
      // I collegamenti dedotti dal testo sono tratteggiati: quelli scritti e delle sessioni no.
      ctx.setLineDash(['menzione', 'file', 'simile'].includes(e.kind) ? [5 / view.k, 3 / view.k] : [])
      ctx.beginPath()
      ctx.moveTo(e.a.x, e.a.y)
      ctx.lineTo(e.b.x, e.b.y)
      ctx.stroke()
    }
    ctx.setLineDash([])
    ctx.globalAlpha = 1
    for (const n of graph.nodes) {
      ctx.fillStyle = COLORE_NODO[n.kind] ?? COLORE_NODO.note
      ctx.beginPath()
      // Rimpicciolendo la vista i nodi restano visibili: mai sotto 3 px sullo schermo.
      const r = Math.max(n.r, 3 / view.k)
      ctx.arc(n.x, n.y, n === hover ? r + 2 : r, 0, Math.PI * 2)
      ctx.fill()
      if (n.id === center) {
        ctx.strokeStyle = '#ffffff'
        ctx.lineWidth = 2 / view.k
        ctx.beginPath()
        ctx.arc(n.x, n.y, r + 4 / view.k, 0, Math.PI * 2)
        ctx.stroke()
      }
    }
    ctx.font = `${12 / view.k}px system-ui, sans-serif`
    ctx.textBaseline = 'middle'
    for (const n of graph.nodes) {
      if (n.kind !== 'progetto' && n !== hover && !labelAll) continue
      ctx.fillStyle = n === hover ? '#ffffff' : 'rgba(230, 232, 234, 0.85)'
      ctx.fillText(n.label, n.x + n.r + 4, n.y)
    }
    ctx.restore()
  }

  /** Inquadra tutti i nodi: la repulsione li allarga ben oltre il canvas. */
  function fit() {
    if (!isFitting || graph.nodes.length === 0) return
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const n of graph.nodes) {
      minX = Math.min(minX, n.x)
      minY = Math.min(minY, n.y)
      maxX = Math.max(maxX, n.x)
      maxY = Math.max(maxY, n.y)
    }
    const margin = 48
    // A destra resta lo spazio per i nomi dei progetti (circa 160 px sullo schermo).
    const label = 160
    const w = Math.max(1, canvas.clientWidth - margin * 2 - label)
    const h = Math.max(1, canvas.clientHeight - margin * 2)
    view.k = Math.max(0.05, Math.min(2, w / Math.max(1, maxX - minX), h / Math.max(1, maxY - minY)))
    view.x = -((minX + maxX) / 2) * view.k - label / 2
    view.y = -((minY + maxY) / 2) * view.k
  }

  function loop() {
    step()
    fit()
    draw()
    frame = heat > 0.02 ? requestAnimationFrame(loop) : undefined
  }

  function warm(amount) {
    heat = Math.max(heat, amount)
    if (reduced) {
      while (heat > 0.02) step()
      fit()
      draw()
    } else if (frame === undefined) {
      frame = requestAnimationFrame(loop)
    }
  }

  function toWorld(event) {
    const rect = canvas.getBoundingClientRect()
    return {
      x: (event.clientX - rect.left - rect.width / 2 - view.x) / view.k,
      y: (event.clientY - rect.top - rect.height / 2 - view.y) / view.k,
    }
  }

  function nodeAt(event) {
    const p = toWorld(event)
    let best
    let bestD = Infinity
    for (const n of graph.nodes) {
      const d = Math.hypot(n.x - p.x, n.y - p.y)
      if (d < n.r + 5 / view.k && d < bestD) {
        best = n
        bestD = d
      }
    }
    return best
  }

  /** Il collegamento sotto il puntatore, se non c'è un nodo: il più vicino entro pochi pixel. */
  function edgeAt(event) {
    const p = toWorld(event)
    let best
    let bestD = 6 / view.k
    for (const e of graph.edges) {
      const d = distanceToSegment(p, e.a, e.b)
      if (d < bestD) {
        best = e
        bestD = d
      }
    }
    return best
  }

  canvas.addEventListener('pointerdown', event => {
    canvas.setPointerCapture(event.pointerId)
    const node = nodeAt(event)
    drag = { node, x: event.clientX, y: event.clientY, moved: false }
    canvas.classList.add('dragging')
  }, { signal })
  canvas.addEventListener('pointermove', event => {
    if (!drag) {
      const over = nodeAt(event)
      const edge = over ? undefined : edgeAt(event)
      if (over !== hover || edge !== hoverEdge) {
        hover = over
        if (edge !== hoverEdge) onEdge(edge && { da: edge.a.id, a: edge.b.id, tipo: edge.kind, peso: edge.peso, prova: edge.prova })
        hoverEdge = edge
        canvas.title = over ? over.label : ''
        draw()
      }
      return
    }
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    if (Math.abs(dx) + Math.abs(dy) > 3) {
      drag.moved = true
      isFitting = false
    }
    if (drag.node) {
      const p = toWorld(event)
      drag.node.x = p.x
      drag.node.y = p.y
      warm(0.3)
    } else {
      isFitting = false
      view.x += dx
      view.y += dy
      drag.x = event.clientX
      drag.y = event.clientY
    }
    draw()
  }, { signal })
  canvas.addEventListener('pointerup', () => {
    if (drag && !drag.moved && (drag.node?.path || drag.node?.sessione || drag.node?.obsidian)) onPick(drag.node)
    drag = undefined
    canvas.classList.remove('dragging')
  }, { signal })
  canvas.addEventListener('wheel', event => {
    event.preventDefault()
    isFitting = false
    view.k = Math.max(0.05, Math.min(4, view.k * (event.deltaY < 0 ? 1.1 : 0.9)))
    draw()
  }, { passive: false, signal })
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)

  return {
    /** Ferma disegno e osservatore: la pagina del grafo è stata chiusa. */
    destroy() {
      abort.abort()
      observer.disconnect()
      cancelAnimationFrame(frame)
      frame = undefined
    },
    /** `centro`: l'id del nodo della vista locale; `etichette`: i nomi su tutti i nodi (poco senso con centinaia); `inquadra`: rimette tutto in quadro. */
    update(data, { centro, etichette = false, inquadra = false } = {}) {
      const old = new Map(graph.nodes.map(n => [n.id, n]))
      graph = build(data)
      center = centro
      labelAll = etichette
      hover = undefined
      if (hoverEdge) onEdge(undefined)
      hoverEdge = undefined
      if (old.size === 0 || inquadra) isFitting = true
      for (const n of graph.nodes) {
        const prev = old.get(n.id)
        n.x = prev?.x ?? (Math.random() - 0.5) * 400
        n.y = prev?.y ?? (Math.random() - 0.5) * 400
        n.vx = 0
        n.vy = 0
      }
      resize()
      warm(old.size === 0 ? 1 : 0.3)
    },
  }
}
