// Sparse grips take the population curve shape (audit 2026-12-11). Two holds
// near one duration can't identify a three-component curve: a tie-break used
// to choose between a fast-only and a slow-only fit, so 0.1 s on one hand
// moved the 70 s load between ~180 kg and ~11 kg.
import { buildThreeExpPriors, fitThreeExpAmps, predForceThreeExp, POPULATION_SHAPE_AMPS,
  SHAPE_MIN_SPAN, CURVE_MODEL_VERSION } from '../threeExp.js';
import { TAIL_B_PRIOR } from '../enduranceTail.js';
import { prescription } from '../prescription.js';
import { generateWarmupProtocol } from '../warmup.js';

const row = (hand, t, kg, grip = 'Micro', date = '2026-12-10') => ({
  id: `${grip}-${date}-${hand}`, grip, hand, date, session_id: `${grip}-${date}`,
  session_started_at: `${date}T10:00:00Z`, set_num: 1, rep_num: 1, rest_s: 20, actual_time_s: t,
  target_duration: 45, prescribed_load_kg: kg, weight_kg: kg, manual_load_kg: kg, avg_force_kg: null,
  load_provenance: 'nominal_setting', failure_valid: true, end_reason: 'muscular_failure',
});
const loadAt = (history, hand, T, grip = 'Micro') => prescription(history, hand, grip, T,
  { referenceDate: '2026-12-11', threeExpPriors: buildThreeExpPriors(history) }).value;

test('the population shape is the endurance-tail power law over the trained range', () => {
  expect(CURVE_MODEL_VERSION).toBe(3);
  expect(SHAPE_MIN_SPAN).toBe(2);
  for (const T of [10, 20, 45, 70, 115, 160, 220, 300]) {
    expect(predForceThreeExp(POPULATION_SHAPE_AMPS, T) / Math.pow(T, -TAIL_B_PRIOR)).toBeGreaterThan(0.95);
    expect(predForceThreeExp(POPULATION_SHAPE_AMPS, T) / Math.pow(T, -TAIL_B_PRIOR)).toBeLessThan(1.05);
  }
});

test('two holds near one duration give the same loads whichever hand was 0.1 s longer', () => {
  const same = [row('L', 160, 9), row('R', 160, 9)];
  const nudged = [row('L', 160, 9), row('R', 160.1, 9)];
  for (const T of [20, 70, 220]) expect(loadAt(nudged, 'L', T)).toBe(loadAt(same, 'L', T));
  // 9 kg held 160 s: shorter holds heavier, longer lighter, nothing absurd.
  expect(loadAt(same, 'L', 70)).toBeGreaterThan(9);
  expect(loadAt(same, 'L', 70)).toBeLessThan(18);   // was 180.8 kg
  expect(loadAt(same, 'L', 220)).toBeGreaterThan(6); // was 1.2 kg
  const [a, b, c] = buildThreeExpPriors(same).get('Micro');
  const scale = a / POPULATION_SHAPE_AMPS[0];
  expect(b / POPULATION_SHAPE_AMPS[1]).toBeCloseTo(scale, 9);
  expect(c / POPULATION_SHAPE_AMPS[2]).toBeCloseTo(scale, 9);
});

test('the audit case no longer reaches the 200 kg ceiling', () => {
  const history = [row('L', 160, 10), row('R', 163, 9)];
  expect(loadAt(history, 'L', 20)).toBeLessThan(40);  // was 200
  expect(loadAt(history, 'L', 70)).toBeLessThan(20);  // was 200
});

test('a grip with holds at least 2x apart is fit exactly as before', () => {
  const history = [row('L', 45, 20), row('R', 52, 19), row('L', 160, 11, 'Micro', '2026-12-11'), row('R', 150, 11, 'Micro', '2026-12-11')];
  const pts = history.map(r => ({ T: r.actual_time_s, F: r.manual_load_kg }));
  expect(buildThreeExpPriors(history).get('Micro')).toEqual(fitThreeExpAmps(pts, { lambda: 0 }));
});

test('the warm-up ramp uses the same prior and stays in a plausible range', () => {
  const history = [row('L', 160, 10, 'Crusher'), row('R', 163, 9, 'Crusher')];
  const protocol = generateWarmupProtocol({ history, bodyWeightKg: 70 });
  const targets = JSON.stringify(protocol).match(/"targetLoadKg":[0-9.]+/g).map(s => Number(s.split(':')[1]));
  expect(targets.length).toBeGreaterThan(0);
  expect(Math.max(...targets)).toBeLessThan(60); // was 1,271 kg
});
