import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { legend, raster } from './heatmap'
import { samplesFor, surface } from './heatmapMath'
import type { Survey } from './types'

const Opacity = createContext(0)
const scale = { layer: 'rssi', binary: false, target: null } as const
const key = legend(scale)

export function WalkHeatLayer({ children }: { children: ReactNode }) {
  const [visible, show] = useState(false)
  const [opacity, setOpacity] = useState(70)
  return <>
    <div className="row">
      <label className="walk-active"><input type="checkbox" checked={visible} onChange={e => show(e.target.checked)} /> RSSI heatmap</label>
      {visible && <>
        <label className="row">Opacity · {opacity}% <input aria-label="Walk heatmap opacity" type="range" value={opacity} min={0} max={100} step={5} onChange={e => setOpacity(e.target.valueAsNumber)} /></label>
        <small className="row">Weak <span style={{ background: key.gradient, height: 12, width: 130 }} /> Strong</small>
        <small className="muted">{key.bands} · Strongest BSSID · 4 m interpolation · Stripes: sparse readings</small>
      </>}
    </div>
    <Opacity.Provider value={visible ? opacity : 0}>{children}</Opacity.Provider>
  </>
}

export function WalkHeat({ survey }: { survey: Survey }) {
  const opacity = useContext(Opacity)
  const enabled = opacity > 0
  const layer = useRef<HTMLDivElement>(null)
  const heat = useMemo(() => {
    if (!enabled || !survey.points.length) return null
    const samples = samplesFor(survey.points, 'rssi', {}, survey.thresholds.rssi)
    if (!samples.some(s => s.value !== null)) return null
    return raster(surface(survey, samples, 4, 'rssi'), scale)
  }, [enabled, survey])
  useLayoutEffect(() => {
    if (!heat || !layer.current) return
    heat.style.width = heat.style.height = '100%'
    layer.current.replaceChildren(heat)
    return () => heat.remove()
  }, [heat])
  return heat && <div ref={layer} aria-hidden style={{ position: 'absolute', inset: 0, pointerEvents: 'none', mixBlendMode: 'multiply', opacity: opacity / 100 }} />
}
