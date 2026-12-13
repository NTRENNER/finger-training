import { includeRedoAttempts, recordedRedoAttempts } from "../repRedo.js";
import {
  buildFingerTrainingLoad,
  isFingerTrainingLoadRep,
} from "../fingerTrainingLoad.js";

const rep = (overrides = {}) => ({
  id: "rep",
  date: "2026-10-20",
  session_id: "session-1",
  grip: "Crusher",
  hand: "L",
  actual_time_s: 30,
  avg_force_kg: 20,
  ...overrides,
});

test("training load includes performed work but excludes peak and potentiation measurements", () => {
  const ordinary = rep();
  const earlyEnd = rep({ id: "early", actual_time_s: 12, avg_force_kg: 15 });
  const peak = rep({ id: "peak", force_recording: { session_protocol: { id: "peak_test" } } });
  const potentiation = rep({ id: "potentiation", force_recording: { session_protocol: { id: "warmup_potentiation" } } });

  expect(isFingerTrainingLoadRep(ordinary)).toBe(true);
  expect(isFingerTrainingLoadRep(earlyEnd)).toBe(true);
  expect(isFingerTrainingLoadRep(peak)).toBe(false);
  expect(isFingerTrainingLoadRep(potentiation)).toBe(false);

  const result = buildFingerTrainingLoad([ordinary, earlyEnd, peak, potentiation], {
    weeks: 2,
    throughDate: "2026-10-27",
  });
  expect(result.rows[0]).toMatchObject({ tutS: 42, volumeKgS: 780, sessions: 1 });
  expect(result.rows[1]).toMatchObject({ tutS: 0, volumeKgS: 0, sessions: 0 });
});

test("training load honors grip and hand scope and keeps empty calendar weeks", () => {
  const history = [
    rep({ date: "2026-10-06", session_id: "a", grip: "Crusher", hand: "L", actual_time_s: 10, avg_force_kg: 10 }),
    rep({ date: "2026-10-06", session_id: "a", grip: "Crusher", hand: "R", actual_time_s: 20, avg_force_kg: 10 }),
    rep({ date: "2026-10-20", session_id: "b", grip: "Micro", hand: "L", actual_time_s: 30, avg_force_kg: 5 }),
  ];

  const result = buildFingerTrainingLoad(history, {
    grips: ["Crusher"],
    hand: "L",
    weeks: 4,
    throughDate: "2026-10-27",
  });

  expect(result.rows.map(row => row.week)).toEqual([
    "2026-10-05", "2026-10-12", "2026-10-19", "2026-10-26",
  ]);
  expect(result.rows.map(row => row.tutS)).toEqual([10, 0, 0, 0]);
  expect(result.rows[0].volumeKgS).toBe(100);
  expect(result.reference).toMatchObject({ weeks: 3, tutS: 10 / 3, volumeKgS: 100 / 3 });
});

test("training load defaults to every week since the selected scope began", () => {
  const result = buildFingerTrainingLoad([
    rep({ date: "2026-04-06", session_id: "first" }),
    rep({ date: "2026-10-27", session_id: "latest" }),
  ], { throughDate: "2026-10-27" });

  expect(result.rows).toHaveLength(30);
  expect(result.rows[0].week).toBe("2026-04-06");
  expect(result.rows.at(-1).week).toBe("2026-10-26");
});

test("retained redo work counts once, even when the opening rep is excluded from capacity", () => {
  const prior = { duration_s: 15, impulse_kg_s: 150 };
  const final = { duration_s: 30, impulse_kg_s: 300 };
  const redo = rep({ actual_time_s: 30, avg_force_kg: 10, force_recording: {
    capacity_eligible: false, redo_attempts: [{ actualTime: 15, avgForce: 10, forceRecording: { activity: prior } }],
    activity: { duration_s: 45, impulse_kg_s: 450 }, last_attempt_activity: final,
  } });
  expect(buildFingerTrainingLoad([redo]).rows[0]).toMatchObject({ tutS: 45, volumeKgS: 450, sessions: 1 });
  const manual = { ...redo, avg_force_kg: null, manual_load_kg: 12, load_provenance: "nominal_setting",
    force_recording: { ...redo.force_recording, activity: prior, last_attempt_activity: null } };
  expect(buildFingerTrainingLoad([manual]).rows[0]).toMatchObject({ tutS: 45, volumeKgS: 510, sessions: 1 });
  const missing = { ...manual, manual_load_kg: null, actual_time_s: 0 };
  expect(buildFingerTrainingLoad([missing]).rows[0]).toMatchObject({ tutS: 15, volumeKgS: 150 });
});

test("new redos retain each entered and accepted setting without applying it to an unknown older attempt", () => {
  const first = rep({ actual_time_s: 5, avg_force_kg: null, manual_load_kg: 12, load_provenance: "nominal_setting",
    force_recording: { redo_attempts: [{ actualTime: 8 }] } });
  const second = rep({ actual_time_s: 10, avg_force_kg: null, prescribed_load_kg: 10, load_provenance: "prescription_only",
    force_recording: includeRedoAttempts({}, recordedRedoAttempts(first), true).forceRecording });
  const last = rep({ actual_time_s: 15, avg_force_kg: 8,
    force_recording: includeRedoAttempts({}, recordedRedoAttempts(second), true).forceRecording });
  expect(buildFingerTrainingLoad([last]).rows[0]).toMatchObject({ tutS: 38, volumeKgS: 280, sessions: 1 });
});
