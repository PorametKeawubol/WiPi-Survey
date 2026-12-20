import { getDesign, zoneAt } from './design'
import { grade, lowerIsBetter, readings, testSource } from './heatmapMath'
import { criteria } from './report'
import type { Point, Survey, Thresholds, VirtualAP, Zone } from './types'

type Metric = keyof Thresholds
type Counts = { passed: number; failed: number; unknown: number }
type Result = Counts & { mean: number | null; worst?: { point: Point; value: number; number: number } }
type Room = { zone?: Zone; limits: Thresholds; count: number; metrics: Record<Metric, Result> }
type Action = { priority: 1 | 2 | 3; key: Metric | 'survey' | 'missing'; room: Room }
const counts = (): Counts => ({ passed: 0, failed: 0, unknown: 0 })

function newRoom(limits: Thresholds, zone?: Zone): Room {
  const metrics = {} as Room['metrics']
  for (const { key } of criteria) metrics[key] = { ...counts(), mean: null }
  return { limits, zone, count: 0, metrics }
}

/** Each point belongs to at most one room. Preserve its original number for field follow-up. */
export function analyzeFloor(survey: Survey, areaIndex?: number): Floor {
  const design = getDesign(survey)
  const selected = areaIndex === undefined ? undefined : design.areas[areaIndex]
  const scenario = design.scenarios[design.active]
  const aps = scenario.aps.filter(ap => ap.enabled && (!selected || zoneAt(design, ap.x, ap.z) === selected))
  const zones = new Map<Zone, Room>()
  for (const zone of design.areas) {
    if (!zone.exclude && (!selected || zone === selected)) zones.set(zone, newRoom(zone.thresholds, zone))
  }
  const outside = newRoom(survey.thresholds)
  const ownership = new Map(Object.entries(design.ownership).map(([key, value]) => [key.toLowerCase(), value]))
  const ownedOnly = Object.values(design.ownership).includes('mine')
  const paths = new Set<string>()
  let excluded = 0
  survey.points.forEach((point, index) => {
    const zone = zoneAt(design, point.x, point.z)
    if (zone?.exclude) { excluded++; return }
    if (selected && zone !== selected) return
    const room = zone ? zones.get(zone)! : outside
    const path = testSource(point)
    if (path) paths.add(path)
    const values = readings(!ownership.size ? point : { ...point, aps: point.aps.filter(ap => {
      const owner = ownership.get(ap.bssid.toLowerCase())
      return ownedOnly ? owner === 'mine' : owner !== 'neighbor'
    }) })
    room.count++
    for (const { key } of criteria) {
      const value = values[key], stat = room.metrics[key]
      if (value === null) { stat.unknown++; continue }
      if (grade(key, value, room.limits[key])) stat.passed++
      else stat.failed++
      stat.mean = (stat.mean ?? 0) + value
      if (!stat.worst || (lowerIsBetter(key) ? value > stat.worst.value : value < stat.worst.value)) {
        stat.worst = { point, value, number: index + 1 }
      }
    }
  })
  const rooms = [...zones.values()]
  if (outside.count || !rooms.length) rooms.push(outside)
  const signal = counts(), actions: Action[] = []
  for (const room of rooms) {
    const { rssi } = room.metrics
    signal.passed += rssi.passed
    signal.failed += rssi.failed
    signal.unknown += rssi.unknown
    if (!room.count) { actions.push({ priority: 2, key: 'survey', room }); continue }
    let gaps = false
    for (const { key } of criteria) {
      const stat = room.metrics[key]
      if (stat.mean !== null) stat.mean /= stat.passed + stat.failed
      if (stat.failed) actions.push({ priority: key === 'rssi' || key === 'loss' ? 1 : 2, key, room })
      if (stat.unknown) gaps = true
    }
    if (gaps) actions.push({ priority: rssi.unknown === room.count ? 2 : 3, key: 'missing', room })
  }
  actions.sort((a, b) => a.priority - b.priority)
  return { survey, rooms, signal, excluded, ownedOnly, paths: [...paths], actions, scenario: scenario.name, aps, selected }
}

export type Floor = {
  survey: Survey; rooms: Room[]; signal: Counts; excluded: number; ownedOnly: boolean
  paths: string[]; actions: Action[]; scenario: string; aps: VirtualAP[]; selected?: Zone
}
export function billOfMaterials(floors: Floor[]) {
  const items = new Map<string, { model: string; price: number; quantity: number; floors: Set<string> }>()
  let unpriced = 0, cents = 0
  for (const { aps, survey } of floors) for (const ap of aps) {
    const unit = Math.round(ap.price * 100)
    const key = `${unit}:${ap.model}`
    let line = items.get(key)
    if (!line) {
      line = { model: ap.model, price: unit / 100, quantity: 0, floors: new Set() }
      items.set(key, line)
    }
    line.floors.add(survey.floor)
    line.quantity++
    if (!unit) unpriced++
    cents += unit
  }
  return { lines: [...items.values()], unpriced, subtotal: cents / 100 }
}

export type Language = 'en' | 'th' | 'both'
export type Template = 'full' | 'summary' | 'installation'
export type Picture = { src: string; width: number; height: number }
export type Options = {
  language: Language; template: Template; date: string; reference: string; notes: string
  company: string; customer: string; companyLogo?: Picture; customerLogo?: Picture
}
export type Block =
  | { kind: 'title' | 'heading' | 'subheading' | 'text' | 'note' | 'page'; text: string }
  | { kind: 'table'; headers: string[]; rows: string[][]; widths: number[] }
  | { kind: 'pictures'; pictures: Picture[]; label: string; logos: boolean }

export const translate = (language: Language) => (en: string, th: string) =>
  language === 'both' ? `${en} / ${th}` : language === 'th' ? th : en
const decimal = new Intl.NumberFormat('en', { maximumFractionDigits: 2 })
const n = (value: number | null) => value === null ? '—' : decimal.format(value)
const money = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const cost = (price: number) => price ? money.format(price) : '—'
const rate = ({ passed, failed }: Counts) => passed + failed ? `${n(100 * passed / (passed + failed))}%` : '—'
const coords = ({ x, z }: { x: number; z: number }) => `${n(x)}, ${n(z)}`
const thai: Record<Metric, [string, string]> = {
  rssi: ['สัญญาณหลัก', 'ตรวจสิ่งกีดขวางและสำรวจห้องข้างเคียงก่อนย้ายหรือเพิ่มจุดกระจายสัญญาณ'],
  secondary: ['สัญญาณรอง', 'ตรวจพื้นที่ทับซ้อนและยืนยันว่า AP ตัวที่สองให้บริการเครือข่ายเป้าหมายก่อนทดสอบโรมมิง'],
  snr: ['อัตราส่วนสัญญาณต่อสัญญาณรบกวน', 'ตรวจระดับสัญญาณรบกวนและการใช้ช่องสัญญาณ วัดซ้ำหลังปรับช่อง'],
  utilization: ['การใช้ช่องสัญญาณ', 'วัดซ้ำช่วงใช้งานสูงสุด ตรวจแหล่งส่งอื่นและความกว้างช่องก่อนปรับแผนช่องสัญญาณ'],
  latency: ['ความหน่วง', 'เทียบกับการทดสอบผ่านสายไปยังปลายทางเดิมเพื่อแยกปัญหาวิทยุออกจากความแออัดของเส้นทาง'],
  loss: ['แพ็กเก็ตสูญหาย', 'ทดสอบซ้ำผ่านอินเทอร์เฟซเดิมและตรวจคุณภาพลิงก์กับความแออัดตลอดเส้นทาง'],
  throughput: ['อัตรารับส่งข้อมูล', 'ตรวจคอขวดที่ปลายทางและอัปลิงก์แบบสาย แล้วทดสอบเส้นทางไร้สายอีกครั้ง'],
}

/** The browser and Word writers consume the same values, copy and section order. */
export function reportBlocks(floors: Floor[], options: Options, drawings = new Map<string, Picture>()): Block[] {
  const t = translate(options.language)
  const blocks: Block[] = []
  const text = (value: string) => blocks.push({ kind: 'text', text: value })
  const note = (value: string) => blocks.push({ kind: 'note', text: value })
  const heading = (value: string) => blocks.push({ kind: 'heading', text: value })
  const table = (headers: string[], widths: number[], rows: string[][]) => blocks.push({ kind: 'table', headers, widths, rows })
  const floorLabel = t('Floor', 'ชั้น'), roomLabel = t('Room', 'ห้อง'), model = t('Model', 'รุ่น')
  const pass = t('Pass', 'ผ่าน'), fail = t('Fail', 'ไม่ผ่าน'), gaps = t('Missing', 'ไม่มีข้อมูล')
  const name = (room: Room) => room.zone?.name ?? t('Outside rooms', 'นอกห้องที่กำหนด')
  const { survey, selected } = floors[0]
  const install = options.template === 'installation'
  const logos = [options.companyLogo, options.customerLogo].filter((p): p is Picture => !!p)
  if (logos.length) blocks.push({ kind: 'pictures', logos: true, pictures: logos, label: [options.companyLogo && options.company, options.customerLogo && options.customer].filter(Boolean).join(' · ') })
  note([options.reference, options.date].filter(Boolean).join('   ·   '))
  blocks.push({ kind: 'title', text: install ? t('Wi-Fi installation pack', 'แบบติดตั้งระบบ Wi-Fi') : options.template === 'summary' ? t('Wi-Fi executive summary', 'สรุปผลสำรวจ Wi-Fi สำหรับผู้บริหาร') : t('Wireless site survey', 'รายงานสำรวจเครือข่ายไร้สาย') })
  text([survey.project, survey.site, survey.building, selected?.name].filter(Boolean).join('  /  '))
  text(`${t('Prepared by', 'จัดทำโดย')}: ${options.company || '—'}     ·     ${t('Prepared for', 'ลูกค้า')}: ${options.customer || '—'}`)
  if (options.notes.trim()) text(options.notes.trim())
  heading(t('Floor register', 'สรุปรายชั้น'))
  table([floorLabel, t('Survey · revision', 'งานสำรวจ · ฉบับ'), t('Active plan', 'แบบที่เลือก'), 'AP', ...(install ? [] : [`RSSI ${pass}`, fail, gaps, '%'])],
    install ? [15, 36, 36, 13] : [9, 21, 17, 6, 14, 10, 12, 11], floors.map(f => [f.survey.floor, `${f.survey.name} · r${f.survey.revision}`, f.scenario, String(f.aps.length),
      ...(install ? [] : [String(f.signal.passed), String(f.signal.failed), String(f.signal.unknown), rate(f.signal)])]))
  if (!install) {
    note(t('Primary RSSI pass rates use measured points only, not area. Room targets override floor targets; exclusions take precedence, then the first matching room. Missing readings are not passes.', 'คำนวณอัตราผ่านสัญญาณหลักจากจุดที่มีค่าจริง ไม่ใช่สัดส่วนพื้นที่ ใช้เกณฑ์ห้องก่อนเกณฑ์ชั้น ตัดพื้นที่ยกเว้นก่อนแล้วใช้ห้องแรกที่ตรงกัน ค่าที่ขาดไม่ถือว่าผ่าน'))
    note(t('RSSI uses the strongest in-scope BSSID; secondary uses another estimated radio group. SNR and advertised load refer to the strongest BSSID. Path tests are independent of AP ownership.', 'ใช้ BSSID ที่แรงที่สุดในขอบเขต และกลุ่มวิทยุอื่นโดยประมาณสำหรับสัญญาณรอง ค่า SNR และโหลดที่ประกาศมาจาก BSSID หลัก การทดสอบเส้นทางไม่ขึ้นกับเจ้าของ AP'))
    heading(t('Prioritized actions', 'ข้อเสนอแนะตามลำดับความสำคัญ'))
    const actions = floors.flatMap(f => f.actions.map(a => ({ ...a, floor: f.survey.floor }))).sort((a, b) => a.priority - b.priority)
    if (!actions.length) text(t('All measured targets met. Recheck at busy hours and after layout changes.', 'ผ่านทุกเกณฑ์ที่วัด ตรวจซ้ำช่วงใช้งานสูงสุดและหลังปรับผัง'))
    else {
      note(t('P1 · Signal or packet loss failures   P2 · Other misses or unsurveyed rooms   P3 · Complete remaining readings', 'P1 · สัญญาณหลักหรือแพ็กเก็ตสูญหายไม่ผ่าน   P2 · ค่าอื่นไม่ผ่านหรือยังไม่สำรวจ   P3 · เก็บข้อมูลที่ขาด'))
      table(['P', `${floorLabel} · ${roomLabel}`, t('Evidence', 'หลักฐาน'), t('Next step', 'แนวทางแก้ไข')], [7, 19, 31, 43], actions.map(({ priority, key, room, floor }) => {
        const row = [`P${priority}`, `${floor} · ${name(room)}`]
        if (key === 'survey') return [...row, t('No points', 'ยังไม่มีจุดสำรวจ'), t('Survey work areas, edges and doorways before acceptance.', 'สำรวจบริเวณใช้งาน ขอบพื้นที่ และประตูก่อนตรวจรับ')]
        if (key === 'missing') return [...row, criteria.filter(c => room.metrics[c.key].unknown).map(c => `${t(c.label, thai[c.key][0])}: ${room.metrics[c.key].unknown}`).join('; '),
          t('Revisit missing samples. Check radio scope, monitor and QBSS telemetry, and repeat path tests to the same peer.', 'กลับไปเก็บข้อมูลที่ขาด ตรวจขอบเขตวิทยุ ข้อมูลมอนิเตอร์และ QBSS แล้วทดสอบเส้นทางกับปลายทางเดิม')]
        const c = criteria.find(c => c.key === key)!, stat = room.metrics[key], worst = stat.worst!
        return [...row, `${t(c.label, thai[key][0])} · ${fail}: ${stat.failed} · P${worst.number} (${coords(worst.point)} m) · ${n(worst.value)} ${c.unit} ${lowerIsBetter(key) ? '>' : '<'} ${n(room.limits[key])} ${c.unit}`, t(c.advice, thai[key][1])]
      }))
    }
    for (const f of floors) {
      const s = f.survey
      blocks.push({ kind: 'page', text: `${floorLabel} ${s.floor}  /  ${s.name} · r${s.revision}` })
      note([`${t('Saved', 'บันทึก')} ${s.updated_at.slice(0, 10)}`, f.ownedOnly ? t('Owned radios only', 'เฉพาะวิทยุของเรา') : t('All radios except tagged neighbors', 'วิทยุทั้งหมดยกเว้นที่ระบุเป็นเครือข่ายข้างเคียง'),
        `${t('Excluded floor points', 'จุดยกเว้นทั้งชั้น')}: ${f.excluded}`].join(' · '))
      if (f.paths.length) note(`${t('Test paths', 'เส้นทางทดสอบ')}: ${f.paths.join('; ')}`)
      if (options.template === 'summary') {
        table([roomLabel, t('RSSI target', 'เกณฑ์หลัก'), pass, fail, gaps, '%'], [29, 21, 12, 12, 14, 12], f.rooms.map(r => {
          const m = r.metrics.rssi
          return [name(r), `≥ ${n(r.limits.rssi)} dBm`, String(m.passed), String(m.failed), String(m.unknown), rate(m)]
        }))
      } else for (const room of f.rooms) {
        const z = room.zone
        blocks.push({ kind: 'subheading', text: `${name(room)} · ${room.count} ${t('points', 'จุด')}` })
        if (z) note(`${t('Planned demand', 'ความต้องการตามแผน')}: ${n(z.users)} ${t('users', 'คน')} × ${n(z.devices)} ${t('devices/user', 'อุปกรณ์/คน')} × ${n(z.concurrency * 100)}% × ${n(z.mbps)} Mbps = ${n(z.users * z.devices * z.concurrency * z.mbps)} Mbps`)
        table([t('Metric', 'ตัวชี้วัด'), t('Target', 'เกณฑ์'), t('Mean', 'เฉลี่ย'), pass, fail, gaps, '%'], [28, 19, 11, 9, 10, 12, 11], criteria.map(({ key, label, unit }) => {
          const m = room.metrics[key]
          return [t(label, thai[key][0]), `${lowerIsBetter(key) ? '≤' : '≥'} ${n(room.limits[key])} ${unit}`, n(m.mean), String(m.passed), String(m.failed), String(m.unknown), rate(m)]
        }))
      }
    }
  }
  if (options.template !== 'summary') {
    const bill = billOfMaterials(floors)
    heading(t('Bill of materials', 'รายการวัสดุและอุปกรณ์'))
    note(t('Enabled APs in the active plan only. Prices in THB; no cabling, labor or tax. A dash is an unpriced item, not a free unit.', 'เฉพาะ AP ที่เปิดใช้งานในแบบที่เลือก ราคาเป็นบาท ไม่รวมสาย ค่าแรง และภาษี ขีดหมายถึงยังไม่ระบุราคา ไม่ใช่ของฟรี'))
    if (bill.lines.length) {
      table([model, floorLabel, t('Qty', 'จำนวน'), t('Unit THB', 'บาท/หน่วย'), t('Amount THB', 'รวมบาท')], [28, 20, 10, 20, 22],
        bill.lines.map(l => [l.model, [...l.floors].join(', '), String(l.quantity), cost(l.price), cost(l.price * l.quantity)]))
      text(`${t('Priced subtotal', 'รวมเฉพาะที่มีราคา')}: ${cost(bill.subtotal)} THB    ·    ${t('Unpriced APs', 'AP ที่ไม่มีราคา')}: ${bill.unpriced}`)
    } else text(t('No enabled APs in this scope. Add placements to the active plan.', 'ไม่มี AP ที่เปิดใช้งานในขอบเขตนี้ เพิ่มตำแหน่งในแบบที่เลือก'))
    for (const f of floors) {
      const s = f.survey, image = drawings.get(s.id)
      if (!f.aps.length) continue
      const title = `${t('Installation drawing', 'แบบติดตั้ง')}  /  ${floorLabel} ${s.floor} · ${f.scenario}`
      blocks.push({ kind: 'page', text: title })
      note(`${s.name} · r${s.revision}   /   ${n(s.width)} × ${n(s.height)} m   /   ${t('Planned positions · verify on site', 'ตำแหน่งตามแผน · ตรวจสอบหน้างาน')}`)
      if (image) blocks.push({ kind: 'pictures', logos: false, pictures: [image], label: title })
      note(t('Origin: upper left. X right, Z down. Azimuth clockwise from +X; positive tilt down. Dashed red: excluded survey area. Use dimensions, not print scale.', 'จุดกำเนิดมุมซ้ายบน X ไปขวา Z ลงล่าง มุมทิศตามเข็มจาก +X มุมก้มเป็นบวก เส้นประแดงคือพื้นที่ยกเว้นการสำรวจ ใช้ค่าระยะ ไม่วัดจากกระดาษ'))
      table(['AP', model, 'X, Z (m)', t('Height m', 'สูง ม.'), 'GHz / Ch / MHz', 'TX dBm / dBi', t('Az / Tilt / Beam °', 'ทิศ / ก้ม / ลำคลื่น °')], [8, 20, 14, 10, 15, 13, 20], f.aps.map((ap, i) =>
        [String(i + 1), ap.model, coords(ap), n(ap.height), `${ap.band} / ${ap.channel} / ${ap.width}`, `${n(ap.power)} / ${n(ap.gain)}`, `${n(ap.azimuth)} / ${n(ap.tilt)} / ${n(ap.beamwidth)}`]))
    }
  }
  note([options.company, options.reference, options.date].filter(Boolean).join('   ·   '))
  return blocks
}
