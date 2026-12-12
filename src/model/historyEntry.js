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
