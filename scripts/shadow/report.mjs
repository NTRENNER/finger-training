// Only aggregate values leave this module. Never include athlete keys or dates.
import { SETTINGS, VERSION } from './study.mjs';
import { ZONE_KEYS } from '../../src/model/zones.js';

const group = (rows,f) => [...Map.groupBy(rows,f).values()];
export const athleteDays = rows => group(rows, r => JSON.stringify([r.athlete,r.date]));
export const athletes = rows => new Set(rows.map(r => r.athlete)).size;
export const round = n => Number.isFinite(n) ? Number(n.toFixed(3)) : null;
const mean = xs => xs.length ? xs.reduce((s,x) => s+x,0)/xs.length : null;
export const dayMean = (days,f) => mean(days.map(day => mean(day.map(f))));
const error = (r,arm) => 100 * Math.abs(r.force[arm])/r.force.measured;
const miss = r => error(r,'v4') > SETTINGS.missPct;
const counts = (rows,f) => {
  const entries = new Map();
  for (const r of rows) entries.set(f(r),(entries.get(f(r)) ?? 0)+1);
  return Object.fromEntries(entries);
};
function percentile90(days, f) {
  const items = days.flatMap(day => day.map(r => ({ x:f(r), weight:1/day.length })));
  let n = 0;
  for (const item of items.sort((a,b) => a.x-b.x)) {
    n += item.weight;
    if (n >= .9*days.length - 1e-10) return item.x;
  }
  return null;
}

export function forceStats(rows, arms = ['v4','control']) {
  const days = athleteDays(rows);
  const arm = k => ({
    mapePct: round(dayMean(days,r => error(r,k))),
    p90Pct: round(percentile90(days,r => error(r,k))),
    maeKg: round(dayMean(days,r => Math.abs(r.force[k]))),
    biasKg: round(dayMean(days,r => r.force[k])),
    missesOver20Pct: round(dayMean(days,r => error(r,k) > SETTINGS.missPct ? 100 : 0)),
  });
  return { holds: rows.length, days: days.length, athletes: athletes(rows), ...Object.fromEntries(arms.map(k => [k, arm(k)])) };
}

function byLabels(rows,labels,field) {
  return Object.fromEntries(labels.map(k => [k,forceStats(rows.filter(r => r[field] === k))]));
}

// Compare like with like. Each pair has one large and one smaller error.
// A stratum with many days cannot dominate by contributing more pairs.
export function ranking(rows) {
  const comparisons = [];
  for (const s of group(rows, r => JSON.stringify([r.athlete,r.grip,r.hand,r.planned]))) {
    const large = s.filter(miss), rest = s.filter(r => !miss(r));
    const pairs = large.length * rest.length;
    if (!pairs) continue;
    const score = key => {
      let wins = 0;
      for (const a of large) for (const b of rest) wins += a[key] < b[key] ? 1 : a[key] === b[key] ? .5 : 0;
      return 100*wins/pairs;
    };
    comparisons.push({ athlete:s[0].athlete, pairs, nearby:score('nearby'), any:score('recent') });
  }
  return { strata:comparisons.length, athletes:athletes(comparisons),
    sharedPairs:comparisons.reduce((n,c) => n + c.pairs,0),
    nearbyPct:round(mean(comparisons.map(c => c.nearby))),
    recentPct:round(mean(comparisons.map(c => c.any))) };
}

function timing(rows) {
  const timed = rows.filter(r => r.time), days = athleteDays(timed);
  return { holds:timed.length, days:days.length,
    v4MaeSeconds:round(dayMean(days,r => Math.abs(r.time.v4))),
    controlMaeSeconds:round(dayMean(days,r => Math.abs(r.time.control))),
    exclusions:counts(rows.filter(r => !r.time), r => r.reason ?? r.timeExclusion) };
}

function harm(paired) {
  const qualified = group(paired,r => r.athlete).filter(rs => athleteDays(rs).length >= 20);
  const delta = rows => dayMean(athleteDays(rows),r => error(r,'control')-error(r,'v4'));
  const flags = qualified.map(rs => group(rs,r => r.planned).some(subset => delta(subset) > 1));
  return { athletesWith20Days: qualified.length, athletesWithBandHarm: flags.filter(Boolean).length };
}

// Post-hoc sensitivity, computed only after fixing the primary comparison.
// Report ranges, never an athlete identifier or a row of individual results.
function sensitivity(rows) {
  const ids = [...new Set(rows.map(r => r.athlete))];
  if (ids.length < 4) return null;
  const omitted = ids.map(id => rows.filter(r => r.athlete !== id));
  const range = fn => {
    const xs = omitted.map(fn).filter(Number.isFinite);
    return xs.length === ids.length ? [round(Math.min(...xs)),round(Math.max(...xs))] : null;
  };
  return {
    omissions:ids.length,
    controlMinusV4pp:range(rs => dayMean(athleteDays(rs),r => error(r,'control')-error(r,'v4'))),
    nearbyMinusRecentRankingPp:range(rs => {
      const rank = ranking(rs);
      return rank.strata ? rank.nearbyPct-rank.recentPct : null;
    }),
    otherMinusNearbyErrorPp:range(rs => {
      const trained = rs.filter(r => r.recent >= SETTINGS.minDays);
      const score = near => dayMean(athleteDays(trained.filter(r => (r.nearby >= SETTINGS.minDays) === near)),r => error(r,'v4'));
      const a = score(false), b = score(true);
      return a == null || b == null ? null : a-b;
    }),
  };
}

function describe(rows) {
  const paired = rows.filter(r => r.force);
  const trained = paired.filter(r => r.recent >= SETTINGS.minDays);
  const near = trained.filter(r => r.nearby >= SETTINGS.minDays);
  const far = trained.filter(r => r.nearby < SETTINGS.minDays);
  const stages = [[0,1],[1,2],[2,5],[5,Infinity]];
  const nearby = forceStats(near), other = forceStats(far), rank = ranking(paired);
  const signal = rank.athletes < 3 || !near.length || !far.length ? 'inconclusive'
    : nearby.v4.mapePct < other.v4.mapePct && rank.nearbyPct > rank.recentPct ? 'exploratory_only' : 'did_not_pass';
  return {
    eligible: rows.length, availableV4: rows.filter(r => r.availableV4).length,
    availableControl: rows.filter(r => r.availableControl).length,
    exclusions:counts(rows.filter(r => !r.force),r => r.reason),
    paired:forceStats(paired), timing:timing(rows), harm:harm(paired),
    exploratoryLeaveOneAthleteOut:sensitivity(paired),
    priorDays: Object.fromEntries(stages.map(([lo,hi],i) => {
      const group = rows.filter(r => r.priorDays >= lo && r.priorDays < hi);
      return [['0','1','2-4','5+'][i],{ eligible: group.length,...forceStats(group.filter(r => r.force)) }];
    })),
    support:{ signal, ranking:rank, nearby, other,
      fewerThanThreeRecent:forceStats(paired.filter(r => r.recent < SETTINGS.minDays)),
      planned:Object.fromEntries(ZONE_KEYS.map(z => [z,{ nearby:forceStats(near.filter(r => r.planned===z)),
        other:forceStats(far.filter(r => r.planned===z)) }])) },
    planned:byLabels(paired,ZONE_KEYS,'planned'), observed:byLabels(paired,ZONE_KEYS,'observed'),
    hand:byLabels(paired,['L','R'],'hand'),
    basis:byLabels(paired,['legacy_elapsed','target_acquired'],'basis'),
    // Unrecognized grip names may be personally identifying.
    grip:byLabels(paired.map(r => ({ ...r, grip:['Micro','Crusher','Prime'].includes(r.grip) ? r.grip : 'other' })),
      ['Micro','Crusher','Prime','other'],'grip'),
  };
}

export function report({ athletes, exclusions, observations }, mode = 'historical_replay', control = null, bounded = false) {
  const cohort = k => observations.filter(r => r.cohort === k);
  return { version: VERSION, mode, ...(control ? { control } : {}), ...(bounded ? { bounded } : {}), athletes, exclusions,
    verified:describe(cohort('verified')),
    ...(mode === 'historical_replay' ? { legacyDiagnostic:describe(cohort('legacy')),
      manualNominalDiagnostic:timing(cohort('manual')) } : {}) };
}
