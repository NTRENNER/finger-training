import { buildThreeExpPriors, predForceThreeExp } from './threeExp.js';
import { buildFreshLoadMap, prescription, repKey } from './prescription.js';
import { curveFitReps, effectiveLoad } from './load.js';
import { loadProvenance } from './forceRecording.js';
import { ZONE_REF_T } from './zones.js';

// The engine fits each hand independently. Reuse its exact inputs, adjustment
// and coefficients for every filter. Dots remain observations, including when
// the latest hold shifts the line. All values in this module are kg and s.
export function buildForceDurationSeries(history, {
  grip = '', hand = '', basis = 'current', freshMap, threeExpPriors, referenceDate,
} = {}) {
  const rows = referenceDate ? history.filter(r => r.date && r.date < referenceDate) : history;
  const fitMap = freshMap || buildFreshLoadMap(rows);
  const priors = threeExpPriors || buildThreeExpPriors(rows);
  const groups = new Map();
  for (const row of rows) {
    if (!row.grip || (grip && row.grip !== grip) || !['L', 'R'].includes(row.hand)) continue;
    if (hand && hand !== 'pooled' && hand !== row.hand) continue;
    if (!groups.has(row.grip)) groups.set(row.grip, new Set());
    groups.get(row.grip).add(row.hand);
  }
  const series = [];
  let sparse;
  for (const [name, hands] of groups) for (const side of hands) {
    const result = prescription(rows, side, name, 180, {
      freshMap: fitMap, threeExpPriors: priors, captureCurve: true, captureFitRows: true, referenceDate,
    });
    const snapshot = result?.curveSnapshot;
    if (!snapshot && !sparse) sparse = curveFitReps(rows).filter(r => fitMap.get(repKey(r))?.capacityEligible !== false);
    const inputs = snapshot ? result.fitRows : sparse.filter(r => r.hand === side && r.grip === name);
    if (!inputs.length) continue;
    const dots = inputs.map(r => ({
      x: Number(r.actual_time_s), y: effectiveLoad(r), date: r.date, session_id: r.session_id, session_started_at: r.session_started_at,
      hand: side, grip: name, source: loadProvenance(r), converted: !!r.force_recording?.interval_basis_applied,
    }));
    const predict = t => predForceThreeExp(snapshot.amps, t) * (basis === 'base' ? 1 : snapshot.scale);
    const curve = [];
    if (snapshot) {
      const end = Math.max(220, snapshot.max_duration_s);
      const times = new Set([180, ...Object.values(ZONE_REF_T), ...dots.map(p => p.x)]);
      for (let i = 0; i <= 80; i++) times.add(5 + i * (end - 5) / 80);
      for (const x of [...times].sort((a, b) => a - b)) curve.push({ x, y: predict(x) });
    }
    series.push({ grip: name, hand: side, dots, curve, ref180: snapshot ? predict(180) : null,
      bounded180: snapshot && basis === 'current' ? result.value : null });
  }
  return series;
}
