import { buildPerformanceObservations } from '../performanceTrendEvidence.js';
import { nov10, dec7Abandoned, dec7, dec10 } from '../../testHelpers/typedInLoadSessions.js';

// Typed-in loads are real loads (2026-12-10): an athlete without a Tindeq
// gets Analysis trends from the loads entered. Older rows with no provenance
// and no measured force stay out, as before.
const opener = (date, T, t, kg, extra = {}) => ['L', 'R'].map(hand => ({
  id: `${date}-${hand}`, session_id: date, session_started_at: `${date}T12:00:00Z`, date, grip: 'Micro', hand,
  set_num: 1, rep_num: 1, target_duration: T, actual_time_s: t, manual_load_kg: kg, avg_force_kg: null,
  load_provenance: 'nominal_setting', failure_valid: true, end_reason: 'muscular_failure', ...extra }));
const typedIn = [opener('2026-10-01', 30, 31, 16), opener('2026-10-08', 115, 118, 11),
  opener('2026-10-15', 160, 165, 10), opener('2026-10-22', 220, 230, 8.5)].flat();
const legacy = opener('2026-08-01', 45, 110, 11.3, { load_provenance: null, failure_valid: null, end_reason: null });

test('typed-in and planned openers appear in the trend observations at the load entered', () => {
  const { observations } = buildPerformanceObservations([...legacy, ...typedIn, ...nov10, ...dec7Abandoned, ...dec7, ...dec10], ['Micro']);
  const dec10Obs = observations.filter(o => o.date === '2026-12-10');
  expect(dec10Obs.map(o => [o.hand, o.force])).toEqual(expect.arrayContaining([['L', 12.701], ['R', 12.9]]));
  expect(observations.some(o => o.date === '2026-08-01')).toBe(false);
});
