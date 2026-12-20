import { useEffect, useRef, useState } from 'react';
import { api, uid } from './api';
import type { Scan, Survey, TestResult } from './types';
import { measurement, message, pointLimit } from './walkModel';
import type { Position } from './walkModel';

export type Recording = {
  survey: Survey;
  recording: boolean;
  setRecording: (value: boolean) => void;
  persist: (survey: Survey) => Promise<Survey | undefined>;
  runTest: () => Promise<TestResult>;
};

export function useWalkCapture({ survey, setRecording, persist, runTest }: Recording,
  selectPoint: (id: string) => void, notify: (text: string) => void) {
  const [phase, setPhase] = useState<'scan' | 'test' | 'save'>();
  const [pin, setPin] = useState<Position>();
  const position = useRef<Position | null>(null);
  const session = useRef<AbortController | null>(null);

  function stop() {
    session.current?.abort();
    session.current = null;
    setRecording(false);
    setPin(undefined);
    setPhase(undefined);
  }

  useEffect(() => {
    function onVisibility() {
      if (document.hidden && session.current) {
        stop();
        notify('Recording paused because the page was hidden.');
      }
    }
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      session.current?.abort();
    };
  }, [setRecording, notify]);

  async function capture(at: Position, continuous: boolean, active: boolean) {
    position.current = at;
    setPin(at);
    if (session.current) return;
    const controller = new AbortController();
    session.current = controller;
    const { signal } = controller;
    setRecording(true);
    let current = survey;
    try {
      do {
        if (current.points.length >= pointLimit) throw new Error('Point limit reached. Duplicate the plan to start another survey.');
        setPhase('scan');
        const scan = await api<Scan>('/api/scan?fresh=true', { signal, cache: 'no-store' });
        if (signal.aborted) return;
        // Use the operator's most recent explicit pin at scan completion, not
        // interpolated coordinates or the tablet clock.
        const point = measurement(current, uid(), position.current, scan);
        let testFailure = '';
        if (active) {
          setPhase('test');
          try {
            point.test = await runTest();
            testFailure = point.test.error || '';
          } catch (error) {
            testFailure = message(error);
          }
          if (signal.aborted) return;
        }
        setPhase('save');
        selectPoint(point.id);
        const saved = await persist({ ...current, points: [...current.points, point] });
        if (!saved || signal.aborted) return;
        if (testFailure) {
          notify(`RF point saved. Active test failed: ${testFailure}`);
          return;
        }
        current = saved;
      } while (continuous && !signal.aborted);
    } catch (error) {
      if (!signal.aborted) notify(`Recording stopped: ${message(error)}`);
    } finally {
      if (session.current === controller) stop();
    }
  }

  return { capture, stop, pin, phase };
}
