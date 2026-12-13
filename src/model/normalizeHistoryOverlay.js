// Curve estimates are stored in kg. Divide each estimate by the weight
// on its own date. The baseline keeps its original reference date even
// when several days of measurements were needed to establish it.
export const scaleAmps = (amps, bw) =>
  Array.isArray(amps) && bw > 0 ? amps.map(value => value / bw) : amps;

export function normalizeHistoryOverlay(historyOverlay, bwForDate) {
  const out = {};
  for (const [grip, overlay] of Object.entries(historyOverlay || {})) {
    const normalizeBranch = branch => {
      if (!branch) return branch;
      return {
        ...branch,
        baselineAmps: scaleAmps(branch.baselineAmps, bwForDate(branch.baselineDate)),
        progressPointsByDate: branch.progressPointsByDate && new Map([...branch.progressPointsByDate].map(([date,points])=>
          [date,points.map(p=>({...p,f:p.f/bwForDate(date)}))])),
        ampsByDate: new Map(
          [...(branch.ampsByDate || new Map()).entries()].map(([date, amps]) => [
            date,
            // A baseline occupies one stop, even if the seed spans several days.
            scaleAmps(amps, bwForDate(date === branch.baselineEndDate ? branch.baselineDate : date)),
          ])
        ),
      };
    };
    out[grip] = {
      ...normalizeBranch(overlay),
      perHand: Object.fromEntries(
        Object.entries(overlay.perHand || {}).map(([hand, branch]) => [
          hand,
          normalizeBranch(branch),
        ])
      ),
    };
  }
  return out;
}
