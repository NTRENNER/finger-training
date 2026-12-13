import { effectiveLoad, isMeasuredLoadRep, isOpenerRep, isSeedArtifactRep } from "./load.js";
import { isCapacityEvidenceRep } from "./forceRecording.js";
import { SHORTFALL_TOL } from "./prescription.js";
import { zoneOf } from "./zones.js";

function mean(values) {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function numeric(values) {
  return values.map(Number).filter(value => Number.isFinite(value) && value > 0);
}

// The zone a session's measured data belongs to: where its opening hold
// landed, not what was prescribed. A small miss (within SHORTFALL_TOL of the
// target, the threshold progression also uses) still counts as the prescribed
// zone; a hold that ran past its target counts where it ended.
export function landedZone(targetS, openingActualS) {
  if (!(openingActualS > 0)) return null;
  const smallMiss = targetS > 0 && openingActualS < targetS
    && openingActualS >= targetS * SHORTFALL_TOL;
  return zoneOf(smallMiss ? targetS : openingActualS);
}

// Build newest-first, session-by-session comparisons for one grip and zone.
// Sessions are grouped by where the opening hold landed (landedZone), so a
// 220 s prescription held for 29 s is power data, not an endurance session.
// The prescribed zone is reported separately (prescribedZoneKey) so adherence
// stays visible without being confused with the measurement.
export function buildZoneSessionHistory(history, {
  grip,
  zoneKey,
  handView = "pooled",
  throughDate = null,
  measuredOnly = false,
} = {}) {
  if (!grip || !zoneKey) return [];

  const selectedHand = handView === "L" || handView === "R" ? handView : null;
  const grouped = new Map();

  for (const rep of history || []) {
    if (!rep || rep.grip !== grip || !rep.date) continue;
    if (throughDate && rep.date > throughDate) continue;
    if (selectedHand && rep.hand !== selectedHand) continue;
    if (!(Number(rep.actual_time_s) > 0) || !(effectiveLoad(rep) > 0)) continue;
    if (measuredOnly && (!isMeasuredLoadRep(rep) || isSeedArtifactRep(rep) || !isCapacityEvidenceRep(rep))) continue;

    // Include date in the identity because sessions can legitimately span
    // midnight while retaining one session_id.
    const key = `${rep.session_id || rep.date}|${rep.date}`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(rep);
  }

  const sessions = [];
  for (const [key, reps] of grouped) {
    const targetDurations = numeric(
      reps.map(rep => rep.target_duration || rep.actual_time_s)
    );
    const targetS = median(targetDurations);
    if (!(targetS > 0)) continue;

    // Only each hand's own opening hold describes the session. When that hold
    // was interrupted or excluded, a later rep is fatigued, so the hand has no
    // opening measurement rather than a stand-in.
    const comparisonReps = reps.filter(isOpenerRep);
    const openingActualS = mean(numeric(comparisonReps.map(rep => rep.actual_time_s)));
    const openingLoadKg = mean(numeric(comparisonReps.map(rep =>
      measuredOnly ? rep.avg_force_kg : effectiveLoad(rep)
    )));
    if (!(openingActualS > 0) || !(openingLoadKg > 0)) continue;
    if (landedZone(targetS, openingActualS) !== zoneKey) continue;

    const handsOf = rows => [...new Set(rows.map(rep => rep.hand).filter(hand => hand === "L" || hand === "R"))].sort();
    const hands = handsOf(reps);
    const tutS = reps.reduce((sum, rep) => sum + (Number(rep.actual_time_s) || 0), 0);
    const ratio = openingActualS / targetS;

    sessions.push({
      key,
      sessionId: reps[0]?.session_id || null,
      date: reps.reduce((latest, rep) => rep.date > latest ? rep.date : latest, ""),
      sessionStartedAt: reps.reduce(
        (latest, rep) => rep.session_started_at && rep.session_started_at > latest
          ? rep.session_started_at
          : latest,
        ""
      ) || null,
      grip,
      zoneKey,
      prescribedZoneKey: zoneOf(targetS),
      outcomeZoneKey: zoneOf(openingActualS),
      targetS,
      openingActualS,
      openingLoadKg,
      ratio,
      repCount: reps.length,
      tutS,
      hands,
      // The hands whose opening holds make up openingLoadKg / openingActualS.
      openingHands: handsOf(comparisonReps),
      reps,
    });
  }

  sessions.sort((a, b) =>
    a.date.localeCompare(b.date)
    || (a.sessionStartedAt || "").localeCompare(b.sessionStartedAt || "")
    || a.key.localeCompare(b.key)
  );
  for (let index = 0; index < sessions.length; index += 1) {
    const prior = sessions[index - 1];
    const hands = sessions[index].openingHands;
    const previous = hands.length && prior?.openingHands.join() === hands.join() ? prior : null;
    sessions[index].loadDeltaKg = previous
      ? sessions[index].openingLoadKg - previous.openingLoadKg
      : null;
    sessions[index].ratioDelta = previous
      ? sessions[index].ratio - previous.ratio
      : null;
    // Prescriptions can differ within a zone, so the data comparison is the
    // opening hold's time, not its percentage of each session's target.
    sessions[index].actualDeltaS = previous
      ? sessions[index].openingActualS - previous.openingActualS
      : null;
  }

  return sessions.reverse();
}
