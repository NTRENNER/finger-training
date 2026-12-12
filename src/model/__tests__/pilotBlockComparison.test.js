import { pilotReport } from '../pilotAnalysis.js';

const asOf = '2027-01-24';
const base = '2026-10-05', B = '2026-11-02', A = '2026-11-30', R = '2026-12-28';
const plus = (date, days) => new Date(Date.parse(date) + days * 864e5).toISOString().slice(0, 10);
const F = t => 30 * Math.exp(-t / 10) + 12 * Math.exp(-t / 30) + 6 * Math.exp(-t / 480);
function openers(start, scale = 1, hand = 'L') {
  return [20, 70, 115, 160, 220, 30, 115].map((t, i) => {
    const date = plus(start, 3 * i);
    return { date, grip: 'Micro', hand, id: date + hand, session_id: date, set_num: 1, rep_num: 1,
      actual_time_s: t, target_duration: t, avg_force_kg: scale * F(t),
      load_provenance: 'measured_force', failure_valid: true };
  });
}
function peak(date, kg, source = 'warmup', hand = 'L') {
  return { date, hand, grip: 'Micro', peak_force_kg: kg, end_reason: 'peak_test_complete',
    force_recording: { peak_valid: true, session_protocol: { id: 'peak_test', version: 2, source } } };
}
const improved = [...openers(base), ...openers(B, 1.1), ...openers(A, 1.1), ...openers(R, 1.1)];
const reportFor = reps => pilotReport({ reps }, { asOf });
const micro = (report, label) => report.block_comparison.blocks['block-' + label].by_grip.Micro;

test('A sustained increase above the pilot yardstick is counted once across three blocks', () => {
  const report = reportFor(improved);
  expect(report.balanced['block-A'].change).toBeGreaterThan(0);
  expect(report.balanced['block-R']).toEqual(report.balanced['block-A']);
  expect(micro(report, 'B').openers.change).toBeGreaterThan(0);
  expect(micro(report, 'A').openers.change).toBe(0);
  expect(micro(report, 'R').openers.change).toBe(0);
  expect(micro(report, 'A').with_peaks.change).toBeNull();
  expect(report.block_comparison.blocks['block-A'].before).toEqual({ start: B, end: '2026-11-29' });
  expect(Object.keys(report.block_comparison.blocks)).toEqual(['block-B', 'block-A', 'block-R']);
});

test('Only valid daily warm-up maxima inform the separate instantaneous peak comparison', () => {
  const seed = [...improved, peak(B, 50), peak(A, 60)];
  const clean = reportFor(seed);
  const noise = reportFor([...seed, peak(A, 8), peak(A, 90, 'standalone'), peak(A, 99, 'warmup', 'R'),
    { ...peak(B, 70), end_reason: 'interrupted' }, peak(A, 999), peak(plus(A, 4), 60)]);
  const a = micro(clean, 'A');
  expect(a.with_peaks.change).toBeGreaterThan(0);
  expect(a.openers.change).toBe(0);
  expect(micro(noise, 'A').with_peaks).toEqual(a.with_peaks);
  expect(micro(noise, 'A').hands.L.during.peak_days).toBe(2);
  expect(noise.balanced).toEqual(reportFor(improved).balanced);
  expect(noise.openers).toEqual(reportFor(improved).openers);
  expect(micro(clean, 'R').with_peaks.change).toBeNull();
});

test('Missing data never pairs different hands or substitutes peaks for opening days', () => {
  const report = reportFor([...openers(base), ...openers(base, 1, 'R'), ...openers(B),
    ...openers(A, 1, 'R'), openers(A)[0], peak(B, 30), peak(A, 51)]);
  const grip = micro(report, 'A');
  expect(grip.openers.change).toBeNull();
  expect(grip.with_peaks.change).toBeNull();
  expect(grip.hands.L.during.opener_days).toBe(1);
  expect(grip.hands.R.before.opener_days).toBe(0);
  expect(grip.hands.L.reason).toBe('insufficient_openers');
});

test('Hands count equally regardless of observation count, and grip summaries identify their hands', () => {
  const rows = [...openers(base), ...openers(base, 1, 'R'), ...openers(B),
    ...openers(B, 1, 'R').slice(0, 3), ...openers(A, 1.3), ...openers(A, 1, 'R').slice(0, 3)];
  const g = micro(reportFor(rows), 'A');
  expect(g.openers.hands).toEqual(['L', 'R']);
  expect(g.openers.change).toBeCloseTo(Math.sqrt(1 + g.hands.L.openers.change) - 1, 2);
});

test('The inclusive as-of date cuts all three input streams before any calculation', () => {
  const cutoff = '2026-12-04';
  const data = { reps: [...improved, peak('2026-12-05', 77)],
    activities: [{ date: cutoff, type: 'climbing', rpe: 6 }, { date: '2026-12-05', type: 'climbing', rpe: 10 }],
    workouts: [{ date: '2026-12-05', workout: 'A' }] };
  const truncated = Object.fromEntries(Object.entries(data).map(([k, rows]) => [k, rows.filter(r => r.date <= cutoff)]));
  const report = pilotReport(data, { asOf: cutoff });
  expect(report).toEqual(pilotReport(truncated, { asOf: cutoff }));
  expect(report.block_comparison.blocks['block-A'].status).toBe('in_progress');
  expect(report.block_comparison.blocks['block-R'].status).toBe('upcoming');
  expect(report.block_comparison.blocks['block-A'].by_grip).toEqual({});
  expect(report.background.weeks.at(-1)).toMatchObject({ climbs: 1, support_workouts: 0 });
  expect(report.balanced['block-R'].change).toBeNull();
  expect(() => pilotReport(data, { asOf: '2026-02-30' })).toThrow(/as-of/i);
});

test('A later block cannot move an earlier comparison or its baseline', () => {
  const early = pilotReport({ reps: improved }, { asOf: '2026-11-29' });
  const full = reportFor([...improved, peak(A, 100)]);
  expect(early.block_comparison.blocks['block-B']).toEqual(full.block_comparison.blocks['block-B']);
  expect(early.yardstick).toEqual(full.yardstick);
});

test('A change of recording interval cannot silently become block growth', () => {
  const acquired = openers(base).map(row => ({ ...row,
    force_recording: { basis: 'target_acquired', acquisition_s: 1.2 } }));
  const report = reportFor([...acquired, ...openers(B)]);
  const g = micro(report, 'B');
  expect(g.hands.L.reason).toBe('different_intervals');
  expect(g.openers.change).toBeNull();
});

test('The comparison needs a pre-pilot curve even with plenty of work in two blocks', () => {
  const report = reportFor([...openers(B), ...openers(A), peak(B, 38), peak(A, 41)]);
  expect(micro(report, 'A').hands.L.reason).toBe('missing_yardstick');
  expect(micro(report, 'A').with_peaks.change).toBeNull();
});
