import { renderHook } from "@testing-library/react";
import { useContinuousProgress } from "../../hooks/useContinuousProgress.js";
import { normalizeHistoryOverlay } from "../normalizeHistoryOverlay.js";
import { analysisTimeline, curveProgress } from "../progressTimeline.js";
import { improvementForAmps } from "../baselines.js";

const rep = (day, hand, target) => ({
  date: '2020-04-' + day, grip: 'Crusher', hand, target_duration: target, actual_time_s: target,
  avg_force_kg: 70 / Math.sqrt(target), rep_num: 1, set_num: 1,
});
test('no partial seed dates and no right-only days on the left timeline', () => {
  const history = [rep(20,'L',30),rep(21,'L',115),rep(22,'R',30),rep(23,'L',70),
    rep(25,'L',115),rep(26,'L',30),rep(27,'R',160),rep(28,'L',115)];
  const { historyOverlay } = renderHook(() => useContinuousProgress({ history, grips:['Crusher'] })).result.current;
  const { Crusher } = analysisTimeline(historyOverlay, history);
  expect(Crusher.baselineDate).toBe('2020-04-20');
  expect(Crusher.baselineEndDate).toBe('2020-04-25');
  expect(Crusher.dates).toEqual(['2020-04-25','2020-04-26','2020-04-27','2020-04-28']);
  expect(Crusher.perHand.L.dates).toEqual(['2020-04-26','2020-04-28']);
  expect(Crusher.perHand.R).toBeUndefined();
  expect(Crusher.ampsByDate.has('2020-04-22')).toBe(false);
  const scaled = normalizeHistoryOverlay({Crusher}, d => d === '2020-04-20' ? 75 : 70);
  expect(curveProgress(scaled.Crusher, '2020-04-28').all.points[0].percent).toBeCloseTo(0);
  expect(curveProgress(Crusher, '2020-04-28').all.percent).toBeCloseTo(
    improvementForAmps(Crusher.ampsByDate.get('2020-04-28'), Crusher.baselineAmps, Crusher.baselineMaxHoldS).total, 0);
});
const series = {
  baselineDate:'2025-10-20', baselineEndDate:'2025-10-25', baselineAmps:[20,10,10], baselineMaxHoldS: 110,
  dates:['2025-10-25','2025-12-18','2026-01-21','2026-12-11','2028-12-01'],
  ampsByDate: new Map([['2025-10-25',[20,10,10]],['2025-12-18',[24,12,12]],
    ['2026-01-21',[26,13,13]],['2026-12-11',[22,11,11]],['2028-12-01',[60,30,30]]]),
  maxHoldByDate: new Map([['2025-10-25',110],['2025-12-18',210],['2026-01-21',210],['2026-12-11',220]]),
};
test('uses the last prior-year estimate with its own support, including a newly established long duration', () => {
  const {all,year} = curveProgress(series, '2026-12-13');
  expect(all.percent).toBeCloseTo(10);
  expect(year.percent).toBeCloseTo(-8.333, 2);
  expect(year.start).toBe('2025-12-18');
  expect(year.points).toHaveLength(3);
  expect(year.points.at(-1).date).toBe('2026-12-11');
  expect(year.support).toHaveLength(6);
  expect(all.support).toHaveLength(5);
  expect(all.points.at(-1).endurance).toBeGreaterThan(0);
  expect(all.points[0].endurance).toBeNull();
});
test('distinguishes a flat result from missing evidence, a first year and a stale year', () => {
  expect(curveProgress(series, '2025-10-25').all.percent).toBeNull();
  const firstYear = curveProgress(series, '2025-12-18');
  expect(firstYear.year.percent).toBeCloseTo(20);
  expect(firstYear.year.start).toBe('2025-10-20');
  expect(curveProgress(series, '2027-12-13').year.percent).toBeNull();
  expect(curveProgress(null, '2026-12-13').all.percent).toBeNull();
  const flat = { ...series, ampsByDate: new Map(series.dates.map(date => [date,series.baselineAmps])) };
  expect(curveProgress(flat, '2026-12-13').year.percent).toBeCloseTo(0);
});
