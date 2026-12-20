import { useEffect, useState } from 'react'
import { Activity, RefreshCcw, Trash2, UserPlus } from 'lucide-react'
import type { User, TestResult, Thresholds } from './types'
import { api } from './api'

type Link = { name: string; up: boolean; ipv4: string | null; wireless: boolean }
type Calibration = {
  reference: string
  reference_dbm: number
  measured_dbm: number
  offset_db: number
  by: string
  at: number
}
export type Config = {
  thresholds: Thresholds
  interval: number
  target: string
  interface: string
  interfaces: Link[]
  radios: { iface: string; phy: string; radio_id?: string | null; bands: string[]; monitor: boolean; channels: number[] }[]
  calibrations?: Record<string, Calibration>
  passive?: boolean
  uptime: number
  free: number
  total: number
}
const rules: Record<keyof Thresholds, [string, number, number]> = {
  rssi: ['Primary minimum · dBm', -110, -20],
  secondary: ['Secondary minimum · dBm', -110, -20],
  snr: ['Minimum SNR · dB', 0, 100],
  utilization: ['Max utilization · %', 0, 100],
  latency: ['Max latency · ms', 0.1, 60000],
  loss: ['Max packet loss · %', 0, 100],
  throughput: ['Min throughput · Mbps', 0, 100000],
}
function CalibrationPanel({
  config,
  admin,
  refresh,
}: {
  config: Config
  admin: boolean
  refresh: () => Promise<void>
}) {
  const [status, notify] = useState('')
  const [busy, setBusy] = useState(false)
  const radios = new Map<string, string[]>()
  for (const r of config.radios) {
    if (!r.radio_id) continue
    const entries = radios.get(r.radio_id)
    if (entries) entries.push(r.iface)
    else radios.set(r.radio_id, [r.iface])
  }
  const profiles = config.calibrations ?? {}
  async function update(id: string, input?: FormData) {
    setBusy(true)
    notify('')
    try {
      const route = `/api/calibrations/${encodeURIComponent(id)}`
      if (input) {
        await api(route, {
          method: 'PUT',
          body: JSON.stringify({
            reference: input.get('reference'),
            measured_dbm: Number(input.get('measured_dbm')),
            reference_dbm: Number(input.get('reference_dbm')),
          }),
        })
      } else {
        await api(route, { method: 'DELETE' })
      }
      await refresh()
      notify(`Calibration ${input ? 'saved' : 'cleared'} for ${id}. Existing samples are unchanged.`)
    } catch (e) {
      notify((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel stack">
      <h2>RSSI calibration</h2>
      <p>
        Compare the same transmitter at the same position and time. Use the radio’s raw reading,
        not its corrected value. The correction is reference minus raw (up to ±20 dB).
        Stop collection before making changes.
      </p>
      <small>
        Each physical radio uses one correction for all bands and interfaces. New samples keep the raw
        reading, correction and reference. Noise measurements are unchanged.
      </small>
      {(!radios.size || config.radios.some((r) => !r.radio_id)) && (
        <p>Calibration requires a radio with a readable permanent hardware address.</p>
      )}
      {[...new Set([...radios.keys(), ...Object.keys(profiles)])].map((id) => {
        const profile = profiles[id]
        const names = radios.get(id)
        return (
          <div className="stack" key={id}>
            <h3>{names?.join(' / ') || 'Disconnected'} · {id}</h3>
            {profile ? (
              <p>
                <b>{profile.offset_db > 0 ? '+' : ''}{profile.offset_db} dB</b> · {profile.reference} ·{' '}
                {profile.measured_dbm} → {profile.reference_dbm} dBm
                <br />
                <small>Saved by {profile.by} · {new Date(profile.at * 1000).toLocaleString()}</small>
              </p>
            ) : <small>Uncalibrated · raw readings</small>}
            {admin && (
              <form
                key={profile?.at ?? 'new'}
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault()
                  void update(id, new FormData(e.currentTarget))
                }}
              >
                {names && (
                  <div className="grid">
                    <label className="field">
                      Reference instrument or source
                      <input name="reference" required maxLength={100} defaultValue={profile?.reference} />
                    </label>
                    <label className="field">
                      Raw radio reading · dBm
                      <input type="number" name="measured_dbm" required min={-120} max={0} step="0.01" />
                    </label>
                    <label className="field">
                      Reference reading · dBm
                      <input type="number" name="reference_dbm" required min={-120} max={0} step="0.01" />
                    </label>
                  </div>
                )}
                <div className="row">
                  {names && <button disabled={busy}>Save calibration</button>}
                  {profile && (
                    <button type="button" disabled={busy} onClick={() => {
                      if (confirm(`Return ${id} to raw RSSI readings?`)) void update(id)
                    }}>
                      Clear calibration
                    </button>
                  )}
                </div>
              </form>
            )}
          </div>
        )
      })}
      {status && <div className="notice" role="status">{status}</div>}
    </section>
  )
}

export function Settings({
  user,
  config,
  refresh,
}: {
  user: User
  config: Config
  refresh: () => Promise<void>
}) {
  const [form, setForm] = useState(config)
  const [users, setUsers] = useState<User[]>([])
  const [status, notify] = useState('')
  const [busy, setBusy] = useState(false)
  const admin = user.role === 'admin'
  const load = async () => setUsers(await api<User[]>('/api/users'))
  useEffect(() => {
    if (admin) load().catch((e) => notify(e.message))
  }, [admin])
  useEffect(() => {
    setForm(config)
  }, [config.thresholds, config.interval, config.interface, config.target])
  async function action(fn: () => Promise<unknown>, message: string) {
    setBusy(true)
    notify('')
    try {
      await fn()
      notify(message)
    } catch (e) {
      notify((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="stack">
      <section className="panel stack">
        <div className="toolbar">
          <h2>Device & interfaces</h2>
          <button onClick={() => action(refresh, 'Refreshed from sensor.')} disabled={busy}>
            <RefreshCcw />
            Refresh
          </button>
        </div>
        <div className="grid">
          <div>
            <h3>Radio assignment</h3>
            {config.radios.map((r) => (
              <p key={r.iface}>
                <b>{r.iface}</b> · {r.phy} · {r.bands.join(' / ')} · {r.channels.length} channels
              </p>
            ))}
            <small>
              Interfaces sharing one PHY use the same radio. Roles follow the sensor’s hardware binding.
            </small>
          </div>
          <div>
            <h3>Network</h3>
            {config.interfaces.map((l) => (
              <p key={l.name}>
                <b>{l.name}</b> · {l.wireless ? 'Wi-Fi' : 'Wired'} · {l.ipv4 || 'No address'} ·{' '}
                {l.up ? 'Up' : 'Down'}
              </p>
            ))}
          </div>
          <div>
            <h3>Service</h3>
            <p>Uptime · {Math.floor(config.uptime / 60)} min</p>
            <p>
              {(config.free / 2 ** 30).toFixed(1)} / {(config.total / 2 ** 30).toFixed(1)} GiB free
            </p>
            <p>
              {window.isSecureContext
                ? 'Secure context'
                : 'Use trusted HTTPS or localhost to install this app.'}
            </p>
          </div>
        </div>
      </section>
      {status && (
        <div className="notice" role="status">
          {status}
        </div>
      )}
      <form
        className="panel stack"
        onSubmit={(e) => {
          e.preventDefault()
          action(async () => {
            const { thresholds, interval, interface: iface, target } = form
            await api('/api/settings', {
              method: 'PUT',
              body: JSON.stringify({ thresholds, interval, interface: iface, target }),
            })
            await refresh()
          }, 'Settings saved. Existing surveys keep their own thresholds.')
        }}
      >
        <fieldset className="stack" disabled={!admin || busy}>
          <h2>Radio & network tests</h2>
          {config.passive && (
            <p className="notice">Passive mode sends no survey probes. Change radio mode to enable active tests.</p>
          )}
          <div className="grid">
            <label className="field">
              Pause between scans · seconds
              <input
                type="number"
                required
                min="0.5"
                max="30"
                step="0.1"
                value={form.interval}
                onChange={(e) => setForm({ ...form, interval: e.target.valueAsNumber })}
              />
            </label>
            <label className="field">
              Authorized iPerf3 server · LAN IPv4
              <input
                disabled={config.passive}
                placeholder="Not configured"
                value={form.target}
                onChange={(e) => setForm({ ...form, target: e.target.value.trim() })}
              />
            </label>
            <label className="field">
              Test interface
              <select
                disabled={config.passive}
                value={form.interface}
                onChange={(e) => setForm({ ...form, interface: e.target.value })}
              >
                <option value="">Disabled</option>
                {config.interfaces.map((l) => (
                  <option key={l.name} value={l.name}>
                    {l.name} · {l.wireless ? 'Wi-Fi' : 'Wired'} · {l.ipv4 || 'offline'}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <small>
            Use a separate authorized LAN host running iperf3 -s on TCP 5201. A wired test is not a Wi-Fi
            measurement. For active Wi-Fi tests use a connected wireless interface with its own IPv4
            address. At collection start, a separate connected Wi-Fi client can supply its actual
            association. In Monitor Only, join Wi-Fi on wlan0 first to sample the connected AP
            without running a scan. Normal client traffic may still transmit.
          </small>
          <h2>Acceptance thresholds</h2>
          <small>Applied to new surveys and live indicators. Tune to your site requirements.</small>
          <div className="grid">
            {(Object.keys(rules) as (keyof Thresholds)[]).map((k) => {
              const [label, min, max] = rules[k]
              return (
                <label key={k} className="field">
                  {label}
                  <input
                    type="number"
                    required
                    min={min}
                    max={max}
                    step="any"
                    value={form.thresholds[k]}
                    onChange={(e) =>
                      setForm({ ...form, thresholds: { ...form.thresholds, [k]: e.target.valueAsNumber } })
                    }
                  />
                </label>
              )
            })}
          </div>
          {admin ? (
            <div>
              <button className="primary">Save settings</button>
            </div>
          ) : (
            <small>Administrator access is required to edit settings.</small>
          )}
        </fieldset>
      </form>
      <CalibrationPanel {...{ config, admin, refresh }} />
      {admin && (
        <section className="panel stack">
          <h2>Team access</h2>
          <p>
            Viewers can read and export. Surveyors can also edit and delete surveys and run tests. Admins
            manage the sensor and accounts.
          </p>
          {users.map((u) => (
            <div key={u.username} className="toolbar">
              <span>
                {u.username} · {u.role}
              </span>
              {u.username !== user.username && (
                <button
                  className="danger"
                  disabled={busy}
                  onClick={() => {
                    if (confirm(`Remove ${u.username} and revoke all their sessions?`))
                      action(async () => {
                        await api(`/api/users/${encodeURIComponent(u.username)}`, { method: 'DELETE' })
                        await load()
                      }, 'Access revoked.')
                  }}
                >
                  <Trash2 />
                  Remove
                </button>
              )}
            </div>
          ))}
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              const el = e.currentTarget
              const values = Object.fromEntries(new FormData(el))
              action(async () => {
                await api('/api/users', { method: 'POST', body: JSON.stringify(values) })
                el.reset()
                await load()
              }, 'Account created.')
            }}
          >
            <label className="field">
              Username
              <input name="username" autoComplete="off" required maxLength={40} />
            </label>
            <label className="field">
              New password
              <input
                type="password"
                minLength={12}
                name="password"
                autoComplete="new-password"
                placeholder="12+ characters"
                required
              />
            </label>
            <label className="field">
              Role
              <select name="role">
                <option>viewer</option>
                <option>surveyor</option>
                <option>admin</option>
              </select>
            </label>
            <button disabled={busy}>
              <UserPlus />
              Add user
            </button>
          </form>
        </section>
      )}
    </div>
  )
}
export function Network({
  config,
  user,
  results,
  run,
  configure,
}: {
  config: Config
  user: User
  results: TestResult[]
  run: () => Promise<TestResult>
  configure: () => void
}) {
  const [running, setRunning] = useState(false),
    [error, setError] = useState('')
  const link = config.interfaces.find((l) => l.name === config.interface)
  const enabled = !config.passive && link?.up && link.ipv4 && config.target
  const show = (value: number | null) => (value == null ? '—' : value.toFixed(2))
  return (
    <div className="stack">
      <section className="panel stack">
        <h2>Active network test</h2>
        <p>
          Five ICMP probes and a five-second TCP upload. This uses real bandwidth. Results describe only the
          selected path.
        </p>
        <div className="row">
          <span className="badge">
            {link
              ? `${link.wireless ? 'Wi-Fi' : 'Wired'} · ${link.name} → ${config.target || 'No server'}`
              : 'No interface selected'}
          </span>
          <button onClick={configure}>Configure</button>
          <button
            className="primary"
            disabled={!enabled || user.role === 'viewer' || running}
            onClick={async () => {
              setRunning(true)
              setError('')
              try {
                await run()
              } catch (e) {
                setError((e as Error).message)
              } finally {
                setRunning(false)
              }
            }}
          >
            <Activity />
            {running ? 'Measuring…' : 'Run test'}
          </button>
        </div>
        {config.passive && (
          <p className="notice" role="status">Active tests are disabled in passive mode. Change radio mode first.</p>
        )}
        {!enabled && !config.passive && (
          <p className="muted">
            Select an active interface with an IPv4 address and a separate authorized iPerf3 server in
            Settings.
          </p>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </section>
      <section className="panel stack">
        <h2>Recent measurements</h2>
        {!results.length ? (
          <p>No tests recorded.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  {[
                    'Measured',
                    'Interface',
                    'Destination',
                    'Latency (ms)',
                    'Loss (%)',
                    'Upload (Mbps)',
                    'Notes',
                  ].map((v) => (
                    <th key={v}>{v}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {results.map((r) => (
                  <tr key={r.timestamp}>
                    <td>{new Date(r.timestamp * 1000).toLocaleString()}</td>
                    <td>{r.interface}</td>
                    <td>{r.target}</td>
                    <td>{show(r.latency_ms)}</td>
                    <td>{show(r.loss_pct)}</td>
                    <td>{show(r.throughput_mbps)}</td>
                    <td>{r.error || 'Complete'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
