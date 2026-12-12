// Offline checks of intended behavior. See README.md for the opt-in command.
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { SetupView } from '../../src/views/SetupView.jsx';
import { useSessionRunner } from '../../src/hooks/useSessionRunner.js';
import { ZONE6, ZONE_REF_T } from '../../src/model/zones.js';
import { buildThreeExpPriors } from '../../src/model/threeExp.js';
import { buildFreshLoadMap, prescription } from '../../src/model/prescription.js';
import { curveFitReps, effectiveLoad, trendForceKg, SANE_MAX_KG } from '../../src/model/load.js';
import { generateWarmupProtocol } from '../../src/model/warmup.js';
import { peakMeasurementRecord } from '../../src/model/peakTest.js';
import { buildMeasuredDomainProgress } from '../../src/model/measuredDomainProgress.js';
import { includeRedoAttempts } from '../../src/model/repRedo.js';

jest.mock('../../src/views/BodyWeightEntry.jsx', () => ({ BwPrompt: () => null }));
jest.mock('../../src/lib/supabase.js', () => ({ supabase: null }));
jest.mock('../../src/lib/workoutSync.js', () => ({ syncWorkoutSessions: async () => {} }));

const day = n => '2026-12-' + String(n).padStart(2, '0');
const hands = ['L', 'R'];
const grips = ['Crusher', 'Micro', 'Prime'];
const goals = Object.fromEntries(ZONE6.map(z => [z.key, { ...z, refTime: ZONE_REF_T[z.key] }]));
const button = name => screen.getByRole('button', { name });

beforeAll(() => {
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
});
beforeEach(() => {
  localStorage.clear();
  jest.useFakeTimers().setSystemTime(new Date(2026, 11, 11, 10));
});
afterEach(() => jest.useRealTimers());

function pair(d, seconds, kg, measured = false) {
  return hands.map(hand => ({
    id: 'rep-' + d + hand, grip: 'Micro', hand, date: day(d), session_id: 's' + d,
    session_started_at: day(d) + 'T10:00:00Z', set_num: 1, rep_num: 1, rest_s: 20,
    actual_time_s: seconds, target_duration: seconds, prescribed_load_kg: kg, weight_kg: kg,
    manual_load_kg: measured ? null : kg, avg_force_kg: measured ? kg : null,
    peak_force_kg: measured ? kg + 4 : null, failure_valid: true,
    load_provenance: measured ? 'measured_force' : 'nominal_setting', end_reason: 'muscular_failure',
  }));
}

// With no prior plan, the manual load is the only source of force.
function workout(d, grip, goal, openers, loads, count = 4) {
  return pair(d, goal, 0).flatMap((row, i) =>
    [openers[i], 60, 48, 34, 25].slice(0, count).map((duration, j) => ({
      ...row, grip, id: row.id + '-' + j, rep_num: j + 1,
      manual_load_kg: loads[i], actual_time_s: duration,
    })));
}

const addReps = jest.fn();
let runner;
function Planner({ history }) {
  const freshMap = React.useMemo(() => buildFreshLoadMap(history), [history]);
  const threeExpPriors = React.useMemo(() => buildThreeExpPriors(history), [history]);
  runner = useSessionRunner({ history, freshMap, threeExpPriors, addReps, tindeqConnected: false });
  return runner.phase === 'idle' ? <SetupView history={history} freshMap={freshMap}
    config={runner.config} setConfig={runner.setConfig} onStart={runner.startSession}
    GRIP_PRESETS={grips} GOAL_CONFIG={goals} unit="kg" /> : null;
}

function plan(history, tile = /Use recommended session/) {
  localStorage.clear(); // Independent replays must not resume the previous workout.
  const view = render(<Planner history={history} />);
  fireEvent.click(button(/^Micro,/));
  const selection = button(tile);
  const match = selection.textContent.match(/L\s*([\d.]+)\s*·?\s*R\s*([\d.]+)/);
  expect(match).not.toBeNull();
  const preview = { L: Number(match[1]), R: Number(match[2]) };
  fireEvent.click(selection);
  fireEvent.click(button(/Start Session/));
  expect(runner.phase).not.toBe('idle');
  const result = { preview, start: runner.refWeights, seconds: runner.config.targetTime };
  view.unmount();
  return result;
}

const crusherWarmup = history => generateWarmupProtocol({ history, bodyWeightKg: 70 }).steps || [];
const powerComparison = rows => buildMeasuredDomainProgress(rows, { grip: 'Micro' })
  .domains.find(d => d.key === 'power').comparison;

describe('Controls', () => {
  test('A typed shortfall and an accepted plan count as openers in the curve and trends', () => {
    const [left, right] = pair(10, 70, 13);
    const rows = [{ ...left, actual_time_s: 50, failed: true },
      { ...right, manual_load_kg: null, load_provenance: 'prescription_only' }];
    expect(curveFitReps(rows).map(r => [r.actual_time_s, effectiveLoad(r)])).toEqual([[50, 13], [70, 13]]);
    expect(rows.map(trendForceKg)).toEqual([13, 13]);
  });

  test('Nearly equal opening times give stable recommendations and starts', () => {
    const [a, b] = [160, 160.1].map(t => plan(workout(10, 'Micro', 45, [160, t], [9, 9], 5)));
    expect(a.seconds).toBe(70);
    expect(a.preview.L).toBeGreaterThan(0);
    expect(a.start.L).toBeGreaterThan(0);
    expect(b).toEqual(a);
  });

  test('Same-hand measured openers with matching durations are comparable', () => {
    const rows = [pair(8, 30, 20, true)[0], pair(9, 30, 22, true)[0]];
    expect(powerComparison(rows)?.type).toBe('fixed_duration');
  });
});

describe('Sparse histories', () => {
  // A factor of two here is a coarse regression alarm, never a prescription limit.
  test.each(['preview', 'start'])('Changing one opener by 0.1 s cannot double the 30 s load at %s', field => {
    const loads = [299.9, 300].map(seconds => {
      const result = plan([
        ...workout(8, 'Micro', 160, [150, 151], [10, 10]),
        ...workout(10, 'Micro', 220, [seconds, 299], [5, 5]),
      ]);
      expect(result.seconds).toBe(30);
      return result[field].L;
    });
    expect(Math.min(...loads)).toBeGreaterThan(0);
    expect(Math.max(...loads)).toBeLessThan(2 * Math.min(...loads));
  });

  test('The Crusher ramp stays stable across the twofold duration boundary', () => {
    const loads = [169.9, 170, 170.1].map(seconds => {
      const history = workout(10, 'Crusher', 45, [85, seconds], [15, 10], 5);
      return crusherWarmup(history).find(step => step.id === 'ladder-crusher-1')?.targetLoadKg;
    });
    expect(Math.min(...loads)).toBeGreaterThan(0);
    expect(Math.max(...loads)).toBeLessThan(2 * Math.min(...loads));
  });

  test('Four distinct long openers cannot generate an impossible two-hand warm-up', () => {
    const steps = crusherWarmup([
      ...workout(8, 'Crusher', 45, [85, 90], [16, 15], 5),
      ...workout(10, 'Crusher', 220, [171, 182], [12, 12]),
    ]);
    const weights = steps.filter(s => s.type === 'hang').map(s => s.targetLoadKg);
    expect(Math.max(0, ...weights)).toBeLessThan(2 * SANE_MAX_KG);
  });

  test('Optional sets alone cannot supply a fresh warm-up curve', () => {
    const history = workout(10, 'Crusher', 45, [85, 90], [16, 15]).map(r => ({ ...r, set_num: 2 }));
    expect(crusherWarmup(history).some(step => step.targetLoadKg > 0)).toBe(false);
  });
});

describe('Workout and data integrity', () => {
  test('A selected Endurance tile and Start agree after a Peak Test', () => {
    const peaks = [0, 1, 2].flatMap(round => hands.map(hand => peakMeasurementRecord({
      stats: { actualTime: 3, avgForce: 25, peakForce: 30, failureValid: true }, hand, round,
      grip: 'Micro', sessionId: 'warmup-peak', date: day(10), startedAt: day(10) + 'T12:00:00Z',
      firstHand: 'L', source: 'warmup',
    })));
    const { preview, start, seconds } = plan([...pair(8, 45, 18, true), ...peaks], /Train Endurance at 220 seconds/);
    expect(seconds).toBe(220);
    expect(start).toEqual(preview);
  });

  test('The new-zone recommendation and Start agree without a fatigue adjustment', () => {
    const { preview, start } = plan([...pair(6, 115, 12), ...pair(7, 160, 10), ...pair(9, 220, 8)]);
    expect(start).toEqual(preview);
  });

  test('A first manual hold with no weight cannot become valid zero-load prescription evidence', () => {
    render(<Planner history={[]} />);
    fireEvent.click(button(/^Micro,/));
    const start = button(/Start Session/);
    if (start.disabled) return;
    fireEvent.click(start);
    act(() => runner.chooseOffset(false));
    act(() => runner.handleRepDone({ actualTime: 35 }));
    const row = runner.sessionReps[0];
    expect(Boolean(row && row.load_provenance === 'prescription_only' && row.failure_valid
      && row.force_recording?.capacity_eligible !== false && !effectiveLoad(row))).toBe(false);
  });

  test('A disputed opener excluded from the curve cannot re-enter through manual fallback', () => {
    const redo = includeRedoAttempts({}, [{ actualTime: 40, manualLoadKg: 20 }], true);
    const row = { ...pair(10, 45, 20)[0], actual_time_s: 23, force_recording: redo.forceRecording };
    expect(curveFitReps([row])).toHaveLength(0);
    expect(prescription([row], 'L', 'Micro', 45)).toBeNull();
  });
});

describe('Performance comparisons', () => {
  test('Opposite hands alone cannot establish a matched change', () => {
    expect(powerComparison([pair(8, 30, 20, true)[0], pair(9, 30, 30, true)[1]])).toBeNull();
  });

  test('An interrupted opener cannot be replaced by the second rep', () => {
    const row = pair(9, 30, 20, true)[0];
    const bad = { ...row, failure_valid: false, force_recording: { capacity_eligible: false } };
    const second = { ...row, rep_num: 2, id: 'later-rep', actual_time_s: 15 };
    expect(powerComparison([pair(8, 30, 20, true)[0], bad, second])).toBeNull();
  });
});
