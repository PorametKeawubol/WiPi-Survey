import type { SurveyInfo } from './types'

type Choice = Pick<SurveyInfo, 'project' | 'site' | 'building' | 'floor' | 'id' | 'updated_at' | 'width' | 'height' | 'name'>
type Transform = { x: number; z: number; rotation: number }
export type Alignment = { revision: number; floors: (Transform & { floor: string })[] }
export type Level = Transform & { survey: Choice; choices: Choice[]; visible: boolean }

export function alignmentUrl(source: Pick<SurveyInfo, 'id' | 'revision'>) {
  return `/api/alignment?sid=${encodeURIComponent(source.id)}&revision=${source.revision}`
}

export function layoutOf(rows: Level[]): Alignment['floors'] {
  return rows.map(({ survey, x, z, rotation }) => ({ floor: survey.floor, x, z, rotation }))
}

function elevation(label: string) {
  if (/^(g|ground( floor)?|lobby)$/i.test(label)) return 0
  const match = /^(b|basement\s*)?\s*(-?\d+)/i.exec(label)
  if (match) return Number(match[2]) * (match[1] ? -1 : 1)
  const digits = /\d+/.exec(label)
  return digits ? Number(digits[0]) : 0
}

export function levels(current: Choice, surveys: Choice[], layout: Alignment['floors'] = []): Level[] {
  const floors = new Map<string, Choice[]>()
  for (const s of surveys) {
    if (s.project !== current.project || s.site !== current.site || s.building !== current.building) continue
    const choices = floors.get(s.floor)
    if (choices) choices.push(s)
    else floors.set(s.floor, [s])
  }
  const saved = new Map(layout.map((row, index) => [row.floor, { ...row, index }]))
  const rank = (floor: string) => saved.get(floor)?.index ?? layout.length
  const ordered = [...floors].sort(([a], [b]) => rank(a) - rank(b) || elevation(b) - elevation(a) || b.localeCompare(a, undefined, { numeric: true }))
  return ordered.map(([floor, choices]) => {
    choices.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    const survey = floor === current.floor ? current : choices[0]
    const { x = 0, z = 0, rotation = 0 } = saved.get(floor) ?? {}
    return { survey, choices, visible: true, x, z, rotation }
  })
}

export type Footprint = { left: number; top: number; width: number; height: number }

export function placement({ x, z, rotation }: Level, box: Footprint) {
  return { width: box.width, height: box.height, x: x - box.left, z: z - box.top, rotation }
}

export function footprint(rows: Level[]): Footprint {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const row of rows) if (row.visible) {
    const angle = row.rotation * Math.PI / 180
    const c = Math.cos(angle), s = Math.sin(angle)
    const { width, height } = row.survey
    for (const x of [0, width]) for (const z of [0, height]) {
      const u = row.x + c * x - s * z, v = row.z + s * x + c * z
      left = Math.min(left, u); top = Math.min(top, v)
      right = Math.max(right, u); bottom = Math.max(bottom, v)
    }
  }
  return { left, top, width: right - left, height: bottom - top }
}
