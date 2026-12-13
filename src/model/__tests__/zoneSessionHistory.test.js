import { buildZoneSessionHistory } from "../zoneSessionHistory.js";

const rep = (sessionId, date, target, actual, load, over = {}) => ({
  session_id: sessionId,
  date,
  grip: "Crusher",
  hand: "L",
  set_num: 1,
  rep_num: 1,
  target_duration: target,
  actual_time_s: actual,
  avg_force_kg: load,
  ...over,
});

test("groups prescribed-zone sessions and reports workout-to-workout changes", () => {
  const history = [
    rep("old", "2026-06-01", 220, 190, 10),
    rep("old", "2026-06-01", 220, 170, 10, { rep_num: 2 }),
    rep("new", "2026-07-24", 220, 230, 11),
    rep("new", "2026-07-24", 220, 210, 11, { rep_num: 2 }),
    rep("strength", "2026-07-10", 115, 120, 20),
  ];

  const sessions = buildZoneSessionHistory(history, {
    grip: "Crusher",
    zoneKey: "endurance",
  });

  expect(sessions).toHaveLength(2);
  expect(sessions[0]).toMatchObject({
    sessionId: "new",
    date: "2026-07-24",
    targetS: 220,
    openingActualS: 230,
    openingLoadKg: 11,
    repCount: 2,
    tutS: 440,
    outcomeZoneKey: "endurance",
  });
  expect(sessions[0].loadDeltaKg).toBeCloseTo(1);
  expect(sessions[0].ratioDelta).toBeCloseTo((230 - 190) / 220);
  expect(sessions[1].loadDeltaKg).toBeNull();
});

test("an under-hit workout belongs to the zone its opening hold reached", () => {
  const history = [rep("end", "2026-07-24", 220, 165, 12)];

  expect(buildZoneSessionHistory(history, { grip: "Crusher", zoneKey: "endurance" })).toHaveLength(0);
  const sessions = buildZoneSessionHistory(history, { grip: "Crusher", zoneKey: "strength_endurance" });
  expect(sessions).toHaveLength(1);
  expect(sessions[0]).toMatchObject({ zoneKey: "strength_endurance", prescribedZoneKey: "endurance" });
});

// Nathan's Micro endurance prescriptions, Jul 2 to Nov 19 2026: the 220 s
// workouts he held for 29 s and 160 s are power and strength-endurance data.
test("replays the Micro 220 s prescriptions by where each opener landed", () => {
  const micro = (id, date, actual, lb) => rep(id, date, 220, actual, lb / 2.20462, { grip: "Micro" });
  const history = [
    micro("jul2", "2026-07-02", 29.4, 31.2),
    micro("jul4", "2026-07-04", 227.7, 13.5),
    micro("sep16", "2026-09-16", 160, 14.8),
    micro("oct19", "2026-10-19", 236.2, 14.2),
    micro("nov6", "2026-11-06", 200.6, 14.4),
    micro("nov19", "2026-11-19", 224.4, 14.3),
  ];
  const zone = zoneKey => buildZoneSessionHistory(history, { grip: "Micro", zoneKey });

  expect(zone("endurance").map(s => s.sessionId)).toEqual(["nov19", "nov6", "oct19", "jul4"]);
  expect(zone("power")).toEqual([expect.objectContaining({ sessionId: "jul2", prescribedZoneKey: "endurance" })]);
  expect(zone("strength_endurance").map(s => s.sessionId)).toEqual(["sep16"]);
  // Changes compare consecutive sessions in the zone: Oct 19 now follows Jul 4.
  const [, , oct19] = zone("endurance");
  expect(oct19.actualDeltaS).toBeCloseTo(236.2 - 227.7);
  expect(oct19.loadDeltaKg).toBeCloseTo((14.2 - 13.5) / 2.20462);
});

test("a small miss stays in the prescribed zone; a larger one or an overshoot moves", () => {
  const zoneOfSession = (target, actual) => ["power_strength", "strength", "strength_endurance"]
    .find(zoneKey => buildZoneSessionHistory([rep("s", "2026-07-24", target, actual, 20)], { grip: "Crusher", zoneKey }).length);

  expect(zoneOfSession(90, 87)).toBe("strength");             // 97% of a strength target
  expect(zoneOfSession(90, 85)).toBe("power_strength");       // under 95%
  expect(zoneOfSession(115, 150)).toBe("strength_endurance"); // ran past the target
});

test("filters to the selected hand and slider cutoff date", () => {
  const history = [
    rep("both", "2026-07-01", 160, 170, 10),
    rep("both", "2026-07-01", 160, 150, 9, { hand: "R" }),
    rep("future", "2026-07-24", 160, 180, 11),
  ];

  const left = buildZoneSessionHistory(history, {
    grip: "Crusher",
    zoneKey: "strength_endurance",
    handView: "L",
    throughDate: "2026-07-10",
  });
  const right = buildZoneSessionHistory(history, {
    grip: "Crusher",
    zoneKey: "strength_endurance",
    handView: "R",
    throughDate: "2026-07-10",
  });

  expect(left).toHaveLength(1);
  expect(left[0]).toMatchObject({ openingActualS: 170, openingLoadKg: 10, hands: ["L"] });
  expect(right).toHaveLength(1);
  expect(right[0]).toMatchObject({ openingActualS: 150, openingLoadKg: 9, hands: ["R"] });
});

test("keeps same session id on different dates as separate workouts", () => {
  const sessions = buildZoneSessionHistory([
    rep("overnight", "2026-07-23", 30, 31, 20),
    rep("overnight", "2026-07-24", 30, 32, 21),
  ], {
    grip: "Crusher",
    zoneKey: "power",
  });

  expect(sessions.map(session => session.date)).toEqual(["2026-07-24", "2026-07-23"]);
});

test("orders same-day workouts by their session start time", () => {
  const sessions = buildZoneSessionHistory([
    rep("morning", "2026-07-24", 30, 31, 20, {
      session_started_at: "2026-07-24T08:00:00.000Z",
    }),
    rep("evening", "2026-07-24", 30, 32, 21, {
      session_started_at: "2026-07-24T18:00:00.000Z",
    }),
  ], {
    grip: "Crusher",
    zoneKey: "power",
  });

  expect(sessions.map(session => session.sessionId)).toEqual(["evening", "morning"]);
});

test("measured-only history excludes nominal and interrupted opening holds", () => {
  const sessions = buildZoneSessionHistory([
    rep("measured", "2026-07-01", 30, 31, 20, {
      load_provenance: "measured_force",
      force_recording: { capacity_eligible: true },
    }),
    rep("nominal", "2026-07-08", 30, 32, 25, {
      avg_force_kg: null,
      prescribed_load_kg: 25,
      load_provenance: "nominal_setting",
    }),
    rep("interrupted", "2026-07-15", 30, 33, 30, {
      failure_valid: false,
      load_provenance: "measured_force",
      force_recording: { capacity_eligible: false },
    }),
  ], {
    grip: "Crusher",
    zoneKey: "power",
    measuredOnly: true,
  });

  expect(sessions).toHaveLength(1);
  expect(sessions[0]).toMatchObject({ sessionId: "measured", openingLoadKg: 20, openingActualS: 31 });
});

test('different opening hands suppress all deltas even if both hands did training', () => {
  const sessions = buildZoneSessionHistory([
    rep('a', '2026-07-01', 70, 70, 10), rep('a', '2026-07-01', 70, 70, 14, { hand: 'R' }),
    rep('b', '2026-07-02', 70, 70, 10), rep('b', '2026-07-02', 70, 70, 14, { hand: 'R', failure_valid: false }),
    rep('b', '2026-07-02', 70, 20, 14, { hand: 'R', rep_num: 2 }),
  ], { grip: 'Crusher', zoneKey: 'power_strength', measuredOnly: true });
  expect(sessions[0]).toMatchObject({ hands: ['L', 'R'], openingHands: ['L'], openingLoadKg: 10,
    loadDeltaKg: null, actualDeltaS: null, ratioDelta: null });
});

test('measured history rejects force glitches and seeded rows even with a valid plan', () => {
  const sessions = buildZoneSessionHistory([
    rep('glitch', '2026-07-01', 70, 70, 284, { prescribed_load_kg: 12 }),
    rep('seed', '2026-07-02', 70, 70, 14, { peak_force_kg: 14 }),
  ], { grip: 'Crusher', zoneKey: 'power_strength', measuredOnly: true });
  expect(sessions).toEqual([]);
});
