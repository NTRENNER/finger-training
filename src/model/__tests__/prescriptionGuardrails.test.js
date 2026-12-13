import { coachingRecommendationContinuous } from '../coaching.js';
import { buildSessionDecision } from '../decisionLog.js';
import { computeDensityLadder, resolveDensityLadderLoads } from '../densityLadder.js';
import { curveFitReps } from '../load.js';
import { peakMeasurementRecord } from '../peakTest.js';
import { limitPlannedLoad, nominalPrescription, plannedLoadBounds, prescription, repKey } from '../prescription.js';
import { buildThreeExpPriors } from '../threeExp.js';
import { zoneOf } from '../zones.js';

const day = d => '2026-12-' + String(d).padStart(2, '0');
const hand = 'L', grip = 'Micro';
const peak = peakMeasurementRecord({
  stats: { actualTime: 3, avgForce: 19, peakForce: 20, failureValid: true },
  hand, round: 1, grip, sessionId: 'peak', date: day(8), startedAt: day(8) + 'T12:00:00Z',
  firstHand: hand, source: 'warmup',
});
const opener = (d, t, kg, manual = false) => ({
  hand, grip, date: day(d), id: 'r' + d, session_id: 's' + d,
  session_started_at: day(d) + 'T10:00:00Z', set_num: 1, rep_num: 1, rest_s: 20,
  actual_time_s: t, target_duration: t, failure_valid: true, end_reason: 'muscular_failure',
  ...(manual ? { manual_load_kg: kg, load_provenance: 'nominal_setting' }
    : { avg_force_kg: kg, load_provenance: 'measured_force' }),
});
const old = { ...opener(1, 160, 12, true), date: '2026-10-10', session_started_at: '2026-10-10T10:00:00Z' };
const manual = { ...opener(9, 160, 10, true), target_duration: 70, session_id: 'second', id: 'second' };
const tail = [[30, 20], [70, 15], [115, 13], [160, 9], [220, 8], [30, 50]].map(
  ([t, kg], i) => opener(i + 1, t, kg));

beforeEach(() => jest.useFakeTimers().setSystemTime(new Date(2026, 11, 11, 10)));
afterEach(() => jest.useRealTimers());

test.each([
  ['unknown session order', opener(9, 70, 13), null],
  ['a later hold after activity without a load', { ...opener(9, 70, null), failure_valid: false,
    force_recording: { load_missing: true, capacity_eligible: false } }, day(9) + 'T11:00:00Z'],
])('%s cannot be converted into a manual estimate', (_, first, start) => {
  const history = [peak, first, { ...manual, session_started_at: start }];
  expect(curveFitReps(history)).toHaveLength(0);
  expect(prescription(history, hand, grip, 70)).toBeNull();
  expect(nominalPrescription(history, hand, grip, 70)).toBeNull();
  expect(coachingRecommendationContinuous(history, grip)).toBeNull();
});

test('an eligible older manual opener is capped before the return reduction', () => {
  const history = [old, peak];
  const p = prescription(history, hand, grip, 30);
  expect(p).toMatchObject({ source: 'manual-load-estimate', value: 19, peakCapKg: 19, peakCapped: true });
  expect(nominalPrescription(history, hand, grip, 30)).toEqual(p);
  const ladder = computeDensityLadder(history, grip, zoneOf(30), { today: day(11) });
  expect(ladder.decision).toBe('return');
  expect(resolveDensityLadderLoads(ladder, { L: p.value })).toEqual({ L: 18.1 });
  expect(resolveDensityLadderLoads(ladder, { L: 30 })).toEqual({ L: 18.1 });
  expect(resolveDensityLadderLoads(ladder, { L: 30, R: 40 })).toEqual({ L: 18.1 });
});

test('a final load ceiling preserves reductions and does not fill an absent hand', () => {
  const bounds = plannedLoadBounds([peak, opener(10, 45, 15)], hand, grip, 45);
  expect(bounds.floorKg).toBe(15);
  expect(limitPlannedLoad(23, bounds)).toBe(19);
  expect(limitPlannedLoad(12.345, bounds)).toBe(12.345);
  for (const v of [0, -2, null, undefined, NaN, Infinity]) expect(limitPlannedLoad(v, bounds)).toBeNull();
});

const audit = (history, t) => buildSessionDecision({
  grip, history, threeExpPriors: buildThreeExpPriors(history), source: 'curve', selected: { t_s: t },
}).curve.by_hand.L;

test('the endurance ceiling does not claim an absent peak cap', () => {
  const log = audit(tail, 180);
  expect(log.bounds).toMatchObject({ endurance_ceiled: true, peak_capped: false });
  expect(log.bound_stages).toEqual([{ reason: 'endurance_ceiling', from_kg: expect.any(Number), to_kg: log.curve_load_kg }]);
});

test('the extrapolation floor does not claim a demonstrated capacity floor', () => {
  const log = audit([opener(1, 20, 20), opener(2, 40, 14)], 180);
  expect(log.bounds).toMatchObject({ extrapolation_floored: true, capacity_floored: false });
  expect(log.bound_stages).toEqual([{ reason: 'extrapolation_floor', from_kg: expect.any(Number), to_kg: log.curve_load_kg }]);
});

test('a floor followed by a peak cap records both stages even if the net change is zero', () => {
  const history = [peak, opener(9, 45, 23), opener(10, 45, 19)];
  const log = audit(history, 45);
  expect(log.bounds).toMatchObject({ capacity_floored: true, peak_capped: true });
  expect(log.bound_stages).toEqual([
    { reason: 'demonstrated_capacity_floor', from_kg: 19, to_kg: 23 },
    { reason: 'peak_cap', from_kg: 23, to_kg: 19 },
  ]);
});

test('History can request the exact fitted rows without adding them to saved decisions', () => {
  const history = [...tail, peak, manual, { ...manual, rep_num: 2, id: 'later' }];
  const opts = { threeExpPriors: buildThreeExpPriors(history), captureCurve: true };
  const p = prescription(history, hand, grip, 70, { ...opts, captureFitRows: true });
  expect(p.fitRows).toEqual([...tail, manual]);
  expect(prescription(history, hand, grip, 70, opts)).not.toHaveProperty('fitRows');
  expect(audit(history, 70)).not.toHaveProperty('fitRows');
});

test('an unsupported extreme cannot become a 200 kg workout target', () => {
  const extreme = { ...old, manual_load_kg: 100 };
  const p = prescription([extreme], hand, grip, 30);
  expect(p.value).toBeNull();
  expect(p.peakCapped).toBe(false);
  expect(p.boundStages.at(-1)).toEqual({ reason: 'unsupported_load', from_kg: 200, to_kg: null });
  expect(limitPlannedLoad(200, {})).toBeNull();
  expect(limitPlannedLoad(199.99, {})).toBeNull();
  // A genuine measurement can constrain the estimate to a supported load.
  expect(prescription([extreme, peak], hand, grip, 30).value).toBe(19);
});

test('rounding a tapered floor to workout precision cannot exceed an effective endurance ceiling', () => {
  const bounds = { floorKg: 9.87, endCeilKg: 9, peakCapKg: 19 };
  expect(limitPlannedLoad(15, bounds)).toBe(9.8);
  expect(limitPlannedLoad(9.76, bounds)).toBe(9.76);
  // The check also accepts the public prescription shape.
  expect(limitPlannedLoad(19, { capacityFloorKg: 9.87, enduranceCeilKg: 9 })).toBe(9.8);
});

test('overload cannot turn a 19 kg recommendation into an over-limit target', () => {
  const history = [peak, ...[160, 30, 45, 115, 70, 220, 100].map((t, i) => opener(i + 1, t, 24, true))];
  const rec = coachingRecommendationContinuous(history, grip, { tMin: 30, tMax: 30, overload: true });
  expect(rec.overloadFactor).toBeGreaterThan(1);
  expect(rec.loadKg).toBe(19);
  expect(rec.loadByHand.L).toBe(19);
  expect(rec.peakCapped).toBe(true);
});

test('recalibration and return plans cannot bypass the duration-specific endurance ceiling', () => {
  const history = [...tail, ...[260, 145, 126, 97].map((t, i) => ({
    ...opener(10, t, 23, true), target_duration: 180, id: 'last-' + i, rep_num: i + 1,
  }))];
  const limits = plannedLoadBounds(history, hand, grip, 180);
  const ceiling = Math.max(limits.endCeilKg, limits.floorKg);
  expect(ceiling).toBeLessThan(23);
  const ladder = computeDensityLadder(history, grip, zoneOf(180));
  expect(ladder.decision).toBe('recalibrate_up');
  expect(ladder.basis.boundedByHand.L).toEqual({ from: 23, to: ceiling });
  expect(resolveDensityLadderLoads(ladder, { L: 23 })).toEqual({ L: ceiling });
  expect(resolveDensityLadderLoads(ladder, {})).toEqual({ L: ceiling });
  const returning = computeDensityLadder(history, grip, zoneOf(180), { today: '2027-01-20', targetDuration: 180 });
  expect(returning.decision).toBe('return');
  expect(resolveDensityLadderLoads(returning, { L: 23 }).L).toBeCloseTo(ceiling * 0.95, 1);
});

test('a reconciled recording interval never increases a previously earned pin', () => {
  const acquired = { ...opener(6, 44, 20), force_recording: { basis: 'target_acquired', acquisition_s: 2 } };
  const history = [opener(5, 120, 13), acquired, ...[45, 39, 36, 33].map((t, i) => ({
    ...opener(10, t, 15, true), target_duration: 45, id: 'last-' + i, rep_num: i + 1,
  }))];
  // The fitted curve uses the reconciled 46 s hold. The ladder still uses
  // the original 44 s for its demonstrated floor, as it did in the pilot.
  expect(plannedLoadBounds(history, hand, grip, 45).floorKg).toBe(20);
  const ladder = computeDensityLadder(history, grip, zoneOf(45));
  expect(ladder.loadByHand.L).toBe(15);
  expect(resolveDensityLadderLoads(ladder, { L: 20 })).toEqual({ L: 15 });
});

test('a sparse hand with no valid estimate stays unassigned in the recommendation', () => {
  const history = [peak, { ...old, manual_load_kg: null, avg_force_kg: 12, load_provenance: 'measured_force' }];
  const rec = coachingRecommendationContinuous(history, grip, { tMin: 30, tMax: 30, overload: false });
  expect(prescription(history, hand, grip, 30)).toBeNull();
  expect(rec.T).toBe(30);
  expect(rec.loadByHand.L).toBeNull();
  expect(rec.loadKg).toBeNull();
});

test('both ceiling flags require two distinct reductions in order', () => {
  const lowerPeak = { ...peak, peak_force_kg: 12, avg_force_kg: 11 };
  const log = audit([...tail, lowerPeak], 180);
  expect(log.bounds).toMatchObject({ peak_capped: true, endurance_ceiled: true });
  expect(log.bound_stages).toEqual([
    { reason: 'peak_cap', from_kg: expect.any(Number), to_kg: 11.4 },
    { reason: 'endurance_ceiling', from_kg: 11.4, to_kg: log.curve_load_kg },
  ]);
});

test('a manual estimate cannot recover a rejected opener or look forward in a replay', () => {
  const opts = { freshMap: new Map([[repKey(old), { capacityEligible: false }]]) };
  for (const estimate of [prescription, nominalPrescription]) {
    expect(estimate([old], hand, grip, 30, opts)).toBeNull();
    expect(estimate([old], hand, grip, 30, { referenceDate: old.date })).toBeNull();
  }
});
