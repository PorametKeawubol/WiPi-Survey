import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type PointerEvent, type SetStateAction } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Box, Download, Grid2X2, LocateFixed, MapPinned, Minus, Plus, RefreshCw, RotateCcw, RotateCw } from 'lucide-react'
import { drawExport, initialView, layers, legend, loadPlan, paint, raster, wallMethod, type Hit, type Scale, type Scene, type View } from './heatmap'
import { grade, isDiscrete, isTest, matches, samplesFor, surface, testSource, type Filter, type Layer, type Sample } from './heatmapMath'
import Building from './Building'
import { estimateAPs, type APEstimate } from './apPosition'
import type { AP, Point, Survey, SurveyInfo } from './types'
import './Maps.css'

type Props = {
  survey: Survey | null
  surveys: SurveyInfo[]
  select: (id: string | null) => Promise<void>
  startSurvey: () => void
  canAlign: boolean
}

export default function Maps({ survey, surveys, select, startSurvey, canAlign }: Props) {
  const [reload, setReload] = useState(0)
  const [loading, setLoading] = useState(false)
  const [building, setBuilding] = useState(false)
  const [error, setError] = useState('')
  async function open(id: string | null) {
    setError(''); setLoading(true)
    try { await select(id); setReload(value => value + 1) }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not load the selected survey.') }
    finally { setLoading(false) }
  }
  return <div className="stack maps">
    <div className="panel maps-picker row">
      <label className="field">Survey
        <select value={survey?.id ?? ''} disabled={loading || !surveys.length} onChange={event => void open(event.target.value || null)}>
          <option value="">{surveys.length ? 'Choose a survey' : 'No saved surveys'}</option>
          {surveys.map(s => <option key={s.id} value={s.id}>{s.name} · {[s.site, s.building, s.floor].filter(Boolean).join(' / ')} · {s.point_count} pts</option>)}
        </select>
      </label>
      {survey && <button disabled={loading} onClick={() => void open(survey.id)}><RefreshCw size={16} aria-hidden /> Reload</button>}
      {survey && <button aria-pressed={building} disabled={loading} onClick={() => setBuilding(!building)}>
        <Box size={16} aria-hidden /> {building ? 'Single floor' : 'Building 3D'}
      </button>}
      <button className="primary" disabled={loading} onClick={startSurvey}><MapPinned size={16} aria-hidden /> Site survey</button>
      {loading && <span role="status">Loading survey…</span>}
    </div>
    {error && <div role="alert" className="error">{error}</div>}
    {survey && building ? <Building key={`${survey.id}:${survey.revision}:${reload}`} current={survey} surveys={surveys} canAlign={canAlign} />
      : survey ? <Workspace key={survey.id} survey={survey} /> : !loading && <section className="panel maps-empty">
      <MapPinned size={36} aria-hidden />
      <h2>{surveys.length ? 'Choose a survey to inspect coverage' : 'No survey measurements yet'}</h2>
      {!surveys.length && <p>Open Site survey to calibrate a floor plan and record your first measurements.</p>}
    </section>}
  </div>
}

function catalogue(points: Point[], filter: Filter) {
  const best = new Map<string, { ap: AP; point: Point }>()
  const ssids = new Set<string>(), bands = new Set<string>(), testSources = new Set<string>()
  for (const point of points) {
    const source = testSource(point)
    if (source) testSources.add(source)
    for (const ap of point.aps) {
      bands.add(ap.band); ssids.add(ap.ssid)
      if (!matches(ap, filter)) continue
      const peak = best.get(ap.bssid)
      if (!peak || peak.ap.rssi_dbm < ap.rssi_dbm) best.set(ap.bssid, { ap, point })
    }
  }
  const radios = [...best.values()].sort((a, b) => b.ap.rssi_dbm - a.ap.rssi_dbm)
  return { ssids: [...ssids].sort(), bands: [...bands].sort(), radios, testSources: [...testSources] }
}

type RadioListProps = {
  radios: { ap: AP; point: Point }[]; active?: ReadonlySet<string>
  estimates?: APEstimate[]
  change: (ids?: ReadonlySet<string>) => void; inspect: (id: string) => void
}

const RadioList = memo(function RadioList({ radios, active, change, inspect, estimates }: RadioListProps) {
  const positions = useMemo(() => new Map(estimates?.map(e => [e.ap.bssid.toLowerCase(), e])), [estimates])
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const shown = term ? radios.filter(({ ap }) => [ap.bssid, ap.vendor, ap.ssid, ap.ap_name].join(' ').toLowerCase().includes(term)) : radios
  const selected = active ? radios.filter(({ ap }) => active.has(ap.bssid)).length : radios.length
  function toggle(bssid: string, enabled: boolean) {
    const next = new Set(active ?? radios.map(r => r.ap.bssid))
    if (enabled) next.add(bssid); else next.delete(bssid)
    change(next)
  }
  return <aside className="maps-radios" aria-label="BSSID filter">
    <div className="toolbar"><strong>Contributing BSSIDs</strong><span className="badge">{selected} / {radios.length}</span></div>
    <input aria-label="Find a BSSID, SSID, name or vendor" type="search" placeholder="Find BSSID, SSID or vendor" value={query} onChange={event => setQuery(event.target.value)} />
    <div className="row"><button onClick={() => change()}>All</button><button onClick={() => change(new Set())}>None</button>
      {term && <button onClick={() => change(new Set(shown.map(r => r.ap.bssid)))}>Only matches</button>}
    </div>
    <small className="muted">Locate shows the strongest measurement, not the AP’s physical location.</small>
    <div className="maps-radio-list">
      {!shown.length && <p>No matching BSSIDs.</p>}
      {shown.map(({ ap, point }) => {
        const estimate = positions.get(ap.bssid.toLowerCase())
        return <div key={ap.bssid} className="maps-radio">
        <label><input type="checkbox" checked={!active || active.has(ap.bssid)} onChange={event => toggle(ap.bssid, event.target.checked)} />
          <span><strong>{ap.ssid || 'Hidden SSID'}</strong>{ap.ap_name && ` · ${ap.ap_name}`}
            <code>{ap.bssid}</code>
            <small>{ap.band} · Ch {ap.channel || '?'} · {ap.rssi_dbm} dBm</small>
            {estimate && <small>≈ {estimate.vendor} · X {estimate.x.toFixed(1)}, Z {estimate.z.toFixed(1)} m · {estimate.count} locations · {estimate.support} support</small>}
          </span>
        </label>
        <button title="Locate peak reading" aria-label={`Locate peak reading for ${ap.bssid}`} onClick={() => inspect(point.id)}><LocateFixed size={16} aria-hidden /></button>
      </div>})}
    </div>
  </aside>
})

type ChartProps = { scene: Scene; caption: string; inspect: (id: string) => void; setView: Dispatch<SetStateAction<View>>; loading: boolean }

function Chart({ scene, caption, inspect, setView, loading }: ChartProps) {
  const { view, scale, radius } = scene
  const canvas = useRef<HTMLCanvasElement>(null)
  const hits = useRef<Hit[]>([])
  const drag = useRef<{ x: number; y: number; view: View; moved: boolean; pan: boolean } | null>(null)
  const [pan, setPan] = useState(false)
  const [exportError, setExportError] = useState('')
  const [size, setSize] = useState({ width: 800, height: 500 })
  const key = legend(scale)
  useLayoutEffect(() => {
    const element = canvas.current!
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width > 56 && height > 56) setSize({ width, height })
    })
    observer.observe(element)
    function onWheel(event: WheelEvent) {
      if (document.activeElement !== element || event.ctrlKey) return
      event.preventDefault()
      setView(current => ({ ...current, zoom: Math.max(0.5, Math.min(6, current.zoom * (event.deltaY > 0 ? 0.9 : 1.1))) }))
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => { observer.disconnect(); element.removeEventListener('wheel', onWheel) }
  }, [setView])
  useLayoutEffect(() => {
    const element = canvas.current!
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    const w = Math.round(size.width * ratio), h = Math.round(size.height * ratio)
    if (element.width !== w) element.width = w
    if (element.height !== h) element.height = h
    const ctx = element.getContext('2d')!
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    hits.current = paint(ctx, size.width, size.height, scene)
  }, [scene, size])
  function move(event: PointerEvent<HTMLCanvasElement>) {
    const state = drag.current
    if (!state || !event.isPrimary) return
    const dx = event.clientX - state.x, dy = event.clientY - state.y
    if (!state.moved && Math.hypot(dx, dy) < 4) return
    state.moved = true
    const start = state.view
    if (state.pan) setView({ ...start, panX: start.panX + dx / size.width, panY: start.panY + dy / size.height })
    else setView({ ...start, yaw: start.yaw + dx * 0.009, pitch: Math.min(Math.PI / 2, Math.max(0.2, start.pitch + dy * 0.008)) })
  }
  function pick(event: PointerEvent<HTMLCanvasElement>) {
    if (!event.isPrimary || !drag.current) return
    const moved = drag.current.moved
    drag.current = null
    if (moved) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - bounds.left, y = event.clientY - bounds.top
    let best = '', distance = 19
    for (const hit of hits.current) {
      const d = Math.hypot(x - hit.x, y - hit.y)
      if (d <= distance) { distance = d; best = hit.id }
    }
    inspect(best)
  }
  function download() {
    setExportError('')
    const output = document.createElement('canvas')
    drawExport(output, scene, caption, size)
    output.toBlob(blob => {
      if (!blob) { setExportError('PNG encoding failed. Try a smaller map window.'); return }
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      const name = scene.survey.name.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '_').slice(0, 60)
      link.download = `WiPi-${name}-${scale.layer}-${view.spatial ? '3d' : '2d'}.png`
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    }, 'image/png')
  }
  const zoom = (by: number) => setView({ ...view, zoom: Math.max(0.5, Math.min(6, view.zoom * by)) })
  const orbit = view.spatial && !pan
  function nudge(x: number, y: number) {
    if (orbit) setView({ ...view, yaw: view.yaw + x * 0.25, pitch: Math.min(Math.PI / 2, Math.max(0.2, view.pitch - y * 0.15)) })
    else setView({ ...view, panX: view.panX + x * 0.1, panY: view.panY + y * 0.1 })
  }
  const heading = orbit ? 'Rotate' : 'Pan'
  const vertical = orbit ? 'Tilt' : 'Pan'
  return <div className="maps-chart">
    <div className="toolbar maps-actions">
      <div className="row">
        <button aria-pressed={!view.spatial} onClick={() => setView({ ...initialView })}><Grid2X2 size={16} aria-hidden /> 2D</button>
        <button aria-pressed={view.spatial} onClick={() => { setPan(false); setView({ ...initialView, spatial: true }) }}><Box size={16} aria-hidden /> 3D</button>
        <button aria-label="Zoom out" disabled={view.zoom <= 0.5} onClick={() => zoom(0.8)}><Minus size={16} aria-hidden /></button>
        <span>{Math.round(view.zoom * 100)}%</span>
        <button aria-label="Zoom in" disabled={view.zoom >= 6} onClick={() => zoom(1.25)}><Plus size={16} aria-hidden /></button>
        <button onClick={() => setView({ ...initialView, spatial: view.spatial })}>Fit</button>
      </div>
      <button disabled={loading} onClick={download}><Download size={16} aria-hidden /> Export PNG</button>
    </div>
    <canvas ref={canvas} tabIndex={0} className="maps-canvas" aria-label={`${layers[scale.layer].label}, ${view.spatial ? '3D' : '2D'}. Inspect measurements with the point selector below.`}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return
        event.currentTarget.focus({ preventScroll: true })
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { view, x: event.clientX, y: event.clientY, moved: false, pan: !orbit || event.shiftKey }
      }} onPointerMove={move} onPointerUp={pick} onPointerCancel={() => { drag.current = null }}
      onKeyDown={event => {
        switch (event.key) {
          case 'ArrowLeft': nudge(-1, 0); break
          case 'ArrowRight': nudge(1, 0); break
          case 'ArrowUp': nudge(0, -1); break
          case 'ArrowDown': nudge(0, 1); break
          case '+': case '=': zoom(1.25); break
          case '-': zoom(0.8); break
          case 'Home': setView({ ...initialView, spatial: view.spatial }); break
          default: return
        }
        event.preventDefault()
      }} />
    <div className="maps-actions row">
      {view.spatial && <>
        <button aria-pressed={pan} onClick={() => setPan(!pan)}>Pan</button>
        <button onClick={() => setView({ ...initialView, spatial: true, yaw: 0, pitch: Math.PI / 2 })}>Top</button>
      </>}
      <button aria-label={`${heading} left`} onClick={() => nudge(-1, 0)}>{orbit ? <RotateCcw size={16} /> : <ArrowLeft size={16} />}</button>
      <button aria-label={`${vertical} up`} onClick={() => nudge(0, -1)}><ArrowUp size={16} /></button>
      <button aria-label={`${vertical} down`} onClick={() => nudge(0, 1)}><ArrowDown size={16} /></button>
      <button aria-label={`${heading} right`} onClick={() => nudge(1, 0)}>{orbit ? <RotateCw size={16} /> : <ArrowRight size={16} />}</button>
      <small className="muted">Drag to {orbit ? 'rotate' : 'pan'} · Tap a point to inspect</small>
    </div>
    {exportError && <div role="alert" className="error">{exportError}</div>}
    <div className="maps-key">
      <div className="maps-range"><strong>{key.left}</strong><span style={{ background: key.gradient }} /><strong>{key.right}</strong></div>
      {key.bands && <small>{key.bands}</small>}
      <div className="row"><b>{key.target}</b>{scale.target !== null && <span><i className="maps-diamond" /> Fail</span>}<span><i className="maps-cross">×</i> Unknown</span>
        {!!radius && <span><i className="maps-hatch" /> Uncertain</span>}
      </div>
      <div className="row"><span><i className="maps-wall" /> Wall</span><span><i className="maps-door" /> Door</span><span><i className="maps-window" /> Window</span></div>
      {!!radius && <small>{wallMethod(scale.layer)}</small>}
    </div>
    {view.spatial && <small className="muted">Taller columns indicate better readings on this scale. Wall heights are illustrative.</small>}
  </div>
}

const Inspector = memo(function Inspector({ samples, scale, selected, inspect }: { samples: Sample[]; scale: Scale; selected: string; inspect: (id: string) => void }) {
  const sample = samples.find(s => s.point.id === selected)
  const unit = layers[scale.layer].unit
  const point = sample?.point, ap = sample?.ap
  const status = grade(scale.layer, sample?.value ?? null, scale.target)
  return <div className="maps-inspector">
    <label className="field">Inspect point
      <select value={point?.id ?? ''} onChange={event => inspect(event.target.value)}>
        <option value="">Select a measurement</option>
        {samples.map(({ point: p, value }, i) => <option key={p.id} value={p.id}>P{i + 1} · {p.x.toFixed(1)}, {p.z.toFixed(1)} m · {value === null ? 'Unknown' : `${value} ${unit}`}</option>)}
      </select>
    </label>
    {point && sample && <div aria-live="polite">
      <div className="row"><strong>{sample.value === null ? 'Unknown' : `${sample.value} ${unit}`}</strong>
        {status !== null && <b className={status ? 'positive' : 'negative'}>{status ? 'Pass' : 'Fail'}</b>}
        <small>{new Date(point.timestamp * 1000).toLocaleString()} · Scan #{point.scan_id}</small>
      </div>
      {ap && <div>{ap.ssid || 'Hidden SSID'} · <code>{ap.bssid}</code> · {ap.band} · Ch {ap.channel || '?'} · {ap.rssi_dbm} dBm</div>}
      {point.test && <div>Test: {point.test.interface} → {point.test.target}{point.test.error && ` · ${point.test.error}`}</div>}
      {point.note && <div>{point.note}</div>}
    </div>}
  </div>
})

const Workspace = memo(function Workspace({ survey }: { survey: Survey }) {
  const [layer, setLayer] = useState<Layer>('rssi')
  const [filter, setFilter] = useState<Filter>({})
  const [testPath, setTestPath] = useState('')
  const [targetText, setTargetText] = useState('')
  const [binary, setBinary] = useState(false)
  const [smooth, setSmooth] = useState(false)
  const [opacity, setOpacity] = useState(70)
  const [autoAP, setAutoAP] = useState(false)
  const [radius, setRadius] = useState(4)
  const [grid, setGrid] = useState(true)
  const [points, setPoints] = useState(true)
  const [selected, inspect] = useState('')
  const [view, setView] = useState(initialView)
  const [plan, setPlan] = useState<{ jpeg: string; image: HTMLImageElement | null }>()
  const jpeg = survey.floorplan_jpeg_b64
  useEffect(() => {
    if (!jpeg) return
    let current = true
    loadPlan(jpeg).then(image => { if (current) setPlan({ jpeg, image }) }, () => { if (current) setPlan({ jpeg, image: null }) })
    return () => { current = false }
  }, [jpeg])
  const loading = !!jpeg && plan?.jpeg !== jpeg
  const image = jpeg && plan?.jpeg === jpeg ? plan.image : null
  const { band, ssid, cutoff, bssids } = filter
  const test = isTest(layer)
  const source = layers[layer]
  const targetDefault = layer === 'dead' ? survey.thresholds.rssi : layer === 'coverage' ? 1 : layer === 'phy' || layer === 'overlap' ? null : survey.thresholds[layer]
  const target = targetText === '' ? targetDefault : Number(targetText)
  const scale: Scale = useMemo(() => ({ layer, target, smooth, binary: layer === 'dead' || (binary && target !== null) }), [layer, target, binary, smooth])
  const estimates = useMemo(() => autoAP && !test ? estimateAPs(survey.points, ap => matches(ap, filter)) : undefined,
    [autoAP, test, survey.points, filter])
  const { ssids, bands, radios, testSources } = useMemo(() => catalogue(survey.points, { band, ssid, cutoff }), [survey.points, band, ssid, cutoff])
  const path = testSources.includes(testPath) ? testPath : testSources[0]
  const samples = useMemo(() => samplesFor(survey.points, layer, test ? { testSource: path } : filter, survey.thresholds.rssi), [survey, layer, filter, path, test])
  const setBssids = useCallback((ids?: ReadonlySet<string>) => setFilter(current => ({ ...current, bssids: ids })), [])
  const locate = useCallback((id: string) => {
    inspect(id)
    setView(current => ({ ...initialView, spatial: current.spatial }))
  }, [])
  const field = useMemo(() => radius && samples.some(sample => sample.value !== null)
    ? surface(survey, samples, radius, layer) : null, [survey, samples, radius, layer])
  const heat = useMemo(() => field ? raster(field, scale) : null, [field, scale])
  const scene: Scene = { survey, samples, scale, image, heat, view, grid, points, selected, radius, opacity: opacity / 100, estimates }
  const { known, passed } = useMemo(() => {
    let known = 0, passed = 0
    for (const sample of samples) {
      if (sample.value === null) continue
      known++
      if (grade(layer, sample.value, target)) passed++
    }
    return { known, passed }
  }, [samples, layer, target])
  const unknown = samples.length - known
  const bssidNote = !bssids ? 'All BSSIDs' : bssids.size === 1 ? [...bssids][0] : `${bssids.size} selected BSSIDs`
  const caption = test ? `Point tests · ${path ?? 'No test data'}` : `${band ?? 'All bands'} · ${ssid === undefined ? 'All SSIDs' : ssid || 'Hidden SSID'} · ${bssidNote}${cutoff === undefined ? '' : ` · Cutoff ${cutoff} dBm`}${layer === 'coverage' ? ` · RSSI ≥ ${survey.thresholds.rssi} dBm` : ''}`
  return <section className="panel maps-workspace">
    <div className="maps-controls">
      <label className="field">Heatmap
        <select value={layer} onChange={event => { setLayer(event.target.value as Layer); setTargetText('') }}>
          {Object.entries(layers).map(([id, item]) => <option key={id} value={id}>{item.label}</option>)}
        </select>
      </label>
      {test && path && <label className="field">Test path<select value={path} onChange={event => setTestPath(event.target.value)}>
        {testSources.map(value => <option key={value}>{value}</option>)}
      </select></label>}
      {!test && <>
        <label className="field">Band<select value={band ?? ''} onChange={event => setFilter({ band: event.target.value || undefined, ssid, cutoff })}>
          <option value="">All bands</option>{bands.map(value => <option key={value}>{value}</option>)}
        </select></label>
        <label className="field">SSID<select value={ssid === undefined ? '' : ':' + ssid} onChange={event => setFilter({ band, ssid: event.target.value ? event.target.value.slice(1) : undefined, cutoff })}>
          <option value="">All SSIDs</option>{ssids.map(value => <option key={value} value={':' + value}>{value || 'Hidden SSID'}</option>)}
        </select></label>
        <label className="field">RSSI cutoff<select value={cutoff ?? ''} onChange={event => setFilter({ band, ssid, cutoff: event.target.value ? Number(event.target.value) : undefined })}>
          <option value="">No cutoff</option>{[-75, -80, -85, -90, -95].map(n => <option key={n} value={n}>{n} dBm</option>)}
        </select></label>
      </>}
      <label className="field">Local target ({source.unit})<input type="number" step="any" placeholder={targetDefault === null ? 'Not set' : String(targetDefault)} value={targetText} onChange={event => setTargetText(event.target.value)} /></label>
      <label className="field">Interpolation<select value={radius} onChange={event => { const n = Number(event.target.value); setRadius(n); if (!n) setPoints(true) }}>
        <option value={0}>Points only</option>{[1, 2, 4, 6, 10].map(n => <option key={n} value={n}>{n} m radius</option>)}
      </select></label>
    </div>
    <div className="toolbar maps-toggles">
      <div className="row">
        <label><input type="checkbox" checked={scale.binary} disabled={layer === 'dead' || target === null} onChange={event => setBinary(event.target.checked)} /> Pass / fail</label>
        <label><input type="checkbox" checked={grid} onChange={event => setGrid(event.target.checked)} /> Grid</label>
        <label><input type="checkbox" checked={points} disabled={!radius} onChange={event => setPoints(event.target.checked)} /> Points</label>
        {!scale.binary && (layer === 'rssi' || layer === 'secondary') && <label><input type="checkbox" checked={!smooth} onChange={e => setSmooth(!e.target.checked)} /> Color bands</label>}
        {!!radius && <label>Opacity · {opacity}% <input type="range" aria-label="Heatmap opacity" min={0} max={100} step={5} value={opacity} onChange={e => setOpacity(e.target.valueAsNumber)} /></label>}
        {!test && <label><input type="checkbox" checked={autoAP} onChange={e => setAutoAP(e.target.checked)} /> Auto AP Position</label>}
        <button onClick={() => { setFilter({}); setTestPath(''); setTargetText(''); setBinary(false); setRadius(4); setPoints(true); setGrid(true); setSmooth(false); setOpacity(70); setAutoAP(false) }}>Reset filters</button>
      </div>
      <span className="muted">{survey.width.toFixed(2)} × {survey.height.toFixed(2)} m · {survey.walls.length} walls · {survey.doors.length} doors · {survey.windows.length} windows</span>
    </div>
    <div className="maps-summary" role="status">
      <strong>{target === null || !known ? `${known} of ${samples.length} known` : `${(100 * passed / known).toFixed(1)}% pass · measured points`}</strong>
      {target !== null && <><b className="positive">{passed} pass</b><b className="negative">{known - passed} fail</b></>}
      <span>{unknown} unknown</span>
      {estimates && <small>{estimates.length ? `${estimates.length} BSSID position estimates · ≈ marks an approximate location. Filter overlapping radios to see individual pins.` : 'Walk in different directions for at least three separated measurements with varying signal.'} RSSI estimates do not confirm a physical AP location or device count.</small>}
      <small>{source.note} {layer === 'coverage' && `Minimum ${survey.thresholds.rssi} dBm.`}{test && ' Tests belong to the point, not a BSSID. Radio filters are off.'}</small>
    </div>
    {!survey.points.length ? <p>No points recorded. Use Site survey to collect measurements.</p> : !known && <p className="maps-warning">No usable readings for this layer{test ? '. Record a network test at a survey point.' : ' and filter. Widen the selection or check measurement support.'}</p>}
    {loading && <p role="status">Loading floor plan…</p>}
    {jpeg && !image && !loading && <p role="alert" className="error">Cannot decode this floor plan. Showing calibrated geometry only. Reload the survey or replace the image.</p>}
    <div className={`maps-layout${test ? ' maps-tests' : ''}`}>
      <div className="maps-main">
        <Chart scene={scene} caption={`${caption}${jpeg && !image && !loading ? ' · Plan image unavailable' : ''}`} inspect={inspect} setView={setView} loading={loading} />
        {!!samples.length && <Inspector samples={samples} scale={scale} selected={selected} inspect={locate} />}
      </div>
      {!test && <RadioList radios={radios} active={bssids} change={setBssids} inspect={locate} estimates={estimates} />}
    </div>
    <div className="maps-method muted">{radius > 0 ? `Between points: ${isDiscrete(layer) ? 'nearest observation' : 'inverse-distance estimate'} within ${radius} m. Stripes mark fewer than two supporting locations or none within ${radius / 2} m. Clear areas are unknown. Repeat locations use the latest reading. Only recorded values determine point results.` : 'Only captured points are shown.'} Threshold percentages exclude unknowns and do not measure floor area. Local targets do not change the saved survey.</div>
  </section>
})
