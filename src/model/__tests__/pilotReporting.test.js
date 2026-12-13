import { frozenYardstick, pilotReport } from '../pilotAnalysis.js';

const rep = (date, kg, seconds, extra = {}) => ({
  id: 'rep' + date, session_id: 's' + date, date, grip: 'Micro', hand: 'L', rep_num: 1, set_num: 1,
  target_duration: 70, actual_time_s: seconds, load_provenance: 'measured_force', avg_force_kg: kg,
  prescribed_load_kg: 15, force_recording: { basis: 'target_acquired', acquisition_s: 2 },
  failure_valid: true, ...extra,
});
const before = [[20, 21], [50, 17], [115, 10], [160, 8]].map(([t, kg], i) =>
  rep('2026-10-' + (10 + i), kg, t, { target_duration: t }));
const asOf = '2026-12-27', cutoff = '2026-11-02';
const report = (reps, options = {}) => pilotReport({ reps }, { asOf, ...options });
const peak = (date, kg, source = 'warmup') => ({
  date, hand: 'L', grip: 'Micro', peak_force_kg: kg, end_reason: 'peak_test_complete',
  force_recording: { peak_valid: true, session_protocol: { id: 'peak_test', version: 2, source } },
});

test('the v1 recipe excludes typed and accepted evidence before interval conversion but after ordering', () => {
  // Coefficients from the unmodified v1 report at commit 84c1000 on this synthetic fixture.
  const archivedYardstick = { version: 1, curve_version: 1, cutoff,
    curves: { Micro: { L: { amps: [0, 18.615, 12.688], n: 4, days: 4, balanced_kg: 13.162 } } } };
  const typed = rep('2026-10-14', null, 90, { load_provenance: 'nominal_setting', manual_load_kg: 40,
    session_started_at: '2026-10-14T10:00:00Z', force_recording: null });
  const later = rep(typed.date, 18, 90, { session_id: 'pm', session_started_at: '2026-10-14T13:00:00Z' });
  const accepted = rep('2026-10-15', null, 90, { load_provenance: 'prescription_only', force_recording: null });
  const rows = [...before, typed, later, accepted];
  expect(frozenYardstick(rows, cutoff).curves).toEqual(archivedYardstick.curves);
  expect(report(rows, { archivedYardstick }).yardstick.archive).toBe('verified');
  expect(report(rows).openers.filter(r => r.date >= typed.date).map(r => r.load_kg)).toEqual([40, 15]);
  const differentCoefficients = { ...archivedYardstick, curves: { Micro: { L: {
    ...archivedYardstick.curves.Micro.L, amps: [0, 18.614, 12.688] } } } };
  expect(() => report(rows, { archivedYardstick: differentCoefficients })).toThrow(/yardstick/i);
  expect(() => report([...rows, rep('2026-10-16', 20, 60)], { archivedYardstick })).toThrow(/yardstick/i);
  expect(() => report(rows, { archivedYardstick: { ...archivedYardstick, cutoff: '2026-11-01' } })).toThrow(/yardstick/i);
  expect(() => report([], { archivedYardstick: { ...archivedYardstick, curves: {} } })).toThrow(/yardstick/i);
  expect(report(rows).yardstick.archive).toBe('not_supplied');
});

test('three early observations do not project full-block changes, including the sensitivity analysis', () => {
  const rows = ['2026-11-30', '2026-12-01', '2026-12-02'].flatMap((d, i) =>
    [rep(d, 15 * (1 + i * .01), 70), peak(d, 40 * (1 + i * .01))]);
  const partial = report([...before, ...rows], { asOf: '2026-12-02' });
  expect(partial.windows.find(w => w.id === 'block-A')).toMatchObject({ status: 'in_progress' });
  for (const analysis of [partial, partial.opener_rule_check]) {
    expect(analysis.ends['block-A'].short.all).toMatchObject({ change: null, days: 3,
      observed_from: '2026-11-30', observed_to: '2026-12-02' });
    expect(analysis.ends['block-A'].short.byGrip.Micro.change).toBeNull();
    expect(analysis.balanced['block-A'].change).toBeNull();
  }
  expect(partial.peaks['block-A'].all.change).toBeNull();
  expect(report([...before, ...rows]).ends['block-A'].short.all.change).toBeGreaterThan(0);
});

test('partial weeks remain visible without reducing weekly means or triggering mismatch flags', () => {
  const rows = ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30'].map(d => rep(d, 15, 70));
  const result = report(rows, { asOf: '2026-12-07' }).background;
  expect(result.weeks.at(-1)).toMatchObject({ complete: false, start: '2026-12-07', end: '2026-12-07' });
  expect(result.comparison.blocks.find(b => b.id === 'block-A')).toMatchObject({ weeks: 1, means: { finger_sessions: 1 } });
  expect(result.comparison.mismatched).toEqual([]);
  expect(report(rows, { asOf: '2026-09-09' }).background.weeks).toEqual([]);
});

test('peak trends use warm-up tests exclusively', () => {
  const rows = ['2026-11-30', '2026-12-04', '2026-12-10', '2026-12-20', '2026-12-27'].map(d => peak(d, 40));
  expect(report([...rows, peak(asOf, 48, 'standalone')]).peaks['block-A'].all.change).toBe(0);
  expect(report(rows.map(r => peak(r.date, 48, 'standalone'))).peaks['block-A'].all.days).toBe(0);
});

test('same plans can have different actual loads and only measured matches qualify as fixed loads', () => {
  const rows = [rep('2026-11-05', 17, 55), rep('2026-11-18', 14, 80)];
  const result = report(rows);
  expect(result.fixed_load).toHaveLength(0);
  expect(result.repeated_prescriptions[0]).toMatchObject({
    first: { measured_kg: 17 }, last: { measured_kg: 14 }, change: .455, matched_force: false,
  });
  const first = rep('2026-11-05', 15, 55);
  expect(report([first, rep('2026-11-18', 15.45, 80)]).fixed_load).toHaveLength(1);
  expect(report([first, rep('2026-11-18', 15, 80, { setup_id: 'new' })]).fixed_load).toHaveLength(0);
  expect(report([first, rep('2026-11-18', null, 80, { load_provenance: 'prescription_only' })]).fixed_load).toHaveLength(0);
  expect(report([rep('2026-11-05', 15.6, 55), rep('2026-11-18', 14.4, 80)]).fixed_load).toHaveLength(0);
  const changed = rep('2026-11-18', 15, 80, { force_recording: { decision: { overridden: true } } });
  expect(report([first, changed]).fixed_load).toHaveLength(0);
  expect(report([first, changed]).repeated_prescriptions[0].last.overridden).toBe(true);
  const manual = rep('2026-11-18', null, 80, { force_recording: { entry_source: 'manual_history' },
    load_provenance: 'nominal_setting', manual_load_kg: 15 });
  expect(report([first, manual]).repeated_prescriptions).toHaveLength(0);
});

test('distinct workout IDs, grip-days and decision versions are counted once per session', () => {
  const entry = (sid, version, override) => rep('2026-12-02', 15, 70, {
    session_id: sid, force_recording: { decision: { overridden: override,
      versions: { curve: version, recommender: 2, progression: 4 },
      constraints: { floored_by_hand: override ? { L: { from: 14, to: 15 } } : {} } } },
  });
  const first = entry('am', 1, false), second = entry('pm', 4, true);
  const result = report([first, { ...first, rep_num: 2 }, second, { ...second, hand: 'R' }, peak(first.date, 42)]);
  expect(result.exposure['block-A'].Micro).toMatchObject({ sessions: 2, grip_days: 1, holds: 4 });
  expect(result.decisions['block-A']).toMatchObject({ sessions: 2, grip_days: 1, overrides: 1, ladder_floor_sessions: 1,
    versions: { curve: { 1: 1, 4: 1 }, recommender: { 2: 2 }, progression: { 4: 2 } } });
  expect(result.background.weeks.find(w => w.start === '2026-11-30'))
    .toMatchObject({ finger_sessions: 2, finger_grip_days: 1 });
});

test('absent identifiers and decision stamps are reported conservatively', () => {
  const legacy = rep('2026-12-02', 15, 70, { session_id: null });
  const later = { ...legacy, session_started_at: '2026-12-02T17:32:00Z' };
  const result = report([legacy, { ...legacy, hand: 'R' }, later, { ...later, rep_num: 2 }]);
  expect(result.decisions['block-A']).toMatchObject({ sessions: 2, grip_days: 1, missing_decisions: 2,
    overrides: 0, versions: { curve: { unknown: 2 } } });
});

test('single-athlete exports reject mixed or partial labels, including activities and workouts before cutoff', () => {
  const mine = { ...before[0], user_id: 'me' }, other = { ...before[1], user_id: 'other', date: '2027-01-01' };
  for (const input of [{ reps: [mine, other] }, { reps: [mine, before[1]] }, { reps: [mine], activities: [other] },
    { reps: [mine], workouts: [other] }, { reps: [mine], workouts: [{ date: mine.date }] }]) {
    expect(() => pilotReport(input, { asOf })).toThrow(/one athlete/i);
  }
  expect(() => pilotReport({ reps: [mine], workouts: [{ user_id: 'me', date: mine.date }] }, { asOf })).not.toThrow();
});

test('an export missing start times exposes ambiguous order and cannot verify against an ordered baseline', () => {
  const am = { ...before[0], session_started_at: before[0].date + 'T08:00:00Z' };
  const pm = { ...am, id: 'later', session_id: 'later', session_started_at: am.date + 'T18:00:00Z' };
  const rows = [am, pm, ...before.slice(1)];
  const full = frozenYardstick(rows, cutoff);
  const incomplete = rows.map(r => ({ ...r, session_started_at: undefined }));
  expect(full.uncertain_hand_days).toBe(0);
  expect(frozenYardstick(incomplete, cutoff).uncertain_hand_days).toBe(1);
  expect(() => frozenYardstick(incomplete, cutoff, full)).toThrow(/yardstick/i);
});

test('exposure and weekly pilot totals preserve all retained attempts exactly once', () => {
  const row = rep('2026-11-03', 10, 30, { force_recording: {
    capacity_eligible: false, redo_attempts: [{ actualTime: 15, avgForce: 10 }],
    activity: { duration_s: 45, impulse_kg_s: 450 },
    last_attempt_activity: { duration_s: 30, impulse_kg_s: 300 },
  } });
  const result = report([row]);
  expect(result.exposure['block-B'].Micro).toMatchObject({ sessions: 1, tut_s: 45, load_time_kg_s: 450 });
  expect(result.background.weeks.find(w => w.start === '2026-11-02'))
    .toMatchObject({ finger_sessions: 1, finger_tut_s: 45, finger_load_time_kg_s: 450 });
});
