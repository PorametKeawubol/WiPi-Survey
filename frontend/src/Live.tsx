import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChartLine, ChevronRight, X } from 'lucide-react'
import type { AP, HistoryEntry, Monitor, Scan, Thresholds } from './types'
import { groupRadios, overlaps, widthMHz, type RadioGroup } from './radio'
import './Live.css'

type LiveProps = { scan: Scan | null; history: HistoryEntry[]; thresholds: Thresholds }
type Groups = RadioGroup[]
type Inspect = (ap: AP) => void
const tabs = ['Access Points', 'Physical APs', 'Clients', 'Channel Analyzer', 'Security & Capabilities', 'Signal History'] as const
export type LiveTab = typeof tabs[number]
const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const unavailable = '—'
const identity = (ap: AP) => `${ap.band}:${ap.bssid}`
const label = (ap: AP) => ap.ssid || 'Hidden SSID'
const utilization = (ap: AP) => ap.qbss_util_pct ?? ap.qbss_utilization_pct
const weak = (ap: AP) => ['Open', 'WEP', 'WPA'].includes(ap.security ?? '')
const unit = (value: unknown, suffix: string) => typeof value === 'number' ? `${value}${suffix}` : unavailable
function text(value: unknown): string {
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string' && value) return value
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (Array.isArray(value) && value.length) return value.join(', ')
  return unavailable
}

function Table({ name, columns, children }: { name: string; columns: string[]; children: ReactNode }) {
  return <div className="scroll live-scroll" role="region" tabIndex={0} aria-label={name}>
    <table aria-label={name}>
      <thead><tr>{columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>
}

function Network({ ap, inspect }: { ap: AP; inspect: Inspect }) {
  return <button type="button" className="live-network" onClick={() => inspect(ap)} aria-haspopup="dialog">
    <span><bdi>{label(ap)}</bdi><code>{ap.bssid}</code></span><ChevronRight aria-hidden size={15} />
  </button>
}

function Load({ value, limit }: { value?: number | null; limit: number }) {
  if (value == null) return unavailable
  const exceeded = value > limit
  return <span className={`live-load ${exceeded ? 'negative' : ''}`}>
    <span aria-hidden><i style={{ width: `${value}%` }} /></span>{value}%{exceeded && ' ↑'}
  </span>
}

function AccessPoints({ aps, inspect, thresholds, security }: {
  aps: AP[]; inspect: Inspect; thresholds: Thresholds; security: boolean
}) {
  const [search, setSearch] = useState('')
  const [band, setBand] = useState('')
  const [order, setOrder] = useState('signal')
  const query = search.trim().toLowerCase()
  const rows = aps.filter(ap => (!band || ap.band === band) && (!query ||
    [ap.ssid, ap.bssid, ap.ap_name, ap.vendor, ap.ap_model, ap.security, ap.wifi_gen]
      .some(field => field?.toLowerCase().includes(query))))
  rows.sort((a, b) => {
    if (order === 'channel') return a.band.localeCompare(b.band) || a.channel - b.channel
    if (order === 'name') return label(a).localeCompare(label(b))
    if (order === 'weak') return Number(weak(b)) - Number(weak(a))
    return b.rssi_dbm - a.rssi_dbm
  })
  const bands = new Set(aps.map(ap => ap.band))
  if (band) bands.add(band)
  return <section className="panel stack">
    <div className="row live-filter">
      <input type="search" aria-label="Search access points" placeholder="SSID, BSSID, vendor or security" value={search} onChange={event => setSearch(event.target.value)} />
      <select value={band} onChange={event => setBand(event.target.value)} aria-label="Frequency band">
        <option value="">All bands</option>{[...bands].sort().map(b => <option key={b}>{b}</option>)}
      </select>
      <select value={order} onChange={event => setOrder(event.target.value)} aria-label="Sort access points">
        <option value="signal">Strongest first</option><option value="name">SSID A–Z</option>
        <option value="channel">Band & channel</option><option value="weak">Weak security first</option>
      </select>
      <span className="muted">{rows.length} of {aps.length} BSSIDs</span>
    </div>
    {!rows.length ? <p>No matches. Clear the search or change the band.</p> : security ? <>
      <p className="muted">Open, WEP and WPA are flagged for review. Capabilities reflect advertisements, not negotiated client settings.</p>
      <Table name="Security and capabilities" columns={['SSID / BSSID', 'Security', 'PMF', 'Ciphers', 'AKM', '802.11k', '11v', '11r', 'Generation', 'Streams', 'Max PHY', 'Basic rates (Mbps)']}>
        {rows.map(ap => <tr key={identity(ap)}>
          <td><Network ap={ap} inspect={inspect} /></td>
          <td className={weak(ap) ? 'negative' : ''}>{text(ap.security)}{weak(ap) && ' · Review'}</td>
          <td>{text(ap.pmf)}</td><td>{text(ap.ciphers)}</td><td>{text(ap.akm)}</td>
          <td>{text(ap.dot11k)}</td><td>{text(ap.dot11v)}</td><td>{text(ap.dot11r)}</td>
          <td>{text(ap.wifi_gen)}</td><td>{text(ap.streams)}</td><td>{unit(ap.max_phy_mbps, ' Mbps')}</td>
          <td>{text(ap.basic_rates_mbps)}</td>
        </tr>)}
      </Table>
    </> : <>
      <Table name="Access points" columns={['SSID / BSSID', 'RSSI (dBm)', 'Band', 'Ch', 'Width', 'SNR', 'QBSS load', 'Stations', 'Security', 'Wi-Fi', 'Vendor / AP name']}>
        {rows.map(ap => <tr key={identity(ap)}>
          <td><Network ap={ap} inspect={inspect} /></td>
          <td className={ap.rssi_dbm < thresholds.rssi ? 'negative' : 'positive'}>
            <strong>{ap.rssi_dbm}</strong>{ap.rssi_dbm < thresholds.rssi && ' ↓'}
          </td>
          <td>{ap.band}</td><td>{ap.channel || unavailable}</td><td>{unit(widthMHz(ap), ' MHz')}</td>
          <td>{unit(ap.mon_snr_db, ' dB')}</td><td><Load value={utilization(ap)} limit={thresholds.utilization} /></td>
          <td>{text(ap.qbss_stations)}</td><td className={weak(ap) ? 'negative' : ''}>{text(ap.security)}</td>
          <td>{text(ap.wifi_gen)}</td><td>{text(ap.vendor)}<small>{ap.ap_name}</small></td>
        </tr>)}
      </Table>
      <p className="muted">Select an SSID to inspect it. ↓ Below {thresholds.rssi} dBm · ↑ Above {thresholds.utilization}% load · — Not reported</p>
    </>}
  </section>
}

function PhysicalAPs({ groups, inspect }: { groups: Groups; inspect: Inspect }) {
  return <section className="panel stack">
    <div>
      <h3>{groups.length} estimated physical APs</h3>
      <p className="muted">These are not confirmed devices. Nearby units can share address patterns, and unnamed radios on different bands are counted separately. Verify with your inventory.</p>
    </div>
    <Table name="Physical AP estimates" columns={['Device / vendor', 'Confidence', 'Evidence', 'Radios & BSSIDs']}>
      {groups.map(({ id, confidence, reason, aps }) => <tr key={id}>
        <td><strong>{aps[0].ap_name || aps[0].bssid}</strong><small>{text(aps[0].vendor)}</small></td>
        <td><span className="badge">{confidence}</span></td>
        <td className="live-evidence">{reason}</td>
        <td>{aps.map(ap => <div key={identity(ap)} className="live-member">
          <span>{ap.band} · Ch {ap.channel || unavailable}<small>{ap.rssi_dbm} dBm</small></span><Network ap={ap} inspect={inspect} />
        </div>)}</td>
      </tr>)}
    </Table>
  </section>
}

function Clients({ scan }: { scan: Scan }) {
  const { monitor } = scan
  const reported = scan.aps.filter(ap => ap.qbss_stations != null)
  return <div className="stack">
    <section className="panel stack">
      <div className="toolbar"><h3>AP-reported stations</h3><span className="muted">QBSS · {reported.length} reporting BSSIDs</span></div>
      {reported.length ? <Table name="Station counts" columns={['SSID', 'BSSID', 'Band', 'Channel', 'Stations', 'Utilization']}>
        {reported.map(ap => <tr key={identity(ap)}><td>{label(ap)}</td><td><code>{ap.bssid}</code></td><td>{ap.band}</td>
          <td>{ap.channel || unavailable}</td><td>{text(ap.qbss_stations)}</td><td>{unit(utilization(ap), '%')}</td></tr>)}
      </Table> : <p className="muted">No AP advertised a station count in this scan.</p>}
    </section>
    <section className="panel stack">
      <div className="toolbar"><h3>Live observations</h3>{monitor.active && <span className="muted">{monitor.interface} · {monitor.unique_clients_10s} addresses in 10 s</span>}</div>
      {monitor.error && <p className="error">{monitor.error}</p>}
      {!monitor.active ? <p>Monitor inactive. Check the monitor adapter in Settings.</p> : !monitor.clients.length ?
        <p className="muted">No client frames in the current monitor window.</p> : <>
        <p className="muted">Last 30 s · Addresses are masked. Probes and randomized addresses do not indicate a count of connected devices.</p>
        <Table name="Recent client frames" columns={['Address suffix', 'Vendor', 'Observation', 'SSID / BSSID', 'Ch', 'RSSI', 'Frames', 'Retries', 'Age']}>
          {monitor.clients.map((client, index) => <tr key={index}>
            <td><code>{typeof client.mac === 'string' ? client.mac.split(':').slice(-3).join(':') : unavailable}</code></td>
            <td>{client.is_random_mac ? 'Private / randomized' : text(client.vendor)}</td><td>{text(client.type)}</td>
            <td>{text(client.ap_ssid)}<small>{text(client.bssid)}</small></td><td>{text(client.channel)}</td>
            <td>{unit(client.rssi_dbm, ' dBm')}</td><td>{text(client.frames)}</td><td>{unit(client.retry_pct, '%')}</td><td>{unit(client.age_sec, ' s')}</td>
          </tr>)}
        </Table>
      </>}
    </section>
  </div>
}

// Count a competing physical group only once, even if it advertises many SSIDs.
function contention(target: AP, groups: Groups) {
  let same = 0, adjacent = 0, uncertain = 0
  const channels = new Set<number>()
  for (const group of groups) {
    if (group.aps.includes(target)) continue
    const other = group.aps.find(ap => ap.band === target.band)
    if (!other) continue
    const overlap = overlaps(target, other)
    if (overlap === null) uncertain++
    else if (overlap && other.channel === target.channel) same++
    else if (overlap) {
      adjacent++
      channels.add(other.channel)
    }
  }
  return { same, adjacent, uncertain, channels: [...channels].sort((a, b) => a - b) }
}

function MonitorChannels({ monitor }: { monitor: Monitor }) {
  const entries = Object.entries(monitor.per_channel)
  return <section className="panel stack">
    <div className="toolbar"><h3>Monitor activity · 10 s</h3><span className="muted">{monitor.interface}</span></div>
    {!monitor.active ? <p>Monitor inactive. Check the monitor adapter in Settings.</p> : !entries.length ?
      <p className="muted">No frames observed during this window.</p> : <>
      <p className="muted">Channel numbers are reported without bands. Frame counts depend on listening time and are not airtime utilization.</p>
      <Table name="Monitor activity" columns={['Channel', 'Frames', 'Data', 'Management', 'Control', 'Retries', 'Addresses', 'Noise']}>
        {entries.map(([ch, data]) => <tr key={ch}><td>{ch}</td><td>{data.frames}</td><td>{data.data}</td><td>{data.mgmt}</td>
          <td>{data.ctrl}</td><td>{unit(data.retry_pct, '%')}</td><td>{data.clients}</td><td>{unit(data.noise_dbm, ' dBm')}</td></tr>)}
      </Table>
    </>}
  </section>
}

function ChannelAnalyzer({ scan, groups, thresholds }: { scan: Scan; groups: Groups; thresholds: Thresholds }) {
  const rows = new Map<string, { ap: AP; count: number; peak: number | null }>()
  for (const ap of scan.aps) {
    if (!ap.channel || ap.band === 'Unknown') continue
    const key = `${ap.band}/${ap.channel}/${widthMHz(ap)}`
    const row = rows.get(key)
    const load = utilization(ap)
    if (!row) rows.set(key, { ap, count: 1, peak: load ?? null })
    else {
      row.count++
      if (load != null && (row.peak == null || load > row.peak)) row.peak = load
    }
  }
  const ordered = [...rows].sort(([, a], [, b]) => a.ap.band.localeCompare(b.ap.band) || a.ap.channel - b.ap.channel)
  return <div className="stack">
    <section className="panel stack">
      <h3>Channel overlap & utilization</h3>
      <p className="muted">CCI counts other estimated radios on the same primary. ACI counts other primaries with overlapping nominal bandwidth. These are risks, not measured interference.</p>
      {ordered.length ? <Table name="Channel overlap" columns={['Band', 'Primary', 'Width', 'BSSIDs', 'Peak QBSS', 'CCI', 'ACI', 'Overlapping channels', 'Uncertain']}>
        {ordered.map(([key, { ap, count, peak }]) => {
          const { same, adjacent, channels, uncertain } = contention(ap, groups)
          return <tr key={key}>
            <td>{ap.band}</td><td><strong>{ap.channel}</strong></td><td>{unit(widthMHz(ap), ' MHz')}</td>
            <td>{count}</td><td><Load value={peak} limit={thresholds.utilization} /></td>
            <td>{same}</td><td>{adjacent}</td><td>{channels.join(', ') || 'None known'}</td><td>{uncertain}</td>
          </tr>
        })}
      </Table> : <p>No recognized primary channels in this scan.</p>}
      <p className="muted">Peak QBSS is the highest AP-reported busy time per row (↑ above {thresholds.utilization}%). Uncertain counts exclude radios from CCI/ACI when width or placement is unclear.</p>
    </section>
    <MonitorChannels monitor={scan.monitor} />
  </div>
}

function Facts({ title, rows }: { title: string; rows: [string, unknown][] }) {
  return <section><h4>{title}</h4><dl className="live-facts">
    {rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{text(value)}</dd></div>)}
  </dl></section>
}

function Inspector({ ap, groups, close, showHistory }: {
  ap: AP | undefined; groups: Groups; close: () => void; showHistory: (ap: AP) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  const group = groups.find(item => ap && item.aps.includes(ap))
  const counts = ap && contention(ap, groups)
  const warnings = Array.isArray(ap?.health_warnings) ? ap.health_warnings : []
  return <dialog className="live-dialog" aria-labelledby={title} ref={dialog} onCancel={close}>
    <div className="toolbar live-dialog-head">
      <h3 id={title}>{ap ? label(ap) : 'Access point unavailable'}</h3>
      <button aria-label="Close details" type="button" onClick={close}><X size={18} aria-hidden /></button>
    </div>
    {ap && group && counts ? <div className="stack live-body">
      <div className="toolbar">
        <div><code>{ap.bssid}</code><small>{ap.band} · Ch {ap.channel || unavailable} · {unit(widthMHz(ap), ' MHz')}</small></div>
        <button type="button" onClick={() => showHistory(ap)}><ChartLine size={16} aria-hidden /> Signal history</button>
      </div>
      <div className="grid">
        <Facts title="Radio & signal" rows={[
          ['AP name', ap.ap_name], ['Vendor', ap.vendor], ['Model / profile', ap.ap_model],
          ['RSSI', unit(ap.rssi_dbm, ' dBm')], ['Frequency', unit(ap.freq_mhz, ' MHz')],
          ['TX power', unit(ap.tx_power_dbm, ' dBm')], ['Country', ap.country], ['Last seen at scan', unit(ap.last_seen_ms, ' ms ago')],
        ]} />
        <Facts title="Capabilities" rows={[
          ['Generation', ap.wifi_gen], ['Streams', ap.streams], ['Max PHY (estimate)', unit(ap.max_phy_mbps, ' Mbps')],
          ['Basic rates (Mbps)', ap.basic_rates_mbps], ['Legacy basic rates', ap.legacy_rates_enabled],
          ['BSS color', ap.bss_color], ['Beacon interval', unit(ap.beacon_interval_ms, ' ms')], ['DTIM period', ap.dtim_period],
        ]} />
        <Facts title="Security & roaming" rows={[
          ['Security', ap.security], ['PMF', ap.pmf], ['Ciphers', ap.ciphers], ['AKM', ap.akm],
          ['802.11k · Neighbors', ap.dot11k], ['802.11v · Transition', ap.dot11v], ['802.11r · Fast roaming', ap.dot11r],
        ]} />
        <Facts title="Load & monitor" rows={[
          ['QBSS stations', ap.qbss_stations], ['QBSS utilization', unit(utilization(ap), '%')], ['Monitor frames', ap.mon_frames],
          ['Observed clients', ap.mon_clients], ['Retries', unit(ap.mon_retry_pct, '%')],
          ['Peak frame RSSI', unit(ap.mon_rssi_dbm, ' dBm')], ['Noise', unit(ap.mon_noise_dbm, ' dBm')], ['SNR', unit(ap.mon_snr_db, ' dB')],
        ]} />
      </div>
      <section><h4>Physical AP · {group.confidence} confidence</h4><p>{group.reason}</p>
        {group.aps.length > 1 && <p>Grouped SSIDs: {group.aps.map(label).join(', ')}</p>}
      </section>
      <section><h4>RF assessment</h4>
        <p>CCI: {counts.same} · ACI: {counts.adjacent} · Uncertain: {counts.uncertain} other estimated radios</p>
        {warnings.length > 0 && <><p className="muted">Scanner advisories (using the scanner’s own radio estimates)</p>
          <ul>{warnings.map(warning => <li key={warning}>{text(warning)}</li>)}</ul></>}
      </section>
    </div> : <p className="live-body">This BSSID is no longer in the current scan.</p>}
  </dialog>
}

function SignalHistory({ history, scan, thresholds, selected, select }: LiveProps & { selected: string; select: (key: string) => void }) {
  const timeline = useMemo(() => {
    // Scan responses round Unix time to milliseconds; history retains sub-ms precision.
    const byTime = new Map(history.map(entry => [Math.round(entry.timestamp * 1000), entry.aps]))
    if (scan) byTime.set(Math.round(scan.timestamp_unix * 1000), scan.aps)
    return [...byTime].sort(([a], [b]) => a - b)
  }, [history, scan])
  const networks = new Map<string, AP>()
  for (const [, aps] of timeline) for (const ap of aps) networks.set(identity(ap), ap)
  const key = selected || networks.keys().next().value
  const active = key && networks.get(key)
  return <section className="panel stack">
    <div className="toolbar live-history">
      <h3>RSSI history</h3>
      <select aria-label="History BSSID" value={key ?? ''} disabled={!networks.size} onChange={event => select(event.target.value)}>
        {!active && <option value={key ?? ''}>No samples for this BSSID</option>}
        {[...networks].map(([id, ap]) => <option key={id} value={id}>{label(ap)} · {ap.band} · {ap.bssid}</option>)}
      </select>
    </div>
    {active ? <SignalPlot active={active} timeline={timeline} thresholds={thresholds} /> :
      <p>No RSSI readings available. Select another BSSID or wait for a scan.</p>}
  </section>
}

function SignalPlot({ active, timeline, thresholds }: { active: AP; timeline: [number, AP[]][]; thresholds: Thresholds }) {
  const samples = timeline.map(([time, aps]) => ({
    time, rssi: aps.find(ap => ap.band === active.band && ap.bssid === active.bssid)?.rssi_dbm,
  }))
  const values = samples.flatMap(sample => sample.rssi == null ? [] : [sample.rssi])
  if (!values.length) return <p>No RSSI readings available for this BSSID.</p>
  const start = samples[0].time, end = samples[samples.length - 1].time
  const min = Math.min(...values), max = Math.max(...values)
  const low = Math.floor(Math.min(min, thresholds.rssi, -90) / 10) * 10
  const high = Math.ceil(Math.max(max, thresholds.rssi, -30) / 10) * 10
  const y = (rssi: number) => (high - rssi) * 100 / (high - low)
  const ticks = Array.from({ length: (high - low) / 10 + 1 }, (_, index) => low + 10 * index)
  let line = '', points = '', connected = false
  for (const { time, rssi } of samples) {
    if (rssi == null) { connected = false; continue }
    const x = end === start ? 50 : 100 * (time - start) / (end - start)
    const xy = `${x.toFixed(3)} ${y(rssi).toFixed(3)}`
    line += `${connected ? 'L' : 'M'}${xy}`
    points += `M${xy}l0.001 0`
    connected = true
  }
  return <>
      <div className="row live-summary">
        <strong>{values.length} readings</strong><span>Min {min} dBm</span><span>Max {max} dBm</span>
        <span>Latest scan: {unit(samples.at(-1)?.rssi, ' dBm')}</span><span className="live-limit">Target ≥ {thresholds.rssi} dBm</span>
      </div>
      <div className="live-chart" role="img" aria-label={`${label(active)} RSSI in dBm, ${min} to ${max}. Readings listed below.`}>
        {ticks.map(tick => <div key={tick} className="live-tick" style={{ top: `${y(tick)}%` }}><span>{tick}</span></div>)}
        <div className="live-target" style={{ top: `${y(thresholds.rssi)}%` }} />
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          <path d={line} vectorEffect="non-scaling-stroke" strokeWidth="2" />
          <path d={points} vectorEffect="non-scaling-stroke" strokeWidth="5" />
        </svg>
        <div className="live-time">{start !== end && <span>{clock.format(start)}</span>}<span>{clock.format(end)}</span></div>
      </div>
      <p className="muted">Local time · {values.length === 1 ? 'One observation so far.' : 'Gaps indicate scans without this BSSID.'}</p>
      <details><summary>Scan readings</summary>
        <Table name="RSSI samples" columns={['Local time', 'RSSI (dBm)']}>
          {samples.map(sample => <tr key={sample.time}><td>{new Date(sample.time).toLocaleString()}</td><td>{sample.rssi ?? 'Not observed'}</td></tr>)}
        </Table>
      </details>
  </>
}

export default function Live({ scan, history, thresholds, initialTab }: LiveProps & { initialTab: LiveTab }) {
  const [tab, setTab] = useState<LiveTab>(initialTab)
  const [inspected, setInspected] = useState('')
  const [selected, setSelected] = useState('')
  const tablist = useRef<HTMLDivElement>(null)
  const id = useId()
  const needGroups = !!inspected || tab === 'Physical APs' || tab === 'Channel Analyzer'
  const groups = useMemo(() => scan && needGroups ? groupRadios(scan.aps) : [], [scan?.aps, needGroups])
  const inspect = (ap: AP) => setInspected(identity(ap))
  function activate(index: number) {
    setTab(tabs[index])
    tablist.current?.querySelectorAll('button')[index].focus()
  }
  function showHistory(ap: AP) {
    setSelected(identity(ap))
    setInspected('')
    setTab('Signal History')
    requestAnimationFrame(() => tablist.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus())
  }
  const needsAPs = tab === 'Access Points' || tab === 'Physical APs' || tab === 'Security & Capabilities'
  return <div className="live stack">
    <div className="live-tabs" role="tablist" aria-label="Live analyzer views" ref={tablist}>
      {tabs.map((name, index) => <button type="button" key={name} role="tab" aria-selected={name === tab}
        id={`${id}-${index}`} aria-controls={`${id}-panel`} tabIndex={name === tab ? 0 : -1}
        onClick={() => setTab(name)} onKeyDown={event => {
          const keys: Record<string, number> = { ArrowLeft: (index + tabs.length - 1) % tabs.length,
            ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 }
          const target = keys[event.key]
          if (target != null) { event.preventDefault(); activate(target) }
        }}>{name}</button>)}
    </div>
    <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tabs.indexOf(tab)}`} tabIndex={0}>
      {tab === 'Signal History' ? <SignalHistory history={history} scan={scan} thresholds={thresholds} selected={selected} select={setSelected} /> :
        !scan ? <p className="panel" role="status">Waiting for a scan from the sensor…</p> :
        needsAPs && !scan.aps.length ? <p className="panel">No access points in this scan. Check the scan interface in Settings.</p> :
        tab === 'Physical APs' ? <PhysicalAPs groups={groups} inspect={inspect} /> :
        tab === 'Clients' ? <Clients scan={scan} /> :
        tab === 'Channel Analyzer' ? <ChannelAnalyzer scan={scan} groups={groups} thresholds={thresholds} /> :
        <AccessPoints aps={scan.aps} thresholds={thresholds} inspect={inspect} security={tab === 'Security & Capabilities'} />}
    </div>
    {inspected && <Inspector ap={scan?.aps.find(ap => identity(ap) === inspected)} groups={groups}
      close={() => setInspected('')} showHistory={showHistory} />}
  </div>
}
