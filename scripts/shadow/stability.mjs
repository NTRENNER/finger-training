// Secondary sensitivity check. Only the latest available curve per hand/grip
// is probed. No outcome enters the calculation and no changes are saved.
import { curveFitReps } from '../../src/model/load.js';
import { isPotentiationMeasurement } from '../../src/model/potentiationRfd.js';
import { prepareEvaluationRows } from '../../src/model/evaluationRows.js';
import { makeDay, forceAt } from './curves.mjs';
import { partition, SETTINGS } from './study.mjs';

export function stability(rows, forecastDate) {
  const refs = Object.values(SETTINGS.references);
  const results = [];
  const rowId = Symbol('position');
  for (const account of partition(rows)) {
    const { rows: prepared } = prepareEvaluationRows(account);
    const prior = prepared.filter(r => r.date < forecastDate && !isPotentiationMeasurement(r))
      .map((r,i) => ({ ...r, [rowId]:i }));
    const fitted = curveFitReps(prior);
    const frozen = makeDay(prior,forecastDate);
    const pairs = [...Map.groupBy(fitted,r => JSON.stringify([r.grip,r.hand])).values()]
      .map(group => {
        const {grip, hand} = group[0];
        return {grip,hand,lastDay:group.at(-1).date,base:frozen(grip,hand).v4,omit:[],older:[],shift:[]};
      })
      .filter(p => p.base);
    const probe = (sample,field,grips,removed) => {
      const changed = makeDay(sample,forecastDate);
      for (const p of pairs) {
        if (!grips.has(p.grip)) continue;
        const curve = changed(p.grip,p.hand).v4;
        const comparable = curve && curve.duration_basis === p.base.duration_basis ? curve : null;
        p[field].push(comparable);
        if (removed && removed !== p.lastDay) p.older.push(comparable);
      }
    };
    // Both hands inform the grip prior. Removing an unrelated day would
    // otherwise count as a zero change even when no usable alternative exists.
    for (const [date,points] of Map.groupBy(fitted,r => r.date)) {
      const grips = new Set(points.map(r => r.grip));
      probe(prior.filter(r => r.date !== date),'omit',grips,date);
    }
    for (const p of fitted) {
      const i = p[rowId], copy = prior.slice();
      copy[i] = { ...prior[i], actual_time_s: Number(prior[i].actual_time_s) + .1 };
      probe(copy,'shift',new Set([p.grip]));
    }
    results.push(...pairs);
  }
  function summarize(field) {
    const maxChange = (p,t) => {
      const changes = p[field].filter(Boolean).map(c => 100*Math.abs(forceAt(c,t)/forceAt(p.base,t)-1));
      return changes.length ? Math.max(...changes) : null;
    };
    const round = v => Number(v.toFixed(4));
    const atSeconds = Object.fromEntries(refs.map(t => {
      const a = results.map(p => maxChange(p,t)).filter(Number.isFinite).sort((a,b) => a-b);
      const i = Math.floor(a.length/2);
      return [t,{ comparable:a.length, medianWorstPct:a.length ? round((a[i]+a[a.length-1-i])/2) : null,
        worstPct:a.length ? round(a.at(-1)) : null }];
    }));
    return { comparisons:results.reduce((n,p)=>n+p[field].length,0),
      lostOrDifferentBasis:results.reduce((n,p)=>n+p[field].filter(c=>!c).length,0), atSeconds };
  }
  return { version:1, mode:'raw_v4_sensitivity', curves:results.length,
    omitOneDay:summarize('omit'), keepLatestAndOmitAnother:summarize('older'), addTenthSecond:summarize('shift') };
}
