import { getDesign } from './design'
import { assess, buildingRF, type Assessment, type Floor, type Metric, type Summary } from './predict'
import { autoPlace, planChannels, tunePower } from './planner'
import type { VirtualAP } from './types'
import type { Surface } from './heatmapMath'

export type Simulation = {
  kind: 'simulate'; metric: Metric; stack: boolean; failed: string; band: string
}
export type Optimize = {
  kind: 'place' | 'channels' | 'power'; template: VirtualAP; limit: number; dfs: boolean; redundancy: boolean
}
export type Result = { current: Assessment; scenarios: Summary[]; slices: Record<number, Surface> }
export type Job = { floors: Floor[]; target: number } & (Simulation | Optimize)

self.onmessage = ({ data }: MessageEvent<Job>) => {
  const { floors, target } = data
  const survey = floors[target].survey, design = getDesign(survey)
  const active = design.scenarios[design.active]
  if (data.kind !== 'simulate') {
    const rf = buildingRF(floors, target)
    const aps = data.kind === 'place' ? autoPlace(survey, active.aps, data.template, data.limit, rf, data.dfs, data.redundancy)
      : data.kind === 'channels' ? planChannels(survey, active.aps, rf, data.dfs) : tunePower(survey, active.aps, rf)
    self.postMessage(aps)
    return
  }
  const { band, failed, metric, stack } = data
  const included = (a: VirtualAP) => a.enabled && (!band || a.band === band)
  const operating = active.aps.filter(a => included(a) && a.id !== failed)
  // Only the worker copy is modified. Preserve the original scenario for baseline comparison.
  design.scenarios = design.scenarios.map((s, i) => i === design.active ? { ...s, aps: operating } : s)
  const field = (i: number) => {
    const rf = buildingRF(floors, i)
    if (band) rf.foreign = rf.foreign.filter(included)
    return rf
  }
  const rf = field(target)
  const current = assess(survey, operating, rf, metric, 112)
  const slices: Record<number, Surface> = { [target]: current.surface }
  if (stack) for (let i = 0; i < floors.length; i++) {
    if (i === target) continue
    const other = floors[i].survey, d = getDesign(other)
    slices[i] = assess(other, d.scenarios[d.active].aps.filter(included), field(i), metric, 80).surface
  }
  const scenarios = design.scenarios.map((s, i) => {
    const result = i === design.active && !failed ? current : assess(survey, (i === design.active ? active : s).aps.filter(included), rf, metric, 112)
    const { surface, buckets, ...summary } = result
    return summary
  })
  const result: Result = { current, slices, scenarios }
  self.postMessage(result, { transfer: Object.values(slices).flatMap(s => [s.values.buffer, s.uncertain.buffer]) })
}
