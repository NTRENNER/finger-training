import { SessionBoundary } from "../ui/ErrorBoundary.jsx";
import { displayedRepTime } from "../model/pullMeasurement.js";
import { mixedAdjustmentText } from '../model/mixedLoadPrescription.js';
import { HandCue } from './cards/HandCue.jsx';
import { finalizeDeviceActivity } from "../model/forceRecording.js";
import { RepResultDetails } from "./cards/RepResultDetails.jsx";
import { MIXED_DOMAIN_LABELS, isMixedDomainRep, mixedDomainMetadata } from '../model/mixedDomain.js';
import { creditedSeconds } from "./forceProtection.jsx";
// ──────────────────────────────────────────────────────────────
// ACTIVE-SESSION VIEWS
// ──────────────────────────────────────────────────────────────
// Everything the user sees once they hit "Start Session" — the
// big-timer / force-gauge active rep, the rest screen between
// reps, the switch-hands prompt in Both-mode, and the post-session
// summary. Plus the auto-detect Tindeq-driven flow
// (AutoRepSessionView) that replaces ActiveSessionView when BLE
// is connected. One set is recommended; optional extra sets start
// automatically after a five-minute break when selected at setup. Unplanned
// additions remain available from the completed-set summary.
//
// Coupling to App.js is only via props:
//   session    — { config, currentRep,
//                  sessionId, refWeights, activeHand }
//   tindeq     — the BLE hook return (connected, force, peak,
//                avg, tare, startMeasuring, stopMeasuring)
//   onRepDone, onAbort, onRestDone, etc. — App-side callbacks
//
// Plus the small primitives (BigTimer, ForceGauge, RepDots) used
// inside the flow. They're file-private since nothing outside this
// module renders them. Beeps come from the shared lib/beep.js.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { C } from "../ui/theme.js";
import { Card, Btn, Label, PageFrame } from "../ui/components.jsx";
import { fmtW, fmtTime, fmtDay, fromDisp, toDisp } from "../ui/format.js";
import { AWARD_THRESHOLDS, openingCurveComparison } from "../model/sessionAwards.js";
import { isOpenerRep, isSeedArtifactRep, sane } from "../model/load.js";
import { BigTimer, ForceGauge } from "./cards/LiveForceCard.jsx";
import { useCountdownBeeps } from "../hooks/useCountdownBeeps.js";
import { playBeep } from "../lib/beep.js";

import { suggestWeight } from "../model/prescription.js";
import { recordedPlanKg } from "../model/historyEntry.js";
import { levelTitle } from "../model/levels.js";
import { downloadCSV } from "../lib/csv.js";
import { buildRepCurveBundle, buildPhysModel, isComparableHold, previousRepTime } from "../model/repCurveData.js";
import { RepCurveChart } from "./cards/RepCurveChart.jsx";
import { buildRecoveryBundle } from "../model/recoveryDynamics.js";
import { RecoveryChart } from "./cards/RecoveryChart.jsx";
import { MAX_OPTIONAL_SETS, recommendAnotherSet, isSetComplete } from "../model/setRecommendation.js";
import { isVolumeSetComplete } from "../model/volumeSession.js";

// Small wrapper used by both ActiveSessionView and AutoRepSessionView
// (and SessionSummaryView) to render the live forecasted-vs-actual
// rep curve. Seeds the forecast from rep 1's actual hold if available,
// otherwise from the configured target_duration so the user sees the
// engine's prediction before they've moved.
function LiveRepCurveCard({
  history, config, currentSet = 1, activeHand, sessionReps, refWeights,
  unit = "lbs", embedded = false, showLegend = false,
}) {
  const handForLookup = config.hand === "Both" ? (activeHand || "L") : config.hand;
  const bundle = useMemo(() => {
    if (config.mixedDomainPlan) return null;
    const sameHandReps = (sessionReps || []).filter(r =>
      r.hand === handForLookup && (r.set_num ?? 1) === currentSet
    );
    const rep1 = sameHandReps.find(rep => Number(rep.rep_num ?? 1) === 1);
    const firstRepTime = sameHandReps.length ? (isComparableHold(rep1) ? rep1.actual_time_s : null) : config.targetTime;
    return buildRepCurveBundle({
      history,
      grip: config.grip, hand: handForLookup,
      numReps: config.repsPerSet,
      firstRepTime,
      restSeconds: config.restTime ?? 20,
      actualReps: sameHandReps,
      targetDuration: config.targetTime,
      beforeDate: undefined, // live session — match any prior date
      setNum: currentSet,
      excludeSessionId: sessionReps?.[0]?.session_id ?? null,
    });
  }, [history, config, currentSet, handForLookup, sessionReps]);
  const targetWeightKg = suggestWeight(refWeights?.[handForLookup] ?? null, 0) || null;
  if (!bundle) return null;
  const inner = (
    <>
    <RepCurveChart
      forecasted={bundle.forecasted}
      actual={bundle.actual}
      prevSession={bundle.prevSession}
      asymptoticHold={bundle.asymptoticHold}
      targetS={bundle.targetS}
      targetWeightKg={targetWeightKg}
      unit={unit}
      height={160}
      showLegend={showLegend}
    />
    </>
  );
  return embedded ? inner : <Card style={{ marginBottom: 12 }}>{inner}</Card>;
}

// Live recovery-dynamics card — between-rep duration retention
// for the current set. Renders alongside LiveRepCurveCard once
// rep 2 has landed (with only rep 1 there's nothing to plot —
// observed series is just [1.0]). The two charts answer different
// questions on the same data: LiveRepCurveCard shows hold-time
// trajectory; LiveRecoveryCard shows what fraction of rep-1 time
// remains at the same load.
function LiveRecoveryCard({ history, config, currentSet = 1, activeHand, sessionReps, embedded = false }) {
  const bundle = useMemo(() => {
    if (config.mixedDomainPlan) return null;
    const handForLookup = config.hand === "Both" ? (activeHand || "L") : config.hand;
    const sameHandReps = (sessionReps || [])
      .filter(r => r.hand === handForLookup && (r.set_num ?? 1) === currentSet);
    // Rep 2 is the first inter-rep recovery measurement. Until
    // that's in the books there's no recovery to show.
    if (sameHandReps.length < 2) return null;
    const physModel = buildPhysModel(history, handForLookup, config.grip);
    return buildRecoveryBundle({
      reps: sameHandReps,
      restSeconds: config.restTime ?? 20,
      physModel,
    });
  }, [history, config, currentSet, activeHand, sessionReps]);
  if (!bundle) return null;
  if (bundle.eligibility === "descriptive_only") return <p>Activity recorded. Recovery comparison needs measured rest and comparable force.</p>;
  if (bundle.observed.length === 0) return null;
  const inner = (
    <>
    {bundle.confidence === "historical_estimate" && <p>Historical estimate using planned rest.</p>}
    <RecoveryChart
      observed={bundle.observed}
      predicted={bundle.predicted}
      headline={{
        observed: bundle.observedAtTarget,
      }}
      height={140}
      showLegend={false}
    />
    </>
  );
  return embedded ? inner : <Card style={{ marginBottom: 12 }}>{inner}</Card>;
}

function RestHoldTimeChart({ context, unit = 'lbs', title = 'Hold times' }) {
  if (!context) return null;
  return <Card>
    <Label>{title} — actual, estimated and previous</Label>
    {context.config.mixedDomainPlan
      ? <p>Hold-time comparison unavailable for mixed-duration sets.</p>
      : <LiveRepCurveCard {...context} unit={unit} embedded showLegend />}
  </Card>;
}

// Session awards other than the level-up (see model/sessionAwards.js).
const pctOver = ratio => `${Math.round((ratio - 1) * 100)}%`;
const AWARD_COPY = [
  { type: "curve", emoji: "📈", title: "Beat your curve",
    line: a => `${((a.ratio - 1) * 100).toFixed(1)}% above your pre-session curve at this duration` },
  { type: "recommendation", emoji: "🎯", title: "Beat the recommendation",
    line: a => `held ${pctOver(a.timeRatio)} longer at the recommended weight` },
  { type: "last_time", emoji: "⬆️", title: "Beat last time",
    line: a => a.forceRatio >= AWARD_THRESHOLDS.lastTimeForceGain && a.timeRatio >= 1
      ? `${pctOver(a.forceRatio)} more force, at least as long as ${fmtDay(a.previousDate)}`
      : `held ${pctOver(a.timeRatio)} longer than ${fmtDay(a.previousDate)}` },
  { type: "recovery", emoji: "🔋", title: "Strong recovery",
    line: () => "second rep lasted longer than the recovery model predicted" },
];

// Level display — numeric only, no old badge names. Used by
// SessionSummaryView's level-up animation.
const LEVEL_EMOJIS = ["🌱","🏛️","📈","⚡","⚙️","🔥","🏔️","⭐","💎","🏆","🌟"];


// ──────────────────────────────────────────────────────────────

// SHARED PRIMITIVES

// ──────────────────────────────────────────────────────────────

// BigTimer + ForceGauge moved to ./cards/LiveForceCard.jsx so the
// adaptive warmup hang can use the same primitives. The contracts
// here are unchanged — they're just imported at the top of the file
// now instead of defined inline.

function UnloadedZeroCheck({ tindeq }) {
  if (!tindeq?.zeroForNextRep) return null;
  return <div style={{ marginTop: 16 }}>
    {tindeq.releaseCheckRequired && <p role="status"><strong>Unloaded check required.</strong> Release and zero the handle before continuing.</p>}
    <p>Let the handle hang freely with its attachments in place before zeroing.</p>
    <Btn disabled={!tindeq.connected || tindeq.zeroing} onClick={() => tindeq.zeroForNextRep()}>
      {tindeq.zeroing ? 'Checking unloaded zero…' : 'Handle unloaded — zero Tindeq'}
    </Btn>
    {tindeq.bleError && <p role="alert">{tindeq.bleError}</p>}
  </div>;
}

// Fires the interrupt prompt when BLE drops out or a confirmed below-target
// dip has been observed long enough that the hold's integrity is in doubt.
// A completed release (force dropped below the release threshold for the
// release-confirm window) auto-ends the rep instead of popping the modal,
// so the prompt only shows for ambiguous mid-rep slips, not every clean
// finish. Dismissed on Continue until the condition genuinely clears.
function useInterruptPrompt(tindeq, active) {
  const [show, setShow] = useState(false);
  const dismissedRef = useRef(false);
  // 'recovering' means force is currently BELOW the detector's boundary
  // (93% of target) and hasn't recovered yet. 'holding' means force is at
  // or above the boundary — overpulling and settling back to target stays
  // in 'holding', so this doesn't fire for a smooth overshoot.
  // A confirmed failure while the Tindeq still reads load asks at once: the
  // detector has already waited out its confirmation window, and the hold
  // keeps going only if the athlete answers before the release backstop.
  const stillLoaded = tindeq?.forceLoss?.status === 'complete' && tindeq?.canContinueCurrentRep === true;
  const dipActive = tindeq?.forceLoss?.status === 'recovering' || stillLoaded;
  const trouble = active && (tindeq?.signalRecovering === true || dipActive);
  const immediate = active && stillLoaded;
  useEffect(() => {
    if (!trouble) {
      dismissedRef.current = false;
      setShow(false);
      return;
    }
    if (dismissedRef.current) return;
    // Debounce longer than the detector's own recovery window so a brief
    // slip that recovers never pops the modal — only a sustained dip does.
    const t = setTimeout(() => setShow(true), immediate ? 0 : 2000);
    return () => clearTimeout(t);
  }, [trouble, immediate]);
  const dismiss = useCallback(() => { dismissedRef.current = true; setShow(false); }, []);
  return { show, dismiss };
}

// Continue / Mark interrupted / Redo, with the live pull timer so the
// athlete sees the hold still counting. It shows only observed samples, so
// it stops when the signal does.
function InterruptPrompt({ onContinue, onInterrupted, onRedo, tindeq }) {
  const state = tindeq?.forceLoss;
  const title = state?.status === 'complete' && tindeq?.canContinueCurrentRep === true
    ? "Still holding?" : "Rep may have been interrupted";
  const pullSeconds = state?.pullStartTs != null && Number.isFinite(state?.observedTs)
    ? Math.max(0, (state.observedTs - state.pullStartTs) / 1000) : null;
  return (
    <div role="dialog" aria-modal="true" aria-label={title} style={{
      position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", zIndex: 1000,
      display: "flex", alignItems: "center", justifyContent: "center", padding: 16,
    }}>
      <div style={{
        background: C.bg, border: `1px solid ${C.border}`, borderRadius: 12,
        padding: 20, maxWidth: 420, width: "100%", boxShadow: "0 12px 32px rgba(0,0,0,0.4)",
      }}>
        <div style={{ fontSize: 20, fontWeight: 800, marginBottom: 8 }}>{title}</div>
        {pullSeconds != null && <div role="timer" aria-label="Pull time" style={{ fontSize: 48, fontWeight: 800,
          fontVariantNumeric: 'tabular-nums', marginBottom: 16 }}>{pullSeconds.toFixed(1)}s</div>}
        <div style={{ display: "grid", gap: 10 }}>
          <Btn disabled={tindeq?.canContinueCurrentRep === false || tindeq?.signalRecovering || tindeq?.connected === false} onClick={onContinue} color={C.green} style={{ padding: "14px 0", fontSize: 16, borderRadius: 10 }}>Continue</Btn>
          <Btn onClick={onInterrupted} color={C.red} style={{ padding: "14px 0", fontSize: 16, borderRadius: 10 }}>Mark interrupted</Btn>
          <Btn onClick={onRedo} style={{ padding: "14px 0", fontSize: 16, borderRadius: 10 }}>Redo rep</Btn>
        </div>
      </div>
    </div>
  );
}

// Optional action on post-rep screens; ordinary completion never waits for
// a confirmation. The runner owns slot restoration and durable evidence edits.
// Only a connected Tindeq can clear a zero check, so manual sessions skip it.
export function LastRepRedo({ onRedo, tindeq }) {
  return <button type="button" onClick={() => {
    if (onRedo() && tindeq?.connected) tindeq.endRepAndRequireRelease?.({ requireZero: true });
  }} style={{ background: 'none', border: 0, color: C.muted, textDecoration: 'underline',
    padding: '8px 12px', fontSize: 12, cursor: 'pointer' }}>Redo last rep</button>;
}

// During a rep the screen shows only live weight, average weight, time,
// target weight, target time, which rep it is, and from the second rep on
// the same rep's time last session. Anything else is hidden but keeps its
// space, so nothing moves when a rep starts or ends.
function HiddenDuringRep({ active, children }) {
  return <div aria-hidden={active || undefined} style={active ? { visibility: "hidden" } : undefined}>{children}</div>;
}

// Which rep is next or running, shown during hangs too.
function RepCounter({ config, currentSet = 1, currentRep }) {
  const multiSet = currentSet > 1 || (config.plannedSets ?? 1) > 1;
  return (
    <div style={{ textAlign: "center", marginTop: 12 }}>
      <div style={{ fontSize: 16, fontWeight: 700, color: C.text, fontVariantNumeric: "tabular-nums" }}>
        {multiSet ? `Set ${currentSet} · ` : ""}Rep {Math.min(currentRep + 1, config.repsPerSet)} of {config.repsPerSet}
      </div>
      <RepDots total={config.repsPerSet} done={currentRep} current={currentRep} />
    </div>
  );
}

// The same rep's hold time last session, as a cue to keep hanging on. Set 1
// rep 1 never shows it: that hold is the pilot's measurement and must be
// taken as in block B (docs/emphasis-block-protocol.md, 2026-11-30). The line
// keeps its space on every hang, so the card never changes height.
function useLastTime({ history, config, currentSet = 1, currentRep, activeHand, sessionReps }) {
  const hand = config.hand === "Both" ? (activeHand || "L") : config.hand;
  return useMemo(() => {
    if (config.mixedDomainPlan || (currentSet === 1 && currentRep === 0)) return null;
    return previousRepTime(history, { grip: config.grip, hand, targetDuration: config.targetTime,
      setNum: currentSet, repNum: currentRep + 1, excludeSessionId: sessionReps?.[0]?.session_id ?? null });
  }, [history, config, currentSet, currentRep, hand, sessionReps]);
}

function LastTimeLine({ seconds, holdSeconds }) {
  const shown = seconds > 0;
  const beaten = shown && holdSeconds >= seconds;
  return (
    <div aria-hidden={!shown || undefined} style={{
      visibility: shown ? "visible" : "hidden", marginTop: 10, fontSize: 18, fontWeight: 700,
      color: beaten ? C.green : C.muted, fontVariantNumeric: "tabular-nums",
    }}>
      Last time {shown ? `${seconds.toFixed(1)}s` : "—"}
    </div>
  );
}

function RepDots({ total, done, current }) {
  return (
    <div style={{ display: "flex", gap: 8, justifyContent: "center", margin: "16px 0" }}>
      {Array.from({ length: total }, (_, i) => {
        const isDone = i < done;
        const isCur  = i === done;
        return (
          <div key={i} style={{
            width: 16, height: 16, borderRadius: "50%",
            background: isDone ? C.green : isCur ? C.blue : C.border,
            border: isCur ? `2px solid ${C.blue}` : "2px solid transparent",
            boxShadow: isCur ? `0 0 8px ${C.blue}` : "none",
            transition: "all 0.2s",
          }} />
        );
      })}
    </div>
  );
}

// Manual-timing offset prompt — shown once at the start of a no-Tindeq
// session (the offset_prompt phase in useSessionRunner). Opting in means
// the user counts "1-2" after failure before tapping Done, and the runner
// subtracts a fixed 2s from every recorded hold this session so the data
// matches real failure time. Tindeq sessions never reach this phase.
export function ManualOffsetPrompt({ onChoose }) {
  return (
    <PageFrame style={{ padding: "20px 16px" }}>
      <Card style={{ textAlign: "center" }}>
        <div style={{ fontSize: 18, fontWeight: 800, marginBottom: 8 }}>Manual timing</div>
        <div style={{ fontSize: 14, color: C.muted, lineHeight: 1.6, marginBottom: 20 }}>
          No Tindeq connected, so you'll tap <b>Done</b> by hand — which always lags
          a beat behind the moment you actually fail.
          <br /><br />
          Use the <b>2-second offset</b>? When you fail, count <b>"one, two"</b> and
          then tap Done. The app subtracts 2s so the recorded hold matches your real
          failure time.
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <Btn
            onClick={() => onChoose(true)}
            color={C.green}
            style={{ padding: "14px 0", fontSize: 16, borderRadius: 12 }}
          >
            Yes — count 1-2, then tap Done
          </Btn>
          <Btn
            onClick={() => onChoose(false)}
            color={C.muted}
            style={{ padding: "14px 0", fontSize: 16, borderRadius: 12 }}
          >
            No — I'll tap right at failure
          </Btn>
        </div>
      </Card>
    </PageFrame>
  );
}

// ──────────────────────────────────────────────────────────────

// ACTIVE-REP SCREEN (manual flow — no BLE)

// ──────────────────────────────────────────────────────────────

// Manual weight-override persistence across ActiveSessionView remounts.
// This view unmounts on every rest phase (App renders RestView between
// reps), so the override string — if held in local state — reset to ""
// each rep and the next rep silently fell back to the prescribed weight
// (Tom's bug, July 2026). Module-scoped and keyed by sessionId, then by
// hand: L and R are tracked and prescribed independently, so their
// overrides are independent too. The value survives remounts within a
// session but clears when a new session starts (fresh sessionId).
let _overrideBySession = { sessionId: null, byHand: {} };

export function ActiveSessionView({ session, onRepDone, onAbort, tindeq, autoStart = false, visible = true, unit = "lbs", history = [] }) {
  const { config, currentSet = 1, currentRep, activeHand, sessionReps = [] } = session;
  const lastTimeS = useLastTime({ history, config, currentSet, currentRep, activeHand, sessionReps });

  // repPhase: 'ready' (show Start button, first rep only)
  //           'countdown' (3-2-1)
  //           'active' (rep in progress)
  const [repPhase,     setRepPhase]    = useState(autoStart && visible ? "active" : "ready");
  const [countdown,    setCountdown]   = useState(3);
  const [elapsed,      setElapsed]     = useState(0);
  // Raw display-unit string, NOT kg. The input used to round-trip
  // through fmtW(toFixed(1)) on every keystroke, which made multi-
  // digit weights untypable ("12" → "1.0" after the first key) and
  // drifted values through double kg↔lbs conversion. Keep what the
  // user typed; convert to kg only where consumed (targetKg).
  // Hydrate the override from the module-scoped store so it persists
  // across this view's per-rep remount; write-through on every change.
  // Keyed by hand so L and R hold independent override weights (both-mode
  // does all L reps then all R; single-hand sessions use just that hand).
  const sessionKey = session.sessionId;
  const overrideHand = config.hand === "Both" ? activeHand : config.hand;
  // Mixed-load holds need their own override; ordinary sets retain one per hand.
  const overrideKey = config.mixedDomainPlan ? `${overrideHand}:${currentRep}` : overrideHand;
  const [manualWeightStr, setManualWeightStrState] = useState(
    () => (session.retryTargetKg > 0 ? String(toDisp(session.retryTargetKg, unit)) : _overrideBySession.sessionId === sessionKey
      ? (_overrideBySession.byHand[overrideKey] ?? "")
      : "")
  );
  const setManualWeightStr = useCallback((v) => {
    const byHand = _overrideBySession.sessionId === sessionKey
      ? _overrideBySession.byHand
      : {};
    _overrideBySession = {
      sessionId: sessionKey,
      byHand: { ...byHand, [overrideKey]: v },
    };
    setManualWeightStrState(v);
  }, [sessionKey, overrideKey]);
  const startTimeRef = useRef(null);
  const timerRef     = useRef(null);
  // Latest manual weight override in kg. endRep (a stable useCallback) reads
  // this at rep-completion time; without the ref it would close over a stale
  // manualKg (or need manualKg in its deps). Kept in sync every render below.
  const manualKgRef  = useRef(null);

  // Suggested weight per hand — held constant in ordinary sets. The beta
  // runner provides a new reference for each domain. We don't
  // fatigue-discount the displayed weight; the user holds the same load
  // each rep and we track how actual_time_s decays. See also AutoRepSessionView.

  const suggestions = useMemo(() => {
    const handList = config.hand === "Both" ? ["L", "R"] : [config.hand];
    return Object.fromEntries(
      handList.map(h => [h, {
        suggested: suggestWeight(session.refWeights?.[h] ?? null, 0),
      }])
    );
  }, [config.hand, session.refWeights]);

  const [startError, setStartError] = useState(null);
  const usedDeviceRef = useRef(false);
  const startAttemptRef = useRef(0);
  const endingRef = useRef(false);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  // Actually start recording the rep
  const startRep = useCallback(async () => {
    if (!visibleRef.current || endingRef.current || startTimeRef.current != null) return;
    const attempt = ++startAttemptRef.current;
    usedDeviceRef.current = tindeq.connected;
    setElapsed(0);
    startTimeRef.current = Date.now();
    setRepPhase("active");
    setStartError(null);
    if (tindeq.connected) {
      try {
        if (await tindeq.tare() === false) throw new Error("Tare failed");
        if (attempt !== startAttemptRef.current || !visibleRef.current) return;
        await tindeq.startMeasuring();
      } catch {
        if (attempt !== startAttemptRef.current) return;
        startTimeRef.current = null;
        setRepPhase("ready");
        setStartError("Tindeq could not start. Reconnect and try this rep again.");
        return;
      }
    }
  }, [tindeq]);

  // A hidden session may finish its rest, but cannot start a manual pull.
  useEffect(() => {
    if (autoStart && visible) startRep();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, visible]);

  useEffect(() => {
    if (repPhase !== 'active') return;
    timerRef.current = setInterval(() => {
      if (startTimeRef.current != null) setElapsed(Math.floor((Date.now() - startTimeRef.current) / 1000));
    }, 100);
    return () => clearInterval(timerRef.current);
  }, [repPhase]);

  // 3-2-1 countdown
  useEffect(() => {
    if (repPhase !== "countdown" || !visible) return;
    if (countdown <= 0) { startRep(); return; }
    const t = setTimeout(() => setCountdown(c => c - 1), 1000);
    return () => clearTimeout(t);
  }, [repPhase, countdown, startRep, visible]);
  // You are getting into position, not watching the screen: a beep on 3, 2
  // and 1, then a longer, higher one at GO, as the rep clock starts.
  useEffect(() => {
    if (repPhase !== "countdown" || !visible) return;
    if (countdown > 0) playBeep(880, 0.12);
    else playBeep(1320, 0.4);
  }, [repPhase, countdown, visible]);

  // Tracks whether this rep was ended by auto-failure (vs manual tap).
  const autoFailedRef = useRef(false);

  // End rep — called by manual tap (failed=false) or auto-failure (failed=true).
  const endRep = useCallback(async (interrupted = false, endSession = false) => {
    if (startTimeRef.current == null) return;
    startAttemptRef.current++;
    endingRef.current = true;
    const failed = autoFailedRef.current;
    autoFailedRef.current = false;
    clearInterval(timerRef.current);
    const startedAtMs = startTimeRef.current;
    const endedAtMs = Date.now();
    const actualTime = (endedAtMs - startedAtMs) / 1000;
    startTimeRef.current = null;
    setRepPhase("finishing");
    // Use the completed measurement; manual reps must not reuse stale BLE stats.
    let avgForce = null;
    let peakForce = null;
    let measurement = {};
    if (usedDeviceRef.current) {
      const stats = await tindeq.stopMeasuring();
      measurement = finalizeDeviceActivity(stats, startedAtMs, endedAtMs, interrupted === true || !tindeq.connected);
      avgForce = stats.avgForce;
      peakForce = stats.peakForce;
    }
    // manualLoadKg (non-Tindeq / override): the load the user actually
    // lifted this rep. For manual sessions it's the ONLY load signal —
    // without it the rep persists load=0 and every downstream fit reads
    // zero (the elcerritotom bug, July 2026). Tindeq reps still prefer the
    // measured avg_force_kg via effectiveLoad, so this is a no-op there.
    onRepDone({ actualTime, avgForce, peakForce, failed, startedAtMs, endedAtMs, ...measurement,
      failureValid: interrupted === true ? false : (measurement.failureValid ?? true),
      endReason: interrupted === true ? "interrupted" : (measurement.endReason ?? "muscular_failure"),
      manualLoadKg: manualKgRef.current, endSession });
  }, [tindeq, onRepDone]);

  // Discard the current attempt without saving and re-arm this rep slot.
  // Used when the interrupt prompt lets the user retry a rep that was
  // disrupted (BLE blip, grip slip caught mid-hang) instead of saving a
  // bad data point.
  const redoRep = useCallback(async () => {
    if (startTimeRef.current == null) return;
    startAttemptRef.current++;
    startTimeRef.current = null;
    clearInterval(timerRef.current);
    autoFailedRef.current = false;
    if (usedDeviceRef.current) {
      try { await tindeq.stopMeasuring(); } catch { /* discarding anyway */ }
      tindeq.endRepAndRequireRelease?.({ requireZero: true });
    }
    endingRef.current = false;
    setRepPhase("ready");
    setElapsed(0);
  }, [tindeq]);

  useEffect(() => {
    if (visible) return;
    if (startTimeRef.current != null) endRep(true);
    else if (repPhase === 'countdown') { setRepPhase('ready'); setCountdown(3); }
  }, [visible, endRep, repPhase]);

  const interruptPrompt = useInterruptPrompt(tindeq, repPhase === "active");
  const liveSignal = tindeq.connected && !tindeq.signalRecovering;

  // Wire auto-failure → endRep for the duration of an active rep only.
  // Cleanup nulls the callback whenever phase changes or the component unmounts,
  // eliminating the stale-ref gap that caused auto-fail to silently stop working
  // after the first rep.
  useEffect(() => {
    if (repPhase !== "active") {
      tindeq.setAutoFailCallback(null);
      return;
    }
    tindeq.setAutoFailCallback(() => {
      autoFailedRef.current = true;
      endRep();
    });
    return () => tindeq.setAutoFailCallback(null);
  }, [tindeq, repPhase, endRep]);

  useEffect(() => () => clearInterval(timerRef.current), []);

  // Active suggestion follows the active hand (or the only configured hand)
  const activeSugHand = config.hand === "Both" ? activeHand : config.hand;
  const sug = suggestions[activeSugHand] ?? null;

  // Effective target weight in kg for color-coding and auto-failure threshold
  const manualKg = (() => {
    if (session.retryTargetKg > 0 && manualWeightStr === String(toDisp(session.retryTargetKg, unit))) return session.retryTargetKg;
    const n = parseFloat(manualWeightStr);
    return Number.isFinite(n) && n > 0 ? fromDisp(n, unit) : null;
  })();
  manualKgRef.current = manualKg;
  const targetKg = manualKg ?? sug?.suggested ?? null;

  // Keep the Tindeq hook's target ref in sync so auto-failure uses the right threshold
  useEffect(() => {
    if (visible) tindeq.targetKgRef.current = repPhase === "active" ? targetKg : null;
  }, [tindeq.targetKgRef, repPhase, targetKg, visible]);

  return <SessionBoundary render={() => (
    <PageFrame style={{ padding: "20px 16px" }}>
      {/* Header — single-set under curve-trust commit C; just show
          grip + hand. The "Set X of Y" line is gone. */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
        <div>
          <div style={{ fontSize: 18, fontWeight: 700 }}>
            {config.grip} · {config.hand === "Both"
              ? (activeHand === "L" ? "Left Hand" : "Right Hand")
              : config.hand === "L" ? "Left" : "Right"}
          </div>
        </div>
        <Btn small color={C.red} onClick={() => {
          if (endingRef.current) return;
          if (startTimeRef.current != null) endRep(true, true);
          else onAbort();
        }} disabled={repPhase === "finishing"}>End Session</Btn>
      </div>

      {startError && repPhase === "ready" && <p role="alert" style={{ color: C.red }}>{startError}</p>}
      <RepCounter config={config} currentSet={currentSet} currentRep={currentRep} />
      <HiddenDuringRep active={repPhase === "active"}>
        <MixedHoldInfo config={config} currentRep={currentRep} />
      </HiddenDuringRep>

      {/* Phase cards (countdown / timer / ready) render FIRST so the
          timer never scrolls below the fold mid-rep — the live charts
          moved below the controls (June 2026). During a hang you need
          the clock, not the forecast. */}

      {/* Countdown overlay */}
      {repPhase === "countdown" && (
        <Card style={{ textAlign: "center", padding: "40px 0" }}>
          <div style={{ fontSize: 13, color: C.muted, marginBottom: 8 }}>Get ready…</div>
          <div style={{ fontSize: 96, fontWeight: 900, color: C.yellow, lineHeight: 1 }}>
            {countdown === 0 ? "GO" : countdown}
          </div>
          <div style={{ fontSize: 14, color: C.muted, marginTop: 8 }}>
            {targetKg > 0 ? `${fmtW(targetKg, unit)} ${unit}` : "—"}
          </div>
        </Card>
      )}

      {/* Timer (shown during active rep) */}
      {repPhase === "active" && (
        <Card>
          <BigTimer seconds={Number(creditedSeconds(tindeq.forceLoss, elapsed))} targetSeconds={config.targetTime} running={tindeq.forceLoss?.status !== 'complete' && tindeq.forceLoss?.pendingEndTs == null} referenceOnly={!!config.mixedDomainPlan} showTarget={false} />
          <ForceGauge force={liveSignal ? tindeq.force : null} avg={liveSignal ? tindeq.avgForce : null} peak={liveSignal ? tindeq.peak : null} targetKg={targetKg} unit={unit}
            showUnavailable={tindeq.signalRecovering} showSecondary={false}
            targetTime={fmtTime(config.targetTime)} targetTimeLabel={config.mixedDomainPlan ? "Fresh reference" : "Target time"} />
          <LastTimeLine seconds={lastTimeS} holdSeconds={Number(creditedSeconds(tindeq.forceLoss, elapsed))} />
        </Card>
      )}

      {/* Weight suggestion (shown when ready) */}
      {repPhase === "ready" && (
        <Card>
          {/* Big active-hand indicator so it's obvious which hand to use */}
          {config.hand === "Both" && (
            <div style={{ textAlign: "center", marginBottom: 12 }}>
              <div style={{
                fontSize: 13, color: C.muted, letterSpacing: 1.2,
                textTransform: "uppercase", marginBottom: 2,
              }}>Use your</div>
              <div style={{
                fontSize: 26, fontWeight: 900,
                color: activeHand === "R" ? C.orange : C.blue,
              }}>
                {activeHand === "R" ? "✋ Right Hand" : "🤚 Left Hand"}
              </div>
            </div>
          )}
          <div style={{ fontSize: 13, color: C.muted, marginBottom: 8 }}>
            Rep {currentRep + 1} suggested weight
          </div>
          <div style={{ fontSize: 36, fontWeight: 800, color: C.blue }}>
            {sug?.suggested != null ? `${fmtW(sug.suggested, unit)} ${unit}` : "—"}
          </div>
          <div style={{ marginTop: 12, display: "flex", gap: 8, alignItems: "center" }}>
            <input
              type="number" min={0} step={0.5}
              value={manualWeightStr}
              onChange={e => setManualWeightStr(e.target.value)}
              placeholder={`Override ${unit}…`}
              style={{ width: 120, background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 12px", color: C.text, fontSize: 15 }}
            />
            <span style={{ fontSize: 12, color: C.muted }}>{unit} (override)</span>
          </div>
        </Card>
      )}

      {repPhase === 'ready' && tindeq.connected && <UnloadedZeroCheck tindeq={tindeq} />}
      {/* Controls */}
      <div style={{ display: "flex", gap: 12, marginTop: 8 }}>
        {repPhase === "ready" && (
          <Btn
            disabled={tindeq.connected && (tindeq.releaseCheckRequired || tindeq.zeroing)}
            onClick={() => { setCountdown(3); setRepPhase("countdown"); }}
            style={{ flex: 1, padding: "18px 0", fontSize: 18, borderRadius: 12 }}
            color={C.green}
          >
            ▶ Start Rep
          </Btn>
        )}
        {repPhase === "active" && (
          <Btn
            onClick={() => endRep()}
            disabled={tindeq.connected && tindeq.forceLoss?.status === 'complete'}
            style={{ flex: 1, padding: "18px 0", fontSize: 18, borderRadius: 12 }}
            color={C.red}
          >
            Done — muscular failure
          </Btn>
        )}
      </div>

      {repPhase === "active" && <Btn onClick={() => endRep(true)}>Rep interrupted</Btn>}

      {/* Live rep-curve preview — forecasted vs. actual so far, with
          last-session overlay and asymptotic floor. Re-seeds from rep
          1's actual time once it lands so the forecast tracks the
          user's actual capacity for this session. Rendered below the
          timer + controls so the clock stays on-screen during a hang;
          these are between-rep reading material, so they are not drawn
          while a rep is running. */}
      {repPhase !== "active" && <div style={{ marginTop: 12 }}>
        <LiveRepCurveCard
          history={history}
          config={config}
          currentSet={currentSet}
          activeHand={activeHand}
          sessionReps={sessionReps}
          refWeights={session.refWeights}
          unit={unit}
        />

        <LiveRecoveryCard
          history={history}
          config={config}
          currentSet={currentSet}
          activeHand={activeHand}
          sessionReps={sessionReps}
        />
      </div>}
      {interruptPrompt.show && (
        <InterruptPrompt
          tindeq={tindeq}
          onContinue={() => { if (tindeq.continueCurrentRep?.()) interruptPrompt.dismiss(); }}
          onInterrupted={() => { interruptPrompt.dismiss(); endRep(true); }}
          onRedo={() => { interruptPrompt.dismiss(); redoRep(); }}
        />
      )}
    </PageFrame>
  )} />;
}

// ──────────────────────────────────────────────────────────────

// REST / SWITCH-HANDS / BETWEEN-SETS / SUMMARY

// ──────────────────────────────────────────────────────────────

export function RestView({ lastRep, nextWeight, nextDomain = null, nextAdjustment = null, restSeconds, onRestDone, onRestClockChange, repNum, repsPerSet, unit = "lbs", tindeq = null, curveContext = null }) {
  // Wall-clock countdown, NOT tick-counted. The old version decremented
  // once per setInterval fire; background tabs / locked phones throttle
  // intervals to ≥1/min, so a 20s rest silently stretched to minutes —
  // exactly when the user pockets the phone between hangs. Deadline math
  // (same pattern as WarmupView) survives throttling: a late tick just
  // jumps the display to the correct remaining time. Side effects
  // (beeps, onRestDone) live in effects keyed off `remaining`, not
  // inside the setState updater — StrictMode double-invokes updaters,
  // which double-fired the beep and the phase transition in dev.
  // Only a connected Tindeq can pass the check; without one the next rep is
  // manual and rest must not wait on it.
  const releaseBlocked = !!(tindeq?.connected && (tindeq.releaseCheckRequired || tindeq.zeroing));
  const wasBlockedRef = useRef(releaseBlocked);
  const mountedAtRef = useRef(Date.now());
  const restStartedAtMs = Number.isFinite(lastRep?.restStartedAtMs)
    ? Math.min(mountedAtRef.current, lastRep.restStartedAtMs) : mountedAtRef.current;
  const [remaining, setRemaining] = useState(() => Math.max(0,
    Math.ceil((restStartedAtMs + restSeconds * 1000 - Date.now()) / 1000)));
  const deadlineRef = useRef(null);
  const intervalRef = useRef(null);
  const doneRef     = useRef(false);

  useEffect(() => {
    if (releaseBlocked) {
      wasBlockedRef.current = true;
      setRemaining(restSeconds);
      onRestClockChange?.(null);
      return;
    }
    // Release confirmation and rendering can take time. Credit that time;
    // the weaker pulling tail before physical release is never rest.
    deadlineRef.current = (wasBlockedRef.current ? Date.now() : restStartedAtMs) + restSeconds * 1000;
    onRestClockChange?.(deadlineRef.current - restSeconds * 1000);
    wasBlockedRef.current = false;
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadlineRef.current - Date.now()) / 1000));
      setRemaining(left);
    };
    tick();
    if (!doneRef.current) intervalRef.current = setInterval(tick, 250);
    return () => clearInterval(intervalRef.current);
  }, [restSeconds, restStartedAtMs, releaseBlocked, onRestClockChange]);

  useCountdownBeeps(remaining, !releaseBlocked);
  useEffect(() => {
    if (releaseBlocked) return;
    if (remaining === 0 && !doneRef.current) {
      doneRef.current = true;
      clearInterval(intervalRef.current);
      onRestDone();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remaining, releaseBlocked]);

  const pct = remaining / restSeconds;
  // This timer is only between pulls within the current set. Optional
  // extra sets start from the summary without a prescribed rest timer.
  const isLastRepInSet = repNum >= repsPerSet;

  return (
    <PageFrame style={{ padding: "20px 16px" }}>
      <Card>
        <div style={{ textAlign: "center", paddingBottom: 8 }}>
          <div style={{ fontSize: 13, color: C.muted, marginBottom: 4 }}>
            {isLastRepInSet
              ? "Session complete!"
              : `Rest — rep ${repNum} of ${repsPerSet}`}
          </div>
          <div style={{ fontSize: releaseBlocked ? 28 : 64, fontWeight: 800, color: pct > 0.3 ? C.green : C.orange, lineHeight: 1 }}>
            {releaseBlocked ? 'Release check' : `${remaining}s`}
          </div>
          <div style={{ marginTop: 10, height: 6, background: C.border, borderRadius: 3, overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${pct * 100}%`, background: C.green, borderRadius: 3, transition: "width 1s linear" }} />
          </div>
        </div>
      </Card>

      {releaseBlocked && <Card><p>Your rep is saved. Rest starts after this check.</p><UnloadedZeroCheck tindeq={tindeq} /></Card>}

      <RestHoldTimeChart context={curveContext} unit={unit} />

      {lastRep && (
        <Card>
          <div style={{ fontSize: 13, color: C.muted, marginBottom: 8 }}>Last rep result</div>
          <div style={{ display: "flex", gap: 32 }}>
            <div>
              <Label>Time</Label>
              <span style={{
                fontSize: 28, fontWeight: 700,
                color: nextDomain ? C.text : displayedRepTime(lastRep.actualTime, lastRep.forceRecording) >= lastRep.targetTime ? C.green : C.text,
              }}>
                {Math.round(displayedRepTime(lastRep.actualTime, lastRep.forceRecording))}s
              </span>
              <div style={{ fontSize: 11, color: C.muted }}>{nextDomain && !lastRep.forceRecording?.session_protocol?.target_outcome ? 'fresh reference' : 'target'} {lastRep.targetTime}s</div>
            </div>
            {lastRep.avgForce > 0 && (
              <div>
                <Label>Avg Force</Label>
                <span style={{ fontSize: 28, fontWeight: 700, color: C.blue }}>
                  {fmtW(lastRep.avgForce, unit)} {unit}
                </span>
              </div>
            )}
            {lastRep.peakForce > 0 && (
              <div>
                <Label>Peak Force</Label>
                <span style={{ fontSize: 28, fontWeight: 700, color: C.orange }}>
                  {fmtW(lastRep.peakForce, unit)} {unit}
                </span>
              </div>
            )}
          </div>
          {['met', 'missed'].includes(lastRep.forceRecording?.session_protocol?.target_outcome) && <p style={{ color: lastRep.forceRecording.session_protocol.target_outcome === 'met' ? C.green : C.muted }}>
            {lastRep.forceRecording.session_protocol.target_outcome === 'met' ? 'Target time reached' : 'Below target time'}
          </p>}
          <RepResultDetails rep={{ failure_valid: lastRep.failureValid, end_reason: lastRep.endReason,
            force_recording: lastRep.forceRecording, load_provenance: lastRep.loadProvenance }}>
            {(lastRep.restBefore != null || Number.isFinite(Number(lastRep.forceRecording?.force_cv))) && <div>
              {[
                lastRep.restBefore != null ? `Rest: ${lastRep.restBefore.toFixed(1)}s` : null,
                Number.isFinite(Number(lastRep.forceRecording?.force_cv))
                  ? `Force variation: ${Math.round(Number(lastRep.forceRecording.force_cv) * 100)}%`
                  : null,
              ].filter(Boolean).join(" · ")}
            </div>}
          </RepResultDetails>
        </Card>
      )}

      {nextWeight != null && !isLastRepInSet && (
        <Card style={{ borderColor: C.blue }}>
          <Label>{nextAdjustment?.status === 'adjusted' ? 'New target weight' : 'Next target weight'}</Label>
          {nextDomain && <p><strong>{MIXED_DOMAIN_LABELS[nextDomain]}</strong> · Pull to this target on your next rep.</p>}
          {mixedAdjustmentText(nextAdjustment) && <p>{mixedAdjustmentText(nextAdjustment)}</p>}
          <div style={{ fontSize: 36, fontWeight: 800, color: C.blue }}>
            {fmtW(nextWeight, unit)} {unit}
          </div>
        </Card>
      )}

      <Btn disabled={releaseBlocked}
        onClick={() => {
          if (doneRef.current || releaseBlocked) return;   // already transitioned or release unknown
          doneRef.current = true;
          clearInterval(intervalRef.current);
          onRestDone();
        }}
        style={{ width: "100%", padding: "14px 0", fontSize: 16, borderRadius: 12 }}
        color={C.muted}
      >
        Skip rest →
      </Btn>
    </PageFrame>
  );
}

export function SwitchHandsView({ onReady, activeHand = "R", curveContext = null, unit = 'lbs' }) {
  // Wall-clock countdown — see RestView for the rationale.
  const SWITCH_SECONDS = 10;
  const [remaining, setRemaining] = useState(SWITCH_SECONDS);
  const deadlineRef = useRef(null);
  const intervalRef = useRef(null);
  const doneRef     = useRef(false);

  useEffect(() => {
    deadlineRef.current = Date.now() + SWITCH_SECONDS * 1000;
    doneRef.current = false;
    const tick = () => {
      setRemaining(Math.max(0, Math.ceil((deadlineRef.current - Date.now()) / 1000)));
    };
    intervalRef.current = setInterval(tick, 250);
    return () => clearInterval(intervalRef.current);
  }, []);

  useCountdownBeeps(remaining);
  useEffect(() => {
    if (remaining === 0 && !doneRef.current) {
      doneRef.current = true;
      clearInterval(intervalRef.current);
      onReady();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remaining]);

  return (
    <PageFrame style={{ padding: "40px 16px", textAlign: "center" }}>
      <div style={{ fontSize: 56 }}>🤚➡️✋</div>
      <h2 style={{ margin: "16px 0 8px" }}>Switch to {activeHand === "R" ? "Right" : "Left"} Hand</h2>
      <p style={{ color: C.muted, marginBottom: 24 }}>{activeHand === "R" ? "Left" : "Right"} hand complete. Get ready to train {activeHand === "R" ? "right" : "left"} hand.</p>
      <div style={{ fontSize: 80, fontWeight: 900, color: remaining > 3 ? C.green : C.orange, lineHeight: 1, marginBottom: 24 }}>
        {remaining}
      </div>
      <RestHoldTimeChart context={curveContext} unit={unit} />
      <Btn onClick={() => {
        if (doneRef.current) return;
        doneRef.current = true;
        clearInterval(intervalRef.current);
        onReady();
      }}
        style={{ padding: "14px 40px", fontSize: 16, borderRadius: 12 }}>
        Ready →
      </Btn>
    </PageFrame>
  );
}

// Selected sets rest after the final hand; legacy optional Chaos additions
// use a same-hand clock. Both start from physical release, never mounting,
// and reaching zero never starts a rep.
export function BetweenSetRestView({ startedAtMs, restSeconds = 300, hand = 'L',
  source = 'estimated_transition', setNumber = 2, fullSetBreak = false, onReady, onFinish, tindeq, curveContext = null, unit = 'lbs' }) {
  const [mountedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const [extraSeconds, setExtraSeconds] = useState(0);
  const doneRef = useRef(false);
  const origin = Number.isFinite(startedAtMs) ? Math.min(mountedAt, startedAtMs) : mountedAt;
  const remaining = Math.max(0, Math.ceil((origin + (restSeconds + extraSeconds) * 1000 - now) / 1000));
  const releaseBlocked = !!(tindeq?.connected && (tindeq.releaseCheckRequired || tindeq.zeroing));
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  useCountdownBeeps(remaining);
  const finish = handler => {
    if (doneRef.current) return;
    doneRef.current = true;
    handler?.();
  };
  return <PageFrame style={{ padding: '32px 16px', textAlign: 'center' }}>
    <h2 style={{ margin: '0 0 18px' }}>Rest before set {setNumber}</h2>
    <HandCue hand={hand} />
    <Card>
      <div style={{ fontSize: 64, fontWeight: 900, color: remaining ? C.blue : C.green }} aria-live="off">
        {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}
      </div>
      <p style={{ color: C.muted }}>{fullSetBreak ? 'Five-minute break between sets. Start when you are ready.'
        : 'Five minutes for this hand. Time spent training your other hand counts.'}</p>
      {source === 'estimated_transition' && <p style={{ color: C.muted }}>
        Rest is estimated from when the last rep was recorded because its release time was not captured.
      </p>}
      {remaining === 0 && <p>Ready for set {setNumber} when you are.</p>}
      {releaseBlocked && <UnloadedZeroCheck tindeq={tindeq} />}
    </Card>
    <RestHoldTimeChart context={curveContext} unit={unit} />
    <Btn onClick={() => finish(onReady)} disabled={releaseBlocked}
      style={{ width: '100%', marginBottom: 12, padding: '14px 0' }}>
      {remaining > 0 ? 'Start when ready' : `Start set ${setNumber}`}
    </Btn>
    <div style={{ display: 'flex', gap: 12 }}>
      <Btn color={C.muted} onClick={() => setExtraSeconds(s =>
        Math.max(s + 60, (Date.now() - origin) / 1000 - restSeconds + 60))} style={{ flex: 1 }}>Rest another minute</Btn>
      <Btn color={C.muted} onClick={() => finish(onFinish)} style={{ flex: 1 }}>Finish today</Btn>
    </div>
  </PageFrame>;
}

// (AltSwitchView removed — alternating-hand mode was retired with
// the flat-20s-rest workout flow; Both-mode now does all L hangs then
// all R hangs, with the existing HandSwitchView prompt covering the
// single switch.)

function summaryLoad(rep) {
  const measured = isSeedArtifactRep(rep) ? null : sane(rep.avg_force_kg);
  if (measured != null) return { kg: measured, source: "Measured avg", measured: true };
  const entered = sane(rep.manual_load_kg);
  if (entered != null) return { kg: entered, source: "Entered" };
  const accepted = rep.load_provenance === "prescription_only" && recordedPlanKg(rep);
  if (accepted) return { kg: accepted, source: "Accepted" };
  return { kg: null, source: null };
}

function loadDifference(actual, reference, unit, label) {
  const difference = actual - reference;
  if (Math.abs(toDisp(difference, unit)) < 0.05) return `at ${label}`;
  return `${fmtW(Math.abs(difference), unit)} ${unit} ${difference > 0 ? "above" : "below"} ${label}`;
}

function OpeningResult({ rep, unit }) {
  const { kg } = summaryLoad(rep);
  const plan = recordedPlanKg(rep);
  const curve = openingCurveComparison(rep);
  if (!kg || (!plan && !curve) || !(rep.actual_time_s > 0)) return null;
  const seconds = Math.round(rep.actual_time_s * 10) / 10;
  const parts = [`${fmtW(kg, unit)} ${unit} for ${seconds} s`];
  if (plan) parts.push(loadDifference(kg, plan, unit, "plan"));
  if (rep.target_duration > 0 && Math.abs(seconds - rep.target_duration) >= 0.05) {
    const gap = Math.round((seconds - rep.target_duration) * 10) / 10;
    parts.push(`${Math.abs(gap)} s ${gap < 0 ? "short of" : "beyond"} target`);
  }
  if (curve) {
    const interval = Math.abs(curve.duration - seconds) < 0.05 ? "" : ` at ${Math.round(curve.duration * 10) / 10} s`;
    parts.push(loadDifference(curve.actual, curve.expected, unit, "the curve") + interval);
  }
  return <p style={{ margin: "6px 0 12px", fontSize: 14, lineHeight: 1.45 }}>
    <strong>{rep.hand === "R" ? "Right opener" : rep.hand === "L" ? "Left opener" : "Opener"} · </strong>{parts.join(" · ")}
  </p>;
}

export function SessionSummaryView({
  reps, config, leveledUp, newLevel, awards = [], currentSet = 1, onAddSet, onDone,
  history = [], unit = "lbs", refWeights = null,
}) {
  const summaryHands = useMemo(() => [...new Set(reps
    .filter(r => (r.set_num ?? 1) === currentSet && (r.hand === 'L' || r.hand === 'R'))
    .map(r => r.hand))], [reps, currentSet]);
  const sets = useMemo(() => {
    const groups = {};
    for (const r of reps) {
      const k = r.set_num ?? 1;
      if (!groups[k]) groups[k] = [];
      groups[k].push(r);
    }
    return Object.entries(groups).map(([s, rs]) => ({ setNum: Number(s), reps: rs }));
  }, [reps]);

  const totalReps  = reps.length;
  const pullClock = reps.some(r => Number.isFinite(r.force_recording?.pull_duration_s));
  const avgTime = totalReps > 0
    ? reps.reduce((sum, r) => sum + displayedRepTime(r.actual_time_s, r.force_recording), 0) / totalReps : 0;
  const loads = reps.map(summaryLoad);
  const topLoad = loads.reduce((best, load) => load.kg > (best?.kg ?? 0) ? load : best, null);
  const measured = loads.filter(load => load.measured);
  const sessionPeak = Math.max(0, ...reps.map(r => sane(r.peak_force_kg) ?? 0));
  const hasPeak = sessionPeak > 0;
  const volume = config.volumePlan?.id === 'volume_beta' && !config.mixedDomainPlan && !config.peakTest;
  const setComplete = volume ? isVolumeSetComplete(reps, config, currentSet)
    : isSetComplete({ sessionReps: reps, config, setNum: currentSet });
  const setSuggestion = useMemo(() => volume ? null : recommendAnotherSet({
    history, sessionReps: reps, config, setNum: currentSet,
  }), [history, reps, config, currentSet, volume]);

  return (
    <PageFrame style={{ padding: "20px 16px" }}>
      {leveledUp && (
        <Card style={{ background: "#1c1f0a", borderColor: C.green, marginBottom: 20 }}>
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: 48 }}>{LEVEL_EMOJIS[Math.min(newLevel - 1, LEVEL_EMOJIS.length - 1)]}</div>
            <div style={{ fontSize: 22, fontWeight: 800, color: C.green }}>Level Up!</div>
            <div style={{ fontSize: 16, color: C.text, marginTop: 4 }}>
              {levelTitle(newLevel)}
            </div>
            <div style={{ fontSize: 13, color: C.muted, marginTop: 6 }}>
              Each level is a 5% load step from your first session for this grip, hand and zone.
            </div>
          </div>
        </Card>
      )}

      {AWARD_COPY.map(({ type, emoji, title, line }) => {
        const earned = awards.filter(a => a.type === type);
        return earned.length ? (
          <Card key={type} style={{ background: "#1c1f0a", borderColor: C.green, marginBottom: 20 }}>
            <div style={{ textAlign: "center" }}>
              <div style={{ fontSize: 36 }}>{emoji}</div>
              <div style={{ fontSize: 18, fontWeight: 800, color: C.green }}>{title}</div>
              {earned.map(a => (
                <div key={a.hand} style={{ fontSize: 13, color: C.muted, marginTop: 6 }}>
                  {a.hand === "R" ? "Right" : "Left"} hand: {line(a)}
                </div>
              ))}
            </div>
          </Card>
        ) : null;
      })}

      <h2 style={{ margin: "0 0 16px", fontSize: 22 }}>
        {setComplete ? (volume && currentSet === 2 ? 'Volume Beta Complete' : config.mixedDomainPlan ? `Chaos Machine · Set ${currentSet} Complete` : currentSet === 1 ? "Recommended Set Complete" : `Set ${currentSet} Complete`) : "Session Ended Early"}
      </h2>
      {!volume && config.plannedSets > 1 && <p style={{ color: C.muted }}>{config.plannedSets} sets per hand selected. Continue when ready, or finish today.</p>}
      {config.mixedDomainPlan && <p>Chaos Machine (Beta). Only eligible opening reps from set one can update the curve; later reps and sets are recorded as fatigued work. Your regular rep progression is unchanged.</p>}

      {!config.mixedDomainPlan && !config.peakTest && reps.filter(isOpenerRep).map(rep =>
        <OpeningResult key={rep.id || rep.hand} rep={rep} unit={unit} />)}

      {/* The same hold-time chart the rest screens show, one per hand
          trained in the set just finished. */}
      {!config.mixedDomainPlan && summaryHands.map(hand => (
        <RestHoldTimeChart key={hand} unit={unit}
          title={summaryHands.length > 1 ? `Hold times · ${hand === 'R' ? 'right' : 'left'} hand` : 'Hold times'}
          context={{ history, config, currentSet, activeHand: hand, sessionReps: reps, refWeights }} />
      ))}

      <Card>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 16, textAlign: "center" }}>
          <div>
            <Label>Total Reps</Label>
            <div style={{ fontSize: 28, fontWeight: 700 }}>{totalReps}</div>
          </div>
          <div>
            <Label>{pullClock ? "Avg pull time" : "Avg Time"}</Label>
            <div style={{ fontSize: 28, fontWeight: 700 }}>{fmtTime(avgTime)}</div>
          </div>
          <div role="group" aria-label="Top load">
            <Label>Top load</Label>
            <div style={{ fontSize: 24, fontWeight: 700 }}>{topLoad ? `${fmtW(topLoad.kg, unit)} ${unit}` : "—"}</div>
            {topLoad && <div style={{ fontSize: 12, color: C.muted }}>{topLoad.source}</div>}
          </div>
          {measured.length > 0 && (
            <div>
              <Label>Avg Force (Tindeq)</Label>
              <div style={{ fontSize: 22, fontWeight: 700, color: C.green }}>
                {fmtW(measured.reduce((sum, load) => sum + load.kg, 0) / measured.length, unit)} {unit}
              </div>
            </div>
          )}
          {hasPeak && (
            <div>
              <Label>Peak Force</Label>
              <div style={{ fontSize: 22, fontWeight: 700, color: C.orange }}>
                {fmtW(sessionPeak, unit)} {unit}
              </div>
            </div>
          )}
        </div>
      </Card>

      {sets.map(({ setNum, reps: sReps }) => (
        <Card key={setNum}>
          <div style={{ fontSize: 13, color: C.muted, marginBottom: 10 }}>Set {setNum}</div>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ color: C.muted }}>
                <th style={{ textAlign: "left", paddingBottom: 6 }}>Rep</th>
                <th style={{ textAlign: "right", paddingBottom: 6 }}>Load</th>
                <th style={{ textAlign: "right", paddingBottom: 6 }}>{pullClock ? "Pull time" : "Time"}</th>
                {hasPeak  && <th style={{ textAlign: "right", paddingBottom: 6 }}>Peak F</th>}
              </tr>
            </thead>
            <tbody>
              {sReps.map(r => {
                const load = summaryLoad(r);
                const plan = recordedPlanKg(r);
                return <tr key={r.id || `${r.hand}-${r.rep_num}`} style={{ borderTop: `1px solid ${C.border}` }}>
                  <td style={{ padding: "6px 0" }}>{r.hand} {r.rep_num}
                    {isMixedDomainRep(r) && <div>{MIXED_DOMAIN_LABELS[mixedDomainMetadata(r).zone]}</div>}
                    <RepResultDetails rep={r} />
                  </td>
                  <td style={{ textAlign: "right" }}>
                    {load.kg ? `${fmtW(load.kg, unit)} ${unit}` : "—"}
                    {load.source && <div style={{ fontSize: 11, color: C.muted }}>{load.source}</div>}
                    {plan > 0 && <div style={{ fontSize: 11, color: C.muted }}>Plan {fmtW(plan, unit)} {unit}</div>}
                  </td>
                  <td style={{ textAlign: "right", color: isMixedDomainRep(r) ? C.text : displayedRepTime(r.actual_time_s, r.force_recording) >= r.target_duration ? C.green : C.text }}>
                    {fmtTime(displayedRepTime(r.actual_time_s, r.force_recording))}
                  </td>
                  {hasPeak && (
                    <td style={{ textAlign: "right", color: C.orange }}>
                      {sane(r.peak_force_kg) ? `${fmtW(r.peak_force_kg, unit)} ${unit}` : "—"}
                    </td>
                  )}
                </tr>;
              })}
            </tbody>
          </table>
        </Card>
      ))}

      {volume && currentSet === 1 && setComplete && onAddSet && <Card>
        <strong>Volume Beta: second set planned</strong>
        <p style={{ color: C.muted }}>Same target weights and reps. Each hand gets five minutes of rest, including time spent training the other hand.</p>
        <Btn onClick={onAddSet} style={{ width: '100%', padding: '14px 0' }}>Continue to set 2</Btn>
      </Card>}

      {!volume && !config.peakTest && (!config.mixedDomainPlan || setComplete) && currentSet < MAX_OPTIONAL_SETS && onAddSet && (
        <>
          {setSuggestion?.recommend && (
            <div style={{
              marginBottom: 10, padding: "10px 12px", borderRadius: 10,
              background: C.green + "18", border: `1px solid ${C.green}55`,
              color: C.text, fontSize: 13, lineHeight: 1.45,
            }}>
              <strong style={{ color: C.green }}>Good set.</strong>{" "}
              {setSuggestion.text}
            </div>
          )}
          <Btn onClick={onAddSet} style={{ width: "100%", marginBottom: 12, padding: "14px 0" }}>
            {currentSet < (config.plannedSets || 1) ? `Continue to set ${currentSet + 1} of ${config.plannedSets}` : `+ Add another set (${currentSet + 1} of ${MAX_OPTIONAL_SETS})`}
          </Btn>
        </>
      )}

      <div style={{ display: "flex", gap: 12 }}>
        <Btn onClick={() => downloadCSV(reps)} color={C.muted} style={{ flex: 1 }}>
          ↓ Export CSV
        </Btn>
        <Btn onClick={onDone} style={{ flex: 2 }}>
          {volume || config.plannedSets > 1 ? 'Finish today' : 'Done'}
        </Btn>
      </div>
    </PageFrame>
  );
}

// ──────────────────────────────────────────────────────────────

// AUTO-REP SCREEN (Tindeq-driven flow)

// ──────────────────────────────────────────────────────────────

export function AutoRepSessionView({ session, onRepDone, onAbort, tindeq, visible = true, unit = "lbs", history = [] }) {
  const { config, currentSet = 1, currentRep, activeHand, refWeights, sessionReps = [] } = session;
  const lastTimeS = useLastTime({ history, config, currentSet, currentRep, activeHand, sessionReps });
  const handLabel = config.hand === "Both"
    ? (activeHand === "L" ? "Left Hand" : "Right Hand")
    : config.hand === "L" ? "Left Hand" : "Right Hand";

  // Program-recommended target weight for the active hand.
  // Held constant in ordinary sets; the beta runner changes it per domain.
  // In ordinary sets the user hangs the same load each rep and
  // we record how actual_time_s changes. Those rep-time curves then feed
  // the next session's prescription via the three-exp curve fit. We
  // intentionally do NOT discount the suggested weight by within-set
  // fatigue.
  const suggestedKg = useMemo(
    () => suggestWeight(refWeights?.[activeHand] ?? null, 0),
    [refWeights, activeHand]
  );

  // Explicit pre-pull selection; never infer a new target from sagging force.
  // The program prescription stays intact, while the chosen target controls
  // acquisition, averaging and force-loss detection for this attempt.
  const [targetInput, setTargetInput] = useState(() => session.retryTargetKg > 0 ? String(toDisp(session.retryTargetKg, unit)) : '');
  const inputKg = fromDisp(Number(targetInput), unit);
  const manualKg = session.retryTargetKg > 0 && targetInput === String(toDisp(session.retryTargetKg, unit))
    ? session.retryTargetKg : targetInput.trim() && Number.isFinite(inputKg) && inputKg > 0 && inputKg < 200 ? inputKg : null;
  const targetKg = manualKg ?? suggestedKg;
  const chosenTargetRef = useRef(null);
  chosenTargetRef.current = manualKg;
  const repManualKgRef = useRef(null);

  // Keep Tindeq's target ref in sync so the force gauge & auto-fail threshold
  // reflect the explicitly chosen target during the rep.
  useEffect(() => {
    if (visible) tindeq.targetKgRef.current = targetKg;
  }, [tindeq.targetKgRef, targetKg, visible]);

  const [startError, setStartError] = useState(null);
  const [streamAttempt, setStreamAttempt] = useState(0);
  const [repActive, setRepActive] = useState(false);
  const [elapsed,   setElapsed]   = useState(0);
  const startTimeRef = useRef(null);
  const timerRef     = useRef(null);
  // Re-entrancy guard for handleRepEnd. BLE force-stream noise can make
  // auto-detect fire onRepEnd twice for one physical rep; without a
  // guard the second call logged a duplicate rep. The manual flow gets
  // this for free (its end handler bails when startTimeRef is null);
  // this is the auto-flow equivalent. Starts true — no rep is armed
  // until handleRepStart runs.
  const repEndedRef = useRef(true);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  const handleRepEnd = useCallback((stats) => {
    if (repEndedRef.current) return;  // already ended — ignore until next rep arms
    repEndedRef.current = true;
    clearInterval(timerRef.current);
    setRepActive(false);
    setElapsed(0);
    const completed = finalizeDeviceActivity(stats, startTimeRef.current ?? Date.now(), Date.now());
    startTimeRef.current = null;
    onRepDone({ ...completed, manualLoadKg: repManualKgRef.current, failed: false, endSession: stats.endSession === true });
  }, [onRepDone]);

  const finishAttempt = useCallback(({ endSession = false, explicit = false } = {}) => {
    if (repEndedRef.current) { if (endSession) onAbort(); return; }
    // Explicit button-driven interruptions still hold the handle, so gate
    // the next pull on a zero check. Implicit paths (tab navigation, End
    // Session) assume the user physically released and skip the gate.
    handleRepEnd({ ...tindeq.endRepAndRequireRelease({ requireZero: explicit }),
      failureValid: false, endReason: 'interrupted', endSession });
  }, [handleRepEnd, onAbort, tindeq]);
  const finishAttemptRef = useRef(finishAttempt);
  finishAttemptRef.current = finishAttempt;

  const handleRepStart = useCallback(() => {
    repManualKgRef.current = chosenTargetRef.current;
    repEndedRef.current = false;  // re-arm the end guard for this rep
    startTimeRef.current = Date.now();
    setRepActive(true);
    setElapsed(0);
    timerRef.current = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startTimeRef.current) / 1000));
    }, 100);
  }, []);

  // Keep the same detector/callbacks while the hook tries a brief reconnect.
  const streamAvailable = tindeq.connected || tindeq.reconnecting;
  useEffect(() => {
    if (!streamAvailable || !visible) return;
    tindeq.targetKgRef.current = targetKg;
    let disposed = false;
    setStartError(null);
    Promise.resolve(tindeq.startAutoDetect(handleRepStart, handleRepEnd)).catch(() => {
      if (!disposed) setStartError("Tindeq could not start. Release the handle and try again.");
    });
    return () => {
      disposed = true;
      // Navigation is an explicit interruption. StrictMode's visible replay
      // must not save a fake attempt or duplicate a completed one.
      if (!visibleRef.current && !repEndedRef.current) finishAttemptRef.current();
      tindeq.targetKgRef.current = null;
      Promise.resolve(tindeq.stopAutoDetect({ observeRelease: repEndedRef.current })).catch(() => {});
      clearInterval(timerRef.current);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamAvailable, streamAttempt, visible]); // re-arm only on the visible training tab

  const holdSeconds = Number(creditedSeconds(tindeq.forceLoss, elapsed));
  const timerRunning = tindeq.forceLoss?.status !== 'complete' && tindeq.forceLoss?.pendingEndTs == null;
  const timeLabel = config.mixedDomainPlan && !['adjusted', 'capped_at_original', 'adjusted_reference'].includes(config.mixedLoadAdjustment?.status)
    ? 'Fresh reference' : 'Target';

  // Discard the current attempt without saving and re-arm. Bumping
  // streamAttempt re-runs the detector effect; the end guard is set to
  // true first so the cleanup doesn't synthesize a saved rep on the way out.
  const redoRep = useCallback(() => {
    if (repEndedRef.current) return;
    repEndedRef.current = true;
    tindeq.endRepAndRequireRelease?.({ requireZero: true });
    clearInterval(timerRef.current);
    setRepActive(false);
    setElapsed(0);
    startTimeRef.current = null;
    setStreamAttempt(attempt => attempt + 1);
  }, [tindeq]);

  const interruptPrompt = useInterruptPrompt(tindeq, repActive);
  const liveSignal = tindeq.connected && !tindeq.signalRecovering;

  return <SessionBoundary render={() => (
    <PageFrame style={{ padding: "20px 16px" }}>
      {/* Header — single-set under curve-trust commit C; just show
          grip + hand. The "Set X of Y" line is gone. */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
        <div>
          <div style={{ fontSize: 18, fontWeight: 700 }}>{config.grip} · {handLabel}</div>
        </div>
        <Btn small color={C.red} onClick={() => finishAttempt({ endSession: true })}>End Session</Btn>
      </div>

      <RepCounter config={config} currentSet={currentSet} currentRep={currentRep} />
      <HiddenDuringRep active={repActive}>
        <MixedHoldInfo config={config} currentRep={currentRep} />
      </HiddenDuringRep>
      {startError && !repActive && <div role="alert" style={{ color: C.red }}>
        <p>{startError}</p>
        <Btn onClick={() => setStreamAttempt(attempt => attempt + 1)}>Retry Tindeq</Btn>
      </div>}

      {/* Status card first — the big hold timer must never scroll
          below the fold mid-rep. Live charts moved below the force
          gauge (June 2026); they're between-rep reading material. */}
      <Card style={{ textAlign: "center", padding: "32px 16px", marginTop: 12 }}>
        {repActive ? (
          <>
            <div style={{
              fontSize: 96, fontWeight: 900, lineHeight: 1,
              color: timerRunning ? (holdSeconds >= config.targetTime && !config.mixedDomainPlan ? C.green : C.blue) : C.muted,
              fontVariantNumeric: "tabular-nums",
            }}>
              {holdSeconds.toFixed(1)}s
            </div>
            {/* Rendered through brief signal drops (live values blank out) so
                the targets never disappear mid-hold. */}
            <ForceGauge force={liveSignal ? tindeq.force : null} avg={liveSignal ? tindeq.avgForce : null}
              peak={liveSignal ? tindeq.peak : null} targetKg={targetKg} unit={unit}
              showUnavailable={tindeq.signalRecovering} showSecondary={false}
              targetTime={`${config.targetTime}s`} targetTimeLabel={timeLabel === 'Target' ? 'Target time' : timeLabel} />
            <LastTimeLine seconds={lastTimeS} holdSeconds={holdSeconds} />
          </>
        ) : (
          <>
            <HandCue hand={activeHand} />

            {/* Program-recommended target weight */}
            <div style={{
              fontSize: 11, color: C.muted, letterSpacing: 1.2,
              textTransform: "uppercase", marginBottom: 2,
            }}>
              {manualKg != null ? "Your target" : "Program target"}
            </div>
            <div style={{
              fontSize: 44, fontWeight: 900, color: C.blue,
              lineHeight: 1, marginBottom: 14,
              fontVariantNumeric: "tabular-nums",
            }}>
              {targetKg != null ? `${fmtW(targetKg, unit)} ${unit}` : "—"}
            </div>

            <div style={{ fontSize: 40, marginBottom: 8 }}>⬇</div>
            <div role="status" style={{ fontSize: 22, fontWeight: 700, color: C.text }}>
              {tindeq.releaseCheckRequired || tindeq.zeroing ? "Release and zero the handle before your next pull" : tindeq.awaitingRelease ? "Release the handle fully before your next pull" : `Pull to begin rep ${currentRep + 1}`}
            </div>
            <div style={{ fontSize: 13, color: C.muted, marginTop: 8 }}>
              {timeLabel}: <strong>{config.targetTime}s</strong> · Release when done
            </div>
          </>
        )}
      </Card>

      {/* Below the timer card, so it never pushes the timer down when a
          rep starts. */}
      {repActive && <div style={{ marginTop: 12 }}>
        <Btn onClick={() => finishAttempt({ explicit: true })}>Rep interrupted</Btn>
      </div>}

      {!repActive && <details style={{ marginTop: 12 }}>
        <summary style={{ cursor: 'pointer', color: C.blue }}>Adjust target weight</summary>
        <label style={{ display: 'block', marginTop: 12 }}>
          Target weight ({unit})
          <input type="number" min="0" step="any" inputMode="decimal"
            value={targetInput} placeholder={suggestedKg != null ? fmtW(suggestedKg, unit) : ''}
            onChange={e => { if (repEndedRef.current) setTargetInput(e.target.value); }}
            style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: 6,
              padding: 12, borderRadius: 8, background: C.bg, color: C.text, border: `1px solid ${C.border}`, fontSize: 18 }} />
        </label>
        <p style={{ color: C.muted }}>Choose before pulling. This target applies to this rep; the original recommendation is kept in your history.</p>
        {manualKg != null && <Btn small onClick={() => setTargetInput('')}>Use program target</Btn>}
      </details>}
      {!repActive && <UnloadedZeroCheck tindeq={tindeq} />}

      {/* Live force */}
      {!repActive && tindeq.connected && (
        <Card style={{ marginTop: 12 }}>
          <ForceGauge
            force={tindeq.force}
            avg={tindeq.avgForce}
            peak={tindeq.peak}
            targetKg={targetKg}
            unit={unit}
          />
        </Card>
      )}


      {/* Live rep-curve preview (same component as the manual flow) —
          below the timer + gauge so the clock stays on-screen. Not drawn
          while a rep is running. */}
      {!repActive && <div style={{ marginTop: 12 }}>
        <LiveRepCurveCard
          history={history}
          config={config}
          currentSet={currentSet}
          activeHand={activeHand}
          sessionReps={sessionReps}
          refWeights={refWeights}
          unit={unit}
        />

        <LiveRecoveryCard
          history={history}
          config={config}
          currentSet={currentSet}
          activeHand={activeHand}
          sessionReps={sessionReps}
        />
      </div>}
      {interruptPrompt.show && (
        <InterruptPrompt
          tindeq={tindeq}
          onContinue={() => { if (tindeq.continueCurrentRep?.()) interruptPrompt.dismiss(); }}
          onInterrupted={() => { interruptPrompt.dismiss(); finishAttempt({ explicit: true }); }}
          onRedo={() => { interruptPrompt.dismiss(); redoRep(); }}
        />
      )}
    </PageFrame>
  )} />;
}

function MixedHoldInfo({ config }) {
  if (!config.mixedDomainPlan) return null;
  return <div style={{ marginTop: 12, fontSize: 16, fontWeight: 700 }}>
    Chaos Machine (Beta) · {MIXED_DOMAIN_LABELS[config.goal]}
  </div>;
}
