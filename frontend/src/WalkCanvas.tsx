import { memo, useId, useMemo, useState } from 'react';
import { CircleCheck, Minus, Plus, TriangleAlert } from 'lucide-react';
import { completeness, type CompletenessGrid } from './completeness';
import { zoneAt } from './design';
import { estimateAPs, type APEstimate } from './apPosition';
import { WalkHeat } from './WalkHeat';
import type { Segment, Survey } from './types';
import { kinds } from './walkModel';
import type { Position, Selection } from './walkModel';

const Backdrop = memo(function Backdrop({ jpeg }: { jpeg: string }) {
  return <img src={`data:image/jpeg;base64,${jpeg}`} draggable={false} alt="" />;
});

const Geometry = memo(function Geometry({ survey, selected }: { survey: Survey; selected?: Selection }) {
  return <>{survey.design?.areas.map((area, i) =>
    <polygon key={i} points={area.polygon.map(p => `${p.x},${p.z}`).join(' ')}
      fill={area.exclude ? '#ad283855' : '#109da412'} stroke={area.exclude ? '#ad2838' : '#047a80'}
      strokeWidth={1.5} vectorEffect="non-scaling-stroke"><title>{area.name}</title></polygon>)}
    {kinds.map(kind => survey[kind].map((s, i) => <line key={`${kind}${i}`}
    className={kind === selected?.kind && i === selected.index ? 'walk-highlight' : `walk-${kind}`}
    x1={s.x1} x2={s.x2} y1={s.z1} y2={s.z2} />))}</>;
});

const Measurements = memo(function Measurements({ survey }: { survey: Survey }) {
  return <>{survey.points.map(p => {
    const zone = survey.design && zoneAt(survey.design, p.x, p.z);
    const target = zone?.thresholds.rssi ?? survey.thresholds.rssi;
    return <circle key={p.id} cx={p.x} cy={p.z} r={survey.width / 10000}
      className={p.aps.some(ap => ap.rssi_dbm >= target) ? 'walk-pass' : 'walk-low'} />;
  })}</>;
});

const Gaps = memo(function Gaps({ grid, width, height }: { grid: CompletenessGrid; width: number; height: number }) {
  const pattern = useId();
  const { visited, cols, rows } = grid;
  // One path for the whole overlay, with adjacent gaps merged into row spans.
  let path = '';
  for (let row = 0; row < rows; row++) {
    let col = 0;
    while (col < cols) {
      if (visited[row * cols + col]) {
        col++;
        continue;
      }
      const start = col;
      while (col < cols && !visited[row * cols + col]) col++;
      path += `M${start} ${row}H${col}v1H${start}Z`;
    }
  }
  const pitch = Math.max(cols, rows) / 60;
  return <g pointerEvents="none" transform={`scale(${width / cols} ${height / rows})`}>
    <defs>
      <pattern id={pattern} patternUnits="userSpaceOnUse" width={pitch} height={pitch} patternTransform="rotate(45)">
        <rect width={pitch} height={pitch} fill="#ffbd38" fillOpacity=".29" />
        <rect width={pitch / 5} height={pitch} fill="#a94a00" fillOpacity=".6" />
      </pattern>
    </defs>
    <path d={path} fill={`url(#${pattern})`} />
  </g>;
});

// Recenter only on focus or zoom, never while a new measurement moves the estimate.
function centerMarker(marker: HTMLSpanElement | null) {
  const viewport = marker?.closest('.walk-viewport');
  if (marker && viewport) {
    viewport.scrollTo(marker.offsetLeft - viewport.clientWidth / 2, marker.offsetTop - viewport.clientHeight / 2);
  }
}

function PositionList({ radios, query, filter, focused, select }: {
  radios: APEstimate[]; query: string; filter: (query: string) => void;
  focused?: APEstimate; select: (id: string) => void;
}) {
  const group = useId();
  return <fieldset className="walk-ap-list">
    <legend>Estimated AP positions</legend>
    <div className="row">
      <label className="walk-select">Filter
        <input type="search" placeholder="BSSID, SSID or vendor" value={query} onChange={event => filter(event.target.value)} />
      </label>
      <label className="walk-active"><input type="radio" name={group} checked={!focused}
        onChange={() => select('')} />Show all matches</label>
    </div>
    <small>Focus one BSSID to separate overlapping markers. Estimates are approximate; several BSSIDs can share a device.</small>
    {radios.length > 0 ? <div className="scroll walk-ap-results">
      {radios.map(radio => {
        const { ap, count, vendor, support, x, z } = radio;
        const id = ap.bssid.toLowerCase();
        return <label key={id} className="walk-ap-row">
          <input type="radio" name={group} checked={focused === radio} onChange={() => select(id)} />
          <span><strong>{ap.ssid || 'Hidden SSID'}</strong><code>{ap.bssid}</code></span>
          <span>Vendor: {vendor}<small>{ap.band} · Ch {ap.channel || '?'}</small></span>
          <span>{support} support<small>{count} locations · Approx. X {Math.round(x)} m, Z {Math.round(z)} m</small></span>
        </label>;
      })}
    </div> : <p>No matching BSSIDs. Clear the filter to see all estimates.</p>}
  </fieldset>;
}

type CanvasProps = {
  survey: Survey;
  selected?: Selection;
  preview?: Segment[];
  excluded?: ReadonlySet<number>;
  focus?: number;
  point?: Position;
  anchor?: Position;
  pin?: Position;
  end?: Position;
  disabled: boolean;
  place: (p: Position, tolerance: number) => void;
};

export default function WalkCanvas({ survey, selected, point, anchor, pin, end, disabled, place, preview, excluded, focus }: CanvasProps) {
  const [zoom, setZoom] = useState(1);
  const [radius, setRadius] = useState(2);
  const [showGaps, setShowGaps] = useState(false);
  const { width, height, walls, points, floorplan_jpeg_b64: jpeg } = survey;
  const [showAPs, setShowAPs] = useState(false);
  const [query, setQuery] = useState('');
  const [bssid, setBssid] = useState('');
  // Auto walls supplies exclusions even while its preview lines are still loading.
  const tracing = !!preview || !!excluded;
  const estimates = useMemo(() => showAPs && !tracing ? estimateAPs(points) : [], [showAPs, tracing, points]);
  const radios = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? estimates.filter(({ ap, vendor }) =>
      [ap.bssid, ap.ssid, vendor].some(field => field.toLowerCase().includes(term))) : estimates;
  }, [estimates, query]);
  const focused = bssid ? radios.find(({ ap }) => ap.bssid.toLowerCase() === bssid) : undefined;
  const markers = focused ? [focused] : radios;
  const gridCheck = useMemo(() => tracing ? null : completeness(survey, radius), [tracing, survey, radius]);
  const gap = showGaps && gridCheck ? gridCheck.visited.indexOf(0) : -1;
  const stride = 10 ** Math.floor(Math.log10(Math.max(width, height) / 4));
  const grid = stride * (Math.max(width, height) / stride > 20 ? 5 : Math.max(width, height) / stride > 10 ? 2 : 1);
  const stepX = grid * 100 / width, stepY = grid * 100 / height;
  return <div className="walk-canvas">
    {gridCheck && <section className={`walk-check toolbar${gridCheck.missingArea ? ' incomplete' : ''}`} aria-label="Survey completeness">
      <div role="status">
        <strong>{!gridCheck.eligible || gridCheck.missingArea ? <TriangleAlert aria-hidden="true" /> : <CircleCheck aria-hidden="true" />}
          Survey completeness · {gridCheck.eligible ? `${gridCheck.percent}%` : 'No eligible area'}
        </strong>
        {gridCheck.missingArea ? <>
          <b>{gridCheck.missingArea < 0.1 ? '<0.1' : gridCheck.missingArea.toFixed(1)} m² unvisited.</b>{' '}
          {gap >= 0 ? <>Scan the striped areas before leaving. A gap is at X {((gap % gridCheck.cols + 0.5) * width / gridCheck.cols).toFixed(2)} m,
            Z {((Math.floor(gap / gridCheck.cols) + 0.5) * height / gridCheck.rows).toFixed(2)} m.</> :
            'Check gaps before leaving this floor.'}
        </> : gridCheck.eligible ? 'All eligible grid centers visited.' : 'Check areas and exclusions in Validation.'}
        {!!survey.design?.areas.length && <small>Requirement areas only when defined. Red exclusions do not count.</small>}
        <small>Grid estimate, not signal quality. Walls block reach. Scans with no AP count.</small>
        {Math.hypot(width / gridCheck.cols, height / gridCheck.rows) > 2 * radius &&
          <small>Coarse grid: check between cell centers for additional gaps before leaving.</small>}
      </div>
      <div className="row">
        <label className="walk-active">Scan radius
          <select value={radius} onChange={event => setRadius(Number(event.target.value))}>
            {[1, 2, 3].map(m => <option key={m} value={m}>{m} m</option>)}
          </select>
        </label>
        <label className="walk-active"><input type="checkbox" checked={showGaps}
          onChange={event => setShowGaps(event.target.checked)} />Show gaps</label>
      </div>
    </section>}
    <div className="toolbar">
      <span>{width.toFixed(2)} × {height.toFixed(2)} m {!jpeg && `· ${grid} m grid`}</span>
      {!tracing && <label className="walk-active"><input type="checkbox" checked={showAPs} onChange={event => {
        setShowAPs(event.target.checked);
        setQuery('');
        setBssid('');
      }} />Auto AP Position</label>}
      <div className="row">
        <button aria-label="Zoom out" disabled={zoom === 1} onClick={() => setZoom(zoom / 2)}><Minus /></button>
        <button aria-label="Reset zoom" onClick={() => setZoom(1)}>{zoom * 100}%</button>
        <button aria-label="Zoom in" disabled={zoom === 8} onClick={() => setZoom(zoom * 2)}><Plus /></button>
      </div>
    </div>
    {showAPs && !tracing && <div role="status" className="walk-ap-status">
      {estimates.length ? <>
        <span className="walk-ap-symbol" aria-hidden="true" />
        {focused ? <>Focused on <code>{focused.ap.bssid}</code> · {focused.vendor} · Ch {focused.ap.channel || '?'} · {focused.count} locations · {focused.support} support</> :
          <>{markers.length} of {estimates.length} BSSID estimates shown · Filter or focus below the plan.</>}
      </> : <>Waiting for more measurements. Observe the same BSSID at 3 or more locations across at least 2 m.
        Take a turn and look for a signal change of at least 3 dB.</>}
    </div>}
    <div className="walk-viewport" role="region" aria-label="Scrollable floor plan" tabIndex={0}>
      <div className={`walk-sheet${jpeg ? '' : ' walk-grid'}`} style={{
        aspectRatio: `${width} / ${height}`, width: `${zoom * 100}%`, maxWidth: `${zoom * 67 * width / height}vh`,
        backgroundSize: `${stepX}% ${stepY}%`,
      }}>
        {jpeg && <Backdrop jpeg={jpeg} />}
        {!tracing && <WalkHeat survey={survey} />}
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img"
          aria-label={`${survey.floor} floor plan with ${survey.points.length} points. Use coordinates below for keyboard input.`}
          aria-disabled={disabled} onClick={event => {
            if (disabled) return;
            const box = event.currentTarget.getBoundingClientRect();
            const x = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * width;
            const z = Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)) * height;
            place({ x, z }, width * 22 / box.width);
          }}>
          {gridCheck && gap >= 0 && <Gaps grid={gridCheck} width={width} height={height} />}
          <Geometry survey={survey} selected={selected} />
          {preview?.map((s, i) => <line key={i} x1={s.x1} y1={s.z1} x2={s.x2} y2={s.z2}
            className={`walk-candidate${excluded?.has(i) ? ' skipped' : ''}${focus === i ? ' focused' : ''}`} />)}
          <Measurements survey={survey} />
          {point && <circle className="walk-selected" cx={point.x} cy={point.z} r={width / 95} />}
          {anchor && end && <line className="walk-guide" x1={anchor.x} y1={anchor.z} x2={end.x} y2={end.z} />}
          {[anchor, end, pin].map((p, i) => p && <circle key={i} className="walk-pin" cx={p.x} cy={p.z} r={width / 190} />)}
        </svg>
        {markers.map(({ ap, x, z }) => <span key={focused ? `${bssid}:${zoom}` : ap.bssid.toLowerCase()}
          ref={focused ? centerMarker : undefined} aria-hidden="true"
          className={`walk-ap-symbol walk-ap-marker${focused ? ' focused' : ''}`}
          style={{ left: `${100 * x / width}%`, top: `${100 * z / height}%` }} />)}
      </div>
    </div>
    <div className="toolbar">
      <div className="row walk-key">
        <span className="walk-pass">≥ {survey.thresholds.rssi} dBm</span><span className="walk-low">Below / no AP</span>
        {kinds.map(k => survey[k].length > 0 && <span className={`walk-${k}`} key={k}>{survey[k].length} {k}</span>)}
      </div>
      <details>
        <summary>Enter coordinates</summary>
        <form className="row" onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          if (!disabled) place({ x: Number(data.get('x')), z: Number(data.get('z')) }, width / 40);
        }}>
          <label>X · right (m) <input name="x" type="number" inputMode="decimal" min={0} max={width} step="any" required /></label>
          <label>Z · down (m) <input name="z" type="number" inputMode="decimal" min={0} max={height} step="any" required /></label>
          <button disabled={disabled}>Place</button>
        </form>
      </details>
    </div>
    {estimates.length > 0 && <PositionList radios={radios} query={query} focused={focused} select={setBssid}
      filter={value => { setQuery(value); setBssid(''); }} />}
  </div>;
}
