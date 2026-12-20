import { useId, useMemo, useState } from 'react';
import { Copy, Map as MapIcon, Pencil, Plus, Trash2 } from 'lucide-react';
import { uid } from './api';
import type { Survey, SurveyInfo, TestResult, Thresholds, User } from './types';
import { labels, message, resize } from './walkModel';
import type { Details } from './walkModel';
import { useWalkStorage } from './walkStorage';
import WalkPlan from './WalkPlan';
import './Walk.css';

type Props = {
  passive: boolean;
  survey: Survey | null;
  surveys: SurveyInfo[];
  select: (id: string | null) => Promise<void>;
  save: (s: Survey) => Promise<Survey>;
  remove: (s: Survey) => Promise<void>;
  user: User;
  thresholds: Thresholds;
  runTest: () => Promise<TestResult>;
  openMaps: () => void;
};

type Action = 'New survey' | 'Edit survey' | 'Duplicate survey';
const fields = { project: 'Project', site: 'Site', building: 'Building', floor: 'Floor', name: 'Survey name' };

function SurveyForm({ survey, surveys, thresholds, action, submit, cancel }: Pick<Props, 'survey' | 'surveys' | 'thresholds'> & {
  action: Action; submit: (s: Survey) => void; cancel: () => void;
}) {
  const prefix = useId();
  const duplicate = action === 'Duplicate survey';
  const blank = action === 'New survey';
  const [values, setValues] = useState({
    project: survey?.project ?? '', site: survey?.site ?? '', building: survey?.building ?? '', floor: survey?.floor ?? '',
    name: blank || !survey ? '' : duplicate ? `${survey.name.slice(0, 92)} · After` : survey.name,
  });
  const [error, setError] = useState('');

  function build(form: HTMLFormElement) {
    const data = new FormData(form);
    const details: Details = { ...values, width: Number(data.get('width')), height: Number(data.get('height')) };
    for (const label of labels) {
      details[label] = details[label].trim();
      if (!details[label]) return setError(`${fields[label]} is required.`);
    }
    try {
      if (blank || !survey) {
        const now = new Date().toISOString();
        submit({ ...details, id: uid(), revision: 0, created_at: now, updated_at: now,
          walls: [], doors: [], windows: [], points: [], thresholds });
      } else {
        const source = duplicate ? { ...survey, id: uid(), revision: 0, points: data.has('include') ? survey.points : [] } : survey;
        submit({ ...resize(source, details), ...details });
      }
    } catch (error) {
      setError(message(error));
    }
  }

  return <form className="walk-form stack" onSubmit={event => { event.preventDefault(); build(event.currentTarget); }}>
    <h3>{action}</h3>
    <div className="walk-fields">
      {labels.map((label, index) => {
        const suggestions = label !== 'name' && [...new Set(surveys
          .filter(s => labels.slice(0, index).every(key => !values[key] || s[key] === values[key]))
          .map(s => s[label]))];
        return <label className="field" key={label}>{fields[label]}
          <input maxLength={100} required autoComplete="off" value={values[label]} list={suggestions ? `${prefix}-${label}` : undefined}
            onChange={event => setValues({ ...values, [label]: event.target.value })} />
          {suggestions && <datalist id={`${prefix}-${label}`}>{suggestions.map(s => <option key={s} value={s} />)}</datalist>}
        </label>;
      })}
      {(['width', 'height'] as const).map((field, i) => <label key={field} className="field">{i ? 'Height' : 'Width'} (m)
        <input name={field} required type="number" inputMode="decimal" min={0.1} max={10000} step="any"
          defaultValue={blank ? (i ? 20 : 30) : survey?.[field]} />
      </label>)}
    </div>
    <span className="muted">Choose existing locations or type new ones. {blank ? 'You can import a plan and calibrate it after creation.' :
      'Changes affect only this survey. Resizing scales its features and points with the plan.'}</span>
    {duplicate && <label className="row"><input type="checkbox" name="include" /> Copy measurements too (leave off for a new walk on the same plan)</label>}
    {error && <div role="alert" className="error">{error}</div>}
    <div className="row"><button className="primary">{blank ? 'Create survey' : duplicate ? 'Create copy' : 'Save changes'}</button>
      <button type="button" onClick={cancel}>Cancel</button></div>
  </form>;
}

function Workspace({ survey, surveys, select, save, remove, user, thresholds, runTest, openMaps, passive }: Props) {
  const edit = user.role !== 'viewer';
  const [action, setAction] = useState<Action>();
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState('');
  const { pending, recovery, persist, saving, failure, warning, discard } = useWalkStorage(edit ? user.username : null, async candidate => {
    const saved = await save(candidate);
    // A recovered draft may belong to a different floor than the one open.
    if (candidate.revision && candidate.id !== survey?.id) {
      try {
        await select(saved.id);
      } catch (error) {
        setError(`Recovery saved. Could not open it: ${message(error)}`);
      }
    }
    return saved;
  });
  const current = pending?.survey ?? survey;
  const locked = busy || recording || saving;
  const groups = useMemo(() => {
    const result = new Map<string, SurveyInfo[]>();
    for (const s of surveys) {
      const path = `${s.project} / ${s.site} / ${s.building}`;
      const group = result.get(path);
      if (group) group.push(s);
      else result.set(path, [s]);
    }
    return [...result].sort(([a], [b]) => a.localeCompare(b));
  }, [surveys]);

  async function manage(operation: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    setAction(undefined);
    try {
      await operation();
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }

  return <div className="walk stack">
    <section className="panel stack" aria-label="Survey library">
      <fieldset disabled={locked || !!pending} className="walk-library row">
        <label className="walk-select">Survey
          <select value={survey?.id ?? ''} onChange={event => {
            const id = event.target.value;
            void manage(() => select(id || null));
          }}>
            <option value="">Choose a survey</option>
            {groups.map(([path, items]) => <optgroup key={path} label={path}>{items.map(s =>
              <option key={s.id} value={s.id}>{s.floor} · {s.name} · {s.point_count} pts</option>)}</optgroup>)}
          </select>
        </label>
        {edit && <>
          <button className="primary" onClick={() => setAction('New survey')}><Plus /> New survey</button>
          {survey && <>
            <button onClick={() => setAction('Edit survey')}><Pencil /> Edit</button>
            <button onClick={() => setAction('Duplicate survey')}><Copy /> Duplicate</button>
            <button className="danger" onClick={() => {
              if (confirm(`Delete “${survey.name}” on ${survey.floor} and its ${survey.points.length} measurements? This cannot be undone.`)) {
                void manage(() => remove(survey));
              }
            }}><Trash2 /> Delete</button>
          </>}
        </>}
        {survey && <button onClick={openMaps}><MapIcon /> Maps</button>}
      </fieldset>
      {busy && <span role="status">Updating library…</span>}
      {error && <div role="alert" className="error">{error}</div>}
      {warning && <div role="alert" className="error">{warning}</div>}
      {failure && pending && <div className="walk-recovery stack">
        <span role="alert">Unsaved changes · {failure}</span>
        <fieldset className="row" disabled={locked}>
          <button className="primary" onClick={() => void persist(pending.survey)}>Retry save</button>
          <button onClick={() => void persist({ ...pending.survey, id: uid(), revision: 0,
            name: `${pending.survey.name.slice(0, 88)} · Recovered` })}>Save as copy</button>
          <button className="danger" onClick={() => {
            if (confirm('Discard unsaved changes and reload from the device?')) void manage(async () => {
              await discard(pending);
              await select(survey?.id ?? null);
            });
          }}>Discard changes</button>
        </fieldset>
      </div>}
      {recovery.filter(d => d.key !== pending?.key).map(d => <fieldset className="row walk-recovery" disabled={locked || !!pending} key={d.key}>
        <span>Local draft · {d.survey.project} / {d.survey.floor} / {d.survey.name} · {d.survey.points.length} pts · {new Date(d.time).toLocaleString()}</span>
        <button onClick={() => { setAction(undefined); void persist(d.survey, d); }}>Recover</button>
        <button className="danger" onClick={() => {
          if (confirm('Discard this local draft permanently?')) void manage(() => discard(d));
        }}>Discard draft</button>
      </fieldset>)}
      {action && <SurveyForm key={action} {...{ action, survey, surveys, thresholds }} cancel={() => setAction(undefined)}
        submit={s => { setAction(undefined); setError(''); void persist(s); }} />}
      {!action && !current && !busy && <div className="walk-empty">
        <h3>{surveys.length ? 'Open a survey to resume' : 'No surveys yet'}</h3>
        <p className="muted">{edit ? 'Start a survey with a project, site, building and floor. Add a plan or work on a measured grid.' : 'Saved surveys are available here for inspection.'}</p>
      </div>}
      {!action && current && <div className="toolbar">
        <div className="walk-path">{current.project} / {current.site} / {current.building} / {current.floor} / <strong>{current.name}</strong></div>
        <span className="badge" role="status">{!edit ? 'Read only' : saving ? 'Saving…' : pending ? 'Unsaved' : `Saved · revision ${current.revision}`}</span>
      </div>}
    </section>
    {current && !action && !busy && <WalkPlan key={current.id} {...{ survey: current, edit, saving, recording, setRecording, persist, runTest, passive }}
      unsaved={!!failure} />}
  </div>;
}

export default function Walk(props: Props) {
  return <Workspace key={`${props.user.username}:${props.user.role}`} {...props} />;
}
