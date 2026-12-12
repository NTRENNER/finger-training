// Grip priors lean on the population curve shape where the holds can't decide
// (audit 2026-12-11). Two holds near one duration can't identify a
// three-component curve: a tie-break used to choose between a fast-only and a
// slow-only fit, so 0.1 s on one hand moved the 70 s load between ~180 kg and
// ~11 kg. Two clusters of holds had the same problem at any spacing.
import { buildThreeExpPriors, fitThreeExpAmps, predForceThreeExp, POPULATION_SHAPE_AMPS,
  GRIP_PRIOR_SHAPE_LAMBDA, CURVE_MODEL_VERSION } from '../threeExp.js';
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
  expect(CURVE_MODEL_VERSION).toBe(4);
  expect(GRIP_PRIOR_SHAPE_LAMBDA).toBe(0.01);
  for (const T of [10, 20, 45, 70, 115, 160, 220, 300]) {
    expect(predForceThreeExp(POPULATION_SHAPE_AMPS, T) / Math.pow(T, -TAIL_B_PRIOR)).toBeGreaterThan(0.95);
    expect(predForceThreeExp(POPULATION_SHAPE_AMPS, T) / Math.pow(T, -TAIL_B_PRIOR)).toBeLessThan(1.05);
  }
});

test('two holds near one duration give the same loads whichever hand was 0.1 s longer', () => {
  const same = [row('L', 160, 9), row('R', 160, 9)];
  const nudged = [row('L', 160, 9), row('R', 160.1, 9)];
  for (const T of [20, 70, 220]) expect(loadAt(nudged, 'L', T) / loadAt(same, 'L', T)).toBeCloseTo(1, 3);
  // 9 kg held 160 s: shorter holds heavier, longer lighter, nothing absurd.
  expect(loadAt(same, 'L', 70)).toBeGreaterThan(9);
  expect(loadAt(same, 'L', 70)).toBeLessThan(18);   // was 180.8 kg
  expect(loadAt(same, 'L', 220)).toBeGreaterThan(6); // was 1.2 kg
  const [a, b, c] = buildThreeExpPriors(same).get('Micro');
  const scale = a / POPULATION_SHAPE_AMPS[0];
  // One duration says nothing about shape, so the prior is the population shape.
  expect(b / POPULATION_SHAPE_AMPS[1]).toBeCloseTo(scale, 9);
  expect(c / POPULATION_SHAPE_AMPS[2]).toBeCloseTo(scale, 9);
});

test('the audit case no longer reaches the 200 kg ceiling', () => {
  const history = [row('L', 160, 10), row('R', 163, 9)];
  expect(loadAt(history, 'L', 20)).toBeLessThan(40);  // was 200
  expect(loadAt(history, 'L', 70)).toBeLessThan(20);  // was 200
});

// Two hold lengths a factor apart, the second at a steep drop (load ∝ 1/T).
const clusters = (t1, t2) => [row('L', t1, 10), row('R', t1 + 1, 10),
  row('L', t2, 10 * t1 / t2, 'Micro', '2026-12-11'), row('R', t2 - 1, 10 * t1 / t2, 'Micro', '2026-12-11')];

test('there is no cliff where the hold range crosses 2x', () => {
  // Curve v3 switched shape at exactly 2x: 13.9 kg at 299.9 s, 187 kg at 300 s.
  const below = loadAt(clusters(150, 299.9), 'L', 30), at = loadAt(clusters(150, 300), 'L', 30);
  expect(at / below).toBeCloseTo(1, 2);
  // The population shape from 10 kg at 150 s gives ~21 kg at 30 s.
  expect(at).toBeLessThan(25);
});

test('two clusters of holds cannot produce an absurd short-end load at any spacing', () => {
  // Free fit: 61 kg (100/420 s), 22 kg (60/300 s), 74 kg (120/200 s) at 30 s
  // from 10 kg holds. By the steep drop itself, 30 s would be 10 kg x t1/30.
  for (const [t1, t2] of [[100, 380], [100, 420], [60, 300], [120, 200]]) {
    expect(loadAt(clusters(t1, t2), 'L', 30)).toBeLessThan(10 * t1 / 30);
  }
});

test('a small nudge to any hold moves the prior smoothly', () => {
  for (const [t1, t2] of [[45, 220], [100, 400], [150, 300], [160, 163]]) {
    const a = loadAt(clusters(t1, t2), 'L', 30), b = loadAt(clusters(t1, t2 + 0.1), 'L', 30);
    expect(b / a).toBeCloseTo(1, 2);
  }
});

test('a grip with holds across the range keeps the curve its holds describe', () => {
  // Six durations off a curve steeper than the population shape (load ∝ T^-0.6).
  // Twelve points move at most ~2.5% toward the shape; more holds, less.
  const history = [20, 45, 70, 115, 160, 220].flatMap((t, i) => ['L', 'R'].map(h =>
    row(h, t, 40 * Math.pow(t, -0.6), 'Micro', `2026-12-0${i + 1}`)));
  const pts = history.map(r => ({ T: r.actual_time_s, F: r.manual_load_kg }));
  const prior = buildThreeExpPriors(history).get('Micro'), free = fitThreeExpAmps(pts, { lambda: 0 });
  for (const T of [20, 45, 70, 115, 160, 220]) {
    expect(Math.abs(predForceThreeExp(prior, T) / predForceThreeExp(free, T) - 1)).toBeLessThan(0.03);
  }
});

test('the warm-up ramp uses the same prior and stays in a plausible range', () => {
  const history = [row('L', 160, 10, 'Crusher'), row('R', 163, 9, 'Crusher')];
  const protocol = generateWarmupProtocol({ history, bodyWeightKg: 70 });
  const targets = JSON.stringify(protocol).match(/"targetLoadKg":[0-9.]+/g).map(s => Number(s.split(':')[1]));
  expect(targets.length).toBeGreaterThan(0);
  expect(Math.max(...targets)).toBeLessThan(60); // was 1,271 kg
});
