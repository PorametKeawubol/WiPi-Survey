import { useState } from 'react'
import { Plus, Save, Trash2, Undo2 } from 'lucide-react'
import { lowerIsBetter } from './heatmapMath'
import { validPolygon, type Position } from './professionalModel'
import { criteria } from './report'
import type { Survey, Thresholds, Zone } from './types'

const bounds: Record<keyof Thresholds, [number, number]> = {
  rssi: [-110, -20], secondary: [-110, -20], snr: [0, 100], utilization: [0, 100],
  latency: [0.1, 60000], loss: [0, 100], throughput: [0, 100000],
}

export type Outline = { index: number; zone: Zone; corner: number }

type Props = {
  survey: Survey
  draft: Outline
  update: (outline: Outline | null) => void
  persist: (zone: Zone) => void
  busy: boolean
}

function Coordinates({ selected, survey, apply }: {
  selected?: Position; survey: Survey; apply: (p: Position) => void
}) {
  return <form className="row pro-coordinates" onSubmit={e => {
    e.preventDefault()
    const fields = new FormData(e.currentTarget)
    apply({ x: Number(fields.get('x')), z: Number(fields.get('z')) })
  }}>
    <label className="field">X · m<input name="x" type="number" required min={0} max={survey.width} step="any" defaultValue={selected?.x} /></label>
    <label className="field">Z · m<input name="z" type="number" required min={0} max={survey.height} step="any" defaultValue={selected?.z} /></label>
    <button>{selected ? 'Move' : 'Add'}</button>
  </form>
}

export default function AreaEditor({ survey, draft, update, persist, busy }: Props) {
  const { zone, corner } = draft
  const { polygon } = zone
  const selected = polygon[corner]
  const [message, setMessage] = useState('')
  function change(points: Position[], active: number) {
    setMessage('')
    update({ ...draft, zone: { ...zone, polygon: points }, corner: active })
  }
  function insert() {
    const next = polygon[(corner + 1) % polygon.length]
    const points = polygon.slice()
    points.splice(corner + 1, 0, { x: (selected.x + next.x) / 2, z: (selected.z + next.z) / 2 })
    change(points, corner + 1)
  }
  return <fieldset className="panel stack pro-editor" disabled={busy}>
    <h2>{draft.index === -1 ? 'Draw' : 'Edit'} {zone.exclude ? 'exclusion' : 'requirement'} area</h2>
    <small>Tap the plan to append corners. Drag a corner or select it to move it by coordinates. Saving closes the outline.</small>
    <div className="row">
      <select aria-label="Edit corner" value={corner} onChange={e => update({ ...draft, corner: Number(e.target.value) })}>
        <option value={-1} disabled={polygon.length >= 512}>New corner</option>
        {polygon.map((_, i) => <option key={i} value={i}>Corner {i + 1} / {polygon.length}</option>)}
      </select>
      <button disabled={!selected || polygon.length < 2 || polygon.length >= 512} onClick={insert}><Plus />Insert after</button>
      <button disabled={!selected} onClick={() => change(polygon.filter((_, i) => i !== corner), Math.min(corner, polygon.length - 2))}><Trash2 />Remove</button>
      <button disabled={!polygon.length} onClick={() => change(polygon.slice(0, -1), polygon.length - 2)}><Undo2 />Undo last corner</button>
    </div>
    <Coordinates key={`${corner}/${selected?.x}/${selected?.z}/${polygon.length}`} selected={selected} survey={survey} apply={p => {
      if (selected) change(polygon.map((v, i) => i === corner ? p : v), corner)
      else if (polygon.length < 512) change([...polygon, p], polygon.length === 511 ? polygon.length : -1)
    }} />
    {polygon.length >= 512 && <small>512-corner limit reached.</small>}
    <form className="stack" onSubmit={e => {
      e.preventDefault()
      const fields = new FormData(e.currentTarget)
      const name = String(fields.get('name')).trim()
      if (!name) { setMessage('Enter an area name.'); return }
      if (!validPolygon(polygon)) { setMessage('Use three or more distinct corners. Edges must not cross or double back.'); return }
      if (zone.exclude) { persist({ ...zone, name }); return }
      const thresholds = { ...zone.thresholds }
      for (const { key } of criteria) thresholds[key] = Number(fields.get(key))
      persist({ ...zone, name, thresholds, users: Number(fields.get('users')), devices: Number(fields.get('devices')),
        concurrency: Number(fields.get('concurrency')) / 100, mbps: Number(fields.get('mbps')) })
    }}>
      <label className="field">Area name<input name="name" maxLength={100} required defaultValue={zone.name} /></label>
      {zone.exclude ? <p className="notice">Excluded locations do not count toward measurements, coverage or roaming changes.</p> : <>
        <div className="pro-fields">
          <label className="field">Users<input type="number" name="users" required min={0} max={1000000} defaultValue={zone.users} /></label>
          <label className="field">Devices / user<input type="number" name="devices" required min={0} max={1000} step="any" defaultValue={zone.devices} /></label>
          <label className="field">Concurrency · %<input type="number" name="concurrency" required min={0} max={100} step="any" defaultValue={Number((zone.concurrency * 100).toFixed(8))} /></label>
          <label className="field">Mbps / active device<input type="number" name="mbps" required min={0} max={100000} step="any" defaultValue={zone.mbps} /></label>
        </div>
        <h3>Acceptance thresholds</h3>
        <div className="pro-fields">
          {criteria.map(({ key, label, unit }) => <label key={key} className="field">{key === 'snr' ? 'SNR' : label} {lowerIsBetter(key) ? '≤' : '≥'} {unit}
            <input type="number" name={key} required min={bounds[key][0]} max={bounds[key][1]} step="any" defaultValue={zone.thresholds[key]} />
          </label>)}
        </div>
      </>}
      {message && <p role="alert" className="error">{message}</p>}
      <div className="row"><button className="primary" disabled={polygon.length < 3}><Save />Save area</button>
        <button type="button" onClick={() => update(null)}>Cancel</button><small>{polygon.length} corners</small>
      </div>
    </form>
  </fieldset>
}
