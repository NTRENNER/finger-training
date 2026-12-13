import { createReleaseDetector, createTargetFailureDetector, repDetectionThresholds, TARGET_FAILURE_POLICY } from '../targetFailure.js';
import { recordCapacityForce } from '../forceRecording.js';
const lb = .45359237;
const trace = (seconds, fn, step = 10) => Array.from({length: seconds * 1000 / step + 1}, (_, i) => ({ts:i*step, kg:fn(i*step/1000), at:100000+i*step}));
function run(samples, target) {
  const detector = createTargetFailureDetector(target);
  let result;
  for (const sample of samples) result = detector(sample);
  return { detector, result };
}
test('14 lb target accepts a steady 13.5 lb hold without an exact-target spike', () => {
  const { detector, result } = run(trace(10, () => 13.5 * lb), 14 * lb);
  expect(result).toBeNull();
  expect(detector.snapshot().startTs).toBe(0);
  expect(detector.finish(10000)).toMatchObject({endTs:10000,targetAcquired:true,reason:'release'});
});
test('an explicit failed acquisition cannot be overruled by a copied averaging timestamp', () => {
  const samples = trace(3, t => t < 0.05 ? 20.2 : 15);
  const { detector } = run(samples, 20);
  const decision = { ...detector.finish(3000), averageStartTs: 0, pullStartTs: 0,
    startTs: 0, stopReason: 'release', summary: detector.snapshot() };
  expect(decision.targetAcquired).toBe(false);
  expect(recordCapacityForce(samples, 3000, 20, decision)).toMatchObject({
    failureValid: false, endReason: 'target_not_reached',
    forceRecording: { capacity_eligible: false, sustained_acquisition_s: null,
      credited_end_at_ms: null, recording_stop_reason: 'release', activity: { duration_s: 3 } },
  });
});

test('14 lb target settling at 12.5 confirms a loss at its smoothed onset', () => {
  const { result } = run(trace(12, t => (t < 5 ? 13.5 : 12.5) * lb), 14 * lb);
  expect(result).toMatchObject({targetAcquired:true,reason:'sustained_force_loss'});
  expect(result.endTs).toBeGreaterThanOrEqual(5000);
  expect(result.endTs).toBeLessThanOrEqual(5300);
});
test.each([1, 1.5, 2])('%s second partial adjustment and a steady return preserve the rep', dip => {
  const { detector, result } = run(trace(15, t => (t >= 5 && t < 5 + dip ? 80 : 100) * lb), 100 * lb);
  expect(result).toBeNull();
  expect(detector.snapshot().excursions).toHaveLength(1);
  expect(detector.finish(15000).endTs).toBe(15000);
});
test('gradual decline is detected using recent force despite a long strong opening', () => {
  const { result } = run(trace(75, t => Math.max(80, 100 - Math.max(0, t - 60) * 2) * lb), 100 * lb);
  expect(result.endTs).toBeGreaterThan(63000);
  expect(result.endTs).toBeLessThan(64000);
});
test('100 ms spikes cannot repeatedly reset a sustained loss', () => {
  const { result } = run(trace(20, t => t < 5 ? 20 : Math.round(t*1000) % 1000 < 100 ? 18.7 : 18), 20);
  expect(result.endTs).toBeGreaterThanOrEqual(5000);
  expect(result.endTs).toBeLessThan(5400);
});
test('a return shorter than the recovery window does not clear a loss', () => {
  const { detector, result } = run(trace(12, t => t < 5 || (t >= 7 && t < 7.4) ? 25 : 20), 25);
  expect(result.endTs).toBeLessThan(5300);
  expect(detector.snapshot().excursions).toHaveLength(0);
});
test('separate fully recovered dips do not accumulate to a failure', () => {
  const { detector, result } = run(trace(20, t => t < 3 || t % 5 >= 2 ? 25 : 20), 25);
  expect(result).toBeNull();
  expect(detector.snapshot().excursions.length).toBeGreaterThan(1);
});
test('continuing after an adjustment preserves the clock and re-arms after recovery', () => {
  const detector = createTargetFailureDetector(25);
  for (const sample of trace(8, t => t < 3 ? 25 : 20)) detector(sample);
  expect(detector.snapshot(false).status).toBe('complete');
  expect(detector.snapshot(false).endTs).toBeGreaterThanOrEqual(3000);
  expect(detector.snapshot(false).endTs).toBeLessThan(3400);
  expect(detector.continueRep()).toBe(true);
  expect(detector.snapshot(false)).toMatchObject({ status: 'holding', endTs: null, pendingEndTs: null });

  for (const sample of trace(3, t => t < 1 ? 20 : 25)) detector({ ...sample, ts: sample.ts + 8100 });
  for (const sample of trace(5, () => 20)) detector({ ...sample, ts: sample.ts + 11200 });
  expect(detector.snapshot(false)).toMatchObject({ status: 'complete' });
  expect(detector.snapshot(false).endTs).toBeGreaterThan(11000);
  expect(detector.snapshot().continued_adjustment_count).toBe(1);
});
test('short initial spikes do not acquire a working hold', () => {
  const { detector, result } = run(trace(8, t => t < .1 ? 25 : 15), 25);
  expect(result).toBeNull();
  expect(detector.finish(8000).targetAcquired).toBe(false);
});
test('confirmation takes four seconds from loss, not from acquisition', () => {
  const samples = trace(15, t => t < 5 ? 25 : 20);
  const detector = createTargetFailureDetector(25);
  let first;
  for (const sample of samples) if (detector(sample)) { first = sample; break; }
  const result = detector(first);
  expect(first.ts - result.endTs).toBe(4000);
});
test('release stops at physical release, excluding its confirmation delay', () => {
  const samples = trace(6, t => t < 5 ? 25 : 0);
  const { detector } = run(samples, 25);
  const decision = {...detector.finish(5000),activityEndTs:5000,stopReason:'release',summary:detector.snapshot()};
  expect(decision).toMatchObject({endTs:5000,reason:'release'});
  expect(recordCapacityForce(samples, decision.endTs, 25, decision)).toMatchObject({actualTime:5,avgForce:25,
    forceRecording:{failure_policy:{version:13},recording_stop_reason:'release',capacity_end_reason:'release'}});
});
test('sag tail is physical activity but not credited hold time or rest', () => {
  const samples = trace(12, t => t < 5 ? 25 : t < 11 ? 20 : 0);
  const { detector } = run(samples, 25);
  const decision = {...detector.finish(11000),activityEndTs:11000,stopReason:'release',summary:detector.snapshot()};
  const stats = recordCapacityForce(samples, decision.endTs, 25, decision);
  expect(stats.actualTime).toBeLessThan(5.3);
  expect(stats.forceRecording.activity).toMatchObject({duration_s:11,ended_at_ms:111000,impulse_kg_s:245});
  expect(stats.endedAtMs).toBeLessThan(105300);
});
test('recovered dips retain elapsed credit and measured force, without claiming all time was in band', () => {
  const samples = trace(12, t => t >= 5 && t < 7 ? 20 : 25);
  const { detector } = run(samples, 25);
  const decision = {...detector.finish(12000),activityEndTs:12000,stopReason:'release',summary:detector.snapshot()};
  const stats = recordCapacityForce(samples, 12000, 25, decision);
  expect(stats.actualTime).toBe(12);
  expect(stats.avgForce).toBeCloseTo(290/12);
  expect(stats.forceRecording.target_band_time_s).toBe(10);
  expect(stats.forceRecording.target_band_fraction).toBeCloseTo(10/12);
});
test('substantial recovered unloading is preserved but excluded from continuous capacity', () => {
  const samples = trace(12, t => t >= 5 && t < 5.5 ? 0 : 25);
  const { detector } = run(samples, 25);
  const decision = {...detector.finish(12000),activityEndTs:12000,stopReason:'release'};
  expect(recordCapacityForce(samples,12000,25,decision).forceRecording)
    .toMatchObject({capacity_eligible:false,continuity:'intermittent',activity:{duration_s:12}});
});
test('light targets retain an absolute allowance bounded by 20 percent', () => {
  expect(run(trace(8, () => .81), 1).result).toBeNull();
  expect(run(trace(8, t => t < 2 ? 1 : .79), 1).result).not.toBeNull();
});
test.each([null, 0, -1, NaN, Infinity])('invalid target %s cannot create a failure', target => {
  expect(run(trace(8, t => t < 1 ? 20 : 0), target).result).toBeNull();
});
test('targeted release scales with target above a floor; untargeted warmups keep legacy thresholds', () => {
  // 10% of target, with a 0.5 kg floor so tiny targets don't fall under
  // the handle's own weight. The user may hold the device after a release.
  expect(repDetectionThresholds(25)).toEqual({startKg:4,releaseKg:2.5});
  expect(repDetectionThresholds(2.5)).toEqual({startKg:2,releaseKg:.5});
  expect(repDetectionThresholds(50)).toEqual({startKg:5.5,releaseKg:5});
  expect(repDetectionThresholds(77)).toEqual({startKg:8.2,releaseKg:7.7});
  expect(repDetectionThresholds(null)).toEqual({startKg:4,releaseKg:3});
});
test.each([.75, 2.5, 25, 40, 50, 77, 150])('target %s always starts above its release threshold', target => {
  const { startKg, releaseKg } = repDetectionThresholds(target);
  expect(startKg).toBeGreaterThan(releaseKg);
});
test('release accepts a sustained residual-load plateau after a distinct unload', () => {
  const detector = createReleaseDetector(2.5);
  expect(detector({ ts: 0, kg: 25 })).toBeNull();
  expect(detector({ ts: 500, kg: 5 })).toBeNull();
  expect(detector({ ts: 1000, kg: 4.5 })).toBeNull();
  expect(detector({ ts: 1499, kg: 5 })).toBeNull();
  expect(detector({ ts: 1500, kg: 5 })).toMatchObject({
    released: true, startTs: 500, confirmedTs: 1500, method: 'distinct_unload', residualKg: 5,
  });
});
test.each([[5, 2], [6, 2]])('release accepts a %s kg hold resting at a %s kg device load', (workingKg, residualKg) => {
  const detector = createReleaseDetector(Math.max(.5, workingKg * .1));
  expect(detector({ ts: 0, kg: workingKg })).toBeNull();
  expect(detector({ ts: 500, kg: residualKg })).toBeNull();
  expect(detector({ ts: 1000, kg: residualKg })).toBeNull();
  expect(detector({ ts: 1500, kg: residualKg })).toMatchObject({
    released: true, startTs: 500, confirmedTs: 1500, method: 'distinct_unload', residualKg,
  });
});
test('gradual fatigue and brief unloading do not count as release', () => {
  const gradual = createReleaseDetector(2.5);
  [25, 21, 17, 13, 9, 6].forEach((kg, index) => gradual({ ts: index * 500, kg }));
  expect(gradual.snapshot().result).toBeNull();
  const brief = createReleaseDetector(2.5);
  expect(brief({ ts: 0, kg: 25 })).toBeNull();
  expect(brief({ ts: 500, kg: 5 })).toBeNull();
  expect(brief({ ts: 1000, kg: 20 })).toBeNull();
  expect(brief({ ts: 2000, kg: 20 })).toBeNull();
  expect(brief.snapshot().result).toBeNull();
});
test('audit runs cover acquisition through the last evaluated sample without gaps',()=>{
  const {detector}=run(trace(15,t=>t>=5&&t<7?20:25),25);
  const runs=detector.snapshot().runs;
  expect(runs[0].from_ms).toBe(0);
  expect(runs.at(-1).to_ms).toBe(15000);
  for(let i=1;i<runs.length;i++) expect(runs[i].from_ms).toBe(runs[i-1].to_ms);
});

test('long oscillating holds retain bounded first/last audit details and complete totals',()=>{
 const samples=trace(220,t=>t<3||t%2>=.6?20:17);
 const full=run(samples,20).detector.snapshot();
 expect(full.excursion_count).toBeGreaterThan(100);
 expect(full.excursions).toHaveLength(16);
 expect(full.runs).toHaveLength(16);
 expect(full.excursions_truncated).toBe(true);
 expect(full.runs_truncated).toBe(true);
 expect(full.recovered_excursion_ms).toBeGreaterThan(100000);
 expect(full.below_boundary_ms).toBeGreaterThan(40000);
 const short=run(samples.filter(s=>s.ts<=20000),20).detector.snapshot();
 expect(full.excursions.slice(0,8)).toEqual(short.excursions.slice(0,8));
 expect(full.runs.slice(0,8)).toEqual(short.runs.slice(0,8));
 expect(full.excursions.at(-1).recovered_at_ms).toBeGreaterThan(215000);
 expect(JSON.stringify(full).length).toBeLessThan(2600);
 const origin=1730000000000;
 const shifted=run(samples.map(s=>({...s,ts:s.ts+origin})),20).detector;
 expect(shifted.snapshot()).toEqual(full);
 expect(shifted.snapshot(false).startTs).toBe(origin);
 expect(shifted.snapshot(false).runs).toBeUndefined();
});

// Reconstructed from the stored smoothed runs of the 2026-11-04 Prime left
// rep 3 (2.8 kg target): settling dips below the boundary, each return
// shorter than the recovery window. Policy v11 confirmed a failure at
// ~5.85 s back-dated to ~1.84 s while the athlete kept pulling above
// target; force was below the boundary for only ~65% of that window. Raw
// edges lead the smoothed ones by the 300 ms smoothing. v12 requires the
// loss to be mostly below (75%), so the hold runs on to its real failure.
test('settling dips on a light grip are not a failure; the hold runs to its real failure', () => {
  const below = [[1.62, 2.31], [2.48, 2.71], [3.09, 5.12]];
  const settle = t => below.some(([a, b]) => t >= a && t < b) ? 2.1 : t < 30 ? 3.0 : 2.0;
  const detector = createTargetFailureDetector(2.8);
  let result = null;
  for (const s of trace(40, settle)) result = detector(s) || result;
  // The settling dips recover; the real loss starts at 30 s and is credited there.
  expect(result).toMatchObject({ reason: 'sustained_force_loss' });
  expect(result.endTs).toBeGreaterThanOrEqual(30000);
  expect(result.endTs).toBeLessThan(30400);
  expect(result.confirmedTs - result.endTs).toBeLessThan(4100);
  expect(detector.snapshot().excursions.length).toBeGreaterThan(0);
});

// A real loss with brief surges still confirms on time (Prime 2026-10-29:
// 90% below over the window, returns of at most ~400 ms).
test('a loss that is mostly below the boundary still confirms at the deadline', () => {
  const surges = [[12.0, 12.4], [13.5, 13.8]];
  const failing = t => t < 10 ? 3.3 : surges.some(([a, b]) => t >= a && t < b) ? 3.3 : 2.4;
  const { result } = run(trace(16, failing), 3.3);
  expect(result).toMatchObject({ reason: 'sustained_force_loss' });
  expect(result.endTs).toBeGreaterThanOrEqual(10000);
  expect(result.endTs).toBeLessThan(10400);
  expect(result.confirmedTs - result.endTs).toBeLessThan(4300);
});

// Policy v11 confirmed the same settling trace: the change is the sustained
// fraction, not the boundary or the windows.
test('only the sustained fraction separates settling from failure', () => {
  expect(TARGET_FAILURE_POLICY).toMatchObject({ version: 13, sustained_fraction: 0.75,
    confirmation_ms: 4000, recovery_ms: 750, below_target_fraction: 0.93 });
});
