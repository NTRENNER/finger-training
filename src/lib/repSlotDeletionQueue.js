import { loadLS, saveLS, getStorageUserId, LS_REP_SLOT_DELETE_QUEUE_KEY, LS_REP_DELETED_SLOTS_KEY } from './storage.js';
import { pushRepSlotTombstones, repSlotKey } from './sync.js';

export function pendingRepSlotDeletions() {
  return loadLS(LS_REP_SLOT_DELETE_QUEUE_KEY) || [];
}

// A stale or failed fetch must not free an already acknowledged slot. This
// per-owner cache is for allocation only. It never authorizes a deletion.
export function rememberDeletedRepSlots(keys) {
  if (!keys?.length) return true;
  const known = new Set(loadLS(LS_REP_DELETED_SLOTS_KEY) || []);
  const before = known.size;
  for (const key of keys) known.add(key);
  return known.size === before || saveLS(LS_REP_DELETED_SLOTS_KEY, [...known]);
}

// Appending a later effort never restores a deleted opener. Slot identity
// spans the whole session, including cards on either side of midnight.
export function nextRepInSet(history, slot, known = loadLS(LS_REP_DELETED_SLOTS_KEY), pending = pendingRepSlotDeletions(), startAt = 1) {
  const session = slot.session_id || slot.date;
  let n = Math.max(1, Number(startAt) || 1);
  for (const r of history) {
    if ((r.session_id || r.date) === session && Number(r.set_num || 1) === slot.set_num && r.hand === slot.hand) {
      n = Math.max(n, (Number(r.rep_num) || 1) + 1);
    }
  }
  const deleted = new Set(known || []);
  for (const r of pending || []) deleted.add(repSlotKey(r));
  const blocked = rep_num => deleted.size > 0 && deleted.has(repSlotKey({ ...slot, rep_num }));
  while (blocked(n)) n++;
  return { repNum: n, openerDeleted: slot.set_num === 1 && blocked(1) };
}

// Write ahead of deleting either the local or remote row: afterwards its
// slot may no longer be recoverable from history on either device.
export function enqueueRepSlotDeletions(reps) {
  const slots = new Map(pendingRepSlotDeletions().map(s => [repSlotKey(s), s]));
  for (const r of reps) {
    if (!r.session_id || r.set_num == null || r.rep_num == null || !r.hand) continue;
    const slot = { session_id: r.session_id, set_num: r.set_num, rep_num: r.rep_num, hand: r.hand };
    slots.set(repSlotKey(slot), slot);
  }
  return saveLS(LS_REP_SLOT_DELETE_QUEUE_KEY, [...slots.values()]);
}

let flushing = null;
export function flushRepSlotDeletions() {
  const owner = getStorageUserId();
  // The in-flight batch was captured before a second move reserved its
  // slot. Check for later work once that batch has been acknowledged.
  if (flushing) return flushing.then(() => {
    if (getStorageUserId() === owner) return flushRepSlotDeletions();
  });
  flushing = (async () => {
    const batch = pendingRepSlotDeletions();
    if (!batch.length) return;
    // The queue is per account. If the account changed during the upload,
    // leave both queues alone; the original owner's is retried later.
    if (await pushRepSlotTombstones(batch) && getStorageUserId() === owner) {
      const acknowledged = new Set(batch.map(repSlotKey));
      if (!rememberDeletedRepSlots([...acknowledged])) return;
      // A concurrent deletion may have queued a different slot during IO.
      saveLS(LS_REP_SLOT_DELETE_QUEUE_KEY,
        pendingRepSlotDeletions().filter(s => !acknowledged.has(repSlotKey(s))));
    }
  })().finally(() => { flushing = null; });
  return flushing;
}
