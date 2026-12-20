import { useLayoutEffect, useState, useRef, type PointerEvent } from 'react'
import { getDesign } from './design'
import { legend, raster, type Scale } from './heatmap'
import type { Surface } from './heatmapMath'
import type { Floor, Metric } from './predict'
import type { VirtualAP } from './types'

export const metrics = { rssi: 'Strongest RSSI', secondary: 'Backup RSSI', leakage: 'Inter-floor leakage', overlap: 'Channel overlap', utilization: 'Airtime required' }
type Position = { x: number; z: number }
type Controls = {
  selected: string; editable: boolean; select: (id: string) => void
  place: (p: Position, id?: string) => void
}
type Props = Controls & {
  floors: Floor[]; target: number; slices?: Record<number, Surface>; stack: boolean
  metric: Metric; failed: string; band: string
}

function Texture({ surface, metric }: { surface: Surface; metric: Metric }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const node = canvas.current!
    const texture = raster(surface, { layer: metric === 'leakage' ? 'rssi' : metric, target: null, binary: false })
    node.width = texture.width; node.height = texture.height
    node.getContext('2d')!.drawImage(texture, 0, 0)
  }, [surface, metric])
  return <canvas ref={canvas} aria-hidden="true" />
}

function Plane({ floor, surface, metric, failed, band, edit }: {
  floor: Floor; surface?: Surface; metric: Metric; failed: string; band: string; edit?: Controls
}) {
  const { survey } = floor, { width, height } = survey
  const design = getDesign(survey), aps = design.scenarios[design.active].aps
  const plane = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<(Position & { id: string })>()
  const [probe, setProbe] = useState<Position>()
  const coords = (clientX: number, clientY: number) => {
    const box = plane.current!.getBoundingClientRect()
    return { x: Math.min(width, Math.max(0, (clientX - box.left) / box.width * width)),
      z: Math.min(height, Math.max(0, (clientY - box.top) / box.height * height)) }
  }
  function move(e: PointerEvent<HTMLButtonElement>, ap: VirtualAP) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
    setDrag({ id: ap.id, ...coords(e.clientX, e.clientY) })
  }
  const value = probe && surface ? surface.values[Math.min(surface.height - 1, Math.floor(probe.z / height * surface.height)) * surface.width +
    Math.min(surface.width - 1, Math.floor(probe.x / width * surface.width))] : undefined
  const unit = metric === 'overlap' ? 'APs' : metric === 'utilization' ? '%' : 'dBm'
  return <div className="design-plane" ref={plane} style={{ aspectRatio: `${width}/${height}` }}
    data-placement={edit?.editable && !edit.selected} onPointerMove={e => {
      if (edit && !drag && e.pointerType === 'mouse') setProbe(coords(e.clientX, e.clientY))
    }} onPointerLeave={() => setProbe(undefined)} onClick={e => {
      if (!edit) return
      const p = coords(e.clientX, e.clientY)
      setProbe(p)
      if (edit.editable && !edit.selected) edit.place(p)
    }}>
    {survey.floorplan_jpeg_b64 && <img draggable={false} src={'data:image/jpeg;base64,' + survey.floorplan_jpeg_b64} alt="Floor plan" />}
    {surface && <Texture surface={surface} metric={metric} />}
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      {design.areas.map((zone, i) => <polygon key={i} points={zone.polygon.map(p => `${p.x},${p.z}`).join(' ')}
        fill={zone.exclude ? '#56657755' : 'none'} stroke={zone.exclude ? '#5a2631' : '#134e88'} strokeDasharray="5 3" />)}
      {(['walls', 'windows', 'doors'] as const).map(kind => <g key={kind} stroke={kind === 'walls' ? '#1b344e' : kind === 'windows' ? '#007ac7' : '#007a53'}>
        {survey[kind].map((line, i) => <line key={i} x1={line.x1} y1={line.z1} x2={line.x2} y2={line.z2} strokeDasharray={kind === 'doors' ? '4 3' : undefined} />)}
      </g>)}
    </svg>
    {aps.map((ap, i) => {
      const p = ap.id === drag?.id ? drag : ap
      const off = !ap.enabled || ap.id === failed || (band && band !== ap.band)
      const style = { left: `${100 * p.x / width}%`, top: `${100 * p.z / height}%` }
      const title = `AP ${i + 1} · ${ap.model} · ${ap.band} GHz · Ch ${ap.channel}${off ? ' · inactive' : ''}`
      if (!edit) return off ? null : <span key={ap.id} className="design-pin" style={style} title={title}>{i + 1}</span>
      return <button key={ap.id} className="design-pin" style={style} data-off={!!off} title={title} aria-label={title}
        aria-pressed={ap.id === edit.selected} onClick={e => { e.stopPropagation(); edit.select(ap.id) }}
        onPointerDown={e => {
          if (!edit.editable || e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          edit.select(ap.id)
        }} onPointerMove={e => move(e, ap)} onPointerCancel={() => setDrag(undefined)} onPointerUp={e => {
          if (edit.editable && drag?.id === ap.id) edit.place(coords(e.clientX, e.clientY), ap.id)
          setDrag(undefined)
        }}>
        {i + 1}{ap.beamwidth < 360 && <i style={{ transform: `rotate(${ap.azimuth}deg)` }} />}
      </button>
    })}
    {edit && probe && <span className="design-probe">{probe.x.toFixed(1)}, {probe.z.toFixed(1)} m · {value !== undefined && Number.isFinite(value) ? `${value.toFixed(1)} ${unit}` : 'No prediction'}</span>}
  </div>
}

// Oblique projection with a common ground scale. Spacing exaggerates actual storey height
// for readability; only the physical dimensions are sent to the propagation engine.
function Spatial({ floors, slices, target, metric, failed, band }: Props) {
  const [yaw, setYaw] = useState(25), [pitch, setPitch] = useState(28), [spread, setSpread] = useState(2)
  const [focus, setFocus] = useState(-1)
  const rad = Math.PI / 180, tilt = Math.sin(pitch * rad)
  const c = Math.cos(yaw * rad), s = Math.sin(yaw * rad)
  let y = 0, left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  const rows = floors.map((row, i) => {
    const { width, height } = row.survey
    const angle = (row.rotation + yaw) * rad, a = Math.cos(angle), b = Math.sin(angle)
    const x0 = c * row.x - s * row.z, y0 = (s * row.x + c * row.z) * tilt + y
    let labelX = Infinity, labelY = y0
    for (const x of [0, width]) for (const z of [0, height]) {
      const u = x0 + x * a - z * b, v = y0 + (x * b + z * a) * tilt
      left = Math.min(left, u); right = Math.max(right, u); top = Math.min(top, v); bottom = Math.max(bottom, v)
      if (u < labelX) { labelX = u; labelY = v }
    }
    if (i + 1 < floors.length) y += getDesign(floors[i + 1].survey).height * spread * Math.cos(pitch * rad)
    return { x0, y0, a, b, labelX, labelY, row, i }
  })
  const scale = 100 / (right - left)
  return <>
    <div className="row design-camera">
      <label>Rotate <input type="range" min={-180} max={180} value={yaw} onChange={e => setYaw(+e.target.value)} /></label>
      <label>Pitch <input type="range" min={10} max={75} value={pitch} onChange={e => setPitch(+e.target.value)} /></label>
      <label>Spacing <input type="range" min={1} max={10} value={spread} onChange={e => setSpread(+e.target.value)} /></label>
      <select aria-label="Isolate floor" value={focus} onChange={e => setFocus(+e.target.value)}><option value={-1}>All floors</option>
        {floors.map(({ survey }, i) => <option key={survey.id} value={i}>{survey.floor} · {survey.name}</option>)}
      </select>
    </div>
    <div className="design-viewport">
      <div className="design-projection" style={{ aspectRatio: `${right - left}/${bottom - top}` }}>
        {rows.reverse().map(({ x0, y0, a, b, labelX, labelY, row, i }) => focus !== -1 && focus !== i ? null :
          <div key={row.survey.id}>
            <div className="design-slice" style={{ width: `${row.survey.width * scale}%`, left: `${(x0 - left) * scale}%`, top: `${100 * (y0 - top) / (bottom - top)}%`,
              transform: `matrix(${a},${b * tilt},${-b},${a * tilt},0,0)` }}>
              <Plane floor={row} surface={slices?.[i]} metric={metric} failed={i === target ? failed : ''} band={band} />
            </div>
            <span className="design-floor-name" style={{ left: `${(labelX - left) * scale}%`, top: `${100 * (labelY - top) / (bottom - top)}%` }}>{row.survey.floor}</span>
          </div>)}
      </div>
    </div>
  </>
}

export default function DesignMap(props: Props) {
  const { metric, target, slices, floors, stack } = props
  const [zoom, setZoom] = useState(1)
  const scale: Scale = { layer: metric === 'leakage' ? 'rssi' : metric, target: null, binary: false }
  const key = legend(scale), { survey } = floors[target]
  return <>
    {stack ? <Spatial {...props} /> : <>
      <div className="toolbar">
        <small>{survey.width} × {survey.height} m · {props.editable ? props.selected ? 'Drag a marker or change X / Z.' : 'Tap the plan to place an AP.' : 'Select a marker to inspect.'}</small>
        <label className="row">Zoom <input type="range" value={zoom} min={1} max={4} step={0.25} onChange={e => setZoom(+e.target.value)} /></label>
      </div>
      <div className="design-viewport">
        <div style={{ width: `min(${100 * zoom}%, ${Math.max(300, 560 * survey.width / survey.height) * zoom}px)`, margin: 'auto' }}>
          <Plane floor={floors[target]} surface={slices?.[target]} metric={metric} failed={props.failed} band={props.band} edit={props} />
        </div>
      </div>
    </>}
    <div className="row design-key"><span>{key.left}</span><i style={{ background: key.gradient }} /><span>{key.right}</span></div>
    <small>{key.bands} · Blank: excluded or no signal. Grey markers: offline or filtered out.</small>
  </>
}
