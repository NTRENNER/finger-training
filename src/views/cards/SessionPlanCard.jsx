import { MAX_OPTIONAL_SETS } from '../../model/setRecommendation.js';
import { detectPlateaus } from '../../model/plateau.js';
import { betaEligibility } from '../../model/betaEligibility.js';
import { markUncertainDomainTimes, progressionLabel } from '../../model/domainTargetConsistency.js';
import { startingHandForDay } from '../../model/handOrder.js';
import { ladderLimitLabel, trainingPurpose } from "../../model/trainingPurpose.js";
// ─────────────────────────────────────────────────────────────
// SESSION PLAN CARD — single-box session picker for Setup
// ─────────────────────────────────────────────────────────────
// Replaces three previously-separate Setup surfaces:
//   * ContinuousPickCard ("Recommended Session" big-numbers card)
//   * PrescribedLoadCard's role on Setup (six zone tiles)
//   * SessionRPECard ("Session RPE — today")
//
// The unified flow (top → bottom):
//   1. Recommended button — the primary tile (TARGET / LOAD / L·R / Why).
//      It shows the density ladder's resolved next-workout plan when
//      available, otherwise the curve recommendation. Clickable: tapping
//      it clears any tile override and makes the recommendation the active
//      selection (highlighted bright). When the user has overridden via an
//      alternative tile, this button dims but still surfaces the curve pick.
//   2. Cookedness slider — "How cooked now?" (0–10, null until touched).
//      Saved with this session only; a load reduction applies only when
//      the athlete chooses it (see model/cookedScaling.js).
//   3. Override indicator + protocol controls — hangs/rest/time strip,
//      hangs and rest sliders. Defaults track the active selection's
//      T but stick once touched.
//   4. Five full-width zone tiles — alternatives. Tap any
//      to override the
//      recommendation; the recommended button above dims and the
//      tapped tile gets the bright highlight. Loads on every tile
//      reflect the RPE slider's per-zone scale-down.
//
// One TARGET/LOAD display total. Pre-merge there was a duplicate big-
// numbers panel below the slider — Recommended panel now serves both
// "what did the curve recommend" and "what's selected" since it's the
// primary tile. The bright highlight on whichever tile is active (the
// big Recommended button OR one of the small alternatives) is the
// single source of truth for the active selection.
//
// All three sections share state, so flipping the slider flows through
// the tiles and the details simultaneously, and clicking a tile drives
// what the workout runner gets via onApplyPlan({goal, targetTime, ...}).
//
import React, { useEffect, useMemo, useState } from "react";
import "./SessionPlanCard.css";
import { C } from "../../ui/theme.js";
import { Card } from "../../ui/components.jsx";
import { fmtW } from "../../ui/format.js";
import { ZONE_KEYS, TRAINING_ZONE_KEYS } from "../../model/zones.js";
import { prescription } from "../../model/prescription.js";
import {
  coachingRecommendationContinuous,
  COLD_START_BOUNDARY_REPS,
  COLD_START_BOUNDARY_REST_S,
  FRESH_TEST_SHORT_T_MAX,
} from "../../model/coaching.js";
import {
  MAX_TEST_ATTEMPTS,
  MAX_TEST_REST_S,
  MAX_TEST_TARGET_S,
} from "../../model/peakForce.js";
import { useLocalDay } from "../../hooks/useLocalDay.js";
import { decisiveWhy } from "../../model/coachNotes.js";
import { capacityMultiplier } from "../../model/cookedScaling.js";
import { suggestCookedFromClimbs } from "../../model/climbingFatigue.js";
import {
  computeDensityLadder, resolveDensityLadderLoads, overshootRaisedHands,
  LADDER_MAX_REPS, LADDER_MIN_REPS, LADDER_LOAD_STEP_FRAC,
  LADDER_RECALIBRATION_STEP_FRAC,
} from "../../model/densityLadder.js";
import { buildSessionDecision } from "../../model/decisionLog.js";
import { EMPHASIS_BLOCK_NAME, pilotLabel, pilotRecommendation, pilotStep, pilotUsesLadder } from "../../model/emphasisPilot.js";
import { PLAN_DEFAULTS } from "../../lib/sessionConfig.js";
import { makeMixedDomainPlan, recommendedMixedDomainZone, MIXED_DOMAIN_REST_S } from '../../model/mixedDomain.js';
import { mixedPlanReadiness } from '../../model/mixedLoadPrescription.js';
import { volumeExperimentStatus, volumeSessionPlan } from '../../model/volumeExperiment.js';
import { loadLS, saveLS, LS_EXPERIMENT_UNLOCKS_KEY } from '../../lib/storage.js';
import { Toggle } from '../../ui/Toggle.jsx';
import { MixedDomainPlan } from './MixedDomainPlan.jsx';
import { VolumeBetaEnrollment } from './VolumeBetaPlan.jsx';
import { DialogShell, ExperimentUnlockDialog } from './ExperimentUnlockDialog.jsx';

const NO_ACTIVITIES = [];
const DEFAULT_VOLUME_GRIPS = ['Micro', 'Crusher', 'Prime'];

// Display labels for the climbing-focus pill in the header. Kept here
// (vs imported from coaching.js) because coaching.js exports the
// multiplier table by key, not a human-readable label set.
const FOCUS_LABEL = {
  bouldering: "Bouldering",
  power_endurance: "Power Endurance",
  endurance: "Endurance",
};

// The weight the workout screen shows for a planned load: suggestWeight(v, 0)
// in useSessionRunner, i.e. 0.1 kg. Showing the same number here keeps the
// card and the workout identical in either unit.
const workoutKg = v => (v == null ? null : Math.round(v * 10) / 10);

// A missing hand stays unassigned all the way through Start.
function shownLoads(byHand) {
  if (!byHand) return null;
  const out = {};
  for (const h of ["L", "R"]) {
    const v = Number(byHand[h]);
    if (Number.isFinite(v) && v > 0) out[h] = v;
  }
  return Object.keys(out).length ? out : null;
}

export function SessionPlanCard(props) {
  const { history, grip, freshMap, threeExpPriors, climbingFocus = "balanced", pilotEnrollment } = props;
  const readinessDate = useLocalDay();
  // ── Recommendation from the continuous engine ──────────────
  // A rating changes the optional preview multiplier only. Keep it out of
  // the fitted recommendation, ladder, and decision record.
  // overload: false. The engine's +2.5% short-end nudge never reached a
  // workout: Start recomputed the bare curve until Dec 2026, so the card
  // showed up to 2.5% more than was run, and more than the same zone's tile.
  // Start now runs the card's loads, so the card shows the curve load that
  // has always been trained. Turning the nudge on would be a prescription
  // change (docs/model-roadmap.md), not a display fix.
  const engineRec = useMemo(
    () => grip
      ? coachingRecommendationContinuous(history, grip, {
          freshMap, threeExpPriors, today: readinessDate,
          climbingFocus,
          overload: false,
        })
      : null,
    [history, grip, freshMap, threeExpPriors, readinessDate, climbingFocus]
  );
  // Emphasis-block pilot (model/emphasisPilot.js): an enrolled athlete is
  // shown each grip's next pilot step instead. The decision log still
  // records the engine's own pick as the recommendation.
  const pilot = useMemo(
    () => grip ? pilotStep(pilotEnrollment, history, grip, readinessDate) : null,
    [pilotEnrollment, history, grip, readinessDate]
  );
  const rec = useMemo(
    () => pilotRecommendation(pilot, engineRec, { history, grip, freshMap, threeExpPriors }),
    [pilot, engineRec, history, grip, freshMap, threeExpPriors]
  );

  // A post-render reset lets the previous grip's override and sets escape
  // through the plan effect first. A history edit can also remove a plan
  // or make the previous choice unavailable during a boundary probe.
  const mode = rec ? rec.coldStartStage ?? "ordinary" : "empty";
  return <CurrentPlan key={JSON.stringify([grip, props.hand, readinessDate, mode])}
    {...props} readinessDate={readinessDate} rec={rec} engineRec={engineRec} />;
}

function CurrentPlan({
  history, grip, freshMap, threeExpPriors, activities = NO_ACTIVITIES, readinessDate,
  GOAL_CONFIG, unit, hand = "Both",
  // Setup supplies the shared heading and device picker, including empty states.
  plannerHeader = null,
  plannerFooter = null,
  // onApplyPlan flows the active session config (zone, T, reps, rest)
  // back up so the workout runner uses it. Auto-fires whenever any of
  // those change.
  onApplyPlan,
  // "How cooked now?" slider state (0 = fresh → 10 = wrecked). Owned
  // by SetupView; flows through to useSessionRunner, which saves it with
  // this session. Optional: null means "not stated" and no automatic load
  // reduction is applied.
  cooked,
  onCookedChange,
  adjustLoadForFatigue = false,
  onAdjustLoadChange,
  // Cloud-synced climbing-focus bias ("balanced" | "bouldering" |
  // "power_endurance" | "endurance"). Threaded to the engine to
  // apply per-zone multipliers that nudge close calls toward the
  // user's training goal.
  climbingFocus = "balanced",
  // Optional callback wired to the focus pill in the header — tapping
  // it jumps to Settings so the user can change focus in one tap when
  // priorities shift (climbing trip, recovery week). Pill only renders
  // when climbingFocus is non-default ("balanced" stays hidden).
  onNavigateToSettings,
  volumeExperiment = null,
  onStartVolumeExperiment,
  volumeReady = true,
  availableGrips = DEFAULT_VOLUME_GRIPS,
  rec, engineRec,
}) {
  const loadMultiplier = adjustLoadForFatigue ? capacityMultiplier(cooked) : 1;
  const recommendedZone = rec?.zone;

  // ── Climb-derived cookedness suggestion ──────────────────────
  // Derived from today's (+ decayed yesterday's) logged climbs — see
  // suggestCookedFromClimbs. It is OFFERED next to the slider with a
  // one-tap apply, and never written on the user's behalf.
  //
  // Until September 2026 this pre-filled the slider on mount, and that
  // fill was saved to reps.session_cooked exactly as though the athlete
  // had reported it. Two things were wrong with that. The narrow one:
  // the suggestion was badly calibrated — it saturated at 10 on 72% of
  // climbing days and, because it counted logged ROWS, scored a
  // projecting session (eight burns, one row) BELOW a lap day. The
  // broad one survives any recalibration: a number the app inferred is
  // not a self-report, and storing it as one destroys the only field
  // that could ever tell us what the athlete actually felt. The slider
  // now starts where the user left it and stays there until touched.
  const cookedSuggestion = useMemo(
    () => suggestCookedFromClimbs(activities, readinessDate),
    [activities, readinessDate]
  );

  // ── Active zone — defaults to recommended, user can override via tiles ──
  // Stored as the zone key (e.g. "power") or null = "follow recommendation"
  const [overrideZone, setOverrideZone] = useState(null);
  const [selectedSets, setSelectedSets] = useState(1);
  const [setsTouched, setSetsTouched] = useState(false);
  const [mixedRequested, setMixedRequested] = useState(false);
  const [mixedOpening, setMixedOpening] = useState(null);
  const [unlockFeatures, setUnlockFeatures] = useState([]);
  const [volumeSetupOpen, setVolumeSetupOpen] = useState(false);
  const [volumeGrips, setVolumeGrips] = useState(() => grip ? [grip] : []);
  const [volumeBusy, setVolumeBusy] = useState(false);
  const [volumeError, setVolumeError] = useState(null);
  // Why-line Details expander (July 2026) — receipts and secondary
  // factors hide behind a tap so the headline stays one sentence.
  const [showDetails, setShowDetails] = useState(false);
  const isZoneOverridden = overrideZone != null;
  const isPeakTest = !isZoneOverridden && rec?.peakTest === true;
  const activeZone = isPeakTest ? "max_strength" : (overrideZone || recommendedZone);
  const isOverridden = isZoneOverridden;

  useEffect(() => {
    setSetsTouched(false);
  }, [volumeExperiment?.id]);

  // ── Density ladder for the active (grip, zone) ───────────────
  // Next-workout progression at constant load, gated by the previous
  // session's first/last reps and completeness (see densityLadder.js).
  // Non-null whenever this (grip, zone) has been trained before — in
  // that case the ladder pins T, resolves the next load, and prescribes
  // the rep count, while the engine still owns WHICH zone gets
  // recommended. New (grip, zone) combos use the curve-fit defaults.
  const expectedHands = useMemo(
    () => hand === "Both" ? ["L", "R"] : [hand === "R" ? "R" : "L"],
    [hand]
  );
  // Compute each ladder once. The recommended selection and an override
  // at the same duration must resolve to the same per-hand loads.
  const ladders = useMemo(() => {
    if (!grip || !rec || rec.boundaryProbe) return {};
    return Object.fromEntries(TRAINING_ZONE_KEYS.map(zone => [zone,
      computeDensityLadder(history, grip, zone, {
        expectedHands, today: readinessDate, targetDuration: GOAL_CONFIG[zone]?.refTime,
      })]));
  }, [grip, rec, history, expectedHands, readinessDate, GOAL_CONFIG]);

  // ── Per-zone references before the optional fatigue adjustment ──
  const curveRows = useMemo(() => {
    if (!grip) return null;
    return ZONE_KEYS.map(key => {
      const cfg = GOAL_CONFIG[key];
      if (!cfg) return null;
      const T = cfg.refTime;
      const deferredReason =
        rec?.coldStartStage === "upper" && key !== "max_strength"
          ? "after upper anchor"
          : rec?.coldStartStage === "lower" && key !== "endurance"
            ? "after lower anchor"
            : null;
      const pL = prescription(history, "L", grip, T, { freshMap, threeExpPriors });
      const pR = prescription(history, "R", grip, T, { freshMap, threeExpPriors });
      const useLowerProbe = rec?.coldStartStage === "lower" && key === "endurance";
      // base: the tile's loads before today's fatigue multiplier, which is
      // what Start receives if this tile is picked (the runner applies it).
      const baseFor = (hand, p) => deferredReason
        ? null
        : useLowerProbe ? (rec.loadByHand?.[hand] ?? null) : (p?.value ?? null);
      const base = { L: baseFor("L", pL), R: baseFor("R", pR) };
      return {
        key, label: cfg.label, emoji: cfg.emoji, color: cfg.color, T,
        base,
        deferredReason,
        // Preserve the explanation when the model applies a load floor.
        extrapFloored: Boolean(pL?.extrapFloored || pR?.extrapFloored),
        extrapolationBoundaryS: Math.max(pL?.extrapolationBoundaryS || 0, pR?.extrapolationBoundaryS || 0),
        // Reliability dimming for extrapolated estimates.
        reliability:
          !pL && !pR ? null
          : pL?.reliability === "extrapolation" || pR?.reliability === "extrapolation" ? "extrapolation"
          : pL?.reliability === "marginal" || pR?.reliability === "marginal" ? "marginal"
          : "well-supported",
      };
    }).filter(Boolean);
  }, [history, grip, freshMap, threeExpPriors, GOAL_CONFIG, rec]);

  const domainRows = useMemo(() => curveRows?.map(row => {
    const ladder = ladders[row.key];
    if (row.deferredReason || !ladder) return row;
    const T = ladder.T ?? row.T;
    const fallback = {};
    for (const h of expectedHands) {
      if (ladder.loadByHand?.[h] > 0) continue;
      fallback[h] = T === row.T ? row.base[h]
        : prescription(history, h, grip, T, { freshMap, threeExpPriors })?.value;
    }
    const base = resolveDensityLadderLoads(ladder, fallback) ?? {};
    return { ...row, T, reps: ladder.reps, ladder, base };
  }), [curveRows, ladders, expectedHands, history, grip, freshMap, threeExpPriors]);

  const rows = useMemo(() => markUncertainDomainTimes(domainRows?.map(row => ({
    ...row, fatigueMod: loadMultiplier,
    L: row.base.L != null ? workoutKg(row.base.L * loadMultiplier) : null,
    R: row.base.R != null ? workoutKg(row.base.R * loadMultiplier) : null,
  })), n => fmtW(n, unit)), [domainRows, loadMultiplier, unit]);

  const mixedPlan = useMemo(() => {
    if (rec?.boundaryProbe) return null;
    const opening = mixedOpening || recommendedMixedDomainZone(recommendedZone);
    const freshRows = curveRows?.map(row => ({ ...row, L: row.base.L, R: row.base.R }));
    return makeMixedDomainPlan(freshRows, opening, expectedHands);
  }, [curveRows, mixedOpening, expectedHands, recommendedZone, rec]);

  const betaAccess = useMemo(
    () => betaEligibility(history, readinessDate, grip),
    [history, readinessDate, grip]
  );
  const eligibleVolumeGrips = useMemo(
    () => availableGrips.filter(candidate => betaEligibility(history, readinessDate, candidate).eligible),
    [availableGrips, history, readinessDate]
  );
  const betasAvailable = volumeReady && betaAccess.eligible;
  const plateauReport = useMemo(
    () => betasAvailable
      ? detectPlateaus({
          history,
          activities,
          asOf: readinessDate,
          experiments: volumeExperiment ? { [volumeExperiment.id]: volumeExperiment } : {},
        })
      : null,
    [betasAvailable, history, activities, readinessDate, volumeExperiment]
  );
  const plateauSuggestion = plateauReport?.byGrip.find(row =>
    row.grip === grip && row.recommendation === 'consider_volume_beta');
  const volumeStatus = volumeExperiment ? volumeExperimentStatus(volumeExperiment, readinessDate) : null;
  const activeVolumePlan = useMemo(
    () => volumeSessionPlan(volumeExperiment, grip, readinessDate),
    [volumeExperiment, grip, readinessDate]
  );
  const volumeEligible = !isPeakTest && !rec?.boundaryProbe && TRAINING_ZONE_KEYS.includes(activeZone);
  const mixedEnabled = betasAvailable && mixedRequested && !!mixedPlan;
  const volumeEnabled = volumeReady && volumeEligible && !mixedEnabled
    && volumeStatus === 'active' && !!activeVolumePlan && !setsTouched;
  const plannedSets = isPeakTest ? 1 : volumeEnabled ? 2 : selectedSets;
  const chaosAvailable = betasAvailable && !!mixedPlan;
  const releasedExperiments = loadLS(LS_EXPERIMENT_UNLOCKS_KEY) || {};
  const chaosReleased = betasAvailable && Boolean(releasedExperiments[`chaos:${grip}`]);
  const volumeReleased = betasAvailable && Boolean(releasedExperiments[`volume:${grip}`]);
  const volumeAvailable = betasAvailable && volumeEligible && !!plateauSuggestion
    && !['active', 'paused'].includes(volumeStatus) && !!onStartVolumeExperiment;
  const mixedReadiness = useMemo(
    () => mixedEnabled
      ? mixedPlanReadiness(history, grip, expectedHands, mixedPlan, readinessDate)
      : null,
    [mixedEnabled, history, grip, expectedHands, mixedPlan, readinessDate]
  );

  useEffect(() => {
    if (!volumeReady || !grip || unlockFeatures.length || volumeSetupOpen || mixedRequested) return;
    const seen = loadLS(LS_EXPERIMENT_UNLOCKS_KEY) || {};
    const available = [
      chaosAvailable && !seen[`chaos:${grip}`] ? 'chaos' : null,
      volumeAvailable && !seen[`volume:${grip}`] ? 'volume' : null,
    ].filter(Boolean);
    if (available.length) setUnlockFeatures(available);
  }, [volumeReady, grip, chaosAvailable, volumeAvailable, unlockFeatures.length, volumeSetupOpen, mixedRequested]);

  const rememberUnlocks = features => {
    const seen = loadLS(LS_EXPERIMENT_UNLOCKS_KEY) || {};
    saveLS(LS_EXPERIMENT_UNLOCKS_KEY, {
      ...seen,
      ...Object.fromEntries(features.map(feature => [`${feature}:${grip}`, true])),
    });
  };
  const closeUnlockDialog = () => {
    rememberUnlocks(unlockFeatures);
    setUnlockFeatures([]);
  };
  const chooseChaos = () => {
    rememberUnlocks(unlockFeatures);
    setUnlockFeatures([]);
    setSetsTouched(true);
    setMixedRequested(true);
  };
  const changeChaosMode = enabled => {
    if (!chaosReleased || (enabled && !chaosAvailable)) return;
    if (enabled) {
      setSetsTouched(true);
      setVolumeSetupOpen(false);
    }
    setMixedRequested(enabled);
  };
  const openVolumeSetup = () => {
    setVolumeGrips([grip]);
    setVolumeError(null);
    setVolumeSetupOpen(true);
  };
  const reviewVolume = () => {
    rememberUnlocks(unlockFeatures);
    setUnlockFeatures([]);
    openVolumeSetup();
  };
  const startVolume = async () => {
    const selectedGrips = volumeGrips.filter(candidate => eligibleVolumeGrips.includes(candidate));
    if (!selectedGrips.length || volumeBusy || !volumeAvailable) return;
    setVolumeBusy(true);
    setVolumeError(null);
    try {
      const saved = await onStartVolumeExperiment?.({ grips: selectedGrips, trigger: 'plateau_prompt' });
      if (saved === false) throw new Error('Volume plan was not saved.');
      setSetsTouched(false);
      setSelectedSets(2);
      setVolumeSetupOpen(false);
    } catch {
      setVolumeError('Could not start Volume Beta. Your usual session is still available. Please try again.');
    } finally {
      setVolumeBusy(false);
    }
  };

  // ── Active row — drives the bottom session-details panel ──────────────
  const activeRow = domainRows?.find(row => row.key === activeZone);
  // A pilot step keeps its fixed time. A return after a break carries no
  // pinned time, so resolve it at the recommended duration, which can
  // differ from the reference duration on that zone's alternative tile.
  const recommendedRow = domainRows?.find(row => row.key === recommendedZone);
  const recLadder = useMemo(() => {
    const candidate = recommendedRow?.ladder;
    if (!candidate || rec?.peakTest || !pilotUsesLadder(rec, candidate)) return null;
    if (candidate.T != null || rec.T === recommendedRow.T) return candidate;
    return computeDensityLadder(history, grip, recommendedZone, {
      expectedHands, today: readinessDate, targetDuration: rec.T,
    });
  }, [rec, recommendedRow, history, grip, recommendedZone, expectedHands, readinessDate]);
  const recommendedLoads = useMemo(() => {
    if (!recLadder) return null;
    if (recLadder.T != null || rec.T === recommendedRow.T) return shownLoads(recommendedRow.base);
    const curve = Object.fromEntries(expectedHands.map(h => [h,
      prescription(history, h, grip, rec.T, { freshMap, threeExpPriors })?.value]));
    return resolveDensityLadderLoads(recLadder, curve);
  }, [recLadder, recommendedRow, rec, expectedHands, history, grip, freshMap, threeExpPriors]);
  const ladder = isZoneOverridden ? activeRow?.ladder : recLadder;
  const activeT = isPeakTest ? MAX_TEST_TARGET_S
    : isZoneOverridden ? activeRow?.T : (ladder?.T ?? rec?.T ?? activeRow?.T);
  const ladderPlanLoadByHand = useMemo(() => !ladder ? null
    : isZoneOverridden ? shownLoads(activeRow.base) : recommendedLoads,
  [ladder, isZoneOverridden, activeRow, recommendedLoads]);
  // Per-hand load values used to feed a separate "active TARGET/LOAD"
  // big-numbers panel — that panel was retired May 2026 since the
  // Recommended button (above) and the highlighted alternative tile
  // (below) already make the active selection visually obvious.
  // activeT is still used by the protocol controls (hangs/rest defaults
  // + total-time math).
  const activeColor = isPeakTest ? C.blue : (activeRow?.color ?? C.blue);
  const activeEmoji = isPeakTest ? "🎯" : (activeRow?.emoji ?? "🎯");
  const activeLabel = isPeakTest ? "Peak Test" : (activeRow?.label ?? activeZone);

  // ── Reps / Rest defaults from the active T ───────────────────
  // Ladder reps win for repeat (grip, zone) sessions; the T-derived
  // formula is the cold-start default for combos with no history.
  // Protocol-driven, no manual override (June 2026): the Hangs/Rest
  // sliders were removed — the ladder (or the T-derived default for
  // new combos) owns the rep count, and rest is a protocol constant.
  // The sliders were never deliberately used and were an accidental-
  // bump hazard; commitment to the protocol is the point of the
  // ladder. The Hangs/Rest/Time summary strip below still shows the
  // plan read-only.
  const reps = isPeakTest
    ? MAX_TEST_ATTEMPTS
    : rec?.boundaryProbe
    ? COLD_START_BOUNDARY_REPS
    : ladder
    ? ladder.reps
    : activeT
      ? Math.max(4, Math.min(6, Math.round(6 - (activeT - 5) / 117.5)))
      : 5;
  const rest = isPeakTest
    ? MAX_TEST_REST_S
    : rec?.boundaryProbe
      ? COLD_START_BOUNDARY_REST_S
      : 20;

  // ── Push to session config ──────────────────────────────────
  // ladderLoadByHand: fresh-equivalent pinned loads when the density
  // ladder is active (null otherwise). useSessionRunner.startSession
  // prefers these over a fresh prescription() call so the "same
  // weight, more reps" contract actually holds — re-prescribing from
  // the curve would drift the load between ladder rungs.
  // The plan also carries a frozen decision record (model/decisionLog.js):
  // what the engine recommended and why, its leading alternatives, what was
  // selected, and the curve it came from. The runner stamps it on every rep.
  const decisionFor = (source, selected, planLadder = null) => buildSessionDecision({
    grip, history, freshMap, threeExpPriors, rec: engineRec, pilot: rec?.pilot ?? null,
    overridden: isOverridden, source, selected, ladder: planLadder,
  });
  useEffect(() => {
    // A sync, edit or deletion can also remove a plan on the same grip.
    if (!rec || !activeZone || !activeT) {
      onApplyPlan?.(PLAN_DEFAULTS, readinessDate);
      return;
    }
    if (mixedEnabled) {
      const first = mixedPlan.steps[0];
      onApplyPlan?.({
        goal: first.zone,
        targetTime: first.targetTime,
        repsPerSet: 5,
        restTime: MIXED_DOMAIN_REST_S,
        plannedSets,
        ladderLoadByHand: null,
        plannedLoadByHand: first.loadByHand,
        mixedDomainPlan: mixedPlan,
        peakTest: false,
        volumePlan: null,
        decision: decisionFor("chaos", { zone: first.zone, t_s: first.targetTime, reps: 5,
          rest_s: MIXED_DOMAIN_REST_S, sets: plannedSets, load_by_hand: first.loadByHand }),
      }, readinessDate);
      return;
    }
    const boundaryLoads = rec?.boundaryProbe && !isOverridden ? rec.loadByHand : null;
    const planLadder = !isPeakTest && ladder ? ladder : null;
    // Start runs the loads shown for this selection, never a fresh
    // prescription() call. Recomputing there ran a cold-start probe picked
    // by its tile at the extrapolation floor, and ran anything the engine
    // loads differently from the bare curve (its overload step, peak cap,
    // manual-load estimate) at another weight than shown (audit 2026-12-11).
    // The runner applies today's fatigue multiplier itself.
    const shown = isPeakTest || planLadder ? null : isOverridden ? activeRow?.base : rec?.loadByHand;
    const plannedLoads = shownLoads(shown);
    onApplyPlan?.({
      mixedDomainPlan: null,
      volumePlan: volumeEnabled ? activeVolumePlan : null,
      plannedSets,
      peakTest: isPeakTest,
      goal: activeZone,
      targetTime: activeT,
      repsPerSet: reps,
      restTime: rest,
      ladderLoadByHand: planLadder ? ladderPlanLoadByHand : null,
      plannedLoadByHand: plannedLoads,
      decision: decisionFor(
        isPeakTest ? "peak_test" : planLadder ? "ladder" : boundaryLoads ? "boundary_probe" : "curve",
        { zone: activeZone, t_s: activeT, reps, rest_s: rest, sets: plannedSets, peak_test: !!isPeakTest,
          volume: !!(volumeEnabled && activeVolumePlan),
          load_by_hand: planLadder ? ladderPlanLoadByHand : plannedLoads },
        planLadder),
    }, readinessDate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeZone, activeT, reps, rest, ladder, ladderPlanLoadByHand, activeRow?.base,
    rec, isOverridden, isPeakTest, mixedEnabled, mixedPlan,
    volumeEnabled, activeVolumePlan, plannedSets, readinessDate, history,
  ]);

  // ── Empty / loading states ───────────────────────────────────
  if (!grip) {
    return (
      <Card style={{ marginBottom: 16, padding: "20px 18px" }}>
        {plannerHeader || <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 6 }}>Session Plan</div>}
        <div style={{ fontSize: 12, color: C.muted, lineHeight: 1.5 }}>
          Select a grip above to see your continuous prescription.
        </div>
        {plannerFooter}
      </Card>
    );
  }
  if (!rec || !rows) {
    return (
      <Card style={{ marginBottom: 16, padding: "20px 18px" }}>
        {plannerHeader || <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 6 }}>Session Plan</div>}
        <div style={{ fontSize: 12, color: C.muted, lineHeight: 1.5 }}>
          No supported load for this grip yet. Start a session to measure or enter the load you use.
        </div>
        {plannerFooter}
      </Card>
    );
  }

  // ── Why-line (July 2026 redesign) ─────────────────────────
  // ONE plain sentence for the engine's decisive factor (decisiveWhy in
  // model/coachNotes.js) — explanation, not persuasion; coaching never
  // argues with the recommender. Everything the old run-on line carried
  // (staleness arguments, coverage pleas, focus math, receipts) moves
  // behind a tap-to-expand Details toggle. When the density ladder owns
  // the plan, the headline explains the protocol —
  // those ARE the numbers on screen — and the curve's own decisive
  // factor drops into Details.
  const ladderText = (() => {
    // This explanation belongs to the recommended button, even while
    // an alternative tile is selected.
    if (!recLadder) return null;
    const lb = recLadder.basis;
    const hands = ["L", "R"].filter(h => recommendedLoads?.[h] > 0);
    if (!hands.length) return "No supported load for this duration. Record the load you use.";
    const loadStr = hands.map(h => {
      const base = recommendedLoads[h];
      const from = loadMultiplier < 1 ? `${fmtW(workoutKg(base), unit)} → ` : "";
      return `${h} ${from}${fmtW(workoutKg(base * loadMultiplier), unit)}`;
    }).join(" / ");
    const capped = Object.keys(lb.boundedByHand || {});
    const floored = Object.keys(lb.flooredByHand || {});
    if (capped.length || floored.length || loadMultiplier < 1) {
      const notes = [
        capped.length && `${capped.join("/")} capped by your current load ceiling`,
        floored.length && `${floored.join("/")} based on a load you held for at least ${recLadder.T}s`,
        loadMultiplier < 1 && "Base target → fatigue-adjusted target",
      ].filter(Boolean);
      return `${notes.join(" · ")}. ${recLadder.reps} reps at ${loadStr} ${unit}.`;
    }
    const repOnes = hands => hands.map(h => `${h} rep 1 ${lb.firstRepSecByHand[h]}s`).join(", ");
    const overshoots = repOnes(overshootRaisedHands(recLadder, recommendedLoads));
    const raised = overshoots ? ` ${overshoots} exceeded the target, so that hand’s base load rises.` : "";
    if (recLadder.decision === "return") {
      return `Your first session in ${lb.daysAway} days → ${recLadder.reps} reps, ${Math.round(LADDER_RECALIBRATION_STEP_FRAC * 100)}% under your curve (${loadStr} ${unit})`;
    }
    if (recLadder.decision === "recalibrate") {
      const misses = lb.shortfallHands
        .map(h => `${h} rep 1 ${lb.firstRepSecByHand[h]}s`)
        .join(", ");
      return `${misses} ended before the ${lb.firstRepTargetSec}s minimum for a ${recLadder.T}s target. Repeat ${recLadder.reps} reps at ${loadStr} ${unit}.${raised}`;
    }
    if (recLadder.decision === "recalibrate_up") {
      return overshoots
        ? `${overshoots} exceeded the ${recLadder.T}s target. Repeat ${recLadder.reps} reps at a higher load (${loadStr} ${unit}).`
        : `${repOnes(lb.overshootHands)} exceeded the ${recLadder.T}s target. Your curve supports repeating ${recLadder.reps} reps at ${loadStr} ${unit}.`;
    }
    if (recLadder.decision === "incomplete") {
      const earlier = lb.earlierSessionHands || [];
      const absent = lb.missingHands.filter(h => !earlier.includes(h));
      const detail = lb.missingHands.length > 0
        ? [absent.length ? `missing ${absent.join("/")}` : null,
          earlier.length ? `${earlier.join("/")} had an earlier session that day` : null].filter(Boolean).join(" · ")
        : lb.unevenRepCounts ? "uneven rep counts" : "measurements were not comparable";
      return `The ladder marked your last workout incomplete (${detail}). Repeat ${recLadder.reps} reps at ${loadStr} ${unit}.`;
    }
    if (lb.adjustedSession) {
      const restored = Object.keys(lb.restoredPlanByHand || {}).length > 0;
      return `Your last workout used an adjusted load. Repeat ${recLadder.reps} reps at the ${restored ? "saved base" : "recorded"} target (${loadStr} ${unit}).`;
    }
    if (recLadder.decision === "advance") {
      return `Your last rep lasted ${lb.lastRepSec}s, meeting the ${lb.gateSec}s threshold. Move to ${recLadder.reps} reps at ${loadStr} ${unit}.`;
    }
    if (recLadder.decision === "repeat") {
      return `Your last rep lasted ${lb.lastRepSec}s, below the ${lb.gateSec}s threshold. Repeat ${recLadder.reps} reps at ${loadStr} ${unit}.`;
    }
    return `You completed ${LADDER_MAX_REPS} reps. Restart at ${LADDER_MIN_REPS} reps with a ${Math.round(LADDER_LOAD_STEP_FRAC * 100)}% increase over that load (${loadStr} ${unit}).`;
  })();
  const pilotWhy = rec.pilot
    ? `${EMPHASIS_BLOCK_NAME[rec.pilot.emphasis]} · step ${rec.pilot.step} of ${rec.pilot.cycleLength}`
    : null;
  const whyText = pilotWhy ? (ladderText || pilotWhy) : decisiveWhy(rec, { ladderText });

  // Secondary factors + receipts, shown only on demand. Any line that
  // duplicates the headline is filtered out at the end.
  const detailParts = [];
  if (ladderText) {
    const curveWhy = pilotWhy || decisiveWhy(rec);
    if (curveWhy) detailParts.push(curveWhy);
  }
  if (rec.adaptBoost != null && rec.adaptBoost < 0.85 && !rec.coverageSnap) {
    detailParts.push("measurements near the selected duration are at or above its fitted curve; other scoring inputs also influenced this choice");
  }
  if (rec.staleStatus === "stale") {
    detailParts.push(`${rec.zone.replace(/_/g, " ")} zone is past its detraining window`);
  } else if (rec.staleStatus === "warning") {
    detailParts.push(`${rec.zone.replace(/_/g, " ")} zone is approaching stale`);
  }
  if (rec.coverageSnap) {
    detailParts.push("centered in the zone (heavier · shorter) so a strong rep still lands in-window");
  }
  if (rec.recency != null && rec.recency < 0.5) {
    detailParts.push("similar durations were trained recently");
  }
  if (rec.confidence != null && rec.confidence < 0.5) {
    detailParts.push("limited repeat evidence at this duration");
  }
  if (rec.focus != null && rec.focus !== 1.0 && rec.climbingFocus && rec.climbingFocus !== "balanced") {
    const fPct = Math.round((rec.focus - 1) * 100);
    const focusLabel = rec.climbingFocus === "power_endurance" ? "power endurance" : rec.climbingFocus;
    detailParts.push(fPct > 0
      ? `${focusLabel} focus added +${fPct}%`
      : `${focusLabel} focus despite −${Math.abs(fPct)}% de-emphasis`);
  }
  // Short-T picks keep their freshness caveat — it changes how you
  // should RUN the session, so it stays visible in Details. The pilot
  // protocol trains after climbing, so its sessions skip it.
  const pickIsShort = !rec.pilot && activeT != null && activeT <= FRESH_TEST_SHORT_T_MAX;
  if (pickIsShort) {
    if (cookedSuggestion && cookedSuggestion.todayFatigue != null && cookedSuggestion.cooked >= 4) {
      detailParts.push("Climbing is logged today; a peak measurement may reflect that earlier work");
    } else {
      detailParts.push("do this fresh — before climbing — so it anchors the curve's top end honestly");
    }
  }
  const detailShown = detailParts.filter(pt => pt && pt !== whyText);

  // Total session time (per-hand × 2 if Both)
  const perHandSec = (reps || 0) * (activeT || 0) + Math.max(0, (reps || 1) - 1) * (rest || 0);
  const both = hand === "Both";
  const totalSec = isPeakTest ? reps * activeT * (both ? 2 : 1) + (reps - 1) * rest : both ? perHandSec * 2 : perHandSec;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  const timeStr = `~${m}:${String(s).padStart(2, "0")}${both ? " (both)" : ""}`;

  const workSetSelector = !isPeakTest && <div className="work-set-selector">
    <div className="work-set-copy">
      <div className="work-set-title">Work sets</div>
      <div className="work-set-detail">
        {plannedSets > 1 ? 'Repeat the full sequence · 5 min recovery between sets' : 'One full sequence per hand'}
      </div>
    </div>
    <div className="work-set-stepper" role="group" aria-label="Work sets per hand">
      <button
        type="button"
        aria-label="One fewer work set per hand"
        disabled={plannedSets <= 1}
        onClick={() => {
          if (plannedSets <= 1) return;
          setSelectedSets(plannedSets - 1);
          setSetsTouched(true);
        }}
      >−</button>
      <output className="work-set-value" aria-live="polite">
        <strong>{plannedSets}</strong>
        <span>{plannedSets === 1 ? 'set' : 'sets'} / hand</span>
      </output>
      <button
        type="button"
        aria-label="One more work set per hand"
        disabled={plannedSets >= MAX_OPTIONAL_SETS}
        onClick={() => {
          if (plannedSets >= MAX_OPTIONAL_SETS) return;
          setSelectedSets(plannedSets + 1);
          setSetsTouched(true);
        }}
      >+</button>
    </div>
  </div>;

  const experimentDialogs = <>
    {unlockFeatures.length > 0 && <ExperimentUnlockDialog
      features={unlockFeatures}
      grip={grip}
      onChaos={chooseChaos}
      onVolume={reviewVolume}
      onClose={closeUnlockDialog}
    />}
    {volumeSetupOpen && <DialogShell title="Review Volume Beta" onClose={() => {
      if (volumeBusy) return;
      setVolumeSetupOpen(false);
      setVolumeError(null);
    }}>
      <VolumeBetaEnrollment
        grips={eligibleVolumeGrips}
        selectedGrips={volumeGrips.filter(candidate => eligibleVolumeGrips.includes(candidate))}
        onGripsChange={setVolumeGrips}
        onStart={startVolume}
        onCancel={() => {
          setVolumeSetupOpen(false);
          setVolumeError(null);
        }}
        busy={volumeBusy}
        error={volumeError}
      />
    </DialogShell>}
  </>;

  const chaosModeToggle = chaosReleased && <Toggle
    label="Chaos Machine"
    checked={mixedEnabled}
    disabled={!chaosAvailable}
    onChange={changeChaosMode}
    description={chaosAvailable
      ? 'Train five force-duration domains in one session.'
      : 'Finish the current boundary measurement before using Chaos.'}
    className="chaos-mode-toggle"
  />;

  // After its one-time explanation, Volume stays reachable for as long as the
  // plateau invitation still applies. It is a six-week enrollment rather than
  // a per-session mode, so it opens the review instead of toggling.
  const volumeEntry = volumeReleased && volumeAvailable && !volumeSetupOpen && <div className="volume-beta-entry">
    <div>
      <div className="volume-beta-entry-label">Volume Beta</div>
      <p className="volume-beta-entry-description">A persistent plateau was detected. Review a six-week trial of two sets per session.</p>
    </div>
    <button type="button" onClick={openVolumeSetup}>Review</button>
  </div>;

  if (mixedEnabled) {
    return <Card style={{ marginBottom: 16, padding: "20px 18px" }}>
      {experimentDialogs}
      {plannerHeader}
      {chaosModeToggle}
      <div style={{ marginBottom: 12 }}>
        <div>
          <div style={{ fontSize: 11, fontWeight: 700, color: C.purple, textTransform: 'uppercase' }}>Experimental session</div>
          <h2 style={{ margin: '4px 0 0', fontSize: 20 }}>Chaos Machine</h2>
        </div>
      </div>
      <MixedDomainPlan
        goalConfig={GOAL_CONFIG}
        plan={mixedPlan}
        sets={plannedSets}
        readiness={mixedReadiness}
        hands={expectedHands}
        unit={unit}
        multiplier={loadMultiplier}
        onOpeningChange={setMixedOpening}
      />
      {workSetSelector}
      {plannerFooter}
    </Card>;
  }

  // ── Render ─────────────────────────────────────────────────
  return (
    <Card style={{ marginBottom: 16, padding: "20px 18px" }}>
      {experimentDialogs}
      {plannerHeader}
      {chaosModeToggle}
      {volumeEntry}

      {rec?.source === "manual-load-estimate" && <p style={{ color: C.muted }}>Estimated from your recorded manual load. Recovery calibration still needs measured, comparable force.</p>}
      {/* Standalone title or optional training-focus control. */}
      {(!plannerHeader || (climbingFocus && climbingFocus !== "balanced")) && <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 10 }}>
        {!plannerHeader && <div style={{ fontSize: 14, fontWeight: 700 }}>
          Session Plan · {grip}
        </div>}
        <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
          {/* Climbing-focus pill — only renders when focus is non-default.
              Passive context indicator (not an action): tells the user the
              engine is biased toward a particular zone family for the goal
              they're training for. Tap to jump to Settings. The Why-line
              still surfaces the actual multiplier when focus nudges the
              winning zone; this pill is for awareness even when focus
              wasn't the tipping factor. */}
          {climbingFocus && climbingFocus !== "balanced" && (
            <button
              onClick={() => onNavigateToSettings?.()}
              title="Change in Settings"
              style={{
                fontSize: 10, fontWeight: 600, letterSpacing: 0.2,
                padding: "2px 8px", borderRadius: 10,
                background: "transparent", color: C.muted,
                border: `1px solid ${C.border}`,
                cursor: onNavigateToSettings ? "pointer" : "default",
                font: "inherit",
              }}
            >
              🧗 {FOCUS_LABEL[climbingFocus] ?? climbingFocus} focus
            </button>
          )}
        </div>
      </div>}

      {/* Recommended Session. When following the recommendation and a
          density ladder is active, show the resolved NEXT-workout T/load
          that the runner will actually use. With no ladder (or while an
          alternative tile is selected), retain the continuous engine's
          recommendation. The cookedness multiplier remains identical
          between display and runner. */}
      {(() => {
        const recCfg = rec.peakTest ? { color: C.blue, label: "Peak Test", emoji: "🎯" } : GOAL_CONFIG[rec.zone] ?? { color: C.blue, label: rec.zone, emoji: "🎯" };
        // Per-grip cookedness multiplier — same factor the tiles below
        // and the runner use. Multiplied through rec.loadKg and the
        // per-hand values so the Recommended card stays in sync with
        // the rest of the screen as the slider moves.
        const recMult = loadMultiplier;
        // When the density ladder is active for the recommended zone
        // (i.e. NOT overridden), the session runs the ladder's pinned
        // T + load (see activeT / ladderLoadByHand). The headline must
        // show THOSE, not the raw curve argmax, so the big numbers match
        // the Why line, the Hangs/Rest/Time strip, and the live session.
        // Under a tile override the ladder belongs to the override zone,
        // so the Recommended card reads its own domain plan.
        const recommendationTile = rows.find(row => row.key === recommendedZone);
        const purpose = rec.peakTest
          ? { label: 'Measure your peak', text: 'Three brief pulls per hand help us measure your maximum force.' }
          : recLadder && recMult < 1 && recommendedLoads
          ? { label: 'Adjusted for fatigue', text: 'Your chosen reduction applies to the base targets for this session.' }
          : trainingPurpose(rec, recLadder, recommendedLoads);
        const recT = recLadder?.T ?? rec.T;
        let recLoadKg, recL, recR;
        if (recLadder) {
          recL = recommendedLoads?.L != null ? workoutKg(recommendedLoads.L * recMult) : null;
          recR = recommendedLoads?.R != null ? workoutKg(recommendedLoads.R * recMult) : null;
          const vals = [recL, recR].filter(v => v != null);
          recLoadKg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
        } else {
          recLoadKg = rec.loadKg != null ? workoutKg(rec.loadKg * recMult) : rec.loadKg;
          recL = rec.loadByHand?.L != null ? workoutKg(rec.loadByHand.L * recMult) : null;
          recR = rec.loadByHand?.R != null ? workoutKg(rec.loadByHand.R * recMult) : null;
        }
        const recScalePct = recMult < 0.999 ? Math.round((1 - recMult) * 100) : 0;
        // Recommended is the primary "tile" — clickable like the small
        // alternatives below. Tapping it clears any override (back to
        // the engine's pick). Active when no override is in effect.
        const recActive = !isOverridden;
        return (
          <button
            aria-label="Use recommended session"
            aria-pressed={recActive}
            onClick={() => {
              setOverrideZone(null);
            }}
            style={{
              display: "block", width: "100%", textAlign: "left",
              cursor: "pointer", font: "inherit",
              padding: 16, marginBottom: 16, boxSizing: "border-box",
              background: C.bg, color: C.text,
              border: `1px solid ${recActive ? recCfg.color : C.border}`,
              boxShadow: recActive ? `inset 0 0 0 1px ${recCfg.color}` : "none",
              borderRadius: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 8 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: recCfg.color, textTransform: "uppercase", letterSpacing: 0.5 }}>
                {rec.pilot
                  ? (recActive ? `★ ${pilotLabel(rec.pilot)}` : "↩ Use pilot session")
                  : (recActive ? "★ Recommended" : "↩ Use recommended session")}
              </div>
              <div style={{ fontSize: 10, fontWeight: 700, color: recCfg.color }}>
                {recCfg.emoji} {recCfg.label}
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "baseline", gap: 16 }}>
              <div style={{ flex: 1, textAlign: "center" }}>
                <div style={{ fontSize: 11, color: C.muted, textTransform: "uppercase", letterSpacing: 0.5 }}>Target</div>
                <div style={{ fontSize: 36, fontWeight: 800, color: recCfg.color, lineHeight: 1 }}>
                  {recT}<span style={{ fontSize: 13, color: C.muted, marginLeft: 2 }}>s</span>
                </div>
              </div>
              {rec.peakTest ? <div style={{ flex: 1, textAlign: 'center', fontWeight: 700, color: C.blue }}>Maximum effort<br /><span style={{ fontSize: 12, fontWeight: 400 }}>No target weight</span></div> : <>
              <div style={{ flex: 1, textAlign: "center" }}>
                <div style={{ fontSize: 11, color: C.muted, textTransform: "uppercase", letterSpacing: 0.5 }}>
                  Load
                  {recScalePct > 0 && (
                    <span style={{ marginLeft: 6, color: C.orange, fontWeight: 700 }}>
                      −{recScalePct}%
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 36, fontWeight: 800, color: C.blue, lineHeight: 1 }}>
                  {fmtW(recLoadKg, unit)}<span style={{ fontSize: 11, color: C.muted, marginLeft: 4 }}>{unit}</span>
                </div>
                <div style={{ fontSize: 12, color: C.muted, marginTop: 6 }}>
                  L {fmtW(recL, unit)} · R {fmtW(recR, unit)}
                </div>
              </div></>}

            </div>
            {recommendationTile?.uncertainTimeHands?.length > 0 && !rec.peakTest && <p style={{ fontSize: 12, color: C.muted }}>
              Starting load · hold time uncertain for {recommendationTile.uncertainTimeHands.join(" / ")}. The duration is a training goal, not a confirmed failure prediction.
            </p>}
            <div style={{ marginTop: 12, fontSize: 16, lineHeight: 1.5, color: C.text, textAlign: "left" }}><b>{purpose.label}:</b> {purpose.text}</div>
            <div style={{ marginTop: 10, fontSize: 11, color: C.muted, lineHeight: 1.5 }}>
              <span style={{ color: recCfg.color, fontWeight: 700 }}>Why: </span>
              {whyText}
              {detailShown.length > 0 && (
                <span
                  onClick={(e) => { e.stopPropagation(); setShowDetails(v => !v); }}
                  style={{ marginLeft: 6, color: recCfg.color, cursor: "pointer", fontWeight: 700 }}
                >
                  {showDetails ? "− less" : `+${detailShown.length} more`}
                </span>
              )}
            </div>
            {showDetails && detailShown.length > 0 && (
              <div style={{
                marginTop: 6, paddingTop: 6, borderTop: `1px solid ${C.border}`,
                fontSize: 10.5, color: C.muted, lineHeight: 1.6, textAlign: "left",
              }}>
                {detailShown.map((pt, i) => <div key={i}>· {pt}</div>)}
              </div>
            )}
          </button>
        );
      })()}

      {isOverridden && <div style={{ fontSize: 12, fontWeight: 700, color: activeColor, marginBottom: 8 }}>{activeEmoji} {activeLabel} · Selected session</div>}

      {/* Hangs / Rest / Time strip */}
      <div style={{
        display: "flex", gap: 6, marginBottom: 14,
        padding: "12px 0", alignItems: "center",
        borderTop: `1px solid ${C.border}`, borderBottom: `1px solid ${C.border}`,
      }}>
        {[
          { label: isPeakTest ? "Pulls" : "Reps", value: reps },
          { label: "Rest", value: `${rest}s` },
          { label: "Time", value: timeStr },
        ].map(({ label, value }, i, arr) => (
          <React.Fragment key={label}>
            <div style={{ textAlign: "center", flex: 1 }}>
              <div style={{ fontSize: 10, color: C.muted, textTransform: "uppercase", letterSpacing: "0.05em" }}>{label}</div>
              <div style={{ fontSize: 17, fontWeight: 800, color: activeColor }}>{value}</div>
            </div>
            {i < arr.length - 1 && <div style={{ color: C.border, fontSize: 16 }}>·</div>}
          </React.Fragment>
        ))}
      </div>

      {workSetSelector}

      {/* Optional self-reported load adjustment. Spacing groups the
          controls without another card inside the session plan. */}
      <div style={{
        display: "flex", alignItems: "center", flexWrap: "wrap", gap: 12,
        padding: "12px 0", marginBottom: 12,
      }}>
        <div style={{ flex: "0 0 auto" }}>
          <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 2 }}>
            How cooked now?
          </div>
          <div style={{ fontSize: 10, color: C.muted }}>
            {cooked == null
              ? "not stated"
              : cooked === 0
                ? "fresh"
                : `cooked ${cooked}/10`}
            {cooked > 0 && grip && (() => {
              // Report the multiplier ACTUALLY applied (fixed manual
              // scaling — see cookedScaling.capacityMultiplier). The old
              // label computed exp(-β·cooked) directly and advertised
              // a discount that was never applied while scaling was
              // disabled (July 2026).
              const mult = loadMultiplier;
              const pct = Math.round((1 - mult) * 100);
              if (pct < 1) return null;
              return (
                <span style={{ marginLeft: 6, color: C.purple, fontStyle: "italic" }}>
                  · load reduced {pct}%
                </span>
              );
            })()}
          </div>
        </div>
        <input
          type="range" min={0} max={10} step={1}
          value={cooked ?? 0}
          onChange={e => {
            onCookedChange?.(Number(e.target.value));
          }}
          style={{
            flex: "1 1 140px", minWidth: 0,
            accentColor: C.orange,
          }}
          aria-label="Cookedness (0 fresh, 10 wrecked)"
        />
        {cooked != null && (
          <button
            onClick={() => onCookedChange?.(null)}
            style={{
              flex: "0 0 auto", fontSize: 10, padding: "2px 8px",
              borderRadius: 4, border: `1px solid ${C.border}`,
              background: "transparent", color: C.muted, cursor: "pointer",
            }}
            title="Clear — record no opinion for this session"
          >clear</button>
        )}
      </div>

      {cooked > 0 && (
        <div role="group" aria-label="Adjust load for fatigue" style={{ marginBottom: 16 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
            {[{ adjust: false, label: "Keep recommended load" }, { adjust: true, label: "Adjust load accordingly" }].map(option => (
              <button key={option.label} type="button" aria-pressed={adjustLoadForFatigue === option.adjust}
                onClick={() => onAdjustLoadChange?.(option.adjust)}
                style={{ minHeight: 48, padding: "10px 12px", borderRadius: 10, fontSize: 14, fontWeight: 600,
                  cursor: "pointer", color: C.text,
                  background: adjustLoadForFatigue === option.adjust ? C.blue + "25" : C.bg,
                  border: `2px solid ${adjustLoadForFatigue === option.adjust ? C.blue : C.border}` }}>
                {option.label}
              </button>
            ))}
          </div>
          <div style={{ marginTop: 8, color: C.muted, fontSize: 12, lineHeight: 1.5 }}>
            {adjustLoadForFatigue
              ? `Fatigue recorded. Today's load is reduced by ${Math.round((1 - loadMultiplier) * 100)}%.`
              : "Fatigue recorded. Your recommended load stays the same."}
          </div>
        </div>
      )}

      {/* The climb log's suggestion. Offered, never applied on its
          own — tapping "apply" is what makes it the user's answer.
          Shown whenever there's climb-log signal for today or
          yesterday, including after the user has set their own value,
          so the two numbers can be compared. */}
      {cookedSuggestion && cookedSuggestion.cooked > 0 && (
        <div style={{
          fontSize: 10, color: C.muted, margin: "-6px 2px 12px",
          lineHeight: 1.4, fontStyle: "italic",
        }}>
          Climb log suggests <b style={{ color: C.orange }}>{cookedSuggestion.cooked}/10</b>
          {" — "}
          {cookedSuggestion.todayFatigue != null
            ? `${cookedSuggestion.nClimbsToday} climb${cookedSuggestion.nClimbsToday === 1 ? "" : "s"} logged today`
              + (cookedSuggestion.nAttemptsToday > cookedSuggestion.nClimbsToday
                  ? ` over ${cookedSuggestion.nAttemptsToday} attempts` : "")
            : "no climbs today"}
          {cookedSuggestion.yesterdayFatigue != null && " + yesterday's session"}
          {cooked !== cookedSuggestion.cooked && (
            <button
              onClick={() => onCookedChange?.(cookedSuggestion.cooked)}
              style={{
                background: "none", border: "none", color: C.orange,
                fontSize: 10, cursor: "pointer", padding: 0, marginLeft: 6,
                textDecoration: "underline", fontStyle: "normal",
              }}
            >apply</button>
          )}
        </div>
      )}

      {/* Override indicator — shows up when the user has selected a tile
          other than the recommended one. Click to revert. */}
      {isOverridden && (
        <div style={{ marginBottom: 10, fontSize: 11, color: C.muted, textAlign: "center" }}>
          overriding the recommendation ({rec.zone.replace(/_/g, " ")} →{" "}
          {isPeakTest
            ? "peak test"
            : `${activeZone.replace(/_/g, " ")} ${activeT}s`}) ·{" "}
          <button
            onClick={() => {
              setOverrideZone(null);
            }}
            style={{ background: "none", border: "none", color: C.purple, cursor: "pointer", fontSize: 11, padding: 0, textDecoration: "underline" }}
          >back to recommended</button>
        </div>
      )}


      {/* (Hangs + Rest sliders removed June 2026 — protocol-driven;
          see the comment at the reps/rest derivation above.) */}

      {/* Start sits directly under today's plan, above the list of
          alternatives, so it is reachable without scrolling past them. */}
      {hand === 'Both' && <p style={{ fontSize: 12, color: C.muted, marginTop: 16 }}>
        Today starts with your {startingHandForDay(history, readinessDate) === 'L' ? 'left' : 'right'} hand.
      </p>}
      {plannerFooter}

      {/* Five full-width training choices. Tap any tile to override the
          recommended pick for this session; the active session block
          above updates immediately to reflect the new target T and
          load. The recommended tile gets a ★ + double-strength border;
          the active (selected) tile gets the bright background tint.
          Loads on every tile reflect the RPE slider's per-zone scale-
          down so the user sees the trade-off across the full curve.
          Peak measurements are available in warmup. */}
      <><div style={{ fontSize: 12, fontWeight: 600, color: C.muted, margin: "24px 0 10px" }}>Choose a different session</div>
      <div className="session-choice-grid">
        {rows.filter(r => TRAINING_ZONE_KEYS.includes(r.key)).map(r => {
          // Tile is "active" only when it's the user's override pick.
          // When no override is in effect, the Recommended button above
          // is the active selection — even though that pick lives in
          // the same zone as one of these tiles, the two represent
          // different things: the Recommended button shows the
          // continuous-engine T (e.g. 50s with curve-fitted load), the
          // matching tile keeps its earned ladder, or uses the zone's
          // reference time when new. Highlighting both would imply they're
          // interchangeable, which they aren't.
          const isActive = isZoneOverridden && !isPeakTest && r.key === activeZone;
          const isRec = r.key === recommendedZone;
          const dim = r.reliability === "extrapolation";
          const deferred = Boolean(r.deferredReason);
          const progression = ladderLimitLabel(r.ladder) || (r.fatigueMod < 1 && "adjusted for fatigue")
            || (r.ladder?.decision === 'recalibrate_up' && !overshootRaisedHands(r.ladder, r.base).length
              ? 'hold target' : progressionLabel(r.ladder?.decision));
          const scalePct = r.fatigueMod < 0.999 ? Math.round((1 - r.fatigueMod) * 100) : 0;
          return (
            <button
              key={r.key}
              disabled={deferred}
              aria-label={`Train ${r.label} at ${r.T} seconds`}
              aria-pressed={isActive}
              onClick={() => {
                if (!deferred) {
                  setOverrideZone(r.key);
                }
              }}
              title={deferred ? `Complete the ${r.deferredReason.replace("after ", "")} first` : undefined}
              style={{
                textAlign: "left", cursor: deferred ? "default" : "pointer", font: "inherit", minWidth: 0,
                padding: "var(--session-choice-padding, 10px 12px)", borderRadius: 8,
                background: isActive ? r.color + "22" : C.bg,
                border: isActive
                  ? `2px solid ${r.color}`
                  : `1px solid ${C.border}`,
                opacity: deferred ? 0.35 : dim ? 0.55 : 1,
                // Compensate the active border thickness so tiles stay aligned
                margin: isActive ? 0 : 1,
              }}
            >
              <div className="session-choice-heading">
                <div style={{ fontSize: "var(--session-choice-label-size, 11px)", fontWeight: 700, color: r.color }}>
                  {r.emoji} {r.label}
                  {isRec && (
                    <span style={{ marginLeft: 4, fontSize: "var(--session-choice-meta-size, 9px)", color: C.muted, fontWeight: 500 }}>★</span>
                  )}
                </div>
                <div style={{ fontSize: "var(--session-choice-meta-size, 10px)", color: C.muted }}>
                  {scalePct > 0 && <span style={{ marginRight: 6, color: C.orange }}>−{scalePct}%</span>}
                  <span style={{ fontSize: "var(--session-choice-duration-size, 18px)", fontWeight: 700, color: C.text, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                    {r.T}s
                  </span>
                  {r.reps && <span style={{ display: "block" }}>{r.reps} reps · {progression}</span>}
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: "var(--session-choice-meta-size, 9px)", color: C.muted, textTransform: "uppercase", letterSpacing: 0.5 }}>L</div>
                  <div style={{ fontSize: "var(--session-choice-value-size, 18px)", fontWeight: 800, color: C.blue, lineHeight: 1 }}>
                    {r.L != null ? fmtW(r.L, unit) : "—"}
                  </div>
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: "var(--session-choice-meta-size, 9px)", color: C.muted, textTransform: "uppercase", letterSpacing: 0.5 }}>R</div>
                  <div style={{ fontSize: "var(--session-choice-value-size, 18px)", fontWeight: 800, color: C.blue, lineHeight: 1 }}>
                    {r.R != null ? fmtW(r.R, unit) : "—"}
                  </div>
                </div>
              </div>
              {r.uncertainTimeHands?.length > 0 && <div style={{ fontSize: 12, color: C.muted, marginTop: 8 }}>
                {r.uncertainTimeHands.join(" / ")}: Starting load · hold time uncertain. More fresh measurements are needed to distinguish these durations.
              </div>}
              {deferred ? (
                <div style={{ fontSize: "var(--session-choice-meta-size, 9px)", color: C.muted, marginTop: 4, fontStyle: "italic" }}>
                  {r.deferredReason}
                </div>
              ) : r.reliability === "extrapolation" && (
                <div style={{ fontSize: "var(--session-choice-meta-size, 9px)", color: C.muted, marginTop: 4, fontStyle: "italic" }}>
                  {r.extrapFloored ? `Load floor · unsupported beyond ${r.extrapolationBoundaryS}s` : "extrapolating"}
                </div>
              )}
            </button>
          );
        })}
      </div>
      {isPeakTest && <div style={{ fontSize: 12, color: C.muted, lineHeight: 1.5, marginTop: 12 }}>
        Build force smoothly. Pull as hard as you can for {MAX_TEST_TARGET_S}s, then release.
        {" "}Alternate hands for three rounds. Records peak force; no target load or failure rep.
      </div>}
      </>
    </Card>
  );
}
