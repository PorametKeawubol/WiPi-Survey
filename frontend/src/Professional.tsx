import { useMemo, useState } from 'react'
import { Ban, Pencil, Pentagon, Trash2 } from 'lucide-react'
import { getDesign } from './design'
import { useSurveyDraft } from './useSurveyDraft'
import { lowerIsBetter, testSource } from './heatmapMath'
import { criteria } from './report'
import AreaEditor, { type Outline } from './AreaEditor'
import ProfessionalPlan, { identityColors, type Mode } from './ProfessionalPlan'
import ProfessionalRadios, { owners } from './ProfessionalRadios'
import { analyze, healthGrid, radioList, type HealthGrid, type Observation, type Scope } from './professionalModel'
import type { Design, Survey, SurveyInfo, Zone } from './types'
import './Professional.css'

type Props = { survey: Survey; surveys: SurveyInfo[]; canEdit: boolean; save: (survey: Survey) => Promise<Survey> }
const modes: Mode[] = ['Network health', 'Confidence', 'Associated AP']
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' })

function percent(count: number, total: number) {
  return total ? `${Math.floor(count * 100 / total)}%` : '—'
}

function Measurements({ survey, rows, design, grid, select, index }: {
  survey: Survey; rows: Observation[]; design: Design; grid: HealthGrid; select: (i: number) => void; index: number
}) {
  const groups = useMemo(() => {
    const groups = new Map<Zone | undefined, Observation[]>()
    for (const row of rows) {
      const group = groups.get(row.zone)
      if (group) group.push(row)
      else groups.set(row.zone, [row])
    }
    return groups
  }, [rows])
  const active = design.areas[index]
  const subset = index === -2 ? rows : groups.get(active) ?? []
  const targets = active?.thresholds ?? survey.thresholds
  const counts = grid.coverage.reduce((sum, group) => {
    sum.total += group.total
    sum.visited += group.visited
    sum.supported += group.supported
    return sum
  }, { total: 0, visited: 0, supported: 0 })
  const locations = new Set(rows.map(({ point }) => `${point.x},${point.z}`))
  return <section className="panel stack">
    <div className="toolbar"><h2>Survey quality & area measurements</h2>
      <span className="badge">{locations.size} unique locations · {rows.length - locations.size} repeat visits</span>
    </div>
    <div className="scroll">
      <table>
        <thead><tr><th>Area</th><th>Captures</th><th>Pass</th><th>Fail</th><th>Incomplete</th><th>Unknown</th><th>Criteria measured</th><th>Visited</th><th>Supported</th></tr></thead>
        <tbody>{[undefined, undefined, ...design.areas].map((zone, i) => {
          if (zone?.exclude) return null
          const items = i === 0 ? rows : groups.get(zone) ?? []
          const { total, visited, supported } = i === 0 ? counts : grid.coverage[i - 1]
          let pass = 0, fail = 0, unknown = 0, known = 0
          for (const row of items) {
            if (row.status === 'Pass') pass++
            if (row.status === 'Fail') fail++
            if (row.status === 'Unknown') unknown++
            known += row.known
          }
          return <tr key={i} className={index === i - 2 ? 'pro-current' : ''}>
            <td><button aria-pressed={index === i - 2} onClick={() => select(i - 2)}>
              {i === 0 ? 'Entire survey' : zone ? `${i - 1}. ${zone.name}` : 'Outside areas'}
            </button></td>
            <td>{items.length}</td><td className="positive">{pass}</td><td className="negative">{fail}</td>
            <td>{items.length - pass - fail - unknown}</td><td>{unknown}</td>
            <td>{percent(known, items.length * criteria.length)}</td><td>{percent(visited, total)}</td><td>{percent(supported, total)}</td>
          </tr>
        })}</tbody>
      </table>
    </div>
    <small>Pass requires all seven criteria. Any failure wins; missing readings are not passes. Visited estimates the share of floor within 2 m of a capture. Supported requires two distinct locations within 2 m and one within 1 m. These are spatial estimates, not RF accuracy guarantees.</small>
    <h3>{index === -2 ? 'Entire survey' : active?.name ?? 'Outside areas'} · {subset.length} captures</h3>
    <div className="scroll"><table>
      <thead><tr><th>Criterion</th><th>Target</th><th>Mean</th><th>Pass</th><th>Fail</th><th>Missing</th><th>Pass / known</th></tr></thead>
      <tbody>{criteria.map(({ label, key, unit }) => {
        let pass = 0, count = 0, sum = 0
        for (const row of subset) {
          const value = row.values[key]
          if (value === null) continue
          count++
          sum += value
          if (!row.failures.includes(key)) pass++
        }
        return <tr key={key}><td>{label} · {unit}</td>
          <td>{index === -2 && design.areas.some(zone => !zone.exclude) ? 'By location' : `${lowerIsBetter(key) ? '≤' : '≥'} ${targets[key]}`}</td>
          <td>{count ? number.format(sum / count) : '—'}</td><td>{pass}</td><td>{count - pass}</td><td>{subset.length - count}</td><td>{percent(pass, count)}</td>
        </tr>
      })}</tbody>
    </table></div>
  </section>
}

function Roaming({ rows, colors, inspect, current, changes, linkedCount }: {
  rows: Observation[]; colors: Map<string, string>; inspect: (row: Observation) => void; current?: Observation; changes: number; linkedCount: number
}) {
  const [onlyChanges, setOnlyChanges] = useState(false)
  const [limit, setLimit] = useState(50)
  const timeline = onlyChanges ? rows.filter(row => row.changed) : rows
  return <section className="panel stack">
    <div className="toolbar"><h2>Roaming timeline</h2>
      <label className="row"><input type="checkbox" checked={onlyChanges} onChange={e => setOnlyChanges(e.target.checked)} />Only BSSID changes</label>
    </div>
    <p>{linkedCount} / {rows.length} associations recorded · {colors.size} BSSIDs · {changes} observed changes</p>
    <small>Changes compare consecutive recorded BSSIDs, not strongest APs. Missing, excluded or simultaneous captures break the sequence. This does not measure handoff delay or prove a successful roam.</small>
    {!linkedCount && <p className="notice">No association recorded. Capture points with a connected client to see its BSSID.</p>}
    {timeline.length > 0 ? <div className="scroll pro-scroll"><table>
      <thead><tr><th>Local capture time</th><th>Area</th><th>X / Z · m</th><th>Associated BSSID</th><th>SSID</th><th>Link RSSI</th><th>Change</th></tr></thead>
      <tbody>{timeline.slice(0, limit).map(row => <tr key={row.point.id} className={row === current ? 'pro-current' : ''}>
        <td><button onClick={() => inspect(row)}>{stamp.format(row.point.timestamp * 1000)}</button></td>
        <td>{row.zone?.name ?? 'Outside areas'}</td><td>{number.format(row.point.x)} / {number.format(row.point.z)}</td>
        <td>{row.associated ? <code><i style={{ background: colors.get(row.associated) }} />{row.associated}</code> : 'Not recorded'}</td>
        <td>{row.linked ? row.linked.ssid || 'Hidden SSID' : '—'}</td><td>{row.linked ? `${row.linked.rssi_dbm} dBm` : '—'}</td>
        <td>{row.changed ? <strong>Changed</strong> : '—'}</td>
      </tr>)}</tbody>
    </table>{limit < timeline.length && <button onClick={() => setLimit(limit + 50)}>Show more captures</button>}</div> : <p>No matching captures.</p>}
  </section>
}

function Capture({ row, survey }: { row: Observation; survey: Survey }) {
  const targets = row.zone?.thresholds ?? survey.thresholds
  return <div className="pro-results">
    <div className="toolbar"><strong className={row.failures.length ? 'negative' : ''}>{row.status}</strong><small>{row.known} / {criteria.length} measured</small></div>
    <p>{row.zone?.name ?? 'Outside areas'} · {stamp.format(row.point.timestamp * 1000)}</p>
    <p>Associated: <code>{row.associated ?? 'Not recorded'}</code>{row.linked && ` · ${row.linked.rssi_dbm} dBm`}</p>
    {row.point.test && <small>Test path: {testSource(row.point)} {row.point.test.error}</small>}
    <table><thead><tr><th>Metric</th><th>Actual</th><th>Target</th></tr></thead>
      <tbody>{criteria.map(({ key, label, unit }) => {
        const value = row.values[key]
        const fail = row.failures.includes(key)
        return <tr key={key} className={fail ? 'negative' : ''}><td>{key === 'snr' ? 'SNR' : label} · {unit}</td>
          <td>{value === null ? '—' : number.format(value)}{fail && ' · Fail'}</td><td>{lowerIsBetter(key) ? '≤' : '≥'} {targets[key]}</td></tr>
      })}</tbody>
    </table>
  </div>
}

function Workspace({ survey, save, canEdit }: Props) {
  const design = useMemo(() => getDesign(survey), [survey])
  const [mode, setMode] = useState<Mode>('Network health')
  const [scope, setScope] = useState<Scope>(() => Object.values(design.ownership).includes('mine') ? 'mine' : 'all')
  const [draft, setDraft] = useState<Outline | null>(null)
  useSurveyDraft(draft !== null)
  const [selected, select] = useState(-2)
  const [point, setPoint] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const analysis = useMemo(() => analyze(survey, design, scope), [survey, design, scope])
  const { rows } = analysis
  const grid = useMemo(() => healthGrid(survey, design, rows), [survey, design, rows])
  const colors = useMemo(() => identityColors(rows), [rows])
  const radios = useMemo(() => radioList(rows), [rows])
  const zone = design.areas[selected]
  const focused = rows.find(row => row.point.id === point) ?? rows[0]
  function inspect(row: Observation) {
    setPoint(row.point.id)
    select(row.zone ? design.areas.indexOf(row.zone) : -1)
  }
  async function persist(next: Design, message: string) {
    if (!canEdit || busy) return false
    setError(''); setNotice(''); setBusy(true)
    try {
      await save({ ...survey, design: next })
      setNotice(message)
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this survey. Try again.')
      return false
    } finally { setBusy(false) }
  }
  function draw(exclude: boolean) {
    setError(''); setNotice('')
    setDraft({ index: -1, corner: -1, zone: {
      name: `${exclude ? 'Exclusion' : 'Area'} ${design.areas.length + 1}`, exclude, polygon: [],
      thresholds: survey.thresholds, users: 0, devices: 1, concurrency: 1, mbps: 5,
    } })
  }
  async function commitArea(next: Zone) {
    if (!draft) return
    const areas = design.areas.slice()
    const index = draft.index === -1 ? areas.length : draft.index
    areas[index] = next
    if (await persist({ ...design, areas }, `Saved ${next.name}.`)) { setDraft(null); select(index) }
  }
  async function removeArea() {
    if (!confirm(`Delete “${zone.name}” and its area settings? Recorded points are kept.`)) return
    const areas = design.areas.filter((_, index) => index !== selected)
    if (await persist({ ...design, areas }, `Deleted ${zone.name}.`)) select(-1)
  }
  const locked = busy || !canEdit
  return <div className="stack pro">
    <div className="panel toolbar">
      <div className="row">{modes.map(option => <button key={option} className={mode === option ? 'primary' : ''}
        aria-pressed={mode === option} disabled={!!draft} onClick={() => setMode(option)}>{option}</button>)}</div>
      <label className="row">RF group<select disabled={!!draft} value={scope} onChange={e => setScope(e.target.value as Scope)}>
        <option value="all">All visible APs</option>{Object.entries(owners).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <span className="badge">{rows.length} captures · {analysis.excluded} excluded</span>
    </div>
    {!canEdit && <p className="notice">Read only. Surveyors can edit areas and AP groups.</p>}
    {error && <p className="error notice" role="alert">{error}</p>}
    {(busy || notice) && <p role="status" className="positive">{busy ? 'Saving survey…' : notice}</p>}
    <div className="pro-layout">
      <ProfessionalPlan {...{ survey, design, rows, grid, colors, mode, draft, busy, selected, select, inspect }} update={setDraft} focus={focused} />
      {draft ? <AreaEditor survey={survey} draft={draft} update={setDraft} persist={commitArea} busy={locked} /> : <aside className="panel stack">
        <h2>Requirement & exclusion areas</h2>
        <fieldset disabled={locked || design.areas.length >= 500} className="row">
          <button onClick={() => draw(false)}><Pentagon />Draw requirement</button>
          <button onClick={() => draw(true)}><Ban />Draw exclusion</button>
        </fieldset>
        <select aria-label="Area" value={selected} onChange={e => select(Number(e.target.value))}>
          <option value={-2}>Entire survey</option>
          <option value={-1}>Outside areas · Survey defaults</option>
          {design.areas.map((area, i) => <option key={i} value={i}>{i + 1}. {area.name}{area.exclude ? ' · Excluded' : ''}</option>)}
        </select>
        {zone && <>
          {!zone.exclude && <p>{zone.users} users × {zone.devices} devices · {number.format(zone.concurrency * 100)}% active × {zone.mbps} Mbps = <strong>{number.format(zone.users * zone.devices * zone.concurrency * zone.mbps)} Mbps</strong></p>}
          <div className="row">
            <button disabled={locked} onClick={() => { setNotice(''); setError(''); setDraft({ index: selected, zone, corner: 0 }) }}><Pencil />Edit area</button>
            <button disabled={locked} className="danger" onClick={() => void removeArea()}><Trash2 />Delete area</button>
          </div>
        </>}
        <small>Exclusions override all requirements. In overlaps the first listed requirement applies. Elsewhere survey thresholds apply.</small>
        {focused ? <>
          <label className="field">Inspect capture<select value={focused.point.id} onChange={e => inspect(rows[e.target.selectedIndex])}>
            {rows.map((row, i) => <option key={row.point.id} value={row.point.id}>#{i + 1} · {number.format(row.point.x)}, {number.format(row.point.z)} m · {row.status}</option>)}
          </select></label>
          <Capture row={focused} survey={survey} />
        </> : <p className="notice">No measurements outside exclusions. Record points in Site survey to measure network health.</p>}
      </aside>}
    </div>
    {!draft && <>
      <small>RF grades use the strongest radio in the selected group and a distinct secondary radio, not the associated link. Active tests describe their own interface and target, regardless of RF group. A wired path is not a Wi-Fi measurement.</small>
      {mode === 'Associated AP' && <Roaming {...analysis} colors={colors} inspect={inspect} current={focused} />}
      <Measurements {...{ survey, rows, design, grid, select }} index={zone?.exclude ? -2 : selected} />
    </>}
    <div hidden={!!draft}><ProfessionalRadios radios={radios} ownership={design.ownership} disabled={locked || !!draft}
      save={ownership => persist({ ...design, ownership }, 'AP groups saved.')} /></div>
  </div>
}

export default function Professional(props: Props) {
  return <Workspace key={props.survey.id} {...props} />
}
