import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FileSpreadsheet, ImageDown, Printer } from 'lucide-react'
import { api } from './api'
import { alignmentUrl, footprint, levels, type Alignment, type Footprint, type Level } from './buildingModel'
import { completeness } from './completeness'
import { drawBuildingPage, drawExport, initialView, loadPlan, reportScene, wallMethod, type Scene, type View } from './heatmap'
import { grade, isTest, lowerIsBetter } from './heatmapMath'
import { compare, criteria, inventoryCsv, pointsCsv, summarize } from './report'
import type { Comparison, Report } from './report'
import type { Survey, SurveyInfo } from './types'
import './Reports.css'

interface Props {
  survey: Survey | null
  surveys: SurveyInfo[]
  select: (id: string | null) => Promise<void>
  startSurvey: () => void
}

const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
const decimal = new Intl.NumberFormat('en', { maximumFractionDigits: 2 })
function format(value: number | null, unit = '', signed = false) {
  if (value === null) return '—'
  const sign = signed && value > 0 ? '+' : ''
  return `${sign}${decimal.format(value)}${unit === '%' ? '%' : unit && ` ${unit}`}`
}

function download(blob: Blob, name: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}

function surveyLabel(survey: Survey | SurveyInfo) {
  return [survey.name, survey.project, survey.site, survey.building, survey.floor, date.format(new Date(survey.updated_at))].filter(Boolean).join(' · ')
}

function ExecutiveSummary({ report }: { report: Report }) {
  const { survey, stats, inventory } = report
  const walk = useMemo(() => completeness(survey), [survey])
  const { rssi } = stats
  const measured = rssi.passed + rssi.failed
  const missed = criteria.filter(rule => stats[rule.key].failed)
  let first = Infinity, last = -Infinity
  for (const point of survey.points) {
    first = Math.min(first, point.timestamp)
    last = Math.max(last, point.timestamp)
  }
  return <section className="rp-summary">
    <div className="rp-title">
      <div>
        <div className="rp-overline">WiPi Survey / Wireless site report</div>
        <h2>{survey.name}</h2>
        <p>{[survey.project, survey.site, survey.building, survey.floor].filter(Boolean).join(' / ')}</p>
      </div>
      <div className="rp-meta">
        <strong>Revision {survey.revision}</strong>
        <span>Saved {date.format(new Date(survey.updated_at))}</span>
        <span>{format(survey.width)} × {format(survey.height)} m · {format(survey.width * survey.height, 'm²')}</span>
      </div>
    </div>
    <h3>Executive summary</h3>
    <dl className="rp-kpis">
      <div><dt>Primary RSSI</dt><dd data-status={rssi.status}>{rssi.status}</dd></div>
      <div><dt>Measured pass rate</dt><dd>{format(rssi.rate, '%')}</dd></div>
      <div><dt>Survey points</dt><dd>{survey.points.length}</dd></div>
      <div><dt>Unique BSSIDs</dt><dd>{inventory.length}</dd></div>
    </dl>
    <p><strong>Survey completeness: {walk.eligible ? `${walk.percent}%` : 'No eligible area'}</strong> · {format(walk.missingArea, 'm²')} estimated unvisited.
      {' '}Requirement areas (otherwise full plan), minus exclusions, within 2 m of a point without crossing walls. This measures the walk, not RF quality.</p>
    {measured ? <p><strong>{rssi.passed} of {measured}</strong> measured points met the {survey.thresholds.rssi} dBm primary signal target.
      {' '}{rssi.failed} below target; {rssi.unknown} without a reading.
      {' '}{missed.length ? `Missed criteria: ${missed.map(rule => rule.label).join(', ')}.` : 'No measured values missed their targets.'}</p>
      : <p>Primary signal coverage cannot be assessed. No survey point has an RSSI reading.</p>}
    {!!survey.points.length && <p className="muted">Captured {date.format(first * 1000)} – {date.format(last * 1000)} ({date.resolvedOptions().timeZone}). Rates describe sampled points, not a percentage of floor area.</p>}
  </section>
}

function CriteriaTable({ report }: { report: Report }) {
  return <section>
    <h3>Floor coverage & test criteria</h3>
    <p>Primary RSSI uses the strongest BSSID within the report scope. Secondary RSSI uses a different estimated radio group. Neither confirms network access or roaming readiness.</p>
    <div className="rp-scroll" tabIndex={0} role="region" aria-label="Coverage and test results">
      <table>
        <thead><tr><th>Criterion</th><th>Target</th><th>Mean</th><th>Pass</th><th>Fail</th><th>Unknown</th><th>Pass rate</th><th>Result</th></tr></thead>
        <tbody>{criteria.map(({ key, label, unit }) => {
          const stat = report.stats[key]
          return <tr key={key}>
            <th scope="row">{label}</th>
            <td>{lowerIsBetter(key) ? '≤' : '≥'} {format(report.survey.thresholds[key], unit)}</td>
            <td>{format(stat.mean, unit)}</td>
            <td>{stat.passed}</td><td>{stat.failed}</td><td>{stat.unknown}</td>
            <td>{format(stat.rate, '%')}</td><td data-status={stat.status}>{stat.status}</td>
          </tr>
        })}</tbody>
      </table>
    </div>
    <p className="muted">Pass requires every point to meet the target. Any miss is a fail. Missing readings (—) are excluded from means and rates; without failures, gaps make the result incomplete. Unknown means no readings.</p>
    <p className="muted">SNR is monitor telemetry and utilization is advertised QBSS load, both for the strongest BSSID. Latency, loss and throughput are independent path tests, not PHY rates or measurements of a particular AP.</p>
    {!!report.paths.length && <p>Test paths: {report.paths.join('; ')}.{report.paths.length > 1 && ' Active results pool multiple paths; check individual tests before comparing performance.'}</p>}
  </section>
}

function Findings({ report }: { report: Report }) {
  const { stats, values, survey, inventory } = report
  const misses = criteria.filter(({ key }) => stats[key].failed)
  const open = inventory.filter(({ ap }) => /^(open|wep)\b/i.test(ap.security ?? '')).length
  const missingTests = criteria.some(({ key }) => isTest(key) && stats[key].unknown)
  return <section>
    <h3>RF findings & recommendations</h3>
    <ul className="rp-findings">
      {misses.map(({ key, label, unit, advice }) => {
        const { worstIndex, failed } = stats[key]
        if (worstIndex === null) return null
        const point = survey.points[worstIndex]
        return <li key={key}>
          <strong>{label} · {failed} below standard.</strong> Worst reading: {format(values[worstIndex][key], unit)} at P{worstIndex + 1} ({format(point.x)}, {format(point.z)} m). {advice}
        </li>
      })}
      {!survey.points.length && <li>Record survey points at workstations, edges and room transitions, then regenerate the report.</li>}
      {stats.rssi.unknown > 0 && <li><strong>Missing signal readings.</strong> Revisit points with empty scans. Confirm the adapter and scan bands before classifying any area as a dead zone.</li>}
      {stats.secondary.unknown > stats.rssi.unknown && <li>No distinct second group was measured at some locations. Verify radio identities on site and repeat the survey along handoff routes.</li>}
      {stats.snr.unknown > stats.rssi.unknown && <li>Check monitor band coverage and driver noise reporting before assessing SNR at the remaining points.</li>}
      {stats.utilization.unknown > stats.rssi.unknown && <li>Some strongest BSSIDs lack QBSS load data. Confirm channel use with controller telemetry rather than assuming idle airtime.</li>}
      {missingTests && <li>Complete missing active measurements against the same authorized peer on the intended test interface.</li>}
      {open > 0 && <li><strong>{open} open or WEP BSSID{open === 1 ? '' : 's'} observed.</strong> Confirm ownership and intended guest access before reviewing security settings. Neighboring networks may be included.</li>}
      {!!survey.points.length && !misses.length && !stats.rssi.unknown && <li>Measured primary signal meets the target throughout the sampled route. Repeat at busy hours and after layout changes to check stability.</li>}
    </ul>
  </section>
}

function BeforeAfter({ comparison, after }: { comparison: Comparison; after: Report }) {
  const { before, aligned, matches, measured, meanDelta } = comparison
  const samePath = before.paths.length === 1 && after.paths.length === 1 && before.paths[0] === after.paths[0]
  return <section>
    <h3>Before / after comparison</h3>
    <p><strong>Before:</strong> {surveyLabel(before.survey)} · {before.values.length} points<br />
      <strong>After:</strong> {surveyLabel(after.survey)} · {after.values.length} points</p>
    <p>Both surveys use the after targets. These means and pass rates use each survey’s own measured points, so different routes can change the results.</p>
    <div className="rp-scroll" tabIndex={0} role="region" aria-label="Before and after averages">
      <table>
        <thead><tr><th>Criterion</th><th>Before mean</th><th>After mean</th><th>Before pass</th><th>After pass</th><th>Change (pp)</th></tr></thead>
        <tbody>{criteria.map(({ key, label, unit }) => {
          const a = before.stats[key], b = after.stats[key]
          const canCompare = !isTest(key) || samePath
          const delta = canCompare && a.rate !== null && b.rate !== null ? b.rate - a.rate : null
          return <tr key={key}><th scope="row">{label}</th>
            <td>{format(a.mean, unit)}</td><td>{format(b.mean, unit)}</td>
            <td>{format(a.rate, '%')}</td><td>{format(b.rate, '%')}</td><td>{format(delta, '', true)}</td></tr>
        })}</tbody>
      </table>
    </div>
    <p className="muted">Change is after minus before in percentage points.{!samePath && ' Active deltas require one identical test path in both surveys.'}</p>
    <h4>Matched locations · primary RSSI</h4>
    {!aligned ? <p>Point matching is unavailable: project, site, building, floor and dimensions must match. Treat the survey totals as separate snapshots.</p>
      : <>
        <p><strong>{matches.length} locations matched · {measured} with both readings · mean change {format(meanDelta, 'dB', true)}</strong></p>
        <p className="muted">Each after point claims the nearest before point within 1 m; the closest claim wins. Confirm the plans share the same origin and orientation. Positive changes mean a stronger signal, not necessarily from the same radio.</p>
        {!!matches.length && <div className="rp-scroll" tabIndex={0} role="region" aria-label="Matched signal changes">
          <table>
            <thead><tr><th>Before → after</th><th>After x, z (m)</th><th>Offset</th><th>Before</th><th>After</th><th>Change</th></tr></thead>
            <tbody>{matches.map(({ beforeIndex, afterIndex, distance, delta }) => {
              const point = after.survey.points[afterIndex]
              return <tr key={afterIndex}>
                <th scope="row">P{beforeIndex + 1} → P{afterIndex + 1}</th><td>{format(point.x)}, {format(point.z)}</td>
                <td>{format(distance, 'm')}</td><td>{format(before.values[beforeIndex].rssi, 'dBm')}</td>
                <td>{format(after.values[afterIndex].rssi, 'dBm')}</td><td>{format(delta, 'dB', true)}</td>
              </tr>
            })}</tbody>
          </table>
        </div>}
      </>}
  </section>
}

function Inventory({ report }: { report: Report }) {
  const { groups, inventory } = report
  const grouping = new Map<string, string>()
  groups.forEach((group, index) => {
    for (const ap of group.aps) grouping.set(ap.bssid, `G${index + 1} · ${group.confidence}`)
  })
  return <section>
    <h3>AP inventory</h3>
    {!inventory.length ? <p>No BSSIDs recorded.</p> : <>
      <p>{inventory.length} distinct BSSIDs · {groups.length} estimated groups. Group confidence reflects inference from the latest observations, not a verified count of physical devices.</p>
      <div className="rp-scroll" tabIndex={0} role="region" aria-label="BSSID inventory">
        <table className="rp-inventory">
          <thead><tr><th>SSID / BSSID</th><th>Vendor / device</th><th>Band / ch.</th><th>Security</th><th>Peak dBm</th><th>Seen</th><th>Group</th></tr></thead>
          <tbody>{inventory.map(({ ap, peak, seen }) => <tr key={ap.bssid}>
            <th scope="row"><bdi>{ap.ssid || 'Hidden'}</bdi><code>{ap.bssid}</code></th>
            <td>{ap.vendor || 'Unknown'}<small>{[ap.ap_name, ap.ap_model, ap.wifi_gen].filter(Boolean).join(' · ')}</small></td>
            <td>{ap.band} / {ap.channel || '—'}</td><td>{ap.security || '—'}</td>
            <td>{format(peak)}</td><td>{seen}</td><td>{grouping.get(ap.bssid)}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <p className="muted">One row per BSSID. Settings are from the last observation. Peak RSSI and observation counts span the full route.</p>
    </>}
  </section>
}

function PointLog({ report }: { report: Report }) {
  return <section>
    <h3>Measurement log</h3>
    <p>Coordinates in metres from the top left. An asterisk (*) marks a missed target; a dash (—) means no reading.</p>
    <div className="rp-scroll" tabIndex={0} role="region" aria-label="Measurements by survey point">
      <table className="rp-log">
        <thead><tr><th>Point</th><th>x, z</th><th>RSSI<br />dBm</th><th>2nd<br />dBm</th><th>SNR<br />dB</th><th>Load<br />%</th><th>Delay<br />ms</th><th>Loss<br />%</th><th>Throughput<br />Mbps</th></tr></thead>
        <tbody>{report.survey.points.map((p, index) => <tr key={p.id}>
          <th scope="row">P{index + 1}</th><td>{format(p.x)}, {format(p.z)}</td>
          {criteria.map(({ key }) => {
            const value = report.values[index][key]
            const missed = grade(key, value, report.survey.thresholds[key]) === false
            return <td key={key} data-status={missed ? 'Fail' : undefined}>{format(value)}{missed && '*'}</td>
          })}
        </tr>)}</tbody>
      </table>
    </div>
    {report.survey.points.map((p, index) => (p.note || p.test?.error) && <p key={p.id} className="rp-note">
      <strong>P{index + 1}</strong> {p.note} {p.test?.error && `Test: ${p.test.error}`}
    </p>)}
  </section>
}

function scoped(source: Survey, ssid: string, band: string): Survey {
  if (!ssid && !band) return source
  return { ...source, points: source.points.map(point => ({
    ...point, aps: point.aps.filter(ap => (!ssid || ap.ssid === ssid) && (!band || ap.band === band)),
  })) }
}

type Plan = { survey: Survey; image: HTMLImageElement | null }
const defaultAngle = { rotate: 32, tilt: 36 }

function useReportPlans(source: Survey, surveys: SurveyInfo[], includeBuilding: boolean) {
  const library = useMemo(() => surveys.some(s => s.id === source.id) ? surveys : [...surveys, source], [source, surveys])
  const defaults = useMemo(() => levels(source, library), [source, library])
  const selected = includeBuilding ? library : null
  const [result, setResult] = useState<{
    source: Survey; selected: typeof selected; plans: Plan[]; floors?: Level[]; error?: string
  }>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      const plans: Plan[] = []
      let floors: Level[] | undefined
      if (selected) {
        try {
          const layout = await api<Alignment>(alignmentUrl(source), { signal })
          floors = levels(source, selected, layout.floors)
        } catch (reason) {
          if (!signal.aborted) setResult({ source, selected, plans: [],
            error: reason instanceof Error ? reason.message : 'Cannot load floor alignment.' })
          return
        }
      }
      for (const info of floors?.map(row => row.survey) ?? [source]) {
        try {
          const survey = info.id === source.id ? source : await api<Survey>(`/api/surveys/${encodeURIComponent(info.id)}`, { signal })
          if (survey.updated_at !== info.updated_at) throw new Error('Survey changed. Refresh the survey list.')
          const image = survey.floorplan_jpeg_b64 ? await loadPlan(survey.floorplan_jpeg_b64) : null
          if (signal.aborted) return
          plans.push({ survey, image })
        } catch (reason) {
          if (!signal.aborted) setResult({ source, selected, plans: [],
            error: `Map unavailable for ${info.floor}. ${reason instanceof Error ? reason.message : 'Check the saved floor plan.'}` })
          return
        }
      }
      setResult({ source, selected, plans, floors })
    }
    void load()
    return () => controller.abort()
  }, [source, selected])
  const current = result?.source === source && result.selected === selected ? result : undefined
  return { floors: current?.floors ?? defaults, plans: current?.plans, mapError: current?.error }
}

type MapProps = {
  scenes: Scene[]
  view: View
  scope: string
  stem: string
  building?: { box: Footprint; rows: Level[]; page: number; total: number }
  angle?: typeof defaultAngle
  setAngle?: (angle: typeof defaultAngle) => void
}

function ReportMap({ scenes, view, scope, stem, building, angle, setAngle }: MapProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [error, setError] = useState('')
  const mode = view.spatial ? '3D' : '2D'
  const page = building ? `${building.page} / ${building.total}` : ''
  const title = building ? `Building 3D · ${page}` : `Primary signal map · ${mode}`
  const name = building ? `Building-3D-${building.page}` : `RSSI-${mode}`
  useLayoutEffect(() => {
    const target = canvas.current!
    if (building) {
      drawBuildingPage(target, scenes, view, scope, building.box, page, building.rows)
    } else {
      const scene = scenes[0]
      const observed = scene.samples.filter(sample => sample.value !== null).length
      drawExport(target, { ...scene, view },
        `${scene.survey.floor} · ${mode} · ${scope} · ${observed} of ${scene.samples.length} points with RSSI · Strongest signal per point`)
    }
  }, [scenes, view, building, scope, page, mode])

  function exportPng() {
    setError('')
    canvas.current?.toBlob(blob => {
      if (blob) download(blob, `${stem}-${name}.png`)
      else setError('Could not encode the signal map as PNG.')
    }, 'image/png')
  }
  return <figure className="rp-map" id={view.spatial && !building ? 'report-3d' : undefined}>
    <div className="toolbar">
      <h3>{title}</h3>
      <button className="rp-screen" onClick={exportPng}><ImageDown size={16} aria-hidden />{building ? `Building PNG · ${building.page}` : `${mode} Map PNG`}</button>
    </div>
    {angle && setAngle && <div className="row rp-view rp-screen">
      <label className="field">Rotation · {angle.rotate}°
        <input type="range" min="0" max="360" value={angle.rotate} onChange={e => setAngle({ ...angle, rotate: e.target.valueAsNumber })} />
      </label>
      <label className="field">Tilt · {angle.tilt}°
        <input type="range" min="10" max="75" value={angle.tilt} onChange={e => setAngle({ ...angle, tilt: e.target.valueAsNumber })} />
      </label>
      <button onClick={() => setAngle(defaultAngle)}>Reset view</button>
    </div>}
    {error && <p className="error rp-screen" role="alert">{error}</p>}
    <canvas ref={canvas} role="img" aria-label={`${title}: ${scenes.map(s => s.survey.floor).join(', ')}. ${scope}.`} />
    <figcaption>{building
      ? `Floors: ${scenes.map(s => s.survey.floor).join(' / ')}. Selected survey plus the newest survey on each other floor. Shared floor positions and order; spacing is illustrative. No signal is inferred between floors.`
      : `Signal between survey points is interpolated. ${wallMethod('rssi')} Only recorded measurements determine pass or fail.`}
      {view.spatial && ' Taller stems indicate stronger RSSI. Heights are illustrative.'}
    </figcaption>
  </figure>
}

function SurveyReport({ survey: source, surveys }: { survey: Survey; surveys: SurveyInfo[] }) {
  const [ssid, setSsid] = useState('')
  const [band, setBand] = useState('')
  const survey = useMemo(() => scoped(source, ssid, band), [source, ssid, band])
  const scope = `${ssid || 'All SSIDs'} · ${band || 'All bands'}`
  const report = useMemo(() => summarize(survey), [survey])
  const [baseline, setBaseline] = useState<Survey | null>(null)
  const [loadingId, setLoadingId] = useState('')
  const [error, setError] = useState('')
  const [mode, setMode] = useState('both')
  const [building, setBuilding] = useState(false)
  const [angle, setAngle] = useState(defaultAngle)
  const includeBuilding = mode !== '2d' && building
  const { floors, plans, mapError } = useReportPlans(source, surveys, includeBuilding)
  const view = useMemo(() => ({ ...initialView, spatial: true,
    yaw: angle.rotate * Math.PI / 180, pitch: angle.tilt * Math.PI / 180 }), [angle])
  const maps = useMemo(() => {
    if (!plans?.length) return
    const scenes = plans.map(plan => reportScene(plan.survey.id === survey.id ? survey : scoped(plan.survey, ssid, band), plan.image))
    const selected = scenes.filter(scene => scene.survey.id === survey.id)
    const pages = []
    if (includeBuilding) {
      const box = footprint(floors)
      const total = Math.ceil(scenes.length / 3)
      for (let i = 0; i < total; i++) {
        const start = i * 3
        pages.push({ scenes: scenes.slice(start, start + 3), building: { box, rows: floors.slice(start, start + 3), page: i + 1, total } })
      }
    }
    return { selected, pages }
  }, [plans, survey, ssid, band, floors, includeBuilding])
  const networks = useMemo(() => {
    const names = new Set<string>(), bands = new Set<string>()
    const walks = plans?.length ? plans.map(plan => plan.survey) : [source]
    for (const walk of [...walks, baseline]) for (const pt of walk?.points ?? []) for (const ap of pt.aps) {
      if (ap.ssid) names.add(ap.ssid)
      bands.add(ap.band)
    }
    if (ssid) names.add(ssid)
    if (band) bands.add(band)
    return { names: [...names].sort(), bands: [...bands].sort() }
  }, [source, plans, baseline, ssid, band])
  const comparison = useMemo(() => baseline ? compare(scoped(baseline, ssid, band), report) : undefined, [baseline, report, ssid, band])
  const stem = `WiPi-${survey.name.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '_').slice(0, 60)}-r${survey.revision}`


  async function loadBaseline(id: string) {
    setError('')
    setBaseline(null)
    if (!id) return
    setLoadingId(id)
    try {
      setBaseline(await api<Survey>(`/api/surveys/${encodeURIComponent(id)}`))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not open the before survey.')
    } finally {
      setLoadingId('')
    }
  }

  function exportCsv(inventory: boolean) {
    const text = inventory ? inventoryCsv(report) : pointsCsv(report, comparison)
    download(new Blob([text], { type: 'text/csv;charset=utf-8' }), `${stem}-${inventory ? 'inventory' : 'points'}.csv`)
  }

  return <>
    <div className="rp-controls rp-screen">
      <label className="field">Report network
        <select value={ssid} onChange={e=>setSsid(e.target.value)}>
          <option value="">All SSIDs</option>
          {networks.names.map(name=><option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      <label className="field">Report band
        <select value={band} onChange={e=>setBand(e.target.value)}>
          <option value="">All bands</option>
          {networks.bands.map(name=><option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      <label className="field">Before survey (optional)
        <select value={loadingId || baseline?.id || ''} disabled={!!loadingId} onChange={event => void loadBaseline(event.target.value)}>
          <option value="">No comparison</option>
          {surveys.filter(item => item.id !== survey.id).map(item => <option value={item.id} key={item.id}>{surveyLabel(item)}</option>)}
        </select>
      </label>
      <label className="field">Report maps
        <select value={mode} onChange={event => setMode(event.target.value)}>
          <option value="both">2D + 3D</option>
          <option value="2d">2D floor plan</option>
          <option value="3d">3D signal map</option>
        </select>
      </label>
      {mode !== '2d' && <div className="row rp-view">
        {floors.length > 1 && <label className="row">
          <input type="checkbox" checked={building} onChange={e => setBuilding(e.target.checked)} />
          Include building 3D · {floors.length} floors
        </label>}
        {maps && <a href="#report-3d">View 3D map</a>}
      </div>}
      <div className="row rp-actions">
        <button disabled={!!loadingId} onClick={() => exportCsv(false)}><FileSpreadsheet size={16} aria-hidden />Points CSV</button>
        <button disabled={!report.inventory.length} onClick={() => exportCsv(true)}><FileSpreadsheet size={16} aria-hidden />Inventory CSV</button>
        <button className="primary" disabled={!!loadingId || !plans || (!!mapError && includeBuilding)} onClick={() => window.print()}><Printer size={16} aria-hidden />Print / Save PDF</button>
      </div>
    </div>
    {loadingId && <p className="rp-screen" role="status">Opening the before survey…</p>}
    {mapError && <p className="error rp-screen" role="alert">{mapError} {includeBuilding && 'Turn off the building overview to report on this floor only.'}</p>}
    {error && <p className="error rp-screen" role="alert">{error}</p>}
    <article className="rp-sheet" aria-label="Wireless site report">
      <p><strong>RF scope:</strong> {scope} · Path tests are not filtered by SSID.</p>
      <ExecutiveSummary report={report} />
      <CriteriaTable report={report} />
      {maps ? <>
        {mode !== '3d' && <ReportMap scenes={maps.selected} view={initialView} scope={scope} stem={stem} />}
        {mode !== '2d' && <ReportMap scenes={maps.selected} view={view} scope={scope} stem={stem} angle={angle} setAngle={setAngle} />}
        {maps.pages.map(group => <ReportMap key={group.building.page} {...group} view={view} scope={scope} stem={stem} />)}
      </> : mapError ? <p>Signal map unavailable. Measured values are listed below.</p> : <p role="status">Preparing signal maps…</p>}
      <Findings report={report} />
      {comparison && <BeforeAfter comparison={comparison} after={report} />}
      <Inventory report={report} />
      {!!survey.points.length && <PointLog report={report} />}
      <div className="rp-end">WiPi Survey · {survey.name} · Revision {survey.revision}</div>
    </article>
  </>
}

function Reports({ survey, surveys, select, startSurvey }: Props) {
  const [pending, setPending] = useState('')
  const [error, setError] = useState('')
  async function open(id: string) {
    setError('')
    setPending(id)
    try {
      await select(id)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not open this survey.')
    } finally {
      setPending('')
    }
  }
  return <div className="reports stack">
    {!!surveys.length && <label className="field rp-screen">Report survey (after)
      <select disabled={!!pending} value={pending || survey?.id || ''} onChange={event => void open(event.target.value)}>
        <option value="" disabled>Select a saved survey</option>
        {surveys.map(item => <option key={item.id} value={item.id}>{surveyLabel(item)}</option>)}
      </select>
    </label>}
    {error && <p role="alert" className="error rp-screen">{error}</p>}
    {pending ? <p role="status">Opening survey…</p> : survey
      ? <SurveyReport key={`${survey.id}:${survey.revision}`} survey={survey} surveys={surveys} />
      : <section className="panel">
        <h2>{surveys.length ? 'Choose a survey to report on' : 'No saved surveys'}</h2>
        <p>{surveys.length ? 'Select the latest survey above. Add an earlier walk to compare signal levels at matching locations.' : 'Record points on a floor plan to generate a coverage report and export measurements.'}</p>
        <button className="primary" onClick={startSurvey}>Start survey</button>
      </section>}
  </div>
}

// Live sensor updates in the shell do not change this saved report.
export default memo(Reports)
