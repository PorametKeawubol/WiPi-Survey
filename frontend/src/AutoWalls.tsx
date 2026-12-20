import { useEffect, useState } from 'react'
import { loadPlan } from './heatmap'
import { hitSegment, message } from './walkModel'
import type { Segment, Survey } from './types'
import WalkCanvas from './WalkCanvas'
import { WallMaterial, defaultWall } from './WallMaterial'

type Props = { survey: Survey; cancel: () => void; apply: (lines: Segment[]) => void }

export default function AutoWalls({ survey, cancel, apply }: Props) {
  const [sensitivity, setSensitivity] = useState(50)
  const [lines, setLines] = useState<Segment[]>()
  const [excluded, setExcluded] = useState(new Set<number>())
  const [spec, setSpec] = useState(defaultWall)
  const [error, setError] = useState('')
  const [index, setIndex] = useState(0)
  useEffect(() => {
    let stopped = false, worker: Worker | undefined
    async function run() {
      try {
        const image = await loadPlan(survey.floorplan_jpeg_b64!)
        if (stopped) return
        const canvas = document.createElement('canvas')
        const ratio = Math.min(1, 1600 / Math.max(image.width, image.height))
        canvas.width = Math.max(1, Math.round(image.width * ratio))
        canvas.height = Math.max(1, Math.round(image.height * ratio))
        const context = canvas.getContext('2d')!
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
        worker = new Worker(new URL('./trace.worker.ts', import.meta.url), { type: 'module' })
        worker.onmessage = (event: MessageEvent<Segment[]>) => {
          if (!stopped) setLines(event.data)
          worker?.terminate()
        }
        worker.onerror = () => {
          if (!stopped) setError('Could not trace this image. Try reloading the page or importing a smaller plan.')
          worker?.terminate()
        }
        worker.postMessage({ pixels, sensitivity, width: survey.width, height: survey.height,
          existing: [...survey.walls, ...survey.windows, ...survey.doors] }, [pixels.data.buffer])
      } catch (reason) { if (!stopped) setError(message(reason)) }
    }
    const timer = window.setTimeout(run, 180)
    return () => { stopped = true; clearTimeout(timer); worker?.terminate() }
  }, [survey, sensitivity])

  const count = (lines?.length ?? 0) - excluded.size
  const excess = count + survey.walls.length - 2000
  function toggle(i: number) {
    const next = new Set(excluded)
    if (next.has(i)) next.delete(i)
    else next.add(i)
    setIndex(i)
    setExcluded(next)
  }
  return <div className="stack walk-trace">
    <div className="toolbar">
      <div className="row">
        <label className="field">Sensitivity · {sensitivity}%
          <input type="range" min={0} max={100} step={5} value={sensitivity} onChange={e => {
            setLines(undefined); setIndex(0); setError(''); setExcluded(new Set()); setSensitivity(e.target.valueAsNumber)
          }} />
        </label>
        <WallMaterial value={spec} change={setSpec} />
      </div>
      <div className="row">
        <button onClick={cancel}>Cancel preview</button>
        <button className="primary" disabled={!count || excess > 0 || Number.isNaN(spec.loss_db)}
          onClick={() => apply(lines!.filter((_, i) => !excluded.has(i)).map(s => ({ ...s, ...spec })))}>
          Add {count} {count === 1 ? 'wall' : 'walls'}
        </button>
      </div>
    </div>
    {error ? <p role="alert" className="error">{error}</p> : <div className="toolbar walk-status">
      <span role="status">{!lines ? 'Tracing the plan on this device…' : !lines.length ?
        'No new walls. Increase sensitivity, check the plan or draw manually.' :
        `${count} of ${lines.length} selected. Tap a blue line to skip it or a dashed line to restore it. Changing sensitivity restarts selection.`}</span>
      {!!lines?.length && <div className="row">
        <label>Line <select value={index} onChange={e => setIndex(Number(e.target.value))}>
          {lines.map((s, i) => <option key={i} value={i}>#{i + 1} · {Math.hypot(s.x1 - s.x2, s.z1 - s.z2).toFixed(2)} m{excluded.has(i) ? ' · skipped' : ''}</option>)}
        </select></label>
        <button onClick={() => toggle(index)}>{excluded.has(index) ? 'Restore' : 'Skip'}</button>
        <button onClick={() => setExcluded(count ? new Set(lines.keys()) : new Set())}>{count ? 'Clear all' : 'Select all'}</button>
      </div>}
    </div>}
    {lines && lines.length >= 500 && <small>Up to 500 traces per image. Check smaller walls manually or lower sensitivity.</small>}
    {excess > 0 && <p className="error" role="alert">Skip at least {excess} more lines to fit the 2,000 wall limit.</p>}
    <WalkCanvas survey={survey} disabled={!lines?.length} preview={lines} excluded={excluded} focus={index}
      place={(p, tolerance) => {
        if (!lines) return
        const hit = hitSegment({ ...survey, walls: lines, windows: [], doors: [] }, p, tolerance * .65)
        if (hit) toggle(hit.index)
      }} />
    <small className="muted">New lines only · Automatic snap and merge. Check openings, dimensions and furniture before adding walls. Material losses are estimates.</small>
  </div>
}
