import { useEffect, useMemo, useState } from 'react'
import { Copy, Plus, Save, Trash2, Undo2 } from 'lucide-react'
import { api, uid } from './api'
import { alignmentUrl, levels, type Alignment } from './buildingModel'
import { getDesign, zoneAt } from './design'
import { useSurveyDraft } from './useSurveyDraft'
import DesignMap, { metrics } from './DesignMap'
import { capacityFloor } from './planner'
import type { Floor, Metric, Summary } from './predict'
import type { Job, Optimize, Result } from './predict.worker'
import RadioInspector, { Numeric } from './RadioInspector'
import type { Design, Scenario, Survey, SurveyInfo, VirtualAP, Zone } from './types'
import './Designer.css'

type Props = { survey: Survey; surveys: SurveyInfo[]; canEdit: boolean; save: (s: Survey) => Promise<Survey> }
const number = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 1 })
const percentage = (n: number, total: number) => total ? `${number(100 * n / total)}%` : '—'
const labels = ['RSSI + SNR', 'Backup', 'Overlap', 'Peak airtime', 'Served / demand (Mbps)']

function Measures({ result }: { result: Summary }) {
  return <>
    <td>{result.samples ? `${number(result.coverage)}%` : '—'}</td>
    <td>{result.samples ? `${number(result.secondary)}%` : '—'}</td>
    <td>{result.samples ? `${number(result.overlap)}%` : '—'}</td>
    <td>{result.demand ? `${number(result.peak)}%` : '—'}</td>
    <td className={result.served + 0.01 < result.demand ? 'negative' : ''}>{number(result.served)} / {number(result.demand)}</td>
  </>
}

function Comparison({ result, design, failed, template, band }: {
  result: Result; design: Design; failed: string; template: VirtualAP; band: string
}) {
  const { current, scenarios } = result
  return <section className="panel stack">
    <h2>Scenario comparison · {band ? `${band} GHz` : 'all bands'}</h2>
    <div className="scroll" role="region" aria-label="Scenario performance" tabIndex={0}>
      <table><thead><tr><th>Scenario</th><th>APs on</th>{labels.map(l => <th key={l}>{l}</th>)}<th>Priced (THB)</th></tr></thead>
        <tbody>{design.scenarios.map(({ name, aps }, i) => {
          const enabled = aps.filter(a => a.enabled && (!band || a.band === band))
          return scenarios[i] && <tr key={i} className={i === design.active ? 'design-current' : ''}>
            <th scope="row">{name}{i === design.active && ' · active'}</th><td>{enabled.length}</td><Measures result={scenarios[i]} />
            <td>{number(enabled.reduce((n, a) => n + a.price, 0))}{enabled.some(a => !a.price) && ' + unpriced'}</td>
          </tr>
        })}
        {failed && <tr><th scope="row">Outage · AP {design.scenarios[design.active].aps.findIndex(a => a.id === failed) + 1}</th>
          <td>{design.scenarios[design.active].aps.filter(a => a.enabled && a.id !== failed && (!band || a.band === band)).length}</td><Measures result={current} /><td>—</td></tr>}</tbody>
      </table>
    </div>
    <h2>Capacity by area{failed && ' · outage'}</h2>
    <small>Active devices = users × devices per user × concurrency. Demand = active devices × Mbps per device. AP minimum assumes independent {template.model} radios at {template.width} MHz, 30 dB SNR and up to 40 active devices each. Shared APs are budgeted across rooms.</small>
    <div className="scroll" role="region" aria-label="Area capacity estimates" tabIndex={0}>
      <table><thead><tr><th>Area</th><th>RSSI + SNR</th><th>Backup</th><th>Active devices</th><th>AP min.</th><th>Demand (Mbps)</th><th>Served (Mbps)</th><th>Peak / target</th><th>Shortfall</th></tr></thead>
        <tbody>{current.buckets.map((b, i) => {
          const minimum = capacityFloor(template, b.active, b.demand, b.thresholds.utilization)
          return <tr key={i}><th scope="row">{b.name}</th><td>{percentage(b.covered, b.count)}</td><td>{percentage(b.backup, b.count)}</td>
            <td>{number(b.active)}</td><td>{Number.isFinite(minimum) ? minimum : 'No airtime'}</td>
            <td>{number(b.demand)}</td><td>{number(b.served)}</td><td>{number(b.peak)}% / {b.thresholds.utilization}%</td>
            <td className={b.demand - b.served > 0.01 ? 'negative' : ''}>{!b.count ? 'Not sampled' : `${number(Math.max(0, b.demand - b.served))} Mbps`}</td></tr>
        })}</tbody>
      </table>
    </div>
    <small>Draw requirement areas and exclusions in Validation. Unmarked floor space uses survey targets with zero demand. Coverage is sampled at cell centres; small or fully masked areas may have no samples.</small>
  </section>
}

function Demand({ design, change, editable }: { design: Design; change: (d: Design) => void; editable: boolean }) {
  const [index, setIndex] = useState(() => design.areas.findIndex(z => !z.exclude))
  const zone = design.areas[index]
  if (!zone) return <p className="notice">For capacity and high-density planning, draw a requirement area in Validation.</p>
  function update(fields: Partial<Zone>) {
    change({ ...design, areas: design.areas.map((z, i) => i === index ? { ...z, ...fields } : z) })
  }
  return <section className="panel stack">
    <div className="toolbar"><h2>Area demand · shared by all scenarios</h2>
      <select aria-label="Demand area" value={index} onChange={e => setIndex(+e.target.value)}>
        {design.areas.map((z, i) => !z.exclude && <option key={i} value={i}>{z.name}</option>)}
      </select>
    </div>
    <fieldset className="grid" disabled={!editable} key={index}>
      <Numeric label="People" min={0} max={1e6} step={1} value={zone.users} change={users => update({ users })} />
      <Numeric label="Devices per person" min={0} max={1000} value={zone.devices} change={devices => update({ devices })} />
      <Numeric label="Concurrent (%)" min={0} max={100} value={100 * zone.concurrency} change={n => update({ concurrency: n / 100 })} />
      <Numeric label="Mbps per active device" min={0} max={1e5} value={zone.mbps} change={mbps => update({ mbps })} />
      <Numeric label="Airtime ceiling (%)" min={0} max={100} value={zone.thresholds.utilization} change={utilization => update({ thresholds: { ...zone.thresholds, utilization } })} />
    </fieldset>
  </section>
}

function useBuilding(survey: Survey, surveys: SurveyInfo[], enabled: boolean, retry: number) {
  const [saved, setSaved] = useState<Floor[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    setSaved(undefined); setError('')
    if (!enabled) return
    const controller = new AbortController(), { signal } = controller
    async function load() {
      try {
        const layout = await api<Alignment>(alignmentUrl(survey), { signal })
        const rows = levels(survey, surveys, layout.floors)
        const floors = await Promise.all(rows.map(async row => ({ x: row.x, z: row.z, rotation: row.rotation,
          survey: row.survey.id === survey.id ? survey : await api<Survey>(`/api/surveys/${encodeURIComponent(row.survey.id)}`, { signal }) })))
        if (!signal.aborted) setSaved(floors)
      } catch (e) {
        if (!signal.aborted) setError(e instanceof Error ? e.message : 'Cannot load aligned floors')
      }
    }
    void load()
    return () => controller.abort()
  }, [survey, surveys, enabled, retry])
  return { saved, error }
}

function Editor({ survey, surveys, canEdit, save }: Props) {
  const base = useMemo(() => getDesign(survey), [survey])
  const [draft, setDraft] = useState<Design>()
  const [prior, setPrior] = useState<Design>()
  const design = draft ?? base, scenario = design.scenarios[design.active], { aps } = scenario
  const [selected, select] = useState(''), [failed, fail] = useState('')
  const [template, setTemplate] = useState<VirtualAP>(() => ({ id: '', model: 'UniFi U6 Pro', x: survey.width / 2, z: survey.height / 2,
    height: Math.min(base.height, 2.7), power: 16, gain: 6, azimuth: 0, tilt: 0, beamwidth: 360, band: '5', channel: 36, width: 20, enabled: true, price: 0 }))
  const chosen = aps.find(a => a.id === selected), radio = chosen ?? template
  const [metric, setMetric] = useState<Metric>('rssi'), [band, setBand] = useState('')
  const [stack, setStack] = useState(false), [multi, setMulti] = useState(false), [retry, setRetry] = useState(0)
  const [dfs, setDfs] = useState(false), [redundancy, setRedundancy] = useState(false), [limit, setLimit] = useState(12)
  const [message, setMessage] = useState(''), [error, setError] = useState(''), [saving, setSaving] = useState(false)
  const [optimizer, setOptimizer] = useState<Worker>()
  const [outcome, setOutcome] = useState<{ job: Job; result?: Result; error?: string }>()
  const { saved, error: loadError } = useBuilding(survey, surveys, multi, retry)
  const available = useMemo(() => levels(survey, surveys).length > 1, [survey, surveys])
  const floors = useMemo(() => {
    const current = { ...survey, design }
    if (!multi || !saved) return [{ survey: current, x: 0, z: 0, rotation: 0 }]
    return saved.map(f => f.survey.id === survey.id ? { ...f, survey: current } : f)
  }, [survey, design, multi, saved])
  const target = floors.findIndex(f => f.survey.id === survey.id)
  // Never structured-clone measurement histories, images or ownership lists into workers.
  const geometry = useMemo(() => floors.map(({ survey: s, ...row }) => ({ ...row, survey: { ...s, points: [], floorplan_jpeg_b64: undefined,
    design: { ...getDesign(s), ownership: {} } } })), [floors])
  const job = useMemo<Job>(() => ({ kind: 'simulate', floors: geometry, target, stack, failed, metric, band }), [geometry, target, stack, failed, metric, band])
  const pending = multi && !saved
  useEffect(() => {
    if (pending) return
    const worker = new Worker(new URL('./predict.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<Result>) => setOutcome({ job, result: data })
    worker.onerror = event => setOutcome({ job, error: event.message || 'Prediction unavailable' })
    worker.postMessage(job)
    return () => worker.terminate()
  }, [job, pending, retry])
  useEffect(() => () => optimizer?.terminate(), [optimizer])
  useSurveyDraft(!!draft && canEdit)
  const result = !pending && outcome?.job === job ? outcome.result : undefined
  const workerError = outcome?.job === job ? outcome.error : undefined
  const busy = saving || !!optimizer, editable = canEdit && !busy
  const activeFailure = aps.find(a => a.id === failed)
  const invalid = design.scenarios.some(s => s.aps.some(a => a.x > survey.width || a.z > survey.height || zoneAt(design, a.x, a.z)?.exclude))

  function change(next: Design, note = '') {
    setPrior(design); setDraft(next); setMessage(note); setError('')
  }
  function replace(next: Scenario, note = '') {
    change({ ...design, scenarios: design.scenarios.map((s, i) => i === design.active ? next : s) }, note)
  }
  function switchTo(next: Design) {
    select(''); fail(''); change(next)
  }
  function create(copy: boolean) {
    const name = prompt('Scenario name', copy ? `${scenario.name} copy` : `Plan ${design.scenarios.length + 1}`)?.trim()
    if (!name) return
    if (name.length > 100) { setError('Use up to 100 characters for the name.'); return }
    const next = { name, aps: copy ? aps.map(a => ({ ...a, id: uid() })) : [] }
    switchTo({ ...design, active: design.scenarios.length, scenarios: design.scenarios.concat(next) })
  }
  function editRadio(a: VirtualAP) {
    if (!chosen) { setTemplate(a); return }
    if (a.id === failed && (!a.enabled || (band && a.band !== band))) fail('')
    replace({ ...scenario, aps: aps.map(item => item.id === a.id ? a : item) })
  }
  function place({ x, z }: { x: number; z: number }, id?: string) {
    if (!editable) return
    if (zoneAt(design, x, z)?.exclude) { setError('This position is excluded. Choose a different location.'); return }
    if (id) replace({ ...scenario, aps: aps.map(ap => ap.id === id ? { ...ap, x, z } : ap) })
    else if (aps.length < 500) {
      const ap = { ...template, x, z, id: uid(), enabled: true }
      replace({ ...scenario, aps: aps.concat(ap) }); select(ap.id)
    } else setError('This scenario already has 500 APs.')
  }
  function plan(kind: Optimize['kind']) {
    const worker = new Worker(new URL('./predict.worker.ts', import.meta.url), { type: 'module' })
    const request: Job = { kind, floors: geometry, target, template: radio, dfs, redundancy, limit }
    setOptimizer(worker); setError(''); setMessage('')
    worker.onmessage = ({ data }: MessageEvent<VirtualAP[]>) => {
      setOptimizer(undefined); fail(''); setBand('')
      const count = data.filter((a, i) => a.channel !== aps[i]?.channel || a.power !== aps[i]?.power).length
      if (!count) { setMessage('No changes found under these constraints.'); return }
      replace({ ...scenario, aps: data }, `${count} APs ${kind === 'place' ? 'added' : 'adjusted'}. Review before saving.`)
    }
    worker.onerror = e => { setOptimizer(undefined); setError(e.message || 'Planning failed') }
    worker.postMessage(request)
  }
  async function persist() {
    setSaving(true); setError(''); setMessage('')
    try {
      await save({ ...survey, design })
      setDraft(undefined); setPrior(undefined); setMessage('Design saved.')
    } catch (e) { setError(e instanceof Error ? e.message : 'Save failed. Your edits remain in the draft.') }
    finally { setSaving(false) }
  }
  return <div className="stack designer">
    <section className="panel stack">
      <div className="toolbar">
        <div className="row">
          <label className="row"><strong>Scenario</strong><select value={design.active} disabled={busy} onChange={e => switchTo({ ...design, active: +e.target.value })}>
            {design.scenarios.map((s, i) => <option key={i} value={i}>{i + 1}. {s.name}</option>)}
          </select></label>
          {canEdit && <>
            <button disabled={busy || design.scenarios.length >= 50} onClick={() => create(false)}><Plus /> New</button>
            <button disabled={busy || design.scenarios.length >= 50} onClick={() => create(true)}><Copy /> Duplicate</button>
            <button disabled={busy} onClick={() => {
              const name = prompt('Scenario name', scenario.name)?.trim()
              if (name && name.length <= 100) replace({ ...scenario, name })
              else if (name) setError('Use up to 100 characters for the name.')
            }}>Rename</button>
            <button className="danger" disabled={busy || design.scenarios.length < 2} onClick={() => {
              if (confirm(`Delete scenario “${scenario.name}”?`)) switchTo({ ...design, active: 0, scenarios: design.scenarios.filter((_, i) => i !== design.active) })
            }}>Delete</button>
          </>}
        </div>
        {canEdit ? <div className="row">
          {draft && <small>Unsaved · save before leaving</small>}
          <button disabled={busy || !prior} onClick={() => { setDraft(prior === base ? undefined : prior); setPrior(undefined); select(''); fail(''); setError(''); setMessage('') }}><Undo2 /> Undo</button>
          <button className="primary" disabled={busy || !draft || invalid} onClick={persist}><Save /> {saving ? 'Saving…' : 'Save design'}</button>
        </div> : <small>Read only · scenario and outage previews are temporary.</small>}
      </div>
      {invalid && <p className="error" role="alert">Move or remove APs outside the floor or in exclusion zones before saving. Invalid positions are flagged in the AP list.</p>}
      {(error || message || optimizer) && <div className="row" role="status">{error ? <span className="error">{error}</span> : optimizer ? <>Planning… <button onClick={() => setOptimizer(undefined)}>Cancel</button></> : message}</div>}
    </section>
    <div className="design-workbench">
      <div className="stack">
        <section className="panel stack">
          <div className="toolbar">
            <h2>Predictive map · {survey.floor}</h2>
            <div className="row">
              <select aria-label="Prediction layer" value={metric} onChange={e => setMetric(e.target.value as Metric)}>
                {Object.entries(metrics).map(([key, label]) => <option key={key} value={key} disabled={key === 'leakage' && !multi}>{label}</option>)}
              </select>
              <select aria-label="Prediction band" value={band} onChange={e => { setBand(e.target.value); fail('') }}>
                <option value="">All bands</option>{['2.4', '5', '6'].map(b => <option key={b} value={b}>{b} GHz</option>)}
              </select>
              <button aria-pressed={stack} onClick={() => setStack(!stack)}>{stack ? 'Edit plan' : '3D signal'}</button>
            </div>
          </div>
          <div className="row design-stat" role="status">
            {loadError || workerError ? <><span className="error">{loadError || workerError}</span><button onClick={() => setRetry(retry + 1)}>Retry</button></> : pending ? 'Loading aligned floors…' : !result ? 'Calculating…' : <>
              <span>RSSI + SNR <b>{result.current.samples ? `${number(result.current.coverage)}%` : '—'}</b></span>
              <span>Backup <b>{result.current.samples ? `${number(result.current.secondary)}%` : '—'}</b></span>
              <span>Served <b>{number(result.current.served)} / {number(result.current.demand)} Mbps</b></span>
            </>}
          </div>
          <DesignMap floors={floors} target={target} slices={result?.slices} stack={stack} metric={metric} band={band} failed={failed}
            selected={selected} editable={editable} select={select} place={place} />
          <div className="row">
            <label className="row">Simulate failure<select value={failed} onChange={e => fail(e.target.value)}><option value="">None</option>
              {aps.map((a, i) => a.enabled && (!band || a.band === band) && <option key={a.id} value={a.id}>AP {i + 1} · {a.model}</option>)}
            </select></label>
            {activeFailure && <span className="negative">Outage preview only · not saved</span>}
          </div>
        </section>
        <section className="panel stack">
          <div className="toolbar"><h2>Floor propagation</h2>
            {available && <label className="row"><input type="checkbox" disabled={busy} checked={multi} onChange={e => {
              setMulti(e.target.checked); if (!e.target.checked && metric === 'leakage') setMetric('rssi')
            }} /> Include aligned floors</label>}
          </div>
          <fieldset className="design-fields" disabled={!editable}>
            <Numeric label="Storey height (m)" min={0.1} max={500} value={design.height} change={height => change({ ...design, height })} />
            <Numeric label="Slab above (dB)" min={0} max={150} value={design.slab} change={slab => change({ ...design, slab })} />
          </fieldset>
          {multi && saved ? <small>Building order, offsets and rotations from saved alignment. Unaligned levels use the plan origin. Latest survey and active scenario on each other floor. Top to bottom: {floors.map(f => `${f.survey.floor} (${f.survey.name})`).join(' → ')}.</small>
            : <small>{available ? 'This floor only. Enable aligned floors to model slab loss and signal leakage.' : 'Add another surveyed floor to this building to model leakage.'}</small>}
          {aps.some(a => a.height > design.height) && <span className="negative">An AP is mounted above this storey. Check the height settings.</span>}
        </section>
      </div>
      <section className="panel stack design-inspector">
        <div className="toolbar"><h2>{chosen ? `AP ${aps.indexOf(chosen) + 1}` : 'New AP'}</h2>
          {editable && chosen && <button onClick={() => { setTemplate({ ...chosen, id: '', enabled: true }); select('') }}><Plus /> Use as template</button>}
        </div>
        <select aria-label="Virtual AP" disabled={busy} value={selected} onChange={e => select(e.target.value)}>
          <option value="">{canEdit ? 'Place a new AP' : 'AP library'}</option>
          {aps.map((a, i) => <option value={a.id} key={a.id}>AP {i + 1} · {a.model} · {a.band} GHz · {a.channel}{!a.enabled ? ' · off' : ''}{a.x > survey.width || a.z > survey.height || zoneAt(design, a.x, a.z)?.exclude ? ' · invalid' : ''}</option>)}
        </select>
        <fieldset className="stack" disabled={!editable}>
          <RadioInspector key={selected} survey={survey} placed={!!chosen} ap={radio} change={editRadio} />
          {canEdit && (chosen ? <button className="danger" onClick={() => {
            replace({ ...scenario, aps: aps.filter(a => a.id !== chosen.id) }); select(''); if (chosen.id === failed) fail('')
          }}><Trash2 /> Remove AP</button> : <button className="primary" disabled={aps.length >= 500} onClick={() => place(template)}><Plus /> Place at X / Z</button>)}
        </fieldset>
      </section>
    </div>
    <Demand design={design} change={change} editable={editable} />
    {canEdit && <section className="panel stack">
      <h2>Auto planner</h2>
      <small>Adds APs for coverage and area demand using the current {chosen ? 'AP' : 'template'} ({radio.model}, {radio.band} GHz, {radio.width} MHz). Existing positions are retained. Power and channel tools adjust all enabled APs on this floor. Duplicate a scenario to compare changes.</small>
      <fieldset disabled={busy || pending} className="row design-action">
        <Numeric label="Max additions" value={limit} min={1} max={500} step={1} change={setLimit} />
        <label className="row"><input type="checkbox" checked={redundancy} onChange={e => setRedundancy(e.target.checked)} /> Require backup</label>
        <label className="row"><input type="checkbox" checked={dfs} onChange={e => setDfs(e.target.checked)} /> Allow DFS</label>
        <button disabled={aps.length >= 500 || (!dfs && radio.band === '5' && radio.width === 160)} onClick={() => plan('place')}>Auto place</button>
        <button disabled={!aps.some(a => a.enabled)} onClick={() => plan('channels')}>Plan channels</button>
        <button disabled={!aps.some(a => a.enabled)} onClick={() => plan('power')}>Optimize TX power</button>
      </fieldset>
      {!dfs && [radio, ...aps].some(a => a.band === '5' && a.width === 160) && <small>5 GHz / 160 MHz planning requires DFS. Existing 160 MHz assignments are unchanged when DFS is off.</small>}
    </section>}
    {result && <Comparison result={result} design={design} failed={failed} template={radio} band={band} />}
    <details className="panel"><summary>Model assumptions and limitations</summary>
      <p>Planning estimates, not measured RF or a regulatory check. Each marker represents one AP with one modeled radio. Vendor links supply antenna gain, available bands and published TX limits. Gain and pattern overrides are simulations, not measured radiation files. Verify channel availability, DFS, client support and EIRP for your country. 2.4 GHz uses HT40+ for bonded channels.</p>
      <p>Paths use free-space loss at 1 m and a 2.8 indoor distance exponent, receiver at 1.2 m. Directional loss is a symmetric −3 dB half-beam cone capped at 30 dB; omni uses a 120° elevation lobe. Wall loss scales by 0.75 / 1 / 1.15 for 2.4 / 5 / 6 GHz. Unmarked and blocking walls are opaque. Doors and windows default to 1 and 2 dB. Slab values are added once per crossed level. 3D spacing is illustrative.</p>
      <p>Coverage requires the strongest radio to meet RSSI and SNR at −94 dBm noise per 20 MHz. Backup uses the second radio’s RSSI. Overlap counts other radios sharing spectrum above −82 dBm. Payload estimates use two streams, up to 6 bits/s/Hz per stream, 50% efficiency, wired uplink ceilings and equal airtime sharing with overlapping radios. Other-floor radios contribute signal and contention but their client loads are not imported. No external traffic, fading or uplink simulation.</p>
      <p>Placement approximates weighted coverage on a candidate grid. Channel planning minimizes received overlap, using low primaries of bonded blocks. TX optimization reserves 3 dB margin for primary and backup cells. Validate with an on-site survey before procurement.</p>
    </details>
  </div>
}

export default function Designer(props: Props) {
  return <Editor key={props.survey.id} {...props} />
}
