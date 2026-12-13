// Analysis only. Compare what was held on repeated attempts at the same target.
// No fitted force, forecast or substitute for an unrecorded load.
import { today } from '../util.js';
import { prepareEvaluationRows } from './evaluationRows.js';
import { firstSessionEvidence } from './firstSessionEvidence.js';
import { isOpenerRep, isSeedArtifactRep, sane } from './load.js';
import { buildLikeForLikeComparison } from './measuredDomainProgress.js';
import { isComparableHold } from './repCurveData.js';
import { trainingDayContext, ANALYSIS_ORDER_RULE } from './trainingDayContext.js';

export function recordedHold(rep, context) {
  const recording = rep.force_recording || {};
  const targetS = Number(rep.target_duration);
  const durationS = Number(rep.actual_time_s);
  if (!isComparableHold(rep) || isSeedArtifactRep(rep)
    || !Number.isFinite(durationS) || !Number.isFinite(targetS) || targetS <= 5
    || recording.signal_quality === 'incomplete' || recording.interval_basis_applied) return null;

  const measured = sane(rep.avg_force_kg);
  const forceKg = measured ?? sane(rep.manual_load_kg);
  if (!forceKg || (!measured && rep.load_provenance === 'measured_force')) return null;

  const { date, grip, hand } = rep;
  const source = measured ? 'measured' : 'manual';
  const basis = measured ? recording.basis || 'legacy_elapsed' : 'manual';
  // Keep the original clock. A conversion that adds the ramp to newer
  // observations would change the athlete's held seconds retroactively.
  const seriesKey = JSON.stringify([
    grip, hand, targetS, source, rep.setup_id, context, basis, recording.version,
    recording.failure_policy?.version, recording.averaging_basis, recording.acquisition_basis,
    recording.session_protocol?.id, recording.hand_order?.first_hand,
    recording.entry_source, rep.rep_timing?.source, rep.load_provenance === 'known_external_load',
  ]);
  return { date, grip, hand, targetS, forceKg, durationS, source, basis, seriesKey };
}

function previousMatch(point, earlier) {
  // The domain tiles look for a long-span match. Here we want the latest
  // comparable prior attempt, so test each candidate pair newest first.
  const session = p => ({
    date: p.date, openingHands: [p.hand], openingActualS: p.durationS, openingLoadKg: p.forceKg,
  });
  const current = session(point);
  for (let i = earlier.length - 1; i >= 0; i--) {
    // Use the strict 5% load match even for light holds. Test time in
    // the same call so a valid match on duration remains available.
    const match = buildLikeForLikeComparison([current, session(earlier[i])], { forceMatchFloorKg: 0 });
    if (match) return match;
  }
  return null;
}

// Returns one point per eligible grip, hand and day, including unmatched
// attempts. A pooled view includes both hands but never pairs them together.
export function buildMatchedOpeners(history, { grip, handView = 'pooled', throughDate = today() } = {}) {
  const rows = (history || []).filter(r => r?.grip && (!grip || r.grip === grip)
    && ['L', 'R'].includes(r.hand)
    && r.date <= throughDate && /^\d{4}-\d{2}-\d{2}$/.test(r.date)
    && Number.isFinite(Date.parse(r.date)) && new Date(r.date).toISOString().slice(0, 10) === r.date);

  // An invalid opener still makes a subsequent session a repeat. Resolve
  // order on all work before looking at target, quality or source.
  const first = firstSessionEvidence(rows);
  const context = trainingDayContext(rows, ANALYSIS_ORDER_RULE);
  const { rows: candidates } = prepareEvaluationRows(rows.filter(isOpenerRep));
  const byDay = new Map();
  for (const rep of candidates) {
    if (handView !== 'pooled' && handView !== rep.hand) continue;
    if (!['first_session', 'only_recorded_session', 'legacy_single_session'].includes(first(rep))) continue;
    const point = recordedHold(rep, context(rep).status);
    if (!point) continue;
    const key = JSON.stringify([point.date, point.grip, point.hand]);
    // Collapse duplicate uploads. With conflicting openers in a single
    // slot, neither one can safely represent that day.
    if (!byDay.has(key)) byDay.set(key, point);
    else if (JSON.stringify(byDay.get(key)) !== JSON.stringify(point)) byDay.set(key, null);
  }

  const series = new Map();
  return [...byDay.values()].filter(Boolean)
    .sort((a, b) => a.date.localeCompare(b.date) || a.grip.localeCompare(b.grip) || a.hand.localeCompare(b.hand))
    .map(point => {
      if (!series.has(point.seriesKey)) series.set(point.seriesKey, []);
      const earlier = series.get(point.seriesKey);
      const comparison = previousMatch(point, earlier);
      earlier.push(point);
      return { ...point, comparison };
    });
}
