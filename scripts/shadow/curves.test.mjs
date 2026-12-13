import assert from 'node:assert/strict';
import test from 'node:test';
import { boundedCurveLoad, makeDay, makeForecast, forceAt, timeAt } from './curves.mjs';
import { buildThreeExpPriors, POPULATION_SHAPE_AMPS, predForceThreeExp, THREE_EXP_TAUS } from '../../src/model/threeExp.js';
import { buildFreshLoadMap, loadBounds, prescription } from '../../src/model/prescription.js';
import { buildPredictionModels } from '../../src/model/predictionTracking.js';
import { adaptiveShadowForce, buildAdaptiveShadow } from '../../src/model/adaptivePrediction.js';

const day = '2026-12-12';
function opener(i, hand, seconds, kg, extra = {}) {
  const date = '2026-12-' + String(i).padStart(2, '0');
  return {
    date, hand, grip: 'Micro', session_id: date, session_started_at: date + 'T12:00:00Z',
    id: date + hand, set_num: 1, rep_num: 1, target_duration: 70, rest_s: 20,
    actual_time_s: seconds, prescribed_load_kg: kg, avg_force_kg: kg, load_provenance: 'measured_force',
    failure_valid: true, end_reason: 'muscular_failure', ...extra,
  };
}
const prior = [opener(5, 'L', 25, 17), opener(5, 'R', 32, 18), opener(8, 'L', 150, 10), opener(9, 'R', 170, 11)];

test('v4 matches full production snapshots across durations, hands and fatigue inputs', () => {
  const history = prior.flatMap(r => [r, ...[2, 3].map(n => ({
    ...r, id: r.id + '-' + n, rep_num: n, actual_time_s: r.actual_time_s / n,
  })), { ...r, set_num: 2, id: r.id + '-extra', avg_force_kg: 70 }]);
  const opts = { referenceDate: day, threeExpPriors: buildThreeExpPriors(history),
    captureCurve: true, freshMap: buildFreshLoadMap(history) };
  const forecast = makeDay(history, day);
  for (const hand of ['L', 'R']) {
    const { v4 } = forecast('Micro', hand);
    assert.ok(Object.isFrozen(v4) && Object.isFrozen(v4.amps) && Object.isFrozen(v4.taus));
    for (const t of [5, 30, 70, 115, 160, 220]) {
      const live = prescription(history, hand, 'Micro', t, opts);
      assert.deepEqual(v4, { ...live.curveSnapshot, taus: THREE_EXP_TAUS });
      assert.equal(forceAt(v4, t), predForceThreeExp(live.curveSnapshot.amps, t) * live.scale);
    }
  }
});

test('matches prospective v4 and keeps a later session out when only an optional set survives', () => {
  const history = [...prior, opener(6, 'L', 45, 14), opener(7, 'L', 70, 13), opener(9, 'L', 125, 11)];
  const earlier = opener(11, 'L', 30, 12, { set_num: 2 });
  const later = opener(11, 'L', 40, 80, { session_id: 'later', id: 'later', session_started_at: '2026-12-11T20:00:00Z' });
  const rows = [...history, earlier, later];
  const { current } = buildPredictionModels(rows, 'Micro', 'L', 30, { referenceDate: day });
  const pair = makeForecast(rows, day, 'Micro', 'L');
  assert.equal(current.status, 'ready');
  for (const key of Object.keys(pair.v4)) assert.deepEqual(pair.v4[key], current[key]);
  assert.deepEqual(pair, makeForecast(history, day, 'Micro', 'L'));
});

test('the control changes only the grip prior and both curves anchor to a valid manual opener', () => {
  const r = opener(11, 'L', 85, 15, { avg_force_kg: null, manual_load_kg: 13, load_provenance: 'nominal_setting' });
  const history = [...prior, r];
  const { v4, control } = makeForecast(history, day, 'Micro', 'L');
  const X = history.map(x => predForceThreeExp(POPULATION_SHAPE_AMPS, x.actual_time_s));
  const multiplier = X.reduce((s, x, i) => s + x * (history[i].avg_force_kg ?? 13), 0)
    / X.reduce((s, x) => s + x * x, 0);
  const fixed = new Map([['Micro', POPULATION_SHAPE_AMPS.map(a => a * multiplier)]]);
  const expected = prescription(history, 'L', 'Micro', 30, {
    referenceDate: day, threeExpPriors: fixed, freshMap: buildFreshLoadMap(history), captureCurve: true,
  });
  assert.ok(Math.abs(forceAt(v4, 30) - forceAt(control, 30)) > 0.01);
  for (const c of [v4, control]) assert.ok(Math.abs(forceAt(c, 85) - 13) < 1e-10);
  for (const t of [5, 30, 160, 220]) {
    assert.ok(Math.abs(forceAt(control, t) - forceAt(expected.curveSnapshot, t)) < 1e-10);
  }
});

test('neither arm sees today, future, undated, invalid, warm-up or later-session outcomes', () => {
  const extra = [
    opener(12, 'R', 3, 80), opener(12, 'L', 2, 100), opener(13, 'L', 60, 30),
    opener(1, 'L', 120, 60, { date: null }), opener(2, 'L', 80, 80, { date: '2026-02-31' }),
    opener(3, 'L', 50, 110, { failure_valid: false }),
    opener(4, 'L', 5, 80, { force_recording: { session_protocol: { id: 'warmup_potentiation', version: 1 } } }),
    opener(8, 'L', 60, 100, { id: 'later', session_id: 'later', session_started_at: '2026-12-08T18:00:00Z' }),
  ];
  assert.deepEqual(makeForecast([...prior, ...extra], day, 'Micro', 'L'), makeForecast(prior, day, 'Micro', 'L'));
  assert.throws(() => makeDay(prior, '2026-02-31'), /valid/);
  assert.throws(() => makeDay([{ ...prior[0], user_id: 'a' }, { ...prior[1], user_id: 'b' }], day), /one athlete/);
});

test('a cold start remains unscored, two hands on one day can support a sparse fit', () => {
  const none = { v4: null, control: null };
  assert.deepEqual(makeForecast([], day, 'Micro', 'L'), none);
  assert.deepEqual(makeForecast([prior[0]], day, 'Micro', 'L'), none);
  assert.deepEqual(makeForecast(prior, day, 'Crusher', 'R'), none);
  assert.deepEqual(makeForecast([prior[0], prior[2]], day, 'Micro', 'R'), none);
  const first = prior.slice(0, 2).map(r => ({ ...r, force_recording: { basis: 'target_acquired' } }));
  for (const arm of Object.values(makeForecast(first, day, 'Micro', 'L'))) {
    assert.equal(arm.source_days, 1);
    assert.equal(arm.duration_basis, 'target_acquired');
  }
});

test('time inversion uses the serialized curve and declines unsupported loads', () => {
  const saved = JSON.parse(JSON.stringify(makeForecast(prior, day, 'Micro', 'L')));
  for (const c of Object.values(saved)) {
    for (const t of [1, 5.2, 70, 115, 219.98, 600]) {
      assert.ok(Math.abs(timeAt(c, forceAt(c, t)) - t) < 1e-8);
    }
    for (const kg of [0, -1, NaN, Infinity, forceAt(c, 1) * 1.01, forceAt(c, 600) * 0.99]) {
      assert.equal(timeAt(c, kg), null);
    }
    for (const s of [0, 601, NaN]) assert.equal(forceAt(c, s), null);
  }
  assert.equal(forceAt(null, 70), null);
  assert.equal(timeAt(null, 20), null);
});

test('the challenger controls match the curve the app freezes for established-recent-v2', () => {
  const history = [[1, 20, 24], [2, 45, 19], [3, 70, 16], [4, 110, 13], [6, 150, 11], [7, 200, 9.5], [9, 60, 17.5]]
    .flatMap(([i, s, kg]) => [opener(i, 'L', s, kg), opener(i, 'R', s * 1.1, kg * 0.95)]);
  const { adaptive } = buildPredictionModels(history, 'Micro', 'L', 70, { referenceDate: day });
  assert.equal(adaptive.status, 'ready');
  const challenger = makeDay(history, day, { control: 'challenger' })('Micro', 'L').control;
  const established = makeDay(history, day, { control: 'established' })('Micro', 'L').control;
  assert.deepEqual([...challenger.times], adaptive.times);
  assert.deepEqual([...challenger.forces], adaptive.forces);
  assert.deepEqual([...established.amps], adaptive.established_amps);
  for (const c of [challenger, established]) assert.equal(c.duration_basis, adaptive.duration_basis);
  for (const t of [5, 33, 70, 117.5, 220, 600]) {
    assert.equal(forceAt(challenger, t), adaptiveShadowForce(adaptive, t));
    assert.ok(Math.abs(forceAt(established, t) - predForceThreeExp(adaptive.established_amps, t)) < 1e-12);
    assert.ok(Math.abs(timeAt(challenger, forceAt(challenger, t)) - t) < 1e-6);
  }
  // Fewer than five earlier days: the app has no challenger, so neither does the replay.
  assert.equal(makeDay(history.filter(r => r.date < '2026-12-04'), day, { control: 'challenger' })('Micro', 'L').control, null);
  assert.throws(() => makeDay(history, day, { control: 'other' }), /Unknown control/);
});

test('the anchor controls change only the latest-opener rescaling', () => {
  const history = [[1, 20, 24], [2, 45, 19], [3, 70, 16], [4, 110, 13], [6, 150, 11], [7, 200, 9.5], [9, 60, 17.5]]
    .flatMap(([i, s, kg]) => [opener(i, 'L', s, kg), opener(i, 'R', s * 1.1, kg * 0.95)]);
  const forecast = arm => makeDay(history, day, { control: arm })('Micro', 'L');
  const { v4, control: unanchored } = forecast('unanchored');
  assert.notEqual(v4.scale, 1);
  assert.deepEqual(unanchored, { ...v4, scale: 1 });
  const challenger = forecast('challenger').control, anchored = forecast('anchored_challenger');
  assert.deepEqual(anchored.v4, v4);
  // The newest opener (December 9, 60 s at 17.5 kg) anchors both curves.
  assert.ok(Math.abs(forceAt(v4, 60) - 17.5) < 1e-10);
  assert.ok(Math.abs(forceAt(anchored.control, 60) - 17.5) < 1e-10);
  const ratio = 17.5 / forceAt(challenger, 60);
  assert.ok(Math.abs(ratio - 1) > 0.001);
  for (const t of [5, 33, 70, 117.5, 220, 600]) {
    assert.ok(Math.abs(forceAt(anchored.control, t) / forceAt(challenger, t) - ratio) < 1e-12);
  }
  assert.deepEqual([...anchored.control.times], [...challenger.times]);
  assert.equal(anchored.control.duration_basis, challenger.duration_basis);
  // With no opener in v4's 30-day lookback, neither curve is rescaled.
  const late = '2027-01-20';
  const old = makeDay(history, late, { control: 'anchored_challenger' })('Micro', 'L');
  assert.equal(old.v4.scale, 1);
  assert.ok(Array.isArray(old.control?.forces));
  assert.deepEqual(old.control, makeDay(history, late, { control: 'challenger' })('Micro', 'L').control);
  assert.deepEqual(makeDay(history, late, { control: 'unanchored' })('Micro', 'L').control, old.v4);
});

test('bounded loads match the app: prescription() for v4, the planned recommendation for the challenger', () => {
  const history = [[1, 20, 24], [2, 45, 19], [3, 70, 16], [4, 110, 13], [6, 150, 11], [7, 200, 9.5], [9, 60, 17.5]]
    .flatMap(([i, s, kg]) => [opener(i, 'L', s, kg), opener(i, 'R', s * 1.1, kg * 0.95)]);
  const opts = { referenceDate: day, threeExpPriors: buildThreeExpPriors(history), freshMap: buildFreshLoadMap(history) };
  const day4 = arm => makeDay(history, day, { control: arm, bounded: true })('Micro', 'L');
  const unanchored = day4('unanchored'), challenger = day4('challenger'), anchored = day4('anchored_challenger');
  const raw = { u: [], c: [] };
  for (const t of [8, 15, 45, 60, 117.5, 200, 330, 600]) {
    const live = prescription(history, 'L', 'Micro', t, opts).value;
    for (const d of [unanchored, challenger, anchored]) assert.equal(d.bounded(t).v4, live);
    // The same bounds at the snapshot's scale reproduce prescription(); scale 1 drops only the anchor.
    assert.ok(prescription(history, 'L', 'Micro', t, { ...opts, captureCurve: true }).curveSnapshot);
    const { capValue } = loadBounds(history, 'L', 'Micro', t, { referenceDate: day,
      capacityHistory: history.filter(r => r.set_num === 1) });
    assert.equal(boundedCurveLoad(unanchored.v4, unanchored.v4.scale, t, capValue), live);
    assert.equal(unanchored.bounded(t).control, boundedCurveLoad(unanchored.v4, 1, t, capValue));
    const app = buildAdaptiveShadow(history, 'L', 'Micro', t, day);
    assert.equal(challenger.bounded(t).control, t >= 12 ? app.planned_recommendation_kg : null);
    raw.u.push(unanchored.bounded(t).control !== live);
    raw.c.push(anchored.bounded(t).control !== challenger.bounded(t).control);
  }
  // Both anchor controls move some loads; the floor and caps hold others.
  assert.ok(raw.u.some(Boolean) && raw.c.some(Boolean));
  assert.throws(() => makeDay(history, day, { control: 'established', bounded: true }), /no bounded load/);
  assert.equal(makeDay(history, day)('Micro', 'L').bounded, undefined);
});
