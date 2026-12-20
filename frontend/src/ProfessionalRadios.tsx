import { useState } from 'react'
import { Save } from 'lucide-react'
import { useSurveyDraft } from './useSurveyDraft'
import type { Design } from './types'
import type { Owner, Radio, Scope } from './professionalModel'

export const owners = { mine: 'My APs', neighbor: 'Neighbor APs', unknown: 'Unknown' }
const categories = Object.entries(owners).map(([key, label]) => <option key={key} value={key}>{label}</option>)

type Props = {
  radios: Radio[]
  ownership: Design['ownership']
  disabled: boolean
  save: (next: Design['ownership']) => Promise<boolean>
}

export default function ProfessionalRadios({ radios, ownership, disabled, save }: Props) {
  const [filter, setFilter] = useState<Scope>('all')
  const [search, setSearch] = useState('')
  const [changes, setChanges] = useState<Design['ownership']>({})
  const [limit, setLimit] = useState(50)
  const term = search.trim().toLowerCase()
  const matches = radios.filter(({ bssid, ap }) => (filter === 'all' || (ownership[bssid] ?? 'unknown') === filter) &&
    (!term || [bssid, ap?.ssid, ap?.ap_name, ap?.vendor].join(' ').toLowerCase().includes(term)))
  function assign(items: Radio[], owner: Owner) {
    const next = { ...changes }
    for (const { bssid } of items) {
      if ((ownership[bssid] ?? 'unknown') === owner) delete next[bssid]
      else next[bssid] = owner
    }
    setChanges(next)
  }
  const count = Object.keys(changes).length
  useSurveyDraft(count > 0)
  async function persist() {
    const next = { ...ownership, ...changes }
    if (await save(next)) setChanges({})
  }
  return <section className="panel stack">
    <div className="toolbar">
      <h2>AP ownership <span className="badge">{matches.length} / {radios.length} BSSIDs</span></h2>
      <div className="row">
        <input type="search" aria-label="Find a BSSID, SSID, name or vendor" placeholder="BSSID, SSID, name, vendor" value={search} onChange={e => { setSearch(e.target.value); setLimit(50) }} />
        <select aria-label="Saved AP classification" value={filter} onChange={e => { setFilter(e.target.value as Scope); setLimit(50) }}>
          <option value="all">All groups</option>{categories}
        </select>
      </div>
    </div>
    <small>Classify individual BSSIDs, not SSIDs or inferred devices. Search and network health use saved groups. Association records are never changed.</small>
    {!disabled && <div className="toolbar">
      <select value="" disabled={!matches.length} aria-label="Set group for all matches" onChange={e => {
        const owner = e.target.value as Owner
        if (matches.length === 1 || confirm(`Set all ${matches.length} matching BSSIDs to ${owners[owner]}?`)) assign(matches, owner)
      }}><option value="" disabled>Set group for all {matches.length} matches…</option>{categories}</select>
      <div className="row"><button disabled={!count} onClick={() => setChanges({})}>Discard changes</button>
        <button className="primary" disabled={!count} onClick={() => void persist()}><Save />Save groups ({count})</button>
      </div>
    </div>}
    {!matches.length ? <p>{radios.length ? 'No matching radios. Try another group or search.' : 'No radios recorded outside exclusions.'}</p> : <div className="scroll pro-scroll">
      <table>
        <thead><tr><th>BSSID</th><th>SSID / name</th><th>Band / channel</th><th>Peak RSSI</th><th>Associated captures</th><th>Group</th></tr></thead>
        <tbody>{matches.slice(0, limit).map(radio => {
          const { bssid, ap, peak, associations } = radio
          return <tr key={bssid}>
          <td><code>{bssid}</code></td><td>{ap ? ap.ssid || 'Hidden SSID' : 'Not in scan'}<br /><small>{ap?.ap_name || ap?.vendor}</small></td>
          <td>{ap ? `${ap.band} · Ch ${ap.channel || '?'}` : '—'}</td><td>{peak === null ? '—' : `${peak} dBm`}</td><td>{associations}</td>
          <td><select aria-label={`Ownership of ${bssid}`} disabled={disabled} value={changes[bssid] ?? ownership[bssid] ?? 'unknown'}
            onChange={e => assign([radio], e.target.value as Owner)}>{categories}</select></td>
          </tr>
        })}</tbody>
      </table>
      {matches.length > limit && <button onClick={() => setLimit(limit + 50)}>Show more radios</button>}
    </div>}
  </section>
}
