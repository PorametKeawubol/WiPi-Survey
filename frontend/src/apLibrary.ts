import type { VirtualAP } from './types'

export type Band = VirtualAP['band']
type Radio = { gain: number; maxWidth: number; maxPower?: number; beam?: number }
export type Model = { name: string; source: string; uplink: number; radios: Record<'5' | '2.4', Radio> & { '6'?: Radio } }
const ui = 'https://techspecs.ui.com/unifi/wifi/'
const omada = 'https://www.omadanetworks.com/us/business-networking/omada-wifi-ceiling-mount/'

// Peak gain by band, conducted TX ceiling when published, and wired uplink in Mbps.
// Planning widths are a subset (no non-contiguous or 240 MHz channel plans).
export const library: Model[] = [
  { name: 'UniFi U6 Pro', source: ui + 'u6-pro', uplink: 1000, radios: {
    '2.4': { gain: 4, maxPower: 22, maxWidth: 40 }, '5': { gain: 6, maxPower: 26, maxWidth: 160 } } },
  { name: 'UniFi U6 LR', source: ui + 'u6-lr', uplink: 1000, radios: {
    '2.4': { gain: 4, maxPower: 26, maxWidth: 40 }, '5': { gain: 5.5, maxPower: 26, maxWidth: 160 } } },
  { name: 'UniFi U6 Mesh', source: ui + 'u6-mesh', uplink: 1000, radios: {
    '2.4': { gain: 3, maxPower: 22, maxWidth: 40 }, '5': { gain: 5, maxPower: 26, maxWidth: 160 } } },
  { name: 'UniFi U7 Pro', source: ui + 'u7-pro', uplink: 2500, radios: {
    '2.4': { gain: 4, maxPower: 23, maxWidth: 40 }, '5': { gain: 6, maxPower: 26, maxWidth: 160 },
    '6': { gain: 5.8, maxPower: 23, maxWidth: 320 } } },
  { name: 'UniFi U7 Outdoor', source: ui + 'u7-outdoor', uplink: 2500, radios: {
    '2.4': { gain: 8, maxPower: 23, maxWidth: 40, beam: 90 }, '5': { gain: 12.5, maxPower: 26, maxWidth: 160, beam: 45 } } },
  { name: 'Omada EAP610 V3', source: omada + 'eap610/', uplink: 1000, radios: {
    '2.4': { gain: 4, maxWidth: 40 }, '5': { gain: 5, maxWidth: 80 } } },
  { name: 'Omada EAP660 HD V2.20', source: omada + 'eap660-hd/', uplink: 2500, radios: {
    '2.4': { gain: 6, maxWidth: 40 }, '5': { gain: 6.5, maxWidth: 80 } } },
  { name: 'Omada EAP773 V2', source: omada + 'eap773/', uplink: 10000, radios: {
    '2.4': { gain: 4, maxWidth: 40 }, '5': { gain: 5, maxWidth: 160 }, '6': { gain: 5, maxWidth: 320 } } },
]

// Select the lowest 20 MHz primary in each bonded block (HT40+ on 2.4 GHz).
export function channels(band: Band, width: number, dfs = true) {
  if (band === '2.4') return width === 20 ? [1, 6, 11] : [1, 9]
  const blocks = band === '6' ? [[1, 233]] : [[36, dfs ? 64 : 48], [100, dfs ? 144 : 0], [149, 165]]
  const choices: number[] = []
  for (const [start, end] of blocks) {
    for (let ch = start; ch + width / 5 - 4 <= end; ch += width / 5) choices.push(ch)
  }
  return choices
}

export function primaries(band: Band, width: number) {
  if (band === '2.4') return Array.from({ length: width === 20 ? 13 : 9 }, (_, i) => i + 1)
  return channels(band, width).flatMap(low => Array.from({ length: width / 20 }, (_, i) => low + i * 4))
}

export function configure(ap: VirtualAP, model: Model, band: Band): VirtualAP {
  if (!model.radios[band]) band = '5'
  const radio = model.radios[band]!
  const width = Math.min(ap.width, radio.maxWidth)
  const options = channels(band, width)
  return { ...ap, model: model.name, band, width, channel: options.includes(ap.channel) ? ap.channel : options[0],
    power: Math.min(ap.power, radio.maxPower ?? ap.power), gain: radio.gain, beamwidth: radio.beam ?? 360 }
}
