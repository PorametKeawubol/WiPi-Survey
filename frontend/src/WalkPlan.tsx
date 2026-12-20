import { useState } from 'react';
import { CircleStop, Redo2, Ruler, ScanLine, Undo2, Upload } from 'lucide-react';
import AutoWalls from './AutoWalls';
import { EditMaterial, WallMaterial, defaultWall } from './WallMaterial';
import { snap } from './wallEditor';
import { zoneAt } from './design';
import type { Point, Segment, Survey } from './types';
import { calibratedSize, hitSegment, kinds, message, resize } from './walkModel';
import type { Position, Selection } from './walkModel';
import { useWalkCapture } from './useWalkCapture';
import type { Recording } from './useWalkCapture';
import WalkCanvas from './WalkCanvas';
import { WalkHeatLayer } from './WalkHeat';
import WalkImport from './WalkImport';

const modes = {
  manual: 'Manual', continuous: 'Continuous', inspect: 'Inspect', scale: 'Calibrate',
  walls: 'Wall', doors: 'Door', windows: 'Window', edit: 'Edit lines',
  auto: 'Auto walls',
};
type Mode = keyof typeof modes;
type Change = { kind: Selection['kind']; before: Segment[]; after: Segment[] };
type PlanProps = Recording & { edit: boolean; saving: boolean; unsaved: boolean; passive: boolean };

function Inspector({ point, edit, busy, update }: {
  point: Point; edit: boolean; busy: boolean; update: (p: Point | null) => void;
}) {
  const { test } = point;
  return <div className="walk-inspector stack">
    <div className="toolbar">
      <strong>{new Date(point.timestamp * 1000).toLocaleString()} · Scan #{point.scan_id}</strong>
      <span>X {point.x.toFixed(2)} m · Z {point.z.toFixed(2)} m · {point.aps.length} BSSIDs</span>
    </div>
    {test && <div className="row">
      <strong>{test.target} · {test.interface}</strong>
      <span>{test.latency_ms ?? '—'} ms latency</span><span>{test.loss_pct ?? '—'}% loss</span>
      <span>{test.throughput_mbps ?? '—'} Mbps</span>
      {test.error && <span className="negative">{test.error}</span>}
    </div>}
    {edit ? <form className="row" onSubmit={event => {
      event.preventDefault();
      update({ ...point, note: String(new FormData(event.currentTarget).get('note')).trim() });
    }}>
      <label className="walk-select">Note <input name="note" defaultValue={point.note} maxLength={500} /></label>
      <button disabled={busy}>Save note</button>
      <button type="button" className="danger" disabled={busy} onClick={() => {
        if (confirm('Remove this measurement?')) update(null);
      }}>Delete point</button>
    </form> : point.note && <div>{point.note}</div>}
    {point.aps.length ? <div className="scroll walk-table" tabIndex={0} role="region" aria-label="Radios at this point">
      <table><thead><tr><th>SSID</th><th>BSSID</th><th>Band</th><th>Ch</th><th>RSSI (dBm)</th><th>SNR (dB)</th><th>Util. (%)</th></tr></thead>
        <tbody>{point.aps.map(ap => <tr key={ap.bssid}>
          <td>{ap.ssid || 'Hidden'}</td><td>{ap.bssid}</td><td>{ap.band}</td><td>{ap.channel}</td>
          <td>{ap.rssi_dbm}</td><td>{ap.mon_snr_db ?? '—'}</td><td>{ap.qbss_util_pct ?? ap.qbss_utilization_pct ?? '—'}</td>
        </tr>)}</tbody>
      </table>
    </div> : <span className="muted">No access points detected in this scan.</span>}
  </div>;
}

export default function WalkPlan(props: PlanProps) {
  const { survey, edit, saving, unsaved, persist, recording } = props;
  const { points } = survey;
  const [mode, setMode] = useState<Mode>(edit ? 'manual' : 'inspect');
  const [upload, setUpload] = useState(false);
  const [requested, setActive] = useState(false);
  const active = !props.passive && requested;
  const [anchor, setAnchor] = useState<Position>();
  const [end, setEnd] = useState<Position>();
  const [selected, setSelected] = useState<Selection>();
  const [redraw, setRedraw] = useState(false);
  const [past, setPast] = useState<Change[]>([]);
  const [future, setFuture] = useState<Change[]>([]);
  const [spec, setSpec] = useState(defaultWall);
  const [snapping, setSnapping] = useState(true);
  const [pointId, setPointId] = useState('');
  const [feedback, setFeedback] = useState('');
  const { phase, capture, stop, pin } = useWalkCapture(props, setPointId, setFeedback);
  const walk = mode === 'manual' || mode === 'continuous';
  const drawing = mode === 'walls' || mode === 'doors' || mode === 'windows';
  const point = points.find(p => p.id === pointId) ?? points.at(-1);
  const locked = recording || saving;
  const moving = recording && mode === 'continuous' && phase !== 'test';
  const disabled = !moving && (locked || (walk && unsaved) || !!end);
  const edited = selected && survey[selected.kind][selected.index];

  function switchTo(next: Mode) {
    if (Number.isNaN(spec.loss_db)) setSpec(defaultWall);
    setMode(next);
    setAnchor(undefined);
    setEnd(undefined);
    setSelected(undefined);
    setRedraw(false);
    setFeedback('');
    setUpload(false);
  }

  function saveLines(kind: Selection['kind'], after: Segment[]) {
    setPast([...past.slice(-39), { kind, before: survey[kind], after }]);
    setFuture([]);
    switchTo(mode === 'auto' ? 'edit' : mode);
    void persist({ ...survey, [kind]: after });
  }

  function replay(redo: boolean) {
    const change = (redo ? future : past).at(-1);
    if (!change) return;
    setPast(redo ? [...past, change] : past.slice(0, -1));
    setFuture(redo ? future.slice(0, -1) : [...future, change]);
    switchTo('edit');
    void persist({ ...survey, [change.kind]: redo ? change.after : change.before });
  }

  function changeLine(kind: Selection['kind'], line?: Segment) {
    const values = survey[kind].slice();
    if (selected) {
      if (line) values[selected.index] = line;
      else values.splice(selected.index, 1);
    } else if (line) {
      if (values.length >= 2000) return setFeedback(`This floor already has 2,000 ${kind}.`);
      values.push(line);
    }
    saveLines(kind, values);
  }

  function place(at: Position, tolerance: number) {
    setFeedback('');
    if (snapping && (drawing || redraw)) {
      at = snap(at, survey.walls, Math.min(.25, tolerance / 2));
    }
    if (mode === 'inspect') {
      let nearest: Point | undefined;
      for (const p of points) {
        const distance = Math.hypot(at.x - p.x, at.z - p.z);
        if (distance <= tolerance) {
          nearest = p;
          tolerance = distance;
        }
      }
      if (nearest) setPointId(nearest.id);
      else setFeedback('Tap closer to a measurement or choose a point in the list.');
    } else if (walk) {
      if (survey.design && zoneAt(survey.design, at.x, at.z)?.exclude) {
        stop();
        setFeedback('Excluded area. Point recording stopped. Stop sensor collection separately if required.');
        return;
      }
      void capture(at, mode === 'continuous', active);
    } else if (mode === 'edit' && !redraw) {
      const hit = hitSegment(survey, at, tolerance);
      setSelected(hit);
      if (!hit) setFeedback('No line nearby. Tap closer to a wall, door or window.');
    } else if (!anchor) {
      setAnchor(at);
    } else if (anchor.x === at.x && anchor.z === at.z) {
      setFeedback('Choose a different end point.');
    } else if (mode === 'scale') {
      setEnd(at);
    } else {
      const kind = drawing ? mode : selected?.kind;
      if (kind === 'walls' && !edited && Number.isNaN(spec.loss_db)) {
        setFeedback('Choose an estimated loss between 0 and 60 dB.');
        return;
      }
      if (kind) changeLine(kind, { ...(kind === 'walls' ? edited ?? spec : {}),
        x1: anchor.x, z1: anchor.z, x2: at.x, z2: at.z });
    }
  }

  function replacePlan(jpeg?: string, ratio?: number) {
    const annotated = points.length || kinds.some(kind => survey[kind].length);
    if ((annotated || survey.floorplan_jpeg_b64) && !confirm(jpeg ?
      'Fit the new plan to this floor? Existing features and points will keep their relative positions. Check alignment before continuing.' :
      'Remove the background only? Measurements and features will stay on the grid.')) return;
    try {
      const next = ratio ? resize(survey, { width: survey.width, height: survey.width * ratio }) : survey;
      switchTo(jpeg ? 'scale' : 'manual');
      setPast([]); setFuture([]);
      void persist({ ...next, floorplan_jpeg_b64: jpeg });
    } catch (error) {
      setFeedback(message(error));
    }
  }

  const hint = {
    manual: 'Stand at a location and tap it once. Stay there until the fresh scan completes.',
    continuous: 'Tap to start. Tap each new location as you move. Fresh scans repeat at the last pin until stopped. No GPS.',
    inspect: 'Tap a point to inspect it or select a scan below.',
    scale: 'Tap the ends of a known distance, then enter its length in metres.',
    edit: 'Select a line to change its material, redraw or delete it.',
    auto: 'Review traced walls before saving. Existing lines stay in place.',
    walls: 'Tap the two ends of a wall.', doors: 'Tap both sides of a doorway.', windows: 'Tap both ends of a window.',
  };

  return <section className="walk-plan panel stack" aria-label="Walk survey">
    <div className="toolbar">
      <div className="row">
        {edit && (['manual', 'continuous'] as const).map(m => <button key={m} disabled={locked} aria-pressed={mode === m}
          onClick={() => switchTo(m)}>{modes[m]}</button>)}
        <button disabled={locked} aria-pressed={mode === 'inspect'} onClick={() => switchTo('inspect')}>Inspect</button>
        {edit && walk && <label className="walk-active"><input type="checkbox" checked={active} disabled={locked || props.passive}
          onChange={e => setActive(e.target.checked)} />{props.passive ? 'Passive RF · tests disabled' : 'Active test per point'}</label>}
      </div>
      <div className="row">
        <strong>{points.length} {points.length === 1 ? 'point' : 'points'}</strong>
        {edit && <button disabled={!points.length || locked} onClick={() => {
          const last = points.at(-1);
          if (last && confirm(`Undo last point (scan #${last.scan_id})?`)) {
            void persist({ ...survey, points: points.slice(0, -1) });
          }
        }}><Undo2 /> Undo point</button>}
      </div>
    </div>
    {edit && <>
      <fieldset className="walk-tools row" disabled={locked}>
        <button aria-expanded={upload} onClick={() => { switchTo('inspect'); setUpload(!upload); }}><Upload /> Floor plan</button>
        <button aria-pressed={mode === 'auto'} disabled={!survey.floorplan_jpeg_b64 || unsaved}
          title="Trace walls on an imported floor plan" onClick={() => switchTo('auto')}><ScanLine /> Auto walls</button>
        {(['scale', 'walls', 'doors', 'windows', 'edit'] as const).map(m =>
          <button key={m} aria-pressed={mode === m} onClick={() => switchTo(m)}>
            {m === 'scale' && <Ruler />}{modes[m]}</button>)}
        <button disabled={!past.length || unsaved || mode === 'auto'} onClick={() => replay(false)}><Undo2 /> Undo lines</button>
        <button disabled={!future.length || unsaved || mode === 'auto'} onClick={() => replay(true)}><Redo2 /> Redo lines</button>
      </fieldset>
      {upload && <div className="stack walk-upload">
        <WalkImport apply={({ jpeg, ratio }) => replacePlan(jpeg, ratio)} />
        {survey.floorplan_jpeg_b64 && <button className="danger" onClick={() => replacePlan()}>Remove floor plan</button>}
      </div>}
    </>}
    {(drawing || redraw) && <fieldset className="row" disabled={locked}>
      {mode === 'walls' && <WallMaterial value={spec} change={setSpec} />}
      <label className="walk-active"><input type="checkbox" checked={snapping} onChange={e => setSnapping(e.target.checked)} />Snap to walls</label>
    </fieldset>}
    <div className="walk-status toolbar">
      <span role="status">{phase === 'test' ? 'Running active test. Stay still.' : phase === 'save' ? 'Saving point…' :
        phase === 'scan' ? (moving ? 'Walking · tap your new position as you move.' : 'Waiting for a fresh scan. Stay still.') :
        anchor ? end ? 'Enter the measured length.' : 'Tap the end point.' : redraw ? 'Tap the new start point.' : hint[mode]}
        {pin && ` X ${pin.x.toFixed(2)} · Z ${pin.z.toFixed(2)} m`}
      </span>
      {recording && <button className="danger" disabled={mode === 'manual' && phase === 'save'} onClick={stop}>
        <CircleStop /> {mode === 'continuous' ? 'Stop walk' : 'Cancel point'}
      </button>}
      {(anchor || redraw) && <button onClick={() => switchTo(mode)}>Cancel</button>}
    </div>
    {walk && active && <span className="muted">Uses the authorized peer in Network Tests. Stay at each pin for the test.</span>}
    {feedback && <div className="error" role="alert">{feedback}</div>}
    {anchor && end && <form className="row" onSubmit={event => {
      event.preventDefault();
      try {
        const metres = Number(new FormData(event.currentTarget).get('metres'));
        const next = resize(survey, calibratedSize(survey, anchor, end, metres));
        if (confirm(`Set this floor to ${next.width.toFixed(2)} × ${next.height.toFixed(2)} m? All points and features will scale with it.`)) {
          switchTo('manual');
          setPast([]); setFuture([]);
          void persist(next);
        }
      } catch (error) {
        setFeedback(message(error));
      }
    }}>
      <label>Reference (m) <input type="number" name="metres" min={0.001} step="any" inputMode="decimal" required /></label>
      <button className="primary">Apply scale</button>
    </form>}
    {mode === 'edit' && !redraw && <fieldset className="row" disabled={locked}>
      <label className="walk-select">Feature
        <select value={selected ? `${selected.kind}:${selected.index}` : ''} onChange={event => {
          const [kind, index] = event.target.value.split(':');
          const found = kinds.find(k => k === kind);
          setSelected(found ? { kind: found, index: Number(index) } : undefined);
          setFeedback('');
        }}>
          <option value="">Select a line</option>
          {kinds.map(kind => survey[kind].map((s, index) => <option key={`${kind}:${index}`} value={`${kind}:${index}`}>
            {modes[kind]} {index + 1} · {Math.hypot(s.x2 - s.x1, s.z2 - s.z1).toFixed(2)} m</option>))}
        </select>
      </label>
      {selected && edited && <>
        {selected.kind === 'walls' && <EditMaterial key={selected.index} wall={edited} apply={s => changeLine('walls', s)} />}
        <button onClick={() => setRedraw(true)}>Redraw</button>
        <button className="danger" onClick={() => {
          if (confirm(`Delete ${modes[selected.kind].toLowerCase()} ${selected.index + 1}?`)) changeLine(selected.kind);
        }}>Delete line</button>
      </>}
    </fieldset>}
    {mode === 'auto' && survey.floorplan_jpeg_b64 ?
      <AutoWalls survey={survey} cancel={() => switchTo('edit')} apply={lines => saveLines('walls', survey.walls.concat(lines))} /> :
      <WalkHeatLayer>
        <WalkCanvas {...{ survey, selected, pin, anchor, end, disabled, place }} point={mode === 'inspect' || walk ? point : undefined} />
      </WalkHeatLayer>}
    {point && !recording && (mode === 'inspect' || walk) && <>
      <label className="walk-select">Point
        <select value={point.id} onChange={event => { setPointId(event.target.value); switchTo('inspect'); }}>
          {points.map((p, i) => <option key={p.id} value={p.id}>{i + 1} · {new Date(p.timestamp * 1000).toLocaleTimeString()} · X {p.x.toFixed(2)} / Z {p.z.toFixed(2)} · {p.aps.length} BSSIDs</option>)}
        </select>
      </label>
      <Inspector key={point.id} point={point} edit={edit} busy={locked} update={p => {
        void persist({ ...survey, points: p ? points.map(prev => prev.id === point.id ? p : prev) : points.filter(prev => prev.id !== point.id) });
      }} />
    </>}
  </section>;
}
