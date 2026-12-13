import { recoveryReadinessHistory, buildObservedRecoverySeries } from './recoveryDynamics.js';
import { recoveryEvidence, RECOVERY_LOAD_RATIO } from './recoveryEvidence.js';
import { prepareEvaluationRows } from './evaluationRows.js';
import { recordedHold } from './matchedOpeners.js';
import { isMixedDomainRep } from './mixedDomain.js';

const dayKey = r => JSON.stringify([r.date, r.grip, r.hand]);

// An entered load is a setting, not gauge force. Keep a separate descriptive
// series for tap-timed sets. Never pass these records into recovery fitting.
function manualPrefix(rows) {
  let low = Infinity, high = 0;
  for (const [i, row] of rows.entries()) {
    const rest = row.rep_timing?.rest_before_s;
    const kg = Number(row.manual_load_kg);
    low = Math.min(low, kg);
    high = Math.max(high, kg);
    if (Number(row.rep_num) !== i + 1 || Number(rows[i+1]?.rep_num) === i + 1
      || !(kg > 0) || high / low > RECOVERY_LOAD_RATIO + 1e-9
      || row.rep_timing?.source !== 'manual_tap'
      || (i && (!Number.isFinite(rest) || rest < 0))) return rows.slice(0, i);
  }
  return rows;
}

function retainedHolds(rows, opener) {
  if (rows.length < 2 || rows.some(isMixedDomainRep)) return [];
  const sorted = rows.sort((a,b) => a.rep_num - b.rep_num);
  const first = sorted[0];
  if (!first.session_id && !first.session_started_at) return [];
  const source = opener.source === 'manual' && first.load_provenance !== 'known_external_load'
    ? manualPrefix(sorted) : recoveryEvidence(sorted).reps;
  const valid = [], loads = [];
  const basis = recordedHold(first)?.seriesKey;
  for (const r of source) {
    const point = recordedHold(r);
    const rest = r.rep_timing?.rest_before_s;
    if (!point || point.seriesKey !== basis || point.source !== opener.source
      || (r.session_id || r.session_started_at) !== (first.session_id || first.session_started_at)
      || r.load_provenance !== first.load_provenance || r.force_recording?.recovery_eligible === false
      || (valid.length && !(Number.isFinite(rest) && rest >= 0))) break;
    valid.push(r);
    loads.push(point.forceKg);
  }
  if (valid.length < 2) return [];
  return buildObservedRecoverySeries(valid).map(({ observedFraction }, i) => ({
    seconds: Number(valid[i].actual_time_s), kg: loads[i],
    rest: i === 0 ? null : valid[i].rep_timing.rest_before_s, retained: 100 * observedFraction,
  }));
}

// The opening chart supplies the exact grip/hand scope and timing context.
// Re-establish session order on the full history before looking at set quality.
export function retainedPerformance(history, openers) {
  if (!openers.length) return [];
  const sets = new Map(openers.map(item => [dayKey(item), []]));
  // Resolve order before filtering a duplicate or disputed sync entry.
  // Only compare payloads for repeated IDs. Two unidentified entries at
  // the same position stay ambiguous even when their numbers coincide.
  const firstSets = recoveryReadinessHistory(history);
  const ids = new Set(), repeated = new Set();
  for (const rep of firstSets) {
    if (!rep.id) continue;
    if (ids.has(rep.id)) repeated.add(rep.id);
    ids.add(rep.id);
  }
  const duplicates = firstSets.filter(r => repeated.has(r.id));
  const { rows } = prepareEvaluationRows(duplicates);
  for (const rep of firstSets) {
    if (!repeated.has(rep.id)) sets.get(dayKey(rep))?.push(rep);
  }
  for (const rep of rows) sets.get(dayKey(rep))?.push(rep);
  const days = [];
  for (const opener of openers) {
    const rows = sets.get(dayKey(opener));
    const holds = retainedHolds(rows, opener);
    if (holds.length) days.push({ ...opener, holds, partial: holds.length < rows.length });
  }
  return days;
}

const comparableLoad = (now, before) => Math.abs(now / before - 1) <= .05 + 1e-9;
const comparableRest = (now, before) => Math.abs(now - before) <= 2;
const similarOpeningTime = (a, b) => Math.abs(a - b) <= Math.max(2, .10 * b);

// Match both opening loads and the first rest. Prefer a comparable first
// duration. If only the load and rest match, show the two outcomes with
// their differing openers, without scoring the change in retention.
export function compareRetention(days, selected) {
  const [first, second] = selected.holds;
  const matched = days.filter(day => day.seriesKey === selected.seriesKey && day.date < selected.date
    && comparableLoad(first.kg, day.holds[0].kg) && comparableLoad(second.kg, day.holds[1].kg)
    && comparableRest(second.rest, day.holds[1].rest));
  const closest = matched.findLast(day => similarOpeningTime(first.seconds, day.holds[0].seconds));
  const earlier = closest || matched.at(-1);
  if (!earlier) return null;

  // Compare the same later slots at similar mean load. Check EACH interval
  // separately so one long break can't be hidden by a shorter one.
  let now = 0, before = 0, nowLoad = 0, beforeLoad = 0, later = null;
  const count = Math.min(selected.holds.length, earlier.holds.length);
  for (let i = 1; i < count; i++) {
    const a = selected.holds[i], b = earlier.holds[i];
    if (!comparableRest(a.rest,b.rest)) break;
    now += a.seconds;
    before += b.seconds;
    nowLoad += a.kg;
    beforeLoad += b.kg;
    if (i >= 2 && comparableLoad(nowLoad/i, beforeLoad/i)) {
      later = { now, before, last: i + 1, meanKg: nowLoad/i, priorMeanKg: beforeLoad/i };
    }
  }
  return { earlier, similarOpener: Boolean(closest), later };
}
