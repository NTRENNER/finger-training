import { SessionBoundary } from "../ui/ErrorBoundary.jsx";
import { sustainedMaxKg } from '../model/sustainedMax.js';
import { historicalForceRecords } from '../model/historicalForceRecords.js';
import { buildPeakForceTrend } from '../model/peakForce.js';
import React, { useEffect, useRef, useState } from 'react';
import { Card, Btn } from '../ui/components.jsx';
import { C } from '../ui/theme.js';
import { fmtW } from '../ui/format.js';
import { today, nowISO, uuid } from '../util.js';
import { startingHandForDay, otherHand } from '../model/handOrder.js';
import { PEAK_ROUNDS, PEAK_ROUND_REST_S, peakMeasurementRecord, isValidPeakMeasurement } from '../model/peakTest.js';
import { finalizeDeviceActivity } from '../model/forceRecording.js';
import { HandCue } from './cards/HandCue.jsx';
import { ForceGauge } from './cards/LiveForceCard.jsx';
import { creditedSeconds } from './forceProtection.jsx';
import { useCountdownBeeps } from '../hooks/useCountdownBeeps.js';

// Shared complete protocol for the standalone test and the optional warmup block.
// Keep one sensor stream alive through hand changes/rest to observe releases.
export function PeakTestView({ grip, hand = 'Both', history = [], tindeq, addReps,
  updateRep = null, source = 'standalone', onClose, unit = 'lbs', visible = true, completionLabel }) {
  const [context] = useState(() => {
    const date = today();
    const first = hand === 'Both' ? startingHandForDay(history, date) : hand;
    const previousSustainedBests = Object.fromEntries(historicalForceRecords(history)
      .filter(record => record.grip === grip).map(record => [record.hand, record.best.kg]));
    const previousBests = Object.fromEntries(['L', 'R'].map(h => [h,
      buildPeakForceTrend(history.filter(r => r.grip === grip && r.hand === h), { roundDigits: 5 })?.best[grip]?.kg]));
    return { date, first, hands: hand === 'Both' ? [first, otherHand(first)] : [hand], previousBests, previousSustainedBests,
      sessionId: uuid(), startedAt: nowISO() };
  });
  // armed defaults to TRUE for both the first attempt and every post-rest
  // transition — the Ready-tap gate was removed per user request so a
  // peak-test attempt begins the moment force crosses the auto-detect
  // threshold. The `armed` field is preserved for defensive gating in
  // callbacks.current.start but is no longer gated behind a UI click.
  const [state, setState] = useState({ phase: 'ready', armed: true, index: 0, rows: [], elapsed: 0,
    replacement: null });
  const live = useRef(state);
  const transition = next => { live.current = next; setState(next); };
  const startRef = useRef(null);
  const deadlineRef = useRef(null);
  const callbacks = useRef({});
  const [retry, setRetry] = useState(0);
  useCountdownBeeps(state.elapsed, state.phase === 'rest');
  const activeHand = context.hands[state.index % context.hands.length];
  const round = Math.floor(state.index / context.hands.length);
  const total = context.hands.length * PEAK_ROUNDS;

  function complete(raw, interruption = false) {
    const current = live.current;
    if (current.phase !== 'active') return;
    // Freeze before saving; timer and BLE release can arrive in the same tick.
    live.current = { ...current, phase: 'completing' };
    const stats = finalizeDeviceActivity(raw, startRef.current, Date.now(), interruption);
    const h = context.hands[current.index % context.hands.length];
    const retainedRows = current.replacement
      ? current.rows.filter(r => r.id !== current.replacement.id)
      : current.rows;
    const previous = [...retainedRows].reverse().find(r => r.hand === h);
    let record = peakMeasurementRecord({ stats, hand: h,
      round: Math.floor(current.index / context.hands.length), grip,
      sessionId: context.sessionId, date: context.date, startedAt: context.startedAt,
      firstHand: context.first, source, previousEnd: previous?.rep_timing?.ended_at_ms });
    let rows;
    if (current.replacement && updateRep) {
      record = { ...record, id: current.replacement.id };
      const { id: _id, ...updates } = record;
      updateRep(current.replacement, updates);
      rows = [...retainedRows, record];
    } else {
      rows = [...current.rows, record];
      addReps([record]);
    }
    startRef.current = null;
    const next = current.index + 1;
    const phase = next >= total ? 'done' : next % context.hands.length === 0 ? 'rest' : 'ready';
    deadlineRef.current = phase === 'rest' ? Date.now() + PEAK_ROUND_REST_S * 1000 : null;
    transition({ phase, armed: true, index: next, rows,
      elapsed: phase === 'rest' ? PEAK_ROUND_REST_S : 0, replacement: null });
  }
  callbacks.current = {
    start: () => {
      // Handling the grip can cross the generic 4 kg detection threshold.
      // Only an explicitly armed attempt may consume this hand's slot.
      if (live.current.phase !== 'ready' || !live.current.armed) { tindeq.endRepAndRequireRelease(); return; }
      startRef.current = Date.now();
      transition({ ...live.current, phase: 'active', elapsed: 0 });
    },
    end: stats => complete(stats),
    complete,
  };

  useEffect(() => {
    if (!visible || !tindeq?.connected || state.phase === 'done') return;
    let disposed = false;
    tindeq.targetKgRef.current = null;
    Promise.resolve(tindeq.startAutoDetect(
      () => callbacks.current.start(), stats => callbacks.current.end(stats),
      { endOnTargetDrop: false },
    )).catch(() => { if (!disposed) transition({ ...live.current, phase: 'error' }); });
    return () => {
      disposed = true;
      Promise.resolve(tindeq.stopAutoDetect()).catch(() => {});
      tindeq.targetKgRef.current = null;
    };
    // Callbacks read refs; changing hand must not restart the sensor stream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, tindeq?.connected, state.phase === 'done', retry]);

  useEffect(() => {
    if ((!visible || !tindeq?.connected) && live.current.phase === 'active') callbacks.current.complete({}, true);
  }, [visible, tindeq?.connected]);

  useEffect(() => {
    const timer = setInterval(() => {
      const current = live.current;
      if (current.phase === 'active') {
        const rawSeconds = (Date.now() - startRef.current) / 1000;
        // Credit only the time held above the dip threshold so a brief
        // slip doesn't poison the duration. No hard auto-cutoff: the
        // user ramps up to peak and releases when done; onRepEnd
        // (release detection) ends the attempt naturally. Peak validity
        // requires a complete measured interval, not a minimum hold time;
        // the clock never forces an early end on the user.
        const seconds = Number(creditedSeconds(tindeq?.forceLoss, rawSeconds));
        transition({ ...current, elapsed: seconds });
      } else if (current.phase === 'rest') {
        const remaining = Math.max(0, Math.ceil((deadlineRef.current - Date.now()) / 1000));
        transition({ ...current, elapsed: remaining, phase: remaining ? 'rest' : 'ready', armed: remaining ? current.armed : true });
      }
    }, 100);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Discard the active attempt and reset to 'ready' for the SAME
  // slot (index unchanged, no row recorded). Called from the
  // "Retry rep" button when the user wants another shot at the same
  // hand without burning a slot. The hook is told to require a
  // release before the next pull-start, so an in-progress force
  // doesn't immediately re-trigger onRepStart.
  const retryRep = () => {
    if (live.current.phase !== 'active') return;
    tindeq?.endRepAndRequireRelease?.();
    startRef.current = null;
    transition({ ...live.current, phase: 'ready', armed: true, elapsed: 0 });
  };

  const retryLastRep = () => {
    const current = live.current;
    const last = current.rows.at(-1);
    if (!updateRep || !last || isValidPeakMeasurement(last) || current.index < 1) return;
    tindeq?.endRepAndRequireRelease?.();
    startRef.current = null;
    deadlineRef.current = null;
    transition({ ...current, phase: 'ready', armed: true, index: current.index - 1,
      elapsed: 0, replacement: last });
  };

  const endEarly = () => {
    if (live.current.phase === 'active') callbacks.current.complete({
      ...tindeq.endRepAndRequireRelease(), endReason: 'interrupted', failureValid: false,
    });
    transition({ ...live.current, phase: 'done' });
  };
  const bestSustained = h => Math.max(0, ...state.rows.filter(r => r.hand === h).map(r => sustainedMaxKg(r) || 0));
  const best = h => Math.max(0, ...state.rows.filter(r => r.hand === h && isValidPeakMeasurement(r)).map(r => r.peak_force_kg));

  return <SessionBoundary render={() => <div>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
      <b>{grip} · Peak Test</b>
      {state.phase !== 'done' && <Btn small color={C.red} onClick={endEarly}>End test</Btn>}
    </div>
    {state.rows.length > 0 && !isValidPeakMeasurement(state.rows.at(-1)) && <div role="status" style={{ color: C.yellow, marginBottom: 12 }}>
      <p>Last attempt was incomplete.</p>
      {updateRep && <Btn onClick={retryLastRep}>Redo last rep</Btn>}
    </div>}
    {state.phase === 'done' ? <Card>
      <h2>Peak Test complete</h2>
      {context.hands.map(h => <p key={h} style={{ fontSize: 22, fontWeight: 700 }}>
        {h === 'L' ? 'Left' : 'Right'}: {best(h) ? `${fmtW(best(h), unit)} ${unit}` : 'No valid measurement'}
      </p>)}
      <p>Instantaneous peak for each hand.</p>
      {context.hands.map(h => <p key={`sustained-${h}`}>
        {h === 'L' ? 'Left' : 'Right'} best two-second force: {bestSustained(h) ? `${fmtW(bestSustained(h), unit)} ${unit}` : 'No verified two-second measurement'}
      </p>)}
      <p>Continue whenever you feel ready.</p>
      <Btn onClick={onClose}>{completionLabel || (source === 'warmup' ? 'Finish warm-up' : 'Done')}</Btn>
    </Card> : <>
      <Card style={{ textAlign: 'center', padding: '32px 16px' }}>
        <div style={{ color: C.muted, marginBottom: 12 }}>Round {round + 1} of {PEAK_ROUNDS}</div>
        {state.phase === 'rest' ? <>
          <div>Release and rest</div>
          <div role="timer" aria-label="Rest" style={{ fontSize: 80, fontWeight: 900, color: C.blue }}>{state.elapsed}s</div>
          <p>Next: {activeHand === 'L' ? 'Left' : 'Right'} hand. Take longer if you need it.</p>
        </> : <>
          <HandCue hand={activeHand} />
          <p style={{ color: C.muted }}>Previous instantaneous peak: <b style={{ color: C.blue }}>
            {context.previousBests[activeHand] ? `${fmtW(context.previousBests[activeHand], unit)} ${unit}` : 'No previous peak'}
          </b></p>
          <p style={{ color: C.muted }}>Previous best force held at least 2s: <b>
            {context.previousSustainedBests[activeHand] ? `${fmtW(context.previousSustainedBests[activeHand], unit)} ${unit}` : 'No previous sustained max'}
          </b></p>
          {state.phase === 'active'
            ? <div role="timer" aria-label="Peak pull" style={{ fontSize: 96, fontWeight: 900, color: C.blue }}>{state.elapsed.toFixed(1)}s</div>
            : <div style={{ fontSize: 22, fontWeight: 700 }}>Pull to begin</div>}
          {state.phase === 'ready' && <p style={{ color: C.muted }}>Position the grip and release before pulling — the attempt starts automatically.</p>}
          <p>Build force smoothly. Pull as hard as you can, then release when you've reached your max.</p>
          <p style={{ color: C.muted }}>No target weight or time cap. Measures peak force, not time to failure.</p>
        </>}
        {state.phase === 'error' && <div role="alert"><p>Could not start the sensor. Release the handle and retry.</p>
          <Btn onClick={() => { transition({ ...live.current, phase: 'ready', armed: true }); setRetry(n => n + 1); }}>Retry sensor</Btn></div>}
        {!tindeq?.connected && <><p>Connect the Tindeq to measure your peak.</p><Btn onClick={() => tindeq?.connect?.()}>Connect Tindeq</Btn></>}
        {state.phase === 'active' && <Btn color={C.yellow} onClick={retryRep}>Retry rep</Btn>}
      </Card>
      <Card style={{ marginTop: 12 }}><ForceGauge force={tindeq?.signalRecovering ? null : tindeq?.force || 0} emphasizePeak
        avg={state.phase === 'active' ? tindeq?.avgForce || 0 : 0}
        peak={state.phase === 'active' ? tindeq?.peak || 0 : 0} targetKg={null} maxDisplay={100} unit={unit}
        showUnavailable={!!tindeq?.signalRecovering} />
        {state.rows.length > 0 && <p>Best so far · {context.hands.map(h => `${h}: ${best(h) ? fmtW(best(h), unit) + ' ' + unit : '—'}`).join(' · ')}</p>}
      </Card>
    </>}
  </div>} />;
}
