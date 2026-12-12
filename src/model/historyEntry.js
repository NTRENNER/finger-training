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

// The fields a History load edit writes. The Load field means the load held:
// measured force on a Tindeq rep, the typed-in load otherwise. A hold saved
// with no load at all (activity only) becomes a typed-in rep once its load is
// entered.
export function editedRepLoad(rep, kg) {
  if (rep.avg_force_kg > 0) return { avg_force_kg: kg };
  if (!rep.force_recording?.load_missing) return { manual_load_kg: kg };
  const { load_missing: _missing, capacity_eligible: _eligible, ...recording } = rep.force_recording;
  return { manual_load_kg: kg, load_provenance: 'nominal_setting', force_recording: recording };
}
