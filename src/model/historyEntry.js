import { ymdLocal } from '../util.js';
import { prescribedLoad, sane } from './load.js';

// A blank time is real uncertainty. Never substitute the time of data entry.
// Reject normalized dates and times (e.g. a skipped local hour in spring).
export function historySessionStart(date, time = '', now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || (time && !/^\d{2}:\d{2}$/.test(time))) return null;
  const start = new Date(date + 'T' + (time || '00:00'));
  if (ymdLocal(start) !== date || start > now) return null;
  if (time && start.toTimeString().slice(0, 5) !== time) return null;
  return time ? { session_started_at: start.toISOString() } : {};
}

export const validHistoryRep = (kg, seconds) =>
  !!sane(kg) && Number.isFinite(seconds) && seconds > 0;

// A historical load is observed without an app plan. Preserve the mirrored
// fields used by the frozen ladder and older clients. Only the explicit tag
// distinguishes a backfill from a real plan matched exactly by an athlete.
export function manualHistoryLoad(kg) {
  return {
    manual_load_kg: kg, load_provenance: 'nominal_setting',
    avg_force_kg: null, peak_force_kg: null,
    prescribed_load_kg: kg, weight_kg: kg,
    force_recording: { entry_source: 'manual_history' },
  };
}

export const isManualHistoryEntry = rep => rep?.force_recording?.entry_source === 'manual_history';

// A mirrored manual load is never evidence of a plan. A missing target
// stays unknown even when today's model could estimate a plausible value.
export const recordedPlanKg = rep => isManualHistoryEntry(rep) ? null : prescribedLoad(rep) || null;

// The fields a History load edit writes. The Load field means the load held:
// measured force on a Tindeq rep, the typed-in load otherwise. A hold saved
// with no load at all (activity only) becomes a typed-in rep once its load is
// entered.
export function editedRepLoad(rep, kg) {
  if (rep.avg_force_kg > 0) return { avg_force_kg: kg };
  const changes = { manual_load_kg: kg };
  if (rep.load_provenance !== 'nominal_setting') changes.load_provenance = 'nominal_setting';
  if (!rep.force_recording?.load_missing) return changes;
  const { load_missing: _missing, ...recording } = rep.force_recording;
  // Only a clean, unmeasured attempt was excluded solely for missing load.
  // Never promote a disputed attempt, interrupted recording or fatigued hold.
  if (!recording.redo_attempts?.length && !recording.redo_pending &&
      !recording.version && !recording.duration_basis && !recording.capacity_end_reason &&
      recording.session_protocol?.role !== 'fatigued_hold' && rep.failure_valid !== false) {
    delete recording.capacity_eligible;
  }
  return { ...changes, force_recording: recording };
}
