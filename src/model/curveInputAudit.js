// Offline only. Count rows reaching the shared curve input for a single export.
// Each row has one primary reason. Later work can still contribute to volume.
import { curveFitReps, freshFitReps, isFirstSetRep, isSeedArtifactRep } from './load.js';
import { firstSessionEvidence, firstTrainingSessionRows } from './firstSessionEvidence.js';
import { comparableCapacityHistory, isCapacityEvidenceRep, isValidFailureRep, loadProvenance } from './forceRecording.js';
import { isPotentiationMeasurement } from './potentiationRfd.js';
import { isPeakMeasurement } from './peakTest.js';

// A symbol survives interval conversion via object spread. IDs can be duplicated
// or absent and must never be used as report keys.
const index = Symbol('row');
const positions = rows => new Set(rows.map(r => r[index]));
const provenance = new Set(['measured_force', 'nominal_setting', 'prescription_only',
  'known_external_load', 'legacy_measured', 'legacy_estimate']);
const count = (totals, key) => { totals[key] = (totals[key] || 0) + 1; };
const emptyCounts = () => ({ input_rows: 0, fresh_openers: 0, curve_points: 0, by_reason: {} });

export function auditCurveInput(input) {
  const rows = Array.isArray(input) ? input : input?.reps;
  if (!Array.isArray(rows)) throw new Error('Expected a rep array or an object containing a reps array.');
  const records = rows.map((r, i) => r && typeof r === 'object' && !Array.isArray(r)
    ? { ...r, [index]: i } : null);
  for (const field of ['user_id', 'athlete', 'athlete_id', 'account_id']) {
    const labels = new Set(records.filter(Boolean).map(r => r[field] ?? null));
    if (labels.size > 1) throw new Error('Use one athlete per export with consistent account labels.');
  }

  // Match useRepHistory's training split. Membership always comes from the
  // production selectors, even if a future eligibility rule changes.
  const training = records.filter(r => r && !isPotentiationMeasurement(r));
  const fresh = positions(freshFitReps(training));
  const points = positions(curveFitReps(training));
  const session = firstSessionEvidence(training);
  const comparable = positions(comparableCapacityHistory(firstTrainingSessionRows(training)));

  function reason(r) {
    if (!r) return 'malformed_row';
    if (points.has(r[index])) return 'curve_point';
    if (isPotentiationMeasurement(r)) return 'potentiation';
    if (isPeakMeasurement(r)) return 'peak_test';
    if (!isValidFailureRep(r)) return 'invalid_failure';
    if (!isCapacityEvidenceRep(r)) return 'excluded_from_capacity';
    if (isSeedArtifactRep(r)) return 'seed_artifact';
    if (!(r.actual_time_s > 0)) return 'no_usable_duration';
    if (!isFirstSetRep(r)) return 'optional_set';
    if (r.rep_num != null && r.rep_num !== 1) return r.rep_num > 1 ? 'later_rep' : 'invalid_rep_number';
    if (session(r) === 'later_session') return 'later_session';
    if (session(r) === 'unknown') return 'session_order_unknown';
    if (!comparable.has(r[index])) return 'incompatible_interval';
    // Only content deduplication remains after these gates. A fresh opener
    // with positive duration can miss the final filter only on load.
    return fresh.has(r[index]) ? 'no_usable_load' : 'duplicate';
  }

  const report = { ...emptyCounts(), by_provenance: {}, excluded_rows: rows.length - points.size };
  for (const r of records) {
    const label = r ? loadProvenance(r) : null;
    const key = provenance.has(label) ? label : 'unknown';
    const group = report.by_provenance[key] ??= emptyCounts();
    const why = reason(r);
    for (const counts of [report, group]) {
      counts.input_rows++;
      if (fresh.has(r?.[index])) counts.fresh_openers++;
      if (why === 'curve_point') counts.curve_points++;
      count(counts.by_reason, why);
    }
  }
  return report;
}
