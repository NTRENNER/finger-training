import { buildForceDurationSeries } from '../forceDurationHistory.js';
import { buildFreshLoadMap, prescription } from '../prescription.js';
import { buildThreeExpPriors, predForceThreeExp } from '../threeExp.js';

const day = i => '2026-12-0' + i;
const hold = (i, hand, kg, seconds, more = {}) => ({
  id: i + hand, date: day(i), hand, grip: 'Micro', session_id: 'am' + i,
  session_started_at: day(i) + 'T10:00Z', rep_num: 1, set_num: 1,
  actual_time_s: seconds, target_duration: seconds, failure_valid: true,
  manual_load_kg: kg, load_provenance: 'nominal_setting', ...more,
});
const history = [[23, 25], [19, 45], [16, 70], [14, 80], [11, 160], [12, 115]]
  .flatMap(([kg, t], i) => [hold(i+1, 'L', kg, t), hold(i+1, 'R', kg+3, t)]);
const later = hold(6, 'L', 2, 150, { id: 'pm6', session_id: 'pm', session_started_at: day(6) + 'T19:00Z' });
const opts = { referenceDate: '2026-12-07' };

test('History plots exactly the engine hand fits and recorded openers before load limits', () => {
  const rows = [...history, later, { ...later, id: 'set2', session_id: 'am6', set_num: 2 },
    { ...history[0], id: 'rep2', rep_num: 2, actual_time_s: 16 }];
  const freshMap = buildFreshLoadMap(rows), threeExpPriors = buildThreeExpPriors(rows);
  const series = buildForceDurationSeries(rows, { ...opts, freshMap, threeExpPriors });
  expect(series).toHaveLength(2);
  for (const { hand, dots, curve, ref180, bounded180 } of series) {
    const rx = prescription(rows, hand, 'Micro', 180, { ...opts, freshMap, threeExpPriors, captureCurve: true });
    expect(dots.map(p => p.x)).toEqual([25, 45, 70, 80, 160, 115]);
    expect(dots[0].y).toBe(hand === 'L' ? 23 : 26);
    const { amps, scale } = rx.curveSnapshot;
    expect(ref180).toBeCloseTo(predForceThreeExp(amps, 180) * scale, 10);
    expect(bounded180).toBe(rx.value);
    expect(curve.find(p => p.x === 180).y).toBe(ref180);
    expect(curve.find(p => p.x === 115).y).toBeCloseTo(hand === 'L' ? 12 : 15);
  }
});

test('all grips and each single hand agree, and later or optional work cannot shift the fit', () => {
  const all = buildForceDurationSeries([...history, later,
    ...history.map(r => ({ ...r, grip: 'Prime', session_id: 'prime' + r.session_id }))], opts);
  const [left] = buildForceDurationSeries(history, { ...opts, grip: 'Micro', hand: 'L' });
  expect(all).toHaveLength(4);
  expect(all.find(s => s.grip === 'Micro' && s.hand === 'L')).toEqual(left);
  const [base] = buildForceDurationSeries(history, { ...opts, grip: 'Micro', hand: 'L', basis: 'base' });
  expect(base.dots).toEqual(left.dots);
  const prior = buildThreeExpPriors(history);
  const rx = prescription(history, 'L', 'Micro', 180, { ...opts, threeExpPriors: prior, captureCurve: true });
  expect(base.ref180).toBeCloseTo(predForceThreeExp(rx.curveSnapshot.amps, 180));
  expect(base.bounded180).toBeNull();
});

test('an earlier interrupted attempt rules out an otherwise eligible afternoon opener', () => {
  const first = { ...history.at(-2), manual_load_kg: 0, failure_valid: false };
  expect(buildForceDurationSeries([first, later], opts)).toEqual([]);
  const [sparse] = buildForceDurationSeries([later], opts);
  expect(sparse.dots).toHaveLength(1);
  expect(sparse.ref180 == null).toBe(sparse.curve.length === 0);
});
