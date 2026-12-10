// Replays a real case (2026-12-10): an athlete without a Tindeq, timing reps
// by tap and typing in a 28.0 lb (12.701 kg) load against a 12.9 kg plan,
// Micro, 70 s target, 5 reps per hand. Times as stored; no identity.
// Before typed-in loads counted as real loads, every one of these sessions
// decided "incomplete": the ladder repeated 5 reps at 12.9 kg indefinitely.
const plan = { rest_s: 20, load_kg: 12.9, version: 1, hand_mode: 'Both', base_load_kg: 12.9,
  reps_per_set: 5, target_duration_s: 70 };
let clock = 1.79e12;
function session(date, id, startedAt, timesByHand, extra = {}) {
  return Object.entries(timesByHand).flatMap(([hand, times]) => times.map((t, i) => {
    const start = clock; clock += (t + 22) * 1000;
    return { date, grip: 'Micro', hand, target_duration: 70, weight_kg: 12.9, actual_time_s: t,
      set_num: 1, rep_num: i + 1, rest_s: 20, session_id: id, session_started_at: startedAt,
      prescribed_load_kg: 12.9, manual_load_kg: 12.701, failure_valid: true,
      end_reason: 'muscular_failure', load_provenance: 'nominal_setting',
      avg_force_kg: null, peak_force_kg: null, failed: t < 66.5,
      rep_timing: { source: 'manual_tap', version: 1, started_at_ms: start,
        ended_at_ms: start + t * 1000, rest_before_s: i ? 22.04 : null },
      session_adjustment: { version: 1, load_choice: 'keep', reported_cooked: null, applied_multiplier: 1 },
      force_recording: { hand_order: { date, version: 1, first_hand: 'L' }, session_prescription: plan },
      ...extra };
  }));
}
export const nov10 = session('2026-11-10', 'nov10', '2026-11-11T05:13:24.196Z',
  { L: [47.4, 39.4, 25.9, 27, 25.1], R: [71.1, 43.2, 30.6, 27.2, 24.8] });
// Abandoned after one interrupted left rep; a full session followed 48 min later.
export const dec7Abandoned = session('2026-12-07', 'dec7a', '2026-12-07T16:20:46.577Z', { L: [42.1] },
  { failure_valid: false, end_reason: 'interrupted' });
dec7Abandoned[0].force_recording = { ...dec7Abandoned[0].force_recording,
  redo_pending: true, capacity_eligible: false, recovery_eligible: false };
export const dec7 = session('2026-12-07', 'dec7', '2026-12-07T17:09:09.842Z',
  { L: [89.4, 43.2, 30.2, 24.9, 24.5], R: [79.9, 48.6, 32.4, 30, 21.2] });
// Right hand saved at the planned load with nothing typed.
export const dec10 = session('2026-12-10', 'dec10', '2026-12-10T15:46:15.405Z',
  { L: [83.1, 41, 33.4, 28.9, 26.3], R: [89.5, 51.5, 39.4, 29.6, 24.4] })
  .map(r => r.hand === 'R' ? { ...r, load_provenance: 'prescription_only', manual_load_kg: null } : r);

