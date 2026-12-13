import {
  enqueueRepSlotDeletions, flushRepSlotDeletions, pendingRepSlotDeletions,
  rememberDeletedRepSlots, nextRepInSet,
} from '../lib/repSlotDeletionQueue.js';
import { markWorkoutPending, syncWorkoutSessions } from '../lib/workoutSync.js';
import { persistHistory } from '../lib/historyPersistence.js';
// ─────────────────────────────────────────────────────────────
// useRepHistory — rep-log state + cloud reconcile + CRUD
// ─────────────────────────────────────────────────────────────
// Owns the canonical client-side rep array (persisted to
// localStorage under LS_HISTORY_KEY) plus everything that touches it:
//
//   * Cloud reconcile on sign-in: flush the offline retry queue,
//     fetch the remote `reps` table, then push any local-only
//     reps (sessions logged while signed out) before replacing
//     state with the merged set. Failed fetches leave local state
//     intact; successful empty snapshots still preserve unsynced work.
//   * `freshMap` / `threeExpPriors` — App-level memos that all
//     three callers (Setup card prescription, Analysis chart,
//     in-workout startSession) consume so the prescribed loads
//     stay byte-identical across views. Hoisted here because
//     they're derived from history and would otherwise live in
//     App.js right next to it.
//   * The four CRUD actions (addReps, updateRep, deleteRep,
//     updateSession, deleteSession) — each updates local state
//     immediately and then mirrors the change to Supabase if the
//     user is signed in. Failures are queued for the next sync.
//
// `refreshHistory` shares reconciliation with the manual cloud-pull
// path, including deletion retries and pending edit overlays.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { uuid as genRepId } from "../util.js";
import { useLocalDay } from "./useLocalDay.js";
import { supabase } from "../lib/supabase.js";
import {
  loadLS, saveLS,
  LS_HISTORY_KEY, LS_REP_DELETED_KEY, LS_REP_SLOT_DELETE_QUEUE_KEY, LS_REP_DELETED_SLOTS_KEY,
} from "../lib/storage.js";
import {
  pushRep, fetchReps, enqueueReps, flushQueue,
  pushRepTombstones, fetchRepTombstoneIds, deleteRepsByIds,
  repSlotKey, fetchRepSlotTombstoneKeys,
  fetchSessionTombstoneIds,
  enqueueRepUpdate, applyPendingUpdates, flushUpdateQueue,
  LS_QUEUE_KEY,
} from "../lib/sync.js";
import { sessionRatingUpdates } from "../model/cookedScaling.js";
import { PHYS_MODEL_DEFAULT } from "../model/fatigue.js";
import { computePersonalRecoveryTaus } from "../model/recoveryFit.js";
import { buildFreshLoadMap, fitDoseK } from "../model/prescription.js";
import { buildThreeExpPriors } from "../model/threeExp.js";
import { isFirstSetRep } from "../model/load.js";
import { isPotentiationMeasurement } from "../model/potentiationRfd.js";

// Rep-level identity: prefer Supabase's uuid; fall back to a
// composite key for reps that pre-date the cloud roundtrip
// (offline-only sessions, manually added rows, etc.).
const repMatchKey = (r) =>
  r.id ? `id:${r.id}` : repSlotKey(r);

// Composite identity used by reconcile to dedup local-no-id reps
// against cloud rows. The reconcile dedup keys both sides off of
// THIS function (not repMatchKey) so a local rep without an id and
// a cloud rep WITH an id can still match when they describe the
// same workout slot. Without this, the May 2026 duplicate-storm
// bug fired every time auth re-initialized.
// How long after a local change cancels a sync before the sync runs again.
export const RESYNC_AFTER_LOCAL_CHANGE_MS = 1500;

const compositeKey = (r) =>
  `${r.session_id || r.date}|${r.set_num}|${r.rep_num}|${r.hand}`;

// Append rep ids to the tombstone list (LS_REP_DELETED_KEY). The
// reconcile pass reads this list to avoid re-uploading deleted reps
// — see the comment on LS_REP_DELETED_KEY in src/lib/storage.js.
// Reps without an id (un-synced offline ones) can't be tombstoned;
// they have no cloud presence to defend against, so it's fine.
function addRepTombstones(ids) {
  const fresh = (ids || []).filter(Boolean);
  if (fresh.length === 0) return true;
  const existing = new Set(loadLS(LS_REP_DELETED_KEY) || []);
  let changed = false;
  for (const id of fresh) {
    if (!existing.has(id)) { existing.add(id); changed = true; }
  }
  return !changed || saveLS(LS_REP_DELETED_KEY, [...existing]);
}

// Store full replacements before retiring the source ids or contacting
// the cloud. Replace any waiting insert for an old slot in the same write.
// If storage fills up, leave the originals in History and skip cloud deletes.
function stageHandMoves(moves, pending, pendingSlots, next) {
  const vacated = [...moves.keys()];
  const oldSlots = new Set(vacated.map(repSlotKey));
  const queued = pending.filter(r => !oldSlots.has(repSlotKey(r)));
  const previousIds = loadLS(LS_REP_DELETED_KEY) || [];
  if (!saveLS(LS_QUEUE_KEY, [...queued, ...moves.values()])) return 'failed';
  if (enqueueRepSlotDeletions(vacated)) {
    if (addRepTombstones(vacated.map(r => r.id))) {
      const { status } = persistHistory(next);
      if (status !== 'failed') return status;
      saveLS(LS_REP_DELETED_KEY, previousIds);
    }
    saveLS(LS_REP_SLOT_DELETE_QUEUE_KEY, pendingSlots);
  }
  saveLS(LS_QUEUE_KEY, pending);
  return 'failed';
}

export function useRepHistory({
  user,
  dailyState = null,
  syncSignal = 0,
}) {
  const [history, renderHistory] = useState(() => loadLS(LS_HISTORY_KEY) || []);
  const [persistenceStatus, setPersistenceStatus] = useState('saved');
  const [persistenceIssue, setPersistenceIssue] = useState(null);
  // React can batch several edits into one render. Reserve their new slots
  // and persist the complete result synchronously, before awaiting any IO.
  const latestHistory = useRef(history);
  // A failed cache write after a download can be refreshed from the cloud.
  // A failed local change may have no other copy. Keep edits in order until
  // their queue is durable too, even if writing the history itself succeeded.
  const unsavedHistory = useRef(false);
  const unsavedEdits = useRef([]);
  const saveLatest = useCallback(({ stagedStatus, local = false } = {}) => {
    const edits = unsavedEdits.current;
    while (edits.length && enqueueRepUpdate(edits[0]) !== false) edits.shift();
    const status = stagedStatus || persistHistory(latestHistory.current).status;
    unsavedHistory.current = status === 'failed' && (local || unsavedHistory.current);
    setPersistenceStatus(edits.length ? 'failed' : status);
    setPersistenceIssue(unsavedHistory.current || edits.length ? 'local' : status === 'failed' ? 'cache' : null);
    return !edits.length && status !== 'failed';
  }, []);
  const retryPersistence = useCallback(() => saveLatest(), [saveLatest]);
  const setHistory = useCallback((change, options = { local: true }) => {
    const next = typeof change === 'function' ? change(latestHistory.current) : change;
    if (next === latestHistory.current) return;
    latestHistory.current = next;
    saveLatest(options);
    renderHistory(next);
  }, [saveLatest]);

  // Potentiation speed rides the same offline-first rep transport, but it
  // is a warm-up measurement, not training. Every model input below and
  // the returned `history` are training-only; the stored array keeps both
  // for persistence, sync and backups.
  const editableHistory = useMemo(
    () => history.filter(rep => !isPotentiationMeasurement(rep)),
    [history]
  );
  // Future entries remain visible for correction and round-trip through
  // sync and backups, but cannot count as evidence before their local date.
  const localDay = useLocalDay();
  const trainingHistory = useMemo(
    () => editableHistory.filter(rep => !rep.date || rep.date <= localDay),
    [editableHistory, localDay]
  );
  const potentiationHistory = useMemo(
    () => history.filter(isPotentiationMeasurement),
    [history]
  );

  // Content-aware fingerprint for fatigue/prior memos. Cloud-sync
  // poll churn (history array reference changes without content
  // changes) is filtered by the outer useMemo's reference compare
  // — we only pay the O(N) string-build when history actually
  // re-references. Downstream memos then key off the fingerprint
  // string, so they ONLY recompute when content meaningfully
  // changed (a new rep, an edit to an old rep, or a delete).
  //
  // Previous version used `history.length | last.id | last.date`,
  // which missed edits to old reps entirely. Fixing a typo on a
  // historical avg_force_kg or weight_kg silently left freshMap /
  // threeExpPriors stale until the next session — and for outlier
  // reps near curve hinge points, that staleness measurably
  // shifted CF / W' / amps. Worth the per-update O(N) cost to get
  // the right answer.
  //
  // Fields included: those that feed the fit functions
  // (target_duration, actual_time_s, avg_force_kg, peak_force_kg,
  // prescribed_load_kg, manual_load_kg, weight_kg [legacy], failed,
  // rep_num, rest_s) plus filter/identity fields (id, date, hand,
  // grip). set_num is included because fresh-state fits deliberately
  // consume set 1 only; moving a rep between sets must invalidate them.
  //
  // prescribed_load_kg + manual_load_kg added late May 2026 with the
  // weight_kg schema split — editing either now invalidates the fit
  // memos correctly. weight_kg stays in the fingerprint so any legacy
  // edit that still touches it (shouldn't happen post-split, but
  // belts and braces) also triggers re-fit.
  const freshMapFp = useMemo(() => {
    return trainingHistory.map(r => [
      r.id,
      r.session_id, r.session_started_at, // session order can change without a load or date edit
      r.date,
      r.hand,
      r.grip,
      r.target_duration,
      r.actual_time_s,
      r.avg_force_kg,
      r.peak_force_kg,
      r.prescribed_load_kg,
      r.manual_load_kg,
      r.weight_kg,
      r.failed ? 1 : 0,
      r.failure_valid, r.load_provenance,
      JSON.stringify(r.force_recording), JSON.stringify(r.rep_timing), JSON.stringify(r.session_adjustment),
      r.rep_num,
      r.set_num,
      r.rest_s,
      // Per-session cookedness override — when this changes (the
      // user edited the session's override slider) the freshMap
      // needs to rebuild so the new override flows into the curve fit.
      r.session_cooked,
    ].join(":")).join("|");
  }, [trainingHistory]);

  // Per-grip personal recovery taus (fast + medium; slow stays at
  // population — see recoveryFit.js header for the identifiability
  // rationale). Fit on within-set decay sequences with Bayesian
  // shrinkage toward the population prior. Engine-only personalization:
  // feeds buildFreshLoadMap, which feeds the F-D curve fit, which
  // feeds prescription. No user-facing surface.
  const firstSetHistory = useMemo(
    () => trainingHistory.filter(isFirstSetRep),
    [freshMapFp] // eslint-disable-line react-hooks/exhaustive-deps
  );

  const personalRecoveryTaus = useMemo(
    () => computePersonalRecoveryTaus(firstSetHistory),
    [freshMapFp] // eslint-disable-line react-hooks/exhaustive-deps
  );

  // Stable fingerprint for dailyState so freshMap only rebuilds when
  // a date's cooked value actually changes (vs every render that
  // happens to recreate the dailyState object reference).
  const dailyStateFp = useMemo(() => {
    if (!dailyState) return "";
    return Object.entries(dailyState)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([d, c]) => `${d}:${c}`).join("|");
  }, [dailyState]);

  const freshMap = useMemo(() => {
    const k = fitDoseK(firstSetHistory) ?? PHYS_MODEL_DEFAULT.doseK;
    return buildFreshLoadMap(firstSetHistory, {
      doseK: k,
      personalTausByGrip: personalRecoveryTaus,
      // Resolve recorded session adjustments; day ratings label uncertain
      // legacy rows but do not inflate their capacity.
      cookedByDate: dailyState,
    });
  }, [freshMapFp, personalRecoveryTaus, dailyStateFp]); // eslint-disable-line react-hooks/exhaustive-deps

  // Match Setup. A first session with only optional sets remaining still
  // establishes order. buildThreeExpPriors selects openers after that.
  const threeExpPriors = useMemo(
    () => buildThreeExpPriors(trainingHistory),
    [freshMapFp] // eslint-disable-line react-hooks/exhaustive-deps
  );

  // Fast tombstone scrub. Fires alongside the full reconcile (below)
  // but only does the cheap part: fetch synced tombstones, strip any
  // local-history reps whose ids match. This lets the chart update
  // within ~1 round trip instead of waiting for the full
  // flushQueue + fetchReps + push-missing + refetch chain.
  //
  // Catches the May 2026 scenario where a server-side delete (or a
  // delete on another device) left this device's LS holding ids
  // that no longer exist in cloud — without this, those reps stay
  // on the chart until the next manual pull or full reconcile
  // setHistory(finalReps) ran. With this, opening the app on a
  // device with the new bundle is sufficient to scrub local.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      // Fetch all three tombstone tables in parallel and filter local
      // history on the union. Slot keys catch fresh-UUID resurrection;
      // session ids catch the case where bad legacy sessions keep
      // re-pushing reps into slots we never tombstoned (extra rep_nums,
      // hand=B variants, etc.) — the entire session is killable at once.
      const [cloudIds, cloudSlots, cloudSessions] = await Promise.all([
        fetchRepTombstoneIds(),
        fetchRepSlotTombstoneKeys(),
        fetchSessionTombstoneIds(),
      ]);
      if (cancelled) return;
      rememberDeletedRepSlots(cloudSlots);
      const idSet      = new Set(cloudIds      || []);
      const slotSet    = new Set(cloudSlots    || []);
      const sessionSet = new Set(cloudSessions || []);
      if (idSet.size === 0 && slotSet.size === 0 && sessionSet.size === 0) return;
      // Merge cloud id-tombstones into local LS so subsequent
      // operations see the union without re-fetching.
      if (idSet.size > 0) {
        const localTombs = new Set(loadLS(LS_REP_DELETED_KEY) || []);
        let lsChanged = false;
        for (const id of idSet) {
          if (!localTombs.has(id)) { localTombs.add(id); lsChanged = true; }
        }
        if (lsChanged) saveLS(LS_REP_DELETED_KEY, [...localTombs]);
      }
      // Drop tombstoned reps from history state by id OR slot OR
      // session. Session matches let us nuke an entire bad legacy
      // session in one shot.
      setHistory(h => {
        const filtered = h.filter(r =>
          !(r.id && idSet.has(r.id)) &&
          !slotSet.has(compositeKey(r)) &&
          !(r.session_id && sessionSet.has(r.session_id))
        );
        return filtered.length === h.length ? h : filtered;
      }, { local: false });
    })();
    return () => { cancelled = true; };

  }, [user, syncSignal, setHistory]);

  // True once the full reconcile below has landed (or immediately
  // when signed out — local is the authority then). Consumed by
  // useGripFits' auto-pin gate via App: until the cloud's reps are
  // merged in, `history` can be a partial local cache, and a baseline
  // auto-pinned from it freezes the wrong window permanently (pins
  // never overwrite). Stays false while signed in if the rep fetch
  // errors — pinning waits for a reconcile that actually saw the cloud.
  const [historySynced, setHistorySynced] = useState(false);
  useEffect(() => {
    if (!user) setHistorySynced(true);
  }, [user, syncSignal]);

  // Automatic and manual refresh use the same reconciliation. A newer
  // request, local edit, or account change invalidates older responses before
  // UI writes. A cloud snapshot must never overwrite work saved during IO.
  const refreshGeneration = useRef(0);
  const refreshesInFlight = useRef(0);
  const resyncTimer = useRef(null);
  const [resyncSignal, setResyncSignal] = useState(0);
  // Account change or unmount: drop the response and any planned re-run.
  const abandonRefresh = useCallback(() => {
    refreshGeneration.current++;
    clearTimeout(resyncTimer.current);
    resyncTimer.current = null;
  }, []);
  // A local change: drop the response, then sync again shortly. Without the
  // re-run a cancelled sync left historySynced false, and the cloud unmerged,
  // until some later sync happened to finish. Several changes in a row (a
  // session edit touches many reps) share one re-run.
  const cancelRefresh = useCallback(() => {
    refreshGeneration.current++;
    if (refreshesInFlight.current === 0 && resyncTimer.current == null) return;
    clearTimeout(resyncTimer.current);
    resyncTimer.current = setTimeout(() => {
      resyncTimer.current = null;
      setResyncSignal(n => n + 1);
    }, RESYNC_AFTER_LOCAL_CHANGE_MS);
  }, []);
  const refreshHistory = useCallback(async () => {
    if (!user) return false;
    refreshesInFlight.current++;
    try {
      return await runRefresh();
    } finally {
      refreshesInFlight.current--;
    }
    // runRefresh is declared below and only called after render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);
  const runRefresh = useCallback(async () => {
    const generation = ++refreshGeneration.current;
    const cancelled = () => generation !== refreshGeneration.current;
    setHistorySynced(false);
    // Reconciliation reads disk and the edit queue. Never replace the only
    // copy of a local change with a stale snapshot when either is unwritable.
    if ((unsavedHistory.current || unsavedEdits.current.length) && !retryPersistence()) return false;
    await flushQueue();
    // Retry pending EDITS before fetching, so an edit made offline
    // lands in cloud and the fetch below returns the edited row
    // (instead of the stale one that applyPendingUpdates would
    // then have to patch over).
    await flushUpdateQueue();
    if (cancelled()) return false;

    const remote = await fetchReps();
    if (cancelled()) return false;

    // Fetch all three tombstone tables. The set together blocks
    // any flavor of resurrection:
    //   id      — same-UUID re-push from same client
    //   slot    — fresh-UUID re-push from old client (strips id)
    //   session — re-push into a previously-tombstoned session_id,
    //             even if the (set, rep, hand) slot wasn't explicitly
    //             tombstoned at cleanup time
    const [cloudTombstones, cloudSlotKeys, cloudSessionIds] = await Promise.all([
      fetchRepTombstoneIds(),
      fetchRepSlotTombstoneKeys(),
      fetchSessionTombstoneIds(),
    ]);
    if (cancelled()) return false;
    rememberDeletedRepSlots(cloudSlotKeys);
    const slotTombSet    = new Set([...(cloudSlotKeys || []), ...pendingRepSlotDeletions().map(repSlotKey)]);
    const sessionTombSet = new Set(cloudSessionIds  || []);

    if (remote) {
      // Reconcile local-only reps (offline sessions) up to the cloud.
      // Tombstone filter: reps whose id is in EITHER the local
      // LS_REP_DELETED_KEY OR the synced cloud rep_tombstones table
      // were explicitly deleted somewhere — never re-upload them,
      // even if they're "missing" from cloud. Without the cloud
      // tombstones the per-device LS would let a delete on Device A
      // get undone on Device B's next reconcile (May 2026
      // resurrection bug).
      const localReps = loadLS(LS_HISTORY_KEY) || [];
      // Dedup against cloud on BOTH id (when available) AND the
      // workout-slot composite key. The composite check is the
      // critical one: a local rep with no id (legacy offline
      // session, manually-added row) would otherwise NEVER match
      // any cloud row by id, because the previous keyFor preferred
      // id when present — so every cloud row keyed as `id:UUID`,
      // local-no-id reps keyed as composites, and the two sets
      // never collided. That mismatch was the duplicate-storm
      // bug: local reps got re-pushed as fresh rows on every
      // auth-flip → sign-in reconcile → repeat.
      // Manual refresh uses this same reconciliation.
      const remoteIds = new Set(remote.map(r => r.id).filter(Boolean));
      const remoteCompositeKeys = new Set(remote.map(compositeKey));
      // Union local + cloud tombstones. cloudTombstones is null when
      // the fetch errored — in that case fall back to local-only
      // (safer than silently re-pushing).
      const tombstoned = new Set([
        ...(loadLS(LS_REP_DELETED_KEY) || []),
        ...(cloudTombstones || []),
      ]);
      // Mirror cloud tombstones into local LS so the per-device fast
      // path stays in sync between reconciles (and so subsequent
      // CRUD operations have the union without re-fetching).
      if (cloudTombstones && cloudTombstones.length > 0) {
        saveLS(LS_REP_DELETED_KEY, [...tombstoned]);
      }
      // Finish deletes that could not reach the cloud (made offline, or
      // the request failed). deleteRep / deleteSession try the cloud
      // once; this is the retry. Two leftovers are possible: the id
      // tombstone never reached the cloud, and the row itself is still
      // there. Both are safe to repeat, and a failure here is simply
      // retried on the next reconcile because the local tombstone stays.
      if (cloudTombstones) {
        const inCloud = new Set(cloudTombstones);
        const unsynced = (loadLS(LS_REP_DELETED_KEY) || []).filter(id => !inCloud.has(id));
        if (unsynced.length > 0) await pushRepTombstones(unsynced);
      }
      const undeleted = remote.filter(r => r.id && (tombstoned.has(r.id) || slotTombSet.has(repSlotKey(r))));
      if (undeleted.length > 0) {
        enqueueRepSlotDeletions(undeleted);
        for (const slot of pendingRepSlotDeletions()) slotTombSet.add(repSlotKey(slot));
        await deleteRepsByIds(undeleted.map(r => r.id));
      }
      await flushRepSlotDeletions();
      if (cancelled()) return false;

      const toSync = localReps.filter(r =>
        !(r.id && remoteIds.has(r.id)) &&
        !remoteCompositeKeys.has(compositeKey(r)) &&
        !(r.id && tombstoned.has(r.id)) &&
        !slotTombSet.has(compositeKey(r)) &&
        !(r.session_id && sessionTombSet.has(r.session_id))
      );

      let pushedAny = false;
      const tombstonedIds = new Set();
      for (const rep of toSync) {
        const result = await pushRep(rep);
        if (result === "ok") pushedAny = true;
        else if (result === "error") enqueueReps([rep]);
        else if (result === "tombstoned") tombstonedIds.add(rep.id);
      }
      if (cancelled()) return false;

      // If we pushed offline reps, refetch so state includes them with
      // proper server-assigned ids. Otherwise use the first fetch.
      const cloudRepsRaw = pushedAny ? (await fetchReps()) : remote;
      if (cancelled()) return false;
      if (!cloudRepsRaw) return false;

      // Filter the FETCHED rows through the tombstone sets too. A
      // rep whose cloud delete failed (offline at delete time) but
      // whose tombstone push succeeded is still present in cloud —
      // without this filter the reconcile re-added it to local
      // history even though it's permanently dead (the trigger
      // blocks re-inserts, not selects). Then overlay any pending
      // local edits so a not-yet-synced edit isn't reverted by the
      // wholesale setHistory below — the exact "fix a typo, lose it
      // on next sign-in" failure the update queue exists for.
      const cloudReps = applyPendingUpdates(cloudRepsRaw.filter(r =>
        !(r.id && tombstoned.has(r.id)) &&
        !slotTombSet.has(compositeKey(r)) &&
        !(r.session_id && sessionTombSet.has(r.session_id))
      ));

      // MERGE, don't replace. Verify every toSync rep actually landed
      // in cloud after the push round. Any that didn't are either:
      //   (a) push-failed and already in the retry queue (network blip,
      //       RLS error, etc.), or
      //   (b) tombstone-rejected by the server trigger (rare race —
      //       this device queued the rep before the tombstone synced).
      // Preserve (a) so the user doesn't lose real data. Drop (b) by
      // filtering out tombstonedIds — those reps are permanently dead
      // on the server and re-queuing would loop forever.
      const cloudIdSet = new Set(cloudReps.map(r => r.id).filter(Boolean));
      const cloudSlotSet = new Set(cloudReps.map(compositeKey));
      const preserved = toSync.filter(r =>
        !(r.id && cloudIdSet.has(r.id)) &&
        !cloudSlotSet.has(compositeKey(r)) &&
        !(r.id && tombstonedIds.has(r.id))
      );
      if (preserved.length > 0) enqueueReps(preserved);

      // Surface anything still in the retry queue that isn't already
      // in cloud or in `preserved`. The retry queue (LS_QUEUE_KEY) is
      // a separate stash from LS_HISTORY_KEY — if a prior reconcile
      // wiped history while pushes were failing, the reps survived
      // in the queue but became invisible to the History UI. Stitch
      // them back so the user sees what they actually entered, even
      // when it still can't sync. Recovery path for the May 19 2026
      // missing-finger-workout case.
      const queue = loadLS(LS_QUEUE_KEY) || [];
      const preservedIdSet = new Set(preserved.map(r => r.id).filter(Boolean));
      const preservedSlotSet = new Set(preserved.map(compositeKey));
      const fromQueue = queue.filter(r =>
        !(r.id && tombstoned.has(r.id)) &&
        !slotTombSet.has(compositeKey(r)) &&
        !(r.session_id && sessionTombSet.has(r.session_id)) &&
        !(r.id && cloudIdSet.has(r.id)) &&
        !cloudSlotSet.has(compositeKey(r)) &&
        !(r.id && preservedIdSet.has(r.id)) &&
        !preservedSlotSet.has(compositeKey(r))
      );

      const finalReps = [...cloudReps, ...preserved, ...fromQueue];
      setHistory(finalReps, { local: preserved.length > 0 || fromQueue.length > 0 });
      // Reconcile landed with a real cloud snapshot — history now
      // includes the cloud's reps. Safe for auto-pin writes.
      setHistorySynced(true);
      return true;
    }

    return false;
  }, [setHistory, retryPersistence]);

  useEffect(() => {
    refreshHistory().catch(error => console.warn("Rep sync:", error?.message));
    return abandonRefresh;
  }, [refreshHistory, syncSignal, resyncSignal, abandonRefresh]);

  // Refresh existing workouts as well as new ones. Pending edits stay local
  // until their exact contents have been acknowledged by the server.
  const handleWorkoutSessionSaved = useCallback(async (session) => {
    markWorkoutPending(session?.id);
    if (user) await syncWorkoutSessions(user.id);
  }, [user]);

  useEffect(() => {
    if (user) syncWorkoutSessions(user.id).catch(error => {
      console.warn("Workout sync:", error?.message);
    });
  }, [user, syncSignal]);

  // ── CRUD ────────────────────────────────────────────────────
  // Each mutation updates local state immediately, then mirrors
  // to Supabase if signed in. addReps queues failures for retry;
  // the others log warnings since failed deletes/updates are
  // recoverable on next reconcile.

  const addReps = useCallback((newReps) => {
    cancelRefresh();
    // Stamp a client-generated UUID on any rep that doesn't already
    // carry one. The id is what makes pushRep idempotent (upsert
    // on conflict). Without this, every retry / reconcile / tab-
    // focus event re-pushed the rep as a fresh row — the May 2026
    // duplicate-storm bug. We stamp BEFORE both state update and
    // push so the cloud row and the local row share the same id
    // from the first moment.
    const stamped = (newReps || []).map(r => r.id ? r : { ...r, id: genRepId() });
    setHistory(h => {
      const existing = new Set(h.map(r => r.id));
      const fresh    = stamped.filter(r => !existing.has(r.id));
      return [...fresh, ...h];
    });
    if (user) {
      stamped.forEach(rep => {
        pushRep(rep).then(result => {
          if (result === "error") enqueueReps([rep]);
          // result === "ok" → an edit made while this insert was in flight
          //   (a redo) waits in the update queue; apply it now the row exists.
          else if (result === "ok") flushUpdateQueue();
          // result === "tombstoned" → rep matched a server tombstone (rare
          //   race: addReps called for a rep whose id was tombstoned on
          //   another device). Don't enqueue (would loop forever). Local
          //   state still has it but it'll vanish on the next reconcile.
        });
      });
    }
  }, [user, cancelRefresh, setHistory]);

  // The hand is part of a cloud slot's identity. Rep and session edits
  // must both reinsert on a new id and retire the old id AND slot. Reserve
  // the entire batch in rep order, even if History is newest-first.
  const editHistory = useCallback(async ({ rep, sessionKey }, updates) => {
    const current = latestHistory.current;
    const selected = current.filter(r => rep
      ? repMatchKey(r) === repMatchKey(rep)
      : (r.session_id || r.date) === sessionKey && !isPotentiationMeasurement(r));
    if (!selected.length) return;
    const { hand, ...fields } = updates;
    const changing = selected.filter(r => (hand === "L" || hand === "R") && r.hand !== hand);
    const moves = new Map();
    const pending = changing.length ? loadLS(LS_QUEUE_KEY) || [] : [];
    const pendingSlots = changing.length ? pendingRepSlotDeletions() : [];
    if (changing.length) {
      const known = loadLS(LS_REP_DELETED_SLOTS_KEY) || [];
      const reserved = [...current, ...pending];
      changing.sort((a, b) => a.set_num - b.set_num || a.rep_num - b.rep_num);
      for (const source of changing) {
        const slot = { ...source, ...fields, hand, set_num: Number(source.set_num || 1) };
        // Bulk correction retains gaps in the original sequence. A later
        // hold must not become a fresh opener because an earlier one vanished.
        const { repNum } = nextRepInSet(reserved, slot, known, pendingSlots, rep ? 1 : source.rep_num);
        const moved = { ...slot, id: genRepId(), rep_num: repNum };
        moves.set(source, moved);
        reserved.push(moved);
      }
    }
    const targets = new Set(selected);
    const next = current.map(r => targets.has(r) ? moves.get(r) || { ...r, ...fields } : r);
    const stagedStatus = moves.size ? stageHandMoves(moves, pending, pendingSlots, next) : null;
    if (stagedStatus === 'failed') {
      setPersistenceStatus(stagedStatus);
      setPersistenceIssue(unsavedHistory.current || unsavedEdits.current.length ? 'local' : 'hand_move');
      return;
    }

    // Unmoved rows can be patched in place. Keep their exact ids so a
    // partial session upload cannot acknowledge a still-missing insert.
    const unchanged = selected.filter(r => !moves.has(r));
    if (unchanged.length && Object.keys(fields).length) {
      if (rep) {
        if (rep.id) unsavedEdits.current.push({ kind: "rep", id: rep.id, updates: fields });
      } else {
        const ids = unchanged.map(r => r.id).filter(Boolean);
        unsavedEdits.current.push({ kind: "session", sessionKey, ids: ids.length ? ids : undefined, updates: fields });
      }
    }
    cancelRefresh();
    setHistory(next, { local: true, stagedStatus });
    if (!user) return;
    if (changing.length) {
      const ids = changing.map(r => r.id).filter(Boolean);
      await Promise.all([flushQueue(), pushRepTombstones(ids), deleteRepsByIds(ids), flushRepSlotDeletions()]);
    }
    await flushUpdateQueue();
  }, [user, cancelRefresh, setHistory]);

  const updateSession = useCallback((sessionKey, updates) =>
    editHistory({ sessionKey }, updates), [editHistory]);
  const updateRep = useCallback((rep, updates) =>
    editHistory({ rep }, updates), [editHistory]);

  // Retrospective ratings are diary edits, not new load adjustments. Preserve
  // each rep's existing interpretation (including legacy estimates) atomically.
  const updateSessionCooked = useCallback(async (sessionKey, cooked) => {
    cancelRefresh();
    const updatesByKey = new Map(latestHistory.current
      .filter(r => (r.session_id || r.date) === sessionKey)
      .map(r => [repMatchKey(r), { rep: r, updates: sessionRatingUpdates(r, cooked) }]));
    // Queue each rep's snapshot with its rating so offline replay cannot apply
    // a new rating without preserving the old load interpretation alongside it.
    for (const { rep, updates } of updatesByKey.values()) {
      if (rep.id) unsavedEdits.current.push({ kind: "rep", id: rep.id, updates });
    }
    setHistory(h => h.map(r => {
      const edit = updatesByKey.get(repMatchKey(r));
      return edit ? { ...r, ...edit.updates } : r;
    }));
    if (user) await flushUpdateQueue();
  }, [user, cancelRefresh, setHistory]);

  const deleteRep = useCallback(async (rep) => {
    cancelRefresh();
    const k = repMatchKey(rep);
    enqueueRepSlotDeletions([rep]);
    setHistory(h => h.filter(r => repMatchKey(r) !== k));
    // Tombstone the id so a future reconcile can't resurrect it from
    // a stale local cache or from another device's mirror. Both
    // surfaces (local LS + cloud rep_tombstones table) get the id
    // so deletes propagate across devices.
    if (rep.id) addRepTombstones([rep.id]);
    if (user) {
      if (rep.id) {
        const { error } = await supabase.from("reps").delete().eq("id", rep.id);
        if (error) console.warn("Supabase deleteRep:", error.message);
        pushRepTombstones([rep.id]).catch(() => {});
      }
      await flushRepSlotDeletions();
    }
  }, [user, cancelRefresh, setHistory]);

  const deleteSession = useCallback(async (sessionKey) => {
    cancelRefresh();
    // Capture removed reps outside setHistory so we can push their
    // ids AND workout-slot tuples to the cloud tombstone tables.
    const removedReps = latestHistory.current
      .filter(r => (r.session_id || r.date) === sessionKey);
    const removedIds = removedReps.map(r => r.id).filter(Boolean);
    enqueueRepSlotDeletions(removedReps);
    addRepTombstones(removedIds);
    setHistory(h => h.filter(r => (r.session_id || r.date) !== sessionKey));
    if (user) {
      const { error } = await supabase.from("reps").delete()
        .or(`session_id.eq.${sessionKey},and(session_id.is.null,date.eq.${sessionKey})`);
      if (error) console.warn("Supabase delete:", error.message);
      // Both tombstone tables: id table catches same-UUID re-pushes,
      // slot table catches fresh-UUID resurrection and has a durable retry queue.
      if (removedIds.length > 0)   pushRepTombstones(removedIds).catch(() => {});
      await flushRepSlotDeletions();
    }
  }, [user, cancelRefresh, setHistory]);

  // Bulk import helper. Cloud refresh goes through refreshHistory so it
  // always reconciles tombstones and pending local work.
  const replaceHistory = useCallback((reps) => {
    if (reps && reps.length > 0) {
      cancelRefresh();
      setHistory(reps);
    }
  }, [cancelRefresh, setHistory]);

  return {
    history: trainingHistory,
    editableHistory,
    potentiationHistory,
    allHistory: history,
    historySynced,
    persistenceStatus, persistenceIssue, retryPersistence,
    freshMap, freshMapFp, threeExpPriors,
    addReps, updateRep, deleteRep, updateSession, updateSessionCooked, deleteSession,
    replaceHistory, refreshHistory,
    handleWorkoutSessionSaved,
  };
}
