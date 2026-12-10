// Replayed case (2026-12-10): an athlete's Crusher Power ladder kept a 3.9 kg
// left-hand load for months. Times, forces and timing only; no identity.
// nov24: a 50 s session held at 17.0 / 20.1 kg. dec9: a 45 s session planned
// at 3.9 / 15.5 kg, where the left hand pulled 10.7-14.2 kg (force_changed).
const rep = (session, date, started, [hand, rep_num, T, t, f, pk, rx, rest, planKg, planReps]) => ({
  id: `${session}-${hand}-${rep_num}`, session_id: session, session_started_at: started, date,
  grip: 'Crusher', hand, set_num: 1, rep_num, target_duration: T, actual_time_s: t, avg_force_kg: f, peak_force_kg: pk,
  prescribed_load_kg: rx, manual_load_kg: null, load_provenance: 'measured_force', failure_valid: true,
  end_reason: 'muscular_failure', rest_s: 20,
  rep_timing: rest == null ? null : { source: 'device_aligned', version: 1, rest_before_s: rest },
  force_recording: { capacity_eligible: true, signal_quality: 'complete', basis: 'target_acquired', recording_stop_reason: 'release',
    session_prescription: { version: 1, rest_s: 20, hand_mode: 'Both', load_kg: planKg, base_load_kg: planKg, reps_per_set: planReps, target_duration_s: T } },
});
export const nov24 = [
  ['L', 1, 50, 62.2, 17, 21.1, 16.8, null, 16.8, 5],
  ['L', 2, 50, 81.1, 17.2, 22.3, 16.8, 20.3, 16.8, 5],
  ['L', 3, 50, 79.1, 17.4, 21.6, 16.8, 20.6, 16.8, 5],
  ['L', 4, 50, 71.5, 17.8, 20, 16.8, 21.9, 16.8, 5],
  ['L', 5, 50, 48.7, 16.7, 22.2, 16.8, 22.0, 16.8, 5],
  ['R', 1, 50, 58, 20.1, 23.2, 19.7, null, 19.7, 5],
  ['R', 2, 50, 50.8, 20.1, 26.3, 19.7, 21.9, 19.7, 5],
  ['R', 3, 50, 50.1, 19.8, 23.6, 19.7, 21.5, 19.7, 5],
  ['R', 4, 50, 49.7, 19.9, 24.1, 19.7, 21.0, 19.7, 5],
  ['R', 5, 50, 50.3, 20, 22.9, 19.7, 20.7, 19.7, 5],
].map(r => rep('nov24', '2026-11-24', '2026-11-25T04:49:28.280Z', r));
export const dec9 = [
  ['L', 1, 45, 99.6, 11.3, 14.4, 3.9, null, 3.9, 6],
  ['L', 2, 45, 94.8, 10.7, 14.6, 3.9, 21.8, 3.9, 6],
  ['L', 3, 45, 71.5, 11.1, 18, 3.9, 24.4, 3.9, 6],
  ['L', 4, 45, 61.5, 14.2, 21.5, 3.9, 22.9, 3.9, 6],
  ['L', 5, 45, 72.3, 13, 20.6, 3.9, 21.2, 3.9, 6],
  ['L', 6, 45, 55.3, 13.7, 19.8, 3.9, 21.3, 3.9, 6],
  ['R', 1, 45, 55.9, 15.9, 25.7, 15.5, null, 15.5, 6],
  ['R', 2, 45, 57.2, 15.7, 22.3, 15.5, 22.1, 15.5, 6],
  ['R', 3, 45, 47, 15.5, 22.1, 15.5, 24.1, 15.5, 6],
  ['R', 4, 45, 54.8, 16.3, 19.4, 15.5, 20.6, 15.5, 6],
  ['R', 5, 45, 43.6, 15.6, 20.4, 15.5, 23.6, 15.5, 6],
  ['R', 6, 45, 47.2, 15.1, 23.8, 15.5, 23.1, 15.5, 6],
].map(r => rep('dec9', '2026-12-09', '2026-12-10T05:00:03.617Z', r));
