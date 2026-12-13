import { trainingDayContext, ANALYSIS_ORDER_RULE } from '../trainingDayContext.js';

// One day: Micro first, then Crusher, then a second Micro session.
const rep = (session, grip, startIso, extra = {}) => ({
  date: '2026-12-02', session_id: session, grip, hand: 'L', session_started_at: startIso,
  actual_time_s: 20, avg_force_kg: 20, ...extra,
});
const day = [
  rep('micro-am', 'Micro', '2026-12-02T16:00:00Z'),
  rep('crusher', 'Crusher', '2026-12-02T16:30:00Z'),
  rep('micro-pm', 'Micro', '2026-12-02T23:00:00Z'),
];

test('by default any earlier finger work makes a session "after training" (live rules unchanged)', () => {
  const context = trainingDayContext(day);
  expect(context(day[0]).status).toBe('first_recorded');
  expect(context(day[1])).toMatchObject({ status: 'after_training', earlierGrips: ['Micro'] });
  expect(context(day[2]).status).toBe('after_training');
});

test('in Analysis only earlier work on the same grip counts: Crusher after Micro is first on its grip', () => {
  const context = trainingDayContext(day, ANALYSIS_ORDER_RULE);
  expect(context(day[0]).status).toBe('first_recorded');
  expect(context(day[1])).toMatchObject({ status: 'first_recorded', earlierGrips: [] });
  expect(context(day[2])).toMatchObject({ status: 'after_training', earlierGrips: ['Micro'] });
});

test('an untimed session on another grip no longer makes the order unknown in Analysis', () => {
  const untimed = { ...rep('crusher-untimed', 'Crusher', null), session_started_at: null };
  const rows = [untimed, rep('micro', 'Micro', '2026-12-02T16:00:00Z')];
  expect(trainingDayContext(rows)(rows[1]).status).toBe('unknown');
  expect(trainingDayContext(rows, ANALYSIS_ORDER_RULE)(rows[1]).status).toBe('first_recorded');
});

test('accepted and typed loads count equally in Analysis without changing the pilot order', () => {
  const accepted = { ...day[0], avg_force_kg: null, prescribed_load_kg: 12, load_provenance: 'prescription_only' };
  const typed = { ...accepted, manual_load_kg: 12, load_provenance: 'nominal_setting' };
  const later = day[2];
  const context = first => trainingDayContext([first, later], ANALYSIS_ORDER_RULE)(later);
  expect(context(accepted)).toEqual(context(typed));
  expect(context(accepted).status).toBe('after_training');
  expect(context({ ...accepted, session_started_at: null }).status).toBe('unknown');
  expect(context({ ...accepted, prescribed_load_kg: 284 }).status).toBe('first_recorded');
  expect(trainingDayContext([accepted, later])(later).status).toBe('first_recorded');
});
