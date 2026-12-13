// ─────────────────────────────────────────────────────────────
// SESSION AWARDS — what a finished finger session earned
// ─────────────────────────────────────────────────────────────
// Five separate achievements, each judged per hand on set one:
//
//   heaviest       — the level for this grip and zone went up (levels.js).
//   curve          — the opening hold carried more force than the curve
//                    frozen before the session expected for its duration,
//                    once that curve rests on 10 earlier days.
//   recommendation — the opening hold met the recommended weight and
//                    outlasted the recommended time.
//   last_time      — the opening hold beat the previous day's opening hold
//                    for this grip, hand and zone: more force for at least
//                    as long, or clearly longer at the same force or more.
//   recovery       — the second hold kept more of the first hold's time
//                    than the recovery model expected, after a first hold
//                    that reached its target.
//
// Only the opening hold can earn `curve`, `recommendation` and `last_time`:
// later holds are fatigued. Awards are read-only over rep history and never feed a
// prescription. Thresholds were set from a replay of real sessions
// (scripts/awards-replay.mjs) so that each award stays uncommon.

import { zoneOf } from "./zones.js";
import { calcLevel } from "./levels.js";
import { buildPhysModel, findPrevSessionReps } from "./repCurveData.js";
import { buildRecoveryBundle } from "./recoveryDynamics.js";
import { comparableCapacityHistory, isCapacityEvidenceRep, loadProvenance } from "./forceRecording.js";
import { isOpenerRep, isSeedArtifactRep, sane, trendForceKg } from "./load.js";
import { matchesCurveInterval, usableCalibratedCurve } from "./comparisonBasis.js";
import { predForceThreeExp } from "./threeExp.js";

export const AWARD_THRESHOLDS = {
  // Opening-hold force ÷ force the pre-session curve gives at that duration.
  curveRatio: 1.15,
  // Earlier training days on this grip and hand behind that curve. A grip's
  // first days miss the curve often enough that beating it means little
  // (owner replay Apr–Dec: ~30% of openers off by more than 20% before day 10).
  curveMinDays: 10,
  // Opening hold: force ÷ recommended weight, and time ÷ recommended time.
  recommendationLoadRatio: 0.98,
  recommendationTimeRatio: 1.25,
  // Opening hold vs the previous day's opening hold (same grip, hand, zone):
  // force ratio ≥ lastTimeForceGain while lasting at least as long, or time
  // ratio ≥ lastTimeTimeGain at ≥ lastTimeForceFloor of the force.
  lastTimeForceGain: 1.05,
  lastTimeTimeGain: 1.15,
  lastTimeForceFloor: 0.98,
  // Rep 2 retention minus the model's expected retention (fraction of rep 1).
  recoveryGap: 0.15,
};

export const AWARD_ORDER = ["heaviest", "curve", "recommendation", "last_time", "recovery"];

const positive = n => Number.isFinite(n) && n > 0;
const isSetOne = r => (r.set_num ?? 1) === 1;
// Typed-in loads count as the load held, and a rep saved at the planned load
// with nothing typed counts at that load (2026-12-10).
const TYPED_IN = ["nominal_setting", "prescription_only"];
const isTypedIn = r => TYPED_IN.includes(loadProvenance(r));
function heldForce(r, provenances) {
  if (!provenances.includes(loadProvenance(r)) || isSeedArtifactRep(r)) return null;
  return trendForceKg(r);
}

// The previous day's opening hold for this grip, hand and zone (set one),
// using the same comparable-hold rules as the rest-screen chart.
function previousOpener(before, opener, grip, hand, targetTime) {
  const reps = findPrevSessionReps(before, { grip, hand, beforeDate: opener.date, targetDuration: targetTime });
  const prev = reps?.find(r => r.hand === hand && Number(r.rep_num ?? 1) === 1);
  return prev && heldForce(prev, ["measured_force", "legacy_measured", ...TYPED_IN]) != null
    && positive(prev.actual_time_s) ? prev : null;
}

function openerFor(reps, hand) {
  const rep = reps.find(r => r.hand === hand && isSetOne(r) && Number(r.rep_num ?? 1) === 1);
  return rep && isCapacityEvidenceRep(rep) && heldForce(rep, ["measured_force", ...TYPED_IN]) != null
    && positive(rep.actual_time_s) ? rep : null;
}

// The award and summary compare with the same frozen pre-session curve.
// A recorded comparison has already accounted for acquisition when needed.
// Manual loads have no recorded comparison, so first check the timing basis
// exactly as Analysis does before evaluating the curve at the observed time.
export function openingCurveComparison(opener) {
  const check = opener?.force_recording?.prediction_check;
  if (check?.kind !== "capacity" || !isOpenerRep(opener) || !positive(opener.actual_time_s)) return null;
  const actual = heldForce(opener, ["measured_force", ...TYPED_IN]);
  if (actual == null) return null;
  const comparison = check.comparison;
  if (comparison?.status === "recorded") {
    if (isTypedIn(opener) || sane(comparison.actual) !== actual || sane(comparison.current) == null) return null;
    return { actual: comparison.actual, expected: comparison.current,
      duration: comparison.observed_s ?? opener.actual_time_s };
  }
  const model = usableCalibratedCurve(check.models?.current);
  if (!isTypedIn(opener) || comparison?.reason !== "unmeasured_or_interrupted"
    || model?.status !== "ready" || !matchesCurveInterval(opener, model)) return null;
  const expected = predForceThreeExp(model.amps, opener.actual_time_s, model.taus) * model.scale;
  return sane(expected) == null ? null : { actual, expected, duration: opener.actual_time_s };
}

// Raw numbers behind each award, one entry per hand. Kept separate from the
// thresholds so the replay can study the distributions.
export function sessionAwardMetrics({ before = [], reps = [], grip, targetTime, hands, restSeconds = 20 }) {
  const zone = zoneOf(targetTime);
  return hands.map(hand => {
    const mine = reps.filter(r => r.hand === hand);
    const opener = openerFor(mine, hand);
    const levelBefore = calcLevel(before, hand, grip, zone);
    const levelAfter = calcLevel([...before, ...mine], hand, grip, zone);

    const check = opener?.force_recording?.prediction_check;
    const curve = openingCurveComparison(opener);
    const curveRatio = curve ? curve.actual / curve.expected : null;

    const followedPlan = opener && opener.force_recording?.decision?.overridden !== true
      && (!positive(opener.manual_load_kg) || isTypedIn(opener)) && positive(opener.prescribed_load_kg)
      && positive(opener.target_duration)
      && (opener.session_adjustment?.load_choice ?? "keep") === "keep";
    const recommendation = followedPlan ? {
      loadRatio: heldForce(opener, ["measured_force", ...TYPED_IN]) / opener.prescribed_load_kg,
      timeRatio: opener.actual_time_s / opener.target_duration,
    } : null;

    const prev = opener ? previousOpener(before, opener, grip, hand, targetTime) : null;
    // Compare both openings on one interval. If acquisition was never
    // recorded, a change in timing method cannot establish improvement.
    const pair = prev ? comparableCapacityHistory([prev, opener]) : [];
    const lastTime = pair.length === 2 ? {
      forceRatio: heldForce(opener, ["measured_force", ...TYPED_IN])
        / heldForce(prev, ["measured_force", "legacy_measured", ...TYPED_IN]),
      timeRatio: pair[1].actual_time_s / pair[0].actual_time_s,
      previousDate: prev.date,
    } : null;

    let recoveryGap = null;
    if (opener && positive(opener.target_duration) && opener.actual_time_s >= opener.target_duration) {
      const bundle = buildRecoveryBundle({ reps: mine.filter(isSetOne), restSeconds,
        physModel: buildPhysModel(before, hand, grip) });
      if (bundle.confidence === "measured" && Number.isFinite(bundle.gapAtTarget)) recoveryGap = bundle.gapAtTarget;
    }
    const curveDays = check?.models?.current?.source_days ?? null;
    return { hand, zone, levelBefore, levelAfter, curveRatio, curveDays, recommendation, lastTime, recoveryGap };
  });
}

// More force for at least as long, or clearly longer at the same force.
export function beatLastTime({ forceRatio, timeRatio }, thresholds = AWARD_THRESHOLDS) {
  return (forceRatio >= thresholds.lastTimeForceGain && timeRatio >= 1)
    || (timeRatio >= thresholds.lastTimeTimeGain && forceRatio >= thresholds.lastTimeForceFloor);
}

// Awards earned by a finished session: [{ type, hand, ...detail }], ordered
// by AWARD_ORDER then hand.
export function sessionAwards(input, thresholds = AWARD_THRESHOLDS) {
  const awards = [];
  for (const m of sessionAwardMetrics(input)) {
    if (m.levelAfter > m.levelBefore) awards.push({ type: "heaviest", hand: m.hand, zone: m.zone, level: m.levelAfter });
    if (m.curveRatio != null && m.curveRatio >= thresholds.curveRatio
      && m.curveDays >= (thresholds.curveMinDays ?? 0)) {
      awards.push({ type: "curve", hand: m.hand, ratio: m.curveRatio });
    }
    if (m.recommendation && m.recommendation.loadRatio >= thresholds.recommendationLoadRatio
      && m.recommendation.timeRatio >= thresholds.recommendationTimeRatio) {
      awards.push({ type: "recommendation", hand: m.hand, ...m.recommendation });
    }
    if (m.lastTime && beatLastTime(m.lastTime, thresholds)) {
      awards.push({ type: "last_time", hand: m.hand, ...m.lastTime });
    }
    if (m.recoveryGap != null && m.recoveryGap >= thresholds.recoveryGap) {
      awards.push({ type: "recovery", hand: m.hand, gap: m.recoveryGap });
    }
  }
  return awards.sort((a, b) => AWARD_ORDER.indexOf(a.type) - AWARD_ORDER.indexOf(b.type)
    || a.hand.localeCompare(b.hand));
}
