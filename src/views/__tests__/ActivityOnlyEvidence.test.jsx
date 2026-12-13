// Work that is not capacity evidence stays out of every curve and estimate
// (audit 2026-12-11): a hold saved with no load, an opener disputed by a redo,
// and optional sets feeding the warm-up.
import { act, fireEvent, screen } from '@testing-library/react';
import { renderPlanner, workout } from '../../testHelpers/plannerHarness.jsx';
import { isCapacityEvidenceRep } from '../../model/forceRecording.js';
import { curveFitReps, effectiveLoad } from '../../model/load.js';
import { prescription } from '../../model/prescription.js';
import { coachingRecommendationContinuous } from '../../model/coaching.js';
import { generateWarmupProtocol } from '../../model/warmup.js';
import { includeRedoAttempts } from '../../model/repRedo.js';
import { editedRepLoad } from '../../model/historyEntry.js';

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

// A first Micro hold with no Tindeq, no plan and nothing typed.
function holdWithoutLoad() {
  const { view, runner } = renderPlanner([]);
  fireEvent.click(screen.getByRole('button', { name: /^Micro,/ }));
  fireEvent.click(screen.getByRole('button', { name: /Start Session/ }));
  act(() => runner().chooseOffset(false));
  act(() => runner().handleRepDone({ actualTime: 35 }));
  const row = runner().sessionReps[0];
  view.unmount();
  return row;
}

describe('a hold saved with no load', () => {
  test('is activity only, so the planner treats it as no history', () => {
    const row = holdWithoutLoad();
    expect(row.actual_time_s).toBe(35);
    expect(effectiveLoad(row)).toBe(0);
    expect(row.force_recording).toMatchObject({ capacity_eligible: false, load_missing: true });
    expect(isCapacityEvidenceRep(row)).toBe(false);
    expect(coachingRecommendationContinuous([row], 'Micro', { today: '2026-12-12' })).toBeNull();
  });

  test('becomes a typed-in opener once its load is entered in History', () => {
    const row = holdWithoutLoad();
    const edited = { ...row, ...editedRepLoad(row, 12) };
    expect(edited.load_provenance).toBe('nominal_setting');
    expect(edited.force_recording.load_missing).toBeUndefined();
    expect(edited.force_recording.capacity_eligible).toBeUndefined();
    expect(edited.force_recording.session_prescription).toEqual(row.force_recording.session_prescription);
    expect(isCapacityEvidenceRep(edited)).toBe(true);
    expect(curveFitReps([edited]).map(effectiveLoad)).toEqual([12]);
  });

  test('other History load edits write only the load, as before', () => {
    const typed = { manual_load_kg: 12, load_provenance: 'nominal_setting', force_recording: {} };
    expect(editedRepLoad(typed, 13)).toEqual({ manual_load_kg: 13 });
    expect(editedRepLoad({ avg_force_kg: 20, force_recording: {} }, 21)).toEqual({ avg_force_kg: 21 });
  });
});

describe('an opener disputed by a redo', () => {
  const opener = workout(10, 'Micro', 45, [23, 23], [20, 20], 1)[0];
  const disputed = { ...opener,
    force_recording: includeRedoAttempts({}, [{ actualTime: 40, manualLoadKg: 20 }], true).forceRecording };

  test('cannot return through the manual-load estimate', () => {
    expect(curveFitReps([disputed])).toHaveLength(0);
    expect(prescription([disputed], 'L', 'Micro', 45)).toBeNull();
    expect(coachingRecommendationContinuous([disputed], 'Micro', { today: '2026-12-11' })).toBeNull();
  });

  test('the same opener undisputed is curve evidence', () => {
    expect(curveFitReps([opener])).toHaveLength(1);
    expect(prescription([opener], 'L', 'Micro', 45)?.value).toBeGreaterThan(0);
  });
});

describe('the warm-up curve', () => {
  const crusher = history => generateWarmupProtocol({ history, bodyWeightKg: 70 }).steps || [];
  const sets = workout(10, 'Crusher', 45, [85, 90], [16, 15]);

  test('optional sets alone cannot supply it', () => {
    const optional = sets.map(r => ({ ...r, set_num: 2 }));
    expect(crusher(optional).some(step => step.targetLoadKg > 0)).toBe(false);
  });

  test('the same holds as a first set do', () => {
    expect(crusher(sets).some(step => step.grip === 'Crusher' && step.targetLoadKg > 0)).toBe(true);
  });
});

test('correcting a missing load never restores the freshness disputed by a redo', () => {
  const row = holdWithoutLoad();
  const retry = includeRedoAttempts({ forceRecording: row.force_recording }, [{ actualTime: 17 }], true);
  const before = { ...row, force_recording: retry.forceRecording };
  const after = { ...before, ...editedRepLoad(before, 12) };
  expect(after.force_recording.load_missing).toBeUndefined();
  expect(after.force_recording.capacity_eligible).toBe(false);
  expect(curveFitReps([after])).toHaveLength(0);
});
