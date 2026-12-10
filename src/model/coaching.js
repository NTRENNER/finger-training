import { firstTrainingSessionRows } from './firstSessionEvidence.js';
import { isValidPeakMeasurement } from './peakTest.js';
import { nominalPrescription } from "./prescription.js";
import { effectiveSessionCount } from "./sessionConfidence.js";
import { compareSessionOrder } from "./sessionOrder.js";
import { isCapacityEvidenceRep, isNominalPrescriptionRep } from "./forceRecording.js";
// ─────────────────────────────────────────────────────────────
// COACHING RECOMMENDATION ENGINE  (continuous coverage + model-gap)
// ─────────────────────────────────────────────────────────────
// Picks the (hand, T) with the strongest confidence-weighted model gap,
// coverage need, and recency/focus support. A below-curve residual is
// an observed mismatch, not proof that this duration will adapt faster;
// the engine uses it as a repeatable training/measurement signal.
//
//   score(T) = adaptBoost(T)
//            × stalenessBoost(zoneOf(T))
//            × recencyPenalty(zoneOf(T))
//            × focusBoost(zoneOf(T), climbingFocus)
//
// adaptBoost is the historical API name for the symmetric model-gap
// term: room = 1 − localRatio, where localRatio is
// the Gaussian-smoothed F_actual / F_curve at T. Below-curve → boost,
// above-curve → penalty. The room is CONFIDENCE-GATED by local data
// density (confidence = effN/(effN+CONFIDENCE_K)), so thin-data zones
// fall back to neutral and let staleness drive. See
// coachingRecommendationContinuous() for the full math.
//
// The old externalLoadModifier term (recent-climbing RPE × hours-ago)
// was removed May 2026 — finger training always follows climbing, so
// that fatigue is a near-constant baseline rather than a deviation to
// correct for, and readiness now lives solely on the cooked slider.
//
// The earlier discrete (zone × hand, gap-shifted) engine and its
// human-readable rationale formatter were retired in May 2026 along
// with the SessionPlannerCard surface they backed — the continuous
// engine is the single live picker now and Setup builds its own why-
// text from the returned components.
//
// Three-exp is the governing F-D model (post Phase A-C migration).
// Prescriptions are anchored to the most recent rep 1 via
// prescription().value.
//
// The live fit and force-curve chart share first-session opening evidence.
// Later repetitions describe within-set recovery; later sessions and optional
// sets cannot become fresh capacity through a fatigue correction. Recorded
// load adjustments may still normalize an eligible opener. Bounds and earned
// progression can change the final training load; it is not the raw chart fit.

import { ymdLocal } from "../util.js";
import { MAX_TEST_TARGET_S } from "./peakForce.js";
import { zoneOf, ZONE_REF_T, MAX_STRENGTH_MAX } from "./zones.js";
import { creditedTrainingZone, getZoneStaleness, stalenessBoost } from "./lockout.js";
import {
  THREE_EXP_LAMBDA_DEFAULT, fitThreeExpAmpsLOO,
  predForceThreeExp,
} from "./threeExp.js";
import {
  effectiveLoad, freshLoadFor, buildFreshLoadMap,
  prescription, bestAvailablePeakMeasurement,
} from "./prescription.js";
import { freshFitReps, isOpenerRep, isSeedArtifactRep, isMeasuredLoadRep } from "./load.js";
import { TAIL_B_PRIOR } from "./enduranceTail.js";

// Population mean of COACH_RECOVERY_TAU_DAYS — the normalizer for the
// recovery-cost denominator (see RECOVERY_COST_WEIGHT). Computed once so
// dividing by cost is, on average, score-neutral (a mean-cost zone keeps
// its score); only the spread between cheap and expensive zones matters.
function _meanRecoveryTau() {
  const vs = Object.values(COACH_RECOVERY_TAU_DAYS);
  return vs.reduce((s, v) => s + v, 0) / vs.length;
}

// Per-zone recovery time-constants (days). Larger tau = slower
// recovery from a session of that zone. Short-T near-MVC work
// recovers fastest; long-T sustained work needs the most time.
// Hybrids interpolate between their bordering pure zones. Values
// are population priors informed by the climbing-physiology
// literature, not personally fit (yet).
export const COACH_RECOVERY_TAU_DAYS = {
  max_strength:       1.0,   // near-MVC, neural-dominated — recovers fastest
  power:              1.5,   // short-T, mostly fast component
  power_strength:     2.0,   // crossover
  strength:           2.5,   // mid-T
  strength_endurance: 3.0,   // crossover
  endurance:          3.5,   // long-T sustained — slowest adaptation cycle
};

// Smooth calendar-recency/cost policy through the existing reference points.
// Zone labels remain discrete; adjacent durations get adjacent scoring values.
export function calendarRecencyDays(T) {
  const points = Object.entries(ZONE_REF_T).map(([zone,t]) => [t,COACH_RECOVERY_TAU_DAYS[zone]]).sort((a,b)=>a[0]-b[0]);
  if (!(T > points[0][0])) return points[0][1];
  for(let i=1;i<points.length;i++) {
    if(T<=points[i][0]) {
      const [lo,a]=points[i-1], [hi,b]=points[i];
      const fraction=Math.log(T/lo)/Math.log(hi/lo);
      return a+(b-a)*fraction;
    }
  }
  return points.at(-1)[1];
}

// Recovery curve: returns 0 immediately after training the zone, rising
// asymptotically to 1.0 as days_ago grows. Zone-specific tau means
// Power recovers faster than Endurance. Returns 1.0 if zone never trained.
//
// Uses the same success-aware domain credit as getZoneStaleness: reaching
// the prescribed duration refreshes that domain even when the failure point
// crosses a boundary; a genuine shortfall is credited where it ended.
//
// Earlier version used target_duration only. That disagreed with
// getZoneStaleness: an off-target session locked in recency for the
// INTENDED zone (cutting the staleness boost) without producing any
// actual-time data in that zone. Result: genuinely-never-trained zones
// like the user's Crusher S·E never won the recommendation despite
// being correctly flagged as "never sampled" by the coverage card.
// See conversation re: T=160s never being recommended on Crusher.
// This is a training-recency heuristic, not measured next-session readiness.
export function recencyPenalty(zone, history, grip) {
  if (!grip || !history || history.length === 0) return 1.0;
  const tau = (COACH_RECOVERY_TAU_DAYS[zone] ?? 2);
  const matchingDates = history
    .filter(r => {
      if (!isCapacityEvidenceRep(r)) return false;
      if (r.grip !== grip) return false;
      // Fresh efforts only (rep_num === 1, or null for legacy/manual) —
      // fatigued within-set reps cannot refresh another domain.
      if (!(r.rep_num == null || r.rep_num === 1)) return false;
      return creditedTrainingZone(r) === zone;
    })
    .map(r => r.date)
    .filter(Boolean);
  if (matchingDates.length === 0) return 1.0;
  const mostRecent = matchingDates.sort().reverse()[0];
  const today = ymdLocal();
  const daysAgo = Math.max(0, Math.floor(
    (new Date(today).getTime() - new Date(mostRecent).getTime()) / 86400000
  ));
  return 1 - Math.exp(-daysAgo / tau);
}

// CONTINUOUS-IN-T RECENCY (June 2026). The zone-bucketed recencyPenalty
// above has a discontinuity at every zone boundary: a 49s hold refreshes
// Power, a 51s hold refreshes Power-Strength, and the penalty jumps at
// T=50 even though the physiological stimulus barely changed. The engine
// sweeps T continuously, so it should see a continuous penalty.
//
// This builds a smooth penalty over T: for each fresh effort at duration
// Tᵢ trained dᵢ days ago, it contributes a "freshly trained" influence
// that (a) decays in TIME toward 0 as dᵢ grows over the local recovery
// tau, and (b) is localized in DURATION by the same log-T Gaussian kernel
// the residual smoother uses, so training at 30s suppresses nearby
// durations smoothly instead of the whole [12,50) bucket as a slab.
// penalty(T) = 1 − maxᵢ[ exp(−dᵢ/τ(T)) · kernel(Tᵢ,T) ]; 1.0 where
// nothing nearby was trained recently. Returns a function of T.
//
// τ(T) interpolates the existing calendar-recency constants,
// independently of within-set recovery. The zone version is kept for other
// consumers (deload, display); this continuous one is engine-internal.
export function buildContinuousRecency(history, grip, { sigmaLog = 0.35, today = ymdLocal() } = {}) {
  const efforts = (history || [])
    .filter(r => isCapacityEvidenceRep(r) && r.grip === grip && (r.rep_num == null || r.rep_num === 1))
    .map(r => {
      const td = r.actual_time_s > 0 ? r.actual_time_s : r.target_duration;
      if (!(td > 0) || !r.date) return null;
      const daysAgo = Math.max(0, Math.floor(
        (new Date(today).getTime() - new Date(r.date).getTime()) / 86400000
      ));
      return { T: td, daysAgo };
    })
    .filter(Boolean);
  const twoSig2 = 2 * sigmaLog * sigmaLog;
  return (T) => {
    if (efforts.length === 0 || !(T > 0)) return 1.0;
    const tau = calendarRecencyDays(T);
    let maxInfluence = 0;
    for (const e of efforts) {
      const dl = Math.log(e.T) - Math.log(T);
      const kernel = Math.exp(-(dl * dl) / twoSig2);
      const timeFresh = Math.exp(-e.daysAgo / tau);   // 1 just-trained → 0 long ago
      const influence = kernel * timeFresh;
      if (influence > maxInfluence) maxInfluence = influence;
    }
    return 1 - maxInfluence;   // 0 = just trained right here, 1 = no recent matching exposure
  };
}

// Confidence-gate strength for the residual signal, in units of
// "effective nearby sessions" (each session contributes at most one).
// confidence = effN/(effN+CONFIDENCE_K): at effN=K confidence is 0.5,
// so the adaptation room is half-weighted; it takes ~3 recent sessions to
// reach ~2/3 weight. Tuned against Nathan's Crusher/Micro history so
// the thin zones the jackknife flagged as unstable stop producing
// confident limiter picks. Re-sweep if the data distribution shifts.
export const CONFIDENCE_K = 1.5;

// Bump when the recommender's choice can change for the same history.
// Stored with every session decision (docs/model-roadmap.md).
// 2 (2026-12-10): typed-in and planned loads count as coverage; a hand with
// no measured force on the grip skips the cold-start Peak Test.
export const RECOMMENDER_VERSION = 2;

// RECOVERY-COST WEIGHT (June 2026). The stated training goal is curve
// lift per unit of CALENDAR time, but the bare score treats a session
// costing 3.5 recovery days (endurance) the same as one costing 1.0
// (max-strength). Dividing the score by a normalized recovery cost
// implements "largest expected curve-lift per fatigue cost" — the
// efficiency term from the original design note. costFactor =
// (meanTau / zoneTau) ^ RECOVERY_COST_WEIGHT: >1 for cheap (fast-
// recovering) zones, <1 for expensive ones, exactly 1 at the mean so
// the term is score-neutral on average. The exponent tempers it to a
// tie-breaker — strong residual/coverage signals still dominate; it
// nudges otherwise-close picks toward the cheaper stimulus. Set to 0
// to disable.
//
// Deliberately GENTLE (0.15): tuned so the cost spread across zones stays
// small enough to never override a genuine limiter or coverage signal —
// even a heavily prior-diluted limiter (adaptBoost as low as ~1.1) must
// still win over a cheaper on-curve zone. At 0.15 the cheapest zone
// (max_strength, τ=1) gets ~+11% and the most expensive (endurance,
// τ=3.5) ~−6%, a ~1.18× max spread. Raising it materially re-introduces
// the "cheap zone poaches every pick" failure (see coaching.test.js).
export const RECOVERY_COST_WEIGHT = 0.15;

// WEAKER-HAND BOOST (June 2026). The (hand, T) argmax treated L and R
// symmetrically, but training the weaker hand buys more POOLED-curve
// AUC per session (you lift the lagging side) and is injury-protective
// against asymmetry. This biases the pick toward the weaker hand in
// proportion to the measured gap: boost = 1 + WEAKER_HAND_BOOST_MAX ·
// asym, where asym = (strong − weak)/strong at a mid-curve reference,
// applied only to the weaker hand and capped. A tie-breaker, not an
// override: a real limiter or stale zone on the strong hand still wins.
export const WEAKER_HAND_BOOST_MAX = 0.25;   // up to +25% at large asymmetry

// OVERLOAD STEP (June 2026). Prescribing exactly the curve value asks
// you to reproduce your current capacity, not exceed it — under train-
// to-failure that re-measures the curve but doesn't intentionally push
// it. A small progression nudge makes "raise the curve" deliberate:
// failure lands a hair beyond current capacity. Applied to the short/
// strength end (the W'/anaerobic-dominated region) where added load is
// the right lever; long near-asymptote holds keep their target duration
// instead (overloading there means holding LONGER, which the T pick
// already handles). See applyOverload().
export const OVERLOAD_STEP_FRAC = 0.025;   // +2.5% load on the short end
export const OVERLOAD_FULL_T   = 20;       // s — full overload at/below this T
export const OVERLOAD_ZERO_T   = 120;      // s — overload fades to 0 by here

// ─────────────────────────────────────────────────────────────
// CONTINUOUS COACHING ENGINE  (coverage + model-gap pick, May 2026)
// ─────────────────────────────────────────────────────────────
// Picks the (hand, T) where a confidence-weighted residual and coverage
// need are strongest. This is a model-guided prioritization heuristic;
// it does not claim the residual causally predicts adaptation rate.
//
// Math:
//   1. Fit three-exp per hand from all that hand's (T, F) data points
//      under the train-to-failure model.
//   2. For each observed rep at (T_i, F_i): compute the LEAVE-ONE-OUT
//      residual ratio r_i = F_actual / F_curve_loo(T_i) — the curve
//      refit with that point removed (closed form, fitThreeExpAmpsLOO),
//      so the residual isn't artificially shrunk by the curve chasing
//      its own data. r < 1 → you fall below (adaptation room HERE);
//      r > 1 → you exceed (already strong, less room).
//   3. Sweep routine T from 15 to 240 in 5s steps. At each T, smooth the per-rep
//      ratios via a LOG-T Gaussian kernel (σ ≈ 0.35 in log-duration, so
//      the neighborhood scales with T) to get a local "where on the
//      curve do you fall vs the model" signal. (Was a fixed 30s linear
//      kernel — 2.5× wider than the whole max-strength zone.)
//   4. score(T) = adaptBoost(T) × stalenessBoost(zoneOf(T))
//                                × recencyAt(T)        [continuous in T]
//                                × focusBoost(zoneOf(T), climbingFocus)
//                                × costFactor(zoneOf(T))  [recovery cost]
//                                × handBoost(hand)        [weaker-hand]
//      adaptBoost is SYMMETRIC (vs. the earlier residualBoost which
//      only rewarded limiters) and CONFIDENCE-GATED:
//        room       = 1 − localRatio   (positive = below curve, room to
//                                       grow; negative = at ceiling)
//        confidence = effN / (effN + CONFIDENCE_K)   (effN = Gaussian-
//                     weighted independent session count)
//        adaptBoost = clamp(1 + room × 3 × confidence, 0.2, 3.0)
//      So with ample nearby data: localRatio 0.7 → adaptBoost ≈ 1.9
//      (limiter, train here); 1.0 → 1.0 (neutral); 1.2 → ≈ 0.4 (skip).
//      With thin data the confidence factor collapses the room toward 0
//      so adaptBoost → 1.0 and staleness drives — we never act on a
//      residual the data can't support (see jackknife instability note).
//      stalenessBoost preserves curve coverage incentive.
//      recencyAt(T) downweights just-trained durations within a
//      duration neighborhood, decaying over the existing
//      fixed calendar-recency constants (max_strength short → endurance
//      long). costFactor divides by the zone's assumed cost so the pick
//      favors curve-lift per calendar day. handBoost favors the weaker
//      hand in proportion to measured L/R asymmetry.
//      focusBoost biases the pick toward the zones the user's current
//      climbing goal lives in (bouldering / power_endurance / endurance).
//      Calibrated as a tie-breaker — 1.0× neutral, 1.10–1.20× favor,
//      0.90× de-emphasis. Strong signals (curve-coverage debt, big
//      residual gap, recent climbing fatigue) still dominate; focus
//      only shifts close calls. Returns 1.0 for every zone when
//      climbingFocus is "balanced" or unset.
//   5. Argmax over (hand, T). The headline loadKg is the anchored
//      prescription at T_star (curve_shape × amplitude_anchor from
//      prescription()), so a great recent session lifts the whole
//      load surface — see Step 1 commit for the prescription unification.
//
// In data-sparse regions, the smoothed kernel weights tend to zero
// and localRatio defaults to 1.0 (neutral). The score is then driven
// by stalenessBoost — never-trained zones still get recommended when
// no residual signal exists, which is correct: anchoring the curve
// at unexplored durations IS the training opportunity.
//
// NEVER-ZONE adaptBoost FLOOR (May 2026): when zoneStatus is "never",
// adaptBoost is floored at 1.0 so the 3.0× exploration boost can
// actually win. Otherwise above-curve residuals from neighboring
// sampled zones leak in via the log-T Gaussian kernel and crush
// the boost down to 0.6, letting a routine Power pick win over a
// never-sampled S·E zone. The curve through a never zone is pure
// extrapolation from the three-exp fit; residual leakage from
// neighbors is unreliable evidence about what would happen at that T.
// Genuine in-zone limiters (adaptBoost > 1) still push higher than
// the 1.0 floor — see per-T loop for the implementation.
const CONTINUOUS_T_MIN = 15;     // s — shortest meaningful hold
const CONTINUOUS_T_MAX = 240;   // s — longest meaningful hold
const CONTINUOUS_T_STEP = 5;    // s — sweep granularity
// LOG-T kernel bandwidth (June 2026). The residual smoother now works in
// log-duration, so σ is dimensionless (≈ fractional spread): σ=0.35 means
// a rep influences durations within ~±35% of its own T at the ~0.6 level.
// This replaces the old linear σ=30s, which was 2.5× wider than the whole
// 12s-wide max-strength zone (so Power reps swamped the max-strength
// signal) yet needlessly narrow out at 200s. Scaling the neighborhood
// with duration is the natural geometry for an exponential-decay curve.
const CONTINUOUS_BANDWIDTH_LOG = 0.35;

// Overload nudge as a function of target T — full at the short/strength
// end, fading to 0 by OVERLOAD_ZERO_T (long near-asymptote holds overload
// via duration, not load). Returns the multiplicative load factor.
export function overloadFactor(T) {
  if (!(T > 0)) return 1;
  let frac;
  if (T <= OVERLOAD_FULL_T) frac = 1;
  else if (T >= OVERLOAD_ZERO_T) frac = 0;
  else frac = (OVERLOAD_ZERO_T - T) / (OVERLOAD_ZERO_T - OVERLOAD_FULL_T);
  return 1 + OVERLOAD_STEP_FRAC * frac;
}

// Climbing-focus zone biases. Multipliers in the engine's score
// formula that nudge the recommendation toward the kind of climbing
// the user is training for. Calibrated as a "tip-the-balance" lever:
//   1.20× boosts a favored zone (wins close calls)
//   0.90× de-emphasizes a zone (loses close calls)
//   1.0× is neutral (most zones)
// Strong signals (curve coverage debt, big residual gap, recent
// climbing fatigue) still dominate — focus only shifts ties.
//
// "balanced" (default) returns 1.0 for every zone, so the engine
// runs unchanged when no focus is set.
export const FOCUS_MULTIPLIERS = {
  balanced: {},  // all zones default to 1.0
  bouldering: {
    max_strength: 1.20, power: 1.20,
    strength_endurance: 0.90, endurance: 0.90,
  },
  power_endurance: {
    power: 1.10, power_strength: 1.20, strength: 1.20,
    max_strength: 0.90, endurance: 0.90,
  },
  endurance: {
    strength: 1.10, strength_endurance: 1.20, endurance: 1.20,
    max_strength: 0.90, power: 0.90,
  },
};
export function focusBoost(zone, focus) {
  if (!focus || focus === "balanced") return 1.0;
  const m = FOCUS_MULTIPLIERS[focus];
  return m?.[zone] ?? 1.0;
}

// ── Fresh short-duration test constants + helper ──────────────
// "Short end" = durations at/under this — the max-strength/power
// territory where the three-exp fit extrapolates unless it has real
// failure anchors.
export const FRESH_TEST_SHORT_T_MAX = 10;   // seconds
// Days without a short-T failure before the engine starts advising a
// fresh max test. Half the peak-cap lookback (90d) so the advisory
// fires while the cap still has a valid peak to protect with.
export const FRESH_TEST_STALE_DAYS = 45;

// ── Cold-start boundary seeding (July 2026) ───────────────────
// A sparse grip should identify the curve before optimizing training:
//   1. three brief maximal pulls measure the upper end;
//   2. four deliberately conservative long holds anchor the lower end;
//   3. the normal coverage engine fills the middle.
//
// Both boundary sessions use the normal short-rest workout protocol.
// The best valid short effort supplies the upper anchor; only the fresh
// opening long hold supplies the lower anchor. Every later rep remains
// useful recovery data without being mistaken for fresh curve capacity.
// A too-light long probe is still useful: its eventual failure time
// becomes real endurance data, after which the ordinary prescription
// model can work backward through the middle.
//
// Cold start uses the same 5-rep / 3-duration gate as the per-grip
// baseline. Established grips therefore bypass this state machine.
export const COLD_START_MIN_REPS = 5;
export const COLD_START_MIN_DURATIONS = 3;
export const COLD_START_SHORT_ANCHOR_MAX_T = 10;
export const COLD_START_LONG_ANCHOR_MIN_T = 140;
export const COLD_START_SHORT_TARGET_T = MAX_TEST_TARGET_S;
export const COLD_START_LONG_TARGET_T = 220;
export const COLD_START_BOUNDARY_REPS = 4;
export const COLD_START_BOUNDARY_REST_S = 20;
export const COLD_START_LONG_INITIAL_MIN_FRACTION = 0.20;
export const COLD_START_LONG_RETRY_MARGIN = 0.90;

// Once both boundary anchors exist but the baseline is still sparse,
// this smooth score bump fills the middle before normal coaching takes
// over. It is not used to choose the first two boundary probes.
export function coldStartSeedWeight(T) {
  if (!(T > 0)) return 1;
  const x = Math.log(T / 45);
  return 1 + 0.3 * Math.exp(-(x * x) / (2 * 0.5 * 0.5));
}

// Strongest valid sustained-force observation from a short max-intent
// sequence. The upper probe is deliberately best-of-three: rep 1 can be
// technically tentative, while later declines are recovery observations,
// not evidence that the demonstrated ceiling was lower.
function coldStartUpperAnchorRep(gripReps, hand) {
  const candidates = (gripReps || []).filter(rep => isCapacityEvidenceRep(rep) &&
    rep?.hand === hand
    && Number(rep.target_duration) > 0
    && Number(rep.target_duration) <= COLD_START_SHORT_ANCHOR_MAX_T
    && rep.actual_time_s > 0
    && rep.actual_time_s <= COLD_START_SHORT_ANCHOR_MAX_T
    && effectiveLoad(rep) > 0
    && !isSeedArtifactRep(rep)
  );
  if (candidates.length === 0) return null;
  return candidates.reduce((best, rep) =>
    effectiveLoad(rep) > effectiveLoad(best) ? rep : best
  );
}

// Conservative lower-bound probe derived from the strongest valid short
// observation. The population tail exponent supplies shape only; amplitude
// remains specific to this hand/grip. A 20% floor prevents very short anchors
// from producing an impractically tiny load. Returns null until the requested
// hand has a valid short max-intent rep.
export function coldStartLongProbeLoad(gripReps, hand, targetT = COLD_START_LONG_TARGET_T) {
  const reps = firstTrainingSessionRows(gripReps || []);
  const anchorRep = coldStartUpperAnchorRep(reps, hand);
  if (!(targetT > 0)) return null;
  const peak = reps.filter(r => r.hand === hand && isValidPeakMeasurement(r))
    .reduce((best, r) => !best || r.peak_force_kg > best.peak_force_kg ? r : best, null);
  if (!anchorRep && !peak) return null;
  const anchorT = anchorRep ? Math.max(1, Number(anchorRep.actual_time_s)) : null;
  const anchorF = anchorRep ? effectiveLoad(anchorRep) : Number(peak.peak_force_kg);
  // A peak supports a conservative starting load, never a fabricated (3s, F)
  // capacity point. Real lower-probe misses still revise this estimate below.
  const fraction = anchorRep ? Math.max(COLD_START_LONG_INITIAL_MIN_FRACTION,
    Math.min(1, Math.pow(targetT / anchorT, -TAIL_B_PRIOR))) : COLD_START_LONG_INITIAL_MIN_FRACTION;
  let value = anchorF * fraction;
  let anchor = anchorRep ? { T: anchorT, F: anchorF, date: anchorRep.date } : null;

  // A previous lower-bound attempt that still failed before the long
  // anchor threshold is useful evidence that the first probe was not
  // conservative enough. Project that attempt to target duration with
  // the same population tail and a small retry margin, then take the
  // lower of the two candidates. This prevents repeating an identical
  // too-heavy "probe" indefinitely.
  const shortLongAttempts = reps
    .filter(rep => isCapacityEvidenceRep(rep) &&
      rep?.hand === hand
      && isOpenerRep(rep)
      && rep.target_duration >= COLD_START_LONG_ANCHOR_MIN_T
      && rep.actual_time_s > COLD_START_SHORT_ANCHOR_MAX_T
      && rep.actual_time_s < COLD_START_LONG_ANCHOR_MIN_T
      && effectiveLoad(rep) > 0
    )
    .sort((a, b) => compareSessionOrder(b, a));
  const lastAttempt = shortLongAttempts[0];
  if (lastAttempt) {
    const retryFraction = Math.pow(
      targetT / Math.max(1, Number(lastAttempt.actual_time_s)),
      -TAIL_B_PRIOR
    );
    const retryValue =
      effectiveLoad(lastAttempt) * retryFraction * COLD_START_LONG_RETRY_MARGIN;
    if (retryValue > 0 && retryValue < value) {
      value = retryValue;
      anchor = {
        T: Number(lastAttempt.actual_time_s),
        F: effectiveLoad(lastAttempt),
        date: lastAttempt.date,
      };
    }
  }
  return {
    value: Math.round(value * 10) / 10,
    fraction: value / anchorF,
    anchor,
  };
}

// Days since this grip's last fresh (rep-1) rep at target ≤
// FRESH_TEST_SHORT_T_MAX, from already-grip-filtered history. Under
// the train-to-failure model every completed rep IS a failure point —
// actual_time_s is where the hold ended — so a fresh short-T rep
// anchors the curve's top end regardless of the `failed` flag.
//
// July 2026: this used to gate on `failed === true`, but that flag
// was retired for fit gating in the May 2026 migration — the runner
// stamps derivedFailed = failed || isShortfall(...) and the live path
// always passes failed: false, so a genuine 5s max effort where the
// user OUTLASTS the target records failed: false. Keying on the flag
// made "do a fresh max test" nag indefinitely right after the user
// did exactly that. Rep-1 only (rep_num null = legacy/manual, treated
// as fresh — same convention as freshFitReps): fatigued within-set
// reps don't re-anchor the fresh top end.
// Returns { staleDays, lastDate, recommended }:
//   staleDays   — days since last fresh short-T rep (null = never)
//   recommended — true when never tested short, or staleDays exceeds
//                 FRESH_TEST_STALE_DAYS
export function shortEndFailureStaleness(gripHistory, todayStr) {
  let lastDate = null;
  for (const r of gripHistory || []) {
    if (!r) continue;
    if (!(r.rep_num == null || r.rep_num === 1)) continue;
    if (!(Number(r.target_duration) <= FRESH_TEST_SHORT_T_MAX)) continue;
    if (!(Number(r.actual_time_s) > 0)) continue;
    if (!r.date) continue;
    if (lastDate == null || r.date > lastDate) lastDate = r.date;
  }
  if (lastDate == null) return { staleDays: null, lastDate: null, recommended: true };
  const days = Math.round(
    (new Date(`${todayStr}T00:00:00`).getTime() - new Date(`${lastDate}T00:00:00`).getTime()) / 86400000
  );
  return { staleDays: days, lastDate, recommended: days > FRESH_TEST_STALE_DAYS };
}

export function coachingRecommendationContinuous(history, grip, opts = {}) {
  const {
    freshMap = null,
    threeExpPriors = null,
    today = new Date(),
    tMin = CONTINUOUS_T_MIN,
    tMax = CONTINUOUS_T_MAX,
    tStep = CONTINUOUS_T_STEP,
    bandwidthLog = CONTINUOUS_BANDWIDTH_LOG,
    climbingFocus = "balanced",
    // Recovery-cost efficiency weight (see RECOVERY_COST_WEIGHT). Override
    // to 0 to disable the fatigue-cost denominator.
    recoveryCostWeight = RECOVERY_COST_WEIGHT,
    // Apply the overload nudge to the returned load (see overloadFactor).
    // Override to false for callers that want the bare curve value.
    overload = true,
    // Confidence-gate strength (effective nearby reps). Defaults to the
    // module constant; overridable so the K-sweep harness can tune it
    // against real history without editing the constant.
    confidenceK = CONFIDENCE_K,
    // Offline audit only (see recommendationAudit.js): neutralize one score
    // term — residual, staleness, recency, cost or hand — to learn whether
    // it decided a pick. The default leaves every term in place.
    ablate = {},
  } = opts;
  // perceivedFatigue + personalGains opts intentionally not consumed
  // here — see the per-T loop below for the rationale. The recommendation
  // is a pure-math curve question; how tired the user feels today is a
  // separate display/runner overlay (SessionPlanCard tiles, useSessionRunner).

  if (!grip || !history || history.length === 0) return null;

  // ── Fresh short-duration test advice ─────────────────────────
  // The short end (≤ FRESH_TEST_SHORT_T_MAX s) is where the fit's
  // anchors are rarest — the June 2026 review found months of history
  // with no short-T anchor under 7s, leaving F(5s) pure extrapolation
  // (bounded only by the peak cap). Track days since the last FRESH
  // short-T rep for this grip (every train-to-failure rep is a
  // failure point; see shortEndFailureStaleness) and surface a "do a
  // fresh max test" advisory when it's stale — Setup's Why line tells the
  // user to schedule it BEFORE climbing, since every anchor logged
  // after bouldering reads systematically low.
  // (Computed against gripHistory below; attached to the returned
  // rec as `freshTest`.)

  // PER-GRIP staleness: a Crusher endurance session shouldn't reduce
  // Micro endurance's staleness boost — they're independent F-D curves.
  // The Setup tab's Curve Coverage card uses the all-grips view of
  // getZoneStaleness for its zone-balance framing; here we want the
  // grip-scoped view so the engine recommends what THIS grip needs.
  const asOf = today instanceof Date ? ymdLocal(today) : (today || ymdLocal());
  history = history.filter(r => r?.date && r.date <= asOf);
  const eligibleHistory = firstTrainingSessionRows(history);
  const gripHistory = eligibleHistory.filter(r => isCapacityEvidenceRep(r) && r?.grip === grip);
  if (gripHistory.length === 0) {
    const todayDate = today instanceof Date ? ymdLocal(today) : (today || ymdLocal());
    const manual = history.filter(r => isNominalPrescriptionRep(r) && r.grip === grip && r.date <= todayDate)
      .sort(compareSessionOrder).at(-1);
    if (!manual) return null;
    const recordedT = Number(manual.target_duration) || Number(manual.actual_time_s);
    const T = recordedT < MAX_STRENGTH_MAX ? MAX_TEST_TARGET_S : recordedT;
    const loadByHand = {};
    for (const hand of ['L','R']) {
      const p = nominalPrescription(history.filter(r => r.date <= todayDate), hand, grip, T);
      if (p) loadByHand[hand] = p.value;
    }
    return {T, peakTest: T < MAX_STRENGTH_MAX, hand:manual.hand, zone:zoneOf(T), loadKg:loadByHand[manual.hand], loadByHand,
      source:'manual-load-estimate', evidenceLabel:'Estimated from your recorded manual load',
      confidence:0.25, effN:0, overloadFactor:1, coldStart:false};
  }
  const stalenessMap = getZoneStaleness(gripHistory, today);

  // Cold start uses the exact fresh, de-duplicated fit basis. Later
  // within-session reps must not graduate a grip from data collection.
  const freshGripReps = freshFitReps(gripHistory)
    .filter(rep => rep.actual_time_s > 0 && effectiveLoad(rep) > 0);
  const distinctDurations = new Set(
    freshGripReps
      .filter(r => r.target_duration > 0)
      .map(r => r.target_duration)
  );
  const coldStart =
    freshGripReps.length < COLD_START_MIN_REPS
    || distinctDurations.size < COLD_START_MIN_DURATIONS;
  const fmap = freshMap || buildFreshLoadMap(history);
  const prior = (threeExpPriors && threeExpPriors.get) ? threeExpPriors.get(grip) : null;
  const hasPrior = prior && (prior[0] + prior[1] + prior[2]) > 0;
  const twoSig2Log = 2 * bandwidthLog * bandwidthLog;

  // Calendar recency remains a scheduling heuristic. Within-set recovery
  // fits do not establish how many days the athlete needs between sessions.
  const todayStr = today instanceof Date ? ymdLocal(today) : (today || ymdLocal());
  const recencyAt = buildContinuousRecency(history, grip, { sigmaLog: bandwidthLog, today: todayStr });

  // Per-hand: fit curve, pre-compute DE-BIASED (leave-one-out) residual
  // ratios, sweep T. Also record a mid-curve strength per hand so the
  // argmax can favor the weaker hand (more pooled-AUC gain per session).
  const handFits = {};   // hand -> { amps, ratios, strength }
  for (const hand of ["L", "R"]) {
    const handPts = freshFitReps(history || []).filter(r =>
      r.hand === hand && r.grip === grip
      && r.actual_time_s > 0 && effectiveLoad(r) > 0
    );
    if (handPts.length < 1) continue;

    const fitPts = handPts.map(r => ({ T: r.actual_time_s, F: freshLoadFor(r, fmap) }));
    // LOO ratios are computed against the curve fit with each point left
    // out, so the residual isn't shrunk by the curve chasing its own data.
    let amps, looRatios;
    if (hasPrior) {
      const lambda = THREE_EXP_LAMBDA_DEFAULT / Math.max(fitPts.length, 1);
      ({ amps, ratios: looRatios } = fitThreeExpAmpsLOO(fitPts, { prior, lambda }));
    } else if (fitPts.length >= 1) {
      ({ amps, ratios: looRatios } = fitThreeExpAmpsLOO(fitPts));
    } else {
      continue;  // no usable opening measurements
    }
    if (!amps || (amps[0] + amps[1] + amps[2]) <= 0) continue;

    const ratios = fitPts.map((p, i) => ({ T: p.T, ratio: looRatios[i] ?? 1.0 }));
    // Mid-curve strength (force at 30s) — the asymmetry reference, same
    // duration computeHandAsymmetry uses.
    const strength = predForceThreeExp(amps, 30);
    handFits[hand] = { amps, ratios, strength, evidence: handPts };
  }

  if (Object.keys(handFits).length === 0) return null;

  // Boundary-anchor state is hand-aware. In Both mode, one hand's
  // short/long point must not silently stand in for the other.
  const fitHands = Object.keys(handFits);
  const upperEvidence = eligibleHistory.filter(r => r?.grip === grip && r.date <= (today instanceof Date ? ymdLocal(today) : today));
  // A Peak Test needs a force gauge. A hand trained on this grip only with
  // typed-in or planned loads skips that stage (2026-12-10).
  const hasUpperAnchor = hand => coldStartUpperAnchorRep(gripHistory, hand) != null
    || upperEvidence.some(r => r.hand === hand && isValidPeakMeasurement(r))
    || !upperEvidence.some(r => r.hand === hand && isMeasuredLoadRep(r));
  const hasLowerAnchor = hand => freshGripReps.some(rep =>
    rep.hand === hand && rep.actual_time_s >= COLD_START_LONG_ANCHOR_MIN_T
  );
  const missingUpperHand = fitHands.find(hand => !hasUpperAnchor(hand));
  const missingLowerHand = fitHands.find(hand => !hasLowerAnchor(hand));
  const coldStartStage = !coldStart
    ? null
    : missingUpperHand
      ? "upper"
      : missingLowerHand
        ? "lower"
        : "middle";

  // Weaker-hand boost factor per hand (1.0 unless both hands fit and the
  // hand is the weaker one). asym = (strong − weak)/strong at 30s.
  const handBoost = { L: 1.0, R: 1.0 };
  if (handFits.L && handFits.R && handFits.L.strength > 0 && handFits.R.strength > 0) {
    const sL = handFits.L.strength, sR = handFits.R.strength;
    const strong = Math.max(sL, sR), weak = Math.min(sL, sR);
    const asym = strong > 0 ? (strong - weak) / strong : 0;
    const weaker = sL < sR ? "L" : "R";
    handBoost[weaker] = 1 + WEAKER_HAND_BOOST_MAX * Math.max(0, Math.min(1, asym));
  }

  // Recovery-cost normalizer (mean tau) for the efficiency denominator.
  const meanTau = _meanRecoveryTau();

  // Sweep T per hand, find argmax score across (hand, T). The best T for
  // each (domain, hand) is kept as a reported alternative; it never
  // changes the pick.
  let best = null;
  const bestByZoneHand = new Map();
  for (const [hand, { ratios, evidence }] of Object.entries(handFits)) {
    for (let T = tMin; T <= tMax; T += tStep) {
      // LOG-T Gaussian-smoothed local residual ratio at T. Distance is
      // measured in log-duration so the neighborhood scales with T — a
      // rep at 30s influences 20–45s strongly but barely touches 5s or
      // 120s, instead of the old fixed 30s window that let Power reps
      // swamp the 12s-wide max-strength zone.
      let weightSum = 0;
      let ratioSum = 0;
      for (const p of ratios) {
        if (!(p.T > 0)) continue;
        const dl = Math.log(p.T) - Math.log(T);
        const w = Math.exp(-(dl * dl) / twoSig2Log);
        weightSum += w;
        ratioSum += w * p.ratio;
      }
      // No nearby data → localRatio defaults to 1.0 (neutral signal,
      // staleness drives the score in those regions).
      const localRatio = weightSum > 1e-6 ? ratioSum / weightSum : 1.0;

      // Curve fitting and residual averaging retain eligible opening reps.
      // Certainty depends on nearby evidence repeated across sessions.
      const effN = effectiveSessionCount(evidence, T, todayStr, bandwidthLog);
      const confidence = effN / (effN + confidenceK);

      // SYMMETRIC adaptation room: positive when below curve (limiter,
      // adaptation headroom), negative when above curve (already strong,
      // less room to grow). The earlier residualBoost only rewarded
      // limiters; under Reading B (train where AUC will most improve),
      // we ALSO actively skip strength zones since training there
      // contributes less marginal AUC than training a limiter. The room
      // is confidence-gated so this only fires on trustworthy data.
      const room = 1 - localRatio;
      let adaptBoost = Math.max(0.2, Math.min(3.0, 1 + room * 3 * confidence));

      const zoneKey = zoneOf(T);
      if (T < MAX_STRENGTH_MAX) continue;
      const zoneStatus = stalenessMap[zoneKey]?.status ?? "ok";
      // Never-sampled zones: floor adaptBoost at 1.0 so the staleness
      // 3.0× exploration boost can actually win the recommendation. The
      // curve through a never-sampled zone is pure extrapolation from
      // the three-exp fit; above-curve residuals leaking in from
      // neighboring zones via the Gaussian kernel are unreliable
      // evidence about what would happen at this T. Without this floor
      // a Crusher S·E zone (T=160s) with no direct samples can have
      // adaptBoost crushed to 0.2 by above-curve residuals from
      // neighboring Strength reps (95-121s) — net score 0.2 × 3.0 = 0.6
      // loses to a routine Power pick at 0.98. The floor preserves the
      // "anchor unexplored zones" intent of the 3.0× boost while still
      // letting genuine in-zone limiters (adaptBoost > 1) push higher.
      //
      // STALE zones share the SAME floor (July 2026). Their residual is
      // real but built on data past the detraining window (30-50+ days
      // old); an above-curve reading that stale is weak evidence the zone
      // still needs no work, and without a floor it crushes adaptBoost to
      // ~0.4 (or the 0.2 clamp), zeroing the freshness signal — the Curve
      // Coverage review found three stale Crusher zones all out-scored by
      // a fresh Power pick because 0.4 x 2.0 < 1.15. Flooring at neutral
      // lets the (now escalating) staleness boost actually surface the
      // zone, without inventing a limiter the stale data can't support.
      // Only the FLOOR is shared — the refT snap below stays never-only,
      // since stale zones have real in-zone data (their argmax T is real).
      if (zoneStatus === "never" || zoneStatus === "stale") {
        adaptBoost = Math.max(adaptBoost, 1.0);
      }
      if (ablate.residual) adaptBoost = 1;
      const stale = ablate.staleness ? 1 : stalenessBoost(zoneKey, stalenessMap);
      // Recency: just-trained durations get crushed (~0 immediately after
      // training, recovering to 1.0 over the local recovery tau). Now
      // Duration-local influence (buildContinuousRecency)
      // — using fixed calendar-recency constants.
      const recency = ablate.recency ? 1 : recencyAt(T);
      // NOTE on fatigue: recent-climbing and in-the-moment readiness are
      // INTENTIONALLY NOT factored into the recommendation pick. The
      // recommendation answers "what stimulus does the curve want next"
      // — a pure-math question over staleness, recency, and the
      // confidence-gated F-D residual. Day-to-day readiness is carried
      // by the cooked slider (which learns a per-grip β and scales the
      // prescribed LOAD in the runner / freshMap), not by which ZONE is
      // picked. The old externalLoadModifier (climbing RPE × hours-ago)
      // was removed May 2026: finger training always follows climbing,
      // so climbing fatigue is a near-constant baseline already baked
      // into the numbers rather than a deviation to correct for, and
      // train-to-failure self-corrects regardless — see project notes.
      //
      // Climbing-focus multiplier — biases the engine toward zones
      // that match the user's training goal. 1.0 when focus is
      // "balanced" or unset (no behavior change for default users).
      const focus = focusBoost(zoneKey, climbingFocus);

      // RECOVERY-COST efficiency term. The goal is curve lift per CALENDAR
      // day, not per session — so a cheap-to-recover zone is worth more
      // per unit of expected lift. Crucially, the cost modulates ONLY the
      // LIFT (the part of adaptBoost above the neutral 1.0), NOT the whole
      // score: a zone you're already on-curve at (adaptBoost ≈ 1, no lift)
      // gets no cost bonus, so a cheap on-curve zone can't poach the pick
      // from a genuine limiter. costMult = (meanTau/zoneTau)^w (>1 cheap,
      // <1 expensive, 1 at the mean); this is a fixed policy assumption,
      // gated to SAMPLED zones — never-sampled exploration
      // is a coverage objective decided by staleness/refT, independent of
      // recovery cost (you need the measurement regardless). w=0 disables.
      const zoneTau = calendarRecencyDays(T);
      const costMult = (recoveryCostWeight > 0 && zoneStatus !== "never" && !ablate.cost)
        ? Math.pow(meanTau / zoneTau, recoveryCostWeight)
        : 1;
      // Cost-adjusted adaptBoost: neutral (1.0) is the fixed point, only
      // the lift/penalty deviation is scaled by relative recovery cost.
      const costFactor = costMult;   // surfaced on the pick for the Why line
      const adaptBoostCosted = 1 + (adaptBoost - 1) * costMult;

      // WEAKER-HAND boost: favor the lagging hand (more pooled-AUC gain).
      const hBoost = ablate.hand ? 1 : handBoost[hand] ?? 1.0;

      // Cold-start seeding bias — neutral (1.0) once the grip has
      // enough distinct durations logged. See coldStartSeedWeight.
      const seedW = coldStart ? coldStartSeedWeight(T) : 1;

      const score = adaptBoostCosted * stale * recency * focus * hBoost * seedW;

      // Never-zone tiebreaker: snap to the zone's reference T. The
      // adaptBoost floor (above) flattens the score across every T
      // inside a never zone, so the bare argmax would pin the pick
      // to the zone's lower boundary by first-T tiebreaker (S·E at
      // T=140 instead of T=160, Endurance at T=180 instead of T=220).
      // Bias the comparison toward ZONE_REF_T with a penalty far
      // smaller than any real adaptBoost gradient — sampled-zone
      // picks and meaningful signals still dominate, but within a
      // never zone the canonical refT wins. Keeps the engine's
      // never-zone pick consistent with the refTimes the rest of
      // the app already surfaces (SessionPlanCard, TARGET_OPTIONS).
      let effectiveScore = score;
      if (zoneStatus === "never") {
        const refT = ZONE_REF_T[zoneKey];
        if (refT) effectiveScore -= Math.abs(T - refT) * 1e-6;
      }

      const candidateKey = `${zoneKey}|${hand}`;
      if (!(bestByZoneHand.get(candidateKey)?.sortKey >= effectiveScore)) {
        bestByZoneHand.set(candidateKey, { sortKey: effectiveScore, candidate: {
          zone: zoneKey, T, hand, score, adaptBoost, stalenessBoost: stale, recency,
          costFactor, handBoost: hBoost, focus, staleStatus: zoneStatus, localRatio, confidence,
        } });
      }

      if (!best || effectiveScore > best._effectiveScore) {
        best = {
          T,
          hand,
          // loadKg is filled in below via prescription() so it carries
          // the amplitude anchor (most recent rep 1 scale-by-residual)
          // — same shape the F-D chart shows but lifted to where the
          // user actually is right now. Matters when the curve fit is
          // running behind a strong recent session.
          loadKg: null,
          score,
          adaptBoost,
          // residualBoost retained as alias for backward-compat with
          // any UI string template still reading the old field name.
          residualBoost: adaptBoost,
          room,
          localRatio,
          stalenessBoost: stale,
          recency,
          // Confidence in the residual signal at this T: effN is the
          // effective nearby session count (age/quality weighted), confidence
          // = effN/(effN+K) in [0,1). Low confidence means the pick was
          // driven by staleness/exploration rather than a trusted
          // residual — the UI uses this to label the pick "estimated /
          // collect a clean rep here" instead of a confident limiter.
          effN,
          confidenceBasis: "independent_sessions",
          confidence,
          focus,           // climbing-focus multiplier at this zone
          climbingFocus,   // the focus key (for "Why" line surfacing)
          costFactor,      // recovery-cost efficiency multiplier
          handBoost: hBoost, // weaker-hand bias at this hand
          staleStatus: zoneStatus,
          zone: zoneKey,
          // Internal: argmax comparator value. Underscore-prefixed
          // so consumers don't depend on it; stripped before return.
          _effectiveScore: effectiveScore,
        };
      }
    }
  }

  if (!best) return null;
  delete best._effectiveScore;
  // The best candidate for every domain and hand, best first, reported
  // alongside the pick (the decision log keeps each domain's best).
  best.candidates = [...bestByZoneHand.values()]
    .sort((a, b) => b.sortKey - a.sortKey)
    .map(entry => entry.candidate);

  // Sparse-grip boundary probes override only the selected target. The
  // scoring engine remains intact underneath and resumes automatically
  // for the middle-fill stage and for every established grip.
  if (coldStartStage === "upper") {
    best.T = COLD_START_SHORT_TARGET_T;
    best.hand = missingUpperHand;
    best.zone = zoneOf(best.T);
    best.staleStatus = stalenessMap[best.zone]?.status ?? "never";
    best.coverageSnap = false;
    best.boundaryProbe = true;
    best.peakTest = true;
  } else if (coldStartStage === "lower") {
    best.T = COLD_START_LONG_TARGET_T;
    best.hand = missingLowerHand;
    best.zone = zoneOf(best.T);
    best.staleStatus = stalenessMap[best.zone]?.status ?? "never";
    best.coverageSnap = false;
    best.boundaryProbe = true;
  }
  best.coldStartStage = coldStartStage;

  // Coverage-driven picks → target the zone's REFERENCE time, not the
  // residual-argmax T. When a zone wins because it's stale/never (a
  // coverage pick, not a confident in-zone limiter), the within-zone
  // argmax often lands near the zone's UPPER boundary — e.g. T≈45s in
  // Power's [12,50) window, where a slight overshoot changes the observed
  // physiology and makes sessions harder to compare. Snap to the zone
  // reference time (Power → 30s): mid-window with overshoot margin, and
  // because the curve is higher at the shorter hold it naturally prescribes
  // a HEAVIER load for a SHORTER target.
  // Boundary probes carry an exact measurement duration (3s upper,
  // 220s lower). The generic zone-reference snap must not rewrite that
  // protocol merely because the new grip's zone is necessarily "never."
  if (
    !best.boundaryProbe
    && (best.staleStatus === "stale" || best.staleStatus === "never")
  ) {
    const refT = ZONE_REF_T[best.zone];
    if (refT > 0 && Math.abs(best.T - refT) > 1e-6) {
      best.T = Math.max(tMin, Math.min(tMax, refT));
      best.coverageSnap = true;   // surfaced in the SessionPlan "Why" line
    }
  }

  // Anchored loads via the unified prescription() — both the headline
  // loadKg (for best.hand) and the per-hand display ("L 38 / R 37").
  // This is the curve_shape × amplitude_anchor product, so a recent
  // overshoot at any T immediately bumps the prescription at every T.
  const presOpts = { freshMap: fmap, threeExpPriors };
  // OVERLOAD: the prescription reproduces current capacity; a small
  // progression nudge on the short/strength end makes the dose a true
  // overload so failure lands a hair beyond where you are now — the
  // deliberate "raise the curve" step. Duration-weighted (full ≤20s,
  // 0 by ≥120s); long near-asymptote holds overload via duration (the
  // already-chosen longer T), not added load. Surfaced for the Why line.
  const oFactor = overload ? overloadFactor(best.T) : 1;
  best.overloadFactor = oFactor;

  // After overload, never exceed the larger valid instantaneous peak or
  // demonstrated two-second force. The base prescription separately applies
  // the 0.95 instantaneous allowance, without discounting two-second records.
  const capPeak = (hand, v) => {
    if (v == null) return v;
    const peak = bestAvailablePeakMeasurement(history, hand, grip)?.kg ?? null;
    return peak != null && v > peak ? peak : v;
  };

  const headPres = prescription(history, best.hand, grip, best.T, presOpts);
  const headProbe = coldStartStage === "lower"
    ? coldStartLongProbeLoad(upperEvidence, best.hand, best.T)
    : null;
  const headBase = headProbe?.value
    ?? (headPres ? headPres.value : predForceThreeExp(handFits[best.hand].amps, best.T));
  best.loadKg = capPeak(best.hand, headBase != null ? headBase * oFactor : headBase);
  best.loadBeforeOverload = headBase;
  best.scale = headProbe?.fraction ?? (headPres ? headPres.scale : 1.0);
  best.anchor = headProbe?.anchor ?? (headPres ? headPres.anchor : null);
  best.source = headProbe ? "cold-start-long-probe" : headPres?.source;
  best.peakCapped = !headProbe && (
    headPres?.peakCapped === true
    || (headBase != null && best.loadKg != null && best.loadKg < headBase * oFactor)
  );

  const loadByHand = {};
  for (const hand of Object.keys(handFits)) {
    const p = prescription(history, hand, grip, best.T, presOpts);
    const probe = coldStartStage === "lower"
      ? coldStartLongProbeLoad(upperEvidence, hand, best.T)
      : null;
    const base = probe?.value ?? p?.value;
    loadByHand[hand] = base > 0 ? capPeak(hand, base * oFactor) : null;
  }
  best.loadByHand = loadByHand;

  // Fresh short-T test advisory — see shortEndFailureStaleness above.
  // Suppressed during cold start: the advisory exists to RE-anchor an
  // established curve's top end, and on a brand-new grip it was
  // reinforcing exactly the premature 5s pick the seeding bias
  // corrects. The Why line can still remind the user to do short-T
  // picks fresh when one is genuinely chosen.
  const freshTest = shortEndFailureStaleness(gripHistory, todayStr);
  if (coldStart) freshTest.recommended = false;
  best.freshTest = freshTest;
  best.coldStart = coldStart;

  return best;
}
