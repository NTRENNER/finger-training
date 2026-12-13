import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { observe, forecastsBefore } from './study.mjs';
import { report, ranking, forceStats } from './report.mjs';
import { forceAt } from './curves.mjs';

const day = i => '2026-12-'+String(i).padStart(2,'0');
function rep(i, extra={}) {
  const date = day(i);
  return { id:'rep-'+date,user_id:'one',grip:'Micro',hand:'L',date,session_id:date,
    session_started_at:date+'T12:00:00Z',set_num:1,rep_num:1,actual_time_s:70,target_duration:70,
    avg_force_kg:16,prescribed_load_kg:16, load_provenance:'measured_force',
    end_reason:'muscular_failure',failure_valid:true,
    force_recording:{ signal_quality:'complete',capacity_eligible:true }, ...extra };
}
const prior = [rep(1,{actual_time_s:55}),rep(2,{actual_time_s:87.5}),rep(3),rep(4)];
const last = rows => observe(rows).observations.at(-1);

test('three nearby independent days include the boundary, use planned duration and retain target misses', () => {
  const r=last([...prior,rep(5,{actual_time_s:32})]);
  assert.equal(r.priorDays,4); assert.equal(r.nearby,3);
  assert.equal(r.planned,'power_strength'); assert.equal(r.observed,'power');
  assert.ok(r.force); assert.ok(r.time);
  const old = rep(1,{date:'2026-06-01'});
  const s=last([old,...prior.slice(1),rep(5)]);
  assert.equal(s.recent,3); assert.equal(s.priorDays,4);
});

test('unchanged by later data or opposite hand on the same day, separate accounts before deduplication', () => {
  const base=[...prior,rep(5)], expected=last(base);
  const extras=[rep(6,{avg_force_kg:60}),rep(5,{hand:'R',id:'opposite',avg_force_kg:90})];
  assert.deepEqual(observe([...extras,...base].reverse()).observations.find(r=>r.date===day(5)&&r.hand==='L'),expected);
  const copy=base.map(r=>({...r,user_id:'two',avg_force_kg:18}));
  const combined=observe([...base,...copy]);
  assert.equal(combined.athletes,2);
  assert.deepEqual(combined.observations[base.length-1],expected);
  assert.equal(report(combined).verified.paired.days,6);
  assert.throws(()=>observe([...base,{...rep(6),user_id:null}]));
  assert.throws(()=>observe([...base,{...rep(6),id:base[0].id}]));
  assert.deepEqual(observe([...base,base[0]]).observations,observe(base).observations);
});

test('do not promote a later session when earlier work was interrupted or optional', () => {
  for (const extra of [{ failure_valid:false },{ set_num:2 },{force_recording:{capacity_eligible:false}}]) {
    const second=rep(5,{id:'later',session_id:'late',session_started_at:day(5)+'T14:00:00Z'});
    const a=observe([...prior,rep(5,extra),second]);
    assert.equal(a.exclusions.later_session,1);
    assert.equal(a.observations.length,prior.length);
  }
});

test('manual and accepted loads enter forecasts but never become measured outcomes', () => {
  const manual=rep(4,{avg_force_kg:null,manual_load_kg:14,load_provenance:'nominal_setting'});
  const accepted=rep(5,{avg_force_kg:null,prescribed_load_kg:19,load_provenance:'prescription_only'});
  const rows=[...prior.slice(0,3),manual,accepted];
  const f=forecastsBefore(rows,day(6)).find(r=>r.hand==='L');
  assert.equal(f.priorDays,5);
  assert.equal(f.band.power_strength.measuredDays,2);
  assert.ok(Math.abs(forceAt(f.v4,70)-19)<1e-7);
  const result=report(observe(rows));
  assert.equal(result.manualNominalDiagnostic.holds,1);
  assert.equal(result.verified.eligible,3); assert.equal(result.exclusions.accepted_setting_only,1);
  assert.equal(result.verified.priorDays['0'].holds,0);
  assert.equal(result.verified.priorDays['0'].v4.mapePct,null);
});

test('exclude unsupported time and unverified force separately, never reward missing predictions', () => {
  const r=last([...prior,rep(5,{prescribed_load_kg:20})]);
  assert.equal(r.timeExclusion,'outside_load_tolerance'); assert.ok(r.force);
  const old=rep(6,{load_provenance:null,failure_valid:null,end_reason:null,force_recording:null});
  const s=report(observe([...prior,old,rep(7,{failure_valid:null})]));
  assert.equal(s.legacyDiagnostic.paired.holds,1); assert.equal(s.verified.eligible,4);
  assert.equal(s.verified.exclusions.missing_curve,2); assert.equal(s.exclusions.unverified_or_unknown_load,1);
});

test('align interval exactly once, reject missing acquisition and mismatched basis', () => {
  const acquired={...rep(1).force_recording,basis:'target_acquired'};
  const target=rep(5,{actual_time_s:48,force_recording:{...acquired,acquisition_s:3}});
  const r=last([...prior,target]);
  const f=forecastsBefore(prior,day(5))[0];
  assert.equal(r.observed,'power_strength');
  assert.equal(r.force.v4,forceAt(f.v4,51)-16);
  for (const acquisition_s of [-1,null,undefined]) {
    assert.equal(last([...prior,{...target,force_recording:{...acquired,acquisition_s}}]).reason,'incompatible_interval');
  }
  assert.equal(last([...prior.map(r=>({...r,force_recording:acquired})),rep(5)]).reason,'incompatible_interval');
});

test('an athlete-day has one vote and ranking never compares different hands or different athletes', () => {
  const row=(date,v4,recent,nearby)=>({ date, athlete:0,hand:'L',grip:'Micro',planned:'power',
    force:{ v4,control:0,measured:10 },recent,nearby });
  const a=row(1,1,6,2), b=row(2,4,6,1);
  const stats=forceStats([a,b,{...b,hand:'R'}]);
  assert.equal(stats.v4.mapePct,25); assert.equal(stats.v4.p90Pct,40);
  const rank=ranking([a,b,{...b,hand:'R'},{...b,athlete:1}]);
  assert.deepEqual(rank,{strata:1,athletes:1,sharedPairs:1,nearbyPct:100,recentPct:50});
});

test('CLI errors and summaries disclose no raw input or athlete identifiers', () => {
  const marker='DO-NOT-PRINT-THIS-MARKER';
  const output=JSON.stringify(report(observe(prior.map(r=>({...r,user_id:marker,grip:marker})))));
  assert.ok(!output.includes(marker));
  const {status,stderr}=spawnSync(process.execPath,['--no-warnings','scripts/shadow/cli.mjs','replay',marker],{encoding:'utf8'});
  assert.equal(status,1);assert.ok(!stderr.includes(marker));
});

test('stability uses raw v4, only strictly prior evidence and no fabricated flat result when a curve vanishes', async () => {
  const { stability } = await import('./stability.mjs');
  const both=[rep(1),rep(1,{hand:'R',id:'right'})];
  const result=stability(both,day(2));
  assert.deepEqual(stability([...both,rep(2),rep(3)],day(2)),result);
  assert.equal(result.curves,2);
  assert.equal(result.omitOneDay.lostOrDifferentBasis,2);
  assert.equal(result.omitOneDay.atSeconds[70].worstPct,null);
  assert.equal(result.addTenthSecond.comparisons,4);
  assert.ok(result.addTenthSecond.atSeconds[70].worstPct>0);
});

test('omitting unrelated days cannot give a single-day grip a flat stability score', async () => {
  const { stability } = await import('./stability.mjs');
  const both=[rep(1),rep(1,{hand:'R',id:'right'})];
  const unrelated=[rep(2,{grip:'Crusher'}),rep(3,{failure_valid:false}),rep(4,{set_num:2})];
  const result=stability([...both,...unrelated],day(5));
  assert.deepEqual(result,stability(both,day(5)));
  assert.equal(result.omitOneDay.comparisons,2);
  assert.equal(result.keepLatestAndOmitAnother.comparisons,0);
  for (const summary of [result.omitOneDay,result.keepLatestAndOmitAnother]) {
    assert.deepEqual(summary.atSeconds[70],{comparable:0,medianWorstPct:null,worstPct:null});
  }
});

test('each grip date counts once per curve, including dates contributing through the other hand', async () => {
  const { stability } = await import('./stability.mjs');
  const both=[rep(1),rep(1,{hand:'R',id:'right'})];
  const rightOnly=rep(2,{hand:'R',actual_time_s:125,avg_force_kg:11});
  const result=stability([rightOnly,...both,rep(3,{grip:'Crusher'})],day(4));
  assert.equal(result.curves,2);
  assert.equal(result.omitOneDay.comparisons,4);
  assert.equal(result.omitOneDay.lostOrDifferentBasis,2);
  // L keeps day 1 and can drop R's day 2. R keeps day 2 but loses its
  // curve if day 1 is dropped, since a single grip point then remains.
  const kept=result.keepLatestAndOmitAnother;
  assert.equal(kept.comparisons,2);
  assert.equal(kept.lostOrDifferentBasis,1);
  assert.equal(kept.atSeconds[30].comparable,1);
  assert.ok(kept.atSeconds[30].medianWorstPct>0);
  assert.equal(result.addTenthSecond.comparisons,6);
});
