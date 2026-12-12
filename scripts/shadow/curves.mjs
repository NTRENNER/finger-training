// Offline only. Both arms use the same production fit, hand adjustment and
// latest-opener anchor. Only the grip prior differs.
import { buildThreeExpPriors, CURVE_MODEL_VERSION, POPULATION_SHAPE_AMPS,
  predForceThreeExp, THREE_EXP_TAUS } from '../../src/model/threeExp.js';
import { curveFitReps, effectiveLoad } from '../../src/model/load.js';
import { isPotentiationMeasurement } from '../../src/model/potentiationRfd.js';
import { buildFreshLoadMap, prescription } from '../../src/model/prescription.js';

const positive = x => Number.isFinite(x) && x > 0;
const validDay = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s)
  && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s);

// Match the least-squares scaling inside threeExp.js populationShapePrior.
// Stop before the grip-level shape fit. Never grant the control a prior
// where production doesn't have one.
function fixedShapePriors(training, incumbent) {
  const totals = new Map();
  for (const r of curveFitReps(training)) {
    if (!incumbent.has(r.grip)) continue;
    const s = totals.get(r.grip) ?? { xy: 0, xx: 0 };
    const shape = predForceThreeExp(POPULATION_SHAPE_AMPS, r.actual_time_s);
    s.xy += effectiveLoad(r) * shape;
    s.xx += shape * shape;
    totals.set(r.grip, s);
  }
  const control = new Map();
  for (const [grip, { xy, xx }] of totals) {
    if (xx > 0) control.set(grip, POPULATION_SHAPE_AMPS.map(a => a * xy / xx));
  }
  return control;
}

// One athlete's prepared rows, on their recorded local calendar. Cut off
// every dependency before fitting. The caller may reuse the returned lookup
// for both hands and multiple grips on the same day.
export function makeDay(history, date) {
  if (CURVE_MODEL_VERSION !== 4) throw new Error('This experiment requires curve v4.');
  if (!validDay(date)) throw new Error('Expected a valid YYYY-MM-DD forecast date.');
  const training = history.filter(r => validDay(r?.date) && r.date < date && !isPotentiationMeasurement(r));
  for (const field of ['user_id', 'athlete', 'athlete_id', 'account_id']) {
    if (new Set(training.map(r => r[field] ?? null)).size > 1) {
      throw new Error('Each forecast requires one athlete with consistent account labels.');
    }
  }
  // Match predictionTracking.buildPredictionModels. Session order depends
  // on all training rows, even if an earlier session has no valid opener.
  const freshMap = buildFreshLoadMap(training);
  const v4 = buildThreeExpPriors(training);
  const control = fixedShapePriors(training, v4);
  function snapshot(grip, hand, priors) {
    if (!priors.has(grip)) return null;
    // A fixed probe asks for the full curve. The measured duration is never
    // supplied during fitting. Cold-start fallbacks have no curve to score.
    const curve = prescription(training, hand, grip, 70, {
      referenceDate: date, captureCurve: true, freshMap, threeExpPriors: priors,
    })?.curveSnapshot;
    if (!curve || !positive(curve.scale) || !curve.amps.every(a => Number.isFinite(a) && a >= 0)) return null;
    return Object.freeze({ ...curve, amps: Object.freeze([...curve.amps]), taus: Object.freeze([...THREE_EXP_TAUS]) });
  }
  return (grip, hand) => Object.freeze({
    v4: snapshot(grip, hand, v4),
    control: snapshot(grip, hand, control),
  });
}

export function makeForecast(history, date, grip, hand) {
  return makeDay(history, date)(grip, hand);
}

export function forceAt(curve, seconds) {
  if (!positive(curve?.scale) || !Number.isFinite(seconds) || seconds < 1 || seconds > 600) return null;
  const { amps, taus = THREE_EXP_TAUS } = curve;
  if (!Array.isArray(amps) || amps.length !== 3 || !amps.every(a => Number.isFinite(a) && a >= 0)
    || !Array.isArray(taus) || taus.length !== 3 || !taus.every(positive)) return null;
  const kg = predForceThreeExp(amps, seconds, taus) * curve.scale;
  return positive(kg) ? kg : null;
}

// Invert the saved, monotone curve only on the declared interval. Do not
// count a clipped endpoint as a successful forecast for an unsupported load.
export function timeAt(curve, kg) {
  if (!positive(kg)) return null;
  let lo = 1, hi = 600;
  const max = forceAt(curve, lo), min = forceAt(curve, hi);
  if (min == null || max == null || kg < min || kg > max) return null;
  if (kg === max) return lo;
  if (kg === min) return hi;
  for (let i = 0; i < 45; i++) {
    const mid = (lo + hi) / 2;
    if (forceAt(curve, mid) > kg) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
