import { getDesign } from './design'
import { loadPlan } from './heatmap'
import type { Floor, Picture } from './enterpriseReport'

export async function readLogo(file: File): Promise<Picture> {
  if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 5 * 1024 * 1024) throw new Error('Invalid logo')
  const image = await createImageBitmap(file)
  try {
    const scale = Math.min(1, 800 / image.width, 320 / image.height)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.width * scale))
    canvas.height = Math.max(1, Math.round(image.height * scale))
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
    return { src: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height }
  } finally {
    image.close()
  }
}

/** One drawing for preview, print and Word. Keep coordinates in metres until the final canvas transform. */
export async function installationDrawing({ survey, aps, selected }: Floor): Promise<Picture> {
  const image = survey.floorplan_jpeg_b64 ? await loadPlan(survey.floorplan_jpeg_b64) : null
  const scale = Math.min(1760 / survey.width, 1420 / survey.height)
  const width = survey.width * scale, height = survey.height * scale
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1200, Math.ceil(width) + 160)
  canvas.height = Math.max(860, Math.ceil(height) + 190)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  const left = (canvas.width - width) / 2, top = (canvas.height - height) / 2
  ctx.translate(left, top)
  if (image) {
    ctx.globalAlpha = .74
    ctx.drawImage(image, 0, 0, width, height)
    ctx.globalAlpha = 1
  }
  ctx.strokeStyle = '#455d71'
  ctx.lineWidth = 3
  ctx.strokeRect(0, 0, width, height)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = '600 27px Arial, sans-serif'
  ctx.fillStyle = '#17354d'
  ctx.fillText(`${survey.width} m  /  X →`, width / 2, -42)
  ctx.save()
  ctx.translate(-44, height / 2)
  ctx.rotate(-Math.PI / 2)
  ctx.fillText(`← Z  /  ${survey.height} m`, 0, 0)
  ctx.restore()
  // Scale bar independent of browser zoom or print size.
  const step = 10 ** Math.floor(Math.log10(300 / scale))
  const metres = [5, 2, 1].find(k => k * step * scale <= 300)! * step
  const bar = metres * scale
  ctx.fillRect(width / 2 - bar / 2, height + 30, bar, 6)
  for (const end of [-1, 1]) ctx.fillRect(width / 2 + end * bar / 2 - 2, height + 22, 4, 22)
  ctx.fillText(`${Number(metres.toPrecision(3))} m`, width / 2, height + 64)
  ctx.lineJoin = 'round'
  for (const zone of getDesign(survey).areas) {
    if (selected && !zone.exclude && zone !== selected) continue
    ctx.beginPath()
    for (const { x, z } of zone.polygon) ctx.lineTo(x * scale, z * scale)
    ctx.closePath()
    ctx.setLineDash(zone.exclude ? [13, 8] : [])
    ctx.strokeStyle = zone.exclude ? '#aa3223' : '#147da1'
    ctx.fillStyle = zone.exclude ? '#b7251820' : selected ? '#28b4d338' : '#28b4d30d'
    ctx.fill()
    ctx.stroke()
  }
  ctx.setLineDash([])
  for (const [segments, color] of [[survey.walls, '#17354d'], [survey.windows, '#007ac7'], [survey.doors, '#007a53']] as const) {
    ctx.strokeStyle = color
    ctx.lineWidth = 6
    ctx.beginPath()
    for (const edge of segments) {
      ctx.moveTo(edge.x1 * scale, edge.z1 * scale)
      ctx.lineTo(edge.x2 * scale, edge.z2 * scale)
    }
    ctx.stroke()
  }
  // Put nearby or co-located AP numbers in distinct slots with leaders to the true mount.
  const pitch = aps.length > 160 ? 40 : 58
  const columns = Math.floor(canvas.width / pitch), rows = Math.floor(canvas.height / pitch)
  const slots = new Uint8Array(columns * rows)
  const labels = aps.map(ap => {
    const x = ap.x * scale, y = ap.z * scale
    const column = Math.floor((x + left) / pitch), row = Math.floor((y + top) / pitch)
    const mount = row * columns + column
    let nearest = mount
    if (slots[mount]) {
      let distance = Infinity
      for (let slot = 0; slot < slots.length; slot++) {
        if (slots[slot]) continue
        const d = (slot % columns - column) ** 2 + (Math.floor(slot / columns) - row) ** 2
        if (d < distance) { distance = d; nearest = slot }
      }
    }
    slots[nearest] = 1
    const u = (nearest % columns + .5) * pitch - left
    const v = (Math.floor(nearest / columns) + .5) * pitch - top
    return { x, y, u, v }
  })
  // Center each isolated label on its mount, without moving it into a neighboring label.
  for (const label of labels) {
    if (!labels.some(other => other !== label && (other.u - label.x) ** 2 + (other.v - label.y) ** 2 < pitch ** 2)) {
      label.u = label.x
      label.v = label.y
    }
  }
  for (const { x, y, u, v } of labels) {
    ctx.strokeStyle = '#112f42'
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(u, v)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(x, y, 7, 0, 2 * Math.PI)
    ctx.fillStyle = '#ffbb37'
    ctx.fill()
    ctx.stroke()
  }
  labels.forEach(({ u, v }, index) => {
    ctx.save()
    ctx.translate(u, v)
    const ap = aps[index], radius = pitch * .43
    ctx.beginPath()
    ctx.arc(0, 0, radius, 0, 2 * Math.PI)
    ctx.fillStyle = '#103d65'
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 3
    ctx.fill()
    ctx.stroke()
    ctx.font = `bold ${Math.round(pitch * (index < 99 ? .44 : .34))}px Arial, sans-serif`
    ctx.fillStyle = '#fff'
    ctx.fillText(String(index + 1), 0, 1)
    if (ap.beamwidth < 360) {
      ctx.rotate(ap.azimuth * Math.PI / 180)
      ctx.beginPath()
      ctx.moveTo(radius - 3, -10)
      ctx.lineTo(radius + 14, 0)
      ctx.lineTo(radius - 3, 10)
      ctx.closePath()
      ctx.fillStyle = '#ffbb37'
      ctx.strokeStyle = '#17354d'
      ctx.fill()
      ctx.stroke()
    }
    ctx.restore()
  })
  return { src: canvas.toDataURL('image/jpeg', .94), width: canvas.width, height: canvas.height }
}
