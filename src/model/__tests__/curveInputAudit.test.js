import { auditCurveInput } from '../curveInputAudit.js';
import { curveFitReps, freshFitReps } from '../load.js';
import { isPotentiationMeasurement } from '../potentiationRfd.js';

const rep = (day, fields = {}) => ({
  date: '2026-11-' + String(day).padStart(2, '0'), grip: 'Micro', hand: 'L',
  set_num: 1, rep_num: 1, actual_time_s: 34, target_duration: 70,
  failure_valid: true, failed: true, load_provenance: 'nominal_setting', manual_load_kg: 12,
  ...fields,
});

function check(rows) {
  const valid = rows.filter(r => r && typeof r === 'object' && !Array.isArray(r));
  const history = valid.filter(r => !isPotentiationMeasurement(r));
  const report = auditCurveInput(rows);
  expect(auditCurveInput({ reps: rows })).toEqual(report);
  expect(report.curve_points).toBe(curveFitReps(history).length);
  expect(report.fresh_openers).toBe(freshFitReps(history).length);
  expect(report.input_rows).toBe(rows.length);
  expect(report.excluded_rows + report.curve_points).toBe(rows.length);
  const sum = counts => Object.values(counts).reduce((n, value) => n + value, 0);
  expect(sum(report.by_reason)).toBe(rows.length);
  const groups = Object.values(report.by_provenance);
  for (const field of ['input_rows', 'fresh_openers', 'curve_points']) {
    expect(groups.reduce((n, group) => n + group[field], 0)).toBe(report[field]);
  }
  for (const group of groups) expect(sum(group.by_reason)).toBe(group.input_rows);
  return report;
}

test('a shortfall still counts and a saved plan needs a usable load', () => {
  const plan = { load_provenance: 'prescription_only', manual_load_kg: null };
  const report = check([
    Object.freeze(rep(1)), rep(1, { hand: 'R', ...plan, prescribed_load_kg: 14 }),
    rep(1, { rep_num: 2 }), rep(1, { set_num: 2 }), rep(2, { ...plan, prescribed_load_kg: 0 }),
    rep(3, { load_provenance: 'measured_force', avg_force_kg: 10, peak_force_kg: 14 }),
  ]);
  expect(report.by_reason).toEqual({ curve_point: 3, later_rep: 1, optional_set: 1, no_usable_load: 1 });
  expect(report.by_provenance.nominal_setting.curve_points).toBe(1);
  expect(report.by_provenance.prescription_only).toMatchObject({
    curve_points: 1, fresh_openers: 2, by_reason: { no_usable_load: 1 },
  });
});

test('interrupted earlier work and unknown order remain distinct, independently for each hand', () => {
  const am = { session_id: 'early', session_started_at: '2026-11-01T08:00:00Z' };
  const pm = { session_id: 'late', session_started_at: '2026-11-01T15:00:00Z' };
  const report = check([
    rep(1, pm), rep(1, { ...am, failure_valid: false }), rep(1, { ...pm, hand: 'R' }),
    rep(2, { session_id: 'one' }), rep(2, { session_id: 'two' }),
  ]);
  expect(report.by_reason).toEqual({
    invalid_failure: 1, later_session: 1, session_order_unknown: 2, curve_point: 1,
  });
});

test('basis conversion preserves row identity even with absent or reused IDs and repeated objects', () => {
  const acquired = { basis: 'target_acquired' };
  const twin = rep(2, { id: 'shared', force_recording: { ...acquired, acquisition_s: 0.75 } });
  expect(check([rep(1, { id: 'shared' }), twin, twin, rep(3, { force_recording: acquired })])
    .by_reason).toEqual({ curve_point: 2, duplicate: 1, incompatible_interval: 1 });
});

test('separate measurements and malformed entries cannot hide missing training evidence', () => {
  const protocol = (id, version) => ({ session_protocol: { id, version }, capacity_eligible: false });
  const report = check([
    null, 'bad', rep(1, { actual_time_s: null }),
    rep(2, { avg_force_kg: 11, peak_force_kg: 11 }),
    rep(3, { force_recording: protocol('warmup_potentiation', 1) }),
    rep(3, { failure_valid: false, force_recording: protocol('peak_test', 2) }),
    rep(3, { force_recording: { capacity_eligible: false } }),
  ]);
  expect(report.by_reason).toEqual({
    malformed_row: 2, no_usable_duration: 1, seed_artifact: 1, potentiation: 1,
    peak_test: 1, excluded_from_capacity: 1,
  });
});

test('aggregate output keeps arbitrary strings private and rejects pooled data', () => {
  const a = rep(1, { user_id: 'private-id', load_provenance: 'private-note', grip: 'private-grip' });
  expect(JSON.stringify(check([a]))).not.toContain('private');
  expect(() => auditCurveInput([a, rep(2, { user_id: 'other' })])).toThrow(/one athlete/);
  expect(() => auditCurveInput([rep(1, { athlete: 'A1' }), rep(2, { athlete: 'A2' })])).toThrow(/one athlete/);
  expect(() => auditCurveInput({})).toThrow(/array/);
  expect(check([]).curve_points).toBe(0);
});
