import { buildMatchedOpeners } from '../matchedOpeners.js';
import { retainedPerformance, compareRetention } from '../retainedPerformance.js';
import { nov10, dec10 } from '../../testHelpers/typedInLoadSessions.js';

const set = (date, times, kg, rests) => times.map((t,i) => ({
  date, session_id: date, session_started_at: date + 'T15:00:00Z', grip: 'Crusher', hand: 'L',
  target_duration: 115, set_num: 1, rep_num: i + 1, actual_time_s: t, avg_force_kg: kg[i],
  failure_valid: true, load_provenance: 'measured_force', rest_s: 20,
  force_recording: { version: 5, basis: 'target_acquired', failure_policy: {version: 12},
    capacity_eligible: true, signal_quality: 'complete' },
  rep_timing: { source: 'device_aligned', rest_before_s: rests[i-1] ?? null },
}));
const nov = set('2026-11-16', [65.1,37.4,26.6,20.8,22.8], [28.5,28.1,28.2,28,28], [21.61,21.39,21.49,21.37]);
const dec = set('2026-12-11', [102,29.9,32.6,26.3,22.5], [29.4,29.4,29.4,29.4,29.5], [21.95,21.79,22.07,21.44]);
const view = (rows,handView='pooled') => retainedPerformance(rows,
  buildMatchedOpeners(rows, {handView,throughDate:'2026-12-13'}));

test('Nov 16 vs Dec 11 shows a stronger opener, lower rep 2 retention and MORE later time, without judging recovery speed', () => {
  const days = view([...dec, ...nov].reverse());
  const comparison = compareRetention(days, days[1]);
  expect(days[0].holds[1].retained).toBeCloseTo(57.45,1);
  expect(days[1].holds[1]).toMatchObject({ seconds:29.9, kg:29.4, rest:21.95 });
  expect(days[1].holds[1].retained).toBeCloseTo(29.31,1);
  expect(comparison.earlier.date).toBe('2026-11-16');
  expect(comparison.similarOpener).toBe(false);
  expect(comparison.later.before).toBeCloseTo(107.6);
  expect(comparison.later.now).toBeCloseTo(111.3);
  expect(comparison.later.last).toBe(5);
  expect(compareRetention(days,days[0])).toBeNull();
});

test('uses similar opening time, force and measured first rest for a percentage-point change, permits retention > 100%', () => {
  const rows = set('2026-12-12',[101,104,25,18],[29.4,29.4,29.5,29.3],[22,22,22]);
  const days = view([...dec,...rows]);
  expect(days[1].holds[1].retained).toBeGreaterThan(100);
  expect(compareRetention(days,days[1])).toMatchObject({similarOpener:true,later:{last:4,now:147}});
});

test('compares only the common rep positions, stopping at a changed rest without using the longer set as a gain', () => {
  const changed = dec.map((r,i)=>i===3?{...r,rep_timing:{...r.rep_timing,rest_before_s:55}}:r);
  const days = view([...nov,...changed]);
  const result = compareRetention(days,days[1]);
  expect(result.later.last).toBe(3);
  expect(result.later.now).toBeCloseTo(62.5);
  expect(result.later.before).toBeCloseTo(64);
});

test.each([
  ['long rest', r=>r.rep_num===2?{...r,rep_timing:{...r.rep_timing,rest_before_s:27}}:r],
  ['different hand',r=>({...r,hand:'R'})], ['different setup',r=>({...r,setup_id:'large'})],
  ['different grip',r=>({...r,grip:'Micro'})],['different target',r=>({...r,target_duration:70})],
  ['different load',r=>({...r,avg_force_kg:33})],
  ['different policy',r=>({...r,force_recording:{...r.force_recording,failure_policy:{version:13}}})],
])('shows both days without pairing %s', (_,change) => {
  const days = view([...nov,...dec.map(change)]);
  expect(days).toHaveLength(2);
  expect(compareRetention(days,days[1])).toBeNull();
});

test.each([
  { failure_valid:false }, { end_reason:'equipment_interruption' }, { avg_force_kg:40 },
  { avg_force_kg:null, prescribed_load_kg:29.4 }, { target_duration:70 }, { setup_id:'new' },
  { rep_timing:{rest_before_s:null} }, { rep_timing:{rest_before_s:-1} },
  { force_recording:{...dec[1].force_recording,recovery_eligible:false} },
  { force_recording:{...dec[1].force_recording,signal_quality:'incomplete'} },
  { force_recording:{...dec[1].force_recording,redo_attempts:[{}]} },
  { force_recording:{...dec[1].force_recording,basis:'legacy_elapsed'} },
])('stops at a disputed second or later rep %j', patch=>{
  const changed = n=>dec.map(r=>r.rep_num===n?{...r,...patch}:r);
  expect(view(changed(2))).toHaveLength(0);
  expect(view(changed(4))[0].holds).toHaveLength(3);
});

test('excludes estimated rest, holes, ambiguous slots, mixed load protocols, optional sets and later workouts', () => {
  const old = dec.map(r=>({...r,date:'2026-07-01',rep_timing:null,force_recording:null,load_provenance:null}));
  expect(view(old)).toHaveLength(0);
  expect(view(dec.filter(r=>r.rep_num!==2))).toHaveLength(0);
  expect(view([...dec,dec[1]])).toHaveLength(0);
  expect(view(dec.map(r=>({...r,force_recording:{...r.force_recording,session_protocol:{id:'whole_curve_beta'}}})))).toHaveLength(0);
  expect(view([...dec,...dec.map(r=>({...r,set_num:2}))])[0].holds).toHaveLength(5);
  const earlier = {...dec[0],session_id:'first',session_started_at:dec[0].date+'T09:00:00Z',failure_valid:false};
  expect(view([...dec,earlier])).toHaveLength(0);
});

test('a manual timer and entered load give a labeled comparison, a plan without a load cannot establish one', () => {
  const days = view([...nov10,...dec10],'L');
  expect(days).toHaveLength(2);
  expect(days[1].source).toBe('manual');
  expect(days[1].holds[1].kg).toBe(12.701);
  expect(compareRetention(days,days[1]).earlier.date).toBe('2026-11-10');
  expect(view(dec10,'R')).toHaveLength(0);
  expect(view(dec10.map(r=>({...r,rep_timing:null})))).toHaveLength(0);
});

test('prefers the most recent comparable opener to a newer unmatched first duration and ignores future sessions', () => {
  const other = nov.map(r=>({...r,date:'2026-11-10',session_id:'earliest',actual_time_s:r.rep_num===1?100:r.actual_time_s}));
  const future = nov.map(r=>({...r,date:'2027-01-01',session_id:'future'}));
  const days = view([...future,...other,...nov,...dec]);
  expect(days).toHaveLength(3);
  const result = compareRetention(days,days[2]);
  expect(result.earlier.date).toBe('2026-11-10');
  expect(result.similarOpener).toBe(true);
});

test('identical synced IDs count once, conflicts cannot produce two retained-time claims', () => {
  const withIds = rows => rows.map(r=>({...r,id:r.date + '-' + r.rep_num}));
  const initial = withIds(nov);
  const next = withIds(dec);
  expect(view([...initial,{...initial[0]},{...initial[1]}])[0]?.holds).toHaveLength(5);
  next[1].id = initial[1].id;
  expect(view([...initial,...next])).toHaveLength(0);
});
