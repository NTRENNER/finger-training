// Offline only. The default control uses the same production fit, hand
// adjustment and latest-opener anchor as v4. Only the grip prior differs.
// The challenger controls are the app's background experiment
// (established-recent-v2), built as predictionTracking builds it.
// The anchor controls change only v4's latest-opener rescaling: unanchored
// is v4's own fit at scale 1, anchored_challenger is the challenger rescaled
// through the same opener v4 anchors to.
import { buildThreeExpPriors, CURVE_MODEL_VERSION, POPULATION_SHAPE_AMPS,
  predForceThreeExp, THREE_EXP_TAUS } from '../../src/model/threeExp.js';
import { curveFitReps, effectiveLoad } from '../../src/model/load.js';
import { isPotentiationMeasurement } from '../../src/model/potentiationRfd.js';
import { buildFreshLoadMap, EXTRAP_FLOOR_MULT, loadBounds, prescription } from '../../src/model/prescription.js';
import { adaptiveFloorReplay, applyAdaptiveBounds, buildAdaptiveCapacity } from '../../src/model/adaptiveCapacityExperiment.js';
import { adaptiveShadowForce } from '../../src/model/adaptivePrediction.js';
import { comparableCapacityHistory } from '../../src/model/forceRecording.js';
import { firstTrainingSessionRows } from '../../src/model/firstSessionEvidence.js';
import { isFirstSetRep } from '../../src/model/load.js';

export const CONTROLS = ['fixed_shape', 'challenger', 'established', 'unanchored', 'anchored_challenger'];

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
// Match adaptivePrediction.buildAdaptiveShadow's curve. Its loads, bounds
// and floor replay set no forecast, so they are skipped here.
function challengerCurve(training, grip, hand, date, control) {
  let model = null;
  try { model = buildAdaptiveCapacity(training, hand, grip, date); } catch { return null; }
  if (!model) return null;
  const duration_basis = model.openers.every(r => r.force_recording?.basis === 'target_acquired'
    && !r.force_recording?.interval_basis_applied) ? 'target_acquired' : 'legacy_elapsed';
  const shared = { duration_basis, source_days: model.days };
  return Object.freeze(control === 'established'
    ? { ...shared, amps: Object.freeze([...model.established]), scale: 1, taus: Object.freeze([...THREE_EXP_TAUS]) }
    : { ...shared, times: Object.freeze([...model.times]), forces: Object.freeze([...model.forces]) });
}

// The curve's own load at one duration, bounded as prescription() bounds it.
// With the snapshot's scale this reproduces prescription().value exactly.
export function boundedCurveLoad(curve, scale, seconds, capValue) {
  const raw = Math.round(predForceThreeExp(curve.amps, seconds) * scale * 10) / 10;
  const edge = curve.max_duration_s * EXTRAP_FLOOR_MULT;
  const floor = curve.max_duration_s > 0 && seconds > edge
    ? Math.round(predForceThreeExp(curve.amps, edge) * scale * 10) / 10 : null;
  return capValue(floor > 0 ? Math.max(raw, floor) : raw);
}

export function makeDay(history, date, { control: arm = 'fixed_shape', bounded = false } = {}) {
  if (!CONTROLS.includes(arm)) throw new Error('Unknown control.');
  if (bounded && arm === 'established') throw new Error('The established curve has no bounded load.');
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
  const control = arm === 'fixed_shape' ? fixedShapePriors(training, v4) : null;
  function fit(grip, hand, priors) {
    if (!priors.has(grip)) return null;
    // A fixed probe asks for the full curve. The measured duration is never
    // supplied during fitting. Cold-start fallbacks have no curve to score.
    const p = prescription(training, hand, grip, 70, {
      referenceDate: date, captureCurve: true, freshMap, threeExpPriors: priors,
    });
    const curve = p?.curveSnapshot;
    if (!curve || !positive(curve.scale) || !curve.amps.every(a => Number.isFinite(a) && a >= 0)) return null;
    return { anchor: p.anchor, curve: Object.freeze({ ...curve, amps: Object.freeze([...curve.amps]), taus: Object.freeze([...THREE_EXP_TAUS]) }) };
  }
  // Without an anchor opener v4 keeps scale 1, and so does the challenger.
  function anchored(base, anchor) {
    if (!base || !anchor) return base;
    const at = forceAt(base, anchor.T);
    if (!positive(at) || !positive(anchor.F)) return base;
    return Object.freeze({ ...base, forces: Object.freeze(base.forces.map(f => f * anchor.F / at)) });
  }
  function controlCurve(grip, hand, own) {
    if (control) return fit(grip, hand, control)?.curve ?? null;
    if (arm === 'unanchored') return own && Object.freeze({ ...own.curve, scale: 1 });
    if (arm === 'anchored_challenger') return own && anchored(challengerCurve(training, grip, hand, date, 'challenger'), own.anchor);
    return challengerCurve(training, grip, hand, date, arm);
  }
  // Bounded loads, only on request. v4 is prescription() itself.
  const capacityHistory = bounded ? comparableCapacityHistory(firstTrainingSessionRows(training)
    .filter(r => isFirstSetRep(r) && r.date < date)) : null;
  const replays = new Map();
  function challengerLoad(grip, hand, seconds, anchor) {
    // Match adaptivePrediction.buildAdaptiveShadow's planned recommendation.
    if (!(seconds >= 12 && seconds <= 600)) return null;
    let model = null;
    try { model = buildAdaptiveCapacity(training, hand, grip, date); } catch { return null; }
    if (!model) return null;
    let ratio = 1;
    if (anchor) {
      const at = model.forceAt(anchor.T);
      if (positive(at) && positive(anchor.F)) ratio = anchor.F / at;
    }
    const bounds = loadBounds(comparableCapacityHistory(training), hand, grip, seconds, { referenceDate: date });
    const cache = replays.get(grip + hand) ?? new Map();
    replays.set(grip + hand, cache);
    const revision = adaptiveFloorReplay(training, hand, grip, seconds, date, bounds.floorKg, cache);
    const raw = Math.round(model.forceAt(Math.min(seconds, model.maxDuration * EXTRAP_FLOOR_MULT)) * ratio * 10) / 10;
    return applyAdaptiveBounds(raw, bounds, revision.floor);
  }
  function boundedLoads(grip, hand, own, seconds) {
    if (!own) return { v4: null, control: null };
    const value = p => positive(p?.value) && p.curveSnapshot ? p.value : null;
    const opts = { referenceDate: date, captureCurve: true, freshMap };
    const v4Load = value(prescription(training, hand, grip, seconds, { ...opts, threeExpPriors: v4 }));
    let controlLoad = null;
    if (control) controlLoad = value(prescription(training, hand, grip, seconds, { ...opts, threeExpPriors: control }));
    else if (arm === 'unanchored') {
      const { capValue } = loadBounds(training, hand, grip, seconds, { referenceDate: date, capacityHistory });
      controlLoad = boundedCurveLoad(own.curve, 1, seconds, capValue);
    } else controlLoad = challengerLoad(grip, hand, seconds, arm === 'anchored_challenger' ? own.anchor : null);
    return { v4: v4Load, control: positive(controlLoad) ? controlLoad : null };
  }
  return (grip, hand) => {
    const own = fit(grip, hand, v4);
    return Object.freeze({ v4: own?.curve ?? null, control: controlCurve(grip, hand, own),
      ...(bounded ? { bounded: seconds => boundedLoads(grip, hand, own, seconds) } : {}) });
  };
}

export function makeForecast(history, date, grip, hand) {
  return makeDay(history, date)(grip, hand);
}

export function forceAt(curve, seconds) {
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 600) return null;
  // A challenger grid is read exactly as the app scores it.
  if (Array.isArray(curve?.times)) {
    const kg = adaptiveShadowForce({ status: 'ready', times: curve.times, forces: curve.forces }, seconds);
    return positive(kg) ? kg : null;
  }
  if (!positive(curve?.scale)) return null;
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
