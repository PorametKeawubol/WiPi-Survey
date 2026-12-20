import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { FileDown, Printer } from 'lucide-react'
import { api } from './api'
import { levels } from './buildingModel'
import { getDesign } from './design'
import { installationDrawing, readLogo } from './enterpriseDrawing'
import { analyzeFloor, reportBlocks, translate, type Block, type Floor, type Language, type Options, type Picture, type Template } from './enterpriseReport'
import { wordFile } from './enterpriseWord'
import type { Survey, SurveyInfo } from './types'
import './Enterprise.css'

type Props = { survey: Survey; surveys: SurveyInfo[]; canEdit: boolean; save: (survey: Survey) => Promise<Survey> }
type Source = Pick<Survey, 'id' | 'floor' | 'updated_at'>
type ReportData = { floors: Floor[]; drawings: Map<string, Picture> }

function useReportData(survey: Survey, sources: Source[], room: number | undefined, drawingsNeeded: boolean) {
  const [retry, setRetry] = useState(0)
  const request = useMemo(() => ({ survey, sources, room, drawingsNeeded, retry }), [survey, sources, room, drawingsNeeded, retry])
  const [result, setResult] = useState<{ request: typeof request; data?: ReportData; failedFloor?: string }>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      const floors: Floor[] = []
      const drawings = new Map<string, Picture>()
      // Process one plan at a time so the browser does not decode an entire building's images together.
      for (const info of sources) {
        try {
          const source = info.id === survey.id ? survey : await api<Survey>(`/api/surveys/${encodeURIComponent(info.id)}`, { signal })
          if (signal.aborted) return
          if (info.updated_at !== source.updated_at || info.floor !== source.floor || source.project !== survey.project || source.site !== survey.site || source.building !== survey.building) {
            throw new Error('Floor selection changed')
          }
          const floor = analyzeFloor(source, room)
          floors.push(floor)
          if (drawingsNeeded && floor.aps.length) drawings.set(source.id, await installationDrawing(floor))
          if (signal.aborted) return
        } catch {
          if (!signal.aborted) setResult({ request, failedFloor: info.floor })
          return
        }
      }
      setResult({ request, data: { floors, drawings } })
    }
    void load()
    return () => controller.abort()
  }, [request, sources, survey, room, drawingsNeeded])
  const current = result?.request === request ? result : undefined
  return { data: current?.data, failedFloor: current?.failedFloor, reload: () => setRetry(r => r + 1) }
}

function Logo({ label, language, picture, change }: {
  label: string; language: Language; picture?: Picture; change: (picture?: Picture) => void
}) {
  const t = translate(language)
  const [invalid, setInvalid] = useState(false)
  const [busy, setBusy] = useState(false)
  async function load(file: File) {
    setBusy(true)
    setInvalid(false)
    try { change(await readLogo(file)) }
    catch { setInvalid(true) }
    finally { setBusy(false) }
  }
  return <div className="er-logo">
    <label className="field">{label}
      <input type="file" accept="image/jpeg,image/png" disabled={busy} onChange={event => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file) void load(file)
      }} />
    </label>
    {picture && <button disabled={busy} aria-label={`${t('Remove', 'ลบ')} ${label}`} onClick={() => { change(); setInvalid(false) }}>{t('Remove', 'ลบ')}</button>}
    {invalid && <p role="alert" className="error">{t('Could not read logo. Choose a PNG or JPEG up to 5 MB.', 'อ่านโลโก้ไม่ได้ โปรดเลือก PNG หรือ JPEG ไม่เกิน 5 MB')}</p>}
  </div>
}

const Preview = memo(function Preview({ blocks }: { blocks: Block[] }) {
  return blocks.map((block, index) => {
    switch (block.kind) {
      case 'pictures': return <div key={index} className={block.logos ? 'er-logos' : 'er-plan'}>
        {block.pictures.map(({ src, width, height }, i) => <img key={i} src={src} width={width} height={height} alt={block.logos ? '' : block.label} />)}
      </div>
      case 'title': return <h2 key={index}>{block.text}</h2>
      case 'page': case 'heading': return <h3 key={index} className={block.kind === 'page' ? 'er-page' : undefined}>{block.text}</h3>
      case 'subheading': return <h4 key={index}>{block.text}</h4>
      case 'text': case 'note': return <p key={index} className={block.kind === 'note' ? 'er-note' : undefined}>{block.text}</p>
      case 'table': return <div key={index} className="er-table" role="region" tabIndex={0} aria-label={block.headers.join(' · ')}>
        <table>
          <colgroup>{block.widths.map((width, i) => <col key={i} style={{ width: `${width}%` }} />)}</colgroup>
          <thead><tr>{block.headers.map((header, i) => <th key={i} scope="col">{header}</th>)}</tr></thead>
          <tbody>{block.rows.map((row, i) => <tr key={i}>{row.map((cell, j) => j === 0
            ? <th scope="row" key={j} data-priority={/^P[123]$/.test(cell) ? cell : undefined}>{cell}</th>
            : <td key={j}>{cell}</td>)}</tr>)}</tbody>
        </table>
      </div>
    }
  })
})

function Composer({ survey, surveys }: Pick<Props, 'survey' | 'surveys'>) {
  const [options, setOptions] = useState<Options>(() => ({
    template: 'full', language: 'en', company: 'WiPi Survey', customer: survey.project || survey.site,
    reference: '', notes: '', date: new Date().toLocaleDateString('sv-SE'),
  }))
  const [scope, setScope] = useState('floor')
  const [exportError, setExportError] = useState(false)
  const preview = useRef<HTMLElement>(null)
  const t = translate(options.language)
  const update = (patch: Partial<Options>) => setOptions(previous => ({ ...previous, ...patch }))
  const building = useMemo(() => levels(survey, [...surveys.filter(s => s.id !== survey.id), survey]).map(l => l.survey), [survey, surveys])
  const buildingScope = scope === 'building'
  const sources = useMemo(() => buildingScope ? building : [survey], [buildingScope, building, survey])
  const room = scope.startsWith('room:') ? Number(scope.slice(5)) : undefined
  const { data, failedFloor, reload } = useReportData(survey, sources, room, options.template !== 'summary')
  const blocks = useMemo(() => data ? reportBlocks(data.floors, options, data.drawings) : [], [data, options])

  async function exportDocument(print: boolean) {
    setExportError(false)
    const article = preview.current
    if (!article) return
    try {
      if (print) {
        await Promise.all(Array.from(article.querySelectorAll('img'), image => image.decode()))
        if (preview.current === article) window.print()
      } else {
        const link = document.createElement('a')
        const title = [survey.building, buildingScope ? 'building' : survey.floor, data?.floors[0].selected?.name, options.template, options.language].filter(Boolean).join('-')
        link.download = `WiPi-${title.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '_').slice(0, 120)}.docx`
        link.href = URL.createObjectURL(wordFile(blocks))
        link.click()
        window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
      }
    } catch { setExportError(true) }
  }

  return <div className="enterprise stack" lang={options.language === 'th' ? 'th' : 'en'}>
    <section className="panel stack er-settings" aria-label={t('Report settings', 'ตั้งค่ารายงาน')}>
      <div className="toolbar">
        <h2>{t('Enterprise report', 'รายงานสำหรับองค์กร')}</h2>
        <div className="row er-export">
          <button disabled={!data} onClick={() => void exportDocument(false)}><FileDown aria-hidden />Word · DOCX</button>
          <button className="primary" disabled={!data} onClick={() => void exportDocument(true)}><Printer aria-hidden />{t('Print / Save PDF', 'พิมพ์ / บันทึก PDF')}</button>
        </div>
      </div>
      <div className="grid">
        <label className="field">{t('Template', 'แม่แบบ')}
          <select value={options.template} onChange={e => update({ template: e.target.value as Template })}>
            <option value="full">{t('Full handover', 'รายงานฉบับเต็ม')}</option>
            <option value="summary">{t('Executive summary', 'สรุปสำหรับผู้บริหาร')}</option>
            <option value="installation">{t('Installation & BOM', 'แบบติดตั้งและรายการวัสดุ')}</option>
          </select>
        </label>
        <label className="field">{t('Report scope', 'ขอบเขตรายงาน')}
          <select value={scope} onChange={e => setScope(e.target.value)}>
            <option value="floor">{t('Current floor', 'ชั้นปัจจุบัน')} · {survey.floor}</option>
            <option value="building">{t('Entire building', 'ทั้งอาคาร')} · {building.length} {t('floors', 'ชั้น')}</option>
            {getDesign(survey).areas.map((zone, i) => !zone.exclude && <option key={i} value={`room:${i}`}>{t('Room', 'ห้อง')} · {zone.name}</option>)}
          </select>
        </label>
        <label className="field">{t('Language', 'ภาษา')}
          <select value={options.language} onChange={e => update({ language: e.target.value as Language })}>
            <option value="en">English</option><option value="th">ไทย</option><option value="both">English / ไทย</option>
          </select>
        </label>
      </div>
      {buildingScope && <p className="muted">{t('Current survey plus the latest saved survey on each other floor of the same project, site and building.', 'ใช้ผลสำรวจปัจจุบันและผลที่บันทึกล่าสุดของแต่ละชั้นในโครงการ สถานที่ และอาคารเดียวกัน')}</p>}
      {room !== undefined && <p className="muted">{t('Only readings and planned APs located inside this room are included.', 'รวมเฉพาะค่าที่วัดและ AP ตามแผนที่อยู่ในห้องนี้')}</p>}
      <details>
        <summary>{t('Branding, logos & cover notes', 'ชื่อบริษัท โลโก้ และบันทึกหน้าปก')}</summary>
        <div className="grid er-brand">
          <div className="stack">
            <label className="field">{t('Company', 'บริษัท')}<input value={options.company} maxLength={140} onChange={e => update({ company: e.target.value })} /></label>
            <Logo label={t('Company logo', 'โลโก้บริษัท')} language={options.language} picture={options.companyLogo} change={companyLogo => update({ companyLogo })} />
            <label className="field">{t('Document reference', 'เลขที่เอกสาร')}<input value={options.reference} maxLength={100} onChange={e => update({ reference: e.target.value })} /></label>
          </div>
          <div className="stack">
            <label className="field">{t('Customer', 'ลูกค้า')}<input value={options.customer} maxLength={140} onChange={e => update({ customer: e.target.value })} /></label>
            <Logo label={t('Customer logo', 'โลโก้ลูกค้า')} language={options.language} picture={options.customerLogo} change={customerLogo => update({ customerLogo })} />
            <label className="field">{t('Issue date', 'วันที่ออกรายงาน')}<input type="date" value={options.date} onChange={e => update({ date: e.target.value })} /></label>
          </div>
          <label className="field">{t('Cover notes', 'บันทึกหน้าปก')}<textarea rows={3} maxLength={1800} value={options.notes} onChange={e => update({ notes: e.target.value })} /></label>
          <p className="muted">{t('PNG or JPEG, up to 5 MB. Branding stays in this preview and exports, not in the saved survey.', 'PNG หรือ JPEG ไม่เกิน 5 MB ข้อมูลนี้ใช้ในตัวอย่างและไฟล์ส่งออกเท่านั้น ไม่บันทึกลงในงานสำรวจ')}</p>
        </div>
      </details>
      {exportError && <p role="alert" className="error">{t('Export failed. Check the images and try again.', 'ส่งออกไม่สำเร็จ โปรดตรวจสอบรูปและลองอีกครั้ง')}</p>}
    </section>
    {failedFloor !== undefined ? <div className="notice" role="alert">
      <span>{t(`Cannot prepare floor ${failedFloor}. Refresh the survey list or check its plan image.`, `เตรียมรายงานชั้น ${failedFloor} ไม่ได้ โปรดรีเฟรชรายการสำรวจหรือตรวจรูปแปลน`)}</span>
      <button onClick={reload}>{t('Retry', 'ลองอีกครั้ง')}</button>
    </div> : data ? <article ref={preview} className="er-sheet" aria-label={t('Report preview', 'ตัวอย่างรายงาน')}><Preview blocks={blocks} /></article>
      : <p role="status">{t('Preparing report…', 'กำลังเตรียมรายงาน…')}</p>}
  </div>
}

export default function Enterprise({ survey, surveys }: Props) {
  return <Composer key={survey.id} survey={survey} surveys={surveys} />
}
