import { tracePlan } from './tracePlan'
import { additions } from './wallEditor'
import type { Segment } from './types'

type Job = { pixels: ImageData; width: number; height: number; sensitivity: number; existing: Segment[] }
self.onmessage = ({ data }: MessageEvent<Job>) => {
  const { pixels, width, height, sensitivity, existing } = data
  const sx = width / pixels.width, sz = height / pixels.height
  const lines = tracePlan(pixels.data, pixels.width, pixels.height, sensitivity)
  const scaled = lines.map(s => ({ x1: s.x1 * sx, x2: s.x2 * sx, z1: s.z1 * sz, z2: s.z2 * sz }))
  self.postMessage(additions(scaled, existing, Math.max(sx, sz) * 3))
}
