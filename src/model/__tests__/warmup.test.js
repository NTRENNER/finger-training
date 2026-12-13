// Tests for src/model/warmup.js — focused on the May 2026 rebuild:
// two-handed load scaling, the progressive strength ladder, and the
// margin-based (in-range) perfusion loads.

import { generateWarmupProtocol, BILATERAL_FACTOR } from "../warmup.js";

// Synthetic Crusher + Micro history spanning several durations so the
// per-grip curves fit. Each rep is a single-hand (T, F) failure point;
// peak_force_kg present so the MVC/ladder anchor uses peak.
function rep(grip, hand, T, F, peak) {
  return {
    grip, hand, date: "2026-05-10",
    rep_num: 1, set_num: 1,
    actual_time_s: T, avg_force_kg: F, peak_force_kg: peak,
    target_duration: Math.round(T),
  };
}
const history = [
  // Crusher: ~ decaying curve, peak ~60
  rep("Crusher", "L", 7, 58, 62), rep("Crusher", "R", 7, 57, 61),
  rep("Crusher", "L", 45, 33, 60), rep("Crusher", "R", 45, 32, 59),
  rep("Crusher", "L", 120, 24, 58), rep("Crusher", "R", 120, 23, 58),
  // Micro: peak ~22
  rep("Micro", "L", 7, 19, 22), rep("Micro", "R", 7, 18, 21),
  rep("Micro", "L", 45, 11, 21), rep("Micro", "R", 45, 10, 20),
  rep("Micro", "L", 120, 7, 20), rep("Micro", "R", 120, 7, 20),
];
const BW = 75;

describe("generateWarmupProtocol — two-handed + ladder rebuild", () => {
  test("legacy equal average and peak cannot raise ramps or potentiation, versioned measurements can", () => {
    const date = new Date().toISOString().slice(0, 10);
    const rows = ["L", "R"].flatMap(hand => [
      { ...rep("Crusher", hand, 45, 25, 35), date },
      { ...rep("Micro", hand, 70, 12, 16), date },
    ]);
    const suspect = { ...rep("Micro", "L", 70, 32, 32), date };
    const targets = history => {
      const protocol = generateWarmupProtocol({ history, bodyWeightKg: BW });
      return { peak: protocol.mvcSource.microKg,
        ramp: protocol.steps.filter(s => s.id.startsWith("ladder-")).at(-1).targetLoadKg,
        potentiation: protocol.steps.find(s => s.id === "potentiation-micro").targetLoadKg };
    };
    expect(targets(rows)).toMatchObject({ peak: 16, potentiation: 9.6 });
    expect(targets([...rows, suspect])).toEqual(targets(rows));
    expect(targets([...rows, { ...suspect, force_recording: { version: 5 } }]))
      .toMatchObject({ peak: 32, potentiation: 19.2 });
  });

  test("fails cleanly without bodyweight or Crusher data", () => {
    expect(generateWarmupProtocol({ history, bodyWeightKg: 0 }).ok).toBe(false);
    expect(generateWarmupProtocol({ history: [], bodyWeightKg: BW }).ok).toBe(false);
  });

  test("boulder protocol has perfusion, two strength ramps, and final potentiation pulls", () => {
    const p = generateWarmupProtocol({ history, bodyWeightKg: BW, mode: "boulder" });
    expect(p.ok).toBe(true);
    const ids = p.steps.map(s => s.id);
    expect(ids).toContain("perfusion-crusher-easy");
    expect(ids.some(id => id.startsWith("ladder-"))).toBe(true);
    expect(ids).not.toContain("bork-micro");
    expect(ids).not.toContain("pullup-finisher");
    expect(p.steps.at(-1).id).toBe("potentiation-micro");
    expect(p.steps.filter(s => s.type === "potentiation").map(s => s.grip)).toEqual(["Crusher", "Micro"]);
    // Keep the two heavier rungs, ending at the existing 88% reference.
    const rungs = p.steps.filter(s => s.id.startsWith("ladder-"));
    expect(rungs.length).toBe(2);
    expect(rungs.map(r => r.targetSec)).toEqual([8, 7]);
  });

  test("route protocol: 45s perfusion, lower-topping ladder, no BORK", () => {
    const p = generateWarmupProtocol({ history, bodyWeightKg: BW, mode: "route" });
    const ids = p.steps.map(s => s.id);
    expect(ids).not.toContain("bork-micro");
    const rungs = p.steps.filter(s => s.id.startsWith("ladder-"));
    expect(rungs.length).toBe(2);
    expect(p.steps.at(-1).id).toBe("potentiation-micro");
    expect(p.steps.some(s => s.type === "pullup")).toBe(false);
  });

  test("ladder loads are two-handed (~1.9× the one-hand % of MVC)", () => {
    const p = generateWarmupProtocol({ history, bodyWeightKg: BW, mode: "boulder" });
    const microMVC = p.mvcSource.microKg;           // one-hand peak ~22
    const topRung = p.steps.filter(s => s.id.startsWith("ladder-")).at(-1);
    // top rung is 88% MVC, two-handed
    const expected = microMVC * 0.88 * BILATERAL_FACTOR;
    expect(topRung.targetLoadKg).toBeCloseTo(expected, 1);
    // and it's clearly heavier than a single-hand 88% would be
    expect(topRung.targetLoadKg).toBeGreaterThan(microMVC * 0.88 * 1.5);
  });

  test("perfusion load comes from the curve in-range (margin-based), two-handed", () => {
    const p = generateWarmupProtocol({ history, bodyWeightKg: BW, mode: "boulder" });
    const easy = p.steps.find(s => s.id === "perfusion-crusher-easy");
    // 45s hold at failFrac 0.45 → load = F(100) one-hand, ×1.9
    // (we don't have crusherAmps here, but it must be a positive,
    // two-handed-scale load — bigger than a one-hand F(60s) would be).
    expect(easy.targetLoadKg).toBeGreaterThan(0);
    expect(easy.targetSec).toBe(45);
    // sanity: two-handed perfusion should exceed the one-hand F(120)≈24
    expect(easy.targetLoadKg).toBeGreaterThan(24);
  });


});

test.each(['boulder','route'])('optional Peak Test follows the %s ramps and precedes potentiation pulls', mode => {
  const base = generateWarmupProtocol({history,bodyWeightKg:BW,mode});
  const peak = generateWarmupProtocol({history,bodyWeightKg:BW,mode,peakTestGrips:['Micro']});
  expect(base.steps.filter(s=>s.type==='peak_test')).toHaveLength(0);
  expect(base.steps.at(-1).id).toBe('potentiation-micro');
  expect(peak.steps.filter(s=>s.type==='peak_test')).toHaveLength(1);
  expect(peak.steps.some(s=>s.type==='bork')).toBe(false);
  expect(peak.steps.filter(s=>s.type==='hang')).toEqual(base.steps.filter(s=>s.type==='hang'));
  expect(peak.steps.find(s=>s.type==='peak_test').restAfterSec).toBe(0);
  expect(peak.steps.findIndex(s=>s.type==='peak_test')).toBeLessThan(peak.steps.findIndex(s=>s.type==='potentiation'));
  expect(peak.steps.at(-1).id).toBe('potentiation-micro');
});

test('whole-body movements fill each recovery interval in the intended order', () => {
  const p = generateWarmupProtocol({ history, bodyWeightKg: BW, mode: 'boulder' });
  expect(p.steps.filter(s => s.type === 'hang').map(s => s.restActivity?.id)).toEqual([
    'band-pull-aparts', 'heel-dig-bridges', 'med-ball-slams', 'jumps', 'hip-mobility',
  ]);
});

test('potentiation pulls use single-hand submaximal targets and are not peak tests', () => {
  const p = generateWarmupProtocol({ history, bodyWeightKg: BW, mode: 'boulder' });
  const crusher = p.steps.find(s => s.id === 'potentiation-crusher');
  const micro = p.steps.find(s => s.id === 'potentiation-micro');
  expect(crusher.targetLoadKg).toBeCloseTo(p.mvcSource.crusherKg * 0.65, 5);
  expect(micro.targetLoadKg).toBeCloseTo(p.mvcSource.microKg * 0.60, 5);
  expect([crusher, micro].every(s => s.repsPerHand === 2 && s.restBetweenSec === 3)).toBe(true);
});


test.each([[], ['Crusher'], ['Micro'], ['Crusher', 'Micro']].map(peakTestGrips => ({ peakTestGrips })))('peak tests can be selected independently: $peakTestGrips', ({ peakTestGrips }) => {
  const p = generateWarmupProtocol({ history, bodyWeightKg: BW, mode: 'boulder', peakTestGrips });
  expect(p.steps.filter(s => s.type === 'peak_test').map(s => s.grip))
    .toEqual(['Micro', 'Crusher'].filter(grip => peakTestGrips.includes(grip)));
  expect(p.steps.filter(s => s.id.startsWith('ladder-'))).toHaveLength(2);
  expect(new Set(p.steps.map(s => s.id)).size).toBe(p.steps.length);
});

test('Crusher-only history supports its max test and two Boulder ramps', () => {
  const p = generateWarmupProtocol({ history: history.filter(r => r.grip === 'Crusher'), bodyWeightKg: BW,
    mode: 'boulder', peakTestGrips: ['Crusher', 'Micro'] });
  expect(p.availablePeakGrips).toEqual(['Crusher']);
  expect(p.steps.filter(s => s.type === 'peak_test').map(s => s.grip)).toEqual(['Crusher']);
  expect(p.steps.filter(s => s.id.startsWith('ladder-'))).toHaveLength(2);
});


test('both modes use 45s long holds and calculate the Micro load for that duration', () => {
  const boulder = generateWarmupProtocol({ history, bodyWeightKg: BW, mode: 'boulder' });
  const route = generateWarmupProtocol({ history, bodyWeightKg: BW, mode: 'route' });
  for (const p of [boulder, route]) {
    expect(p.steps.find(s => s.id === 'perfusion-crusher-easy').targetSec).toBe(45);
    const micro = p.steps.find(s => s.id === 'perfusion-micro');
    expect(micro.targetSec).toBe(45);
    expect(micro.targetLoadKg).toBeGreaterThan(0);
  }
  expect(boulder.steps.find(s => s.id === 'perfusion-micro').targetLoadKg)
    .toBe(route.steps.find(s => s.id === 'perfusion-micro').targetLoadKg);
  expect(boulder.steps.find(s => s.id === 'perfusion-crusher-hard').targetSec).toBe(30);
  expect(route.steps.find(s => s.id === 'perfusion-crusher-hard').targetSec).toBe(45);
});

// Replays the owner's case (2026-12-12): five-rep sessions put four fatigued
// holds beside each opener, and fitting them made the curve fail ~40% early.
// Dec 9 Crusher openers held ~36 kg for 51 s while the warm-up assumed
// failure at 50 s with ~26 kg.
test('later reps of a session do not shape the warm-up curve', () => {
  const day = (d, grip, T, F) => ['L', 'R'].flatMap(hand => [1, 0.62, 0.45, 0.35, 0.28].map((share, i) => ({
    grip, hand, date: `2026-12-0${d}`, session_id: `${grip}-${d}`, session_started_at: `2026-12-0${d}T10:00:00Z`,
    set_num: 1, rep_num: i + 1, actual_time_s: Math.round(T * share), target_duration: T,
    avg_force_kg: F, peak_force_kg: F + 6, failure_valid: true, load_provenance: 'measured_force',
  })));
  const sessions = [
    ...day(1, 'Crusher', 20, 42), ...day(3, 'Crusher', 70, 33), ...day(5, 'Crusher', 115, 27),
    ...day(2, 'Micro', 20, 16), ...day(4, 'Micro', 70, 12), ...day(6, 'Micro', 115, 10),
  ];
  const perfusion = history => generateWarmupProtocol({ history, bodyWeightKg: BW }).steps
    .filter(s => s.id.startsWith('perfusion-')).map(s => [s.id, s.targetLoadKg]);
  const openersOnly = perfusion(sessions.filter(r => r.rep_num === 1));
  expect(openersOnly).toHaveLength(3);
  expect(perfusion(sessions)).toEqual(openersOnly);
});

describe('manual warm-up evidence', () => {
  const session = (hour, kg, times, grip = 'Crusher') => times.map((seconds, i) => ({
    grip, hand: 'L', date: '2026-12-11', session_id: grip + hour,
    session_started_at: `2026-12-11T${hour}:00:00Z`, set_num: 1, rep_num: i + 1,
    target_duration: 160, actual_time_s: seconds, manual_load_kg: kg,
    load_provenance: 'nominal_setting', failure_valid: true, end_reason: 'muscular_failure',
  }));
  const build = rows => generateWarmupProtocol({ history: rows, bodyWeightKg: 70 });

  // A second session is still fatigued evidence even when the first session
  // alone cannot supply a curve. Previously it unlocked an unregularized fit.
  test.each([
    ['one rep', session(11, 9, [160]), session(12, 9, [160])],
    ['five reps', session(11, 10, [160, 100, 72, 56, 45]), session(12, 9, [163, 95, 68, 53, 42])],
  ])('two same-hand sessions on one day cannot unlock Crusher with %s each', (_, first, second) => {
    expect(build(first).ok).toBe(false);
    expect(build([...first, ...second]).ok).toBe(false);
    expect(build([...second, ...first]).ok).toBe(false);
  });

  test('insufficient Micro evidence keeps the warm-up on Crusher', () => {
    const crusher = history.filter(r => r.grip === 'Crusher');
    const plan = build([...crusher, ...session(11, 9, [160], 'Micro'), ...session(12, 9, [160], 'Micro')]);
    expect(plan.ok).toBe(true);
    expect(plan.availablePeakGrips).toEqual(['Crusher']);
    expect(plan.steps.some(s => s.grip === 'Micro')).toBe(false);
  });

  test('fresh typed and accepted loads use the same prior as equivalent measured loads', () => {
    const [left] = session(11, 9, [160]);
    const right = { ...left, hand: 'R', load_provenance: 'prescription_only',
      manual_load_kg: null, prescribed_load_kg: 9 };
    const measured = [left, right].map(r => ({ ...r, load_provenance: 'measured_force',
      manual_load_kg: null, avg_force_kg: 9 }));
    const plan = build([left, right]);
    expect(plan.ok).toBe(true);
    expect(plan.steps).toEqual(build(measured).steps);
    expect(plan.steps).toEqual(build([left, right, ...session(12, 20, [160])]).steps);
  });
});
