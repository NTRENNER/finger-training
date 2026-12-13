// Offline companion to the frozen pilot analysis. No fitted value here
// can reach a live prescription, a ladder or the primary peak trend.
import { curveFitReps, effectiveLoad } from './load.js';
import { isValidPeakMeasurement } from './peakTest.js';
import { computeBalancedCurveScore, fitThreeExpAmps, THREE_EXP_LAMBDA_DEFAULT } from './threeExp.js';

const DAY = 86400000;
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const r3 = v => Math.round(v * 1000) / 1000;
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const inPeriod = (r, p) => r.date >= p.start && r.date <= p.end;
export const windowStatus = (period, asOf) =>
  asOf < period.start ? 'upcoming' : asOf < period.end ? 'in_progress' : 'closed';
export const isWarmupPeak = r => isValidPeakMeasurement(r) && r.force_recording.session_protocol.source === 'warmup';

function precedingPeriod(block) {
  const start = Date.parse(block.start);
  const duration = Date.parse(block.end) - start + DAY;
  return { start: iso(start - duration), end: iso(start - DAY) };
}

function observations(training, warmups, period) {
  // Interval normalization itself looks at the other rows of the grip.
  // Never let future rows change the earlier fit's measurement basis.
  const openers = curveFitReps(training.filter(r => r.date <= period.end)).filter(r => inPeriod(r, period));
  const peaks = warmups.filter(r => inPeriod(r, period));
  return (grip, hand) => {
    const matches = r => r.grip === grip && r.hand === hand;
    const rows = openers.filter(matches);
    const daily = new Map();
    for (const r of peaks.filter(matches)) {
      daily.set(r.date, Math.max(daily.get(r.date) ?? 0, Number(r.peak_force_kg)));
    }
    const acquired = rows.some(r => r.force_recording?.basis === 'target_acquired'
      && r.force_recording.interval_basis_applied !== 'legacy_elapsed');
    return {
      points: rows.map(r => ({ T: r.actual_time_s, F: effectiveLoad(r) })),
      peak: daily.size ? mean([...daily.values()]) : null,
      counts: { opener_days: new Set(rows.map(r => r.date)).size, peak_days: daily.size },
      basis: acquired ? 'target_acquired' : 'elapsed',
    };
  };
}

function fit(data, prior, includePeak) {
  // F(0) = a + b + c. Give the mean daily maximum one unit of weight,
  // independent of how often the grip was tested. Never count a peak as a
  // timed failure, or use its 3-second timer as a sustainable duration.
  const pts = includePeak ? [...data.points, { T: 0, F: data.peak }] : data.points;
  const amps = fitThreeExpAmps(pts, { prior, lambda: THREE_EXP_LAMBDA_DEFAULT / pts.length });
  return computeBalancedCurveScore(amps);
}

function pairedFit(before, during, prior, includePeak) {
  const a = fit(before, prior, includePeak), b = fit(during, prior, includePeak);
  if (!(a > 0 && b > 0 && Number.isFinite(b / a))) return null;
  return { before_kg: r3(a), during_kg: r3(b), change: b / a - 1 };
}

function compareHand(before, during, curve) {
  const pair = { before: before.counts, during: during.counts, openers: null, with_peaks: null };
  if (!curve) return { ...pair, reason: 'missing_yardstick' };
  if (Math.min(before.counts.opener_days, during.counts.opener_days) < 2)
    return { ...pair, reason: 'insufficient_openers' };
  if (before.basis !== during.basis) return { ...pair, reason: 'different_intervals' };
  pair.openers = pairedFit(before, during, curve.amps, false);
  if (before.peak == null || during.peak == null) return { ...pair, reason: 'missing_paired_warmup_peaks' };
  pair.with_peaks = pairedFit(before, during, curve.amps, true);
  return pair;
}

function summarize(hands, key) {
  const matched = Object.keys(hands).filter(h => hands[h][key]);
  const changes = matched.map(h => Math.log1p(hands[h][key].change));
  return { hands: matched, change: changes.length ? r3(Math.expm1(mean(changes))) : null };
}

export function pilotBlockComparison({ training, reps, yardstick, blocks, grips, asOf }) {
  const warmups = reps.filter(isWarmupPeak);
  const result = { version: 1, exploratory: true, blocks: {} };
  for (const block of blocks) {
    const before = precedingPeriod(block);
    const status = windowStatus(block, asOf);
    const entry = { status, before, during: { start: block.start, end: block.end }, by_grip: {} };
    result.blocks[block.id] = entry;
    if (status !== 'closed') continue;
    const previous = observations(training, warmups, before);
    const current = observations(training, warmups, block);
    for (const grip of grips) {
      const hands = {};
      for (const hand of ['L', 'R']) {
        hands[hand] = compareHand(previous(grip, hand), current(grip, hand), yardstick.curves[grip]?.[hand]);
      }
      entry.by_grip[grip] = { hands, openers: summarize(hands, 'openers'), with_peaks: summarize(hands, 'with_peaks') };
      // Combine unrounded ratios before rounding the individual reports.
      for (const pair of Object.values(hands)) {
        if (pair.openers) pair.openers.change = r3(pair.openers.change);
        if (pair.with_peaks) pair.with_peaks.change = r3(pair.with_peaks.change);
      }
    }
  }
  return result;
}
