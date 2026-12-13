import { manualHistoryLoad, recordedPlanKg, editedRepLoad, historySessionStart, validHistoryRep } from "../model/historyEntry.js";
import { displayedRepTime, editedRepTime } from "../model/pullMeasurement.js";
import { isPeakMeasurement, isValidPeakMeasurement } from '../model/peakTest.js';
import { isPeakTestRep } from '../model/peakForce.js';
import { RepResultDetails } from "./cards/RepResultDetails.jsx";
import { isMixedDomainRep, mixedDomainMetadata, MIXED_DOMAIN_LABELS } from '../model/mixedDomain.js';
// ──────────────────────────────────────────────────────────────
// HISTORY VIEW
// ──────────────────────────────────────────────────────────────
// The "History" tab — four-domain (fingers / workout / climbing / weight)
// session log with full edit capabilities for finger-training reps.
//
// Fingers domain: per-session cards with rep chips. Click ✏️ to enable
// per-rep editing — tap a chip to edit load/time/hand, + to add a rep,
// × to delete. Also supports manual session entry via "+ Session"
// (date, grip, zone, repeating rep entries with auto-alternating L/R).
// Per-session notes are persisted in the parent via onNoteChange.
//
// Workout domain: delegates to WorkoutHistoryView (strength-training log).
//
// Climbing domain: delegates to ClimbingHistoryList (date-grouped climbs).
//
// All mutations dispatch through callbacks (onUpdateRep / onAddRep /
// onDeleteRep / onDeleteSession / onUpdateSession / onDeleteActivity)
// so this view doesn't reach into the parent's state directly.

import React, { useMemo, useRef, useState } from "react";
import { SectionSelector } from "../ui/SectionSelector.jsx";
import { C } from "../ui/theme.js";
import { Card, Btn, Disclosure, PageFrame } from "../ui/components.jsx";
import {
  fmt1, fmtW, fmtTime, toDisp, fromDisp, fmtClock, bwOnDate, fmtDay } from "../ui/format.js";
import { ymdLocal } from "../util.js";
import { effectiveLoad, isShortfall } from "../model/prescription.js";
import { TARGET_OPTIONS } from "../model/zones.js";
import {
  loadLS, saveLS,
  LS_BW_LOG_KEY, LS_HISTORY_DOMAIN_KEY, LS_WORKOUT_LOG_KEY,
  LS_REP_DELETED_SLOTS_KEY, LS_REP_SLOT_DELETE_QUEUE_KEY,
  LS_BW_DIRTY_KEY, markDirty, clearDirty,
} from "../lib/storage.js";
import { nextRepInSet } from "../lib/repSlotDeletionQueue.js";
import { WorkoutHistoryView } from "./WorkoutHistoryView.jsx";
import { ClimbingHistoryList } from "./ClimbingHistoryList.jsx";
import { CalendarHeatmap } from "./CalendarHeatmap.jsx";
import { useLSValue } from "../hooks/useLSValue.js";
import { CookednessSlider } from "./cards/CookednessSlider.jsx";
import { RepCurveChart } from "./cards/RepCurveChart.jsx";
import { buildRepCurveBundle, buildPhysModel } from "../model/repCurveData.js";
import { RecoveryChart } from "./cards/RecoveryChart.jsx";
import { buildRecoveryBundle } from "../model/recoveryDynamics.js";
import { deleteBW } from "../lib/sync.js";
import { BadgeCollection } from "./cards/BadgeCollection.jsx";
import { ClimbingPrBadgeCollection } from "./cards/ClimbingPrBadgeCollection.jsx";
import { BodyWeightEntry } from "./BodyWeightEntry.jsx";
import { ForceDurationHistoryCard } from "./analysis/ForceDurationHistoryCard.jsx";

const HISTORY_DOMAIN_OPTIONS = [
  ["fingers", "🖐 Fingers"],
  ["workout", "🏋️ Workout"],
  ["climbing", "🧗 Climbing"],
  ["weight", "⚖️ Weight"],
];
const HISTORY_DOMAINS = new Set(HISTORY_DOMAIN_OPTIONS.map(([key]) => key));

// Default hand for the "+ Add rep" picker. Resolution order:
//   1. STICKY — the last hand you added to THIS session (sessKey match),
//      so a run of same-hand adds (e.g. logging the right side you did
//      after a Tindeq dropout) stays on that hand instead of resetting.
//   2. the session's own hand (single-hand session).
//   3. for a Both session, alternate away from the last rep's hand.
//   4. fall back to "L".
// Pure + exported so the resolution is unit-testable without driving the
// whole History render tree.
export function addRepDefaultHand({ sticky, sessKey, sessHand, reps }) {
  if (sticky && sticky.sessKey === sessKey &&
      (sticky.hand === "L" || sticky.hand === "R")) {
    return sticky.hand;
  }
  if (sessHand === "L" || sessHand === "R") return sessHand;
  if (sessHand === "B") {
    const lastHand = reps && reps.length ? reps[reps.length - 1].hand : null;
    return lastHand === "L" ? "R" : "L";
  }
  return "L";
}

// "B" when a set of reps has both hands, else the one hand, else the fallback
// (legacy "B" rows and rows without a hand).
function handOfReps(reps, fallback) {
  const hands = new Set(reps.map(r => r.hand));
  if (hands.has("L") && hands.has("R")) return "B";
  if (hands.has("L")) return "L";
  if (hands.has("R")) return "R";
  return fallback;
}

export function HistoryView({
  history,
  // Future-dated rows remain editable but cannot supply evidence.
  trainingHistory = history,
  freshMap = null,
  threeExpPriors = null,
  onDownload, unit = "lbs", bodyWeight = null,
  onBwSave,
  onDeleteSession, onUpdateSession,
  onDeleteRep, onUpdateRep, onAddRep,
  notes = {}, onNoteChange,
  activities = [], onDeleteActivity = () => {}, onUpdateActivity = () => {},
  defaultWorkouts = {},
  onDeleteWorkoutSession = () => {},
  onUpdateWorkoutSession = () => {},
  onDownloadWorkoutCSV = () => {},
  // Retroactive cookedness wiring. onSaveSessionCooked(sessionKey,
  // cooked|null) updates the session_cooked column on every rep in the
  // session. cookedOnDate(date) reads a legacy day rating, shown only
  // for a session without its own. Both default to no-ops so the view
  // still mounts cleanly without these wired in.
  cookedOnDate = () => null,
  onSaveSessionCooked = () => {},
  onDownloadClimbingCSV = () => {},
  gripPresets = [],
}) {
  const [domain, setDomain] = useState(() => {
    const savedDomain = loadLS(LS_HISTORY_DOMAIN_KEY);
    return HISTORY_DOMAINS.has(savedDomain) ? savedDomain : "fingers";
  });
  const switchDomain = (d) => { setDomain(d); saveLS(LS_HISTORY_DOMAIN_KEY, d); };
  // wLog for the year-at-a-glance heatmap — live via useLSValue, so a
  // cloud pull that merges in another device's sessions repaints the
  // heatmap without a remount (the old mount-only read went stale).
  // The raw snapshot is referentially stable between writes; deriving
  // the [] fallback inside a memo keyed on it preserves the identity
  // the heatmap's expensive per-day rollup memo depends on.
  const wLogRaw = useLSValue(LS_WORKOUT_LOG_KEY);
  const wLogForCalendar = useMemo(() => wLogRaw || [], [wLogRaw]);
  const climbingActivities = useMemo(
    () => activities
      .filter(activity => activity.type === "climbing")
      .slice()
      .sort((a, b) => (b.date || "").localeCompare(a.date || "")),
    [activities]
  );
  const [grip,        setGrip]        = useState("");
  const [hand,        setHand]        = useState("");
  const [target,      setTarget]      = useState(0);
  const [editKey,     setEditKey]     = useState(null);
  // Null follows the current session. Only a picker tap stages a bulk edit.
  const [editHand,    setEditHand]    = useState(null);
  const [correctedDate, setCorrectedDate] = useState("");
  const [correctedTime, setCorrectedTime] = useState("");
  const [editGrip,    setEditGrip]    = useState(null);
  const [editTarget,  setEditTarget]  = useState(null); // target_duration seconds
  const [noteKey,     setNoteKey]     = useState(null); // session currently showing note editor
  // Per-rep editing
  const [repEditMode, setRepEditMode] = useState(null);        // cardKey with reps in edit mode
  const [editingRep,  setEditingRep]  = useState(null);        // { sessKey: cardKey, repIdx, rep, initial }
  const [addingRep,   setAddingRep]   = useState(null);        // cardKey being added to
  const [editRepLoad, setEditRepLoad] = useState("");          // display-unit load (edit or add)
  const [editRepTime, setEditRepTime] = useState("");          // seconds (edit or add)
  const [editRepHand, setEditRepHand] = useState(null);
  const deletedSlots = useLSValue(LS_REP_DELETED_SLOTS_KEY);
  const pendingSlots = useLSValue(LS_REP_SLOT_DELETE_QUEUE_KEY);
  const [editRepRest, setEditRepRest] = useState("");          // seconds of rest_s (edit or add) — empty string means "leave existing value"
  // Sticky add-rep hand (2026-07): remembers the last hand you added
  // within a session so logging a run of the OTHER hand's reps (e.g. the
  // right side you did after a Tindeq dropout) doesn't snap the picker
  // back to the session's existing hand on every single rep — the bug
  // that kept saving manually-added R reps as L. Shape: { sessKey, hand }.
  const lastAddHandRef = useRef(null);
  // Manual session entry
  const [addingSession,    setAddingSession]    = useState(false);
  const [newSessDate,      setNewSessDate]      = useState(() => ymdLocal());
  const [newSessTime, setNewSessTime] = useState("");
  const [newSessGrip,      setNewSessGrip]      = useState("");
  const [newSessTarget,    setNewSessTarget]    = useState(TARGET_OPTIONS[0].seconds);
  const [newSessReps,      setNewSessReps]      = useState([]);  // [{ load, time, hand }]
  const [newRepLoad,       setNewRepLoad]       = useState("");
  const [newRepTime,       setNewRepTime]       = useState("");
  // The session list is capped for render performance (each card draws
  // rep-curve + recovery charts). The cap used to be a silent slice(0,30),
  // which made the "oldest" visible date depend on the active filter — all
  // grips reached back ~30 interleaved sessions (later floor) while a single
  // grip filter spanned ~30 of that grip's sessions (earlier floor), so the
  // same data looked like it started on different dates. Now it's an explicit,
  // expandable cap with a visible count.
  const SESSION_CAP = 30;
  const [showAllSessions, setShowAllSessions] = useState(false);
  // Cards whose charts are open. Charts start closed: drawing every card's
  // rep-curve and recovery charts up front (about 280 charts for 30
  // sessions) made the tab take several seconds to open.
  const [openCharts, setOpenCharts] = useState(() => new Set());
  const toggleCharts = cardKey => setOpenCharts(prev => {
    const next = new Set(prev);
    if (!next.delete(cardKey)) next.add(cardKey);
    return next;
  });

  const openRepEdit = (sessKey, repIdx, rep) => {
    setAddingRep(null);
    // The display rounds force to one decimal. Preserve the original values
    // when correcting a different field, including a move to the other hand.
    const initial = {
      load: fmtW(effectiveLoad(rep), unit),
      time: String(displayedRepTime(rep.actual_time_s, rep.force_recording)),
      rest: rep.rest_s != null ? String(rep.rest_s) : "",
    };
    setEditingRep({ sessKey, repIdx, rep, initial });
    setEditRepLoad(initial.load);
    setEditRepTime(initial.time);
    setEditRepHand(rep.hand === "L" || rep.hand === "R" ? rep.hand : null);
    setEditRepRest(initial.rest);
  };
  const closeRepEdit = () => { setEditingRep(null); setAddingRep(null); setEditRepHand(null); setEditRepRest(""); };

  const saveRepEdit = () => {
    if (!editingRep) return;
    const loadKg = fromDisp(parseFloat(editRepLoad), unit);
    const newTime = parseFloat(editRepTime);
    // Mirror the add-path guard in saveRepAdd: blank fields parse to
    // NaN, and an unguarded save used to write NaN straight into the
    // rep record, poisoning every downstream computation. Time is
    // required (it's the rep's identity); load is optional — when
    // blank leave the existing load intact. Reject invalid replacements.
    if (!Number.isFinite(newTime) || newTime <= 0) return;
    const { rep, initial } = editingRep;
    if (editRepLoad && editRepLoad !== initial.load && !validHistoryRep(loadKg, newTime)) return;
    const updates = {};
    if (editRepTime !== initial.time) {
      Object.assign(updates, editedRepTime(rep, newTime));
      if (rep.target_duration > 0) updates.failed = isMixedDomainRep(rep) ? false : isShortfall(newTime, rep.target_duration);
    }
    // Schema split (late May 2026). The "Load" field in the editor
    // means "what actually happened" — for Tindeq reps that's the
    // measured average force; for non-Tindeq reps that's the user's
    // manual entry. Writing to the right column keeps the read-side
    // fallback chain (effectiveLoad) returning the value the user
    // just typed in either case. prescribed_load_kg is intentionally
    // left untouched — the program's suggestion at write time is a
    // historical fact, not something to retconned via the editor.
    if (editRepLoad !== initial.load && Number.isFinite(loadKg) && loadKg > 0) {
      Object.assign(updates, editedRepLoad({ ...rep, ...updates }, loadKg));
    }
    if ((editRepHand === "L" || editRepHand === "R") && editRepHand !== rep.hand) {
      updates.hand = editRepHand;
      setEditHand(null); // A saved rep correction supersedes a pending session hand.
    }
    // Rest_s edit — only write if user typed a non-empty value (so
    // the field can be left blank to leave the existing value intact).
    if (editRepRest !== initial.rest && editRepRest.trim() !== "") {
      const restN = parseInt(editRepRest, 10);
      if (Number.isFinite(restN) && restN >= 0) updates.rest_s = restN;
    }
    if (Object.keys(updates).length) onUpdateRep(rep, updates);
    closeRepEdit();
  };

  const openRepAdd = (sessKey, sess) => {
    setEditingRep(null);
    setAddingRep(sessKey);
    setEditRepLoad("");
    setEditRepTime("");
    // Pre-select the hand the rep will save to so it's never a blank,
    // silent auto-derive (June 2026 fix) — and prefer the STICKY hand
    // (last one you added to this session) so logging a run of the OTHER
    // hand's reps doesn't snap back to the session's hand every rep
    // (2026-07 fix). See addRepDefaultHand for the resolution order.
    setEditRepHand(addRepDefaultHand({
      sticky: lastAddHandRef.current, sessKey,
      sessHand: sess?.sessionHand, reps: sess?.allReps,
    }));
    setEditRepRest("");   // empty = saveRepAdd will default to 20s (matches sync.js fallback)
  };

  // Preview and save the same slot. A deleted opener cannot be reused
  // even if that hand no longer has a visible rep.
  const addSlotFor = (sess) => {
    const slot = {
      date: sess.date, session_id: sess.allReps[0]?.session_id || null, hand: editRepHand,
      set_num: Math.max(1, ...sess.allReps.map(r => r.set_num || 1)),
    };
    const { repNum, openerDeleted } = nextRepInSet(history, slot, deletedSlots, pendingSlots);
    return { slot: { ...slot, rep_num: repNum }, openerDeleted };
  };

  const saveRepAdd = (sess, slot) => {
    const loadKg = fromDisp(parseFloat(editRepLoad), unit);
    const time   = parseFloat(editRepTime);
    if (!validHistoryRep(loadKg, time) || !historySessionStart(sess.date)) return;
    const existingReps = sess.allReps;
    // Remember this choice so the next add to this session defaults to it.
    lastAddHandRef.current = { sessKey: addingRep, hand: slot.hand };
    const newRep = {
      ...slot,
      session_started_at: existingReps.find(r => r.session_started_at)?.session_started_at,
      grip:            sess.grip,
      target_duration: sess.target_duration,
      actual_time_s:   time,
      ...manualHistoryLoad(loadKg),
      // rest_s: prefer the user's typed value if present, otherwise
      // mirror the previous rep's rest_s, otherwise default to 20s
      // (the protocol default for all three zones).
      rest_s:          (() => {
        const typed = parseInt(editRepRest, 10);
        if (Number.isFinite(typed) && typed >= 0) return typed;
        const prev = existingReps.length ? existingReps[existingReps.length - 1].rest_s : null;
        return Number.isFinite(prev) ? prev : 20;
      })(),
      failed:          isShortfall(time, sess.target_duration),
    };
    onAddRep(newRep);
    closeRepEdit();
  };

  const canAddRep = validHistoryRep(fromDisp(Number(newRepLoad), unit), Number(newRepTime));
  const sessionDateValid = !!historySessionStart(newSessDate, newSessTime);
  const canSaveSession = sessionDateValid && !!newSessGrip.trim() && newSessReps.length > 0;
  const saveNewSession = () => {
    const start = historySessionStart(newSessDate, newSessTime);
    if (!canSaveSession || !start || newSessReps.some(r =>
      !validHistoryRep(fromDisp(Number(r.load), unit), Number(r.time)))) return;
    const genId = () => { try { return crypto.randomUUID(); } catch { return `mr_${Date.now()}_${Math.random().toString(36).slice(2,9)}_${Math.random().toString(36).slice(2,5)}`; } };
    const sessionId = genId();
    const repsByHand = {};
    const reps = newSessReps.map((r, i) => {
      const loadKg = fromDisp(parseFloat(r.load), unit);
      const hand = r.hand || (i % 2 === 0 ? "L" : "R");
      // Numbered within each hand (L1, R1, L2, R2 …), as the runner numbers
      // them. One count across both hands left the second hand without a
      // rep 1, so its opener never reached the curve or the ladder.
      repsByHand[hand] = (repsByHand[hand] || 0) + 1;
      return {
        id:              genId(),   // unique id so addReps dedup doesn't drop reps 2+
        date:            newSessDate,
        ...start,
        grip:            newSessGrip.trim(),
        hand,
        target_duration: newSessTarget,
        actual_time_s:   parseFloat(r.time),
        ...manualHistoryLoad(loadKg),
        set_num:         1,
        rep_num:         repsByHand[hand],
        rest_s:          0,
        session_id:      sessionId,
        failed:          isShortfall(parseFloat(r.time), newSessTarget),
      };
    });
    // Pass all reps at once so addReps dedupes against the original state, not incremental updates
    onAddRep(reps);
    setAddingSession(false);
    setNewSessReps([]);
    setNewSessGrip("");
    setNewRepLoad(""); setNewRepTime("");
  };

  // Body weight log — live via useLSValue. Deletions below write the
  // filtered copy through saveLS, whose notification re-renders this
  // (and every other subscriber: BwPrompt, the analysis views) — no
  // shadow React state to keep in sync, and BW entries logged from
  // other tabs or merged by the cloud reconcile appear immediately.
  const [weightEditor, setWeightEditor] = useState(null);
  const bwRaw = useLSValue(LS_BW_LOG_KEY);
  const bwLog = useMemo(() => bwRaw || [], [bwRaw]);

  // Sorted descending for display + the BW Log card. Anomaly detection
  // flags entries that differ from the rolling median by > 15%, so
  // a stale legacy entry (e.g. a 82 kg row in a 71 kg history) is
  // surfaced as red for easy cleanup.
  const bwLogSorted = useMemo(() => {
    return [...bwLog]
      .filter(e => e && e.date && Number(e.kg) > 0)
      .sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  }, [bwLog]);
  const bwMedian = useMemo(() => {
    if (bwLogSorted.length === 0) return null;
    const sorted = bwLogSorted.map(e => Number(e.kg)).sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }, [bwLogSorted]);
  const handleDeleteBW = async (date) => {
    // Native confirm — same pattern the session-delete buttons use.

    if (!window.confirm(`Delete body weight entry for ${date}?\n\nThis removes it locally and from the cloud.`)) return;
    // NEW array through saveLS — never mutate bwLog in place, it's
    // the shared snapshot every subscriber renders from.
    const next = bwLog.filter(e => e.date !== date);
    saveLS(LS_BW_LOG_KEY, next);
    // Record the deletion intent BEFORE the cloud call (dirty-key
    // sync model — see storage.js). If the delete fails, the date
    // stays dirty with no local entry; useUserSettings' BW reconcile
    // recognizes that as a pending delete, drops the cloud copy from
    // the merge, and retries — instead of resurrecting the entry.
    markDirty(LS_BW_DIRTY_KEY, date);
    deleteBW(date).then(ok => {
      if (!ok) {
        console.warn(`BW cloud delete failed for ${date} — will retry on next sync`);
        return;
      }
      // Confirm only if the entry is still absent locally (the user
      // could have re-logged the same date while the delete was in
      // flight — that newer write's push owns the mark).
      const stillGone = !(loadLS(LS_BW_LOG_KEY) || []).some(e => e?.date === date);
      if (stillGone) clearDirty(LS_BW_DIRTY_KEY, date);
    });
  };

  const grips = useMemo(() => [...new Set(history.map(r => r.grip).filter(Boolean))].sort(), [history]);

  const filtered = useMemo(() => history.filter(r =>
    (!grip   || r.grip === grip) &&
    (!hand   || r.hand === hand || r.hand === "B") &&  // "Both" sessions visible under any hand filter
    (!target || r.target_duration === target)
  ), [history, grip, hand, target]);

  // The map is a history explorer, not a target-duration filter result:
  // target pills continue to scope the session list, while grip and hand
  // scope both the list and the force-duration map.
  const hasForceDurationData = useMemo(() => trainingHistory.some(r =>
    (!grip || r.grip === grip) &&
    (!hand || r.hand === hand || r.hand === "B") &&
    effectiveLoad(r) > 0 && Number(r.actual_time_s) > 0
  ), [trainingHistory, grip, hand]);

  // Group by (session_id, date) so a session_id that spans multiple dates
  // renders as separate cards per date. Backfilled sessions and Both-mode
  // runs that cross midnight can legitimately have the same session_id on
  // two different dates; under a session_id-only key the second date's
  // reps would be hidden inside the first date's card and the displayed
  // date would depend on iteration order. Keying on the pair keeps each
  // date visible and the group's displayed date honest.
  // Derive `hand` from the union of rep hands so a Both-mode session
  // with L and R reps shows "Both" (not just the first rep's hand).
  // `reps` and `hand` follow the filters (what the card shows); `allReps` and
  // `sessionHand` are the whole session, which edit, delete and add act on.
  // A hand filter used to make a two-hand session look one-handed, so Done
  // rewrote the hidden hand's reps and Delete removed reps it never counted.
  const grouped = useMemo(() => {
    const keyOf = r => `${r.session_id || r.date}|${r.date}`;
    const map = {};
    for (const r of filtered) {
      const key = keyOf(r);
      if (!map[key]) map[key] = { date: r.date, grip: r.grip, hand: r.hand, target_duration: r.target_duration, reps: [], allReps: [] };
      map[key].reps.push(r);
    }
    for (const r of history) map[keyOf(r)]?.allReps.push(r);
    for (const sess of Object.values(map)) {
      sess.hand = handOfReps(sess.reps, sess.hand);
      sess.sessionHand = handOfReps(sess.allReps, sess.hand);
    }
    return Object.values(map).sort((a, b) => a.date < b.date ? 1 : -1);
  }, [filtered, history]);

  // Per-card chart inputs, hoisted out of the render path. The session
  // cards used to call buildRepCurveBundle + buildPhysModel inline in
  // the .map() — both walk full history, so every keystroke in any
  // editor re-ran them for every visible card. Build them once per
  // (grouped, history) change instead, keyed by the same
  // `${session_id}|${date}` identity the grouping uses, and let the
  // cards look their bundles up. Only the visible slice is computed
  // (same SESSION_CAP slicing as the render), so collapsing back from
  // "show all" stays cheap. Map value: an entry per rendered hand —
  // empty array means "valid session but no per-hand reps", which the
  // render distinguishes from "no charts at all" (missing key). A null
  // value means the card has charts but they are closed, so nothing is fit.
  const chartDataByCard = useMemo(() => {
    const map = new Map();
    for (const sess of (showAllSessions ? grouped : grouped.slice(0, SESSION_CAP))) {
      const cardKey = `${sess.reps[0]?.session_id || sess.date}|${sess.date}`;
      const validReps = sess.reps;
      if (validReps.some(r => isMixedDomainRep(r) || isPeakMeasurement(r))) continue;
      if (validReps.length < 2) continue;
      const hands = sess.hand === "B"
        ? ["L", "R"].filter(h => validReps.some(r => r.hand === h))
        : [sess.hand];
      if (hands.length === 0) continue;
      if (!openCharts.has(cardKey)) {
        if (hands.some(h => validReps.some(r => r.hand === h && Number(r.set_num ?? 1) === 1))) map.set(cardKey, null);
        continue;
      }
      const entries = [];
      for (const handKey of hands) {
        const handReps = validReps
          .filter(r => r.hand === handKey && Number(r.set_num ?? 1) === 1)
          .sort((a, b) =>
            (a.set_num ?? 1) - (b.set_num ?? 1)
            || (a.rep_num ?? 0) - (b.rep_num ?? 0)
          );
        if (handReps.length === 0) continue;
        const rep1 = handReps[0];
        const restS = rep1.rest_s ?? 20;
        const bundle = buildRepCurveBundle({
          history: trainingHistory,
          grip: sess.grip, hand: handKey,
          numReps: handReps.length,
          firstRepTime: rep1.actual_time_s,
          restSeconds: restS,
          actualReps: handReps,
          targetDuration: sess.target_duration,
          beforeDate: sess.date,
        });
        // physModel feeds the recovery chart, which only renders for
        // 2+ reps — skip the fit entirely below that.
        const physModel = handReps.length >= 2
          ? buildPhysModel(trainingHistory, handKey, sess.grip)
          : null;
        entries.push({ handKey, handReps, rep1, restS, bundle, physModel });
      }
      map.set(cardKey, entries);
    }
    return map;
  }, [grouped, trainingHistory, showAllSessions, openCharts]);

  return (
    <PageFrame style={{ padding: "20px 16px" }}>
      <Card style={{ padding: "20px 18px" }}>
        <h2 style={{ margin: "0 0 20px", fontSize: 26 }}>History</h2>
        <SectionSelector label="History category" value={domain} onChange={switchDomain}
          options={HISTORY_DOMAIN_OPTIONS} />
        {["fingers", "workout", "climbing"].includes(domain) && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 16 }}>
            {domain === "fingers" && <Btn style={{ flex: 1, minHeight: 44 }} onClick={() => { setAddingSession(s => !s); setNewSessDate(ymdLocal()); setNewSessTime(""); setNewSessGrip(""); setNewSessTarget(TARGET_OPTIONS[0].seconds); setNewSessReps([]); setNewRepLoad(""); setNewRepTime(""); }} color={addingSession ? C.red : C.green}>＋ Session</Btn>}
            <Btn style={{ flex: 1, minHeight: 44, background: C.bg, border: `1px solid ${C.border}`, color: C.text }} onClick={() => {
              if (domain === "workout") onDownloadWorkoutCSV(loadLS(LS_WORKOUT_LOG_KEY) || []);
              else if (domain === "climbing") onDownloadClimbingCSV();
              else onDownload();
            }}>Export CSV</Btn>
          </div>
        )}
      </Card>

      {/* Domain-specific achievements share one stable slot above the
          all-activity calendar, so switching domains doesn't move the
          collection to a different level of the page. */}
      {domain === "fingers" && <BadgeCollection history={trainingHistory} />}
      {domain === "climbing" && <ClimbingPrBadgeCollection climbs={climbingActivities} />}

      {/* ── Add Session form ── */}
      {domain === "fingers" && addingSession && (
        <Card style={{ marginBottom: 16, background: "#0d1f0d" }}>
          <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10, color: C.green }}>New session</div>
          {/* Date */}
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
            <span style={{ fontSize: 12, color: C.muted, width: 40 }}>Date</span>
            <input type="date" aria-label="Session date" max={ymdLocal()} value={newSessDate} onChange={e => setNewSessDate(e.target.value)}
              style={{ flex: 1, minWidth: 0, background: C.border, border: "none", borderRadius: 6, padding: "4px 8px", color: C.text, fontSize: 13 }} />
          </div>
          <label style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 10, fontSize: 12, color: C.muted }}>
            Start time (optional, local)
            <input type="time" aria-label="Start time" value={newSessTime} onChange={e => setNewSessTime(e.target.value)}
              style={{ minWidth: 0, background: C.border, border: "none", borderRadius: 6, padding: "4px 8px", color: C.text }} />
          </label>
          {!sessionDateValid ? <p role="alert">Choose a valid date and time up to now.</p>
            : !newSessTime && history.some(r => r.date === newSessDate && r.grip === newSessGrip.trim()) &&
              <p style={{ fontSize: 12, color: C.muted }}>Another session on this grip is logged that day. Enter the start time if known. If the order is unclear, affected holds count as work only.</p>}
          {/* Grip */}
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
            <span style={{ fontSize: 12, color: C.muted, width: 40 }}>Grip</span>
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap", flex: 1 }}>
              {gripPresets.map(g => (
                <button key={g} onClick={() => setNewSessGrip(g)} style={{
                  padding: "4px 10px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 12,
                  background: newSessGrip === g ? C.orange : C.border,
                  color: newSessGrip === g ? "#fff" : C.muted,
                }}>{g}</button>
              ))}
              <input value={newSessGrip} onChange={e => setNewSessGrip(e.target.value)}
                placeholder="or type…"
                style={{ flex: 1, minWidth: 70, background: C.border, border: "none", borderRadius: 6, padding: "4px 8px", color: C.text, fontSize: 12 }} />
            </div>
          </div>
          {/* Zone */}
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
            <span style={{ fontSize: 12, color: C.muted, width: 40 }}>Zone</span>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 4, minWidth: 0 }}>
              {TARGET_OPTIONS.map(o => (
                <button key={o.seconds} onClick={() => setNewSessTarget(o.seconds)} style={{
                  padding: "4px 10px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 12, fontWeight: 600,
                  background: newSessTarget === o.seconds ? C.blue : C.border,
                  color: newSessTarget === o.seconds ? "#fff" : C.muted,
                }}>{o.label}</button>
              ))}
            </div>
          </div>
          {/* Reps list */}
          {newSessReps.length > 0 && (
            <div style={{ marginBottom: 10 }}>
              <div style={{ fontSize: 11, color: C.muted, marginBottom: 4 }}>Reps added — tap L/R to flip</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {newSessReps.map((r, i) => (
                  <span key={i} style={{ display: "flex", alignItems: "center", gap: 4, padding: "3px 8px", borderRadius: 7, fontSize: 12, background: "#1a2f1a", border: `1px solid ${C.green}`, color: C.text }}>
                    <button onClick={() => setNewSessReps(rs => rs.map((x, j) => j === i ? { ...x, hand: x.hand === "L" ? "R" : "L" } : x))}
                      style={{
                        background: r.hand === "L" ? C.purple : C.orange,
                        border: "none", borderRadius: 4,
                        color: "#fff", fontWeight: 700, fontSize: 10,
                        padding: "1px 5px", cursor: "pointer", lineHeight: 1.2,
                      }}>{r.hand}</button>
                    {r.load} {unit} · {r.time}s
                    <button onClick={() => setNewSessReps(rs => rs.filter((_, j) => j !== i))}
                      style={{ background: "none", border: "none", color: C.muted, cursor: "pointer", fontSize: 11, padding: 0, lineHeight: 1 }}>✕</button>
                  </span>
                ))}
              </div>
            </div>
          )}
          {/* Add rep row */}
          <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 12 }}>
            <input type="number" value={newRepLoad} onChange={e => setNewRepLoad(e.target.value)}
              placeholder={`Load (${unit})`}
              style={{ flex: 1, minWidth: 0, background: C.border, border: "none", borderRadius: 6, padding: "5px 8px", color: C.text, fontSize: 13 }} />
            <input type="number" value={newRepTime} onChange={e => setNewRepTime(e.target.value)}
              placeholder="Time (s)"
              style={{ flex: 1, minWidth: 0, background: C.border, border: "none", borderRadius: 6, padding: "5px 8px", color: C.text, fontSize: 13 }} />
            <button disabled={!canAddRep} onClick={() => {
              if (!canAddRep) return;
              // Alternate L/R default: first rep L, then flip from last rep's hand
              const lastHand = newSessReps.length ? newSessReps[newSessReps.length - 1].hand : null;
              const nextHand = lastHand === "L" ? "R" : "L";
              setNewSessReps(rs => [...rs, { load: newRepLoad, time: newRepTime, hand: nextHand }]);
              setNewRepLoad(""); setNewRepTime("");
            }} style={{
              background: C.green, border: "none", borderRadius: 6, color: "#000",
              fontWeight: 700, fontSize: 13, padding: "5px 12px", cursor: "pointer",
            }}>＋ Rep</button>
          </div>
          {newRepLoad && newRepTime && !canAddRep && <p role="alert">Enter a positive time and a load above zero and below {fmtW(200, unit)} {unit}.</p>}
          {/* Save / Cancel */}
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={saveNewSession} disabled={!canSaveSession} style={{
              background: (!canSaveSession) ? C.border : C.green,
              border: "none", borderRadius: 6, color: (!canSaveSession) ? C.muted : "#000",
              fontSize: 13, fontWeight: 700, padding: "6px 16px", cursor: "pointer",
            }}>Save session</button>
            <button onClick={() => { setAddingSession(false); setNewSessReps([]); }} style={{
              background: C.border, border: "none", borderRadius: 6, color: C.muted,
              fontSize: 13, padding: "6px 12px", cursor: "pointer",
            }}>Cancel</button>
          </div>
        </Card>
      )}

      {/* All-activity calendar stays visible across categories. */}
      <CalendarHeatmap
        history={history}
        activities={activities}
        wLog={wLogForCalendar}
      />


      {domain === "workout"  && (
        <WorkoutHistoryView
          unit={unit}
          bodyWeight={bodyWeight}
          defaultWorkouts={defaultWorkouts}
          onDeleteWorkoutSession={onDeleteWorkoutSession}
          onUpdateWorkoutSession={onUpdateWorkoutSession}
          onDownloadWorkoutCSV={onDownloadWorkoutCSV}
        />
      )}
      {domain === "climbing" && (
        <ClimbingHistoryList
          climbs={climbingActivities}
          onDeleteActivity={onDeleteActivity}
          onUpdateActivity={onUpdateActivity}
        />
      )}
      {domain === "weight" && (
        <Card>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12, marginBottom: 10 }}>
            <div>
              <div style={{ fontSize: 14, fontWeight: 700 }}>Body weight log</div>
              <div style={{ fontSize: 11, color: C.muted, marginTop: 2 }}>
                {bwLogSorted.length} {bwLogSorted.length === 1 ? "entry" : "entries"}
                {bwMedian != null && ` · median ${fmt1(toDisp(bwMedian, unit))} ${unit}`}
              </div>
            </div>
            <Btn onClick={() => setWeightEditor({})}>Log weight</Btn>
          </div>
          {weightEditor && (
            <BodyWeightEntry
              unit={unit}
              entry={weightEditor.entry}
              latest={bwLogSorted[0]}
              onSave={onBwSave}
              onClose={() => setWeightEditor(null)}
            />
          )}
          {bwLogSorted.length === 0 ? (
            <div style={{ color: C.muted, fontSize: 12, padding: "16px 0", textAlign: "center" }}>
              No body weight entries yet. Use Log weight to add your first entry.
            </div>
          ) : (
            <div style={{
              display: "flex", flexDirection: "column", gap: 4,
              maxHeight: 480, overflowY: "auto",
            }}>
              {bwLogSorted.map(entry => {
                const lbs = toDisp(Number(entry.kg), unit);
                const isAnomaly = bwMedian && Math.abs(Number(entry.kg) - bwMedian) / bwMedian > 0.15;
                return (
                  <div key={entry.date} style={{
                    display: "flex", alignItems: "center", justifyContent: "space-between",
                    padding: "8px 12px", borderRadius: 8,
                    background: isAnomaly ? "#3f1a1a" : C.bg,
                    border: `1px solid ${isAnomaly ? C.red : C.border}`,
                  }}>
                    <div style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", gap: 10, minWidth: 0 }}>
                      <span style={{ fontSize: 13, color: C.muted, fontVariantNumeric: "tabular-nums" }}>
                        {fmtDay(entry.date)}
                      </span>
                      <span style={{ fontSize: 15, fontWeight: 700, color: isAnomaly ? C.red : "inherit" }}>
                        {fmt1(lbs)} {unit}
                      </span>
                      {isAnomaly && (
                        <span style={{ fontSize: 10, color: C.red, fontStyle: "italic" }}>
                          off median by {Math.round(Math.abs(Number(entry.kg) - bwMedian) / bwMedian * 100)}%
                        </span>
                      )}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", flexShrink: 0 }}>
                      <button
                        onClick={() => setWeightEditor({ entry })}
                        aria-label={`Edit weight for ${entry.date}`}
                        style={{ background: "none", border: "none", color: C.blue, padding: "12px 8px", cursor: "pointer", fontSize: 14 }}
                      >Edit</button>
                      <button
                        aria-label={`Delete weight for ${entry.date}`}
                        onClick={() => handleDeleteBW(entry.date)}
                        title="Delete this BW entry (local + cloud)"
                        style={{
                          background: "none", border: "none",
                          color: isAnomaly ? C.red : C.muted,
                          fontSize: 15, cursor: "pointer", padding: "0 4px", lineHeight: 1,
                        }}
                      >🗑</button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}
      {domain === "fingers" && <>

      <div role="group" aria-label="Filter finger sessions" style={{ marginBottom: 20 }}>
        <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 12 }}>Filter sessions</div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {grips.map(g => (
          <button key={g} aria-pressed={grip === g} onClick={() => setGrip(grip === g ? "" : g)} style={{
            minHeight: 44, padding: "10px 12px", borderRadius: 10, fontSize: 14, cursor: "pointer",
            background: grip === g ? C.orange : C.border,
            color: grip === g ? "#fff" : C.muted, border: "none",
          }}>{g}</button>
        ))}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
        {["L","R"].map(h => (
          <button key={h} aria-pressed={hand === h} onClick={() => setHand(hand === h ? "" : h)} style={{
            minHeight: 44, padding: "10px 12px", borderRadius: 10, fontSize: 14, cursor: "pointer",
            background: hand === h ? C.purple : C.border,
            color: hand === h ? "#fff" : C.muted, border: "none",
          }}>{h === "L" ? "Left" : "Right"}</button>
        ))}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
        {TARGET_OPTIONS.map(o => (
          <button key={o.seconds} aria-pressed={target === o.seconds} onClick={() => setTarget(target === o.seconds ? 0 : o.seconds)} style={{
            minHeight: 44, padding: "10px 12px", borderRadius: 10, fontSize: 14, cursor: "pointer",
            background: target === o.seconds ? C.blue : C.border,
            color: target === o.seconds ? "#fff" : C.muted, border: "none",
          }}>{o.label}</button>
        ))}
      </div>
      </div>

      {hasForceDurationData && (
        <Disclosure title="Explore force-duration history">
          <ForceDurationHistoryCard
            history={trainingHistory}
            grip={grip}
            hand={hand}
            unit={unit}
            freshMap={freshMap}
            threeExpPriors={threeExpPriors}
          />
        </Disclosure>
      )}

      {grouped.length === 0 && (
        <div style={{ textAlign: "center", color: C.muted, marginTop: 60, fontSize: 15 }}>
          No sessions yet — start training!
        </div>
      )}

      {/* Count + truncation note so the visible date range is never
          mistaken for "all my data". The oldest date shown depends on
          how many sessions match the active filter when capped. */}
      {grouped.length > 0 && (
        <div style={{ fontSize: 12, color: C.muted, marginBottom: 10 }}>
          {showAllSessions || grouped.length <= SESSION_CAP
            ? `${grouped.length} session${grouped.length === 1 ? "" : "s"}${grip ? ` · ${grip}` : ""}`
            : `Showing ${SESSION_CAP} most recent of ${grouped.length} sessions${grip ? ` · ${grip}` : ""}`}
        </div>
      )}

      {(showAllSessions ? grouped : grouped.slice(0, SESSION_CAP)).map((sess) => {
        const sessKey = sess.reps[0]?.session_id || sess.date;
        // Per-CARD identity — matches the grouping key. A session_id
        // that spans two dates renders as two cards; keying the edit /
        // note / rep-edit UI state on sessKey alone made those cards
        // share state (open the editor on one, it opened on both).
        // sessKey is still what the persisted layers key on (parent
        // notes map, updateSession / session_cooked in useRepHistory),
        // so it stays in use for those callbacks below.
        const cardKey = `${sessKey}|${sess.date}`;
        const isEditing    = editKey    === cardKey;
        // Avoid spreading a timing correction across legacy cards which
        // share an id or have no session id. Existing recorded times stand.
        const canCorrect = isEditing && sess.reps[0]?.session_id &&
          !history.some(r => r.session_id === sessKey && r.date !== sess.date);
        const future = sess.date > ymdLocal();
        const needsTime = canCorrect && !sess.allReps.some(r => r.session_started_at);
        const correction = canCorrect && (future || (needsTime && correctedTime))
          ? historySessionStart(correctedDate, correctedTime) : {};
        const add = addingRep === cardKey ? addSlotFor(sess) : null;
        const multipleSets = sess.reps.some(r => Number(r.set_num ?? 1) > 1);
        return (
          <Card key={cardKey} style={{ marginBottom: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
              <div>
                <b>{sess.grip}</b>
                <span style={{ marginLeft: 8, fontSize: 12, color: C.muted }}>
                  {/* Single-hand sessions show "Left" or "Right" so you
                      know what was trained. Multi-hand / Both sessions
                      drop the prefix entirely — the per-rep chips below
                      already tell the L/R story session-by-session, so
                      "L + R" up here was just noise. */}
                  {sess.hand === "L" && "Left · "}
                  {sess.hand === "R" && "Right · "}
                  {sess.reps.some(isMixedDomainRep) ? 'Chaos Machine (Beta)' : sess.reps.some(isPeakMeasurement) ? 'Peak Test' : sess.reps.some(isPeakTestRep) ? 'Sustained peak test (legacy)' : TARGET_OPTIONS.find(o => o.seconds === sess.target_duration)?.label ?? sess.target_duration + "s"}
                  {sess.reps.some(r => r.force_recording?.volume_beta?.id === 'volume_beta') && ' · Volume (Beta)'}
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontSize: 12, color: C.muted }}>
                  {sess.date > ymdLocal() && "Future entry · excluded from training · "}
                  {fmtDay(sess.date)}{sess.reps[0]?.session_started_at ? " · " + fmtClock(sess.reps[0].session_started_at) : ""}
                  {(() => {
                    const e = bwOnDate(bwLog, sess.date);
                    if (!e) return null;
                    // Wrap BW + value + unit together in a nowrap span
                    // so the label and number never end up on different
                    // lines when the header wraps.
                    return (
                      <>
                        {" · "}
                        <span style={{ whiteSpace: "nowrap" }}>
                          BW {fmt1(toDisp(e.kg, unit))} {unit}
                        </span>
                      </>
                    );
                  })()}
                </span>
                {!isEditing && (
                  <>
                    <button
                      onClick={() => setNoteKey(noteKey === cardKey ? null : cardKey)}
                      style={{
                        background: "none", border: "none",
                        color: notes[sessKey] ? C.yellow : C.muted,
                        fontSize: 13, cursor: "pointer", padding: 8, minWidth: 44, minHeight: 44, borderRadius: 8, lineHeight: 1,
                      }}
                      title={notes[sessKey] ? "View/edit note" : "Add note"}
                    >📝</button>
                    <button onClick={() => {
                      setEditKey(cardKey);
                      setCorrectedDate(sess.date);
                      setCorrectedTime("");
                      setEditHand(null);
                      setEditGrip(null);
                      setEditTarget(null);
                      setRepEditMode(cardKey);   // also enable per-rep editing
                      setNoteKey(null);
                      closeRepEdit();
                    }} style={{
                      background: "none", border: "none", color: C.muted,
                      fontSize: 13, cursor: "pointer", padding: 8, minWidth: 44, minHeight: 44, borderRadius: 8, lineHeight: 1,
                    }} title="Edit session & reps">✏️</button>
                    {/* Trash → native confirm dialog. The previous inline
                        two-step (tap trash, then tap red Delete) had both
                        buttons in roughly the same thumb zone, so a quick
                        double-tap on a phone could wipe a session before
                        you noticed. Native confirm forces a deliberate
                        OK/Cancel choice on a clearly separated dialog —
                        much harder to dismiss by accident. */}
                    <button onClick={() => {
                      const n = sess.allReps.length;
                      const handsText = { B: "both hands", L: "left hand", R: "right hand" }[sess.sessionHand];
                      const msg = `Delete this session?\n\n${[`${n} rep${n === 1 ? "" : "s"}`, handsText, sess.grip, sess.date].filter(Boolean).join(" · ")}\n\nThis cannot be undone.`;

                      if (window.confirm(msg)) {
                        // deleteSession in useRepHistory removes EVERY rep
                        // matching (session_id || date) — but cards are
                        // grouped per (session_id, date), so a session_id
                        // spanning two dates (backfill, Both-mode run past
                        // midnight) would lose BOTH dates' reps from one
                        // card's confirm. When the id has reps on other
                        // dates, fall back to the per-rep delete path so
                        // only this card's reps go.
                        const spansOtherDates = history.some(r =>
                          (r.session_id || r.date) === sessKey && r.date !== sess.date);
                        if (spansOtherDates) sess.allReps.forEach(r => onDeleteRep(r));
                        else onDeleteSession(sessKey);
                      }
                    }} style={{
                      background: "none", border: "none", color: C.muted,
                      fontSize: 14, cursor: "pointer", padding: 8, minWidth: 44, minHeight: 44, borderRadius: 8, lineHeight: 1,
                    }} title="Delete session">🗑</button>
                  </>
                )}
              </div>
            </div>

            {/* Edit UI */}
            {isEditing && (
              <div style={{ marginBottom: 10, padding: 10, background: C.bg, borderRadius: 8 }}>
                {canCorrect && future && <label style={{ display: "block", marginBottom: 8 }}>
                  Correct session date{" "}
                  <input type="date" max={ymdLocal()} value={correctedDate} onChange={e => setCorrectedDate(e.target.value)} />
                </label>}
                {needsTime && <label style={{ display: "block", marginBottom: 8 }}>
                  Actual start time{" "}
                  <input type="time" value={correctedTime} onChange={e => setCorrectedTime(e.target.value)} />
                </label>}
                {!correction && <p role="alert">Choose a valid date and time up to now.</p>}
                {/* Row 1: hand + grip */}
                {/* "B" is INTENTIONALLY not in the picker — it's a session-
                    level derived classification (computed from the union of
                    rep hands in the grouped memo), not a valid per-rep
                    value. Tapping "Both" here used to write hand="B" to
                    every rep, which then failed the renderChip filter in
                    the Both-mode two-column layout (which only matches
                    r.hand === "L" || r.hand === "R") and made the entire
                    session disappear from view. The session-edit hand
                    picker now mass-converts every rep to L or R; the rep
                    editor handles per-rep L/R changes for mixed sessions.
                    Two-hand sessions get no session-level picker: L1/R1
                    become two copies of the same (set, rep, hand) slot when
                    mass-converted, so their hands change rep by rep. */}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
                  {sess.sessionHand !== "B" && <div style={{ display: "flex", gap: 4 }}>
                    {["L","R"].map(h => (
                      <button key={h} onClick={() => setEditHand(h)} style={{
                        padding: "4px 10px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 12, fontWeight: 600,
                        background: (editHand ?? sess.sessionHand) === h ? C.purple : C.border,
                        color: (editHand ?? sess.sessionHand) === h ? "#fff" : C.muted,
                      }}>{h === "L" ? "Left" : "Right"}</button>
                    ))}
                  </div>}
                  {/* Grip selector — pills matching the Hand and Zone
                      rows above/below. Built from gripPresets first
                      (Crusher / Micro / Thunder), then any historical
                      grip names not in that list so legacy / custom
                      grips remain selectable. Free-text input was
                      replaced because the canonical grip set is small
                      and tapping a pill is faster + drift-proof
                      (typos like "crusher" vs "Crusher" no longer
                      fragment the data). */}
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    {[
                      ...gripPresets,
                      ...grips.filter(g => !gripPresets.includes(g)),
                    ].map(g => (
                      <button key={g} onClick={() => setEditGrip(g)} style={{
                        padding: "4px 10px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 12, fontWeight: 600,
                        background: (editGrip ?? sess.grip) === g ? C.purple : C.border,
                        color: (editGrip ?? sess.grip) === g ? "#fff" : C.muted,
                      }}>{g}</button>
                    ))}
                  </div>
                </div>
                {/* Row 2: zone / target duration */}
                {!sess.reps.some(isMixedDomainRep) && <div style={{ display: "flex", gap: 4, marginBottom: 10 }}>
                  {TARGET_OPTIONS.map(o => (
                    <button key={o.seconds} onClick={() => setEditTarget(o.seconds)} style={{
                      padding: "4px 12px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 12, fontWeight: 600,
                      background: (editTarget ?? sess.target_duration) === o.seconds ? C.blue : C.border,
                      color: (editTarget ?? sess.target_duration) === o.seconds ? "#fff" : C.muted,
                    }}>{o.label}</button>
                  ))}
                </div>}
                {/* Row 3: save / cancel */}
                <div style={{ display: "flex", gap: 8 }}>
                  <button disabled={!correction} onClick={() => {
                    // Per-rep saves can change the session while this form
                    // stays open. Never replay its original defaults on Done.
                    const updates = { ...correction };
                    if (canCorrect && future) {
                      updates.date = correctedDate;
                      if (needsTime && !correctedTime) updates.session_started_at = null;
                    }
                    if (editGrip != null && editGrip !== sess.grip) updates.grip = editGrip;
                    if (editTarget != null && editTarget !== sess.target_duration && !sess.allReps.some(isMixedDomainRep)) updates.target_duration = editTarget;
                    if ((editHand === "L" || editHand === "R") && sess.sessionHand !== "B" && editHand !== sess.sessionHand) updates.hand = editHand;
                    if (Object.keys(updates).length > 0) onUpdateSession(sessKey, updates);
                    setEditKey(null);
                    setRepEditMode(null);
                    closeRepEdit();
                  }} style={{
                    background: C.green, border: "none", borderRadius: 6, color: "#000",
                    fontSize: 11, fontWeight: 700, padding: "4px 10px", cursor: "pointer",
                  }}>Done</button>
                  <button onClick={() => {
                    setEditKey(null);
                    setRepEditMode(null);
                    closeRepEdit();
                  }} style={{
                    background: C.border, border: "none", borderRadius: 6, color: C.muted,
                    fontSize: 11, padding: "4px 8px", cursor: "pointer",
                  }}>Cancel</button>
                </div>
                <div style={{ marginTop: 8, fontSize: 11, color: C.muted, fontStyle: "italic" }}>
                  Tap a rep chip below to edit its load, time, or hand · use + to add a rep · × to delete.
                </div>
              </div>
            )}

            {/* Forecasted-vs-actual rep curve, rendered per-hand. Both-
                mode sessions get two stacked charts (Left + Right) so
                the actual line doesn't artifactually concatenate the
                two hands into one apparent set. Each hand's forecast is
                seeded by THAT hand's rep 1; previous-session overlay is
                also per-hand. Target / used load caption uses the
                prescription engine run on history strictly before this
                session's date — that's what the engine would have
                recommended at the time. */}
            {(() => {
              if (sess.reps.some(isPeakMeasurement)) return null;
              // Chart inputs come from the hoisted chartDataByCard memo
              // (see above the return) — no bundle/model fitting in the
              // render path. Missing key = session didn't qualify for
              // charts (fewer than 2 valid reps, or no chartable hand).
              const handEntries = chartDataByCard.get(cardKey);
              if (handEntries === undefined) return null;
              const chartsToggle = (
                <button type="button" onClick={() => toggleCharts(cardKey)} aria-expanded={handEntries !== null}
                  style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 8, color: C.muted,
                    padding: "10px 14px", minHeight: 44, fontSize: 13, cursor: "pointer", marginBottom: 10 }}>
                  {handEntries === null ? "Show charts" : "Hide charts"}
                </button>
              );
              if (handEntries === null) return chartsToggle;
              const handCount = handEntries.length;
              return (
                <div style={{ marginBottom: 10 }}>
                  {chartsToggle}
                  {multipleSets && <p style={{ color: C.muted, fontSize: 12 }}>
                    Set 1 comparison. All sets are listed in the workout details below.
                  </p>}
                  {handEntries.map(({ handKey, handReps, rep1, restS, bundle, physModel }) => {
                    return (
                      <div key={handKey} style={{ marginBottom: handCount > 1 ? 12 : 0 }}>
                        {handCount > 1 && (
                          <div style={{
                            fontSize: 10, fontWeight: 700, letterSpacing: 1,
                            color: handKey === "L" ? C.blue : C.orange,
                            marginBottom: 4,
                          }}>
                            {handKey === "L" ? "LEFT" : "RIGHT"}
                          </div>
                        )}
                        <RepCurveChart
                          forecasted={bundle.forecasted}
                          actual={bundle.actual}
                          prevSession={bundle.prevSession}
                          asymptoticHold={bundle.asymptoticHold}
                          targetS={bundle.targetS}
                          targetWeightKg={recordedPlanKg(rep1)}
                          usedWeightKg={effectiveLoad(rep1) || null}
                          unit={unit}
                          height={180}
                        />
                        {/* Recovery dynamics — paired with RepCurveChart.
                            Same input data (this hand's reps + the same
                            physModel), different question: how much of
                            rep-1 duration remains between reps? Hidden when
                            fewer than 2 reps because the chart needs at
                            least one inter-rep recovery to be useful. */}
                        {handReps.length >= 2 && (() => {
                          // physModel comes pre-fit from chartDataByCard;
                          // only the cheap bundle assembly runs per render.
                          const recBundle = buildRecoveryBundle({
                            reps: handReps,
                            restSeconds: restS,
                            physModel,
                          });
                          if (recBundle.eligibility === "descriptive_only" || recBundle.observed.length < 2) return (
                            <p>Descriptive only — recovery comparison needs measured rest and comparable force in consecutive valid reps.</p>
                          );
                          return (
                            <div style={{ marginTop: 12 }}>
                              {recBundle.eligibility === "partial" && <p>Recovery comparison uses the valid opening reps only.</p>}
                              {recBundle.confidence === "historical_estimate" && <p>Historical estimate using planned rest.</p>}
                              <RecoveryChart
                                observed={recBundle.observed}
                                predicted={recBundle.predicted}
                                headline={{
                                  observed: recBundle.observedAtTarget,
                                }}
                                title="Recovery dynamics"
                                height={160}
                              />
                            </div>
                          );
                        })()}
                      </div>
                    );
                  })}
                </div>
              );
            })()}

            {/* Rep chips */}
            {(() => {
              const sortedReps = sess.reps.slice().sort((a, b) => a.set_num - b.set_num || a.rep_num - b.rep_num);
              const renderChip = (r, j) => {
                const isRepEditing = editingRep?.sessKey === cardKey && editingRep?.repIdx === j;
                const peakTest = isPeakMeasurement(r);
                const passed = peakTest ? isValidPeakMeasurement(r) : displayedRepTime(r.actual_time_s, r.force_recording) >= r.target_duration;
                const beta = isMixedDomainRep(r);
                const detailBits = [];
                if (r.rep_timing?.rest_before_s != null) {
                  detailBits.push(`Rest: ${r.rep_timing.rest_before_s.toFixed(1)}s`);
                }
                if (!peakTest && Number.isFinite(Number(r.force_recording?.force_cv))) {
                  detailBits.push(`Force variation: ${Math.round(Number(r.force_recording.force_cv) * 100)}%`);
                }
                // Per-rep hand letter — same color scheme as the F-D
                // chart's L/R dots (L=blue, R=orange). Always shown,
                // including on single-hand sessions, so the hand is
                // unambiguous from the chip alone instead of having to
                // read it off the session header.
                const handLetter = r.hand === "L" ? "L" : r.hand === "R" ? "R" : null;
                const handColor  = r.hand === "L" ? C.blue : r.hand === "R" ? C.orange : C.muted;
                return (
                  <div key={j} style={{ position: "relative", width: "100%", minWidth: 0 }}>
                    <div
                      onClick={() => repEditMode === cardKey && !isRepEditing && openRepEdit(cardKey, j, r)}
                      style={{
                        width: "100%", boxSizing: "border-box", overflowWrap: "anywhere",
                        padding: "4px 10px", borderRadius: 8, fontSize: 12,
                        background: isRepEditing ? C.blue + "33" : beta ? C.bg : passed ? "#1a2f1a" : "#2f1a1a",
                        border: `1px solid ${isRepEditing ? C.blue : beta ? C.border : passed ? C.green : C.red}`,
                        cursor: repEditMode === cardKey ? "pointer" : "default",
                        paddingRight: repEditMode === cardKey ? 22 : 10,
                      }}
                    >
                      {multipleSets && <div style={{ color: C.muted, fontSize: 11 }}>Set {r.set_num ?? 1} · Rep {r.rep_num}</div>}
                      {handLetter && (
                        <span style={{ color: handColor, fontWeight: 700, marginRight: 6 }}>
                          {handLetter}
                        </span>
                      )}
                      <b>{fmtW(peakTest ? r.peak_force_kg : effectiveLoad(r), unit)} {unit}{peakTest ? " peak" : ""}</b> · {fmtTime(displayedRepTime(r.actual_time_s, r.force_recording))}
                      {beta && <span> · {MIXED_DOMAIN_LABELS[mixedDomainMetadata(r).zone]}</span>}
                      <RepResultDetails rep={r}>
                        {detailBits.length > 0 && <div>{detailBits.join(" · ")}</div>}
                      </RepResultDetails>
                    </div>
                    {repEditMode === cardKey && (
                      <button
                        onClick={() => onDeleteRep(r)}
                        title="Delete this rep"
                        style={{
                          position: "absolute", right: 3, top: "50%", transform: "translateY(-50%)",
                          background: C.red, color: "#fff", border: "none", borderRadius: "50%",
                          width: 16, height: 16, fontSize: 10, lineHeight: "16px", textAlign: "center",
                          cursor: "pointer", padding: 0, fontWeight: 700,
                        }}
                      >×</button>
                    )}
                  </div>
                );
              };
              // Both-mode session → two-column layout (Left | Right) plus
              // a fallback row for any reps stamped hand="B" by the
              // legacy session-edit-Done bug. Without the fallback those
              // reps silently filter out of both columns and the session
              // looks empty. Use the rep editor to flip them to L/R.
              if (sess.hand === "B") {
                const orphans = sortedReps.filter(r => r.hand !== "L" && r.hand !== "R");
                return (
                  <div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}>
                      {["L", "R"].map(handKey => (
                        <div key={handKey} style={{ minWidth: 0 }}>
                          <div style={{
                            fontSize: 10, fontWeight: 700, letterSpacing: 1,
                            color: handKey === "L" ? C.blue : C.orange, marginBottom: 6,
                          }}>{handKey === "L" ? "LEFT" : "RIGHT"}</div>
                          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                            {sortedReps.map((r, j) => r.hand === handKey ? renderChip(r, j) : null)}
                          </div>
                        </div>
                      ))}
                    </div>
                    {orphans.length > 0 && (
                      <div style={{ marginTop: 12 }}>
                        <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1, color: C.muted, marginBottom: 6 }}>
                          UNASSIGNED HAND ({orphans.length}) · open the rep editor to set L or R
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
                          {sortedReps.map((r, j) => r.hand !== "L" && r.hand !== "R" ? renderChip(r, j) : null)}
                        </div>
                      </div>
                    )}
                  </div>
                );
              }
              return (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
                  {sortedReps.map((r, j) => renderChip(r, j))}
                </div>
              );
            })()}

            {/* + Add rep button */}
            {repEditMode === cardKey && !editingRep && addingRep !== cardKey && !sess.reps.some(isMixedDomainRep) && (
              <button
                onClick={() => openRepAdd(cardKey, sess)}
                style={{
                  marginTop: 8, width: "100%", padding: "6px 0",
                  background: "none", border: `1px dashed ${C.border}`,
                  color: C.muted, borderRadius: 8, fontSize: 12, cursor: "pointer",
                }}
              >+ Add rep</button>
            )}

            {/* Inline rep editor / adder */}
            {(editingRep?.sessKey === cardKey || addingRep === cardKey) && (
              <div style={{ marginTop: 10, padding: 10, background: C.bg, borderRadius: 8 }}>
                <div style={{ fontSize: 12, color: C.muted, marginBottom: 8 }}>
                  {add ? `Add rep · ${add.slot.hand === "R" ? "Right" : "Left"} · Set ${add.slot.set_num} · Rep ${add.slot.rep_num}${add.openerDeleted ? " · Opener deleted" : ""}` : "Edit rep"}
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 8 }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <label style={{ fontSize: 10, color: C.muted }}>Load ({unit})</label>
                    <input
                      autoFocus
                      type="number"
                      value={editRepLoad}
                      onChange={e => setEditRepLoad(e.target.value)}
                      style={{ width: 80, background: C.border, border: "none", borderRadius: 6, padding: "4px 8px", color: C.text, fontSize: 13 }}
                    />
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <label style={{ fontSize: 10, color: C.muted }}>Time (s)</label>
                    <input
                      type="number"
                      value={editRepTime}
                      onChange={e => setEditRepTime(e.target.value)}
                      style={{ width: 60, background: C.border, border: "none", borderRadius: 6, padding: "4px 8px", color: C.text, fontSize: 13 }}
                    />
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <label style={{ fontSize: 10, color: C.muted }}>Hand — saving to</label>
                    <div style={{ display: "flex", gap: 6 }}>
                      {["L", "R"].map(h => {
                        const selected = editRepHand === h;
                        return (
                          <button
                            key={h}
                            type="button"
                            onClick={() => setEditRepHand(h)}
                            style={{
                              width: 44, padding: "7px 0",
                              background: selected ? (h === "R" ? C.orange : C.blue) : "transparent",
                              color: selected ? "#000" : C.muted,
                              border: selected ? "none" : `1px solid ${C.border}`,
                              borderRadius: 6,
                              fontSize: 14, fontWeight: 800, cursor: "pointer",
                            }}
                          >{h}</button>
                        );
                      })}
                    </div>
                  </div>
                  {/* Rest interval edit. Blank = leave existing value
                      (in edit mode the box is pre-filled with the
                      current rest_s; clearing it keeps the original). */}
                  <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <label style={{ fontSize: 10, color: C.muted }}>Rest (s)</label>
                    <input
                      type="number"
                      value={editRepRest}
                      onChange={e => setEditRepRest(e.target.value)}
                      placeholder="20"
                      style={{ width: 60, background: C.border, border: "none", borderRadius: 6, padding: "4px 8px", color: C.text, fontSize: 13 }}
                    />
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    disabled={(!add && (!editRepLoad || editRepLoad === editingRep?.initial.load)
                      ? !Number.isFinite(Number(editRepTime)) || Number(editRepTime) <= 0
                      : !validHistoryRep(fromDisp(Number(editRepLoad), unit), Number(editRepTime)))
                      || !!(add && !historySessionStart(sess.date))}
                    onClick={() => add ? saveRepAdd(sess, add.slot) : saveRepEdit()}
                    style={{
                      background: C.green, border: "none", borderRadius: 6, color: "#000",
                      fontSize: 11, fontWeight: 700, padding: "4px 10px", cursor: "pointer",
                    }}
                  >Save</button>
                  <button onClick={closeRepEdit} style={{
                    background: C.border, border: "none", borderRadius: 6, color: C.muted,
                    fontSize: 11, padding: "4px 8px", cursor: "pointer",
                  }}>Cancel</button>
                </div>
              </div>
            )}

            {/* Note preview (when note exists and editor is closed).
                Note CONTENT stays keyed by sessKey — that's the parent's
                persistence key and re-keying would orphan existing notes —
                but the open/closed editor state uses cardKey so a cross-
                date session_id doesn't pop the editor on both cards. */}
            {notes[sessKey] && noteKey !== cardKey && (
              <div style={{
                marginTop: 10, padding: "7px 10px",
                background: "#1f1a00", borderRadius: 7,
                fontSize: 12, color: C.yellow, lineHeight: 1.5,
                borderLeft: `3px solid ${C.yellow}`,
              }}>
                📝 {notes[sessKey]}
              </div>
            )}

            {/* Note editor */}
            {noteKey === cardKey && (
              <div style={{ marginTop: 10 }}>
                <textarea
                  autoFocus
                  value={notes[sessKey] || ""}
                  onChange={e => onNoteChange(sessKey, e.target.value)}
                  placeholder="Add a note — how did it feel? Any context?"
                  rows={3}
                  style={{
                    width: "100%", boxSizing: "border-box",
                    background: "#1f1a00", border: `1px solid ${C.yellow}55`,
                    borderRadius: 7, padding: "8px 10px",
                    color: C.text, fontSize: 12, lineHeight: 1.5,
                    resize: "vertical",
                  }}
                />
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 6 }}>
                  {notes[sessKey] && (
                    <button onClick={() => { onNoteChange(sessKey, ""); setNoteKey(null); }} style={{
                      background: "none", border: `1px solid ${C.border}`,
                      color: C.muted, borderRadius: 6, padding: "3px 10px", fontSize: 11, cursor: "pointer",
                    }}>Clear</button>
                  )}
                  <button onClick={() => setNoteKey(null)} style={{
                    background: C.yellow, border: "none",
                    color: "#000", borderRadius: 6, padding: "3px 12px", fontSize: 11,
                    fontWeight: 700, cursor: "pointer",
                  }}>Done</button>
                </div>
              </div>
            )}
            {/* How cooked going in, entered or corrected after the fact
                — every session has its own rating
                (session_cooked on this session's reps), so a fresh
                warm-up and a cooked session after climbing on the same
                day stay separate. A legacy day rating (daily_state) only
                fills in for a session that has none. Ratings update the
                diary. Recorded session adjustments stay fixed; only legacy
                explicit session ratings supply an estimated adjustment. */}
            {!sess.reps?.[0]?.session_adjustment && sess.reps?.[0]?.session_cooked == null && cookedOnDate(sess.date) > 0 && (
              <div style={{ color: C.muted, fontSize: 12, marginBottom: 8 }}>
                No session load adjustment was recorded. The day rating is not used to adjust this session’s capacity.
              </div>
            )}
            <CookednessSlider
              dayValue={cookedOnDate(sess.date)}
              sessionValue={(() => {
                // session_cooked is stamped on every rep — read from
                // the first rep to get this session's value. Falls
                // through to null for legacy sessions where no rep
                // carries the column yet.
                const v = sess.reps?.[0]?.session_cooked;
                return v == null ? null : Number(v);
              })()}
              onSave={(v) => onSaveSessionCooked(sessKey, v)}
            />
          </Card>
        );
      })}

      {/* Expand control — reveals the full history (older sessions) so the
          oldest visible date reflects all data, not the per-filter cap. */}
      {!showAllSessions && grouped.length > SESSION_CAP && (
        <button
          onClick={() => setShowAllSessions(true)}
          style={{
            width: "100%", padding: "10px 0", marginTop: 4,
            background: "none", border: `1px dashed ${C.border}`,
            color: C.muted, borderRadius: 8, fontSize: 13, cursor: "pointer",
          }}
        >Show all {grouped.length} sessions</button>
      )}
      </>}
    </PageFrame>
  );
}
