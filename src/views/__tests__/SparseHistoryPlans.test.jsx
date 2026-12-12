// Sparse histories from the 2026-12-11 offline audit (scripts/audits). Two
// clusters of hold lengths used to give the grip prior a tie-break, so 0.1 s
// on one opener could swing a load by an order of magnitude. Curve v4 shrinks
// the grip prior slightly toward the population shape (threeExp.js).
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { SetupView } from '../SetupView.jsx';
import { useSessionRunner } from '../../hooks/useSessionRunner.js';
import { ZONE6, ZONE_REF_T } from '../../model/zones.js';
import { buildThreeExpPriors } from '../../model/threeExp.js';
import { buildFreshLoadMap } from '../../model/prescription.js';
import { SANE_MAX_KG } from '../../model/load.js';
import { generateWarmupProtocol } from '../../model/warmup.js';

jest.mock('../BodyWeightEntry.jsx', () => ({ BwPrompt: () => null }));
jest.mock('../../lib/supabase.js', () => ({ supabase: null }));
jest.mock('../../lib/workoutSync.js', () => ({ syncWorkoutSessions: async () => {} }));

const day = n => '2026-12-' + String(n).padStart(2, '0');
const grips = ['Crusher', 'Micro', 'Prime'];
const goals = Object.fromEntries(ZONE6.map(z => [z.key, { ...z, refTime: ZONE_REF_T[z.key] }]));
const button = name => screen.getByRole('button', { name });

beforeAll(() => {
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
});
afterAll(() => { delete global.ResizeObserver; });
beforeEach(() => {
  localStorage.clear();
  jest.useFakeTimers().setSystemTime(new Date(2026, 11, 11, 10));
});
afterEach(() => jest.useRealTimers());

// Both hands' sessions with a typed-in load and no prior plan: openers, then
// later reps at the same load.
function workout(d, grip, goal, openers, loads, count = 4) {
  return ['L', 'R'].flatMap((hand, i) => [openers[i], 60, 48, 34, 25].slice(0, count).map((duration, j) => ({
    id: `rep-${d}${hand}-${j}`, grip, hand, date: day(d), session_id: 's' + d,
    session_started_at: day(d) + 'T10:00:00Z', set_num: 1, rep_num: j + 1, rest_s: 20,
    actual_time_s: duration, target_duration: goal, prescribed_load_kg: 0, weight_kg: 0,
    manual_load_kg: loads[i], avg_force_kg: null, peak_force_kg: null, failure_valid: true,
    load_provenance: 'nominal_setting', end_reason: 'muscular_failure',
  })));
}

let runner;
function Planner({ history }) {
  const freshMap = React.useMemo(() => buildFreshLoadMap(history), [history]);
  const threeExpPriors = React.useMemo(() => buildThreeExpPriors(history), [history]);
  runner = useSessionRunner({ history, freshMap, threeExpPriors, addReps: jest.fn(), tindeqConnected: false });
  return runner.phase === 'idle' ? <SetupView history={history} freshMap={freshMap}
    config={runner.config} setConfig={runner.setConfig} onStart={runner.startSession}
    GRIP_PRESETS={grips} GOAL_CONFIG={goals} unit="kg" /> : null;
}

// The recommended tile's loads as shown, and the loads Start hands the runner.
function plan(history) {
  localStorage.clear();
  const view = render(<Planner history={history} />);
  fireEvent.click(button(/^Micro,/));
  const selection = button(/Use recommended session/);
  const match = selection.textContent.match(/L\s*([\d.]+)\s*·?\s*R\s*([\d.]+)/);
  expect(match).not.toBeNull();
  const preview = { L: Number(match[1]), R: Number(match[2]) };
  fireEvent.click(selection);
  fireEvent.click(button(/Start Session/));
  const result = { preview, start: runner.refWeights, seconds: runner.config.targetTime };
  view.unmount();
  return result;
}

const crusherWarmup = history => generateWarmupProtocol({ history, bodyWeightKg: 70 }).steps || [];

test.each(['preview', 'start'])('changing one opener by 0.1 s cannot double the 30 s load at %s', field => {
  // Holds at 150 and ~300 s: the old 2x span cutoff sat between 299.9 and 300.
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

test('the Crusher warm-up ramp stays stable across the twofold duration boundary', () => {
  const loads = [169.9, 170, 170.1].map(seconds => {
    const history = workout(10, 'Crusher', 45, [85, seconds], [15, 10], 5);
    return crusherWarmup(history).find(step => step.id === 'ladder-crusher-1')?.targetLoadKg;
  });
  expect(Math.min(...loads)).toBeGreaterThan(0);
  expect(Math.max(...loads)).toBeLessThan(2 * Math.min(...loads));
});

test('four distinct long openers cannot generate an impossible two-hand warm-up', () => {
  const steps = crusherWarmup([
    ...workout(8, 'Crusher', 45, [85, 90], [16, 15], 5),
    ...workout(10, 'Crusher', 220, [171, 182], [12, 12]),
  ]);
  const weights = steps.filter(s => s.type === 'hang').map(s => s.targetLoadKg);
  expect(Math.max(0, ...weights)).toBeLessThan(2 * SANE_MAX_KG);
});
