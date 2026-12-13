import { THREE_EXP_TAUS } from './threeExp.js';

const positive = value => Number.isFinite(Number(value)) && Number(value) > 0;
const optionalNumber = value => value != null && Number.isFinite(Number(value)) ? Number(value) : null;

export function usableCalibratedCurve(model) {
  if (!model || (model.status && model.status !== 'ready')
    || !Array.isArray(model.amps) || model.amps.length !== 3
    || !model.amps.every(value => Number.isFinite(Number(value)) && Number(value) >= 0)
    || !positive(model.scale)) return null;
  const taus = Array.isArray(model.taus) && model.taus.length === 3
    && model.taus.every(positive) ? model.taus.map(Number) : THREE_EXP_TAUS;
  return { ...model, amps:model.amps.map(Number), scale:Number(model.scale), taus,
    min_duration_s:optionalNumber(model.min_duration_s), max_duration_s:optionalNumber(model.max_duration_s) };
}

// Only compare a force with a curve on the same timing interval. A converted
// row already includes acquisition. Legacy snapshots often omit their basis.
export function matchesCurveInterval(rep, curve) {
  const basis = rep.force_recording?.basis === 'target_acquired'
    && rep.force_recording?.interval_basis_applied !== 'legacy_elapsed'
    ? 'target_acquired' : 'legacy_elapsed';
  return !curve.duration_basis || curve.duration_basis === basis;
}
