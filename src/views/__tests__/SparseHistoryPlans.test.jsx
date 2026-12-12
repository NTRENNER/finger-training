// Sparse histories from the 2026-12-11 offline audit (scripts/audits). Two
// clusters of hold lengths used to give the grip prior a tie-break, so 0.1 s
// on one opener could swing a load by an order of magnitude. Curve v4 shrinks
// the grip prior slightly toward the population shape (threeExp.js).
import { SANE_MAX_KG } from '../../model/load.js';
import { generateWarmupProtocol } from '../../model/warmup.js';
import { plan, workout } from '../../testHelpers/plannerHarness.jsx';

jest.mock('../BodyWeightEntry.jsx', () => ({ BwPrompt: () => null }));
jest.mock('../../lib/supabase.js', () => ({ supabase: null }));
jest.mock('../../lib/workoutSync.js', () => ({ syncWorkoutSessions: async () => {} }));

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
