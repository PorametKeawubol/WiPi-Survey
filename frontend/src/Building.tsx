import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { api } from './api'
import { alignmentUrl, footprint, layoutOf, levels, placement, type Alignment, type Footprint, type Level } from './buildingModel'
import { initialView, legend, loadPlan, paint, raster, type Scale } from './heatmap'
import { samplesFor, surface } from './heatmapMath'
import type { Survey, SurveyInfo } from './types'
import './Building.css'

type Camera = { yaw: number; pitch: number; gap: number }
const initial = { yaw: 28, pitch: 21, gap: 60 }
const colors = legend({ layer: 'rssi', binary: false, target: null })

type FloorProps = { row: Level; current: Survey; box: Footprint; camera: Camera; ssid: string; overlay?: boolean }

function Floor({ row, current, camera, box, ssid, overlay }: FloorProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [data, setData] = useState<{ survey: Survey; image: HTMLImageElement | null }>()
  const [error, setError] = useState('')
  const id = row.survey.id
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function read() {
      try {
        const survey = id === current.id ? current : await api<Survey>(`/api/surveys/${encodeURIComponent(id)}`, { signal })
        const image = survey.floorplan_jpeg_b64 ? await loadPlan(survey.floorplan_jpeg_b64) : null
        if (!signal.aborted) setData({ survey, image })
      } catch (reason) {
        if (!signal.aborted) setError(reason instanceof Error ? reason.message : 'Cannot load floor')
      }
    }
    void read()
    return () => controller.abort()
  }, [id, current])

  const layer = useMemo(() => {
    if (!data) return
    const { survey } = data
    const scale: Scale = { layer: 'rssi', target: survey.thresholds.rssi, binary: false }
    if (overlay) return { ...data, scale, samples: [], known: 0, heat: null }
    const samples = samplesFor(survey.points, 'rssi', ssid ? { ssid } : {}, survey.thresholds.rssi)
    const known = samples.filter(s => s.value !== null).length
    const heat = known ? raster(surface(survey, samples, 4, 'rssi', 200), scale) : null
    return { ...data, samples, heat, scale, known }
  }, [data, ssid, overlay])

  useLayoutEffect(() => {
    if (!layer || !canvas.current) return
    const ctx = canvas.current.getContext('2d')!
    ctx.clearRect(0, 0, 900, 440)
    const view = { ...initialView, spatial: !overlay, yaw: camera.yaw * Math.PI / 180, pitch: camera.pitch * Math.PI / 180 }
    paint(ctx, 900, 440, { ...layer, view, radius: 4, points: true, grid: false }, placement(row, box))
  }, [layer, camera.yaw, camera.pitch, row, box, overlay])
  const info = row.survey
  return <div className="building-level">
    <canvas ref={canvas} width="900" height="440" role="img" aria-label={`${info.floor} · ${info.name} · ${overlay ? 'Alignment plan' : '3D signal strength'}`} />
    {(!overlay || error || !layer) && <div className="building-label"><strong>{info.floor}</strong><span>{info.name}</span>
      <small role="status">{error || (layer ? layer.known ? `${layer.known} / ${layer.samples.length} RSSI` : 'No readings' : 'Loading…')}</small>
    </div>}
  </div>
}

type Props = { current: Survey; surveys: SurveyInfo[]; canAlign: boolean }

export default function Building(props: Props) {
  const url = alignmentUrl(props.current)
  const [layout, setLayout] = useState<Alignment>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    api<Alignment>(url, { signal: controller.signal }).then(setLayout).catch(reason => {
      if (!controller.signal.aborted) setError(reason.message)
    })
    return () => controller.abort()
  }, [url])
  if (error) return <p className="error" role="alert">{error} Use Reload to retry.</p>
  return layout ? <Stack {...props} layout={layout} /> : <p role="status">Loading floor alignment…</p>
}

function Offset({ label, bound, value, disabled, change }: {
  label: string; bound: number; value: number; disabled: boolean; change: (value: number) => void
}) {
  // Keep intermediate input such as "-" or "0." editable without moving the plan.
  const field = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const input = field.current!
    if (document.activeElement !== input) input.value = String(value)
  }, [value, label])
  return <input ref={field} type="number" step="0.01" min={-bound} max={bound} disabled={disabled}
    aria-label={label} defaultValue={value} onChange={e => {
      const next = e.target.valueAsNumber
      if (Number.isFinite(next)) change(Math.min(bound, Math.max(-bound, next)))
    }} onBlur={e => { e.target.value = String(value) }} />
}

function Stack({ current, surveys, layout, canAlign }: Props & { layout: Alignment }) {
  const [saved, setSaved] = useState(layout)
  const baseline = useMemo(() => levels(current, surveys, saved.floors), [current, surveys, saved])
  const [rows, setRows] = useState(baseline)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [overlay, setOverlay] = useState(false)
  const [target, setTarget] = useState(current.floor)
  const [reference, setReference] = useState(() => rows.find(r => r.survey.floor !== target)?.survey.floor)
  const active = rows.findIndex(r => r.survey.floor === target)
  const base = rows.find(r => r.survey.floor === reference)
  const dirty = rows.some(({ survey, x, z, rotation }, i) => {
    const row = baseline[i]
    return !row || row.survey.floor !== survey.floor || row.x !== x || row.z !== z || row.rotation !== rotation
  })
  async function save() {
    setSaving(true)
    setError('')
    try {
      setSaved(await api<Alignment>(alignmentUrl(current), {
        method: 'POST', body: JSON.stringify({ revision: saved.revision, floors: layoutOf(rows) }),
      }))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save alignment.')
    } finally {
      setSaving(false)
    }
  }
  const [camera, setCamera] = useState(initial)
  const [ssid, setSsid] = useState('')
  const origin = useRef<{ x: number; y: number; camera: Camera } | null>(null)
  const drag = useRef<{ x: number; y: number; row: Level; scale: number } | null>(null)
  const [fixedBox, setFixedBox] = useState<Footprint>()
  const box = useMemo(() => fixedBox ?? footprint(overlay && base
    ? [base, rows[active]].map(r => ({ ...r, visible: true })) : rows), [rows, overlay, active, base, fixedBox])
  const visible = rows.filter(r => r.visible)
  function move(i: number, delta: number) {
    const next = rows.slice()
    next.splice(i + delta, 0, ...next.splice(i, 1))
    setRows(next)
  }
  function patch(i: number, value: Partial<Level>) {
    setRows(rows.map((r, j) => i === j ? { ...r, ...value } : r))
  }
  const row = rows[active]
  function controls(i: number) {
    const r = rows[i]
    return <div className="row building-transform">
      {(['x', 'z', 'rotation'] as const).map(axis => {
        const bound = axis === 'rotation' ? 180 : 10000
        const label = axis === 'rotation' ? 'Rotation (°)' : `${axis.toUpperCase()} offset (m)`
        return <label className="field" key={axis}>{label}
          <Offset label={`${r.survey.floor} ${label}`} bound={bound} value={r[axis]} disabled={saving || !canAlign}
            change={value => patch(i, { [axis]: value })} />
        </label>
      })}
      {canAlign && <button disabled={saving} onClick={() => patch(i, { x: 0, z: 0, rotation: 0 })}>Reset floor</button>}
    </div>
  }
  return <section className="panel stack building">
    <div className="toolbar"><h2>{current.building} · Building 3D</h2><span className="badge">{visible.length} / {rows.length} floors</span></div>
    {rows.length < 2 && <p>To stack floors, create or duplicate a survey in this project, site and building with a different floor name.</p>}
    <div className="toolbar">
      <div className="row">
        {base && <button aria-pressed={overlay} onClick={() => setOverlay(!overlay)}>{overlay ? 'Back to 3D' : 'Align floors'}</button>}
        <span role="status">{saving ? 'Saving…' : dirty ? 'Unsaved alignment' : saved.revision ? `Alignment saved · r${saved.revision}` : 'Default alignment'}</span>
      </div>
      {canAlign && <div className="row">
        <button disabled={!dirty || saving} onClick={() => { setRows(baseline); setError('') }}>Discard changes</button>
        <button className="primary" disabled={!dirty || saving} onClick={() => void save()}>Save alignment</button>
      </div>}
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    {overlay && base ? <>
      <div className="row">
        <label className="field">Fixed floor<select value={reference} onChange={e => setReference(e.target.value)}>
          {rows.map(r => <option key={r.survey.floor} disabled={r === row}>{r.survey.floor}</option>)}
        </select></label>
        <button onClick={() => { setTarget(base.survey.floor); setReference(target) }}>Swap</button>
        <label className="field">Moving floor<select value={target} onChange={e => setTarget(e.target.value)}>
          {rows.map(r => <option key={r.survey.floor} disabled={r === base}>{r.survey.floor}</option>)}
        </select></label>
        {controls(active)}
      </div>
      <small className="muted">{canAlign ? 'Drag the blue plan or enter offsets. ' : 'Read only. '}Match a common landmark such as a lift shaft. X is right, Z is down. Rotation is clockwise about the plan’s top-left corner.</small>
      <div className="building-overlay" data-editable={canAlign} onPointerDown={e => {
        if (!canAlign || saving || !e.isPrimary || e.button !== 0) return
        const scale = Math.min((900 - 56) / box.width, (440 - 56) / box.height) * e.currentTarget.clientWidth / 900
        drag.current = { x: e.clientX, y: e.clientY, row, scale }
        setFixedBox(box)
        e.currentTarget.setPointerCapture(e.pointerId)
      }} onPointerMove={e => {
        const start = drag.current
        if (!start || !e.isPrimary) return
        const offset = (m: number) => Math.max(-10000, Math.min(10000, Math.round(m * 100) / 100))
        patch(active, { x: offset(start.row.x + (e.clientX - start.x) / start.scale),
          z: offset(start.row.z + (e.clientY - start.y) / start.scale) })
      }} onLostPointerCapture={() => { drag.current = null; setFixedBox(undefined) }}>
        <Floor key={base.survey.id} row={base} {...{ current, camera, box, ssid }} overlay />
        <Floor key={row.survey.id} {...{ row, current, camera, box, ssid }} overlay />
      </div>
    </> : <>
    <div className="row">
      {(['yaw', 'pitch', 'gap'] as const).map((name, i) => <label className="field" key={name}>
        {['Rotate', 'Tilt', 'Floor spacing'][i]} · {camera[name]}{i === 2 ? '%' : '°'}
        <input type="range" min={[0, 10, 20][i]} max={[360, 65, 100][i]} value={camera[name]}
          onChange={e => setCamera({ ...camera, [name]: e.target.valueAsNumber })} />
      </label>)}
      <form className="row" onSubmit={e => { e.preventDefault(); setSsid(String(new FormData(e.currentTarget).get('ssid'))) }}>
        <label className="field">Exact SSID<input name="ssid" placeholder="All networks" /></label><button>Filter</button>
      </form>
      <button onClick={() => setCamera(initial)}>Reset view</button>
    </div>
    <div className="row building-key">{ssid || 'All networks'} · RSSI {colors.left}<i style={{ background: colors.gradient }} />{colors.right} · {colors.bands}</div>
    <div className="building-layout">
      <div className="building-stack" role="region" tabIndex={0} aria-label="Stacked floor plans. Drag to rotate or use the sliders."
        onPointerDown={e => {
          if (!e.isPrimary) return
          origin.current = { x: e.clientX, y: e.clientY, camera }
          e.currentTarget.setPointerCapture(e.pointerId)
        }} onLostPointerCapture={() => { origin.current = null }} onPointerMove={e => {
          const start = origin.current
          if (!start || !e.isPrimary) return
          setCamera({ ...start.camera, yaw: (Math.round(start.camera.yaw + (e.clientX - start.x) / 2) % 360 + 360) % 360,
            pitch: Math.min(65, Math.max(10, Math.round(start.camera.pitch + (e.clientY - start.y) / 3))) })
        }}>
        {visible.map((row, i) => <div key={row.survey.id} style={{ zIndex: visible.length - i, position: 'relative',
          marginTop: i ? `${(camera.gap - 100) * 440 / 900}%` : 0 }}>
          <Floor {...{ row, current, camera, box, ssid }} />
        </div>)}
      </div>
      <div className="stack building-list">
        <strong>Floors · top to bottom</strong>
        {rows.map(({ survey: s, choices, visible: shown }, i) => <div key={s.floor} className="building-row">
          <div className="toolbar">
            <label><input type="checkbox" checked={shown} disabled={shown && visible.length === 1} onChange={() => patch(i, { visible: !shown })} /> {s.floor}</label>
            {canAlign && <div className="row"><button aria-label={`Move ${s.floor} up`} disabled={saving || !i} onClick={() => move(i, -1)}><ArrowUp size={16} /></button>
              <button aria-label={`Move ${s.floor} down`} disabled={saving || i === rows.length - 1} onClick={() => move(i, 1)}><ArrowDown size={16} /></button></div>}
          </div>
          <select aria-label={`Survey for ${s.floor}`} value={s.id} onChange={e => patch(i, { survey: choices[e.target.selectedIndex] })}>
            {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.name} · {new Date(choice.updated_at).toLocaleDateString()}</option>)}
          </select>
          <details><summary>Align · {s.width.toFixed(1)} × {s.height.toFixed(1)} m</summary>
            {controls(i)}
          </details>
        </div>)}
      </div>
    </div>
    <small className="muted">Drag to rotate. One survey per floor, newest by default except the selected survey. Spacing and heights are illustrative. Each floor estimates signal within 4 m of its own measurements only. No inter-floor propagation.</small>
    </>}
    <small className="muted">Saved order and positions apply to every survey with the same floor name in this building, including reports. Camera, visibility and survey selection are temporary.</small>
  </section>
}
