import { baselineWindow, SUPPORT_MIN_HOLD_FRAC } from './baselines.js';
import { balancedCurveComparison, progressForce } from './curveComparison.js';
import { curveFitReps } from './load.js';
import { ZONE_REF_T } from './zones.js';

// The historical fits are shared with Community. Limit Analysis to real
// observations for this hand, starting when its baseline was complete.
// Never change a shared fit, a stored pin or the publication history.
export function analysisTimeline(overlays, history) {
  const reps = curveFitReps(history).sort((a, b) => a.date.localeCompare(b.date));
  const result = {};
  for (const [grip, overlay] of Object.entries(overlays)) {
    const forScope = (branch, hand) => {
      const eligible = reps.filter(r => r.grip === grip && (!hand || r.hand === hand)
        && r.date >= branch.baselineDate);
      const seed = baselineWindow(eligible);
      if (!seed) return null;
      const end = seed.at(-1).date;
      const days = new Set(eligible.map(r => r.date));
      const dates = branch.dates.filter(d => d > end && days.has(d));
      dates.unshift(end);
      const ampsByDate = new Map(dates.map(d => [d, d === end ? branch.baselineAmps : branch.ampsByDate.get(d)]));
      const maxHoldByDate = new Map(dates.map(d => [d, d === end ? branch.baselineMaxHoldS : branch.maxHoldByDate.get(d)]));
      return { ...branch, dates, baselineEndDate: end, ampsByDate, maxHoldByDate };
    };
    const pooled = forScope(overlay);
    if (!pooled) continue;
    const perHand = {};
    for (const [hand, branch] of Object.entries(overlay.perHand || {})) {
      const view = forScope(branch, hand);
      if (view) perHand[hand] = view;
    }
    result[grip] = { ...pooled, perHand };
  }
  return result;
}

const empty = () => ({ start: null, end: null, points: [], support: [], percent: null });

function comparePeriod(branch, dates) {
  const points = [];
  let support = [];
  for (const date of dates) {
    const change = balancedCurveComparison(branch, date);
    if (!change || !Number.isFinite(change.percent)) continue;
    support = change.support;
    const maxHold = branch.maxHoldByDate.get(date);
    const at = t => maxHold >= t * SUPPORT_MIN_HOLD_FRAC ? progressForce(branch, date, t) : null;
    points.push({ date, timestamp: Date.parse(date), percent: change.percent,
      strength: at(ZONE_REF_T.max_strength), endurance: at(ZONE_REF_T.endurance) });
  }
  return {
    start: branch.baselineDate, end: branch.baselineEndDate,
    points, support, percent: points.length > 1 ? points.at(-1).percent : null,
  };
}

// Two reference periods, one series of cumulative estimates. YTD uses
// the last observed pre-January fit, or the athlete's first full baseline
// if they began this year. No training this year means no YTD result.
export function curveProgress(branch, today) {
  const dates = branch?.dates.filter(date => date <= today) || [];
  if (!dates.length) return { all: empty(), year: empty() };
  const all = comparePeriod(branch, dates);
  const first = dates.findIndex(date => date >= today.slice(0, 4) + '-01-01');
  if (first === -1) return { all, year: empty() };
  if (first === 0) return { all, year: all };
  const anchor = dates[first - 1];
  const year = comparePeriod({
    ...branch, baselineDate: anchor, baselineEndDate: anchor,
    baselineAmps: branch.ampsByDate.get(anchor),
    baselineMaxHoldS: branch.maxHoldByDate.get(anchor),
  }, dates.slice(first - 1));
  return { all, year };
}
