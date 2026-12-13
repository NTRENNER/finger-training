// Research only. No UI or persistence. Each day is scored with curves built
// from strictly earlier days. Never pass the outcome into a model fit.
import { prepareEvaluationRows } from '../../src/model/evaluationRows.js';
import { curveFitReps, freshFitReps, isFirstSetRep, isSeedArtifactRep, sane } from '../../src/model/load.js';
import { firstSessionEvidence } from '../../src/model/firstSessionEvidence.js';
import { loadProvenance, isCapacityEvidenceRep } from '../../src/model/forceRecording.js';
import { isPotentiationMeasurement } from '../../src/model/potentiationRfd.js';
import { ZONE_REF_T, zoneOf } from '../../src/model/zones.js';
import { makeDay, forceAt, timeAt } from './curves.mjs';

export const VERSION = 'duration-support-1';
export const SETTINGS = Object.freeze({ curve: 4, windowDays: 90, ratio: 1.25, minDays: 3,
  missPct: 20, loadTolerance: .10, references: { ...ZONE_REF_T } });
const days = rows => new Set(rows.map(r => r.date)).size;
const validEnd = r => ['muscular_failure','target_force_failure'].includes(r.end_reason);
const count = (obj, key) => { obj[key] = (obj[key] ?? 0) + 1; };
const by = (rows, f) => Map.groupBy(rows, f);
const key = (grip, hand) => JSON.stringify([grip, hand]);
const mday = 86400000;
const validDate = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s)
  && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
const finite = x => Number.isFinite(x) && x > 0;
const origin = Symbol('stored');

export function partition(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.some(r => !r || typeof r !== 'object' || Array.isArray(r))) {
    throw Error('Expected a nonempty array of rep records.');
  }
  const field = ['user_id','athlete_id','account_id','athlete'].find(f => rows.some(r => r[f] != null));
  if (field && rows.some(r => typeof r[field] !== 'string' || !r[field].trim())) {
    throw Error('Incomplete account identifiers.');
  }
  // An unlabelled file is only permitted as an explicitly single-athlete export.
  const groups = [...by(rows, r => field ? r[field] : null).values()];
  for (const group of groups) {
    for (const f of ['user_id','athlete_id','account_id','athlete']) {
      if (new Set(group.map(r => r[f] ?? null)).size > 1) throw Error('Conflicting account identifiers.');
    }
    // A changed date cannot silently delete an older record in a past-only fit.
    for (const copies of by(group.filter(r => r.id), r => r.id).values()) {
      if (days(copies) > 1) throw Error('Conflicting dates for a record.');
    }
  }
  return groups;
}

function clean(input, exclusions) {
  const { rows, excluded } = prepareEvaluationRows(input);
  for (const [k,n] of Object.entries(excluded)) exclusions[k] = (exclusions[k] ?? 0) + n;
  return rows.filter(r => {
    if (!validDate(r.date)) { count(exclusions, 'invalid_date'); return false; }
    if (isPotentiationMeasurement(r)) { count(exclusions, 'warm_up'); return false; }
    return true;
  });
}

function support(points, date) {
  const recent = points.filter(r => Date.parse(date) - Date.parse(r.date) <= SETTINGS.windowDays * mday);
  const band = Object.fromEntries(Object.entries(SETTINGS.references).map(([name, t]) => {
    const near = recent.filter(r => Math.max(r.actual_time_s/t, t/r.actual_time_s) <= SETTINGS.ratio);
    const measured = near.filter(r => sane(r.avg_force_kg) && ['legacy_measured','measured_force'].includes(loadProvenance(r)));
    return [name, { nearby: days(near), measuredDays: days(measured),
      lastNearDaysAgo: near.length ? Math.min(...near.map(r => (Date.parse(date)-Date.parse(r.date))/mday)) : null }];
  }));
  return { priorDays: days(points), recent: days(recent), band };
}

// Save all six planned bands before selecting the actual workout's band.
// Same-day repetitions, the opposite hand today and all future rows are absent.
function forecastsFor(prior, date, scopes, control, bounded) {
  const predict = makeDay(prior, date, { control, bounded });
  const points = by(curveFitReps(prior), r => key(r.grip,r.hand));
  return scopes.map(({grip, hand}) => ({ grip, hand, ...predict(grip, hand),
    ...support(points.get(key(grip,hand)) ?? [], date) }));
}

// Every grip and hand's forecast pair for one athlete's next day.
export function forecastsBefore(rows, date) {
  if (partition(rows).length !== 1 || rows.some(r => !validDate(r.date) || r.date >= date)) throw Error('Invalid forecast input.');
  const excluded = {}, prior = clean(rows, excluded);
  if (Object.keys(excluded).some(k => !['warm_up','duplicate'].includes(k))) throw Error('Ambiguous forecast input.');
  const grips = [...new Set(prior.map(r => r.grip))].sort();
  return forecastsFor(prior, date, grips.flatMap(grip => ['L','R'].map(hand => ({ grip, hand }))));
}

function eligible(today, exclusions) {
  const order = firstSessionEvidence(today);
  // Use untouched records for fingerprints and basis alignment. Production
  // freshFitReps may already have converted intervals on a mixed-basis day.
  const fresh = new Set(freshFitReps(today.map(r => ({ ...r, [origin]: r })),
    { preserveAllBases: true }).map(r => r[origin]));
  const candidates = today.filter(r => isFirstSetRep(r) && (r.rep_num == null || r.rep_num === 1));
  const slots = by(candidates.filter(r => fresh.has(r)), r => key(r.grip, r.hand));
  const selected = [];
  for (const r of candidates) {
    const skip = reason => count(exclusions, reason);
    const f = r.force_recording;
    if (isSeedArtifactRep(r)) { skip('seed'); continue; }
    if (f?.session_protocol || order(r) === 'peak_measurement') { skip('special_protocol_or_peak'); continue; }
    if (order(r) === 'later_session') { skip('later_session'); continue; }
    if (!isCapacityEvidenceRep(r)) { skip('invalid_or_interrupted'); continue; }
    if (!fresh.has(r)) { skip('duplicate_or_uncertain_order'); continue; }
    if (slots.get(key(r.grip,r.hand)).length !== 1) { skip('ambiguous_opener'); continue; }
    if (!finite(r.target_duration) || r.target_duration < 12) { skip('missing_or_short_target'); continue; }
    if (!finite(r.actual_time_s) || r.actual_time_s > 600) { skip('bad_duration'); continue; }
    const type = loadProvenance(r);
    const verified = type === 'measured_force' && sane(r.avg_force_kg) && r.failure_valid === true
      && validEnd(r) && f?.capacity_eligible === true && f.signal_quality === 'complete';
    const legacy = type === 'legacy_measured' && sane(r.avg_force_kg)
      && (r.end_reason == null || validEnd(r)) && (!f?.signal_quality || f.signal_quality === 'complete');
    const manual = type === 'nominal_setting' && sane(r.manual_load_kg) && validEnd(r)
      && r.failure_valid === true && !sane(r.avg_force_kg);
    if (!(verified || legacy || manual)) {
      skip(type === 'prescription_only' ? 'accepted_setting_only' : 'unverified_or_unknown_load'); continue;
    }
    selected.push({ r, cohort: verified ? 'verified' : legacy ? 'legacy' : 'manual' });
  }
  return selected;
}

function interval(r, c) {
  const acquired = r.force_recording?.basis === 'target_acquired';
  if (c.duration_basis === 'target_acquired') return acquired ? r.actual_time_s : null;
  if (!acquired) return r.actual_time_s;
  const ramp = r.force_recording.acquisition_s;
  return Number.isFinite(ramp) && ramp >= 0 ? r.actual_time_s + ramp : null;
}

function measure({ r, cohort }, f, athlete) {
  const planned = zoneOf(r.target_duration);
  const row = { athlete, cohort, date: r.date, grip: r.grip, hand: r.hand, planned,
    priorDays: f?.priorDays ?? 0, recent: f?.recent ?? 0, nearby: f?.band[planned].nearby ?? 0,
    measuredDays: f?.band[planned].measuredDays ?? 0,
    availableV4: !!f?.v4, availableControl: !!f?.control };
  if (!f?.v4 || !f.control) return { ...row, reason: 'missing_curve' };
  const t = interval(r, f.v4);
  if (t == null || t !== interval(r, f.control) || t < 1 || t > 600) return { ...row, reason: 'incompatible_interval' };
  row.observed = zoneOf(t);
  row.basis = f.v4.duration_basis;
  const kg = cohort === 'manual' ? r.manual_load_kg : r.avg_force_kg;
  const load = cohort === 'manual' ? kg : sane(r.prescribed_load_kg);
  if (cohort !== 'manual') {
    const { v4: a, control: b } = f.bounded ? f.bounded(t) : { v4: forceAt(f.v4,t), control: forceAt(f.control,t) };
    if (a == null || b == null) return { ...row, reason: 'unsupported_force' };
    row.force = { v4: a-kg, control: b-kg, measured: kg };
  }
  if (f.bounded) row.timeExclusion = 'bounded_loads';
  else if (!load) row.timeExclusion = 'no_recorded_plan';
  else if (Math.abs(kg-load) > load * SETTINGS.loadTolerance + 1e-10) row.timeExclusion = 'outside_load_tolerance';
  else {
    const a = timeAt(f.v4,load), b = timeAt(f.control,load);
    if (a == null || b == null) row.timeExclusion = 'unsupported_load';
    else row.time = { v4: a-t, control: b-t };
  }
  return row;
}

// Internal observation data never leaves the aggregate-only CLI.
export function observe(rows, { control, bounded = false } = {}) {
  const groups = partition(rows), observations = [], exclusions = {};
  for (const [athlete, group] of groups.entries()) {
    const history = clean(group, exclusions);
    const prior = [];
    for (const [date, today] of by(history, r => r.date)) {
      const targets = eligible(today, exclusions);
      if (targets.length) {
        const forecasts = forecastsFor(prior,date,targets.map(t => t.r),control,bounded);
        const index = new Map(forecasts.map(f => [key(f.grip,f.hand), f]));
        for (const item of targets) observations.push(measure(item,index.get(key(item.r.grip,item.r.hand)),athlete));
      }
      prior.push(...today);
    }
  }
  return { athletes: groups.length, exclusions, observations };
}
