import type { Material, Segment } from './types'

// Starting estimates, not measured material properties. Untagged legacy lines are opaque.
export const materials = {
  partition: { name: 'Light partition', db: 3 },
  glass: { name: 'Glass', db: 2 },
  brick: { name: 'Brick', db: 8 },
  concrete: { name: 'Concrete', db: 15 },
  block: { name: 'Block interpolation', db: Infinity },
} satisfies Record<Material, { name: string; db: number }>

export function wallLoss(w: Segment): number {
  return !w.material || w.material === 'block' ? Infinity : w.loss_db ?? materials[w.material].db
}
