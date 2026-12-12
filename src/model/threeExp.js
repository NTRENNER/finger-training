// ─────────────────────────────────────────────────────────────
// THREE-EXPONENTIAL FORCE-DURATION MODEL
// ─────────────────────────────────────────────────────────────
// F(T) = a·exp(-T/τ₁) + b·exp(-T/τ₂) + c·exp(-T/τ₃)
//
// IMPORTANT: this is a three-timescale regression model, not a tissue
// measurement. F(T) is a sum of three decaying exponentials with fixed
// time constants chosen so the components separate cleanly across the
// 5–240s prescription range. The amplitudes (a, b, c) are regression
// coefficients fit per (hand, grip). The literature draws metaphors to
// PCr / glycolytic / oxidative tissue pools at these timescales, but
// we don't validate compartment identification — calling the components
// fast / medium / slow is honest about what the math is doing
// (timescale ordering); calling them by tissue names would be an
// overclaim the fit doesn't support.
//
// τ₁, τ₂, τ₃ are the F-D CURVE time constants — fast (≈10s), medium
// (≈30s), slow (480s). fast/medium track the fatigue model's depletion
// taus (PHYS_MODEL_DEFAULT.tauD), but the SLOW constant is DECOUPLED
// (July 2026): the fatigue tauD.slow (180s) models force decay WITHIN a
// single hang, whereas this curve is the ENVELOPE of max sustainable
// avg force vs hold duration, which decays far more slowly. 180s made
// the modeled endurance tail drop ~25% faster than real held forces —
// see THREE_EXP_SLOW_TAU_S below.
//
// Amplitude parameterization (a, b, c ≥ 0 in kg) — Smax = a+b+c falls
// out as the model's prediction at T=0 (i.e. MVC / fresh max).
//
// THIS IS THE ONLY F-D MODEL IN THE APP. The legacy Monod-Scherrer
// (CF + W'/T) model was retired entirely in May 2026 — see the
// validate_taur_vs_taud.js script for the leak-free LOO-CV that
// established three-exp as the empirical winner across every λ tested
// at the time. Three-exp is now used for:
//     - F-D chart primary curve (bold purple solid line)
//     - prescription() value AND potential (anchored + unanchored
//       evaluations of the same per-grip three-exp fit)
//     - coaching.js continuous engine: per-T LOO residual ratios drive
//       the log-T-smoothed adaptBoost in coachingRecommendationContinuous
//       (fitThreeExpAmpsLOO, below)

import { PHYS_MODEL_DEFAULT } from "./fatigue.js";
import { ZONE_REF_T } from "./zones.js";
import { effectiveLoad, freshFitReps } from "./load.js";
import { TAIL_B_PRIOR } from "./enduranceTail.js";

export const THREE_EXP_LAMBDA_DEFAULT = 100;

// F-D CURVE TIME-CONSTANTS (decoupled from the fatigue depletion model,
// July 2026). fast/medium reuse the fatigue model's depletion taus, but
// the SLOW constant is the curve's OWN endurance timescale. The fatigue
// model's tauD.slow (180s) describes force fade during one hang; the F-D
// envelope (max sustainable avg force vs hold duration) decays much more
// slowly. At 180s the modeled tail dropped ~25% faster than real held
// forces — a genuine 189s @ 5.5 kg Micro hold read only ~3.4 kg on the
// curve, so the prescription undershot demonstrated capacity. Fit against
// real per-grip endurance holds the envelope slow constant lands near
// 540s; 480 is chosen slightly conservative to avoid OVER-predicting
// endurance for lower-endurance climbers (long-zone fit ~0.98 of held
// force at 480 vs 0.75 at 180, with short/mid unchanged). Tune here.
export const THREE_EXP_SLOW_TAU_S = 480;
// Bump when the curve fit's behavior changes (time constants, priors,
// shrinkage). Stored with every session decision (docs/model-roadmap.md).
// 2 (2026-12-10): typed-in and planned loads are fit like measured ones.
// 3 (2026-12-11): a grip whose holds span less than 2x took
//    the population curve shape instead of a free fit (buildThreeExpPriors).
// 4 (2026-12-11): every grip prior is a fit shrunk slightly toward the
//    population shape (GRIP_PRIOR_SHAPE_LAMBDA), replacing the span cutoff.
export const CURVE_MODEL_VERSION = 4;
export const THREE_EXP_TAUS = [
  PHYS_MODEL_DEFAULT.tauD.fast,    // 10s
  PHYS_MODEL_DEFAULT.tauD.medium,  // 30s
  THREE_EXP_SLOW_TAU_S,            // 480s (curve envelope; NOT the 180s fatigue tau)
];

// Solve a 3x3 linear system A x = b via Cramer's rule. Internal helper.
function _solve3(A, b) {
  const det = (
    A[0][0]*(A[1][1]*A[2][2] - A[1][2]*A[2][1])
  - A[0][1]*(A[1][0]*A[2][2] - A[1][2]*A[2][0])
  + A[0][2]*(A[1][0]*A[2][1] - A[1][1]*A[2][0])
  );
  if (Math.abs(det) < 1e-12) return null;
  const replaceCol = (col) => A.map((row, ri) => row.map((v, ci) => ci === col ? b[ri] : v));
  const det3 = (m) => (
      m[0][0]*(m[1][1]*m[2][2] - m[1][2]*m[2][1])
    - m[0][1]*(m[1][0]*m[2][2] - m[1][2]*m[2][0])
    + m[0][2]*(m[1][0]*m[2][1] - m[1][1]*m[2][0])
  );
  return [det3(replaceCol(0))/det, det3(replaceCol(1))/det, det3(replaceCol(2))/det];
}

function _solve2(A, b) {
  const det = A[0][0]*A[1][1] - A[0][1]*A[1][0];
  if (Math.abs(det) < 1e-12) return null;
  return [(b[0]*A[1][1] - b[1]*A[0][1]) / det,
          (A[0][0]*b[1] - A[1][0]*b[0]) / det];
}

// Fit three-component amplitudes (a, b, c) to failure observations
// with non-negativity constraints and a Gaussian shrinkage prior.
//
//   minimize over (a,b,c) ≥ 0 of:
//     Σᵢ wᵢ · (a·exp(-Tᵢ/τ₁) + b·exp(-Tᵢ/τ₂) + c·exp(-Tᵢ/τ₃) − Fᵢ)²
//     + λ · ((a − a₀)² + (b − b₀)² + (c − c₀)²)
//
// pts:    [{T: duration_s, F: avg_force_kg, w?: weight}]   w defaults to 1
// taus:   [τ₁, τ₂, τ₃] in seconds (defaults to THREE_EXP_TAUS — the F-D
//         curve envelope taus; the slow constant is decoupled from the
//         fatigue depletion basis, see header).
// prior:  [a₀, b₀, c₀] target amplitudes for shrinkage
// lambda: shrinkage strength (0 = no shrinkage; large = ignore data)
//
// Returns [a, b, c] all ≥ 0. Falls back to prior if no points.
export function fitThreeExpAmps(pts, opts = {}) {
  const taus  = opts.taus  || THREE_EXP_TAUS;
  const prior = opts.prior || [0, 0, 0];
  const lambda = opts.lambda == null ? 0 : opts.lambda;
  if (!pts || pts.length === 0) return prior.slice();
  const X = pts.map(p => taus.map(t => Math.exp(-p.T / t)));
  const y = pts.map(p => p.F);
  const w = pts.map(p => p.w == null ? 1 : p.w);
  const XtX = [[0,0,0],[0,0,0],[0,0,0]];
  const Xty = [0, 0, 0];
  for (let i = 0; i < pts.length; i++) {
    if (!(w[i] > 0)) continue;
    for (let j = 0; j < 3; j++) {
      Xty[j] += w[i] * X[i][j] * y[i];
      for (let k = 0; k < 3; k++) XtX[j][k] += w[i] * X[i][j] * X[i][k];
    }
  }
  const A = XtX.map((row, j) => row.map((v, k) => v + (j === k ? lambda : 0)));
  const rhs = Xty.map((v, j) => v + lambda * prior[j]);
  const candidates = [];
  const sol3 = _solve3(A, rhs);
  if (sol3 && sol3.every(v => v >= -1e-9)) candidates.push(sol3.map(v => Math.max(0, v)));
  for (let zero = 0; zero < 3; zero++) {
    const free = [0,1,2].filter(i => i !== zero);
    const A2 = [[A[free[0]][free[0]], A[free[0]][free[1]]],
                [A[free[1]][free[0]], A[free[1]][free[1]]]];
    const sol2 = _solve2(A2, [rhs[free[0]], rhs[free[1]]]);
    if (sol2 && sol2.every(v => v >= -1e-9)) {
      const sol = [0, 0, 0];
      sol[free[0]] = Math.max(0, sol2[0]);
      sol[free[1]] = Math.max(0, sol2[1]);
      candidates.push(sol);
    }
  }
  for (let nz = 0; nz < 3; nz++) {
    if (A[nz][nz] < 1e-12) continue;
    const v = rhs[nz] / A[nz][nz];
    if (v >= -1e-9) {
      const sol = [0, 0, 0];
      sol[nz] = Math.max(0, v);
      candidates.push(sol);
    }
  }
  candidates.push([0, 0, 0]);
  const objective = (beta) => {
    let r = 0;
    for (let i = 0; i < pts.length; i++) {
      if (!(w[i] > 0)) continue;
      const pred = X[i][0]*beta[0] + X[i][1]*beta[1] + X[i][2]*beta[2];
      r += w[i] * (pred - y[i]) ** 2;
    }
    for (let j = 0; j < 3; j++) r += lambda * (beta[j] - prior[j]) ** 2;
    return r;
  };
  let best = candidates[0];
  let bestObj = objective(best);
  for (let c = 1; c < candidates.length; c++) {
    const o = objective(candidates[c]);
    if (o < bestObj) { best = candidates[c]; bestObj = o; }
  }
  return best;
}

// (fitThreeExpAmpsWithSuccessFloor retired May 2026. Successes were
// lower-bound constraints when the data model distinguished success
// vs. failure; under train-to-failure every rep is a (T, F) point so
// the success-floor iteration was a no-op. The plain fitThreeExpAmps
// is the only fit path now — see prescription.js + AnalysisView.)

// ─────────────────────────────────────────────────────────────
// LEAVE-ONE-OUT RESIDUAL RATIOS  (closed form, June 2026)
// ─────────────────────────────────────────────────────────────
// The coaching engine reads "where do you fall below your curve" from
// per-rep residual ratios F_actual / F_curve. Computed in-sample, that
// signal is biased toward 1: the curve is fit to those same points, so
// it chases them and real limiters look milder than they are. The fix
// was previously a CONFIDENCE GATE that suppressed the signal in thin
// data — but suppression isn't de-biasing, it just mutes everything.
//
// Because the fit is RIDGE-LINEAR in the fixed-tau exponential basis,
// the honest leave-one-out residual is available in closed form, with
// no refitting. For a linear smoother ŷ = S·y (here the weighted ridge
// hat matrix S = Xₐ(XₐᵀWXₐ + λI)⁻¹XₐᵀW over the ACTIVE columns — the
// components that come back non-zero from the NNLS fit), the standard
// identity gives the leave-one-out prediction:
//     ŷ_loo,i = y_i − (y_i − ŷ_i) / (1 − h_ii),   h_ii = S_ii
// so the de-biased ratio is r_loo,i = y_i / ŷ_loo,i. This is the same
// algebra GCV uses; it's exact for the linear (active-set-fixed) fit
// and a tight approximation when leaving a point out doesn't flip the
// active set (the common case — a single short rep rarely zeros a
// component the rest of the data supports).
//
// We approximate true leave-one-OUT with leave-one-out only over the
// active linear system. The NNLS active set is held fixed at the full
// fit's; (1 − h_ii) is floored away from 0 so a high-leverage lone
// point can't produce an infinite ratio. Where the active set is empty
// (degenerate fit) every ratio is 1.0 (neutral).
//
// Returns { amps, ratios } where ratios[i] aligns with pts[i]:
//   ratios[i] = F_actual,i / F_curve_loo,i   ( <1 → below curve, room )
// taus default to THREE_EXP_TAUS (see header).
export function fitThreeExpAmpsLOO(pts, opts = {}) {
  const amps = fitThreeExpAmps(pts, opts);
  const n = pts ? pts.length : 0;
  if (n === 0) return { amps, ratios: [] };

  const taus = opts.taus || THREE_EXP_TAUS;
  const lambda = opts.lambda == null ? 0 : opts.lambda;

  // Active columns = components the NNLS fit kept above ~0.
  const active = [0, 1, 2].filter(j => amps[j] > 1e-9);
  const X = pts.map(p => taus.map(t => Math.exp(-p.T / t)));
  const y = pts.map(p => p.F);
  const w = pts.map(p => (p.w == null ? 1 : p.w));

  // Degenerate fit → neutral ratios.
  if (active.length === 0) return { amps, ratios: pts.map(() => 1.0) };

  // Active-column design Xa and the ridge normal matrix M = XaᵀWXa + λI.
  const k = active.length;
  const M = Array.from({ length: k }, () => new Array(k).fill(0));
  for (let i = 0; i < n; i++) {
    if (!(w[i] > 0)) continue;
    for (let a = 0; a < k; a++) {
      const xa = X[i][active[a]];
      for (let b = 0; b < k; b++) M[a][b] += w[i] * xa * X[i][active[b]];
    }
  }
  for (let a = 0; a < k; a++) M[a][a] += lambda;

  const Minv = _invSym(M);
  if (!Minv) return { amps, ratios: pts.map(() => 1.0) };

  // h_ii = w_i · xaᵢᵀ M⁻¹ xaᵢ  (diagonal of the weighted ridge smoother).
  const ratios = pts.map((p, i) => {
    const xa = active.map(j => X[i][j]);
    let h = 0;
    for (let a = 0; a < k; a++) {
      let mv = 0;
      for (let b = 0; b < k; b++) mv += Minv[a][b] * xa[b];
      h += xa[a] * mv;
    }
    h *= w[i];
    const yhat = active.reduce((s, j) => s + amps[j] * X[i][j], 0);
    const denom = Math.max(1 - h, 0.1);   // floor leverage so no blow-ups
    const yhatLoo = y[i] - (y[i] - yhat) / denom;
    return yhatLoo > 0 ? y[i] / yhatLoo : 1.0;
  });
  return { amps, ratios };
}

// Invert a small symmetric positive-definite matrix (k ≤ 3) via
// Gauss-Jordan. Returns null if singular. Internal helper for the
// LOO hat-matrix diagonal.
function _invSym(M) {
  const k = M.length;
  const A = M.map((row, i) => [...row, ...Array.from({ length: k }, (_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < k; col++) {
    let piv = col;
    for (let r = col + 1; r < k; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    if (Math.abs(A[piv][col]) < 1e-12) return null;
    [A[col], A[piv]] = [A[piv], A[col]];
    const d = A[col][col];
    for (let j = 0; j < 2 * k; j++) A[col][j] /= d;
    for (let r = 0; r < k; r++) {
      if (r === col) continue;
      const f = A[r][col];
      for (let j = 0; j < 2 * k; j++) A[r][j] -= f * A[col][j];
    }
  }
  return A.map(row => row.slice(k));
}

// Predict force at duration T given fitted amplitudes [a, b, c].
// Uses THREE_EXP_TAUS by default — see header (curve envelope taus,
// decoupled from the fatigue depletion basis at the slow constant).
export function predForceThreeExp(amps, T, taus = null) {
  const tau = taus || THREE_EXP_TAUS;
  return amps[0]*Math.exp(-T/tau[0]) + amps[1]*Math.exp(-T/tau[1]) + amps[2]*Math.exp(-T/tau[2]);
}

// BALANCED CURVE SCORE — a single "whole-curve capacity" scalar.
//
// Replaces the old computeAUCThreeExp (force-time integral) as the
// headline capacity number for the Journey / Curve-Improvement tracker.
// Why the change (May 2026): the time-integral ∫a·τ·(…) scales with τ,
// so the slow component (τ=180) contributed ~95–97% of the total on
// real fits — the "total capacity" number was effectively a pure
// endurance metric, and a genuine max-strength gain barely moved it.
//
// The balanced score is the GEOMETRIC MEAN of predicted force at the
// six zone reference times (ZONE_REF_T: 5/30/70/115/160/220 s). The
// geometric mean is the right aggregator because the % change of a
// geometric mean equals the AVERAGE of the per-zone % changes:
//   d·log(GM) = (1/n)·Σ d·log(F_zone) = (1/n)·Σ (ΔF/F)_zone
// so an equal % improvement in ANY zone moves the score equally —
// "reward improvement across the whole curve, not just the slow tail."
// (An arithmetic mean of forces would instead be dominated by the
// high-force short-duration zones — the opposite bias.) Units = kg.
export function computeBalancedCurveScore(amps, taus = null) {
  if (!Array.isArray(amps) || amps.length !== 3) return 0;
  const refTs = Object.values(ZONE_REF_T);
  let logSum = 0;
  let n = 0;
  for (const t of refTs) {
    const f = predForceThreeExp(amps, t, taus);
    if (isFinite(f) && f > 0) { logSum += Math.log(f); n++; }
  }
  if (n === 0) return 0;
  return Math.exp(logSum / n);
}

// Long-duration evaluation point for the Endurance Ceiling diagnostic
// (curve force here ÷ measured peak force). 240s sits past the last
// zone refT — deep in slow-component territory — without extrapolating
// beyond what training data plausibly supports.
export const ENDURANCE_CEILING_T = 240;

// Build per-grip three-exp prior by pooling all that grip's data
// across hands. Used as the shrinkage target for per-(hand, grip) fits.
// Returns Map<grip, [a, b, c]>. Pooling within-grip avoids the cross-
// muscle (FDP vs FDS) amplitude contamination that broke the global
// pooled prior in offline validation.
//
// Train-to-failure model (May 2026): every rep with valid
// actual_time_s is a (T, F) failure data point. The legacy r.failed
// filter is gone — every rep contributes uniformly. Load comes from
// effectiveLoad (Tindeq ?? manual ?? prescribed ?? legacy) so manual /
// non-Tindeq reps aren't silently dropped from the prior.
// `opts.upTo` (an ISO date string) builds a LEAK-FREE prior: only reps
// on or before that date are pooled. This matters for BASELINE fits —
// the baseline curve must be anchored toward the data that existed when
// the baseline window closed, NOT the whole (future-inclusive) history.
// A whole-history prior pools your recent, stronger reps; the small,
// heavily-shrunk baseline window then gets dragged UP toward your
// current strength, erasing real improvement. Current/"now" fits pass
// no cutoff (they legitimately see everything).
// ── Population curve shape for the grip prior (2026-12-11) ──
// The grip prior used to be a free three-component fit (lambda 0). When the
// holds don't pin all three components down, many curves fit them equally
// well and a tie-break picked one. Holds near one duration were the first case
// found: 160.0 vs 160.1 s moved the 70 s load ~180 kg ↔ 11 kg (audit
// 2026-12-11). Two clusters of holds have the same problem at any spacing:
// 150 and 300 s at a steep drop gave a 30 s load of 187 kg from 10 kg holds.
// A first fix (curve v3) used the population shape below a 2x hold range and
// the free fit above it, which left a cliff at 2x (14 kg ↔ 187 kg for 299.9 vs
// 300 s) and the blow-ups above it.
//
// Now every grip prior is fit with a small ridge toward the population shape,
// F ∝ T^-TAIL_B_PRIOR (the endurance-tail power law, enduranceTail.js), scaled
// to the grip's holds by least squares. Any positive ridge makes the best fit
// unique, so the prior moves smoothly with the data: no tie-breaks, no cliff.
// The holds still decide every component they determine; the shape only fills
// in what they can't. Loss and penalty are both in kg², so the strength is the
// same for every grip, and it fades relative to the data as holds accumulate.
// Pooled backtest (6 accounts, earlier days only, 423 openers): accuracy at
// the held duration unchanged (median error 9-10%), priors more than 2x off
// the population shape at 20 s 2 → 0. Owner pilot replay (Nov 1 - Dec 10):
// 2 of 1,356 hand loads moved, both Nov 5-6 (Micro max strength, -0.5%).
// 0.005 gave the same replay; 0.02 moved two more loads.
export const GRIP_PRIOR_SHAPE_LAMBDA = 0.01;
// Three-exp amplitudes for T^-TAIL_B_PRIOR over 10–300 s (within ~4%; 14% low
// at 5 s, the conservative side for a max hang). Unit scale at T = 1 s.
export const POPULATION_SHAPE_AMPS = (() => {
  const Ts = Array.from({ length: 40 }, (_, i) => 10 * Math.pow(30, i / 39));
  return fitThreeExpAmps(Ts.map(T => ({ T, F: Math.pow(T, -TAIL_B_PRIOR) })), { lambda: 0 });
})();

function populationShapePrior(pts) {
  let num = 0, den = 0;
  for (const p of pts) {
    const g = predForceThreeExp(POPULATION_SHAPE_AMPS, p.T);
    num += p.F * g;
    den += g * g;
  }
  return den > 0 ? POPULATION_SHAPE_AMPS.map(a => a * num / den) : [0, 0, 0];
}

export function buildThreeExpPriors(history, { upTo = null } = {}) {
  const byGrip = {};
  // Fresh + de-duped, so the prior matches the baseline/estimate/overlay
  // fits — otherwise a contaminated all-reps prior drags the small,
  // heavily-shrunk baseline window down and inflates improvement %.
  for (const r of freshFitReps(upTo ? history.filter(r => r.date && r.date <= upTo) : history)) {
    if (!r.grip) continue;
    if (upTo && r.date && r.date > upTo) continue;   // leak-free cutoff
    const F = effectiveLoad(r);
    if (!(F > 0)) continue;
    if (!(r.actual_time_s > 0)) continue;
    if (!byGrip[r.grip]) byGrip[r.grip] = [];
    byGrip[r.grip].push({ T: r.actual_time_s, F });
  }
  const out = new Map();
  for (const [grip, pts] of Object.entries(byGrip)) {
    if (pts.length < 2) continue;
    out.set(grip, fitThreeExpAmps(pts, { prior: populationShapePrior(pts), lambda: GRIP_PRIOR_SHAPE_LAMBDA }));
  }
  return out;
}
