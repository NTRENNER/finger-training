import { buildMatchedOpeners } from '../matchedOpeners.js';
import { manualHistoryLoad } from '../historyEntry.js';
import { dec7, dec7Abandoned, dec10, nov10 } from '../../testHelpers/typedInLoadSessions.js';

const opener = (date, extra = {}, recording = {}) => ({
  date, session_id: date, session_started_at: date + 'T09:00:00Z',
  grip: 'Crusher', hand: 'L', set_num: 1, rep_num: 1, target_duration: 115,
  actual_time_s: 65.1, avg_force_kg: 28.5, prescribed_load_kg: 27.9,
  load_provenance: 'measured_force', failure_valid: true,
  force_recording: {
    version: 5, basis: 'target_acquired', averaging_basis: 'first_target_crossing',
    failure_policy: { version: 12 }, acquisition_s: 4.142, signal_quality: 'complete',
    hand_order: { first_hand: 'L' }, ...recording,
  },
  ...extra,
});
const earlier = opener('2026-11-16');
const latest = opener('2026-12-11', {
  avg_force_kg: 29.4, actual_time_s: 102, prescribed_load_kg: 25.8,
}, { acquisition_s: 1.730501 });
const timeline = (rows, options) => buildMatchedOpeners(rows, { throughDate: '2026-12-13', ...options });

test('Dec 11 vs Nov 16 compares the two 115s openers on credited time even with older elapsed pulls', () => {
  const history = [latest, opener('2026-05-27', { force_recording: null }), earlier];
  const [legacy, first, last] = timeline(history);
  expect(first).toMatchObject({ durationS: 65.1, comparison: null });
  expect(legacy.seriesKey).not.toEqual(first.seriesKey);
  expect(last).toMatchObject({
    grip: 'Crusher', hand: 'L', targetS: 115, source: 'measured', basis: 'target_acquired',
    seriesKey: first.seriesKey, forceKg: 29.4, durationS: 102,
    comparison: {
      type: 'fixed_force',
      earlier: { date: '2026-11-16', forceKg: 28.5, durationS: 65.1 },
      latest: { date: '2026-12-11', forceKg: 29.4, durationS: 102 },
    },
  });
  expect((last.durationS / first.durationS - 1) * 100).toBeCloseTo(56.7, 1);
  expect(timeline(history, { throughDate: earlier.date })).toEqual([legacy, first]);
});

test('keeps tradeoffs visible and uses the most recent qualifying repeat, without cherry-picking the best', () => {
  const old = opener('2026-11-01', { actual_time_s: 125 });
  const other = opener('2026-11-30', { actual_time_s: 44, avg_force_kg: 35 });
  const [a, b, c, d] = timeline([latest, earlier, other, old]);
  expect(a.comparison).toBeNull();
  expect(b.comparison.earlier.date).toBe(old.date);
  expect(c).toMatchObject({ forceKg: 35, durationS: 44, seriesKey: b.seriesKey, comparison: null });
  expect(d.comparison.earlier.date).toBe(earlier.date);
});

test('at similar duration compares force, including a modest reduction in time', () => {
  const result = timeline([earlier, opener('2026-12-03', { actual_time_s: 64, avg_force_kg: 33 })]);
  expect(result[1].comparison).toMatchObject({ type: 'fixed_duration', anchorDurationS: 64.55 });
});

test.each([
  [{ grip: 'Micro' }, {}], [{ hand: 'R' }, {}], [{ target_duration: 110 }, {}], [{ setup_id: 'new' }, {}],
  [{}, { basis: 'legacy_elapsed' }], [{}, { failure_policy: { version: 13 } }],
  [{}, { hand_order: { first_hand: 'R' } }], [{}, { averaging_basis: 'sustained_tolerance_band' }],
  [{}, { session_protocol: { id: 'whole_curve_beta', role: 'opening_hold' } }],
  [manualHistoryLoad(28.5), {}],
])('separates attempts by context %j %j', (fields, recording) => {
  const [a, b] = timeline([earlier, opener('2026-12-02', fields, recording)]);
  expect(b.comparison).toBeNull();
  expect(b.seriesKey).not.toEqual(a.seriesKey);
});

test('a 0.2 kg shift on a 2 kg load exceeds the 5% force match even at light loads', () => {
  const a = { ...earlier, avg_force_kg: 2 };
  const b = { ...latest, avg_force_kg: 2.2 };
  expect(timeline([a, b])[1].comparison).toBeNull();
});

test('a pooled view still compares within a hand and honors each filter', () => {
  const right = opener('2026-11-20', { hand: 'R' });
  const micro = opener('2026-11-22', { grip: 'Micro' });
  const history = [right, earlier, latest, micro];
  const all = timeline(history);
  expect(all.map(row => row.comparison?.earlier.date ?? null)).toEqual([null, null, null, earlier.date]);
  expect(timeline(history, { grip: 'Crusher', handView: 'L' })).toEqual([all[0], all[3]]);
  expect(timeline(history, { handView: 'R' })).toEqual([all[1]]);
});

test('includes manual loads and never infers an actual force from an untyped plan', () => {
  const result = timeline([...dec10, ...nov10, ...dec7, ...dec7Abandoned], { handView: 'L' });
  expect(result).toHaveLength(2);
  expect(result[1]).toMatchObject({
    source: 'manual', basis: 'manual', forceKg: 12.701, durationS: 83.1,
    comparison: { earlier: { date: '2026-11-10', durationS: 47.4, forceKg: 12.701 } },
  });
  expect(timeline(dec10, { handView: 'R' })).toEqual([]);
  const manual = manualHistoryLoad(15);
  expect(timeline([opener(earlier.date, manual), opener(latest.date, manual)])[1].comparison.earlier.forceKg).toBe(15);
});

test('orders sessions before checking quality and target, then rejects ambiguous or later same-day attempts', () => {
  const retry = { ...earlier, session_id: 'retry', session_started_at: earlier.date + 'T12:00:00Z' };
  expect(timeline([retry, { ...earlier, failure_valid: false, target_duration: 20 }])).toEqual([]);
  expect(timeline([retry, { ...earlier, session_started_at: null }])).toEqual([]);
  expect(timeline([retry, earlier, { ...earlier, id: 'duplicate' }])).toEqual(timeline([earlier]));
  expect(timeline([earlier, { ...earlier, avg_force_kg: 18 }])).toEqual([]);
});

test('the same grip after earlier opposite-hand work is distinct even in a single-hand view', () => {
  const right = { ...latest, hand: 'R', session_id: 'right', session_started_at: latest.date + 'T07:00:00Z' };
  const all = timeline([earlier, latest, right]);
  const left = timeline([earlier, latest, right], { handView: 'L' });
  expect(left).toEqual(all.filter(point => point.hand === 'L'));
  expect(left[1].comparison).toBeNull();
  expect(timeline([earlier, latest, { ...right, grip: 'Micro' }])[1].comparison.earlier.date).toBe(earlier.date);
});

test('one edited rep cannot act as its own previous attempt', () => {
  const history = [{ ...earlier, id: 'same' }, { ...latest, id: 'same' }];
  expect(timeline(history)).toEqual([]);
  expect(timeline(history, { throughDate: earlier.date })).toEqual(timeline([earlier]));
});

test('skips invalid, interrupted, redone, warm-up, peak, later and future work', () => {
  const rows = [
    null, opener('2026-11-31'), opener('2026-12-14'), opener('2026-11-01', { actual_time_s: Infinity }),
    opener('2026-11-02', { rep_num: 2 }), opener('2026-11-03', { set_num: 2 }),
    opener('2026-11-04', { end_reason: 'equipment_interruption' }),
    opener('2026-11-05', {}, { redo_attempts: [{}] }), opener('2026-11-06', {}, { signal_quality: 'incomplete' }),
    opener('2026-11-07', {}, { session_protocol: { id: 'peak_test' } }),
    opener('2026-11-08', { failure_valid: false, set_num: 0, target_duration: 0 }),
    opener('2026-11-09', {}, { capacity_eligible: false }),
    opener('2026-11-10', {}, { interval_basis_applied: 'legacy_elapsed' }),
    opener('2026-11-11', { avg_force_kg: null }),
    opener('2026-11-12', { peak_force_kg: 28.5, force_recording: null }),
  ];
  expect(timeline(rows)).toEqual([]);
});

test('a light hold can match on duration even when the load differs by more than 5%', () => {
  const rows = timeline([
    { ...earlier, avg_force_kg: 2, actual_time_s: 100 },
    { ...latest, avg_force_kg: 2.11, actual_time_s: 105 },
  ]);
  expect(rows.at(-1).comparison?.type).toBe('fixed_duration');
});
