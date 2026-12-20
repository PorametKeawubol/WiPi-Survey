import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { Minus, Plus } from 'lucide-react'
import type { Outline } from './AreaEditor'
import type { HealthGrid, Observation, Position } from './professionalModel'
import type { Design, Survey } from './types'

export type Mode = 'Network health' | 'Confidence' | 'Associated AP'
const health = { Pass: '#087254', Fail: '#b5322a', Incomplete: '#d48b00', Unknown: '#5a6877' }
const confidence = { Supported: '#007369', Sparse: '#c66600' }

export function identityColors(rows: Observation[]) {
  const colors = new Map<string, string>()
  for (const { associated } of rows) {
    if (associated && !colors.has(associated)) colors.set(associated, `hsl(${(colors.size * 137.508 + 206) % 360} 78% 36%)`)
  }
  return colors
}

const Background = memo(function Background({ jpeg }: { jpeg?: string }) {
  return jpeg ? <img alt="Floor plan" src={`data:image/jpeg;base64,${jpeg}`} draggable={false} /> : null
})

function Texture({ grid, rows, mode }: { grid: HealthGrid; rows: Observation[]; mode: Mode }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx) return
    const { values, width, height, uncertain } = grid
    const style = (i: number) => Number.isNaN(values[i]) ? null : mode === 'Confidence'
      ? uncertain[i] ? confidence.Sparse : confidence.Supported : health[rows[values[i]].status]
    ctx.clearRect(0, 0, width, height)
    for (let y = 0; y < height; y++) {
      let x = 0
      while (x < width) {
        const start = x++, color = style(y * width + start)
        while (x < width && style(y * width + x) === color) x++
        if (color) { ctx.fillStyle = color; ctx.fillRect(start, y, x - start, 1) }
      }
    }
  }, [grid, rows, mode])
  return <canvas ref={ref} width={grid.width} height={grid.height} aria-hidden />
}

const Lines = memo(function Lines({ survey }: { survey: Survey }) {
  return <>{(['walls', 'doors', 'windows'] as const).map((key, kind) => <g key={key} stroke={['#26394f', '#007855', '#006cb3'][kind]}>
    {survey[key].map((s, i) => <line key={i} x1={s.x1} y1={s.z1} x2={s.x2} y2={s.z2} strokeWidth={2} vectorEffect="non-scaling-stroke" />)}
  </g>)}</>
})

function path(polygon: Position[]) {
  return polygon.map(p => `${p.x},${p.z}`).join(' ')
}

function locate(svg: SVGSVGElement, event: MouseEvent, survey: Survey): Position {
  const box = svg.getBoundingClientRect()
  const x = Math.round((event.clientX - box.left) * survey.width * 1000 / box.width) / 1000
  const z = Math.round((event.clientY - box.top) * survey.height * 1000 / box.height) / 1000
  return { x: Math.max(0, Math.min(survey.width, x)), z: Math.max(0, Math.min(survey.height, z)) }
}

function Corners({ draft, update, survey }: { draft: Outline; update: (draft: Outline) => void; survey: Survey }) {
  const { polygon } = draft.zone
  const [drag, setDrag] = useState<{ index: number; at: Position } | null>(null)
  const display = drag ? polygon.map((p, i) => i === drag.index ? drag.at : p) : polygon
  function move(event: PointerEvent<SVGCircleElement>, index: number, finish: boolean) {
    const svg = event.currentTarget.ownerSVGElement
    if (!svg || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    const at = locate(svg, event, survey)
    if (!finish) setDrag({ index, at })
    else {
      setDrag(null)
      update({ ...draft, corner: index, zone: { ...draft.zone, polygon: polygon.map((p, i) => i === index && drag ? at : p) } })
    }
  }
  return <g>
    <rect width="100%" height="100%" fill="transparent" className="pro-draw" onClick={event => {
      const svg = event.currentTarget.ownerSVGElement
      if (!svg || polygon.length >= 512) return
      const at = locate(svg, event, survey)
      update({ ...draft, corner: polygon.length, zone: { ...draft.zone, polygon: [...polygon, at] } })
    }} />
    <polygon points={path(display)} stroke="#004f92" strokeWidth={2.5} vectorEffect="non-scaling-stroke" fill="#38aaff40" pointerEvents="none" />
    {display.map(({ x, z }, i) => <g key={i}>
      <circle cx={x} cy={z} r={survey.width / 100000} stroke="white" vectorEffect="non-scaling-stroke" strokeWidth={16} />
      <circle cx={x} cy={z} r={survey.width / 100000} stroke={draft.corner === i ? '#b64d00' : '#005997'} vectorEffect="non-scaling-stroke" strokeWidth={12} />
      <circle cx={x} cy={z} r={survey.width / 100000} stroke="transparent" vectorEffect="non-scaling-stroke" strokeWidth={26} className="pro-corner"
        onPointerDown={e => { if (e.isPrimary && e.button === 0) e.currentTarget.setPointerCapture(e.pointerId) }}
        onPointerMove={e => move(e, i, false)} onPointerUp={e => move(e, i, true)} onLostPointerCapture={() => setDrag(null)}>
        <title>Corner {i + 1}</title>
      </circle>
    </g>)}
  </g>
}

type Props = {
  survey: Survey; design: Design; rows: Observation[]; grid: HealthGrid; colors: Map<string, string>
  mode: Mode; draft: Outline | null; update: (draft: Outline) => void; busy: boolean
  selected: number; select: (id: number) => void; focus?: Observation; inspect: (row: Observation) => void
}

export default function ProfessionalPlan({ survey, design, rows, grid, colors, mode, draft, update, busy, selected, select, focus, inspect }: Props) {
  const [zoom, setZoom] = useState(1)
  const hatch = useId()
  const { width, height } = survey
  const associated = mode === 'Associated AP'
  const pitch = Math.max(width, height) / 70
  const shapes = useMemo(() => design.areas.map(zone => path(zone.polygon)), [design])
  const legend = associated ? [...colors, ['Not recorded', health.Unknown]] : Object.entries(mode === 'Confidence' ? confidence : health)
  return <section className="panel stack pro-plan">
    <div className="toolbar">
      <h2>{draft ? 'Area outline' : mode}</h2>
      <div className="row"><small>{width} × {height} m</small>
        <button aria-label="Zoom out" disabled={zoom <= 1} onClick={() => setZoom(zoom / 2)}><Minus /></button>
        <button onClick={() => setZoom(1)}>{zoom}× · Fit</button>
        <button aria-label="Zoom in" disabled={zoom >= 16} onClick={() => setZoom(zoom * 2)}><Plus /></button>
      </div>
    </div>
    <div className="scroll pro-view">
      <div className="pro-floor" style={{ width: `${zoom * 100}%`, aspectRatio: `${width} / ${height}` }}>
        <Background jpeg={survey.floorplan_jpeg_b64} />
        {!draft && !associated && <Texture grid={grid} rows={rows} mode={mode} />}
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-label={draft ? 'Area drawing surface' : `${mode} by measurement location`}>
          <defs>
            <pattern id={hatch} patternUnits="userSpaceOnUse" width={pitch} height={pitch} patternTransform="rotate(45)">
              <rect width={pitch} height={pitch} fill="#e2e8ed" /><rect width={pitch / 4} height={pitch} fill="#8c9aaa" />
            </pattern>
          </defs>
          <Lines survey={survey} />
          {design.areas.map((zone, i) => i !== draft?.index && <polygon key={i} points={shapes[i]}
            vectorEffect="non-scaling-stroke" stroke={zone.exclude ? '#653829' : '#00518d'} strokeWidth={i === selected ? 3 : 1.5}
            strokeDasharray={i === selected ? undefined : '5 3'} fill={zone.exclude ? `url(#${hatch})` : 'transparent'}
            className="pro-zone" onClick={() => select(i)}><title>{zone.name}</title></polygon>)}
          {draft ? !busy && <Corners draft={draft} update={update} survey={survey} /> : <>
            {rows.map(row => {
              const { point, associated: bssid } = row
              const color = associated ? bssid ? colors.get(bssid) : health.Unknown : health[row.status]
              return <g key={point.id} className="pro-zone" onClick={() => inspect(row)}>
                <title>{point.x}, {point.z} m · {associated ? bssid ?? 'Not recorded' : `${row.status} · ${row.known}/7 measured`}</title>
                <circle cx={point.x} cy={point.z} r={width / 100000} vectorEffect="non-scaling-stroke" stroke="white" strokeWidth={associated ? 18 : 10} />
                <circle cx={point.x} cy={point.z} r={width / 100000} vectorEffect="non-scaling-stroke" stroke={color} strokeWidth={associated ? 14 : 6} />
              </g>
            })}
            {focus && <circle cx={focus.point.x} cy={focus.point.z} r={width / (55 * zoom)} vectorEffect="non-scaling-stroke" stroke="#112a41" strokeWidth={2.5} fill="none" pointerEvents="none" />}
          </>}
        </svg>
      </div>
    </div>
    {!draft && <div className="row pro-legend">{legend.map(([label, color]) => <span key={label}><i style={{ background: color }} />{label}</span>)}</div>}
    <small>{draft ? 'The orange handle marks the selected corner. Exclusions are hatched.' : associated
      ? 'Dots show recorded associations only. Select a capture to inspect overlapping visits.'
      : 'Nearest capture within 2 m, blocked by walls and area boundaries. Blank = no support. Hatching = excluded. Dots show measured health.'}</small>
  </section>
}
