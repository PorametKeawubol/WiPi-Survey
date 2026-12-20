import { useLayoutEffect, useRef } from 'react'
import { channels, configure, library, primaries, type Band } from './apLibrary'
import { pattern } from './predict'
import type { Survey, VirtualAP } from './types'

export function Numeric({ label, value, min, max, change, step = 0.1 }: {
  label: string; value: number; min: number; max: number; change: (v: number) => void; step?: number
}) {
  const ref = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const node = ref.current!
    if (document.activeElement !== node) node.value = String(+value.toFixed(3))
  }, [value])
  return <label className="field">{label}<input type="number" ref={ref} min={min} max={max} step={step} defaultValue={+value.toFixed(3)}
    onBlur={e => { e.target.value = String(+value.toFixed(3)) }} onChange={e => {
      const next = e.target.valueAsNumber
      if (Number.isFinite(next)) change(Math.max(min, Math.min(max, step === 1 ? Math.round(next) : next)))
    }} /></label>
}

function Lobe({ ap }: { ap: VirtualAP }) {
  const points = []
  for (let i = 0; i < 120; i++) {
    const angle = i * Math.PI / 60, radius = 31 * (1 - pattern(ap, angle, 0) / 36)
    points.push(`${36 + radius * Math.cos(angle)},${36 + radius * Math.sin(angle)}`)
  }
  return <svg width="72" height="72" aria-label="Relative antenna gain at the horizon, top view" role="img">
    <circle cx="36" cy="36" r="31" fill="none" stroke="#9eafbb" />
    <path d="M36 1v70M1 36h70" stroke="#9eafbb" />
    <polygon points={points.join(' ')} stroke="#0069ad" fill="#0069ad44" strokeWidth="1.5" />
    <circle cx="36" cy="36" r="2.5" fill="#142b40" />
  </svg>
}

type Props = { survey: Survey; ap: VirtualAP; change: (a: VirtualAP) => void; placed: boolean }

export default function RadioInspector({ survey, ap, change, placed }: Props) {
  const model = library.find(m => m.name === ap.model), radio = model?.radios[ap.band]
  const patch = (changes: Partial<VirtualAP>) => change({ ...ap, ...changes })
  const options = primaries(ap.band, ap.width)
  const maxWidth = radio?.maxWidth ?? (ap.band === '2.4' ? 40 : ap.band === '5' ? 160 : 320)
  return <>
    <label className="field">AP library<select value={ap.model} onChange={e => {
      const next = library.find(m => m.name === e.target.value)!
      change(configure(ap, next, ap.band))
    }}>
      {!model && <option>{ap.model}</option>}
      {library.map(m => <option key={m.name}>{m.name}</option>)}
    </select></label>
    <div className="design-fields">
      <label className="field">Band (GHz)<select value={ap.band} onChange={e => {
        const band = e.target.value as Band
        if (model) change(configure(ap, model, band))
        else patch({ band, width: 20, channel: channels(band, 20)[0] })
      }}>{(['2.4', '5', '6'] as const).map(b => (!model || model.radios[b]) && <option key={b}>{b}</option>)}</select></label>
      <label className="field">Width (MHz)<select value={ap.width} onChange={e => {
        const width = +e.target.value, valid = primaries(ap.band, width)
        patch({ width, channel: valid.includes(ap.channel) ? ap.channel : valid[0] })
      }}>{[20, 40, 80, 160, 320].map(w => (w <= maxWidth || w === ap.width) && <option key={w}>{w}</option>)}</select></label>
      <label className="field">Primary channel<select value={ap.channel} onChange={e => patch({ channel: +e.target.value })}>
        {!options.includes(ap.channel) && <option>{ap.channel}</option>}
        {options.map(ch => <option key={ch} value={ch}>{ch}{ap.band === '5' && (ch >= 52 && ch <= 144 || ap.width >= 160) ? ' · DFS' : ''}</option>)}
      </select></label>
      <Numeric label="TX (dBm)" value={ap.power} min={-50} max={radio?.maxPower ?? 60} change={power => patch({ power })} />
      <Numeric label="X (m)" value={ap.x} min={0} max={survey.width} step={0.01} change={x => patch({ x })} />
      <Numeric label="Z (m)" value={ap.z} min={0} max={survey.height} step={0.01} change={z => patch({ z })} />
      <Numeric label="Mount (m)" value={ap.height} min={0.1} max={500} change={height => patch({ height })} />
      <Numeric label="Gain (dBi)" value={ap.gain} min={-50} max={60} change={gain => patch({ gain })} />
      <Numeric label="Azimuth (°)" value={ap.azimuth} min={-360} max={360} change={azimuth => patch({ azimuth })} />
      <Numeric label="Downtilt (°)" value={ap.tilt} min={-180} max={180} change={tilt => patch({ tilt })} />
      <Numeric label="Beamwidth (°)" value={ap.beamwidth} min={1} max={360} change={beamwidth => patch({ beamwidth })} />
      <Numeric label="Price (THB)" value={ap.price} min={0} max={1e10} step={0.01} change={price => patch({ price })} />
    </div>
    <div className="row design-lobe"><Lobe ap={ap} /><small>0° right, 90° down the plan. 360° beam = omni. EIRP {(ap.power + ap.gain).toFixed(1)} dBm.
      {radio?.maxPower && <> TX max {radio.maxPower} dBm.</>} {model && <a href={model.source} target="_blank" rel="noreferrer">Vendor specs</a>}</small></div>
    {placed && <label className="row"><input type="checkbox" checked={ap.enabled} onChange={e => patch({ enabled: e.target.checked })} /> Enabled in scenario</label>}
  </>
}
