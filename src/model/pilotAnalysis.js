// Emphasis-block pilot analysis (docs/emphasis-block-protocol.md,
// "Measurement", "Background load" and "Outcomes"). Pure functions over one
// athlete's exported records: reps (training holds and Peak Tests), climbing
// activities and support workouts. Offline and descriptive: nothing here is
// stored or shown in the app, and results are reported as aggregates.
import { effectiveLoad, freshFitReps, sane } from './load.js';
import {
  computeBalancedCurveScore, CURVE_MODEL_VERSION, fitThreeExpAmps, predForceThreeExp, THREE_EXP_LAMBDA_DEFAULT,
} from './threeExp.js';
import { firstSessionEvidence } from './firstSessionEvidence.js';
import { fingerRepWork } from './fingerTrainingLoad.js';
import { isPeakMeasurement } from './peakTest.js';
import { isManualHistoryEntry } from './historyEntry.js';
import { isPotentiationMeasurement } from './potentiationRfd.js';
import { sessionFatigueDetail } from './climbingFatigue.js';
import { comparableCapacityHistory, isCapacityEvidenceRep, loadProvenance } from './forceRecording.js';
import { MAX_STRENGTH_MAX, zoneOf } from './zones.js';
import { isWarmupPeak, pilotBlockComparison, windowStatus } from './pilotBlockComparison.js';
import { EMPHASIS_PILOTS } from './emphasisPilot.js';

// v2 (2026-11-30): adds the post-pilot opener-rule check; standard results unchanged.
// v3: inclusive as-of cutoff and a separately labeled block comparison.
// v4: protocol-v1 eligibility, closed-window estimates and explicit comparators.
export const PILOT_ANALYSIS_VERSION = 4;
export const MATCHED_FORCE_TOLERANCE = 0.05;
// Opener rules agreed for after the pilot (docs/model-roadmap.md). Reported
// beside the standard results as a check; the app does not use them.
//   A later session on the same grip and hand counts as fresh when it starts
//   at least this long after the previous session ended.
export const LATER_SESSION_MIN_GAP_H = 3;
//   A rep this short recovers almost fully in a 20 s rest, so a session's
//   point may be its best such rep rather than rep 1.
export const SHORT_REP_MAX_S = MAX_STRENGTH_MAX;
// Short end: holds under 90 s; long end: 90 s and up (the blocks' split).
export const LONG_END_S = 90;
// Force-based failure began on 2026-09-10; earlier holds ended on release
// and are not comparable, so the coverage reference starts there.
export const COVERAGE_START = '2026-09-10';
// A block whose weekly background load differs by more than this from the
// other block is flagged as contextually mismatched.
export const BACKGROUND_MISMATCH = 0.25;

const DAY_MS = 864e5;
const dayIndex = date => Date.parse(`${date}T00:00:00Z`) / DAY_MS;
const addDays = (date, n) => new Date((dayIndex(date) + n) * DAY_MS).toISOString().slice(0, 10);
const within = (date, w) => date >= w.start && date <= w.end;
const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const pct = logRatio => Math.exp(logRatio) - 1;
const r3 = v => Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null;

const isTrainingHold = r => r && !isPeakMeasurement(r) && !isPotentiationMeasurement(r)
  && r.force_recording?.session_protocol?.id !== 'peak_test';
const usableOpener = r => r.actual_time_s > 0 && effectiveLoad(r) > 0;

// The windows compared: two coverage-rotation windows of about four weeks
// before the pilot, then the pilot's blocks.
export function pilotWindows(pilot = EMPHASIS_PILOTS['emphasis-2026-11']) {
  const first = pilot.blocks[0].start;
  const split = addDays(COVERAGE_START, 27);
  return [
    { id: 'coverage-1', label: 'Coverage rotation 1', start: COVERAGE_START, end: split },
    { id: 'coverage-2', label: 'Coverage rotation 2', start: addDays(split, 1), end: addDays(first, -1) },
    ...pilot.blocks.map(b => ({ id: `block-${b.label}`,
      label: `Block ${b.label} (${b.emphasis === 'rotation' ? 'rotation' : `${b.emphasis} end`})`,
      start: b.start, end: b.end, emphasis: b.emphasis })),
  ];
}

// Compare the reported, rounded coefficients without depending on the
// order of keys in archived JSON. Empty fits cannot verify a benchmark.
function matchesArchive(archive, cutoff, curves) {
  if (archive?.cutoff !== cutoff || (archive.protocol_curve_version ?? archive.curve_version) !== 1) return false;
  const sameKeys = (a, b) => b && typeof b === 'object' && !Array.isArray(b)
    && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => Object.hasOwn(b, k));
  if (!Object.keys(curves).length || !sameKeys(curves, archive.curves)) return false;
  for (const [grip, hands] of Object.entries(curves)) {
    const archived = archive.curves[grip];
    if (!sameKeys(hands, archived)) return false;
    for (const [hand, c] of Object.entries(hands)) {
      const prior = archived[hand];
      if (prior?.n !== c.n || prior.days !== c.days || prior.balanced_kg !== c.balanced_kg
        || !Array.isArray(prior.amps) || prior.amps.length !== c.amps.length
        || c.amps.some((a, i) => a !== prior.amps[i])) return false;
    }
  }
  return true;
}

// The frozen yardstick: per grip and hand, the curve fitted on every fresh
// opener before the pilot (curve model v1), shrunk toward the grip's pooled
// curve the way the app's per-hand fits are. Fixed for the whole pilot, so
// its own shape errors cancel when one duration is compared over time.
export function frozenYardstick(reps, cutoff, archive) {
  // At 84c1000 typed and accepted plans counted for session ordering, but
  // were ineligible for both interval conversion and the fit. Keep legacy
  // estimates eligible. This exception applies only to the frozen reference.
  const history = (reps || []).filter(r => r.date && r.date < cutoff && isTrainingHold(r))
    .map(r => ['nominal_setting', 'prescription_only'].includes(loadProvenance(r))
      ? { ...r, force_recording: { ...r.force_recording, capacity_eligible: false } } : r);
  const sessionOrder = firstSessionEvidence(history);
  const uncertain = new Set(history.filter(r => sessionOrder(r) === 'unknown'
    && (r.set_num ?? 1) === 1 && (r.rep_num ?? 1) === 1 && isCapacityEvidenceRep(r) && usableOpener(r))
    .map(r => JSON.stringify([r.date, r.grip, r.hand])));
  const openers = freshFitReps(history).filter(usableOpener);
  const curves = {};
  const grips = [...new Set(openers.map(r => r.grip))];
  for (const grip of grips) {
    const gripReps = openers.filter(r => r.grip === grip);
    const prior = gripReps.length >= 2
      ? fitThreeExpAmps(gripReps.map(r => ({ T: r.actual_time_s, F: effectiveLoad(r) })), { lambda: 0 }) : null;
    for (const hand of ['L', 'R']) {
      const pts = gripReps.filter(r => r.hand === hand).map(r => ({ T: r.actual_time_s, F: effectiveLoad(r) }));
      if (pts.length < 3 || !prior) continue;
      const amps = fitThreeExpAmps(pts, { prior, lambda: THREE_EXP_LAMBDA_DEFAULT / pts.length });
      if (!amps) continue;
      (curves[grip] ||= {})[hand] = { amps: amps.map(r3), n: pts.length,
        days: new Set(gripReps.filter(r => r.hand === hand).map(r => r.date)).size,
        balanced_kg: r3(computeBalancedCurveScore(amps)) };
    }
  }
  if (archive !== undefined && !matchesArchive(archive, cutoff, curves))
    throw new Error('Cannot verify the pre-pilot yardstick. Check the export, cutoff and archived fit before comparing.');
  return { version: PILOT_ANALYSIS_VERSION, protocol_curve_version: 1, curve_version: CURVE_MODEL_VERSION, cutoff, curves,
    eligibility_revision: '84c1000', uncertain_hand_days: uncertain.size, archive: archive === undefined ? 'not_supplied' : 'verified' };
}

// Every fresh opener scored against the yardstick: the load held as a
// percentage above or below the yardstick's force at that hold time, with
// the covariates the protocol records.
export function openerResiduals(reps, yardstick, { activities = [], openers = null } = {}) {
  const training = (reps || []).filter(isTrainingHold);
  const gripDays = {};
  for (const r of training) if (r.date && r.grip) (gripDays[r.grip] ||= new Set()).add(r.date);
  const sortedDays = Object.fromEntries(Object.entries(gripDays).map(([g, s]) => [g, [...s].sort()]));
  const out = [];
  for (const r of openers ?? freshFitReps(training).filter(usableOpener)) {
    const curve = yardstick.curves[r.grip]?.[r.hand];
    if (!curve) continue;
    const predicted = predForceThreeExp(curve.amps, r.actual_time_s);
    if (!(predicted > 0)) continue;
    const load = effectiveLoad(r);
    const previous = (sortedDays[r.grip] || []).filter(d => d < r.date).at(-1);
    const residual = Math.log(load / predicted);
    out.push({
      date: r.date, grip: r.grip, hand: r.hand, t_s: r3(r.actual_time_s), target_s: r.target_duration,
      domain: zoneOf(r.target_duration), end: r.actual_time_s < LONG_END_S ? 'short' : 'long',
      load_kg: r3(load), yardstick_kg: r3(predicted), residual: r3(residual), pct: r3(pct(residual)),
      days_since_grip: previous ? dayIndex(r.date) - dayIndex(previous) : null,
      climbing_score: r3(sessionFatigueDetail(activities, r.date)?.scoreExact ?? 0),
      ...(r.pilot_rule ? { rule: r.pilot_rule } : {}),
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// Openers under the post-pilot rules: every standard opener, plus the opener
// of a later same-day session on that grip and hand that starts at least
// LATER_SESSION_MIN_GAP_H after the previous one ended; then each session's
// point is its best rep of SHORT_REP_MAX_S or less when that rep beats the
// opener against the yardstick. Rows keep freshFitReps' interval basis and
// carry pilot_rule when a rule changed them.
export function postPilotOpeners(reps, yardstick) {
  const training = (reps || []).filter(isTrainingHold);
  const sessionOf = r => `${r.grip}|${r.hand}|${r.date}|${r.session_id || r.date}`;
  const spans = new Map();
  for (const r of training) {
    if (!r.date || !r.grip || !r.hand) continue;
    const span = spans.get(sessionOf(r)) || { day: `${r.grip}|${r.hand}|${r.date}`, start: Infinity, end: -Infinity };
    const start = Date.parse(r.session_started_at || r.created_at), end = Date.parse(r.created_at);
    if (Number.isFinite(start)) span.start = Math.min(span.start, start);
    if (Number.isFinite(end)) span.end = Math.max(span.end, end);
    spans.set(sessionOf(r), span);
  }
  const restedLaterSession = r => {
    const me = spans.get(sessionOf(r));
    if (!me || !Number.isFinite(me.start)) return false;
    const earlierEnds = [...spans.values()].filter(s => s !== me && s.day === me.day && s.start < me.start).map(s => s.end);
    return earlierEnds.length > 0 && earlierEnds.every(Number.isFinite)
      && (me.start - Math.max(...earlierEnds)) / 36e5 >= LATER_SESSION_MIN_GAP_H;
  };

  const standard = freshFitReps(training).filter(usableOpener);
  const standardIds = new Set(standard.map(r => r.id));
  const later = freshFitReps(training, { includeLaterSessions: true }).filter(usableOpener)
    .filter(r => !standardIds.has(r.id) && restedLaterSession(r))
    .map(r => ({ ...r, pilot_rule: 'later_session' }));

  const residualOf = r => {
    const curve = yardstick.curves[r.grip]?.[r.hand];
    const predicted = curve ? predForceThreeExp(curve.amps, r.actual_time_s) : 0;
    return predicted > 0 ? Math.log(effectiveLoad(r) / predicted) : -Infinity;
  };
  const shortReps = new Map();
  for (const r of comparableCapacityHistory(training)) {
    if (!isCapacityEvidenceRep(r) || !usableOpener(r) || !(r.actual_time_s <= SHORT_REP_MAX_S)) continue;
    if (!shortReps.has(sessionOf(r))) shortReps.set(sessionOf(r), []);
    shortReps.get(sessionOf(r)).push(r);
  }
  return [...standard, ...later].map(opener => {
    const best = (shortReps.get(sessionOf(opener)) || [])
      .filter(r => r.id !== opener.id)
      .reduce((top, r) => residualOf(r) > residualOf(top) ? r : top, opener);
    return best === opener ? opener : { ...best, pilot_rule: opener.pilot_rule ? `${opener.pilot_rule}+short_best` : 'short_best' };
  });
}

// Least-squares trend within groups (a grip-and-hand's own level is removed
// first), as change per day.
function withinSlope(rows, groupOf, x, y) {
  const groups = new Map();
  for (const row of rows) {
    const key = groupOf(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  let sxy = 0, sxx = 0;
  for (const members of groups.values()) {
    const mx = mean(members.map(x)), my = mean(members.map(y));
    for (const m of members) { sxy += (x(m) - mx) * (y(m) - my); sxx += (x(m) - mx) ** 2; }
  }
  return sxx > 0 ? sxy / sxx : null;
}

function seededRandom(seed) {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

// Change across a window: the within-group trend times the window's length,
// with a 90% day-bootstrap range. Null without at least three days and two
// observations in some group on different days.
export function trendChange(rows, window, { groupOf = r => `${r.grip}|${r.hand}`, y = r => r.residual,
  boots = 1000, seed = 7 } = {}) {
  const inWindow = rows.filter(r => within(r.date, window));
  const x = r => dayIndex(r.date) - dayIndex(window.start);
  const days = [...new Set(inWindow.map(r => r.date))].sort();
  const span = { n: inWindow.length, days: days.length, observed_from: days[0] ?? null, observed_to: days.at(-1) ?? null };
  if (days.length < 3 || (window.status && window.status !== 'closed')) return { ...span, change: null };
  const slope = withinSlope(inWindow, groupOf, x, y);
  if (slope == null) return { ...span, change: null };
  const length = dayIndex(window.end) - dayIndex(window.start);
  const random = seededRandom(seed);
  const sample = [];
  for (let i = 0; i < boots; i++) {
    const picked = days.map(() => days[Math.floor(random() * days.length)]);
    const resampled = picked.flatMap(d => inWindow.filter(r => r.date === d));
    const s = withinSlope(resampled, groupOf, x, y);
    if (s != null) sample.push(s * length);
  }
  sample.sort((a, b) => a - b);
  return { ...span, change: r3(pct(slope * length)),
    low: sample.length ? r3(pct(sample[Math.floor(sample.length * 0.05)])) : null,
    high: sample.length ? r3(pct(sample[Math.floor(sample.length * 0.95) - 1])) : null };
}

// Change at each end of the curve, per window: all grips together and per grip.
export function endChanges(residuals, windows) {
  const out = {};
  for (const w of windows) {
    out[w.id] = {};
    for (const end of ['short', 'long']) {
      const rows = residuals.filter(r => r.end === end);
      out[w.id][end] = { all: trendChange(rows, w),
        byGrip: Object.fromEntries([...new Set(rows.map(r => r.grip))].map(g => [g, trendChange(rows.filter(r => r.grip === g), w)])) };
    }
  }
  return out;
}

// Peak force trend per window from the warm-up Peak Tests. A test is the
// best of its pulls: one slipped pull (8 kg among 70 kg pulls) is not a
// measurement of peak force.
export function peakChanges(reps, windows) {
  const best = new Map();
  for (const r of (reps || []).filter(isWarmupPeak)) {
    const key = `${r.grip}|${r.hand}|${r.date}`;
    if (!(best.get(key)?.peak_force_kg >= r.peak_force_kg)) best.set(key, r);
  }
  const peaks = [...best.values()]
    .map(r => ({ date: r.date, grip: r.grip, hand: r.hand, logPeak: Math.log(r.peak_force_kg) }));
  return Object.fromEntries(windows.map(w => [w.id, {
    all: trendChange(peaks, w, { y: r => r.logPeak }),
    byGrip: Object.fromEntries([...new Set(peaks.map(r => r.grip))]
      .map(g => [g, trendChange(peaks.filter(r => r.grip === g), w, { y: r => r.logPeak })])),
  }]));
}

// A repeated target is descriptive. Only call it a fixed-load check when
// measured forces agree with each other and the plan on the same setup.
export function repeatedPrescriptions(reps, windows) {
  const openers = freshFitReps((reps || []).filter(isTrainingHold))
    .filter(r => r.actual_time_s > 0 && r.target_duration > 0 && !isManualHistoryEntry(r));
  const measured = r => ['measured_force', 'legacy_measured'].includes(loadProvenance(r)) ? sane(r.avg_force_kg) : null;
  const endpoint = r => ({ date: r.date, t_s: r3(r.actual_time_s), measured_kg: r3(measured(r)),
    overridden: r.force_recording?.decision?.overridden ?? null });
  const close = (value, reference) => Math.abs(value - reference) <= MATCHED_FORCE_TOLERANCE * reference;
  const out = [];
  for (const w of windows) {
    const groups = new Map();
    for (const r of openers.filter(r => within(r.date, w))) {
      const load = sane(r.prescribed_load_kg);
      if (!load) continue;
      const key = JSON.stringify([r.grip, r.hand, Number(r.target_duration), load]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    for (const [key, rows] of groups) {
      const dates = [...new Set(rows.map(r => r.date))].sort();
      if (dates.length < 2) continue;
      const first = rows.find(r => r.date === dates[0]), last = rows.find(r => r.date === dates.at(-1));
      const [grip, hand, target, load] = JSON.parse(key);
      const a = measured(first), b = measured(last);
      const matched = a != null && b != null && close(a, load) && close(b, load) && close(b, a)
        && (first.setup_id ?? null) === (last.setup_id ?? null)
        && !first.force_recording?.decision?.overridden && !last.force_recording?.decision?.overridden;
      out.push({ window: w.id, grip, hand, target_s: target, load_kg: load, matched_force: matched,
        first: endpoint(first), last: endpoint(last),
        change: r3(last.actual_time_s / first.actual_time_s - 1) });
    }
  }
  return out;
}

export function fixedLoadRepeats(reps, windows) {
  return repeatedPrescriptions(reps, windows).filter(row => row.matched_force);
}

// Whole-curve score per window: each grip and hand refitted on the window's
// openers with the yardstick as prior, as a change against the yardstick.
export function balancedScores(reps, yardstick, windows, { openers: given = null } = {}) {
  const openers = given ?? freshFitReps((reps || []).filter(isTrainingHold)).filter(usableOpener);
  const out = {};
  for (const w of windows) {
    const parts = [];
    if (w.status && w.status !== 'closed') {
      out[w.id] = { change: null, parts };
      continue;
    }
    for (const [grip, hands] of Object.entries(yardstick.curves)) {
      for (const [hand, curve] of Object.entries(hands)) {
        const pts = openers.filter(r => r.grip === grip && r.hand === hand && within(r.date, w))
          .map(r => ({ T: r.actual_time_s, F: effectiveLoad(r) }));
        if (pts.length < 2) continue;
        const amps = fitThreeExpAmps(pts, { prior: curve.amps, lambda: THREE_EXP_LAMBDA_DEFAULT / pts.length });
        const score = amps ? computeBalancedCurveScore(amps) : 0;
        if (score > 0 && curve.balanced_kg > 0) parts.push({ grip, hand, n: pts.length, logRatio: Math.log(score / curve.balanced_kg) });
      }
    }
    out[w.id] = { change: parts.length ? r3(pct(mean(parts.map(p => p.logRatio)))) : null,
      parts: parts.map(p => ({ grip: p.grip, hand: p.hand, n: p.n, change: r3(pct(p.logRatio)) })) };
  }
  return out;
}

// Legacy rows without either session identifier are grouped once per
// grip-day. Never count separate hands of one workout as two sessions.
const sessionKey = r => JSON.stringify([r.date, r.grip, r.session_id || r.session_started_at || null]);
const gripDayKey = r => JSON.stringify([r.date, r.grip]);
const exposureHold = r => isTrainingHold(r) && r.failure_valid !== false && r.actual_time_s > 0;

function decisionCounts(reps, windows) {
  const holds = reps.filter(exposureHold);
  return Object.fromEntries(windows.map(w => {
    const sessions = new Map(), gripDays = new Set();
    for (const r of holds.filter(r => within(r.date, w))) {
      gripDays.add(gripDayKey(r));
      const key = sessionKey(r);
      sessions.set(key, sessions.get(key) ?? r.force_recording?.decision);
    }
    const versions = { curve: {}, progression: {}, recommender: {} };
    const counts = { sessions: sessions.size, grip_days: gripDays.size, overrides: 0, missing_decisions: 0,
      ladder_floor_sessions: 0, versions };
    for (const d of sessions.values()) {
      if (!d) counts.missing_decisions++;
      if (d?.overridden === true) counts.overrides++;
      if (Object.keys(d?.constraints?.floored_by_hand ?? {}).length) counts.ladder_floor_sessions++;
      for (const [name, histogram] of Object.entries(versions)) {
        const v = d?.versions?.[name] ?? 'unknown';
        histogram[v] = (histogram[v] ?? 0) + 1;
      }
    }
    return [w.id, counts];
  }));
}

// Keep the protocol's original time-only treatment for ordinary missing
// loads. Retained attempts use the same accounting as weekly training load.
const exposureWork = r => fingerRepWork(r) ?? { tutS: r.actual_time_s, volumeKgS: 0 };

// Training exposure per window and grip: all qualifying holds, later reps
// included, by domain, with time under tension and load × duration.
export function trainingExposure(reps, windows) {
  const holds = (reps || []).filter(exposureHold);
  const out = {};
  for (const w of windows) {
    out[w.id] = {};
    for (const r of holds.filter(r => within(r.date, w))) {
      const g = (out[w.id][r.grip] ||= { sessions: new Set(), grip_days: new Set(), holds: 0, long_end_holds: 0,
        by_domain: {}, tut_s: 0, load_time_kg_s: 0 });
      g.sessions.add(sessionKey(r));
      g.grip_days.add(r.date);
      g.holds++;
      if (r.target_duration >= LONG_END_S) g.long_end_holds++;
      const domain = zoneOf(r.target_duration);
      g.by_domain[domain] = (g.by_domain[domain] || 0) + 1;
      const work = exposureWork(r);
      g.tut_s += work.tutS;
      g.load_time_kg_s += work.volumeKgS;
    }
    for (const g of Object.values(out[w.id])) {
      g.sessions = g.sessions.size;
      g.grip_days = g.grip_days.size;
      g.tut_s = Math.round(g.tut_s);
      g.load_time_kg_s = Math.round(g.load_time_kg_s);
    }
  }
  return out;
}

const mondayOf = date => addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));

// Weekly background load: finger training, climbing and support workouts.
// Climbing style is not in the log yet; weekly notes cover it.
export function weeklyBackground(reps, activities, workouts, { start, end }) {
  if (end < start) return [];
  const weeks = [];
  for (let monday = mondayOf(start); monday <= end; monday = addDays(monday, 7)) {
    const sunday = addDays(monday, 6);
    const week = { start: monday < start ? start : monday, end: sunday > end ? end : sunday,
      complete: monday >= start && sunday <= end };
    const holds = (reps || []).filter(r => isTrainingHold(r) && r.actual_time_s > 0 && within(r.date, week));
    const work = holds.map(exposureWork);
    const climbs = (activities || []).filter(a => a?.type === 'climbing' && a.date && within(a.date, week));
    const sessions = (workouts || []).filter(s => s?.date && within(s.date, week) && s.workout !== '__rotation_pin');
    const climbDays = [...new Set(climbs.map(a => a.date))];
    const rpes = climbs.map(a => Number(a.rpe)).filter(Number.isFinite);
    weeks.push({ ...week,
      finger_sessions: new Set(holds.map(sessionKey)).size,
      finger_grip_days: new Set(holds.map(gripDayKey)).size,
      finger_tut_s: Math.round(work.reduce((s, r) => s + r.tutS, 0)),
      finger_load_time_kg_s: Math.round(work.reduce((s, r) => s + r.volumeKgS, 0)),
      climbing_days: climbDays.length, climbs: climbs.length,
      climbing_load: r3(climbDays.reduce((s, d) => s + (sessionFatigueDetail(activities, d)?.scoreExact ?? 0), 0)),
      mean_climb_rpe: r3(mean(rpes)),
      support_workouts: sessions.filter(s => s.workout !== 'STRETCH').length,
      mobility_sessions: sessions.filter(s => s.workout === 'STRETCH').length,
    });
  }
  return weeks;
}

// Block-to-block comparison of weekly background load; flags any measure
// whose weekly mean differs by more than BACKGROUND_MISMATCH between any two
// blocks with data.
export function backgroundComparison(weeks, blocks) {
  const keys = ['finger_sessions', 'finger_tut_s', 'climbing_days', 'climbs', 'climbing_load', 'support_workouts'];
  const perBlock = blocks.map(b => {
    const inBlock = weeks.filter(w => w.complete && w.start >= b.start && w.end <= b.end);
    return { id: b.id, weeks: inBlock.length, means: Object.fromEntries(keys.map(k => [k, r3(mean(inBlock.map(w => w[k] ?? 0)))])) };
  });
  const withData = perBlock.filter(b => b.weeks > 0);
  const flags = withData.length < 2 ? [] : keys.filter(k => {
    const values = withData.map(b => b.means[k]);
    const high = Math.max(...values), low = Math.min(...values);
    return high > 0 && (high - low) / high > BACKGROUND_MISMATCH;
  });
  return { blocks: perBlock, mismatched: flags };
}

// The full report for one athlete.
export function pilotReport({ reps = [], activities = [], workouts = [] }, { pilot = EMPHASIS_PILOTS['emphasis-2026-11'],
  asOf = null, archivedYardstick } = {}) {
  const rows = [...reps, ...activities, ...workouts];
  for (const field of ['user_id', 'athlete', 'athlete_id', 'account_id']) {
    if (new Set(rows.map(r => r?.[field] ?? null)).size > 1)
      throw new Error('Expected one athlete. Mixed or partially labelled accounts in this export.');
  }
  if (asOf != null && (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || !Number.isFinite(Date.parse(asOf))
    || addDays(asOf, 0) !== asOf)) throw new Error('Invalid as-of date. Use YYYY-MM-DD.');
  if (asOf) {
    const recorded = row => row?.date && row.date <= asOf;
    reps = reps.filter(recorded);
    activities = activities.filter(recorded);
    workouts = workouts.filter(recorded);
  }
  const cutoff = pilot.blocks[0].start;
  const last = asOf || rows.map(r => r.date).filter(Boolean).sort().at(-1) || cutoff;
  const windows = pilotWindows(pilot).map(w => ({ ...w, status: windowStatus(w, last) }));
  const yardstick = frozenYardstick(reps, cutoff, archivedYardstick);
  const residuals = openerResiduals(reps, yardstick, { activities });
  const repeats = repeatedPrescriptions(reps, windows);
  const blocks = windows.filter(w => w.id.startsWith('block-'));
  const weeks = weeklyBackground(reps, activities, workouts, { start: COVERAGE_START, end: last });
  // The same outcomes with the post-pilot opener rules, against the same
  // frozen yardstick, so the check isolates which points are counted.
  const ruleOpeners = postPilotOpeners(reps, yardstick);
  const ruleResiduals = openerResiduals(reps, yardstick, { activities, openers: ruleOpeners });
  return {
    version: PILOT_ANALYSIS_VERSION, pilot: pilot.id, as_of: last, windows, yardstick,
    openers: residuals,
    ends: endChanges(residuals, windows),
    peaks: peakChanges(reps, windows),
    repeated_prescriptions: repeats,
    matched_force_tolerance: MATCHED_FORCE_TOLERANCE,
    fixed_load: repeats.filter(row => row.matched_force),
    balanced: balancedScores(reps, yardstick, windows),
    block_comparison: pilotBlockComparison({ training: reps.filter(isTrainingHold), reps, yardstick, blocks,
      grips: pilot.grips ?? Object.keys(yardstick.curves), asOf: last }),
    exposure: trainingExposure(reps, windows),
    decisions: decisionCounts(reps, windows),
    background: { weeks, comparison: backgroundComparison(weeks, blocks) },
    opener_rule_check: {
      rules: { later_session_min_gap_h: LATER_SESSION_MIN_GAP_H, short_rep_max_s: SHORT_REP_MAX_S },
      changed: ruleResiduals.filter(r => r.rule && r.date >= COVERAGE_START)
        .map(r => ({ date: r.date, grip: r.grip, hand: r.hand, rule: r.rule, t_s: r.t_s, load_kg: r.load_kg, pct: r.pct })),
      ends: endChanges(ruleResiduals, windows),
      balanced: balancedScores(reps, yardstick, windows, { openers: ruleOpeners }),
    },
  };
}
