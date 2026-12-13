// Engineering tolerances, not a physiological diagnosis. Device timestamps
// drive every window so batched Bluetooth notifications behave identically.
export const TARGET_FAILURE_POLICY = Object.freeze({
  // v13 (2026-12-13): preserve a null detector start on save. A crossing
  // starts averaging but cannot replace sustained acquisition. All timing
  // and force thresholds, including v12's sustained fraction, are unchanged.
  version: 13, below_target_fraction: 0.93, confirmation_ms: 4000, sustained_fraction: 0.75,
  smoothing_ms: 300, recovery_ms: 750, acquisition_ms: 300,
  maximum_recovered_unload_ms: 300,
  // Release = force dropped below release_fraction of target (so 10% means
  // a 90%+ drop from target). release_floor_kg keeps the threshold sane for
  // tiny targets where 10% would fall below the handle's own weight — the
  // user may be holding the device rather than fully letting go.
  release_confirmation_ms: 1000, release_fraction: 0.10, release_floor_kg: 0.5,
  start_release_hysteresis_kg: 0.5,
  release_unloaded_fraction: 0.20, release_recent_high_ms: 750,
  release_low_load_fraction: 0.40, release_low_load_ceiling_kg: 2,
  release_minimum_drop_kg: 1,
  minimum_drop_kg: 0.45359237, maximum_drop_fraction: 0.20,
});

export const RELEASE_BACKSTOP_POLICY = Object.freeze({ version: 1, after_confirmation_ms: 15000 });
export const FORCE_LOSS_DETAIL_LIMIT = 16;
function retainEnds(items, item) {
  items.push(item);
  if (items.length > FORCE_LOSS_DETAIL_LIMIT) items.splice(FORCE_LOSS_DETAIL_LIMIT / 2, 1);
}

export function targetFailureBoundary(targetKg) {
  return Math.max(targetKg * (1 - TARGET_FAILURE_POLICY.maximum_drop_fraction),
    Math.min(targetKg * TARGET_FAILURE_POLICY.below_target_fraction,
      targetKg - TARGET_FAILURE_POLICY.minimum_drop_kg));
}

export function repDetectionThresholds(targetKg) {
  const target = Number(targetKg);
  if (!(target > 0) || !Number.isFinite(target)) return { startKg: 4, releaseKg: 3 };
  const releaseKg = Math.max(TARGET_FAILURE_POLICY.release_floor_kg,
    target * TARGET_FAILURE_POLICY.release_fraction);
  const hysteresisKg = Math.min(TARGET_FAILURE_POLICY.start_release_hysteresis_kg, target * 0.1);
  const startKg = Math.max(Math.min(4, target * 0.8), releaseKg + hysteresisKg);
  return { startKg, releaseKg };
}

// Physical release is either conventionally low force or a clearly distinct
// unload: force falls abruptly from a recent working level into the unloaded
// band and stays there for the normal one-second confirmation. Ordinarily that
// band is <=20% of working force. For low-load work it can widen to 40%, but
// never above 2 kg, because the device or attachment can carry a meaningful
// share of a 5–6 kg prescription while resting on the floor.
export function createReleaseDetector(releaseKg) {
  const absoluteThreshold = Number.isFinite(releaseKg) && releaseKg > 0 ? releaseKg : 3;
  let previousTs = null, recent = [], candidate = null, result = null;
  const detect = ({ ts, kg }) => {
    if (result || !Number.isFinite(ts) || !Number.isFinite(kg) || (previousTs != null && ts <= previousTs)) return result;
    previousTs = ts;
    const cutoff = ts - TARGET_FAILURE_POLICY.release_recent_high_ms;
    recent = recent.filter(sample => sample.ts >= cutoff);
    const recentHigh = recent.length ? Math.max(...recent.map(sample => sample.kg)) : null;
    const absolute = kg < absoluteThreshold;
    const distinctCeiling = recentHigh == null ? absoluteThreshold : Math.max(absoluteThreshold,
      recentHigh * TARGET_FAILURE_POLICY.release_unloaded_fraction,
      Math.min(TARGET_FAILURE_POLICY.release_low_load_ceiling_kg,
        recentHigh * TARGET_FAILURE_POLICY.release_low_load_fraction));
    const distinct = recentHigh != null
      && recentHigh - kg >= TARGET_FAILURE_POLICY.release_minimum_drop_kg
      && kg <= distinctCeiling;
    if (!candidate && (absolute || distinct)) {
      candidate = { startTs: ts, method: absolute ? 'low_force' : 'distinct_unload',
        ceilingKg: absolute ? absoluteThreshold : distinctCeiling,
        recentHighKg: recentHigh };
    } else if (candidate && kg > candidate.ceilingKg) {
      candidate = null;
    }
    recent.push({ ts, kg });
    if (candidate && ts - candidate.startTs >= TARGET_FAILURE_POLICY.release_confirmation_ms) {
      result = { released: true, startTs: candidate.startTs, confirmedTs: ts,
        method: candidate.method, residualKg: kg, recentHighKg: candidate.recentHighKg,
        thresholdKg: candidate.ceilingKg };
    }
    return result;
  };
  detect.snapshot = () => ({ pendingStartTs: candidate?.startTs ?? null,
    method: candidate?.method ?? null, thresholdKg: candidate?.ceilingKg ?? absoluteThreshold,
    result });
  return detect;
}

export function createTargetFailureDetector(targetKg) {
  const target = Number(targetKg), boundary = targetFailureBoundary(target);
  let acquisition = null, startTs = null, belowSince = null, recoverySince = null;
  let result = null, previous = null, window = [], runs = [], excursions = [];
  let runCount = 0, excursionCount = 0, belowMs = 0, recoveredMs = 0, episodeBelowMs = 0;
  let continuationPending = false, continuationCount = 0;
  // Summarize smoothed-force runs for auditing recovery decisions. These are
  // not a raw trace and cannot reconstruct a different force threshold.
  const snapshot = (details = true) => {
    const live = { startTs, endTs: result?.endTs ?? null, confirmedTs: result?.confirmedTs ?? null,
      status: result ? 'complete' : belowSince !== null ? 'recovering' : 'holding', boundaryKg: boundary };
    // The provisional cutoff is live-only: credit resumes if this dip recovers.
    if (!details) return { ...live, pendingEndTs: result ? null : belowSince };
    const offset = ts => ts == null || startTs == null ? null : Math.round(ts - startTs);
    return { ...live, version: 2, time_basis: 'acquisition_offset_ms',
      startTs: startTs == null ? null : 0, endTs: offset(live.endTs), confirmedTs: offset(live.confirmedTs),
      continued_adjustment_count: continuationCount,
      run_count: runCount, excursion_count: excursionCount,
      runs_truncated: runCount > runs.length, excursions_truncated: excursionCount > excursions.length,
      below_boundary_ms: belowMs, recovered_excursion_ms: recoveredMs,
      excursions: excursions.map(x => ({ onset_ms: offset(x.onset_ms), recovered_at_ms: offset(x.recovered_at_ms) })),
      runs: runs.map(x => ({ from_ms: offset(x.from_ms), to_ms: offset(x.to_ms), above: x.above })) };
  };
  const detect = ({ ts, kg }) => {
    if (!(target > 0) || !Number.isFinite(target) || !Number.isFinite(ts) || !Number.isFinite(kg)) return null;
    if (previous && ts <= previous.ts) return result;
    if (result) return result;
    if (previous) window.push({ from: previous.ts, to: ts, kg: previous.kg });
    previous = { ts, kg };
    const cutoff = ts - TARGET_FAILURE_POLICY.smoothing_ms;
    window = window.filter(x => x.to > cutoff);
    let area = 0, duration = 0;
    for (const x of window) {
      const dt = x.to - Math.max(x.from, cutoff);
      area += dt * x.kg; duration += dt;
    }
    const smooth = duration ? area / duration : kg;
    if (startTs === null) {
      if (kg >= boundary) {
        if (acquisition === null) acquisition = ts;
        if (ts - acquisition >= TARGET_FAILURE_POLICY.acquisition_ms) startTs = acquisition;
      } else acquisition = null;
      if (startTs === null) return null;
    }
    const above = smooth >= boundary;
    const last = runs.at(-1);
    if (last) {
      if (!last.above) {
        belowMs += ts - last.to_ms;
        if (belowSince !== null) episodeBelowMs += ts - last.to_ms;
      }
      last.to_ms = ts;
    }
    if (!last || last.above !== above) {
      runCount++;
      retainEnds(runs, { from_ms: last ? ts : startTs, to_ms: ts, above });
    }
    // Continue means the athlete identified this force loss as a body or
    // equipment adjustment, not the end of the effort. Keep the original
    // pull clock and trace, but do not re-arm failure detection until force
    // has returned to the working band long enough to be unambiguous.
    if (continuationPending) {
      belowSince = null;
      if (above) {
        if (recoverySince === null) recoverySince = ts;
        if (ts - recoverySince >= TARGET_FAILURE_POLICY.recovery_ms) {
          continuationPending = false;
          recoverySince = null;
        }
      } else recoverySince = null;
      return null;
    }
    if (!above) {
      recoverySince = null;
      if (belowSince === null) { belowSince = ts; episodeBelowMs = 0; }
    } else if (belowSince !== null) {
      if (recoverySince === null) recoverySince = ts;
      if (ts - recoverySince >= TARGET_FAILURE_POLICY.recovery_ms) {
        excursionCount++;
        recoveredMs += ts - belowSince;
        retainEnds(excursions, { onset_ms: belowSince, recovered_at_ms: ts });
        belowSince = null; recoverySince = null; episodeBelowMs = 0;
      }
    }
    // A sustained return clears the drop; a lone good sample never does.
    // At the deadline an incomplete recovery still counts as unrecovered,
    // but only force held mostly below the boundary is a failure: settling
    // on the handle dips repeatedly with brief returns above it (Prime,
    // 2026-11-04: 65% below over the window while still holding).
    const episodeMs = belowSince === null ? 0 : ts - belowSince;
    if (belowSince !== null && episodeMs >= TARGET_FAILURE_POLICY.confirmation_ms
        && episodeBelowMs >= TARGET_FAILURE_POLICY.sustained_fraction * episodeMs) {
      result = { endTs: belowSince, startTs, confirmedTs: ts, targetAcquired: true, reason: 'sustained_force_loss' };
    }
    return result;
  };
  detect.continueRep = () => {
    if (startTs === null) return false;
    result = null;
    belowSince = null;
    recoverySince = null;
    episodeBelowMs = 0;
    continuationPending = true;
    continuationCount++;
    return true;
  };
  detect.snapshot = snapshot;
  detect.finish = releaseTs => ({ ...(result || {}), startTs,
    endTs: Math.min(result?.endTs ?? belowSince ?? releaseTs, releaseTs),
    targetAcquired: startTs !== null,
    reason: result || (belowSince !== null && belowSince < releaseTs) ? 'sustained_force_loss' : 'release' });
  return detect;
}
