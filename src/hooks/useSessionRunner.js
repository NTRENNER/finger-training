import { includeRedoAttempts, recordedRedoAttempts } from '../model/repRedo.js';
import { displayedRepTime } from '../model/pullMeasurement.js';
import { betaEligibility } from '../model/betaEligibility.js';
import { startingHandForDay, otherHand, handOrderMetadata } from '../model/handOrder.js';
// ──────────────────────────────────────────────────────────────
// useSessionRunner — in-workout finite state machine
// ──────────────────────────────────────────────────────────────
// Owns everything the user sees once they hit "Start Session" —
// the rep counter, the phase machine that drives which view
// renders, and all the callbacks the active-session views call on
// rep completion / rest finish / abort. Fatigue is post-hoc only
// now (see model/fatigue.js + prescription.js freshMap); the
// runtime accumulator was retired in May 2026.
//
// State machine phases:
//   idle          — pre-session, SetupView is rendered
//   offset_prompt — no-Tindeq only: ask once whether to apply the
//                   manual-timing 2s offset before the first rep
//   rep_ready     — show "Start Rep" button (manual mode) or arm
//                   auto-detect (BLE mode)
//   rep_active    — rep in progress
//   resting       — countdown between reps
//   switch_hands  — Both-mode prompt to swap to the other hand
//   between_sets  — break before the next set, explicit ready
//   done          — SessionSummaryView is rendered
//
// One set is the ordinary recommendation. Voluntary additional sets can
// follow from the summary; set_num identifies them without admitting them
// to fresh-capacity fitting or ordinary ladder advancement.
//
// Multi-set machinery removed in commit C; alternating-hand mode
// (interleave L↔R within a set, restTime ≥ targetTime trigger)
// removed in the follow-up — with the flat 20s rest the efficiency
// gain from interleaving is minimal, and "do all your L hangs,
// then all your R hangs" is simpler to reason about. config now
// equals rawConfig (no derived fields).
//
// Inputs:
//   history         — the rep array (for the level-up check)
//   freshMap        — fatigue-adjusted load lookup (for startSession's
//                     prescription chain)
//   threeExpPriors  — three-exp per-grip priors (same)
//   addReps         — callback to push the new rep into history
//   tindeqConnected — whether to land on rep_ready vs rep_active
//                     after rest (BLE mode arms auto-detect; manual
//                     mode auto-starts the countdown)
//   onSessionStart  — fires after startSession() so App can switch
//                     tabs back to Train

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { today, uid, uuid, nowISO } from "../util.js";
import { calcLevel } from "../model/levels.js";
import { sessionAwards } from "../model/sessionAwards.js";
import { zoneOf } from "../model/zones.js";
// Runtime fatigue accumulator was retired — no view ever consumed it
// and the historical pipeline (freshMap / three-exp fit / prescription
// anchor) handles every analysis-time fatigue concern. fatigueDose +
// fatigueAfterRest still live in src/model/fatigue.js and are used
// post-hoc by the freshMap builder.
import {
  isShortfall,
  limitPlannedLoad,
  plannedLoadBounds,
  prescription,
  suggestWeight,
} from "../model/prescription.js";
import { usePreparedPredictions } from './usePreparedPredictions.js';
import { preparePrediction, completePrediction } from '../model/predictionTracking.js';
import { sessionAdjustment } from "../model/cookedScaling.js";
import { MAX_OPTIONAL_SETS, isSetComplete } from "../model/setRecommendation.js";
import { snapshotVolumePlan, isVolumeSetComplete } from "../model/volumeSession.js";
import { saveSessionSnapshot, readSessionSnapshot, clearSessionSnapshot } from "../lib/sessionResume.js";
import { buildMixedLoadModel, prepareMixedPrediction, completeMixedPrediction } from '../model/mixedLoadPrediction.js';
import { mixedReadinessModel, prepareAdaptiveMixedPrediction, mixedLoadProtocolFields } from '../model/mixedLoadPrescription.js';
import { MAX_TEST_ATTEMPTS, MAX_TEST_REST_S, MAX_TEST_TARGET_S } from '../model/peakForce.js';
import { MIXED_DOMAIN_ID, MIXED_DOMAIN_REST_S, mixedDomainSteps, validMixedDomainPlan } from '../model/mixedDomain.js';
import { PLAN_DEFAULTS, isCurrentPlan } from "../lib/sessionConfig.js";

// Manual-timing offset (June 2026): non-Tindeq users tap Done a beat
// after they actually fail. When they opt in at session start, they
// count "1-2" after failure and we subtract this fixed offset so the
// recorded hold matches the real failure time. Tindeq sessions never
// use it (auto-detect captures the release precisely). The floor keeps
// a very short hold from recording as zero/negative.
const MANUAL_OFFSET_S = 2;
const MIN_HOLD_S = 0.5;

export function useSessionRunner({
  history,
  freshMap,
  threeExpPriors,
  addReps,
  updateRep = null,
  tindeqConnected,
  onSessionStart,
}) {
  // ── Session config (see comment at top) ─────────────────────
  // One set by default. Users may select more; Volume Beta separately fixes two.
  const [rawConfig, setConfig] = useState(() => ({
    hand:       "Both",
    grip:       "",
    ...PLAN_DEFAULTS,
    // Pre-workout cookedness scalar (0–10), or null for "not stated".
    // Set by the SessionPlanCard slider, and ONLY by the user touching
    // it. The default is null rather than 0 because 0 is a claim —
    // "I was fresh" — and until September 2026 every untouched session
    // filed that claim on the athlete's behalf, alongside a climb-log
    // suggestion that auto-filled the slider and was saved as a
    // self-report. Both are gone. Null scales nothing (capacityMultiplier
    // returns 1.0). The applied adjustment is saved on this session.
    cooked: null,
    adjustLoadForFatigue: false,
  }));

  // No derived fields anymore — config is rawConfig.
  const config = rawConfig;

  // ── Phase machine + per-rep counters ──────────────────────
  // Additional sets retain their set number and never become fresh openers.
  const [phase,       setPhase]       = useState("idle");
  const [currentSet,  setCurrentSet]  = useState(1);
  const [currentRep,  setCurrentRep]  = useState(0);
  const [sessionReps, setSessionReps] = useState([]);
  const [sessionId,        setSessionId]        = useState("");
  // Pre-session history snapshot for level-up detection (fixed
  // 2026-07-01): handleRepDone pushes each rep into `history` via
  // addReps as it lands, so by finishSession the "old" history
  // already contains this session's reps 1..N-1 — at the same
  // (possibly PR) load, since load is constant within a set.
  // calcLevel is max-load based, so oldLevel === newLevel for any
  // session with ≥2 reps and the Level Up celebration could
  // essentially never fire. Snapshot at startSession instead. A ref,
  // not state: it must not retrigger effects and is only read once.
  const preSessionHistoryRef = useRef(null);
  const sessionAdjustmentRef = useRef(null);
  const sessionPrescriptionRef = useRef({});
  const sessionDecisionRef = useRef(null);
  const retryRecordRef = useRef(null);
  const [retryTargetKg, setRetryTargetKg] = useState(null);
  const volumePlanRef = useRef(null);
  const lastActivityByHandRef = useRef({});
  const [setRestStartedAtMs, setSetRestStartedAtMs] = useState(null);
  const [setRestSeconds, setSetRestSeconds] = useState(300);
  const [setOpeningRestS, setSetOpeningRestS] = useState(300);
  const [setRestHand, setSetRestHand] = useState(null);
  const [setRestSource, setSetRestSource] = useState(null);
  const mixedModelsRef = useRef({});
  const [sessionStartedAt, setSessionStartedAt] = useState("");
  // Session-anchored local date (YYYY-MM-DD), captured once at
  // startSession. Every rep in the session is stamped with THIS,
  // not today() at each rep-completion. A session that crosses local
  // midnight (e.g. a late-evening hang past 12) otherwise had its
  // later reps stamped with the next day and split across two
  // History entries (Nathan's 2026-07-12 Crusher session, July 2026).
  const [sessionDate, setSessionDate] = useState("");
  const [baseRefWeights,   setRefWeights]        = useState({});
  const [lastRepResult, setLastRepResult] = useState(null);
  const [leveledUp,   setLeveledUp]   = useState(false);
  const [newLevel,    setNewLevel]    = useState(1);
  const [awards,      setAwards]      = useState([]);
  const firstHandRef = useRef("L");
  const [activeHand,  setActiveHand]  = useState("L"); // tracks current hand in Both mode
  // Per-session manual-timing offset opt-in (see MANUAL_OFFSET_S).
  // Chosen at session start via the offset_prompt phase; false until
  // chosen, and irrelevant when a Tindeq is driving the timing.
  const [manualOffset, setManualOffset] = useState(false);
  const predictionModelsRef = useRef({});
  const preparedModels = usePreparedPredictions(history, config, phase === "idle");
  const mixed = config.mixedDomainPlan?.id === MIXED_DOMAIN_ID;
  const currentStep = mixedDomainSteps(config.mixedDomainPlan, activeHand)[currentRep];
  const mixedPrefix = useMemo(() => sessionReps.filter(r => r.hand === activeHand), [sessionReps, activeHand]);
  const mixedRestS = currentSet > 1 && currentRep === 0 ? setOpeningRestS : config.restTime;
  const adaptivePredictions = useMemo(() => {
    if (!mixed || !config.mixedDomainPlan.adjustLoads) return {};
    const multiplier = sessionAdjustmentRef.current?.applied_multiplier ?? 1;
    return Object.fromEntries(['L', 'R'].map(h => {
      const step = mixedDomainSteps(config.mixedDomainPlan, h)[currentRep];
      return [h, step ? prepareAdaptiveMixedPrediction(mixedModelsRef.current[h],
        sessionReps.filter(r => r.hand === h), {
          baselineKg: (step.loadByHand[h] ?? 0) * multiplier,
          targetTime: step.targetTime, plannedRestS: mixedRestS,
        }) : null];
    }));
  }, [mixed, config.mixedDomainPlan, mixedRestS, currentRep, sessionReps]);
  const refWeights = useMemo(() => {
    if (!mixed) return baseRefWeights;
    const multiplier = sessionAdjustmentRef.current?.applied_multiplier ?? 1;
    return Object.fromEntries(['L', 'R'].map(h => [h,
      adaptivePredictions[h]?.load_kg ??
      (mixedDomainSteps(config.mixedDomainPlan, h)[currentRep]?.loadByHand[h] ?? 0) * multiplier]));
  }, [mixed, config.mixedDomainPlan, currentRep, baseRefWeights, adaptivePredictions]);

  // Prepared during rest and stable through the pull. Upcoming rest is planned;
  // completed earlier rests are measured. Actual next rest is scored afterward.
  const mixedPrediction = useMemo(() => mixed
    ? adaptivePredictions[activeHand] ?? prepareMixedPrediction(mixedModelsRef.current[activeHand], mixedPrefix,
      suggestWeight(refWeights[activeHand], 0), mixedRestS)
    : null, [mixed, activeHand, mixedPrefix, refWeights, mixedRestS, adaptivePredictions]);
  const activeRepConfig = mixed && currentStep
    ? { ...config, goal: currentStep.zone, targetTime: currentStep.targetTime, mixedDomainRep: currentRep + 1,
      mixedLoadAdjustment: mixedPrediction?.adjustment }
    : config;

  const regularPrediction = useMemo(() => !mixed && !config.peakTest && currentSet === 1
    ? preparePrediction(predictionModelsRef.current[activeHand], mixedPrefix, {
      loadKg: suggestWeight(refWeights[activeHand], 0), target: config.targetTime,
      rest: config.restTime, preparedAt: nowISO(),
    }) : null, [mixed, config.peakTest, currentSet, activeHand, mixedPrefix, refWeights, config.targetTime, config.restTime]);

  // (sMax memos retired with the runtime fatigue accumulator — they
  // were the only consumer. Per-grip baseline data is still available
  // through model/levels.js for any future runtime feature that needs it.)

  // ── Start session ──────────────────────────────────────
  // The card supplies the selection and its in-memory context. Validate
  // before touching any session state. A stale preview goes back to Setup
  // for review. Direct callers (including peak tests) may also pass a preset.
  const startSession = useCallback((override, pending) => {
    let cfg = override?.grip ? override : config;
    const startedDay = today();
    if (pending && !isCurrentPlan(pending, cfg, history, startedDay)) return false;
    if (cfg.decision?.grip && cfg.decision.grip !== cfg.grip) cfg = { ...cfg, ...PLAN_DEFAULTS };
    // Recheck at start: an old preview or restored config cannot bypass access.
    if ((cfg.mixedDomainPlan || cfg.volumePlan) && !betaEligibility(history, startedDay, cfg.grip).eligible) return false;
    const volumePlan = !cfg.mixedDomainPlan && !cfg.peakTest
      ? snapshotVolumePlan(cfg.volumePlan, startedDay) : null;
    cfg = { ...cfg, volumePlan, plannedSets: volumePlan ? 2 : cfg.peakTest ? 1
      : Number.isInteger(cfg.plannedSets) ? Math.max(1, Math.min(MAX_OPTIONAL_SETS, cfg.plannedSets)) : 1 };
    if (cfg.peakTest && !cfg.mixedDomainPlan) {
      cfg = { ...cfg, goal: 'max_strength', targetTime: MAX_TEST_TARGET_S,
        repsPerSet: MAX_TEST_ATTEMPTS, restTime: MAX_TEST_REST_S,
        ladderLoadByHand: null, plannedLoadByHand: null };
    }
    if (cfg.mixedDomainPlan) {
      const hands = cfg.hand === 'Both' ? ['L', 'R'] : [cfg.hand];
      if (!validMixedDomainPlan(cfg.mixedDomainPlan, hands)) return false;
      const plan = JSON.parse(JSON.stringify(cfg.mixedDomainPlan));
      // Adaptive targets can only decrease these frozen references.
      for (const step of plan.steps) {
        for (const h of hands) {
          const kg = step.loadByHand[h];
          const base = limitPlannedLoad(kg, plannedLoadBounds(history, h, cfg.grip, step.targetTime));
          if (!base || (pending && base !== kg)) return false;
          step.loadByHand[h] = base;
        }
      }
      cfg = { ...cfg, peakTest: false, mixedDomainPlan: plan, goal: plan.steps[0].zone,
        targetTime: plan.steps[0].targetTime, repsPerSet: 5, restTime: MIXED_DOMAIN_REST_S,
        ladderLoadByHand: null, plannedLoadByHand: plan.steps[0].loadByHand };
    }
    // A missing hand is part of the displayed plan. Never turn a dash
    // into a prescription on Start. A direct preset with no plan can use
    // the same qualified prescription chain as the card.
    const selection = cfg.ladderLoadByHand ?? cfg.plannedLoadByHand;
    const needsPrescription = !pending && !selection && !cfg.decision && !cfg.peakTest;
    const adjustment = sessionAdjustment(cfg.cooked, cfg.adjustLoadForFatigue === true);
    const fatigueMod = adjustment.applied_multiplier;
    const rw = {};
    const originalLoads = {};
    for (const h of ["L", "R"]) {
      const kg = needsPrescription
        ? prescription(history, h, cfg.grip, cfg.targetTime, { freshMap, threeExpPriors })?.value
        : selection?.[h];
      const bounds = kg > 0 ? plannedLoadBounds(history, h, cfg.grip, cfg.targetTime) : null;
      const base = limitPlannedLoad(kg, bounds);
      if (pending && base !== (kg ?? null)) return false;
      if (base != null) originalLoads[h] = base;
      rw[h] = base == null ? null : limitPlannedLoad(base * fatigueMod, bounds);
    }
    const startLoads = byHand => Object.fromEntries(['L', 'R']
      .filter(h => byHand[h] > 0).map(h => [h, Math.round(byHand[h] * 10) / 10]));
    // Direct presets are checked too. Keep their selection, the frozen
    // decision and the prescription in agreement if a ceiling intervened.
    if (!pending && selection) {
      const field = cfg.ladderLoadByHand ? 'ladderLoadByHand' : 'plannedLoadByHand';
      cfg = { ...cfg, [field]: originalLoads };
      if (cfg.decision?.selected) {
        cfg.decision = { ...cfg.decision,
          selected: { ...cfg.decision.selected, load_by_hand: startLoads(originalLoads) } };
      }
    }
    volumePlanRef.current = volumePlan;
    sessionAdjustmentRef.current = adjustment;
    lastActivityByHandRef.current = {};
    setSetRestStartedAtMs(null);
    setSetRestHand(null);
    setSetRestSource(null);
    setConfig(cfg);
    const sid = uid();
    // Freeze what this ordinary session intended before any outcomes arrive.
    // Optional sets retain the same plan; edits to actual reps cannot rewrite it.
    sessionPrescriptionRef.current = !cfg.mixedDomainPlan && !cfg.peakTest
      ? Object.fromEntries(['L', 'R'].map(h => [h, {
        version: 1, target_duration_s: cfg.targetTime, reps_per_set: cfg.repsPerSet,
        rest_s: cfg.restTime, hand_mode: cfg.hand,
        load_kg: Math.round((rw[h] || 0) * 10) / 10,
        ...(originalLoads[h] > 0 ? { base_load_kg: originalLoads[h] } : {}),
      }])) : {};
    // Anchor the session's local date ONCE, here at start. Reused for
    // daily_state and stamped on every rep so the whole session stays
    // on the day it began even if it runs past local midnight.
    firstHandRef.current = cfg.hand === 'Both' ? startingHandForDay(history, startedDay) : cfg.hand;
    mixedModelsRef.current = cfg.mixedDomainPlan ? Object.fromEntries(
      (cfg.hand === 'Both' ? ['L', 'R'] : [cfg.hand]).map(h =>
        [h, cfg.mixedDomainPlan.adjustLoads
          ? mixedReadinessModel(buildMixedLoadModel(history, cfg.grip, h, startedDay), fatigueMod)
          : buildMixedLoadModel(history, cfg.grip, h, startedDay)])) : {};
    predictionModelsRef.current = !cfg.mixedDomainPlan && !cfg.peakTest
      ? preparedModels(cfg, startedDay) : {};
    // A stated rating belongs to this session only (session_cooked and
    // session_adjustment on its reps). It is not written as the day's
    // rating: a fresh warm-up and a cooked session after climbing on the
    // same day must keep separate ratings.
    const startedAt = nowISO();
    // Freeze the plan card's decision record (model/decisionLog.js) with the
    // loads this session actually started from. Copied onto every rep.
    sessionDecisionRef.current = cfg.decision ? JSON.parse(JSON.stringify({
      ...cfg.decision, started_at: startedAt, session_date: startedDay, hand_mode: cfg.hand,
      base_load_by_hand: startLoads(originalLoads), applied_load_by_hand: startLoads(rw),
      applied_multiplier: fatigueMod,
    })) : null;
    preSessionHistoryRef.current = history;  // freeze pre-session view for level-up detection
    repDoneLockRef.current = false;   // arm rep-done for the first rep
    setSessionId(sid);
    setSessionStartedAt(startedAt);
    setSessionDate(startedDay);
    setRefWeights(rw);
    setSessionReps([]);
    retryRecordRef.current = null;
    setRetryTargetKg(null);
    setCurrentSet(1);
    setCurrentRep(0);
    setLeveledUp(false);
    setAwards([]);
    setLastRepResult(null);
    setActiveHand(cfg.hand === "Both" ? firstHandRef.current : cfg.hand);
    setManualOffset(false);
    // No Tindeq → ask once whether to apply the 2s manual-timing offset
    // before the first rep. Tindeq sessions skip straight into the rep
    // flow (auto-detect handles timing precisely).
    setPhase(tindeqConnected ? "rep_ready" : "offset_prompt");
    onSessionStart?.();
  }, [history, config, freshMap, threeExpPriors, onSessionStart, tindeqConnected, preparedModels]);

  // Resolve the offset_prompt phase: store the per-session choice and
  // enter the rep flow.
  const chooseOffset = useCallback((enabled) => {
    setManualOffset(!!enabled);
    setPhase("rep_ready");
  }, []);

  // Forward-declared so handleRepDone can call it before its
  // own useCallback identity is materialised.
  const finishSession = useCallback((allReps) => {
    // A redo the athlete never retried stays marked disputed; it must not
    // claim the next recorded rep (for example the first rep of an added set).
    retryRecordRef.current = null;
    setRetryTargetKg(null);
    // Check for level up
    const hands = config.hand === "Both" ? ["L","R"] : [config.hand];
    let leveled = false;
    let maxNewLevel = 1;
    // Zone bucket of the prescribed T — the level cell this session
    // contributes to. See model/levels.js for the curve-trust grouping.
    const zone = zoneOf(config.targetTime);
    // Level-up compares against the PRE-session snapshot (see
    // preSessionHistoryRef) — `history` here already contains this
    // session's earlier reps, which used to mask the level change.
    const before = preSessionHistoryRef.current ?? history;
    for (const h of hands) {
      const combined = [...before, ...allReps.filter(r => r.hand === h || r.hand === "B")];
      const oldLevel = calcLevel(before, h, config.grip, zone);
      const newLvl   = calcLevel(combined, h, config.grip, zone);
      if (newLvl > oldLevel) { leveled = true; maxNewLevel = Math.max(maxNewLevel, newLvl); }
    }
    setLeveledUp(leveled);
    setNewLevel(maxNewLevel);
    // Curve, recommendation, last-time and recovery awards are judged on set
    // one. They stay on the summary after added sets, which are fatigued
    // work and cannot earn them. Awards must never block saving.
    let earned = [];
    const setOne = allReps.filter(r => (r.set_num ?? 1) === 1);
    if (!config.mixedDomainPlan && !config.peakTest && setOne.length) {
      try {
        earned = sessionAwards({ before, reps: setOne, grip: config.grip, targetTime: config.targetTime,
          hands, restSeconds: config.restTime ?? 20 }).filter(a => a.type !== "heaviest");
      } catch { earned = []; }
    }
    setAwards(earned);
    // Each session gets its own rating (2026-12-07). The finished session's
    // rating and load choice are already frozen in sessionAdjustmentRef, so
    // clear the plan card: the next block starts unrated, at the
    // recommended load, unless the athlete rates it again.
    setConfig(c => ({ ...c, cooked: null, adjustLoadForFatigue: false }));
    setPhase("done");
  }, [config, history]);

  const beginSetRest = useCallback((hand, fullSetBreak = false) => {
    const activity = lastActivityByHandRef.current;
    const origin = fullSetBreak
      ? Object.values(activity).reduce((last, item) => !last || item.transitionAtMs > last.transitionAtMs ? item : last, null)
      : activity[hand];
    setSetRestStartedAtMs(origin?.releaseAtMs ?? origin?.transitionAtMs ?? Date.now());
    setSetRestSource(origin?.source ?? 'estimated_transition');
    setSetRestSeconds(volumePlanRef.current?.rest_s ?? 300);
    setSetRestHand(hand);
    setPhase('between_sets');
  }, []);

  // Selecting multiple sets is already the athlete's decision to continue.
  // Queue the next set after both hands finish, with a full break measured
  // from the final hand's release. Never re-arm a rep until the rest is left.
  const queueNextSet = useCallback(() => {
    const nextHand = config.hand === 'Both' ? firstHandRef.current : config.hand;
    setCurrentSet(currentSet + 1);
    setCurrentRep(0);
    setActiveHand(nextHand);
    setLastRepResult(null);
    setLeveledUp(false);
    setAwards([]);
    setSetOpeningRestS(300);
    if (volumePlanRef.current || mixed || config.plannedSets > 1) {
      beginSetRest(nextHand, config.plannedSets > 1);
    } else setPhase(tindeqConnected ? 'rep_ready' : 'rep_active');
  }, [config.hand, config.plannedSets, currentSet, mixed, tindeqConnected, beginSetRest]);

  // Duplicate-event lock (June 2026 audit): a double-tapped Done
  // button or a doubled Tindeq release event called handleRepDone
  // twice for one physical rep. Each call minted a fresh UUID, so the
  // duplicate looked like a real rep locally — feeding the live
  // charts, the session summary, and double-advancing the rep counter
  // — until the cloud's workout-slot unique constraint collapsed it
  // on the next sync. A ref (not state) because the second call can
  // arrive in the same tick, before any re-render.
  //
  // RE-ARMING (fixed 2026-06-12): v1 cleared the lock only in
  // startSession and handleRestDone, on the WRONG assumption that the
  // switch-hands resume routed through handleRestDone. It doesn't —
  // App.js calls setPhase("rep_ready") directly from SwitchHandsView's
  // onReady — so the lock set by the LEFT hand's final rep was never
  // cleared and every RIGHT-hand rep completion was silently dropped
  // (rep timer ran in the view; no record, no rest phase — the
  // 2026-06-12 Crusher session lost its entire R set this way). The
  // phase effect below now clears the lock on ANY transition into a
  // rep-startable phase, so no arming path — present or future — can
  // be missed. The explicit clears in startSession/handleRestDone are
  // kept as belt-and-braces.
  const repDoneLockRef = useRef(false);
  useEffect(() => {
    if (phase === "rep_ready" || phase === "rep_active") {
      repDoneLockRef.current = false;
    }
  }, [phase]);

  // ── Handle rep completion ─────────────────────────────────
  const handleRepDone = useCallback(({ actualTime, avgForce, peakForce, failed = false, manualLoadKg = null, failureValid = true, endReason = "muscular_failure", forceRecording = null, startedAtMs = null, endedAtMs = null, loadProvenance = null, endSession = false }) => {
    if (config.peakTest) return; // PeakTestView owns peak-only recording and alternating rounds.
    if (repDoneLockRef.current) return;   // duplicate event for this rep — drop
    repDoneLockRef.current = true;
    const effectiveHand = config.hand === "Both" ? activeHand : config.hand;
    const retryRecord = retryRecordRef.current;
    // Timing describes this attempt alone; earlier disputed attempts only
    // add to the recorded work below.
    const attemptRecording = forceRecording;
    if (retryRecord) {
      forceRecording = includeRedoAttempts({ actualTime, avgForce, peakForce, forceRecording },
        recordedRedoAttempts(retryRecord), currentRep === 0).forceRecording;
    }

    // Weight is constant across the set — no within-set fatigue discount.
    // The rep-time curve (actual_time_s) is what reflects fatigue and feeds
    // the next session's prescription via the three-exp curve fit.
    const weight = (() => {
      const ws = [suggestWeight(refWeights[effectiveHand], 0)].filter(Boolean);
      return ws.length > 0 ? ws[0] : 0;
    })();

    // Apply the per-session manual-timing offset (non-Tindeq only): the
    // user counted "1-2" after failure before tapping Done, so the raw
    // elapsed overshoots real failure by ~2s. Floored so a very short
    // hold can't record as zero/negative.
    const adjTime = (manualOffset && !tindeqConnected && failureValid)
      ? Math.max(MIN_HOLD_S, actualTime - MANUAL_OFFSET_S)
      : actualTime;
    const roundedActual = Math.round(adjTime * 10) / 10;
    const measuredTiming = Number.isFinite(startedAtMs) && Number.isFinite(endedAtMs)
      && endedAtMs >= startedAtMs;
    const adjustedEnd = attemptRecording?.recording_stop_reason === 'release_not_observed' ? null : measuredTiming
      ? (attemptRecording?.activity?.ended_at_ms ?? endedAtMs) - (actualTime - adjTime) * 1000 : null;
    const previousRep = [...sessionReps].reverse().find(r => r.hand === effectiveHand);
    const previousEnd = previousRep?.rep_timing?.ended_at_ms;
    const activityStart = attemptRecording?.activity?.started_at_ms ?? startedAtMs;
    const betweenSet = currentSet > 1 && currentRep === 0;
    const setRestOrigin = betweenSet ? lastActivityByHandRef.current[effectiveHand] : null;
    const restEnd = betweenSet ? setRestOrigin?.releaseAtMs : previousEnd;
    const restBefore = measuredTiming && (currentRep > 0 || betweenSet) && Number.isFinite(restEnd)
      && activityStart >= restEnd ? (activityStart - restEnd) / 1000 : null;
    const provenance = loadProvenance || (avgForce > 0 ? "measured_force"
      : manualLoadKg > 0 ? "nominal_setting" : "prescription_only");
    // Nothing measured, nothing typed and no planned load: the hold's time is
    // real, but no load was recorded, so it is activity only until a load is
    // entered in History (audit 2026-12-11).
    const loadMissing = provenance === "prescription_only" && !(weight > 0);
    const repTargetTime = currentStep?.targetTime ?? config.targetTime;
    const adaptiveTargetOutcome = mixed && config.mixedDomainPlan.adjustLoads
      ? failureValid ? displayedRepTime(adjTime, forceRecording) >= repTargetTime ? 'met' : 'missed' : 'unconfirmed'
      : null;
    const derivedFailed = adaptiveTargetOutcome ? adaptiveTargetOutcome === 'missed'
      : mixed && currentRep > 0 ? false : failed || isShortfall(roundedActual, repTargetTime);
    const recordedForce = mixed ? { ...forceRecording,
      session_protocol: { id: MIXED_DOMAIN_ID, version: config.mixedDomainPlan.version, zone: currentStep.zone,
        opening_zone: config.mixedDomainPlan.steps[0].zone, position: currentRep + 1,
        role: currentSet === 1 && currentRep === 0 ? 'opening_hold' : 'fatigued_hold',
        ...(adaptiveTargetOutcome ? { target_outcome: adaptiveTargetOutcome } : {}),
        ...mixedLoadProtocolFields(config.mixedDomainPlan.adjustLoads, mixedPrediction?.adjustment, (currentSet - 1) * 5 + currentRep + 1) },
      ...(currentSet > 1 || currentRep > 0 ? { capacity_eligible: false } : {}),
    } : { ...forceRecording };
    if (loadMissing) Object.assign(recordedForce, { capacity_eligible: false, load_missing: true });
    recordedForce.workout_plan = { version: 1, sets: config.plannedSets,
      source: volumePlanRef.current ? 'volume_beta' : 'user_selected',
      ...(config.plannedSets > 1 ? { rest_policy: 'full_set_break' } : {}),
      ...(betweenSet ? { between_set_rest: { planned_s: volumePlanRef.current || mixed || config.plannedSets > 1 ? 300 : null,
        actual_s: restBefore, source: setRestOrigin?.source ?? 'unknown' } } : {}) };
    recordedForce.hand_order = handOrderMetadata(firstHandRef.current, sessionDate || today());
    if (volumePlanRef.current) {
      recordedForce.volume_beta = { ...volumePlanRef.current, rest_policy: 'full_set_break',
        ...(betweenSet ? { between_set_rest: {
          planned_s: volumePlanRef.current.rest_s, actual_s: restBefore,
          source: setRestOrigin?.source ?? 'unknown',
          estimated_s: setRestOrigin?.source === 'estimated_transition' && measuredTiming
            && activityStart >= setRestOrigin.transitionAtMs
            ? (activityStart - setRestOrigin.transitionAtMs) / 1000 : null,
        } } : {}),
      };
    }
    if (!mixed && sessionPrescriptionRef.current[effectiveHand]) {
      recordedForce.session_prescription = { ...sessionPrescriptionRef.current[effectiveHand] };
    }
    if (sessionDecisionRef.current) {
      recordedForce.decision = JSON.parse(JSON.stringify(sessionDecisionRef.current));
    }
    const roundedPrescribed = Math.round(weight * 10) / 10;
    const repRecord = {
      // Real UUID, not uid(): pushRep re-stamps non-UUID ids into the
      // cloud payload without writing back, so a uid() here meant
      // local id ≠ cloud id until the next reconcile — and id-based
      // updateRep/deleteRep calls silently matched 0 cloud rows.
      id:              retryRecord?.id ?? uuid(),
      date:            sessionDate || today(),
      grip:            config.grip,
      hand:            effectiveHand,
      target_duration: repTargetTime,
      // Prescribed (what the program suggested). Schema split in late
      // May 2026 — was `weight_kg`, which doubled as "what actually
      // happened" on reads. weight_kg is still set so legacy readers
      // (and any unsynced offline reads) keep working through the
      // transition; it'll be dropped in a follow-up commit once
      // every read site is confirmed using effectiveLoad's fallback chain.
      prescribed_load_kg: roundedPrescribed,
      weight_kg:          roundedPrescribed,
      // manual_load_kg = the live weight-override the user typed this
      // rep (kg). For a non-Tindeq session this is the ONLY record of what
      // they lifted — effectiveLoad reads avg_force_kg first (Tindeq), then
      // this. Was hardcoded null (July 2026 fix): the override box fed the
      // live color/auto-fail threshold but never reached the saved rep, so
      // manual users' reps persisted load=0 and every fit read zero. The
      // History rep editor's "Manual load" field still back-fills it later.
      // Store at ~0.001 kg precision, NOT 0.1 kg. In lbs mode a 0.1 kg
      // grid quantizes to ~0.22 lb steps, so a user with lb plates can't
      // land on a round weight — e.g. 20.0 lb snapped to 20.1 or 20.3
      // (Tom's bug, July 2026). Fine precision lets toDisp reproduce the
      // exact value they typed. Matches the History rep editor, which
      // already stores fromDisp(...) unrounded.
      manual_load_kg:     (Number.isFinite(manualLoadKg) && manualLoadKg > 0)
                            ? Math.round(manualLoadKg * 1000) / 1000
                            : null,
      rep_timing: { version: 1, started_at_ms: measuredTiming ? activityStart : null,
        ended_at_ms: adjustedEnd, rest_before_s: restBefore,
        ...(betweenSet ? { rest_planned_s: volumePlanRef.current || mixed || config.plannedSets > 1 ? 300 : null,
          rest_source: setRestOrigin?.source ?? 'unknown' } : {}),
        source: attemptRecording?.duration_basis === "elapsed_activity_estimate" ? "elapsed_activity_estimate"
          : measuredTiming ? (attemptRecording ? "device_aligned" : "manual_tap") : "unknown" },
      load_provenance: provenance,
      failure_valid: failureValid,
      end_reason: endReason,
      force_recording: recordedForce,
      actual_time_s:   roundedActual,
      avg_force_kg:    (isFinite(avgForce) && avgForce > 0 && avgForce < 500)
                         ? Math.round(avgForce * 10) / 10
                         : null,
      // Peak force from the Tindeq stream — the highest single
      // sample seen during the rep. Stored alongside avg_force_kg
      // so the user can see "I hit 38kg even though my average
      // was 24kg" — useful for power reps where peak is the metric
      // of interest. Same sanity range as avg.
      peak_force_kg:   (isFinite(peakForce) && peakForce > 0 && peakForce < 500)
                         ? Math.round(peakForce * 10) / 10
                         : null,
      set_num:         currentSet,
      rep_num:         currentRep + 1,
      rest_s:             config.restTime,
      session_id:         sessionId,
      // LEGACY FIELD — kept for backward compatibility with old
      // rep records and the existing Supabase schema. Under the
      // train-to-failure data model (May 2026) every rep ends in
      // physical failure regardless of how actual_time_s compares
      // to target_duration, so this flag no longer carries
      // information the model uses. The F-D fit, prescription
      // engine, coaching engine, and limiter all treat every rep
      // as a (T, F) data point and ignore `failed`. Still written
      // here so historic reads + the History view's per-rep edit
      // surface stay consistent.
      failed:             derivedFailed,
      session_started_at: sessionStartedAt || null,
      // perceived_rpe was the per-rep learning signal for the old
      // per-zone shrinkage model. Always null on new writes — column
      // preserved for back-compat with historical rows and the
      // History view's rep editor.
      perceived_rpe:      null,
      // Preserve what was reported and applied when this session began.
      session_cooked: sessionAdjustmentRef.current?.reported_cooked ?? null,
      session_adjustment: sessionAdjustmentRef.current,

    };

    if (mixedPrediction) {
      recordedForce.mixed_load_prediction = completeMixedPrediction(mixedPrediction, mixedPrefix, repRecord);
    }

    if (regularPrediction) {
      recordedForce.prediction_check = completePrediction(regularPrediction, mixedPrefix, repRecord);
    }

    setLastRepResult({
      actualTime: adjTime, avgForce, peakForce, failureValid, endReason,
      forceRecording: recordedForce, restBefore, loadProvenance: provenance,
      // Only a confirmed physical release can backdate the visible rest clock.
      // Interrupted/manual stops use completion time, never the capacity cutoff.
      restStartedAtMs: attemptRecording?.recording_stop_reason === 'release' && Number.isFinite(adjustedEnd)
        ? Math.min(Date.now(), adjustedEnd) : Date.now(),
      targetTime: repTargetTime,
    });
    setSessionReps(reps => [...reps, repRecord]);
    // Keep the physical last activity endpoint, not the earlier credited
    // capacity cutoff. Unknown release gets an explicitly estimated clock.
    {
      const measuredRelease = Number.isFinite(adjustedEnd)
        && (attemptRecording?.recording_stop_reason === 'release' || (!tindeqConnected && !attemptRecording));
      lastActivityByHandRef.current[effectiveHand] = {
        releaseAtMs: measuredRelease ? adjustedEnd : null,
        transitionAtMs: Date.now(),
        source: measuredRelease ? (attemptRecording ? 'device_release' : 'manual_tap') : 'estimated_transition',
      };
    }
    if (retryRecord) {
      Promise.resolve(updateRep(retryRecord, repRecord)).catch(() => {}); // write-ahead queue retains offline edits
      retryRecordRef.current = null;
      setRetryTargetKg(null);
    } else addReps([repRecord]);
    if (endSession) {
      finishSession([...sessionReps, repRecord]);
      return;
    }

    // (Runtime fatigue accumulator removed — was dead state, no view
    // consumed the value. The historical pipeline handles all fatigue
    // analysis via effectiveLoad → freshMap → three-exp fit.)

    // Finish the current set, or switch hands in Both-mode. The completed
    // summary can start a voluntary extra set with this same prescription.
    //
    // Alternating-hand interleaving (the legacy altMode) was removed
    // in the follow-up — with the flat 20s rest the efficiency gain
    // from interleaving is minimal. Both-mode now always does all
    // hangs on the primary hand, then switches to the other.
    const nextRep = currentRep + 1;
    if (nextRep >= config.repsPerSet) {
      // Set complete. In Both-mode, switch to the other hand for
      // its set; otherwise finish.
      if (config.hand === "Both" && activeHand === firstHandRef.current) {
        setCurrentRep(0);
        setActiveHand(otherHand(firstHandRef.current));
        setPhase("switch_hands");
      } else {
        const allReps = [...sessionReps, repRecord];
        const moreSelected = !config.peakTest && currentSet < config.plannedSets
          && isSetComplete({ sessionReps: allReps, config, setNum: currentSet })
          && (!volumePlanRef.current || isVolumeSetComplete(allReps, config, currentSet));
        if (moreSelected) queueNextSet();
        else finishSession(allReps);
      }
    } else {
      setCurrentRep(nextRep);
      setPhase("resting");
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, currentSet, currentRep, refWeights, sessionId, sessionStartedAt, sessionDate, sessionReps, addReps, activeHand, manualOffset, tindeqConnected, mixed, currentStep, mixedPrediction, mixedPrefix, regularPrediction, queueNextSet, updateRep]);

  const canRedoLastRep = typeof updateRep === 'function' && !mixed && !config.peakTest
    && ['resting', 'switch_hands', 'done', 'between_sets'].includes(phase)
    && sessionReps.length > 0;
  const handleRedoLastRep = useCallback(() => {
    if (!canRedoLastRep || retryRecordRef.current) return false;
    const rep = sessionReps.at(-1);
    retryRecordRef.current = rep;
    // Mark the disputed measurement immediately, even if the athlete leaves
    // before retrying. Keep its measured work and exact original UUID/slot.
    Promise.resolve(updateRep(rep, { failure_valid: false, end_reason: 'interrupted',
      force_recording: { ...rep.force_recording, capacity_eligible: false,
        recovery_eligible: false, redo_pending: true } })).catch(() => {});
    setSessionReps(rows => rows.filter(row => row.id !== rep.id));
    setCurrentSet(Number(rep.set_num) || 1);
    setCurrentRep(Number(rep.rep_num) - 1);
    setActiveHand(rep.hand);
    setRetryTargetKg(rep.manual_load_kg > 0 ? rep.manual_load_kg : null);
    setLastRepResult(null);
    setLeveledUp(false);
    setAwards([]);
    repDoneLockRef.current = false;
    setPhase('rep_ready');
    return true;
  }, [canRedoLastRep, sessionReps, updateRep]);

  const handleRestDone = useCallback(() => {
    repDoneLockRef.current = false;   // next rep armed — accept its completion
    // When Tindeq is connected, go to rep_ready so AutoRepSessionView can arm
    // auto-detection and wait for the next pull. When not connected, auto-start
    // the countdown so the user doesn't need to tap Start Rep.
    setPhase(tindeqConnected || mixed ? "rep_ready" : "rep_active");
  }, [tindeqConnected, mixed]);

  // RestView may wait for an unloaded check before starting its clock.
  // Persist that actual clock so reload cannot credit time spent blocked.
  const handleRestClockChange = useCallback((startedAtMs) => {
    setLastRepResult(result => !result || result.restStartedAtMs === startedAtMs
      ? result : { ...result, restStartedAtMs: startedAtMs });
  }, []);

  const handleSwitchHandsReady = useCallback(() => {
    if (phase !== 'switch_hands') return;
    if (currentSet > 1 && mixed && config.plannedSets <= 1) beginSetRest(activeHand);
    else setPhase('rep_ready');
  }, [phase, currentSet, activeHand, beginSetRest, mixed, config.plannedSets]);

  const handleSetRestDone = useCallback(() => {
    if (phase !== 'between_sets') return;
    setSetOpeningRestS(Math.max(0, (Date.now() - setRestStartedAtMs) / 1000));
    repDoneLockRef.current = false;
    // Even with a manual timer, reaching zero never starts a hold. The athlete
    // can finish early or extend rest; actual release-to-pull timing is saved.
    setPhase('rep_ready');
  }, [phase, setRestStartedAtMs]);

  // One set is the complete recommendation. Extra sets are voluntary,
  // launched from the completed-set summary, and deliberately have no
  // mandatory between-set timer for legacy unplanned ordinary additions.
  // Selected sets have already queued automatically; this handles additions
  // and an explicitly resumed completed-set summary.
  const handleNextSet = useCallback(() => {
    if (config.peakTest || phase !== "done" || currentSet >= MAX_OPTIONAL_SETS) return;
    if (mixed && !isSetComplete({ sessionReps, config, setNum: currentSet })) return;
    const volume = volumePlanRef.current;
    if (volume && (currentSet !== 1 || !isVolumeSetComplete(sessionReps, config, 1))) return;
    queueNextSet();
  }, [phase, currentSet, config, mixed, sessionReps, queueNextSet]);

  const handleAbort = useCallback(() => {
    // A queued set has no recorded work yet. Summarize the completed set,
    // so finishing during rest cannot count or skip a phantom second set.
    if (phase === 'between_sets' && !sessionReps.some(r => r.set_num === currentSet)) {
      setCurrentSet(Math.max(1, currentSet - 1));
    }
    if (sessionReps.length > 0) finishSession(sessionReps);
    else setPhase("idle");
  }, [phase, currentSet, sessionReps, finishSession]);

  // ── Resume after a reload (see lib/sessionResume.js) ─────────
  // Restore once, on mount, before anything is written back.
  const resumeCheckedRef = useRef(false);
  // True after resuming a session that was using the Tindeq, until it is
  // connected again or the athlete carries on without it.
  const [resumeWantsTindeq, setResumeWantsTindeq] = useState(false);
  useEffect(() => {
    if (resumeWantsTindeq && (tindeqConnected || phase === 'idle' || phase === 'done')) setResumeWantsTindeq(false);
  }, [resumeWantsTindeq, tindeqConnected, phase]);
  useEffect(() => {
    if (resumeCheckedRef.current) return;
    resumeCheckedRef.current = true;
    const snap = readSessionSnapshot(history, { todayYmd: today() });
    if (!snap) return;
    const ids = new Set(snap.repIds);
    if (snap.retryRecord) ids.add(snap.retryRecord.id);
    volumePlanRef.current = null;
    mixedModelsRef.current = {};
    predictionModelsRef.current = {};   // no leak-free rebuild is possible
    sessionAdjustmentRef.current = snap.sessionAdjustment;
    sessionPrescriptionRef.current = snap.sessionPrescription;
    sessionDecisionRef.current = snap.sessionDecision;
    lastActivityByHandRef.current = snap.lastActivityByHand || {};
    preSessionHistoryRef.current = history.filter(r => !ids.has(r.id));
    firstHandRef.current = snap.firstHand || snap.activeHand;
    retryRecordRef.current = snap.retryRecord ?? null;
    repDoneLockRef.current = false;
    setConfig(snap.config);
    setSessionId(snap.sessionId);
    setSessionStartedAt(snap.sessionStartedAt);
    setSessionDate(snap.sessionDate);
    setRefWeights(snap.refWeights || {});
    setSessionReps(snap.reps);
    setRetryTargetKg(snap.retryTargetKg ?? null);
    setCurrentSet(snap.currentSet);
    setCurrentRep(snap.currentRep);
    setActiveHand(snap.activeHand);
    setManualOffset(snap.manualOffset === true);
    setLastRepResult(snap.lastRepResult ?? null);
    setLeveledUp(false);
    setAwards([]);
    if (snap.phase === 'between_sets' && snap.setRest) {
      setSetRestStartedAtMs(snap.setRest.startedAtMs);
      setSetRestSeconds(snap.setRest.seconds);
      setSetOpeningRestS(snap.setRest.openingRestS);
      setSetRestHand(snap.setRest.hand);
      setSetRestSource(snap.setRest.source);
    }
    setResumeWantsTindeq(snap.tindeq === true && !tindeqConnected);
    setPhase(snap.phase === 'between_sets' && !snap.setRest ? 'rep_ready' : snap.phase);
    onSessionStart?.();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Save the session's place after every step; forget it once the session
  // ends. The first render is skipped so an idle start cannot erase a
  // snapshot before the restore above has read it.
  const sawActivePhaseRef = useRef(false);
  useEffect(() => {
    if (!resumeCheckedRef.current) return;
    if (phase === 'idle' || phase === 'done') {
      if (sawActivePhaseRef.current) clearSessionSnapshot();
      sawActivePhaseRef.current = false;
      return;
    }
    sawActivePhaseRef.current = true;
    const saved = saveSessionSnapshot({
      phase, config, sessionId, sessionStartedAt, sessionDate, refWeights: baseRefWeights,
      currentSet, currentRep, activeHand, firstHand: firstHandRef.current, manualOffset, sessionReps,
      retryRecord: retryRecordRef.current, retryTargetKg, lastRepResult,
      tindeqConnected, tindeqWanted: resumeWantsTindeq,
      sessionAdjustment: sessionAdjustmentRef.current, sessionPrescription: sessionPrescriptionRef.current,
      sessionDecision: sessionDecisionRef.current, lastActivityByHand: lastActivityByHandRef.current,
      setRest: phase === 'between_sets' ? { startedAtMs: setRestStartedAtMs, seconds: setRestSeconds,
        openingRestS: setOpeningRestS, hand: setRestHand, source: setRestSource } : null,
    });
    if (!saved) clearSessionSnapshot();
  }, [phase, config, sessionId, sessionStartedAt, sessionDate, baseRefWeights, currentSet, currentRep,
    activeHand, manualOffset, sessionReps, retryTargetKg, lastRepResult, tindeqConnected, resumeWantsTindeq, setRestStartedAtMs, setRestSeconds, setOpeningRestS, setRestHand, setRestSource]);

  // Normal sets retain their load; beta refWeights already points to the next hold.
  const nextWeight = useMemo(() => {
    if (phase !== "resting") return null;
    const hand = config.hand === "Both" ? activeHand : config.hand;
    return suggestWeight(refWeights[hand], 0);

  }, [phase, config.hand, refWeights, activeHand]);

  return {
    config, setConfig, activeRepConfig,
    phase, setPhase,
    currentSet,
    currentRep,
    sessionId, sessionStartedAt, refWeights,
    sessionReps, lastRepResult, retryTargetKg, canRedoLastRep, handleRedoLastRep,
    leveledUp, newLevel, awards,
    activeHand,
    nextWeight,
    startSession, chooseOffset, handleRepDone,
    handleRestDone, handleRestClockChange, handleNextSet, handleAbort,
    setRestStartedAtMs, setRestSeconds, setRestHand, setRestSource,
    handleSetRestDone, handleSwitchHandsReady,
    resumeWantsTindeq,
  };
}
