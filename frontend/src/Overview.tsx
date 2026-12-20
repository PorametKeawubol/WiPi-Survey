import { useMemo, useState } from 'react'
import { ChevronRight, MapPinned, Clock3, RadioTower, Radio, Wifi, Network, UsersRound } from 'lucide-react'
import { groupRadios } from './radio'
import type { Config } from './Settings'
import type { LiveTab } from './Live'
import type { HistoryEntry, Scan, SurveyInfo } from './types'
import './Overview.css'

type Props = {
  scan: Scan | null
  history: HistoryEntry[]
  config: Config
  surveys: SurveyInfo[]
  goto: (page: number, tab?: LiveTab) => void
  open: (s: SurveyInfo) => void
}

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
const bands = ['2.4', '5', '6']
const colors = ['#0576bf', '#008977', '#8054b5']
const bandIndex = (band: string) => bands.indexOf(band.replace(/\s*GHz$/i, ''))

function Trend({ history }: Pick<Props, 'history'>) {
  const [limit, setLimit] = useState(60)
  const [hover, setHover] = useState<number>()
  const { series, max, start, end } = useMemo(() => {
    let peak = 0
    const series = history.slice(-limit).map(entry => {
      const counts = [0, 0, 0]
      for (const ap of entry.aps) {
        const i = bandIndex(ap.band)
        if (i >= 0) peak = Math.max(peak, ++counts[i])
      }
      return { counts, time: entry.timestamp * 1000 }
    })
    return { series, max: Math.max(4, Math.ceil(peak / 4) * 4), start: series[0]?.time ?? 0, end: series.at(-1)?.time ?? 0 }
  }, [history, limit])
  const x = (time: number) => end > start ? 100 * (time - start) / (end - start) : 50
  const inspected = hover == null ? undefined : series[hover]
  const latest = series.at(-1)
  const current = inspected ?? latest
  return <section className="panel dashWidget">
    <header><h2>BSSIDs by band</h2>
      <select aria-label="Scan history range" value={limit} onChange={e => { setLimit(+e.target.value); setHover(undefined) }}>
        {[20, 60, 180].map(n => <option key={n} value={n}>Last {n} scans</option>)}
      </select>
    </header>
    {!current ? <p className="dashEmpty">Waiting for scan history</p> : <div className="trendBody">
      <div className="row trendLegend">{bands.map((name, i) => <span key={name}>
        <i style={{ background: colors[i] }} />{name} GHz <b>{current.counts[i]}</b>
      </span>)}<time>{clock.format(current.time)}</time></div>
      <div className="trendChart" role="img" aria-label={`Last ${series.length} scans, BSSIDs per band. Counts in legend.`}
        onPointerLeave={() => setHover(undefined)} onPointerMove={event => {
          const box = event.currentTarget.getBoundingClientRect()
          const time = start + (event.clientX - box.left) / box.width * (end - start)
          let i = 0
          while (i + 1 < series.length && series[i].time + series[i + 1].time < time * 2) i++
          setHover(i)
        }}>
        {[0, 1, 2, 3, 4].map(n => <div key={n} className="trendTick" style={{ bottom: `${25 * n}%` }}><span>{n * max / 4}</span></div>)}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          {bands.map((name, i) => {
            const path = series.map(({ time, counts }) => `${x(time)},${100 - 100 * counts[i] / max}`).join(' ')
            return <g key={name}>
              {series.length > 1 && <polygon points={`0,100 ${path} 100,100`} fill={colors[i]} opacity=".07" />}
              <polyline points={path} fill="none" stroke={colors[i]} vectorEffect="non-scaling-stroke" strokeWidth="2" strokeLinejoin="round" />
            </g>
          })}
        </svg>
        {inspected && <div className="trendCursor" style={{ left: `${x(inspected.time)}%` }} />}
        {current.counts.map((count, i) => <i key={i} style={{ left: `${x(current.time)}%`, bottom: `${100 * count / max}%`, background: colors[i] }} />)}
        <div className="trendTime">{(end > start ? [0, .25, .5, .75, 1] : [0]).map(p => <span key={p}>{clock.format(start + (end - start) * p)}</span>)}</div>
      </div>
    </div>}
  </section>
}

function Channels({ scan, goto }: Pick<Props, 'scan' | 'goto'>) {
  const channels = new Map<string, { band: string; ch: number; count: number }>()
  for (const ap of scan?.aps ?? []) {
    const key = `${ap.band}/${ap.channel}`
    const existing = channels.get(key)
    if (existing) existing.count++
    else channels.set(key, { band: ap.band, ch: ap.channel, count: 1 })
  }
  const sorted = [...channels.values()].sort((a, b) => bandIndex(a.band) - bandIndex(b.band) || a.ch - b.ch)
  const peak = sorted.reduce((n, row) => Math.max(n, row.count), 1)
  return <section className="panel dashWidget">
    <header><h2>Primary channels</h2><button onClick={() => goto(1, 'Channel Analyzer')}>Analyze <ChevronRight /></button></header>
    {!sorted.length ? <p className="dashEmpty">No active channels observed</p> : <>
      <div className="channelList" tabIndex={0} role="region" aria-label="BSSID count by primary channel">
        {sorted.map(({ band, ch, count }) => <div className="channelBar" key={`${band}/${ch}`}>
          <span>{band}</span><b>Ch {ch || '—'}</b>
          <div><i style={{ width: `${100 * count / peak}%`, background: colors[bandIndex(band)] }} /></div><b>{count}</b>
        </div>)}
      </div><small className="dashNote">BSSID count per channel, not airtime</small>
    </>}
  </section>
}

export default function Overview({ scan, config, history, surveys, goto, open }: Props) {
  const aps = scan?.aps ?? []
  const groups = groupRadios(aps)
  const radios = groups.reduce((n, g) => n + new Set(g.aps.map(a => `${a.band}/${a.channel}`)).size, 0)
  const ssids = new Set(aps.map(a => a.ssid).filter(Boolean))
  const mon = scan?.monitor
  const clientCount = mon?.active ? mon.unique_clients_10s : null
  const counts = [
    ['Physical APs', groups.length, 'Estimated', RadioTower, 'Physical APs'],
    ['Radios', radios, 'Estimated', Radio, 'Physical APs'],
    ['BSSIDs', aps.length, 'Current scan', Network, 'Access Points'],
    ['SSIDs', ssids.size, 'Named networks', Wifi, 'Access Points'],
    ['Clients', clientCount, 'Last 10 s', UsersRound, 'Clients'],
  ] as const
  const { rssi, utilization } = config.thresholds
  let pass = 0, high = 0, reported = 0
  for (const ap of aps) {
    if (ap.rssi_dbm >= rssi) pass++
    const load = ap.qbss_util_pct ?? ap.qbss_utilization_pct
    if (load != null) { reported++; if (load > utilization) high++ }
  }
  const rate = aps.length ? Math.round(100 * pass / aps.length) : null
  return <div className="stack overview">
    <div className="toolbar snapshot">
      <div className="row"><Clock3 />{scan ? <>
        <span>Scan <b>#{scan.scan_id}</b></span><time>{clock.format(scan.timestamp_unix * 1000)}</time>
        <span>{(scan.scan_duration_ms / 1000).toFixed(1)} s</span><code>{scan.interface}</code>
      </> : <span>No current measurements</span>}</div>
      <button className="primary" onClick={() => goto(2)}><MapPinned /> Open site survey</button>
    </div>
    <section className="inventory" aria-label="Wireless inventory">
      {counts.map(([label, value, hint, Icon, target]) => <button key={label} onClick={() => goto(1, target)}>
        <span><Icon />{label}</span><strong>{scan ? value ?? '—' : '—'}</strong><small>{hint}</small>
      </button>)}
    </section>
    <div className="dashGrid">
      <Trend history={history} />
      <section className="panel dashWidget">
        <header><h2>Signal quality</h2><button onClick={() => goto(1, 'Signal History')}>History <ChevronRight /></button></header>
        <div className="signalSummary">
          <div className="signalDial" style={{ background: rate == null ? 'var(--line)' : `conic-gradient(var(--signal) ${rate}%, #e3e9ef 0)` }}>
            <strong>{rate != null ? `${rate}%` : '—'}</strong>
          </div>
          <dl className="statRows">
            <dt>≥ {rssi} dBm</dt><dd>{scan ? pass : '—'}</dd>
            <dt>Below target</dt><dd>{scan ? aps.length - pass : '—'}</dd>
            <dt>Load &gt; {utilization}%</dt><dd>{reported ? `${high} / ${reported}` : 'N/A'}</dd>
          </dl>
        </div>
        <small className="dashNote">BSSIDs meeting target at sensor · not floor coverage</small>
      </section>
      <Channels scan={scan} goto={goto} />
      <section className="panel dashWidget">
        <header><h2>Monitor statistics</h2><button onClick={() => goto(1, 'Clients')}>Clients <ChevronRight /></button></header>
        <dl className="statRows monitorStats">
          <dt>Interface</dt><dd>{mon?.interface || '—'}</dd>
          <dt>Channel</dt><dd>{mon?.active ? mon.current_channel ?? '—' : '—'}</dd>
          <dt>Frames</dt><dd>{mon?.active ? mon.total_frames_10s.toLocaleString() : '—'}</dd>
          <dt>Retry rate</dt><dd>{mon?.active && mon.total_frames_10s ? `${mon.retry_pct_10s.toFixed(1)}%` : '—'}</dd>
          <dt>Observed clients</dt><dd>{clientCount ?? '—'}</dd>
        </dl>
        <small className="dashNote">{mon?.error || (mon?.active ? 'Rolling 10-second window' : 'Monitor data unavailable')}</small>
      </section>
    </div>
    <section className="panel dashWidget recent">
      <header><h2>Recent surveys</h2><button onClick={() => goto(2)}>All surveys <ChevronRight /></button></header>
      {!surveys.length ? <p className="dashEmpty">No surveys yet. Open Site survey to create one.</p> :
        <div className="scroll" tabIndex={0} role="region" aria-label="Recent surveys"><table>
          <thead><tr><th>Survey</th><th>Project</th><th>Site / Building</th><th>Floor</th><th>Points</th><th>Last saved</th></tr></thead>
          <tbody>{surveys.slice(0, 5).map(s => <tr key={s.id}>
            <td><button onClick={() => open(s)}>{s.name}</button></td><td>{s.project}</td><td>{s.site} / {s.building}</td>
            <td>{s.floor}</td><td>{s.point_count}</td><td>{new Date(s.updated_at).toLocaleString()}</td>
          </tr>)}</tbody>
        </table></div>}
    </section>
  </div>
}
