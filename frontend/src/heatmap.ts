import { grade, isDiscrete, lowerIsBetter, samplesFor, surface, usesWallLoss, type Layer, type Sample, type Surface } from './heatmapMath'
import type { Segment, Survey } from './types'
import { placement, type Footprint, type Level } from './buildingModel'
import type { APEstimate } from './apPosition'

export const layers = {
  rssi: { label: 'Signal strength', unit: 'dBm', min: -90, max: -35, note: 'Strongest matching BSSID at each point. A missing scan or no match is unknown, not a dead zone.' },
  secondary: { label: 'Secondary coverage', unit: 'dBm', min: -90, max: -35, note: 'Strongest signal from a second estimated AP group. One group alone cannot establish backup coverage.' },
  coverage: { label: 'AP coverage', unit: 'APs', min: 0, max: 5, note: 'Estimated AP groups meeting the survey RSSI target. Grouping cannot confirm physical device counts.' },
  overlap: { label: 'Channel overlap', unit: 'APs', min: 0, max: 6, note: 'Estimated other AP groups sharing spectrum with the strongest match, including other SSIDs above cutoff. Ambiguous channel widths are unknown.' },
  utilization: { label: 'Channel utilization', unit: '%', min: 0, max: 100, note: 'QBSS load reported by the strongest matching AP, when advertised.' },
  snr: { label: 'Signal-to-noise ratio', unit: 'dB', min: 0, max: 45, note: 'Monitor SNR of the strongest match. Missing noise measurements are not estimated.' },
  phy: { label: 'Data rate · PHY estimate', unit: 'Mbps', min: 0, max: 1200, note: 'Estimated maximum PHY rate of the strongest AP, not a negotiated rate or measured throughput.' },
  throughput: { label: 'Throughput', unit: 'Mbps', min: 0, max: 250, note: 'Measured throughput to the test peer.' },
  latency: { label: 'Latency', unit: 'ms', min: 0, max: 150, note: 'Measured round-trip time to the test peer.' },
  loss: { label: 'Packet loss', unit: '%', min: 0, max: 100, note: 'Measured packet loss to the test peer.' },
  dead: { label: 'Dead zones', unit: 'dBm', min: -90, max: -35, note: 'Areas below the RSSI target. No matching signal is unknown, not proof of an outage.' },
} satisfies Record<Layer, { label: string; unit: string; min: number; max: number; note: string }>

export type Scale = { layer: Layer; target: number | null; binary: boolean; smooth?: boolean }
export const initialView = { spatial: false, yaw: 0.56, pitch: 0.72, zoom: 1, panX: 0, panY: 0 }
export type View = typeof initialView
export type Scene = {
  survey: Survey; samples: Sample[]; scale: Scale; view: View; grid: boolean; points: boolean
  image: HTMLImageElement | null; heat: HTMLCanvasElement | null; radius: number; selected?: string
  opacity?: number; estimates?: APEstimate[]
}

const stops = [[252, 38, 43], [255, 110, 51], [255, 191, 48], [242, 252, 51], [166, 250, 46], [61, 240, 61], [15, 191, 48]]
const cutoffs = [-80, -75, -70, -67, -60, -50]
const bands = stops.map(rgb => ({ rgb, css: `rgb(${rgb.join(',')})` }))
const palette = Array.from({ length: 257 }, (_, i) => {
  const j = Math.min(stops.length - 2, Math.floor(i * 6 / 256)), t = i * 6 / 256 - j
  const rgb = stops[j].map((c, k) => Math.round(c + t * (stops[j + 1][k] - c)))
  return { rgb, css: `rgb(${rgb.join(',')})` }
})

function useBands(scale: Scale) {
  return !scale.binary && !scale.smooth && (scale.layer === 'rssi' || scale.layer === 'secondary')
}

export function signalBand(value: number) {
  let index = 0
  while (index < cutoffs.length && value >= cutoffs[index]) index++
  return index
}

function level(value: number, { layer, target, binary }: Scale): number {
  if (binary) return grade(layer, value, target) ? 256 : 0
  const { min, max } = layers[layer]
  const fraction = Math.max(0, Math.min(1, (value - min) / (max - min)))
  return Math.round(256 * (lowerIsBetter(layer) ? 1 - fraction : fraction))
}

export function wallMethod(layer: Layer): string {
  return usesWallLoss(layer) ? 'Wall losses reduce estimated RSSI; unmarked and blocking walls stop interpolation.' : 'Walls block interpolation.'
}

export function legend(scale: Scale) {
  const { min, max, unit } = layers[scale.layer]
  const reverse = lowerIsBetter(scale.layer)
  const stepped = useBands(scale)
  const colors = scale.binary ? [bands[0].css, bands[6].css] : bands.map(b => b.css)
  const steps = stepped || scale.binary
  const gradient = colors.map((color, i) => steps ? `${color} ${100 * i / colors.length}% ${100 * (i + 1) / colors.length}%` : color)
  return {
    left: scale.binary ? 'Fail' : stepped ? '<−80 dBm' : `${reverse ? '≥' + max : '≤' + min} ${unit}`,
    right: scale.binary ? 'Pass' : stepped ? '≥−50 dBm' : `${reverse ? '≤' + min : '≥' + max} ${unit}`,
    target: scale.target === null ? 'No target' : `Pass ${reverse ? '≤' : '≥'} ${scale.target} ${unit}`,
    colors, steps, gradient: `linear-gradient(90deg,${gradient.join(',')})`,
    bands: stepped ? `Bands: ${cutoffs.join(' / ')} dBm` : '',
  }
}

export async function loadPlan(jpeg: string): Promise<HTMLImageElement> {
  const img = new Image()
  img.src = 'data:image/jpeg;base64,' + jpeg
  await img.decode()
  return img
}

/** A small world-space texture reused through pan, zoom and rotation. */
export function raster(field: Surface, scale: Scale): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = field.width
  canvas.height = field.height
  const ctx = canvas.getContext('2d')!
  const pixels = ctx.createImageData(field.width, field.height)
  const stepped = useBands(scale)
  for (let i = 0; i < field.values.length; i++) {
    const value = field.values[i]
    if (!Number.isFinite(value)) continue
    const index = stepped ? signalBand(value) : level(value, scale)
    const { rgb } = stepped ? bands[index] : palette[index]
    const col = i % field.width
    const left = field.values[i - 1], top = field.values[i - field.width]
    const edge = stepped && ((col > 0 && Number.isFinite(left) && signalBand(left) !== index)
      || (Number.isFinite(top) && signalBand(top) !== index))
    const tint = edge ? 0.76 : 1
    for (let k = 0; k < 3; k++) pixels.data[i * 4 + k] = rgb[k] * tint
    const stripe = (col + Math.floor(i / field.width)) % 7 === 0
    pixels.data[i * 4 + 3] = field.uncertain[i] ? (stripe ? 128 : 205) : 255
  }
  ctx.putImageData(pixels, 0, 0)
  return canvas
}

const walls = { walls: '#1b344e', windows: '#007ac7', doors: '#007a53' }
export type Hit = { x: number; y: number; id: string }

/** Orthographic ground transform keeps images, annotations and measurements co-registered. */
export function paint(ctx: CanvasRenderingContext2D, width: number, height: number, scene: Scene,
  building?: ReturnType<typeof placement>): Hit[] {
  const { survey, view, samples, scale } = scene
  const w = survey.width, h = survey.height
  const yaw = view.spatial ? view.yaw : 0
  const cameraX = Math.cos(yaw), cameraZ = Math.sin(yaw)
  const angle = yaw + (building?.rotation ?? 0) * Math.PI / 180
  const cos = Math.cos(angle), sin = Math.sin(angle)
  const tilt = view.spatial ? Math.sin(view.pitch) : 1
  const rise = view.spatial ? Math.cos(view.pitch) * Math.min(width, height) * 0.24 * view.zoom : 0
  const spanX = building?.width ?? w, spanZ = building?.height ?? h
  const units = Math.min((width - 56) / (Math.abs(cameraX) * spanX + Math.abs(cameraZ) * spanZ),
    (height - 56 - rise / view.zoom) / ((Math.abs(cameraZ) * spanX + Math.abs(cameraX) * spanZ) * tilt)) * view.zoom
  const cx = spanX / 2 - (building?.x ?? 0), cz = spanZ / 2 - (building?.z ?? 0)
  const ox = width * (0.5 + view.panX) - units * (cx * cameraX - cz * cameraZ)
  const oy = height * (0.5 + view.panY) + rise / 2 - units * (cx * cameraZ + cz * cameraX) * tilt
  const sx = (x: number, z: number) => ox + units * (x * cos - z * sin)
  const sy = (x: number, z: number) => oy + units * tilt * (x * sin + z * cos)
  ctx.save()
  ctx.beginPath(); ctx.rect(0, 0, width, height); ctx.clip()
  if (!building) { ctx.fillStyle = '#edf3f7'; ctx.fillRect(0, 0, width, height) }
  ctx.save()
  ctx.transform(units * cos, units * sin * tilt, -units * sin, units * cos * tilt, ox, oy)
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h)
  if (scene.image) ctx.drawImage(scene.image, 0, 0, w, h)
  if (scene.heat) {
    ctx.save()
    ctx.imageSmoothingEnabled = !isDiscrete(scale.layer)
    ctx.globalAlpha = scene.opacity ?? 0.7
    ctx.globalCompositeOperation = 'multiply'
    ctx.drawImage(scene.heat, 0, 0, w, h)
    ctx.restore()
  }
  ctx.strokeStyle = '#889aad'; ctx.lineWidth = 1 / units; ctx.strokeRect(0, 0, w, h)
  const gridStep = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(step => step * units >= 44) ?? 2000
  if (scene.grid) {
    ctx.strokeStyle = '#334e6a40'; ctx.beginPath()
    for (let x = gridStep; x < w; x += gridStep) { ctx.moveTo(x, 0); ctx.lineTo(x, h) }
    for (let z = gridStep; z < h; z += gridStep) { ctx.moveTo(0, z); ctx.lineTo(w, z) }
    ctx.stroke()
  }
  ctx.restore()
  if (scene.grid && !view.spatial) {
    ctx.font = '12px sans-serif'; ctx.fillStyle = '#31495f'; ctx.textAlign = 'center'
    for (let x = 0; x <= w; x += gridStep) ctx.fillText(`${+x.toFixed(1)}m`, sx(x, 0), oy - 9)
    ctx.textAlign = 'right'
    for (let z = 0; z <= h; z += gridStep) ctx.fillText(`${+z.toFixed(1)}`, ox - 7, sy(0, z) + 4)
  }
  ctx.lineCap = 'round'
  function segment({ x1, z1, x2, z2 }: Segment, kind: keyof typeof walls) {
    const ax = sx(x1, z1), ay = sy(x1, z1), bx = sx(x2, z2), by = sy(x2, z2)
    const top = rise * (kind === 'doors' ? 0.48 : 0.58)
    ctx.strokeStyle = walls[kind]; ctx.fillStyle = walls[kind] + '38'
    if (top) {
      ctx.lineWidth = 1
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax, ay - top); ctx.lineTo(bx, by - top)
      ctx.lineTo(bx, by); ctx.closePath(); ctx.fill(); ctx.stroke()
    }
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by)
    ctx.lineWidth = 3
    if (kind !== 'walls') {
      ctx.strokeStyle = 'white'; ctx.lineWidth = 5; ctx.stroke()
      ctx.strokeStyle = walls[kind]; ctx.lineWidth = 3
    }
    if (kind === 'doors') ctx.setLineDash([5, 4])
    ctx.stroke()
  }
  for (const wall of survey.walls) segment(wall, 'walls')
  for (const window of survey.windows) segment(window, 'windows')
  for (const door of survey.doors) segment(door, 'doors')
  ctx.setLineDash([])
  const hits: Hit[] = []
  let selected: { x: number; y: number; label: string } | undefined
  for (let i = 0; i < samples.length; i++) {
    const { point, value } = samples[i]
    const active = point.id === scene.selected
    if (!scene.points && !active) continue
    const x = sx(point.x, point.z), y0 = sy(point.x, point.z)
    const amount = value === null ? 0 : level(value, scale)
    const y = value === null ? y0 : y0 - rise * (0.08 + 0.92 * amount / 256)
    const color = value === null ? '#fff' : useBands(scale) ? bands[signalBand(value)].css : palette[amount].css
    if (rise && value !== null) {
      ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y)
      ctx.lineWidth = 6; ctx.strokeStyle = '#ffffffb0'; ctx.stroke()
      ctx.lineWidth = 4; ctx.strokeStyle = color; ctx.stroke()
    }
    if (active) {
      const reading = value === null ? 'Unknown' : `${value} ${layers[scale.layer].unit}`
      selected = { x, y, label: `P${i + 1} · ${reading}` }
    }
    ctx.beginPath()
    if (grade(scale.layer, value, scale.target) === false) {
      ctx.moveTo(x - 7, y); ctx.lineTo(x, y - 7); ctx.lineTo(x + 7, y); ctx.lineTo(x, y + 7); ctx.closePath()
    } else ctx.arc(x, y, 5, 0, Math.PI * 2)
    ctx.fillStyle = color; ctx.fill(); ctx.strokeStyle = '#132e46'; ctx.lineWidth = 2.8; ctx.stroke()
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.1; ctx.stroke()
    if (value === null) {
      ctx.beginPath(); ctx.moveTo(x - 2, y - 2); ctx.lineTo(x + 2, y + 2); ctx.moveTo(x + 2, y - 2); ctx.lineTo(x - 2, y + 2)
      ctx.strokeStyle = '#243d56'; ctx.lineWidth = 1.7; ctx.stroke()
    }
    hits.push({ x, y, id: point.id })
  }
  if (scene.estimates?.length) {
    const occupied: { x: number; y: number }[] = []
    for (const estimate of scene.estimates) {
      const { ap } = estimate
      const x = sx(estimate.x, estimate.z), y = sy(estimate.x, estimate.z)
      if (x < 0 || y < 0 || x > width || y > height || occupied.some(p => Math.abs(x - p.x) < 98 && Math.abs(y - p.y) < 40)) continue
      occupied.push({ x, y })
      ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.fillStyle = '#452080'
      ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
      ctx.fillStyle = '#fff'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center'
      ctx.fillText(String(ap.channel || '?'), x, y + 3, 15)
      const center = Math.max(49, Math.min(width - 49, x)), top = y > 32 ? y - 31 : y + 11
      ctx.fillStyle = '#281748'; ctx.fillRect(center - 47, top, 94, 17)
      ctx.fillStyle = '#fff'; ctx.font = '11px sans-serif'
      ctx.fillText(`≈ ${estimate.vendor}`, center, top + 12, 88)
    }
  }
  if (selected && selected.x >= 0 && selected.y >= 0 && selected.x <= width && selected.y <= height) {
    const { x, y, label } = selected
    ctx.strokeStyle = '#112941'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(x, y, 11, 0, Math.PI * 2); ctx.stroke()
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.stroke()
    ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'left'
    const box = Math.min(width - 8, ctx.measureText(label).width + 16)
    const left = Math.max(4, Math.min(width - 4 - box, x - box / 2)), top = y >= 46 ? y - 44 : y + 17
    ctx.fillStyle = '#112941'; ctx.fillRect(left, top, box, 26)
    ctx.fillStyle = '#fff'; ctx.fillText(label, left + 8, top + 18, box - 16)
  }
  ctx.restore()
  return hits
}

export function drawExport(canvas: HTMLCanvasElement, scene: Scene, caption: string, viewport = { width: 1080, height: 600 }): void {
  const { survey, scale } = scene
  const width = 1500, factor = width / viewport.width, height = Math.round(viewport.height * factor)
  canvas.width = width; canvas.height = height + 240
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, canvas.height)
  ctx.fillStyle = '#132e46'; ctx.font = 'bold 32px sans-serif'
  ctx.fillText(`${survey.name}  /  ${layers[scale.layer].label}`, 26, 39, width - 52)
  ctx.font = '22px sans-serif'
  ctx.fillText(`${survey.width} × ${survey.height} m  ·  ${caption}`, 26, 75, width - 52)
  ctx.save(); ctx.translate(0, 94); ctx.scale(factor, factor)
  paint(ctx, viewport.width, viewport.height, scene)
  ctx.restore()
  drawMapLegend(ctx, scene, height + 140)
}

function drawMapLegend(ctx: CanvasRenderingContext2D, scene: Scene, y: number, building = false) {
  const { scale } = scene
  const width = ctx.canvas.width
  const { left, right, target, colors, steps, bands: labels } = legend(scale)
  ctx.font = 'bold 22px sans-serif'
  ctx.fillText(left, 26, y, 139)
  const gradient = ctx.createLinearGradient(180, 0, 460, 0)
  colors.forEach((color, i) => {
    if (steps) {
      gradient.addColorStop(i / colors.length, color)
      gradient.addColorStop((i + 1) / colors.length, color)
    } else gradient.addColorStop(i / (colors.length - 1), color)
  })
  ctx.fillStyle = gradient; ctx.fillRect(180, y - 21, 280, 23)
  ctx.fillStyle = '#132e46'; ctx.fillText(right, 480, y, 150)
  ctx.fillText(building ? 'Targets by floor' : target, 685, y, 300)
  ctx.font = '22px sans-serif'
  ctx.fillText(`${scale.target === null ? '' : 'Diamond: fail   ·   '}Cross / clear: unknown`, 1000, y, 475)
  const method = scene.radius ? `Estimates within ${scene.radius} m · Stripes: sparse support · ${wallMethod(scale.layer)}` : 'Measurements only · No interpolation'
  ctx.fillText(labels ? `${labels} · ${method}` : method, 26, y + 42, width - 52)
  ctx.fillText(`Navy: wall  /  Blue: window  /  Dashed: door${scene.view.spatial ? '  ·  Taller stems: stronger RSSI  ·  Heights schematic' : ''}`, 26, y + 76, width - 52)
}

export function reportScene(survey: Survey, image: HTMLImageElement | null): Scene {
  const scale: Scale = { layer: 'rssi', target: survey.thresholds.rssi, binary: false }
  const samples = samplesFor(survey.points, scale.layer, {}, survey.thresholds.rssi)
  const radius = 4
  const heat = samples.some(s => s.value !== null) ? raster(surface(survey, samples, radius, scale.layer), scale) : null
  return { survey, scale, image, samples, view: initialView, heat, radius, grid: true, points: true }
}

export function drawBuildingPage(canvas: HTMLCanvasElement, scenes: Scene[], view: View, scope: string,
  box: Footprint, page: string, rows: Level[]) {
  const step = 380
  canvas.width = 1500
  canvas.height = 300 + step * scenes.length
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#132e46'
  ctx.font = 'bold 32px sans-serif'
  ctx.fillText(`${scenes[0].survey.building}  /  Building 3D  ·  ${page}`, 26, 39, 1448)
  ctx.font = '22px sans-serif'
  ctx.fillText(`${scope}  ·  Primary RSSI per floor  ·  Shared building coordinates  ·  No inter-floor propagation`, 26, 75, 1448)
  ctx.fillStyle = '#edf3f7'
  ctx.fillRect(0, 94, canvas.width, canvas.height - 240)
  // Paint bottom first so the upper floor stays in front where silhouettes overlap.
  for (let i = scenes.length - 1; i >= 0; i--) {
    const scene = scenes[i]
    const { survey, samples } = scene
    const y = 94 + i * step
    ctx.save()
    ctx.translate(365, y)
    paint(ctx, 1110, step + 60, { ...scene, grid: false, view }, placement(rows[i], box))
    ctx.restore()
    const known = samples.filter(s => s.value !== null)
    const passed = known.filter(s => grade('rssi', s.value, survey.thresholds.rssi)).length
    ctx.fillStyle = '#0069a9'
    ctx.fillRect(26, y + 111, 45, 5)
    ctx.fillStyle = '#132e46'
    ctx.font = 'bold 30px sans-serif'
    ctx.fillText(survey.floor, 26, y + 156, 325)
    ctx.font = '23px sans-serif'
    ctx.fillText(`${survey.name} · r${survey.revision}`, 26, y + 195, 325)
    ctx.fillText(`${known.length} / ${samples.length} points with RSSI`, 26, y + 235, 325)
    ctx.fillText(known.length ? `${passed} / ${known.length} ≥ ${survey.thresholds.rssi} dBm` : 'No readings', 26, y + 272, 325)
    const { x, z, rotation } = rows[i]
    ctx.fillText(`X ${x} m · Z ${z} m · ${rotation}°`, 26, y + 309, 325)
  }
  drawMapLegend(ctx, { ...scenes[0], view }, canvas.height - 100, true)
}
