import { useEffect, useRef, useState } from 'react';
import { uid } from './api';
import type { Survey } from './types';
import { message } from './walkModel';

type Draft = { key: string; owner: string; survey: Survey; time: number };

// Journal a complete revision before sending it. Per-editor keys prevent an older
// tab's acknowledgement from clearing another tab's unsent changes.
function journal<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open('wipi-walk-v1', 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('drafts', { keyPath: 'key' }).createIndex('owner', 'owner');
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction('drafts', mode);
        tx.onabort = () => reject(tx.error ?? new Error('Storage transaction cancelled'));
        const request = run(tx.objectStore('drafts'));
        tx.oncomplete = () => resolve(request.result);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export function useWalkStorage(owner: string | null, save: (s: Survey) => Promise<Survey>) {
  const [recovery, setRecovery] = useState<Draft[]>([]);
  const [pending, setPending] = useState<Draft>();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const [warning, setWarning] = useState('');
  const busy = useRef(false);

  useEffect(() => {
    if (!owner) return;
    let current = true;
    journal<Draft[]>('readonly', store => store.index('owner').getAll(owner))
      .then(entries => { if (current) setRecovery(entries); })
      .catch(error => { if (current) setWarning(`Local recovery unavailable: ${message(error)}`); });
    return () => { current = false; };
  }, [owner]);

  useEffect(() => {
    if (!pending) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [pending]);

  async function discard(draft: Draft) {
    try {
      await journal('readwrite', store => store.delete(draft.key));
    } catch (error) {
      setWarning(`Could not clear local recovery: ${message(error)}`);
    }
    setRecovery(items => items.filter(item => item.key !== draft.key));
    setPending(current => current?.key === draft.key ? undefined : current);
    setFailure('');
  }

  async function persist(survey: Survey, source = pending): Promise<Survey | undefined> {
    if (!owner || busy.current) return;
    busy.current = true;
    setSaving(true);
    setFailure('');
    const draft = { key: source?.key ?? uid(), owner, survey, time: Date.now() };
    setPending(draft);
    try {
      try {
        await journal('readwrite', store => store.put(draft));
        setWarning('');
      } catch (error) {
        setWarning(`Could not back up this edit on the tablet: ${message(error)}`);
      }
      const result = await save(survey);
      await discard(draft);
      return result;
    } catch (error) {
      setFailure(message(error));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return { persist, discard, saving, failure, warning, pending, recovery };
}
