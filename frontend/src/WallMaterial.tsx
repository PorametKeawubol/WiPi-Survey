import { useState } from 'react'
import { materials } from './materials'
import type { Material, Segment } from './types'

export type WallSpec = Pick<Segment, 'material' | 'loss_db'>
export const defaultWall: WallSpec = { material: 'partition', loss_db: materials.partition.db }

export function WallMaterial({ value, change }: { value: WallSpec; change: (next: WallSpec) => void }) {
  const material = value.material ?? 'block'
  return <>
    <label className="field">Wall material
      <select value={material} onChange={event => {
        const next = event.target.value as Material
        change({ material: next, loss_db: next === 'block' ? null : materials[next].db })
      }}>
        {Object.entries(materials).map(([id, info]) => <option key={id} value={id}>{info.name}</option>)}
      </select>
    </label>
    {material !== 'block' && <label className="field">Estimated loss (dB)
      <input key={material} type="number" min={0} max={60} step="any" required
        defaultValue={value.loss_db ?? materials[material].db}
        onChange={e => change({ material, loss_db: e.target.validity.valid ? e.target.valueAsNumber : NaN })} />
    </label>}
  </>
}

export function EditMaterial({ wall, apply }: { wall: Segment; apply: (line: Segment) => void }) {
  const [spec, setSpec] = useState<WallSpec>({ material: wall.material, loss_db: wall.loss_db })
  return <>
    <WallMaterial value={spec} change={setSpec} />
    <button disabled={Number.isNaN(spec.loss_db)} onClick={() => apply({ ...wall, ...spec })}>Apply material</button>
  </>
}
