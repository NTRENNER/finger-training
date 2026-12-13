import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPredictionModels, preparePrediction, completePrediction } from '../../src/model/predictionTracking.js';
import { scoreForecasts, curveVersionResolver } from './forecasts.mjs';

const date = i => '2026-11-' + String(i).padStart(2, '0');
function opener(user_id, i, seconds, kg, extra = {}) {
  const d = date(i);
  return { id: `${user_id}-${d}`, user_id, date: d, grip: 'Micro', hand: 'L', session_id: `${user_id}-${d}`,
    session_started_at: d + 'T12:00:00Z', set_num: 1, rep_num: 1, target_duration: 70, rest_s: 20,
    actual_time_s: seconds, prescribed_load_kg: kg, avg_force_kg: kg, load_provenance: 'measured_force',
    failure_valid: true, end_reason: 'muscular_failure',
    force_recording: { signal_quality: 'complete', capacity_eligible: true }, ...extra };
}
// Saved the way the app saves an opener: frozen from strictly earlier days, scored after the hold.
function withForecast(history, rep, build = 'local') {
  const models = buildPredictionModels(history, rep.grip, rep.hand, rep.target_duration, { referenceDate: rep.date });
  const prepared = { ...preparePrediction(models, [], { loadKg: rep.prescribed_load_kg, target: rep.target_duration,
    rest: rep.rest_s, preparedAt: rep.session_started_at }), build };
  return { ...rep, force_recording: { ...rep.force_recording, prediction_check: completePrediction(prepared, [], rep) } };
}
const PRIOR = [[1, 20, 24], [2, 45, 19], [3, 70, 16], [4, 110, 13], [5, 150, 11], [6, 200, 9]];
function athlete(user_id, { days = PRIOR, build } = {}) {
  const rows = days.map(([i, s, kg]) => opener(user_id, i, s, kg));
  for (const [i, s, kg] of [[8, 65, 16.5], [9, 80, 15]]) rows.push(withForecast(rows, opener(user_id, i, s, kg), build));
  return rows;
}
const fixed = () => 'v4';

test('scores the frozen app curve at the held duration, one vote per athlete-day', () => {
  const a = athlete('a'), b = athlete('b');
  const result = scoreForecasts([...a, ...b], { curveVersion: fixed });
  assert.equal(result.openerForecasts, 4);
  assert.deepEqual([result.app.holds, result.app.days, result.app.athletes], [4, 4, 2]);
  const errors = a.filter(r => r.force_recording.prediction_check).map(r => {
    const c = r.force_recording.prediction_check.comparison;
    assert.equal(c.status, 'recorded');
    return 100 * Math.abs(c.current - c.actual) / c.actual;
  });
  assert.ok(Math.abs(result.app.app.mapePct - errors.reduce((s, e) => s + e, 0) / errors.length) < 1e-3);
  assert.equal(result.challenger.holds, 4);
  assert.equal(result.app.curve.v4.holds, 4);
});

test('an edited outcome, a later-rep forecast and a curve that is not ready yet', () => {
  const rows = athlete('a');
  const edited = rows.findIndex(r => r.date === date(9));
  rows[edited] = { ...rows[edited], actual_time_s: 95 };
  const later = { ...opener('a', 9, 40, 15), id: 'a-rep-2', rep_num: 2,
    force_recording: { signal_quality: 'complete', capacity_eligible: true, prediction_check: { kind: 'recovery', version: 1 } } };
  const sparse = athlete('c', { days: PRIOR.slice(0, 2) });
  const result = scoreForecasts([...rows, later, ...sparse], { curveVersion: fixed });
  assert.equal(result.openerForecasts, 4);
  assert.deepEqual(result.exclusions, { edited_or_missing_record: 1, missing_or_incompatible_curve: 2 });
  assert.equal(result.app.holds, 1);
  assert.deepEqual(result.appCurveNotReady, { needs_five_prior_days_and_curve: 2 });
});

function legacy(rows) {
  for (const r of rows) if (r.force_recording.prediction_check) delete r.force_recording.prediction_check.curve_version;
  return rows;
}

test('legacy curve version comes from the build that made the forecast', () => {
  const show = sha => {
    if (sha.startsWith('aaaa')) return 'export const CURVE_MODEL_VERSION = 4;';
    if (sha.startsWith('bbbb')) return 'no constant yet';
    throw Error('missing');
  };
  const version = curveVersionResolver(show);
  assert.deepEqual(['aaaa111', 'bbbb222', 'cccc333', 'local', null].map(version),
    ['v4', 'unversioned', 'unknown', 'unknown', 'unknown']);
  const result = scoreForecasts(legacy(athlete('a', { build: 'aaaa111' })), { curveVersion: version });
  assert.equal(result.app.curve.v4.holds, 2);
});

test('output names no athlete, date or unrecognized grip', () => {
  const marker = 'DO-NOT-PRINT-THIS-MARKER';
  const rows = athlete(marker).map(r => ({ ...r, grip: marker }));
  const output = JSON.stringify(scoreForecasts(rows, { curveVersion: fixed }));
  assert.ok(!output.includes(marker) && !output.includes('2026-11'));
});

test('separates repeat sessions before computing both force and timing errors', () => {
  const history = athlete('a');
  const repeat = withForecast(history, opener('a', 8, 30, 16, {
    id: 'second', session_id: 'later', session_started_at: date(8) + 'T14:00:00Z',
  }));
  const first = scoreForecasts(history, { curveVersion: fixed });
  const result = scoreForecasts([repeat, ...history], { curveVersion: fixed });
  assert.equal(result.openerForecasts, 3);
  assert.equal(result.exclusions.later_session, 1);
  assert.equal(result.allSessions.app.holds, 3);
  assert.equal(result.allSessions.challenger.holds, 3);
  assert.equal(result.allSessions.timing.challenger.holds, 3);
  assert.deepEqual(result.app, first.app);
  assert.deepEqual(result.challenger, first.challenger);
  assert.deepEqual(result.timing, first.timing);
});

test('earlier work without a saved forecast still establishes session order for its athlete, grip and hand', () => {
  const history = athlete('a');
  const work = opener('a', 8, 18, 16, { id:'early', session_id:'early',
    session_started_at:date(8)+'T11:00:00Z', failure_valid:false, end_reason:'interrupted' });
  for (const row of [work, { ...work, set_num:2 }, { ...work, rep_num:2 }]) {
    const score = scoreForecasts([...history, row, ...athlete('b')], { curveVersion: fixed });
    assert.equal(score.challenger.holds, 3);
    assert.equal(score.exclusions.later_session, 1);
  }
  for (const extra of [{ grip:'Crusher' }, { hand:'R' },
    { force_recording:{session_protocol:{ id:'warmup_potentiation', version:1 }} }]) {
    assert.equal(scoreForecasts([...history, { ...work,...extra }]).app.holds, 2);
  }
  const ambiguous = scoreForecasts([...history, { ...work, session_started_at:null }]);
  assert.equal(ambiguous.exclusions.session_order_unknown,1);
  assert.equal(ambiguous.challenger.holds,1);
});

test('paired force and time are split by the incumbent build, including unknown builds', () => {
  const resolve = sha => sha === 'aaaa111' ? 'v4' : sha === 'bbbb111' ? 'v3' : 'unknown';
  const early = athlete('old', {build:'bbbb111'});
  const v4 = athlete('new', {build:'aaaa111'});
  const unknown = athlete('other');
  const score = rows => scoreForecasts(legacy(rows), {curveVersion:resolve});
  const mixed = score([...early, ...v4, ...unknown]);
  const alone = score(v4);
  for (const group of ['v4','v3','unknown']) {
    assert.equal(mixed.challenger.curve[group].holds, 2);
    assert.equal(mixed.timing.challenger.curve[group].holds, 2);
    assert.equal(mixed.timing.app.curve[group].holds, 2);
  }
  assert.deepEqual(mixed.challenger.curve.v4, alone.challenger.curve.v4);
  assert.deepEqual(mixed.timing.challenger.curve.v4, alone.timing.challenger.curve.v4);
  assert.equal(mixed.timing.challenger.loadTolerancePct,5);
  assert.equal(mixed.timing.app.loadTolerancePct,10);
});

test('new saved forecasts carry the curve version independently of git availability', () => {
  const rows = athlete('new');
  assert.equal(rows.at(-1).force_recording.prediction_check.curve_version, 4);
  const result = scoreForecasts(rows, { curveVersion: () => 'unknown' });
  assert.equal(result.app.curve.v4.holds, 2);
});
