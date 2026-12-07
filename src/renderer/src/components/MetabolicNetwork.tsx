import { useI18n } from '../i18n'
import { useId, useMemo, useRef, useState } from 'react'
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3-force'
import type { PathwayReaction } from '@shared/engineering'

type NetworkNode = {
  id: string
  label: string
  column: number
  x: number
  y: number
  reaction?: PathwayReaction
}
type NetworkEdge = { source: NetworkNode; target: NetworkNode; reversible: boolean; curved: boolean }

const NODE_WIDTH = 148
const NODE_HEIGHT = 40

function layoutNetwork(reactions: PathwayReaction[]) {
  const nodes = new Map<string, NetworkNode>()
  const edges: NetworkEdge[] = []
  const metabolite = (label: string, column: number): NetworkNode => {
    const id = `metabolite:${label}`
    const existing = nodes.get(id)
    if (existing) return existing
    const node = { id, label, column, x: 0, y: 0 }
    nodes.set(id, node)
    return node
  }

  reactions.forEach((reaction, index) => {
    const id = `reaction:${index}`
    const column = index * 2 + 1
    const node = { id, label: reaction.name, column, reaction, x: 0, y: 0 }
    nodes.set(id, node)
    for (const label of reaction.reactants) {
      edges.push({ source: metabolite(label, column - 1), target: node, reversible: reaction.reversible, curved: reaction.products.includes(label) })
    }
    for (const label of reaction.products) {
      edges.push({ source: node, target: metabolite(label, column + 1), reversible: reaction.reversible, curved: reaction.reactants.includes(label) })
    }
  })

  const placed = [...nodes.values()].sort((a, b) => a.column - b.column)
  if (!placed.length) return { nodes, placed, edges, viewBox: '0 0 1 1' }

  const step = Math.min(166, 1040 / (reactions.length * 2))
  placed.forEach((node, index) => {
    node.x = node.column * step
    node.y = index % 2 === 0 ? -24 : 24
  })
  forceSimulation(placed)
    .force('link', forceLink<NetworkNode, NetworkEdge>(edges).distance(180).strength(0.45))
    .force('charge', forceManyBody().strength(-180))
    .force('collide', forceCollide(88).iterations(2))
    .force('column', forceX<NetworkNode>((node) => node.column * step).strength(0.3))
    .force('row', forceY(0).strength(0.07))
    .stop()
    .tick(140)

  const marginX = NODE_WIDTH / 2 + 24
  const marginY = NODE_HEIGHT / 2 + 32
  const left = Math.min(...placed.map((node) => node.x)) - marginX
  const top = Math.min(...placed.map((node) => node.y)) - marginY
  const width = Math.max(...placed.map((node) => node.x)) + marginX - left
  const height = Math.max(...placed.map((node) => node.y)) + marginY - top
  return { nodes, placed, edges, viewBox: `${left} ${top} ${width} ${height}` }
}

function edgePath({ source, target, curved }: NetworkEdge): string {
  const dx = target.x - source.x
  const dy = target.y - source.y
  const length = Math.hypot(dx, dy) || 1
  const offset = curved ? 32 : 0
  const cx = (source.x + target.x) / 2 - dy / length * offset
  const cy = (source.y + target.y) / 2 + dx / length * offset
  // Meet each node's boundary so direction markers remain visible.
  const endpoint = (node: NetworkNode) => {
    const x = cx - node.x
    const y = cy - node.y
    const scale = 1 / Math.max(Math.abs(x) / (NODE_WIDTH / 2 + 3), Math.abs(y) / (NODE_HEIGHT / 2 + 3), 1)
    return `${node.x + x * scale} ${node.y + y * scale}`
  }
  return `M ${endpoint(source)} Q ${cx} ${cy} ${endpoint(target)}`
}

export function MetabolicNetwork({ reactions }: { reactions: PathwayReaction[] }): JSX.Element {
  const { t } = useI18n()
  const graph = useMemo(() => layoutNetwork(reactions), [reactions])
  const [selectedId, setSelectedId] = useState<string>()
  const [zoom, setZoom] = useState(1)
  const viewport = useRef<HTMLDivElement>(null)
  const marker = useId()
  const selected = selectedId ? graph.nodes.get(selectedId) : undefined
  const incident = selected ? graph.edges.filter((edge) => edge.source === selected || edge.target === selected) : []
  const neighbors = new Set(incident.flatMap((edge) => [edge.source.id, edge.target.id]))
  const changeZoom = (next: number) => {
    const area = viewport.current
    if (!area) return
    const left = (area.scrollLeft + area.clientWidth / 2) * (next / zoom) - area.clientWidth / 2
    const top = (area.scrollTop + area.clientHeight / 2) * (next / zoom) - area.clientHeight / 2
    setZoom(next)
    requestAnimationFrame(() => area.scrollTo({ left, top }))
  }

  return (
    <div className="metabolic-network col gap-sm">
      <div className="metabolic-network-tools row wrap gap-sm">
        <div className="row wrap gap-sm hint" aria-label={t('network.networkLegend')}>
          <span><i className="metabolic-symbol" />{' '}{t('network.metabolite')}</span>
          <span><i className="metabolic-symbol reaction" />{' '}{t('network.reaction')}</span>
          <span>{t('network.direction')}</span>
          <span>{t('network.reversible')}</span>
        </div>
        <div className="row gap-sm" role="group" aria-label={t('network.networkZoom')}>
          <button type="button" className="btn btn-sm" aria-label={t('network.zoomOut')} disabled={zoom <= 1} onClick={() => changeZoom(zoom - 0.5)}>−</button>
          <button type="button" className="btn btn-sm" onClick={() => changeZoom(1)}>{t('network.fit')}</button>
          <button type="button" className="btn btn-sm" aria-label={t('network.zoomIn')} disabled={zoom >= 4} onClick={() => changeZoom(zoom + 0.5)}>+</button>
        </div>
      </div>
      <div ref={viewport} className="metabolic-viewport" role="region" aria-label={t('network.metabolicReactionNetwork')} tabIndex={0}>
        <svg className="metabolic-canvas" viewBox={graph.viewBox} width={`${zoom * 100}%`} height={`${zoom * 100}%`}>
          <defs aria-hidden="true">
            {[false, true].map((active) => (
              <marker key={String(active)} id={`${marker}-${active}`} viewBox="0 0 10 10" refX="9" refY="5"
                markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 Z" fill={active ? 'var(--accent-strong)' : 'var(--text-faint)'} />
              </marker>
            ))}
          </defs>
          <g aria-hidden="true">
            {graph.edges.map((edge, index) => {
              const active = edge.source === selected || edge.target === selected
              const arrow = `url(#${marker}-${active})`
              return <path key={index} className={active ? 'metabolic-edge active' : 'metabolic-edge'}
                d={edgePath(edge)} markerEnd={arrow} markerStart={edge.reversible ? arrow : undefined} />
            })}
          </g>
          {graph.placed.map((node) => (
            <foreignObject key={node.id} x={node.x - NODE_WIDTH / 2} y={node.y - NODE_HEIGHT / 2} width={NODE_WIDTH} height={NODE_HEIGHT}>
              <button type="button" className={`metabolic-node${node.reaction ? ' reaction' : ''}${neighbors.has(node.id) ? ' connected' : ''}`}
                title={node.label} aria-label={`${node.reaction ? t('network.reaction') : t('network.metabolite')} ${node.label}`}
                aria-pressed={selected === node} onClick={() => setSelectedId(selected === node ? undefined : node.id)}>
                <i className="metabolic-symbol" aria-hidden="true" /><span>{node.label}</span>
              </button>
            </foreignObject>
          ))}
        </svg>
      </div>
      {selected ? (
        <div className="metabolic-node-detail col gap-sm" aria-live="polite">
          <div className="row wrap gap-sm">
            <strong>{selected.label}</strong>
            <span className="badge">{selected.reaction ? t('network.reaction') : t('network.metabolite')}</span>
            {selected.reaction?.reactionId && (
              /^R\d{5}$/i.test(selected.reaction.reactionId)
                ? <a className="badge" href={`https://www.kegg.jp/entry/${selected.reaction.reactionId.toUpperCase()}`} target="_blank" rel="noreferrer">{selected.reaction.reactionId.toUpperCase()}</a>
                : <span className="badge">{selected.reaction.reactionId}</span>
            )}
            {selected.reaction?.ecNumbers?.map((ec) => (
              <a key={ec} className="badge" href={`https://enzyme.expasy.org/EC/${ec}`} target="_blank" rel="noreferrer">EC {ec}</a>
            ))}
          </div>
          {selected.reaction ? (
            <div className="col gap-xs">
              <p className="hint">{selected.reaction.reactants.join(' + ')} {selected.reaction.reversible ? '↔' : '→'} {selected.reaction.products.join(' + ')}</p>
              {selected.reaction.equation && <p className="hint mono">{selected.reaction.equation}</p>}
              {selected.reaction.notes && <p className="hint">{selected.reaction.notes}</p>}
            </div>
          ) : (
            <div className="row wrap gap-sm">
              {incident.map((edge, index) => {
                const reaction = edge.source === selected ? edge.target : edge.source
                return <button type="button" className="btn btn-sm metabolic-reaction-link" key={index}
                  onClick={() => setSelectedId(reaction.id)}>{reaction.label} · {edge.source === selected ? t('network.reactant') : t('network.product')}</button>
              })}
            </div>
          )}
        </div>
      ) : <p className="hint">{t('network.selectANodeToInspectIts')}</p>}
    </div>
  )
}
