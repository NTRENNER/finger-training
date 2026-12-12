// Offline checks of intended behavior. See README.md for the opt-in command.
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { SetupView } from '../../src/views/SetupView.jsx';
import { useSessionRunner } from '../../src/hooks/useSessionRunner.js';
import { ZONE6, ZONE_REF_T } from '../../src/model/zones.js';
import { buildThreeExpPriors } from '../../src/model/threeExp.js';
import { buildFreshLoadMap } from '../../src/model/prescription.js';
import { curveFitReps, effectiveLoad, trendForceKg } from '../../src/model/load.js';
import { buildMeasuredDomainProgress } from '../../src/model/measuredDomainProgress.js';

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

// The sparse-history, card-versus-Start and activity-only checks moved to the
// regular suite as they were fixed: src/views/__tests__/SparseHistoryPlans.test.jsx,
// PlanStartAgreement.test.jsx and ActivityOnlyEvidence.test.jsx.

// The opposite-hand and interrupted-opener comparison checks moved to
// src/model/__tests__/measuredDomainProgress.test.js when they were fixed.
