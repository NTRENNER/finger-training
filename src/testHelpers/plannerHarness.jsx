// The real planner (SetupView + SessionPlanCard) wired to the real runner, for
// checking what the card shows against what Start hands the workout. Test files
// must mock BodyWeightEntry, supabase and workoutSync themselves (jest.mock is
// hoisted per file).
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { SetupView } from '../views/SetupView.jsx';
import { useSessionRunner } from '../hooks/useSessionRunner.js';
import { ZONE6, ZONE_REF_T } from '../model/zones.js';
import { buildThreeExpPriors } from '../model/threeExp.js';
import { buildFreshLoadMap } from '../model/prescription.js';

export const day = n => '2026-12-' + String(n).padStart(2, '0');
const grips = ['Crusher', 'Micro', 'Prime'];
const goals = Object.fromEntries(ZONE6.map(z => [z.key, { ...z, refTime: ZONE_REF_T[z.key] }]));
const button = name => screen.getByRole('button', { name });

// Both hands' opening holds on one Micro day, typed in or measured.
export function pair(d, seconds, kg, measured = false) {
  return ['L', 'R'].map(hand => ({
    id: 'rep-' + d + hand, grip: 'Micro', hand, date: day(d), session_id: 's' + d,
    session_started_at: day(d) + 'T10:00:00Z', set_num: 1, rep_num: 1, rest_s: 20,
    actual_time_s: seconds, target_duration: seconds, prescribed_load_kg: kg, weight_kg: kg,
    manual_load_kg: measured ? null : kg, avg_force_kg: measured ? kg : null,
    peak_force_kg: measured ? kg + 4 : null, failure_valid: true,
    load_provenance: measured ? 'measured_force' : 'nominal_setting', end_reason: 'muscular_failure',
  }));
}

// Both hands' sessions with a typed-in load and no prior plan: openers, then
// later reps at the same load.
export function workout(d, grip, goal, openers, loads, count = 4) {
  return ['L', 'R'].flatMap((hand, i) => [openers[i], 60, 48, 34, 25].slice(0, count).map((duration, j) => ({
    id: `rep-${d}${hand}-${j}`, grip, hand, date: day(d), session_id: 's' + d,
    session_started_at: day(d) + 'T10:00:00Z', set_num: 1, rep_num: j + 1, rest_s: 20,
    actual_time_s: duration, target_duration: goal, prescribed_load_kg: 0, weight_kg: 0,
    manual_load_kg: loads[i], avg_force_kg: null, peak_force_kg: null, failure_valid: true,
    load_provenance: 'nominal_setting', end_reason: 'muscular_failure',
  })));
}

let runner;
function Planner({ history, unit, pilotEnrollment }) {
  const freshMap = React.useMemo(() => buildFreshLoadMap(history), [history]);
  const threeExpPriors = React.useMemo(() => buildThreeExpPriors(history), [history]);
  runner = useSessionRunner({ history, freshMap, threeExpPriors, addReps: () => {}, tindeqConnected: false });
  return runner.phase === 'idle' ? <SetupView history={history} freshMap={freshMap}
    config={runner.config} setConfig={runner.setConfig} onStart={runner.startSession}
    GRIP_PRESETS={grips} GOAL_CONFIG={goals} unit={unit} pilotEnrollment={pilotEnrollment} /> : null;
}

// Pick Micro, then a tile; read the per-hand loads it shows; press Start.
// Returns the shown loads, the runner's planned loads and its target time.
export function plan(history, { tile = /Use recommended session/, unit = 'kg' } = {}) {
  localStorage.clear(); // Independent replays must not resume the previous workout.
  const view = render(<Planner history={history} unit={unit} />);
  fireEvent.click(button(/^Micro,/));
  const selection = button(tile);
  const match = selection.textContent.match(/L\s*([\d.]+)\s*·?\s*R\s*([\d.]+)/);
  if (!match) throw new Error('No per-hand loads on the selected tile: ' + selection.textContent);
  const preview = { L: Number(match[1]), R: Number(match[2]) };
  fireEvent.click(selection);
  fireEvent.click(button(/Start Session/));
  if (runner.phase === 'idle') throw new Error('Start did not begin a session');
  const result = { preview, start: runner.refWeights, seconds: runner.config.targetTime, config: runner.config };
  view.unmount();
  return result;
}

// Render the planner and return the live runner, for driving a workout by hand.
export function renderPlanner(history, { unit = 'kg', pilotEnrollment } = {}) {
  localStorage.clear();
  const setup = rows => <Planner history={rows} unit={unit} pilotEnrollment={pilotEnrollment} />;
  const view = render(setup(history));
  return { view, runner: () => runner, updateHistory: rows => view.rerender(setup(rows)) };
}
