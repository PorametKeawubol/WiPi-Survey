import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity,
  DraftingCompass,
  ClipboardCheck,
  FileText,
  ChartNoAxesCombined,
  ChevronRight,
  FileChartColumn,
  Layers,
  LayoutDashboard,
  LogOut,
  MapPinned,
  Settings2,
  Menu,
  PanelLeft,
  Radio,
  Router,
  UserRound,
  TriangleAlert,
} from 'lucide-react'
import { api } from './api'
import { mayLeaveSurvey } from './useSurveyDraft'
import Overview from './Overview'
import type { LiveTab } from './Live'
import type { User, Survey, SurveyInfo, Scan, HistoryEntry, TestResult } from './types'
import { Settings, Network, type Config } from './Settings'
import './base.css'
const Walk = lazy(() => import('./Walk')),
  Maps = lazy(() => import('./Maps')),
  Live = lazy(() => import('./Live')),
  Reports = lazy(() => import('./Reports')),
  Professional = lazy(() => import('./Professional')),
  Designer = lazy(() => import('./Designer')),
  Enterprise = lazy(() => import('./Enterprise'))
const sections = [
  ['Overview', LayoutDashboard],
  ['Live analyzer', ChartNoAxesCombined],
  ['Site survey', MapPinned],
  ['Heatmaps', Layers],
  ['Network tests', Activity],
  ['Reports', FileChartColumn],
  ['Settings', Settings2],
  ['Validation', ClipboardCheck],
  ['Design', DraftingCompass],
  ['Client report', FileText],
] as const

type Session = { setup: boolean; user: User | null }
type Health = {
  server_time: number
  field_clock: boolean
  scanning: boolean
  mode: 'scan' | 'monitor' | 'full' | 'passive'
  link_interface?: string | null
  band: string
  status: string
  error: string | null
  hostname: string
  interface: string
  monitor_interface: string | null
  monitor_active: boolean
  last_scan_age_ms: number | null
  regdomain: string
}
const radioModes = { full: 'Scan + Monitor', scan: 'Scan only', monitor: 'Monitor only', passive: 'Passive RF' }
type RadioOptions = Partial<Record<Health['mode'], string[]>>
const groups = [
  { label: 'Monitor', pages: [0, 1, 4] },
  { label: 'Survey', pages: [2, 3, 7, 8] },
  { label: 'Deliver', pages: [5, 9] },
  { label: 'System', pages: [6] },
]

function Brand() {
  return <span className="identity"><img src="/mark.svg" alt="" /><span>WiPi <span>Survey</span></span></span>
}

function Workspace({ user, end }: { user: User; end: () => void }) {
  const [page, setPage] = useState(0),
    [collapsed, collapse] = useState(false),
    [expanded, expand] = useState(false),
    [initialTab, setInitialTab] = useState<LiveTab>('Access Points'),
    [problem, notify] = useState(''),
    [settings, setConfig] = useState<Config | null>(null)
  const [scan, setScan] = useState<Scan | null>(null),
    [history, setHistory] = useState<HistoryEntry[]>([]),
    [health, setHealth] = useState<Health | null>(null)
  const [survey, setSurvey] = useState<Survey | null>(null),
    [surveys, list] = useState<SurveyInfo[]>([]),
    [results, tests] = useState<TestResult[]>([])
  const [changingRadio, setChangingRadio] = useState(false)
  const [radioError, setRadioError] = useState('')
  const clockError = health ? Math.round(Date.now() / 1000 - health.server_time) : 0
  async function syncClock() {
    if (!confirm(`Use this device’s time (${new Date().toLocaleString()}) for all new survey records until the Pi service restarts? Existing records will not change.`)) return
    setChangingRadio(true)
    setRadioError('')
    try {
      setHealth(await api<Health>('/api/clock', { method: 'POST', body: JSON.stringify({ unix: Date.now() / 1000 }) }))
    } catch (e) {
      setRadioError((e as Error).message)
    } finally {
      setChangingRadio(false)
    }
  }
  const passive = health?.mode === 'passive'
  const config = useMemo(() => settings && { ...settings, passive }, [settings, passive])
  const mode = health?.mode ?? 'full'
  const modeName = radioModes[mode]
  const [options, setOptions] = useState<RadioOptions>({})
  async function configureRadio(nextMode: string, band = 'auto') {
    setChangingRadio(true)
    setRadioError('')
    try {
      const query = new URLSearchParams({ mode: nextMode, band })
      setHealth(await api<Health>(`/api/radios/configure?${query}`, { method: 'POST' }))
    } catch (e) {
      setRadioError((e as Error).message)
    } finally {
      setChangingRadio(false)
    }
  }
  const radioLabel = `${modeName}${health?.band && health.band !== 'auto' ? ` · ${health.band} GHz` : ''}`
  async function changeRadio(start: boolean) {
    if (start && !window.confirm(`Start ${radioLabel} on this Pi? Confirm that you have permission at this site. Collection continues until stopped or the service restarts.`)) return
    setChangingRadio(true)
    setRadioError('')
    try {
      const query = new URLSearchParams({ approved: 'true', expected_mode: mode, expected_band: health?.band ?? 'auto' })
      const next = await api<Health>(start ? `/api/radios/start?${query}` : '/api/radios/stop', { method: 'POST' })
      setHealth(next)
      if (!next.scanning) {
        setScan(null)
        setHistory([])
      }
    } catch (e) {
      setRadioError((e as Error).message)
    } finally {
      setChangingRadio(false)
    }
  }
  const selected = useRef<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const menu = useRef<HTMLButtonElement>(null)
  const goto = useCallback((next: number, tab: LiveTab = 'Access Points') => {
    if (!mayLeaveSurvey()) return
    setPage(next)
    setInitialTab(tab)
    expand(false)
    requestAnimationFrame(() => {
      window.scrollTo(0, 0)
      heading.current?.focus({ preventScroll: true })
    })
  }, [])
  const refresh = useCallback(async () => {
    setConfig(await api<Config>('/api/settings'))
  }, [])
  const init = useCallback(async () => {
    notify('')
    try {
      const [index, recent, records] = await Promise.all([
        api<{ surveys: SurveyInfo[] }>('/api/surveys'),
        api<HistoryEntry[]>('/api/history'),
        api<TestResult[]>('/api/tests'),
        api<RadioOptions>('/api/radios/options').then(setOptions).catch(e => setRadioError(e.message)),
        refresh(),
      ])
      list(index.surveys)
      tests(records)
      setHistory(recent)
    } catch (e) {
      notify((e as Error).message)
    }
  }, [refresh])
  useEffect(() => {
    void init()
    let active = true
    const status = async () => {
      try {
        const h = await api<Health>('/api/health')
        if (!active) return
        setHealth(h)
        if (!h.scanning || h.status !== 'ok' || h.last_scan_age_ms === null || h.last_scan_age_ms > 46000) setScan(null)
      } catch {
        if (active) {
          setHealth(null)
          setScan(null)
        }
      }
    }
    void status()
    const interval = window.setInterval(status, 10000)
    const stream = new EventSource('/api/stream')
    stream.addEventListener('paused', () => {
      setScan(null)
      setHistory([])
      void status()
    })
    stream.addEventListener('scan', (e) => {
      const next: Scan = JSON.parse(e.data)
      setScan(next)
      setHealth(prev => prev && !prev.scanning ? { ...prev, scanning: true } : prev)
      setHistory((previous) => [
        ...previous.filter((h) => h.timestamp < next.timestamp_unix).slice(-179),
        {
          timestamp: next.timestamp_unix,
          aps: next.aps.map(({ bssid, ssid, band, channel, rssi_dbm }) => ({
            bssid,
            ssid,
            band,
            channel,
            rssi_dbm,
          })),
        },
      ])
    })
    stream.onerror = () => {
      setScan(null)
      void status()
    }
    return () => {
      active = false
      stream.close()
      clearInterval(interval)
    }
  }, [init])
  const select = useCallback(async (id: string | null) => {
    if (!mayLeaveSurvey()) return
    const chosen = id ? await api<Survey>(`/api/surveys/${encodeURIComponent(id)}`) : null
    selected.current = id
    setSurvey(chosen)
  }, [])
  const save = useCallback(async (s: Survey) => {
    const saved = await api<Survey>('/api/surveys', { method: 'POST', body: JSON.stringify(s) })
    const { points, walls, doors, windows, floorplan_jpeg_b64, design, ...summary } = saved
    list((prev) => [{ ...summary, point_count: points.length }, ...prev.filter((i) => i.id !== saved.id)])
    if (s.revision === 0 || selected.current === saved.id) {
      selected.current = saved.id
      setSurvey(saved)
    }
    return saved
  }, [])
  const remove = useCallback(
    async (s: Survey) => {
      await api(`/api/surveys/${encodeURIComponent(s.id)}?revision=${s.revision}`, { method: 'DELETE' })
      list((prev) => prev.filter((i) => i.id !== s.id))
      if (s.id === selected.current) await select(null)
    },
    [select],
  )
  const runTest = useCallback(async () => {
    const result = await api<TestResult>('/api/test', { method: 'POST' })
    tests((prev) => [result, ...prev].slice(0, 100))
    return result
  }, [])
  const startSurvey = useCallback(() => goto(2), [goto]),
    openMaps = useCallback(() => goto(3), [goto])
  const session = { survey, surveys, select }
  const online = scan && health?.status === 'ok'
  const Tool = page === 7 ? Professional : page === 8 ? Designer : Enterprise
  return (
    <div className={`workspace${collapsed ? ' collapsed' : ''}${expanded ? ' expanded' : ''}`}
      onKeyDown={event => {
        if (expanded && event.key === 'Escape') { expand(false); menu.current?.focus() }
      }}>
      <div className="mobileBrand">
        <button ref={menu} aria-label="Navigation menu" aria-controls="navigation" aria-expanded={expanded}
          onClick={() => expand(!expanded)}><Menu /></button>
        <Brand />
        <small>{health?.hostname}</small>
      </div>
      <aside className="shellNav" id="navigation">
        <div className="brandRow">
          <Brand />
          <button aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'} title={collapsed ? 'Expand navigation' : 'Collapse navigation'}
            onClick={() => collapse(!collapsed)}><PanelLeft /></button>
        </div>
        <nav aria-label="Main">
          {groups.map(group => <div className="navGroup" key={group.label}>
            <span>{group.label}</span>
            {group.pages.map(i => {
              const [label, Icon] = sections[i]
              return <button key={label} title={label} aria-label={label} aria-current={page === i ? 'page' : undefined}
                onClick={() => i === page ? expand(false) : goto(i)}><Icon /><span>{label}</span></button>
            })}
          </div>)}
        </nav>
        <div className="device">
          <strong><Router /> {health?.hostname || 'No sensor'}</strong>
          <dl>
            <dt>Scan</dt><dd>{health?.interface || '—'}</dd>
            <dt>Monitor</dt><dd>{health?.monitor_active ? health.monitor_interface : 'Offline'}</dd>
          </dl>
        </div>
      </aside>
      <main className="workspaceMain">
        <header className="shellHeader">
          <div className="sectionPath">
            <span>{groups.find(g => g.pages.includes(page))?.label}</span>
            <ChevronRight />
            <h1 tabIndex={-1} ref={heading}>{sections[page][0]}</h1>
          </div>
          <div className="sessionControls">
            <span className="sensorState"><i className={online ? 'up' : ''} />
              {health?.scanning === false ? 'Scan off' : health?.mode === 'monitor' ? (health.monitor_active ? 'Monitoring' : 'Monitor unavailable') : online ? 'Live' : health?.error ? 'Scan error' : 'Waiting'}
            </span>
            <span className="sessionName"><UserRound /><bdi>{user.username}</bdi><small>{user.role}</small></span>
            <button title="Sign out" aria-label="Sign out"
              onClick={async () => {
                if (!mayLeaveSurvey()) return
                try {
                  await api('/api/logout', { method: 'POST' })
                  end()
                } catch (e) {
                  notify((e as Error).message)
                }
              }}><LogOut /></button>
          </div>
        </header>
        {health && (page === 0 || page === 1 || page === 2 || page === 6) && (
          <div className="panel toolbar radioControl">
            <span><strong>{radioLabel}</strong> · {health.scanning
              ? passive ? 'Listening · active tests disabled' : mode === 'scan' ? 'Scan enabled' :
                `${mode === 'full' ? 'Scan enabled · ' : ''}Monitor ${health.monitor_active ? 'active' : 'unavailable'}${health.link_interface ? ` · Client ${health.link_interface}` : ''}`
              : 'Off · Site permission required before starting'}</span>
            {!health.scanning && user.role !== 'viewer' && Object.keys(options).length > 0 && <div className="row">
              <select aria-label="Radio mode" value={mode} disabled={changingRadio}
                onChange={event => void configureRadio(event.target.value)}>
                {(Object.keys(radioModes) as Health['mode'][]).map(key =>
                  <option key={key} value={key} disabled={!options[key]?.length}>{radioModes[key]}</option>)}
              </select>
              <select aria-label="Radio band" value={health.band} disabled={changingRadio || !options[mode]?.length}
                onChange={event => void configureRadio(mode, event.target.value)}>
                {options[mode]?.map(band => <option value={band} key={band}>{band === 'auto' ? 'Auto band' : `${band} GHz`}</option>)}
              </select>
            </div>}
            {user.role !== 'viewer' && <button disabled={changingRadio}
              className={health.scanning ? '' : 'primary'} onClick={() => void changeRadio(!health.scanning)}>
              <Radio />{changingRadio ? 'Updating…' : health.scanning ? 'Stop collection' : 'Start collection'}
            </button>}
          </div>
        )}
        {radioError && <p className="error" role="alert">{radioError}</p>}
        {problem && (
          <div role="alert" className="notice row">
            {problem}
            <button onClick={init}>Retry</button>
          </div>
        )}
        {health?.error && <p className="error">{health.error}</p>}
        {health && Math.abs(clockError) > 300 ? (
          <div className="notice row" role="status"><TriangleAlert />
            Survey clock is {Math.round(Math.abs(clockError) / 60)} min {clockError > 0 ? 'behind' : 'ahead of'} this device.
            {user.role !== 'admin' ? ' Ask an administrator to sync before recording.' : health.scanning
              ? ' Stop collection to sync time.' : <button disabled={changingRadio} onClick={() => void syncClock()}>Sync survey time</button>}
          </div>
        ) : health?.field_clock && <small role="status">Survey time synced from a field device until the service restarts.</small>}
        <Suspense fallback={<p role="status">Opening workspace…</p>}>
          {!config && !problem && <p className="panel row" role="status"><Radio /> Connecting to sensor…</p>}
          {config && (
            <>
              {page === 0 && (
                <Overview
                  {...{ scan, history, config, surveys, goto }}
                  open={(s) =>
                    select(s.id)
                      .then(openMaps)
                      .catch((e) => notify(e.message))
                  }
                />
              )}
              {page === 1 && <Live {...{ scan, history, initialTab }} thresholds={config.thresholds} />}
              {page === 2 && (
                <Walk
                  {...session}
                  {...{ save, remove, user, runTest, openMaps, passive }}
                  thresholds={config.thresholds}
                />
              )}
              {page === 3 && <Maps {...session} startSurvey={startSurvey} canAlign={user.role !== 'viewer'} />}
              {page === 4 && (
                <Network {...{ config, user, results }} run={runTest} configure={() => goto(6)} />
              )}
              {page === 5 && <Reports {...session} startSurvey={startSurvey} />}
              {page === 6 && <Settings {...{ config, user, refresh }} />}
              {page >= 7 && <div className="stack">
                <div className="panel toolbar surveyPicker">
                  <label className="field">Survey / floor
                    <select style={{maxWidth: '75vw'}} value={survey?.id ?? ''}
                      onChange={event => void select(event.target.value || null).catch(e => notify(e.message))}>
                      <option value="">Choose a survey</option>
                      {surveys.map(s => <option value={s.id} key={s.id}>
                        {s.project} / {s.site} / {s.building} / {s.floor} · {s.name}
                      </option>)}
                    </select>
                  </label>
                  <button onClick={startSurvey}>Site survey</button>
                  {survey && <small>Revision {survey.revision} · {survey.points.length} points</small>}
                </div>
                {survey ? <Tool key={survey.id} {...{survey, surveys, save}} canEdit={user.role !== 'viewer'} />
                  : <p>Select a floor above or create a floor in Site survey. Design does not require scan data.</p>}
              </div>}
            </>
          )}
        </Suspense>
      </main>
    </div>
  )
}

function App() {
  const [session, set] = useState<Session | null>(null),
    [error, show] = useState(''),
    [busy, wait] = useState(false)
  const end = useCallback(() => set({ user: null, setup: false }), [])
  useEffect(() => {
    api<Session>('/api/session')
      .then(set)
      .catch(() => show('Cannot connect to the sensor. Check the LAN link and retry.'))
    window.addEventListener('expired', end)
    return () => window.removeEventListener('expired', end)
  }, [end])
  if (session?.user) return <Workspace user={session.user} end={end} />
  return (
    <main className="login">
      <section className="access">
      <div className="accessHeader"><Brand /><span>Network management</span></div>
      <form
        className="panel stack"
        onSubmit={async (e) => {
          e.preventDefault()
          show('')
          wait(true)
          try {
            const user = await api<User>(session?.setup ? '/api/setup' : '/api/login', {
              method: 'POST',
              body: JSON.stringify(Object.fromEntries(new FormData(e.currentTarget))),
            })
            set({ user, setup: false })
          } catch (e) {
            show((e as Error).message)
          } finally {
            wait(false)
          }
        }}
      >
        {!session ? (
          <p>{error || 'Connecting to sensor…'}</p>
        ) : (
          <>
            <h1>{session.setup ? 'Create administrator' : 'Sign in'}</h1>
            {session.setup && (
              <>
                <div className="setupHelp">
                  On the WLAN Pi, run this command for your one-time code:
                  <code>sudo cat /var/lib/wifi-survey/setup-code</code>
                </div>
                <label className="field">
                  Setup code
                  <input name="code" type="password" autoComplete="one-time-code" required />
                </label>
              </>
            )}
            <label className="field">
              Username
              <input name="username" autoComplete="username" required maxLength={40} />
            </label>
            <label className="field">
              Password
              <input
                type="password"
                name="password"
                required
                minLength={12}
                placeholder={session.setup ? 'At least 12 characters' : undefined}
                autoComplete={session.setup ? 'new-password' : 'current-password'}
              />
            </label>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <button className="primary" disabled={busy}>
              {session.setup ? 'Create administrator' : 'Sign in'}
              <ChevronRight />
            </button>
          </>
        )}
        {!session && error && (
          <button type="button" onClick={() => location.reload()}>
            Retry
          </button>
        )}
      </form>
      <div className="accessFooter"><Router /> <bdi>{location.host}</bdi></div>
      </section>
    </main>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('/sw.js')
    .catch(() => console.warn('Offline shell unavailable. Use trusted HTTPS.'))
}
