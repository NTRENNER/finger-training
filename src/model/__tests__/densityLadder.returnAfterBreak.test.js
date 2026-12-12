import { computeDensityLadder, resolveDensityLadderLoads, daysAwayFromGrip,
  LADDER_BREAK_DAYS, LADDER_MIN_REPS } from '../densityLadder.js';
import { zoneOf } from '../zones.js';
import { nov10, dec7Abandoned, dec7, dec10 } from '../../testHelpers/typedInLoadSessions.js';

// Return after a break (2026-12-10): the first session after more than
// LADDER_BREAK_DAYS off a grip does not continue a ladder from before the
// break. Before this rule, a year away still said "advance".
const history = [...nov10, ...dec7Abandoned, ...dec7, ...dec10]; // last Micro session 2026-12-10
const ladder = (today, rows = history, zone = zoneOf(70)) =>
  computeDensityLadder(rows, 'Micro', zone, { expectedHands: ['L', 'R'], today });

test('the break window is the curve anchor window', () => {
  expect(LADDER_BREAK_DAYS).toBe(30);
  expect(daysAwayFromGrip(history, 'Micro', '2027-01-09')).toBeNull(); // 30 days
  expect(daysAwayFromGrip(history, 'Micro', '2027-01-10')).toEqual({ days: 31, lastDate: '2026-12-10' });
  expect(daysAwayFromGrip(history, 'Crusher', '2027-06-01')).toBeNull(); // never trained
});

// Audit 2026-12-11: a warm-up Peak Test on the day back counted as training,
// so the restart disappeared and the old ladder came back.
test('a Peak Test or warm-up pull on the way back does not hide the break', () => {
  const measurement = (id, version, hand) => ({ id: `${id}-${hand}`, grip: 'Micro', hand, date: '2027-03-10',
    session_id: id, set_num: 1, rep_num: 1, target_duration: 5, actual_time_s: 3, avg_force_kg: 25, peak_force_kg: 30,
    prescribed_load_kg: 0, load_provenance: 'measured_force', failure_valid: false,
    force_recording: { session_protocol: { id, version } } });
  const withMeasurements = [...history, ...['L', 'R'].flatMap(hand => [
    measurement('peak_test', 2, hand), measurement('warmup_potentiation', 1, hand)])];
  expect(daysAwayFromGrip(withMeasurements, 'Micro', '2027-03-10')).toEqual({ days: 90, lastDate: '2026-12-10' });
  expect(ladder('2027-03-10', withMeasurements)).toMatchObject({ decision: 'return', reps: LADDER_MIN_REPS,
    basis: { date: '2026-12-10', expectedHands: ['L', 'R'] } });
});

test('within the window the ladder continues as before', () => {
  expect(ladder('2027-01-09')).toEqual(ladder(null));
  expect(ladder('2027-01-09').decision).toBe('recalibrate_up');
});

test('after the window every zone restarts at the bottom rung, 5% under the curve', () => {
  for (const zone of [zoneOf(20), zoneOf(70), zoneOf(220)]) {
    const l = ladder('2027-12-10', history, zone);
    expect(l).toMatchObject({ decision: 'return', T: null, reps: LADDER_MIN_REPS, loadByHand: {},
      basis: { daysAway: 365, date: '2026-12-10', expectedHands: ['L', 'R'], shortfallHands: [] } });
  }
  expect(resolveDensityLadderLoads(ladder('2027-12-10'), { L: 12, R: 13.4 })).toEqual({ L: 11.4, R: 12.7 });
});

test('the first session back resets the ladder: the next one continues from it', () => {
  const back = ['L', 'R'].flatMap(hand => [1, 2, 3, 4].map(rep => ({
    id: `back-${hand}-${rep}`, session_id: 'back', date: '2027-03-01', grip: 'Micro', hand, set_num: 1, rep_num: rep,
    target_duration: 70, actual_time_s: rep === 1 ? 72 : 40, manual_load_kg: 11.5, avg_force_kg: null,
    prescribed_load_kg: 11.5, load_provenance: 'nominal_setting', failure_valid: true, end_reason: 'muscular_failure',
    rest_s: 20, session_started_at: `2027-03-01T1${rep}:00:00Z` })));
  const l = ladder('2027-03-04', [...history, ...back]);
  expect(l.decision).toBe('advance');
  expect(l.basis.date).toBe('2027-03-01');
  expect(l.loadByHand).toEqual({ L: 11.5, R: 11.5 });
});

test('an incomplete session looks up its earlier rung without the break rule', () => {
  // On Jan 5 the last session (Dec 7) is 29 days back, inside the window,
  // but the earlier rung it consults (Nov 10) is 56 days back.
  const rows = [...nov10, ...dec7Abandoned, ...dec7];
  expect(ladder('2027-01-05', rows)).toEqual(ladder(null, rows));
  expect(ladder('2027-01-05', rows).decision).toBe('incomplete');
});
