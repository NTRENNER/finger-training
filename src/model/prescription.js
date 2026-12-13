import { sustainedMaxKg } from './sustainedMax.js';
import { firstTrainingSessionRows } from "./firstSessionEvidence.js";
import { isValidPeakMeasurement } from './peakTest.js';
import { compareSessionOrder, compareOpeningRep } from "./sessionOrder.js";
import { isCapacityEvidenceRep, isNominalPrescriptionRep, comparableCapacityHistory } from "./forceRecording.js";
// ───────────────────────────────────────────────────────────────
// PRESCRIPTION LAYER
// ───────────────────────────────────────────────────────────────
// All the load-prescription logic — what weight to train at next
// session, what your potential ceiling is, what the gap diagnostic
// says. This module sits on top of the model layer (three-exp as the
// governing model, fatigue for the freshMap adjustment) and is what
// the React views call.
//
// DATA MODEL (May 2026 — train-to-failure migration):
// Every rep with a valid actual_time_s is a clean failure data point
// at (T = actual_time_s, F = loadedWeight). The user trains every rep
// to physical failure, so actual_time_s IS the time-to-failure
// regardless of how it compares to the prescribed target_duration.
// The legacy `failed` flag is retained on records for backward compat
// (and may still be true/false in old data) but is NO LONGER USED to
// gate fit logic. Only eligible first-session openers fit fresh capacity. Old reps where
// actual_time_s == target_duration are read pragmatically as failure
// points at that duration (the user might have held longer if pushed,
// but we accept the approximation rather than re-collecting history).
//
// UNIFIED PRESCRIPTION (May 2026 — collapse of empirical/prescribed/
// potential trichotomy):
// One function, prescription(history, hand, grip, T, opts), answers
// "what load at this T?" by combining curve_shape × amplitude_anchor:
//   - curve_shape comes from the three-exp fit on this (hand, grip)
//     with prior shrinkage. It's stable across sessions — the *shape*
//     of the F-D curve doesn't move much with one new rep.
//   - amplitude_anchor = F_actual / curve(T_actual) for the most
//     recent rep 1 at any T. A great session at T=160s lifts the
//     amplitude scalar; the curve shape projects that lift across
//     every T proportionally. Cross-zone learning is intrinsic.
// Returns { value, potential, scale, anchor, reliability, source }
// so callers get both the anchored prescription (value) and the
// unscaled curve ceiling (potential) from a single fit. The gap
// diagnostic is just (potential - value) / value, equivalent to
// 1/scale - 1.
// Legacy estimateRefWeight remains as the last-resort fallback when
// no per-grip prior exists yet AND no anchor is available.

import { clamp, ymdLocal } from "../util.js";
import {
  PHYS_MODEL_DEFAULT, DEF_FAT,
  fatigueDose, fatigueAfterRest, availFrac,
} from "./fatigue.js";
import {
  THREE_EXP_LAMBDA_DEFAULT,
  fitThreeExpAmps, predForceThreeExp,
} from "./threeExp.js";
import { recordedAdjustment } from "./cookedScaling.js";
import { zoneOf } from "./zones.js";
// Max/power-protocol gate shared with the Peak Force card — both
// surfaces must agree on what counts as a "max attempt" peak.
import { PEAK_MAX_PROTOCOL_T } from "./peakForce.js";
// Long-duration prescription ceiling (power-law endurance tail). Bounds
// only long targets; short/mid prescriptions are untouched. See
// enduranceTail.js + scripts/endurance-tail-backtest.md.
import { enduranceCeilingKg } from "./enduranceTail.js";
// Load-extraction helpers (sane / prescribedLoad / effectiveLoad /
// loadedWeight) moved to ./load.js (May 2026) so lower-level modules
// like threeExp.js can use effectiveLoad without a circular import
// (prescription.js imports threeExp.js). effectiveLoad + loadedWeight
// are used internally below; all four are re-exported just after so
// existing call sites that import them from prescription.js keep working.
import { freshFitReps, sane, effectiveLoad, loadedWeight, SANE_MAX_KG, isSeedArtifactRep, isMeasuredLoadRep, isFirstSetRep } from "./load.js";

// ───────────────────────────────────────────────────────────────
// LOAD EXTRACTION HELPERS
// ───────────────────────────────────────────────────────────────
export { sane, prescribedLoad, effectiveLoad, loadedWeight } from "./load.js";

// Stable identity for a rep. Used as the key in freshMap.
export function repKey(r) {
  if (r.id) return `id:${r.id}`;
  return `${r.session_id || r.date}|${r.set_num || 1}|${r.rep_num || 1}|${r.hand}`;
}

// Shortfall threshold: a rep that finishes meaningfully before its
// target duration is treated as a failure for fitting purposes, even
// if the user didn't tap "fail". 95% gives a small buffer for clock
// drift / late taps.
export const SHORTFALL_TOL = 0.95;
export function isShortfall(actualTime, targetDuration) {
  if (!(actualTime > 0) || !(targetDuration > 0)) return false;
  return actualTime < targetDuration * SHORTFALL_TOL;
}

// ───────────────────────────────────────────────────────────────
// FATIGUE-ADJUSTED LOAD INDEX  (freshMap)
// ───────────────────────────────────────────────────────────────
// Within a set, the same posted load gets HARDER each rep as the
// muscle fatigues. Plain F-D fits will then misread later reps as
// "you were weaker than this" and pull the curve down. The fix:
// walk each session/hand/set chronologically, accumulating fatigue as a
// single scalar state (fatigueDose + fatigueAfterRest → availFrac = 1−F),
// and divide each rep's load by availFrac to get its FRESH-EQUIVALENT
// load — what you'd be holding if you started the set fresh.
//
// NOTE (July 2026): this is a deliberately SEPARATE, empirical within-set
// de-fatiguing correction — a scalar-F / availFrac model. It is NOT the
// three-component constant-force state solver that predictRepTimes (the
// live forecast + recovery-tau fit) now uses; the two answer different
// questions (recover a fresh-equivalent LOAD for the curve fit vs. forecast
// a rep TIME) and are intentionally not unified. Unifying freshMap onto the
// component solver is possible but feeds the F-D curve fit, so it needs its
// own real-data backtest before swapping — the recovery holdout validated
// predictRepTimes, not this correction. See scripts/recovery-validation.md.
//
// Returns Map<repKey, { fresh, availFrac, load }>. Use freshLoadFor(rep, map)
// to look up. Falls back to actual load if a rep isn't in the map.

// sMax per (hand, grip) = max observed effective load × 1.2 (matches
// the sMaxL / sMaxR computation used at runtime).
// Bound the combined within-set and session-level correction. The current
// cookedness scaler alone is capped at 1/0.75 = 1.33x; a fatigued late rep
// also divides by available capacity. Neither may produce an implausible
// fresh load above 3x measured load or SANE_MAX_KG.
const MAX_FRESH_INFLATION = 3;

export function buildSMaxIndex(history) {
  const out = new Map();
  for (const r of history || []) {
    if (!isCapacityEvidenceRep(r)) continue;
    if (!r.hand || !r.grip) continue;
    const load = effectiveLoad(r);
    if (!(load > 0)) continue;
    const k = `${r.hand}|${r.grip}`;
    const cur = out.get(k) || 0;
    if (load > cur) out.set(k, load);
  }
  for (const k of out.keys()) out.set(k, out.get(k) * 1.2);
  return out;
}

export function buildFreshLoadMap(history, opts = {}) {
  const {
    fatParams = DEF_FAT,
    doseK = PHYS_MODEL_DEFAULT.doseK,
    sMaxIndex = null,
    // Per-grip personal recovery taus from recoveryFit.computePersonalRecoveryTaus.
    // Map<grip, { fast, medium, slow }> — when present, overrides fatParams
    // per-rep based on the rep's grip. Falls back to fatParams when a grip
    // isn't in the map (cold start, sparse data). Engine-only personalization.
    personalTausByGrip = null,
    // Day ratings only identify ambiguous legacy adjustments for diagnostics.
    // They never establish which multiplier a particular session used.
    cookedByDate = null,
  } = opts;
  const out = new Map();
  if (!history || history.length === 0) return out;

  const sMaxByKey = sMaxIndex || buildSMaxIndex(history);

  // Group by session + hand (fatigue state is per-hand at runtime).
  const groups = new Map();
  for (const r of history) {
    if (!r) continue;
    const sid = r.session_id || `nosid|${r.date}`;
    const k = `${sid}|${r.hand}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }

  // Build a per-grip fatParams cache so we don't reconstruct the
  // {A1,tau1,...} object inside the hot per-rep loop.
  const gripFatParams = new Map();
  const gripFatParamsFor = (grip) => {
    if (!personalTausByGrip || !grip) return fatParams;
    if (gripFatParams.has(grip)) return gripFatParams.get(grip);
    const taus = personalTausByGrip.get?.(grip);
    if (!taus) { gripFatParams.set(grip, fatParams); return fatParams; }
    const w = PHYS_MODEL_DEFAULT.weights;
    const personal = {
      A1: w.fast,   tau1: taus.fast,
      A2: w.medium, tau2: taus.medium,
      A3: w.slow,   tau3: taus.slow,
    };
    gripFatParams.set(grip, personal);
    return personal;
  };

  for (const reps of groups.values()) {
    const sorted = [...reps].sort((a, b) => {
      const sn = (a.set_num || 1) - (b.set_num || 1);
      if (sn !== 0) return sn;
      return (a.rep_num || 1) - (b.rep_num || 1);
    });

    let F = 0;
    let prevSetNum = null;
    let prevRest = 0;
    let prevRepNum = 0;
    let sequenceValid = true;
    let restEstimated = false;

    for (const r of sorted) {
      const setNum = r.set_num || 1;
      if (prevSetNum !== null && setNum !== prevSetNum) {
        F = 0;
        sequenceValid = true;
        restEstimated = false;
        prevRepNum = 0;
      } else if (prevSetNum !== null) {
        const actualRest = r.rep_timing?.rest_before_s;
        if (actualRest != null && (!Number.isFinite(actualRest) || actualRest < 0)) sequenceValid = false;
        if (actualRest == null) {
          restEstimated = true;
          if (!Number.isFinite(prevRest) || prevRest < 0) sequenceValid = false;
        }
        F = fatigueAfterRest(F, Number.isFinite(actualRest) && actualRest >= 0 ? actualRest : prevRest, gripFatParamsFor(r.grip));
      }

      const repNum = r.rep_num == null ? prevRepNum + 1 : Number(r.rep_num);
      if (repNum !== prevRepNum + 1) sequenceValid = false;
      prevRepNum = repNum;
      const activity = r.force_recording?.activity;
      const trustworthyWork = isCapacityEvidenceRep(r) || (r.force_recording?.signal_quality === 'complete'
        && r.end_reason !== 'equipment_interruption' && effectiveLoad(r) > 0 && r.actual_time_s > 0);
      if (!trustworthyWork) sequenceValid = false;
      const af = sequenceValid ? availFrac(F) : 1;
      const load = effectiveLoad(r);
      // Within-set fatigue compensation (existing path): divide by
      // availFrac to recover the fresh-equivalent load given how
      // fatigued the user was at this point in the set.
      let fresh = af > 0 && load > 0 ? load / af : load;
      const adjustment = recordedAdjustment(r, cookedByDate);
      // The selected discount is a prescription choice, not a measured loss
      // of physiological capacity. Preserve it as context; never divide it
      // out of observed force. Within-set recovery remains a separate estimate.
      // Bound the fresh-equivalent load (see MAX_FRESH_INFLATION).
      const cappedFresh = load > 0
        ? Math.min(fresh, load * MAX_FRESH_INFLATION, SANE_MAX_KG)
        : fresh;
      if (isCapacityEvidenceRep(r)) out.set(repKey(r), { fresh: cappedFresh, availFrac: af, load, capacityEligible: sequenceValid, adjustmentBasis: adjustment.basis,
        confidence: sequenceValid ? (restEstimated ? "estimated_rest" : "measured") : "unknown_fatigue" });

      const sMax = sMaxByKey.get(`${r.hand}|${r.grip}`) || 20;
      const dose = fatigueDose(activity?.avg_force_kg ?? load, activity?.duration_s ?? (r.actual_time_s || 0), sMax, doseK);
      F = Math.min(F + dose, 0.95);

      prevSetNum = setNum;
      prevRest = r.rest_s;
    }
  }

  return out;
}

export function freshLoadFor(rep, freshMap) {
  if (!freshMap) return effectiveLoad(rep);
  const entry = freshMap.get(repKey(rep));
  return entry ? entry.fresh : effectiveLoad(rep);
}

// Back-fit the dose-strength constant k from a user's history. The
// signal is within-set decay: at constant posted load, actual_time_s
// should drop rep after rep. Under correct k, dividing each rep's
// posted load by availFrac yields a roughly constant fresh-equivalent
// load within the set.
export function fitDoseK(history, opts = {}) {
  const { kMin = 0.0005, kMax = 0.030, steps = 60, fatParams = DEF_FAT } = opts;
  if (!history || history.length < 6) return null;

  const sets = new Map();
  for (const r of history) {
    if (!isCapacityEvidenceRep(r)) continue;
    if (!(r.actual_time_s > 0) || effectiveLoad(r) <= 0) continue;
    const sid = r.session_id || `nosid|${r.date}`;
    const k = `${sid}|${r.hand}|${r.set_num || 1}`;
    if (!sets.has(k)) sets.set(k, []);
    sets.get(k).push(r);
  }
  const validSets = [];
  for (const reps of sets.values()) {
    if (reps.length < 3) continue;
    const tdSet = new Set(reps.map(r => r.target_duration || 0));
    if (tdSet.size > 1) continue;
    validSets.push(reps);
  }
  if (validSets.length < 2) return null;

  const sMaxIndex = buildSMaxIndex(history);

  let bestK = null, bestScore = Infinity;
  for (let i = 0; i < steps; i++) {
    const k = kMin + (kMax - kMin) * (i / (steps - 1));
    const freshMap = buildFreshLoadMap(history, { fatParams, doseK: k, sMaxIndex });
    let weightedVar = 0, totalW = 0;
    for (const reps of validSets) {
      const sorted = [...reps].sort((a, b) => (a.rep_num || 1) - (b.rep_num || 1));
      const xs = sorted.map(r => freshLoadFor(r, freshMap)).filter(v => v > 0);
      if (xs.length < 3) continue;
      const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
      if (!(mean > 0)) continue;
      const variance = xs.reduce((a, v) => a + (v - mean) ** 2, 0) / xs.length;
      const cv = Math.sqrt(variance) / mean;
      const w = xs.length;
      weightedVar += cv * cv * w;
      totalW += w;
    }
    if (totalW <= 0) continue;
    const score = weightedVar / totalW;
    if (score < bestScore) { bestScore = score; bestK = k; }
  }
  return bestK;
}

// (sessionCompartmentAUC moved to fatigue.js as sessionComponentAUC during
// the three-timescale rebrand. The prescription.js copy was a dead
// duplicate — no runtime caller, only the fatigue.test.js test exercised
// either definition. Deleted May 2026.)

// (RPE-10 progression bump retired in May 2026: rpeProgressionMultiplier,
// BUMP_PER_SUCCESS, MAX_BUMP_MULT all gone. The train-to-failure model
// + curve scale-by-residual in prescription() handle the same job
// intrinsically — overshoots pull the amplitude anchor up, undershoots
// down, no explicit streak multiplier needed.)

// ───────────────────────────────────────────────────────────────
// HISTORICAL ESTIMATION  (fallback path, no curve)
// ───────────────────────────────────────────────────────────────
// Returns the weighted-recent-average weight at which the user
// achieved close to targetDuration seconds to failure. Used as the
// last-resort emergency fallback when no curve fit is available.
export function estimateRefWeight(history, hand, grip, targetDuration) {
  if (!history || history.length === 0) return null;
  const tol = targetDuration * 0.40;
  const matches = freshFitReps(history).filter(r => isCapacityEvidenceRep(r) &&
    r.hand === hand &&
    (!grip || r.grip === grip) &&
    r.actual_time_s > 0 &&
    Math.abs(r.actual_time_s - targetDuration) <= tol &&
    effectiveLoad(r) > 0
  );
  if (matches.length === 0) return null;
  const sorted = [...matches].sort(compareSessionOrder).slice(-10);
  let wSum = 0, wKg = 0;
  sorted.forEach((r, i) => { const w = i + 1; wSum += w; wKg += effectiveLoad(r) * w; });
  return wKg / wSum;
}

// ───────────────────────────────────────────────────────────────
// UNIFIED PRESCRIPTION  (PRIMARY coaching path)
// ───────────────────────────────────────────────────────────────
// Returns the load to TRAIN AT for a given (hand, grip, T), plus the
// unscaled curve "potential" for the gap diagnostic, derived from a
// SINGLE three-exp fit. Replaces the prior empiricalPrescription /
// prescribedLoad / prescriptionPotential trichotomy with one function.
//
// Architecture (May 2026 — curve-trust collapse):
//
//   value      = curve_shape(T) × amplitude_anchor
//   potential  = curve_shape(T)                       (anchor = 1.0)
//   scale      = F_anchor / curve_shape(T_anchor)
//
// curve_shape comes from the three-exp fit on (hand, grip) with prior
// shrinkage — it gives the *relative* force across all T values and
// is stable across sessions.
//
// amplitude_anchor is the scalar shift derived from the user's MOST
// RECENT rep 1 at ANY T, this (hand, grip), within the lookback
// window. A great session at T=160s lifts the amplitude scalar; the
// curve shape then projects that lift to every T proportionally —
// cross-zone learning is intrinsic. No more "exact T match" gate.
//
// The gap diagnostic collapses to (potential − value) / value, which
// is exactly 1/scale − 1. Positive gap = user is currently below the
// curve's amplitude (limiter signal — adaptation room). Negative gap
// = user is exceeding the curve's amplitude (strength signal — already
// at or above modeled potential).
//
// Returns:
//   {
//     value:       <number> | null  bounded kg, unassigned if outside the accepted load range
//     potential:   <number>  unscaled curve, kg
//     scale:       <number>  amplitude anchor (1.0 if no anchor)
//     anchor:      { T, F, date } | null
//     reliability: "well-supported" | "marginal" | "extrapolation"
//     source:      "anchored-curve"  | "unanchored-curve"
//                | "anchored-linear" | "historical" | "manual-load-estimate"
//     peakCapKg:   <number> | null  ceiling (PEAK_CAP_FRACTION × best
//                                   recent peak, with historical measured
//                                   peak fallback), null with no max peak
//     peakCapStale:<bool>           true when historical fallback supplied it
//     peakCapped:  <bool>           the peak cap lowered its input
//     capacityFloorKg: <number>|null best load sustained for a hold of
//                                   this length-or-longer (the floor)
//     capacityFloored: <bool>       the demonstrated floor lifted its input
//     boundStages: [{reason, from_kg, to_kg}] in application order
//   }
//   or null if there's not even a historical fallback.
//
// Sources, in priority order:
//   anchored-curve    — per-grip prior available, recent rep 1 anchor
//                       found. value = curve(T) × scale.
//   unanchored-curve  — per-grip prior available, no recent anchor.
//                       value = curve(T), scale = 1.0.
//   anchored-linear   — no per-grip prior (cold start), recent rep 1
//                       anchor found. value scales by duration ratio
//                       (Path 2 of the old empiricalPrescription).
//   historical        — no prior, no anchor. value = estimateRefWeight
//                       (weighted-recent average near target T).
//   manual-load-estimate — eligible nominal opener outside the anchor
//                       window and away from the target duration.
//   none              — nothing usable; returns null.

export const EMPIRICAL_LOOKBACK_DAYS = 30;

// ── Peak-force ceiling (June 2026) ────────────────────────
// The three-exp curve has essentially no data support below ~10s for
// most training histories (short-end reps are rare, and the recent
// ones usually aren't failures), so curve_shape(T) extrapolates
// steeply at short T. Unclamped, that produced prescriptions ABOVE
// the user's measured instantaneous max — the 2026-06-08 Crusher/L
// max-strength session prescribed 94.1 kg when the best peak_force_kg
// ever recorded on that (hand, grip) was 76.9 kg. No isometric hold
// of ANY duration can exceed instantaneous peak force, so a recent
// measured peak is a hard physical ceiling the curve must respect.
//
// PEAK_CAP_FRACTION sits slightly below 1.0 because a prescription is
// a load to SUSTAIN for targetDuration, and sustained force is always
// under instantaneous peak. The cap only binds at short durations —
// at 30s+ the curve sits far below peak and nothing changes. Manual
// (non-Tindeq) histories have no peak_force_kg, so the cap is simply
// absent there.
//
// This is deliberately NOT a re-clamp of the anchor scale (removed
// May 2026 per user direction — the engine should react to genuine
// recent performance). The scale stays unclamped; the cap bounds only
// the final value, and only against demonstrated physical capacity.
export const PEAK_CAP_LOOKBACK_DAYS = 90;
export const PEAK_CAP_FRACTION = 0.95;

// Anti-collapse extrapolation floor (July 2026). The three-exp F-D
// curve has no non-zero asymptote, so evaluating it far past the
// longest hold the user has actually logged can decay to implausibly
// light loads — a 220s Micro target once extrapolated to 2.5 kg. We
// have no evidence the curve keeps dropping past our data, so the
// prescription is floored at the curve value at EXTRAP_FLOOR_MULT ×
// the longest observed hold. The floor extends automatically as the
// user logs longer holds, so it never blocks genuine endurance gains.
export const EXTRAP_FLOOR_MULT = 1.5;

// Clamp a prescribed load to a physical ceiling. With a recent measured
// peak, that peak IS the ceiling (peakCapKg). WITHOUT one — a new grip, a
// sub-max-only history, or a first max day — fall back to SANE_MAX_KG so a
// degenerate short-T curve extrapolation can't emit an impossible load.
// (The 2026-06-10 Micro session wrote 974 kg exactly this way, before the
// peak cap existed and on a path where no recent Micro max peak bound it.)
export function capLoad(v, peakCapKg, absMax = SANE_MAX_KG) {
  const ceil = peakCapKg != null ? peakCapKg : absMax;
  return v > ceil ? ceil : v;
}

// Peak safeguards and two-second records have distinct units of meaning.
// The 0.95 allowance belongs ONLY to instantaneous peaks. A verified two-
// second demonstration can raise that ceiling at its measured value; it is
// not discounted again and is never inserted into the failure curve.
const peakScope = (r, hand, grip, referenceDate, cutoff) => r && r.hand === hand && r.grip === grip
  && r.date && r.date >= cutoff && (!referenceDate || r.date < referenceDate) && !isSeedArtifactRep(r);
const maxIntent = r => !(Number(r.target_duration) > PEAK_MAX_PROTOCOL_T);

function validInstantaneousReference(r) {
  const recording = r.force_recording;
  if (recording?.signal_quality === 'incomplete' || recording?.activity?.signal_quality === 'incomplete'
    || ['interrupted', 'equipment_interruption', 'target_not_reached'].includes(r.end_reason)) return false;
  // A completed peak test has its own validity contract. Ordinary legacy
  // peaks retain the opening-rep / first-set guards against incidental spikes.
  // Session order is irrelevant to an otherwise valid maximum measurement.
  return isValidPeakMeasurement(r) || (isCapacityEvidenceRep(r) && isFirstSetRep(r)
    && Number(r.rep_num ?? 1) === 1);
}

function qualifyingPeakReferences(history, hand, grip, referenceDate, cutoff = '') {
  let instantaneousKg = null, sustainedKg = null;
  for (const r of history) {
    if (!peakScope(r, hand, grip, referenceDate, cutoff) || !maxIntent(r)) continue;
    const instantaneous = validInstantaneousReference(r) ? sane(r.peak_force_kg) : null;
    const sustained = sustainedMaxKg(r);
    if (instantaneous != null) instantaneousKg = Math.max(instantaneousKg ?? 0, instantaneous);
    if (sustained != null) sustainedKg = Math.max(sustainedKg ?? 0, sustained);
  }
  return { instantaneousKg, sustainedKg };
}

const referenceKg = ({ instantaneousKg, sustainedKg }) =>
  instantaneousKg == null && sustainedKg == null ? null : Math.max(instantaneousKg ?? 0, sustainedKg ?? 0);

function peakReferencesWithDemonstratedRecords(history, hand, grip, referenceDate, cutoff = '') {
  if (!history) return null;
  const refs = qualifyingPeakReferences(history, hand, grip, referenceDate, cutoff);
  const established = referenceKg(refs)
    ?? referenceKg(qualifyingPeakReferences(history, hand, grip, referenceDate));
  if (established == null) return null;
  for (const r of history) {
    if (!peakScope(r, hand, grip, referenceDate, cutoff)) continue;
    const kg = sustainedMaxKg(r);
    // A submaximal session may raise a known max, not establish a falsely low
    // one. All sets/sessions qualify for this independently validated window.
    if (kg != null && kg >= established) refs.sustainedKg = Math.max(refs.sustainedKg ?? 0, kg);
  }
  const kg = referenceKg(refs);
  if (kg == null) return null;
  const instantaneousCap = refs.instantaneousKg == null ? null : refs.instantaneousKg * PEAK_CAP_FRACTION;
  const capBasis = refs.sustainedKg != null && (instantaneousCap == null || refs.sustainedKg > instantaneousCap)
    ? 'two_second_average' : 'instantaneous_peak';
  const capKg = Math.round(Math.max(instantaneousCap ?? 0, refs.sustainedKg ?? 0) * 10) / 10;
  return { kg, ...refs, capKg, capBasis };
}

function peakCutoff(referenceDate) {
  const refMs = referenceDate ? new Date(`${referenceDate}T00:00:00`).getTime() : Date.now();
  return ymdLocal(new Date(refMs - PEAK_CAP_LOOKBACK_DAYS * 86400 * 1000));
}

export function recentBestPeakKg(history, hand, grip, referenceDate = null) {
  return peakReferencesWithDemonstratedRecords(history, hand, grip, referenceDate, peakCutoff(referenceDate))?.kg ?? null;
}

export function historicalBestPeakKg(history, hand, grip, referenceDate = null) {
  return peakReferencesWithDemonstratedRecords(history, hand, grip, referenceDate)?.kg ?? null;
}

export function bestAvailablePeakMeasurement(history, hand, grip, referenceDate = null) {
  const recent = peakReferencesWithDemonstratedRecords(history, hand, grip, referenceDate, peakCutoff(referenceDate));
  if (recent) return { ...recent, stale: false };
  const historical = peakReferencesWithDemonstratedRecords(history, hand, grip, referenceDate);
  return historical ? { ...historical, stale: true } : null;
}

// Best load the user has DEMONSTRABLY sustained for a hold of
// targetDuration-or-longer. Preserve protection against implausible curve
// collapse while the evidence is current, then retire its authority as a
// hard lower bound smoothly: full confidence through day 60, a smoothstep
// taper through day 120, and no floor after that. The historical rep still
// informs the force-duration curve; it simply stops overriding that curve.
// Three independent recent lower performances at comparable durations can
// revise the working floor sooner. Best-ever records are unchanged. Only
// valid measured opening efforts qualify; retrospective calls exclude the
// evaluation date and all future records.
export const CAPACITY_FLOOR_FULL_CONFIDENCE_DAYS = 60;
export const CAPACITY_FLOOR_EXPIRY_DAYS = 120;
// Backward-compatible name: this is the full-confidence window, not the
// final expiry date.
export const CAPACITY_FLOOR_LOOKBACK_DAYS = CAPACITY_FLOOR_FULL_CONFIDENCE_DAYS;
export const CAPACITY_FLOOR_MAX_REVISION_DROP = 0.25;
export const CAPACITY_FLOOR_REVISION_SESSIONS = 3;

const DAY_MS = 86400 * 1000;
const ymdDay = (value) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || "");
  return m ? Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS) : null;
};
const evidenceAgeDays = (date, refDay) => {
  const day = ymdDay(date);
  return day == null || refDay == null ? null : Math.max(0, refDay - day);
};
const directCapacityConfidence = (ageDays) => {
  if (ageDays == null) return 0;
  if (ageDays <= CAPACITY_FLOOR_FULL_CONFIDENCE_DAYS) return 1;
  if (ageDays >= CAPACITY_FLOOR_EXPIRY_DAYS) return 0;
  const progress = (ageDays - CAPACITY_FLOOR_FULL_CONFIDENCE_DAYS)
    / (CAPACITY_FLOOR_EXPIRY_DAYS - CAPACITY_FLOOR_FULL_CONFIDENCE_DAYS);
  // 1 - smoothstep(progress): continuous value and slope at both ends.
  return 1 - progress * progress * (3 - 2 * progress);
};

export function demonstratedCapacityKg(
  history, hand, grip, targetDuration, referenceDate = null
) {
  if (!history || !(targetDuration > 0)) return null;
  const refDay = ymdDay(referenceDate || ymdLocal());
  const candidates = [];
  let best = null;
  for (const r of firstTrainingSessionRows(history)) {
    if (!isCapacityEvidenceRep(r)) continue;
    if (!r || r.hand !== hand || r.grip !== grip) continue;
    if (!(r.rep_num == null || r.rep_num === 1)) continue;        // fresh efforts only
    if ((Number(r.set_num) || 1) !== 1) continue;                 // only the session opener
    if (isSeedArtifactRep(r)) continue;                           // skip seeded/backfilled twins (avg==peak)
    if (!isMeasuredLoadRep(r)) continue;                          // measured (Tindeq) reps only — a spring/manual load was never a *sustained force* (July 2026)
    if (!(Number(r.actual_time_s) > 0)) continue;
    if (referenceDate && (r.date || "") >= referenceDate) continue; // retrospective: strictly before
    const load = sane(effectiveLoad(r));
    const age = evidenceAgeDays(r.date, refDay);
    if (load == null || age == null) continue;
    const confidence = directCapacityConfidence(age);
    if (!(confidence > 0)) continue;
    const floorLoad = confidence * load;
    candidates.push({ ...r, load, floorLoad });
    if (Number(r.actual_time_s) >= targetDuration && (best == null || floorLoad > best)) best = floorLoad;
  }
  // Keep an old best through isolated bad days. Three newer independent
  // opening efforts at comparable duration can recalibrate the working floor.
  const sessions = new Map();
  for (const r of candidates) {
    const key = r.session_id || r.date;
    const prior = sessions.get(key);
    if (!prior || compareOpeningRep(r, prior) < 0) sessions.set(key, r);
  }
  const ordered = [...sessions.values()].sort(compareSessionOrder);
  const bestRep = [...ordered].reverse().find(r => r.floorLoad === best && Number(r.actual_time_s) >= targetDuration);
  if (bestRep) {
    // Replay evidence since the best, including reductions established more
    // than 30 days ago. The initial confirmation window is evaluated at each
    // session, not at today's date, so earned reductions do not expire.
    const recent = ordered.filter(r => compareSessionOrder(r, bestRep) > 0
      && (r.setup_id ?? null) === (bestRep.setup_id ?? null));
    let workingFloor = best;
    let lower = [];
    let declineEstablished = false;
    for (const r of recent) {
      const duration = Number(r.actual_time_s);
      const fullHold = duration >= targetDuration;
      // Replayed holds have the same age discount as the selected best.
      // Raw force here would restore a stale record to full authority.
      if (fullHold && r.floorLoad >= workingFloor * 0.9) {
        workingFloor = Math.max(workingFloor, r.floorLoad);
        lower = [];
        declineEstablished = false;
        continue;
      }
      const comparableLower = fullHold && duration <= targetDuration * 1.25;
      const prescribed = Number(r.prescribed_load_kg);
      // Historical rows do not store capacityFloored. Reconstruct whether the
      // prescribed load matched the replayed floor (allow storage rounding).
      // A heavier overshoot, non-acquired target, or interruption cannot prove
      // that this floor was too high. Short failures weaken only the constraint;
      // they never establish demonstrated capacity at the requested duration.
      const shortMiss = !fullHold && r.failure_valid === true
        && (r.end_reason === "muscular_failure" || (r.end_reason === "target_force_failure"
          && r.force_recording?.failure_policy?.version >= 8
          && r.force_recording?.recording_stop_reason === 'release'
          && r.force_recording?.capacity_eligible === true))
        && Number(r.target_duration) === targetDuration
        && Math.abs(prescribed - workingFloor) <= 0.11
        && Number(r.peak_force_kg) >= prescribed
        && r.load >= prescribed * 0.93 && r.load <= prescribed * 1.05;
      if (!comparableLower && !shortMiss) continue;
      const windowStart = new Date(r.date + "T00:00:00").getTime() - 30 * 86400000;
      lower = lower.filter(e => new Date(e.date + "T00:00:00").getTime() >= windowStart);
      lower.push({ date: r.date, load: comparableLower ? r.floorLoad : 0 });
      if (declineEstablished || lower.length >= CAPACITY_FLOOR_REVISION_SESSIONS) {
        workingFloor = Math.max(workingFloor * (1 - CAPACITY_FLOOR_MAX_REVISION_DROP), ...lower.map(e => e.load));
        declineEstablished = true;
        lower = [];
      }
    }
    return workingFloor;
  }
  return best;
}

// ── Shared load bounds (July 2026) ────────────────────────────────
// Every bound the engine puts on a trainable load, packaged so that
// OTHER load surfaces (the density-ladder pin, which deliberately does
// NOT call prescription()) can apply the exact same physics:
//   - demonstrated-capacity FLOOR (lift)      — demonstratedCapacityKg
//   - peak-force CEILING (clamp)              — PEAK_CAP_FRACTION × best peak
//   - endurance-tail CEILING for long targets — enduranceCeilingKg, gated
//     to the data-supported range and never below the floor
// capValue(v) applies
// floor → peak cap → endurance ceiling; wasEnduranceCeiled(v) reports
// whether the endurance ceiling (not the peak cap) is what bound v.
export function loadBounds(history, hand, grip, targetDuration, opts = {}) {
  const { referenceDate = null, enduranceCeiling = true } = opts;
  const peakMeasurement = bestAvailablePeakMeasurement(history, hand, grip, referenceDate);
  const peakCapKg = peakMeasurement?.capKg ?? null;
  const peakCapBasis = peakMeasurement?.capBasis ?? null;
  // Preserve the caller's reconciled capacity interval, but never use its
  // first-session-only subset to decide which peak safeguards are available.
  history = opts.capacityHistory ?? firstTrainingSessionRows(history || []);
  const peakCapStale = peakMeasurement?.stale === true;
  // Endurance ceiling scope: only within the data-supported range (see
  // the block comment at the prescription() call site below).
  let longestMeasuredHoldT = 0;
  for (const r of history || []) {
    if (!isCapacityEvidenceRep(r)) continue;
    if (!r || r.hand !== hand || r.grip !== grip) continue;
    if (!(r.rep_num == null || r.rep_num === 1) || !isFirstSetRep(r)) continue;
    if (!isMeasuredLoadRep(r) || isSeedArtifactRep(r)) continue;
    if (referenceDate && (!r.date || r.date >= referenceDate)) continue;
    if (r.actual_time_s > longestMeasuredHoldT) longestMeasuredHoldT = r.actual_time_s;
  }
  const endCeilKg = (enduranceCeiling && longestMeasuredHoldT > 0
      && targetDuration <= longestMeasuredHoldT * EXTRAP_FLOOR_MULT)
    ? enduranceCeilingKg(history, hand, grip, targetDuration, referenceDate)
    : null;
  const floorKg = demonstratedCapacityKg(history, hand, grip, targetDuration, referenceDate);
  const capBase = (v) => capLoad(floorKg != null ? Math.max(v, floorKg) : v, peakCapKg);
  const capValue = (v) => applyEnduranceCeiling(capBase(v), floorKg, endCeilKg);
  const wasEnduranceCeiled = (v) => endCeilKg != null && capValue(v) < capBase(v) - 1e-9;
  return { peakCapKg, peakCapStale, peakCapBasis, floorKg, endCeilKg, capBase, capValue, wasEnduranceCeiled };
}

function applyEnduranceCeiling(kg, floorKg, endCeilKg) {
  return endCeilKg == null ? kg : Math.min(kg, Math.max(floorKg ?? 0, endCeilKg));
}

// Determine session order on all training, including interrupted and unweighted
// work. Only then restrict to the first set and reconcile the duration basis.
function capacityRows(history, referenceDate) {
  return comparableCapacityHistory(firstTrainingSessionRows(history || []).filter(r =>
    isFirstSetRep(r) && (!referenceDate || (r.date && r.date < referenceDate))
  ));
}

// The curve and the manual fallback use the same eligible openers.
// capacityRows has already excluded undated and later rows in a replay.
function qualifiedOpeners(capacityHistory, hand, grip, fitMap) {
  return capacityHistory.filter(r => isCapacityEvidenceRep(r)
    && (r.rep_num == null || Number(r.rep_num) === 1)
    && fitMap.get(repKey(r))?.capacityEligible !== false
    && r.hand === hand && r.grip === grip
    && r.actual_time_s > 0 && effectiveLoad(r) > 0
    && !isSeedArtifactRep(r));
}

// For callers with raw history but no prescription (e.g. a ladder pin or
// Start). Keep the full history available for independent peak measurements.
export function plannedLoadBounds(history, hand, grip, targetDuration, opts = {}) {
  return loadBounds(history, hand, grip, targetDuration, {
    ...opts, capacityHistory: capacityRows(history, opts.referenceDate),
  });
}

// A tapered demonstrated floor can raise the effective endurance ceiling
// to a fraction of a tenth. Round that ceiling down to workout precision.
// Check the final rounded load against sane() too: 200 kg is an exclusion
// threshold, never a default target for an extreme extrapolation.
function plannedCeilings(kg, peakCapKg, floorKg, endCeilKg) {
  const peakLimited = capLoad(kg, peakCapKg);
  const enduranceLimited = applyEnduranceCeiling(peakLimited, floorKg, endCeilKg);
  const ceiling = applyEnduranceCeiling(peakCapKg ?? Infinity, floorKg, endCeilKg);
  const limited = Math.min(enduranceLimited, Math.floor(ceiling * 10) / 10);
  const value = sane(Math.round(limited * 10) / 10) == null ? null : limited;
  return { peakLimited, enduranceLimited, value };
}

// Last check for a generated load. Accept a bounds object or a prescription.
// Never fill a missing hand or undo a reduction by applying the floor again.
// Preserve unrounded loads below the ceiling for any later adjustment.
export function limitPlannedLoad(kg, bounds) {
  if (!Number.isFinite(kg) || !(kg > 0)) return null;
  return plannedCeilings(kg, bounds?.peakCapKg,
    bounds?.floorKg ?? bounds?.capacityFloorKg, bounds?.endCeilKg ?? bounds?.enduranceCeilKg).value;
}

// Compare each stage to its own input. A later ceiling can undo a floor,
// and a net change alone cannot identify which constraint applied.
function boundedPrescription(raw, bounds, extrapFloor = null) {
  const { peakCapKg, peakCapStale, peakCapBasis, floorKg, endCeilKg } = bounds;
  const extrapolated = Math.max(raw, extrapFloor ?? raw);
  const demonstrated = Math.max(extrapolated, floorKg ?? extrapolated);
  const { peakLimited, enduranceLimited, value } = plannedCeilings(demonstrated, peakCapKg, floorKg, endCeilKg);
  const boundStages = [];
  const stage = (reason, from_kg, to_kg) => {
    if (from_kg !== to_kg) boundStages.push({ reason, from_kg, to_kg });
  };
  stage('extrapolation_floor', raw, extrapolated);
  stage('demonstrated_capacity_floor', extrapolated, demonstrated);
  stage(peakCapKg == null ? 'absolute_cap' : 'peak_cap', demonstrated, peakLimited);
  stage('endurance_ceiling', peakLimited, enduranceLimited);
  stage(value == null ? 'unsupported_load' : 'workout_precision_ceiling', enduranceLimited, value);
  return {
    value, boundStages, peakCapKg, peakCapStale, peakCapBasis,
    extrapFloored: extrapolated > raw,
    capacityFloorKg: floorKg, capacityFloored: demonstrated > extrapolated,
    peakCapped: peakCapKg != null && peakLimited < demonstrated,
    enduranceCeilKg: endCeilKg, enduranceCeiled: enduranceLimited < peakLimited,
  };
}

export function prescription(history, hand, grip, targetDuration, opts = {}) {
  if (!history || !hand || !grip || !targetDuration) return null;
  const { freshMap = null, threeExpPriors = null, referenceDate = null, zoneAnchor = false, enduranceCeiling = true } = opts;

  // Anchor: most recent rep 1 (any T) at this (hand, grip), within
  // EMPIRICAL_LOOKBACK_DAYS. Earlier code matched on EXACT
  // target_duration; the unified prescription deliberately drops that
  // — a recent overshoot at any T is a legitimate amplitude signal
  // for every T via the curve shape.
  //
  // referenceDate controls which day "recent" is measured from:
  //   - null / unset → today (LIVE prescription path; what the user
  //     should aim at for their next session).
  //   - ymd string ("YYYY-MM-DD") → that date (RETROSPECTIVE path;
  //     used by the AnalysisView session-detail modal and HistoryView
  //     reconstruction to answer "what would the engine have shown
  //     at the time of THIS session?"). Without this, an old session
  //     reconstructs against today-30d, which usually has no anchor-
  //     eligible rep in priorHistory and falls through to the
  //     conservative unanchored-curve prediction. That made the modal
  //     show targets dramatically lower than what was displayed live.
  const refMs = referenceDate
    ? new Date(`${referenceDate}T00:00:00`).getTime()
    : Date.now();
  const cutoffMs = refMs - EMPIRICAL_LOOKBACK_DAYS * 86400 * 1000;
  const cutoff = ymdLocal(new Date(cutoffMs));
  //
  // July 2026: when referenceDate is set, reps ON or AFTER it are
  // excluded here AND from the curve-fit points below. Both callers
  // of the retrospective path happened to pre-truncate their history,
  // which is why this never misfired — but "retrospective" was an
  // invariant enforced nowhere inside the function that claims it.
  // recentBestPeakKg already guarded this; the anchor and fit did not,
  // so an untruncated caller would have anchored an old session's
  // reconstruction on reps from its own future.
  const capacityHistory = capacityRows(history, referenceDate);
  const sessionRep1 = new Map();
  for (const r of capacityHistory) {
    if (!isCapacityEvidenceRep(r)) continue;
    if (r.hand !== hand || r.grip !== grip) continue;
    if ((r.rep_num || 1) !== 1) continue;
    if (!(r.actual_time_s > 0)) continue;
    if (!(loadedWeight(r) > 0)) continue;
    if (isSeedArtifactRep(r)) continue;                             // seeded/backfilled twin can't anchor
    if ((r.date || "") < cutoff) continue;
    if (referenceDate && (r.date || "") >= referenceDate) continue; // retrospective: strictly before
    const sid = r.session_id || r.date || "unknown";
    const existing = sessionRep1.get(sid);
    if (!existing || compareOpeningRep(r, existing) < 0) sessionRep1.set(sid, r);
  }
  const rep1s = [...sessionRep1.values()]
    .sort((a, b) => compareSessionOrder(b, a));
  // Amplitude anchor selection.
  //   zoneAnchor=false (DEFAULT): the single most-recent rep 1 at ANY T.
  //     Cross-zone — a recent overshoot anywhere lifts the whole curve,
  //     AND the prescription always lies ON the displayed F-D curve
  //     (one global amplitude), so "what you see is what you get."
  //   zoneAnchor=true: prefer the most-recent rep 1 in the REQUESTED
  //     zone (so a light endurance rep can't rescale a max-strength
  //     prescription), falling back to the newest cross-zone rep when
  //     this grip/hand has no same-zone history yet. The curve SHAPE is
  //     still fit cross-zone; only the amplitude anchor is zone-scoped.
  //
  // Kept OPT-IN after a held-out backtest (scripts/anchor-backtest.md):
  // zone-scoping cut the MEAN/tail prescription error (~28% on hit-target
  // sessions where the anchor differs) but was flat on the median and a
  // tie head-to-head — and it makes the engine's amplitude zone-local, so
  // the prescription no longer matches the single displayed curve at
  // distant zones (breaks the engine/chart consistency the coaching tests
  // guard). Net-mixed, so the default stays cross-zone; the flag lets a
  // caller opt into the tail-risk reduction where curve consistency
  // matters less.
  let anchorRep;
  if (zoneAnchor) {
    const reqZone = zoneOf(targetDuration);
    anchorRep = rep1s.find(r => zoneOf(r.target_duration || r.actual_time_s) === reqZone)
      || rep1s[0] || null;
  } else {
    anchorRep = rep1s[0] || null;
  }
  const anchor = anchorRep ? {
    T: anchorRep.actual_time_s,
    F: loadedWeight(anchorRep),
    date: anchorRep.date,
  } : null;

  // Peak-force ceiling — see PEAK_CAP_FRACTION above. Prefer a current
  // measurement; if the 90-day window is empty, keep the best qualifying
  // historical measurement as a physical ceiling instead of silently
  // falling back to 200 kg. Manual histories still have no peak cap.
  //
  // Demonstrated-capacity FLOOR (July 2026) — see demonstratedCapacityKg.
  // Applied inside capValue as floor-then-cap so every return path is
  // bounded to [floor, ceiling]. A sustained avg is under instantaneous
  // peak, so the floor can't legitimately exceed the peak ceiling; if a
  // stale/odd data point ever makes it, the ceiling still wins.
  //
  // Endurance ceiling (July 2026) — a power-law tail bound that only exists
  // for long targets (T >= CEIL_MIN_T); null for short/mid. It caps the
  // curve x anchor product so a short-zone amplitude anchor can't inflate a
  // long-hold load, but it NEVER pulls below the demonstrated floor (a hold
  // you actually sustained beats the model). See enduranceTail.js.
  //
  // Scope: only within the data-supported range. The tail is fit on measured
  // holds up to the longest one logged; we trust it out to EXTRAP_FLOOR_MULT
  // past that, no further. Beyond it the anti-collapse extrapolation floor
  // (below) governs instead, so the two long-hold mechanisms never fight over
  // the same target. For real histories the trained targets (<= the longest
  // hold) are always in range; only absurd targets far past any hold defer.
  //
  // All three live in loadBounds() (shared with the density-ladder pin).
  const bounds = loadBounds(history, hand, grip, targetDuration, { referenceDate, enduranceCeiling, capacityHistory });

  // Try the three-exp curve fit. Requires a per-grip prior to anchor
  // the shrinkage; without one, small-N fits collapse onto degenerate
  // mixes and we fall through to the cold-start paths.
  const fitMap = freshMap || buildFreshLoadMap(history);
  const points = qualifiedOpeners(capacityHistory, hand, grip, fitMap);
  const prior = (threeExpPriors && threeExpPriors.get) ? threeExpPriors.get(grip) : null;
  const hasPrior = prior && (prior[0] + prior[1] + prior[2]) > 0;

  if (hasPrior && points.length >= 1) {
    const fmap = fitMap;
    const tePts = points.map(r => ({ T: r.actual_time_s, F: freshLoadFor(r, fmap) }));
    const lambda = THREE_EXP_LAMBDA_DEFAULT / Math.max(points.length, 1);
    const amps = fitThreeExpAmps(tePts, { prior, lambda });
    if (amps && (amps[0] + amps[1] + amps[2]) > 0) {
      const potentialRaw = predForceThreeExp(amps, targetDuration);
      if (potentialRaw > 0) {
        // Compute amplitude anchor from the most recent rep 1, if any.
        // No clamp on scale — per user direction (May 2026), freak reps
        // are unlikely under the train-to-failure model and we want the
        // engine to react to genuine recent performance.
        let scale = 1.0;
        let source = "unanchored-curve";
        if (anchor) {
          const F_pred_anchor = predForceThreeExp(amps, anchor.T);
          if (F_pred_anchor > 0) {
            scale = anchor.F / F_pred_anchor;
            source = "anchored-curve";
          }
        }
        const valueRaw = potentialRaw * scale;

        // Reliability of the curve PREDICTION at targetDuration —
        // how interpolative vs extrapolative the (hand, grip) data
        // is at that T. Independent of whether the anchor is present.
        const within20 = points.filter(r =>
          Math.abs(r.actual_time_s - targetDuration) / targetDuration <= 0.20
        ).length;
        const within50 = points.filter(r =>
          Math.abs(r.actual_time_s - targetDuration) / targetDuration <= 0.50
        ).length;
        const reliability = within20 >= 1 ? "well-supported"
                          : within50 >= 1 ? "marginal"
                          :                 "extrapolation";

        // Apply the peak-force ceiling to the trainable value only.
        // `potential` stays the raw curve — it's a diagnostic of what
        // the model believes, and the gap consumers should keep seeing
        // the uncapped shape. The bound stages record any changes.
        const rawRounded = Math.round(valueRaw * 10) / 10;
        // Anti-collapse floor: don't trust the curve's downward
        // extrapolation more than EXTRAP_FLOOR_MULT past the longest
        // hold we have data for. Beyond that, floor the load at the
        // curve value at that capped duration (with the same amplitude
        // scale) so a data-starved long target can't collapse to a
        // nonsensically light load. Inactive for in-range targets.
        const longestObservedT = points.reduce(
          (m, r) => Math.max(m, r.actual_time_s || 0), 0);
        let extrapFloorRaw = null;
        if (longestObservedT > 0 && targetDuration > longestObservedT * EXTRAP_FLOOR_MULT) {
          const floorPot = predForceThreeExp(amps, longestObservedT * EXTRAP_FLOOR_MULT);
          if (floorPot > 0) extrapFloorRaw = Math.round(floorPot * scale * 10) / 10;
        }
        return {
          ...boundedPrescription(rawRounded, bounds, extrapFloorRaw),
          ...(opts.captureFitRows ? { fitRows: points } : {}),
          // Optional immutable coefficients for History and prospective evaluation.
          // Exposes the actual fit, avoiding a second implementation of it.
          ...(opts.captureCurve ? { curveSnapshot: {
            amps: [...amps], scale,
            duration_basis: points.every(r => r.force_recording?.basis === 'target_acquired'
              && !r.force_recording?.interval_basis_applied) ? 'target_acquired' : 'legacy_elapsed',
            source_days: new Set(points.map(r => r.date)).size,
            min_duration_s: Math.min(...points.map(r => r.actual_time_s)),
            max_duration_s: longestObservedT,
          } } : {}),
          potential:   Math.round(potentialRaw * 10) / 10,
          scale,
          anchor,
          reliability,
          source,
          extrapolationBoundaryS: extrapFloorRaw != null
            ? Math.round(longestObservedT * EXTRAP_FLOOR_MULT)
            : null,
        };
      }
    }
  }

  // Cold start: no per-grip prior or the curve fit failed. Fall back
  // to the linear-scale path if we have an anchor — it's the same Path 2
  // the old empiricalPrescription used: F_target = F_actual × T_actual/T_target.
  //
  // The ratio is CLAMPED to [0.4, 2.5]. Linear F∝T scaling is only a
  // sane approximation for anchors near the target duration; the
  // anchor here is "most recent rep 1 at ANY T" (the exact-T gate was
  // deliberately removed), so without a ceiling a 160s endurance
  // anchor feeding a 5s max-hang target prescribed 32× the endurance
  // load — and the old 0.7 floor pinned a 5s anchor at 70% of max for
  // a 220s hold (real endurance loads run ~25-35% of max). The true
  // force-duration ratio between the extremes of the trained range is
  // ~3-4×; 2.5 up / 0.4 down keeps cold-start numbers inside
  // physically plausible territory while staying responsive. This is
  // distinct from the unclamped anchored-CURVE path above, which has
  // a fitted curve shape to keep it honest ("no clamp per user
  // direction" applies there, not here).
  if (anchor) {
    const linScale = Math.min(2.5, Math.max(0.4, anchor.T / targetDuration));
    const v = Math.round(anchor.F * linScale * 10) / 10;
    // Same peak-force ceiling as the curve path — linear scaling from
    // a long-T anchor to a short target overshoots the same way.
    return {
      ...boundedPrescription(v, bounds),
      potential:   v,  // no curve to give a separate ceiling
      scale:       linScale,
      anchor,
      reliability: "extrapolation",
      source:      "anchored-linear",
    };
  }

  // Last resort: historical weighted-recent average near targetDuration.
  // No anchor, no curve fit — just give the user something reasonable
  // based on what they've done historically near this T.
  const hist = estimateRefWeight(points.filter(r => Number(r.rep_num ?? 1) === 1), hand, grip, targetDuration);
  if (hist != null && hist > 0) {
    const hv = Math.round(hist * 10) / 10;
    return {
      ...boundedPrescription(hv, bounds),
      potential:   hv,
      scale:       1.0,
      anchor:      null,
      reliability: "extrapolation",
      source:      "historical",
    };
  }

  return nominalFromPoints(points, targetDuration, bounds);
}

// suggestWeight is a simple display helper used by the in-workout view —
// kept here because it depends on availFrac.
export function suggestWeight(refWeight, fatigue) {
  if (refWeight == null) return null;
  return Math.round(refWeight * availFrac(fatigue) * 10) / 10;
}

// Re-export clamp for callers that imported it via this module historically.
export { clamp };

// Direct callers must meet the same eligibility and ceiling rules as the
// final fallback in prescription(). Never recover an excluded opener from
// the raw history just because the grip has little data.
export function nominalPrescription(history, hand, grip, targetDuration, opts = {}) {
  const capacityHistory = capacityRows(history, opts.referenceDate);
  const points = qualifiedOpeners(capacityHistory, hand, grip, opts.freshMap || buildFreshLoadMap(history));
  const bounds = loadBounds(history, hand, grip, targetDuration, { ...opts, capacityHistory });
  return nominalFromPoints(points, targetDuration, bounds);
}

function nominalFromPoints(points, targetDuration, bounds) {
  if (!(targetDuration > 0)) return null;
  const row = points.filter(r => r.date && isNominalPrescriptionRep(r)).sort(compareSessionOrder).at(-1);
  if (!row) return null;
  const scale = Math.min(2.5, Math.max(0.4, row.actual_time_s / targetDuration));
  const raw = Math.round(Number(row.manual_load_kg) * scale * 10) / 10;
  return {
    ...boundedPrescription(raw, bounds),
    potential: null, scale, anchor: { T: row.actual_time_s, F: Number(row.manual_load_kg), date: row.date },
    source: 'manual-load-estimate', reliability: 'estimated', evidenceWeight: 0.5,
    evidenceLabel: 'Estimated from your recorded manual load',
  };
}
