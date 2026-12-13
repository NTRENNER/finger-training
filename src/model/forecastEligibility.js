// The experiment format and the live curve version are independent. A saved
// decision identifies older forecasts when the forecast itself lacked a stamp.
// Only the offline report can consult a historical build for unstamped rows.
export function forecastCurveVersion(r, resolveBuild) {
  const p = r.force_recording?.prediction_check;
  const saved = p?.curve_version;
  const decision = r.force_recording?.decision?.versions?.curve;
  if (saved != null && decision != null && saved !== decision) return 'conflict';
  const v = saved ?? decision;
  if (v == null) return resolveBuild?.(p?.build) ?? 'unknown';
  return Number.isInteger(v) && v > 0 ? 'v' + v : 'unknown';
}

// Pass an order function prepared on all training work before any forecast
// or outcome filters. Earlier interrupted work still consumes a fresh start.
export function forecastExclusion(r, order) {
  if (r.rep_num !== 1 || r.set_num !== 1) return 'not_opener';
  const status = order(r);
  if (status === 'later_session') return 'later_session';
  if (status === 'unknown') return 'session_order_unknown';
  if (status === 'peak_measurement' || !(r.target_duration >= 12)) return 'nonstandard_target';
  return null;
}
