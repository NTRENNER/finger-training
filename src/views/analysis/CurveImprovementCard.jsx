import { CHART } from '../../ui/chartStyles.js';
// ─────────────────────────────────────────────────────────────
// CurveImprovementCard — per-grip Δ% + force-curve overlay + slider
// ─────────────────────────────────────────────────────────────
// One card, one block per grip. Each grip block shows:
//   • header: grip name + "since <baselineDate>"
//   • total Δ% + six zone tiles pairing modeled and measured progress
//   • the baseline (dashed) vs Now (solid) force curve
//   • a "Now" slider over that grip's post-baseline session dates
//   • measured-history drill-downs for domain openings and Peak Force
//
// The slider drives BOTH the curve AND the tiles: scrubbing recomputes
// every zone Δ% and the total for the selected date, so there's a single
// set of numbers (no separate per-T delta strip) and you can walk the
// progression forward in time. Both grips are always shown — no pills,
// no pooled/per-hand toggle. The fit is the pooled (L+R) per-grip three-
// exp, the same one the headline % uses, so the curve and tiles agree.
// The page-level grip scope can narrow this to one block.
//
// (Merged May 2026: absorbed the standalone "Force Curves — vs baseline"
// card. Curve sampling, the fixed y-axis, and the slider all live here
// now; useHistoryOverlay still supplies the per-grip baseline + the
// cumulative ampsByDate map this reads.)
//
// Modes preserved:
//   • perGripMode (no filter, ≥2 grips) — a block per grip with overlay.
//   • selGrip — that grip's block (or an early-days placeholder).
//   • handView L/R — a block per grip off that hand's overlay branch
//     (curve + slider, Aug 2026); static tiles when the hand has an
//     improvement but no overlay yet.
//   • pooled fallback — static total + tiles (no overlay/slider).

import { HistorySlider } from '../../ui/HistorySlider.jsx';
import React, { useMemo, useState } from "react";
import {
  ResponsiveContainer, LineChart, Line, ReferenceDot,
  XAxis, YAxis, Tooltip, CartesianGrid,
} from "recharts";
import { C } from "../../ui/theme.js";
import { Card } from "../../ui/components.jsx";
import { GRIP_COLORS } from "../../ui/grip-colors.js";
import { bwOnDate, fmt1, fmtDay, fmtW, toDisp } from "../../ui/format.js";
import { ZONE6, ZONE_REF_T } from "../../model/zones.js";
import {
  buildGripImprovement,
  improvementForAmps,
  SUPPORT_MIN_HOLD_FRAC,
  perZoneBaselineAmps,
  gripBaselineProgress,
  GRIP_BASELINE_REP_THRESHOLD,
  GRIP_BASELINE_DURATION_THRESHOLD,
} from "../../model/baselines.js";
import { normalizeHistoryOverlay, scaleAmps } from "../../model/normalizeHistoryOverlay.js";
import { predForceThreeExp } from "../../model/threeExp.js";
import {
  forceComparison, comparisonReps, progressForce, curveEvidence, curveEvidenceDots,
} from "../../model/curveComparison.js";
import { ComparisonModeSelector, WeightTile, HoldTimeView, WeightHistoryView } from "./CurveComparisonViews.jsx";
import { curveFitReps, effectiveLoad, freshFitReps } from "../../model/load.js";
import { buildMeasuredDomainProgress } from "../../model/measuredDomainProgress.js";
import { ZoneSessionHistoryModal } from "./ZoneSessionHistoryModal.jsx";
import { PeakForceHistoryModal } from "./PeakForceHistoryModal.jsx";
import "./CurveImprovementCard.css";

function latestDateForKey(history, key) {
  if (!key) return null;
  const [grip, hand] = key.split("|");
  let latest = null;
  for (const rep of freshFitReps(history)) {
    if (rep?.grip !== grip || (hand && rep?.hand !== hand) || !rep?.date) continue;
    if (!(effectiveLoad(rep) > 0) || !(rep.actual_time_s > 0)) continue;
    if (latest == null || rep.date > latest) latest = rep.date;
  }
  return latest;
}

function normalizeBaselineMap(baselines, bwForDate) {
  return Object.fromEntries(Object.entries(baselines || {}).map(([key, baseline]) => [
    key,
    {
      ...baseline,
      amps: scaleAmps(baseline?.amps, bwForDate(baseline?.date)),
    },
  ]));
}

function normalizeEstimateMap(estimates, history, bwForDate) {
  return Object.fromEntries(Object.entries(estimates || {}).map(([key, amps]) => [
    key,
    scaleAmps(amps, bwForDate(latestDateForKey(history, key))),
  ]));
}

function BaselineProgressRow({ grip, history, hand = null, divider = false }) {
  const progress = gripBaselineProgress(history, grip, hand);
  return (
    <div style={{
      paddingTop: divider ? 12 : 0,
      marginTop: divider ? 12 : 0,
      borderTop: divider ? `1px solid ${C.border}` : "none",
      fontSize: 11,
      color: C.muted,
      lineHeight: 1.5,
    }}>
      <b style={{ color: GRIP_COLORS[grip] || C.text }}>{grip}</b>
      <span>{" — building baseline · "}</span>
      <span style={{
        color: progress.qualifyingReps >= GRIP_BASELINE_REP_THRESHOLD ? C.green : C.text,
      }}>
        {Math.min(progress.qualifyingReps, GRIP_BASELINE_REP_THRESHOLD)}
        {" of "}
        {GRIP_BASELINE_REP_THRESHOLD}
        {" fresh reps"}
      </span>
      <span>{" · "}</span>
      <span style={{
        color: progress.distinctDurations >= GRIP_BASELINE_DURATION_THRESHOLD ? C.green : C.text,
      }}>
        {Math.min(progress.distinctDurations, GRIP_BASELINE_DURATION_THRESHOLD)}
        {" of "}
        {GRIP_BASELINE_DURATION_THRESHOLD}
        {" target durations"}
      </span>
    </div>
  );
}

// One-line explainer under the header.
function BasisNote({ normalizeOn, unit }) {
  return (
    <div style={{ fontSize: 13, color: C.muted, marginBottom: 12, lineHeight: 1.5 }}>
      {normalizeOn
        ? `Curve estimates use bodyweight at baseline start and on the selected date. Matched pulls and peaks show recorded force in ${unit}.`
        : "Estimates use recorded force and duration. Compare the same grip, hand and setup."}
      {" "}Select a zone to explore its sessions.
    </div>
  );
}

function estimatedForceText(force, unit, normalizeOn) {
  return normalizeOn ? `${force.toFixed(2)} × BW` : `${fmtW(force, unit)} ${unit}`;
}

function measuredResultText(result, unit, peak = false) {
  if (!result) return "—";
  const force = `${fmtW(result.forceKg, unit)} ${unit}`;
  if (peak) return force;
  const duration = Number.isInteger(result.durationS) ? result.durationS : fmt1(result.durationS);
  return `${force} · ${duration}s`;
}

const shortDate = ymd => new Date(`${ymd}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function measuredComparisonLabel(comparison, unit) {
  if (comparison?.type === "fixed_force") {
    return `Matched force · ~${fmtW(comparison.anchorForceKg, unit)} ${unit}`;
  }
  if (comparison?.type === "fixed_duration") {
    const duration = Number.isInteger(comparison.anchorDurationS)
      ? comparison.anchorDurationS
      : fmt1(comparison.anchorDurationS);
    return `Matched duration · ~${duration}s`;
  }
  return "Opening rep · measured";
}

function measuredItemForZone(progress, zoneKey) {
  if (!progress) return null;
  if (zoneKey === "max_strength") return progress.peak;
  return progress.domains.find(item => item.key === zoneKey) ?? null;
}

function staticOverlay(baseline, amps, history, grip, hand = null) {
  const reps = freshFitReps(history).filter(rep => rep.grip === grip && (!hand || rep.hand === hand));
  const date = latestDateForKey(history, hand ? `${grip}|${hand}` : grip) || baseline?.date;
  return {
    baselineAmps: baseline?.amps,
    baselineDate: baseline?.date,
    baselineEndDate: baseline?.baselineEndDate,
    baselineMaxHoldS: baseline?.maxHoldS,
    dates: date ? [date] : [],
    ampsByDate: new Map([[date, amps]]),
    maxHoldByDate: new Map([[date, Math.max(baseline?.maxHoldS || 0, ...reps.map(r => Number(r.actual_time_s)))]]),
  };
}

function StaticGripTiles({
  grip, imp, divider, onZoneSelect, onPeakSelect, selectedZoneKey,
  overlay, mode, unit, reps, history, handView, normalizeOn,
}) {
  return <GripBlock grip={grip} overlay={overlay} staticImprovement={imp}
    divider={divider} onZoneSelect={onZoneSelect} selectedZoneKey={selectedZoneKey}
    onPeakSelect={onPeakSelect} mode={mode} unit={unit} reps={reps}
    history={history} handView={handView} normalizeOn={normalizeOn} />;
}

// Total Δ% + the six zone tiles. Shared by every render path.
function ImprovementRow({
  label,
  imp,
  onZoneSelect = null,
  onMeasuredSelect = null,
  onPeakSelect = null,
  selectedZoneKey = null,
  mode = "percent", comparisons = {}, unit = "lbs", baselineDate = null, evidenceDates = null,
  measuredProgress = null, normalizeOn = false,
}) {
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 8 }}>
        {label && (
          <div style={{ fontSize: 12, fontWeight: 700, color: C.text }}>{label}</div>
        )}
        {mode === "percent" && <div style={{ display: "flex", alignItems: "baseline", gap: 6, marginLeft: "auto" }}>
          <div style={{ fontSize: 26, fontWeight: 900, color: (imp.total ?? 0) >= 0 ? C.green : C.red, lineHeight: 1 }}>
            {imp.total == null ? "—" : `${imp.total >= 0 ? "+" : ""}${imp.total}%`}
          </div>
          <div style={{ fontSize: 11, color: C.muted }}>Cumulative change</div>
        </div>}
      </div>
      <div className="curve-improvement-zone-grid">
        {ZONE6.map(z => {
          const val = imp[z.key];
          // val === null → this zone's reference duration is past what the
          // baseline actually measured (extrapolated), so there's no honest
          // starting point to compare against. Show it as "new", muted, and
          // it's already excluded from the total.
          const unbaselined = mode === "weight" ? !comparisons[z.key] : val == null;
          const selected = selectedZoneKey === z.key;
          const zoneDate = comparisons[z.key]?.baselineDate;
          const measured = measuredItemForZone(measuredProgress, z.key);
          const peak = z.key === "max_strength";
          const modelContent = (
            <>
              <div style={{ fontSize: 12, color: C.muted, marginBottom: 3 }}>
                {peak ? "Max · modeled 5s" : z.short}
              </div>
              {mode === "weight" ? <WeightTile comparison={comparisons[z.key]} unit={unit} baselineDate={baselineDate} color={z.color} /> : unbaselined ? (
                <div style={{ fontSize: 12, fontWeight: 700, color: C.muted }}>new</div>
              ) : (
                <div style={{ fontSize: 16, fontWeight: 800, color: val >= 0 ? z.color : C.red }}>
                  {val >= 0 ? "+" : ""}{val}%
                </div>
              )}
              {mode === "percent" && zoneDate && zoneDate !== baselineDate &&
                <div style={{ fontSize: 11, color: C.muted, marginTop: 3 }}>
                  vs {fmtDay(zoneDate)} · excluded from total
                </div>}
              {evidenceDates?.[z.key] && <div style={{fontSize:11,color:C.muted,marginTop:3}}>Evidence through {evidenceDates[z.key]}</div>}
            </>
          );
          const title = unbaselined
            ? "No baseline data — this zone wasn't trained when your baseline was set"
            : mode === "weight" ? `${z.label} weight progress` : `${z.label} session history`;
          const model = onZoneSelect ? (
            <button type="button" onClick={() => onZoneSelect(z.key)}
              className={`curve-improvement-model${unbaselined ? " is-unbaselined" : ""}`}
              aria-label={mode === "weight" ? `${z.label} weight progress` : `${z.label} session history`}
              aria-pressed={selected} title={title}>
              {modelContent}
            </button>
          ) : (
            <div className={`curve-improvement-model${unbaselined ? " is-unbaselined" : ""}`} title={title}>
              {modelContent}
            </div>
          );
          const hasPeak = peak && measured?.first && measured?.best;
          // Only worth a line when the latest test wasn't itself the best.
          const latestPeak = hasPeak && measured.latest && measured.latest.date !== measured.best.date
            ? measured.latest : null;
          const comparison = !peak ? measured?.comparison : null;
          const estimatedFallback = !peak && measured?.sessions > 0 && !comparison
            ? comparisons[z.key]
            : null;
          const measuredAction = hasPeak
            ? onPeakSelect
            : measured?.sessions > 0 ? onMeasuredSelect : null;
          const measuredContent = hasPeak ? (
            <>
              <span className="curve-improvement-measured-label">Peak force · instantaneous</span>
              <span className="curve-improvement-measured-values">
                <span>First {measuredResultText(measured.first, unit, true)}</span>
                <span className="curve-improvement-measured-arrow" aria-hidden="true">→</span>
                <span>Best {measuredResultText(measured.best, unit, true)}</span>
              </span>
              {latestPeak && <span className="curve-improvement-measured-latest">
                Latest {measuredResultText(latestPeak, unit, true)} · {shortDate(latestPeak.date)}
              </span>}
            </>
          ) : comparison ? (
            <>
              <span className="curve-improvement-measured-label">
                {measuredComparisonLabel(comparison, unit)}
              </span>
              <span className="curve-improvement-measured-values">
                <span>Earlier {measuredResultText(comparison.earlier, unit)}</span>
                <span className="curve-improvement-measured-arrow" aria-hidden="true">→</span>
                <span>Latest match {measuredResultText(comparison.latest, unit)}</span>
              </span>
            </>
          ) : estimatedFallback ? (
            <>
              <span className="curve-improvement-measured-label">
                Estimated · fixed {estimatedFallback.duration}s
              </span>
              <span className="curve-improvement-measured-values">
                <span>Baseline {estimatedForceText(estimatedFallback.before, unit, normalizeOn)}</span>
                <span className="curve-improvement-measured-arrow" aria-hidden="true">→</span>
                <span>Now {estimatedForceText(estimatedFallback.now, unit, normalizeOn)}</span>
              </span>
            </>
          ) : measured?.sessions > 0 ? (
            <>
              <span className="curve-improvement-measured-label">Opening rep · measured</span>
              <span className="curve-improvement-measured-empty">No like-for-like repeat yet</span>
            </>
          ) : <span className="curve-improvement-measured-empty">No measured opening yet</span>;
          const measuredTitle = hasPeak
            ? `First observed ${measured.first.date}, best ${measured.best.date}`
              + (measured.latest ? `, latest ${measured.latest.date}` : "")
            : comparison
              ? `Like-for-like opening comparison: ${comparison.earlier.date} to ${comparison.latest.date}`
              : estimatedFallback
                ? `Calibrated curve estimate at ${estimatedFallback.duration} seconds; no like-for-like measured repeat yet`
              : measured?.sessions > 0
                ? "No later opening matches the first rep closely enough in force or duration"
                : "No qualifying measured opening reps yet";

          return (
            <div key={z.key}
              className={`curve-improvement-zone-tile${selected ? " is-selected" : ""}`}
              style={{
                "--zone-color": z.color,
                "--zone-border": `${z.color}30`,
                "--zone-selected": `${z.color}18`,
              }}>
              {model}
              {measuredAction ? (
                <button type="button" className="curve-improvement-measured"
                  onClick={() => measuredAction(z.key)}
                  aria-label={peak ? `${z.label} peak force history` : `${z.label} measured opening history`}
                  title={measuredTitle}>
                  {measuredContent}
                </button>
              ) : (
                <div className="curve-improvement-measured" title={measuredTitle}>{measuredContent}</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Gate the pooled global-fallback improvement to the baseline's real reach.
// The per-grip paths pass baselineMaxHoldS into improvementForAmps, but the
// pooled `improvement` prop (AnalysisView) is computed WITHOUT it, so its
// long zones would show extrapolated deltas instead of "new". Post-gate here
// with the pooled baseline's maxHoldS: null out any zone whose refT is past
// the baseline's real reach, then recompute the total over the supported
// zones only. A zone's % IS the cur/ref force ratio at its refT, and
// geomean(aᵢ/bᵢ) = geomean(aᵢ)/geomean(bᵢ), so the balanced total is the
// geomean of (1 + zonePct) over the supported zones — identical to what
// improvementForAmps would return with the maxHoldS gate applied.
function gateGlobalImprovement(imp, maxHoldS) {
  if (!imp || maxHoldS == null) return imp;
  const out = { ...imp };
  const supportedPcts = [];
  for (const z of ZONE6) {
    const refT = ZONE_REF_T[z.key];
    if (maxHoldS < refT * SUPPORT_MIN_HOLD_FRAC) {
      out[z.key] = null;
    } else if (typeof imp[z.key] === "number") {
      supportedPcts.push(imp[z.key]);
    }
  }
  if (supportedPcts.length === 0) { out.total = null; return out; }
  const gm = Math.exp(
    supportedPcts.reduce((sum, p) => sum + Math.log(1 + p / 100), 0) / supportedPcts.length
  );
  out.total = Math.round((gm - 1) * 100);
  return out;
}

// The pointed-at rep dot shows its date, duration and load; elsewhere the
// two curves' values at the hovered duration. Rep dots are reference dots,
// not a Scatter series: a Scatter takes over the axis tooltip and drops the
// curves from it, so each dot reports itself through its own pointer events.
function CurveTooltip({ active, payload, label, format, activeDot }) {
  const style = { ...CHART.tooltip, padding: "6px 10px", fontSize: 12 };
  if (activeDot) return <div style={style}>{activeDot.date} · {fmt1(activeDot.x)}s · {format(activeDot.y)}</div>;
  if (!active || !payload?.length) return null;
  return <div style={style}>
    <div>{fmt1(label)}s</div>
    {payload.map(item => <div key={item.dataKey} style={{ color: item.color }}>
      {item.name}: {item.value == null ? "—" : format(item.value)}
    </div>)}
  </div>;
}

// Baseline vs Now force-curve chart with a FIXED y-axis (sized once from
// the tallest curve any slider position can draw, so scrubbing doesn't
// rescale the axis). tMin..tMax sampled at 80 points.
function OverlayChart({
  baselineAmps,
  nowAmps,
  candidateAmps,
  unit,
  normalizeOn,
  maxDur,
  color,
  baselineRange,
  nowDate,
  overlay,
  evidence = [],
}) {
  const [activeDot, setActiveDot] = useState(null);
  const tMin = 5;
  const tMax = Math.max(...Object.values(ZONE_REF_T), maxDur || 0);
  const displayForce = force => normalizeOn ? force : toDisp(force, unit);
  const displayUnit = normalizeOn ? "× BW" : unit;
  const axisStep = normalizeOn ? 0.1 : 10;
  const samples = [];
  for (let i = 0; i < 80; i++) {
    const t = tMin + ((tMax - tMin) / 79) * i;
    samples.push({
      x: t,
      past: baselineAmps ? displayForce(Math.max(predForceThreeExp(baselineAmps, t), 0)) : null,
      now:  nowAmps      ? displayForce(Math.max((overlay ? progressForce(overlay,nowDate,t) : predForceThreeExp(nowAmps,t)), 0))      : null,
    });
  }
  const yPeak = candidateAmps.reduce(
    (m, a) => Math.max(m, displayForce(Math.max(predForceThreeExp(a, tMin), 0))),
    normalizeOn ? 0.1 : 1
  );
  const dots = curveEvidenceDots(evidence, { nowDate, tMin, tMax, display: displayForce });
  // A transparent fill keeps a baseline ring hoverable across its middle.
  const dotShape = (dot, paint) => ({ cx, cy }) => <circle cx={cx} cy={cy} r={4.5} {...paint}
    style={{ cursor: "pointer" }} onMouseEnter={() => setActiveDot(dot)}
    onMouseLeave={() => setActiveDot(null)} onClick={() => setActiveDot(dot)} />;
  const yDomain = [0, Math.ceil(Math.max(yPeak, dots.peak, ...samples.map(p=>p.now || 0)) * 1.1 / axisStep) * axisStep];

  return (
    <ResponsiveContainer width="100%" height={200}>
      <LineChart data={samples} margin={{ top: 6, right: 14, bottom: 26, left: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke={C.border} />
        <XAxis type="number" dataKey="x" domain={[tMin, tMax]}
          tick={CHART.tick}
          label={{ value: "Duration (s)", position: "insideBottom", offset: -14, fill: C.muted, fontSize: 11 }}
        />
        <YAxis
          domain={yDomain}
          tick={CHART.tick}
          width={64}
          tickFormatter={normalizeOn ? value => Number(value).toFixed(2) : undefined}
          unit={` ${displayUnit}`}
        />
        <Tooltip content={<CurveTooltip activeDot={activeDot}
          format={val => `${normalizeOn ? Number(val).toFixed(2) : fmt1(val)} ${displayUnit}`} />} />
        <Line dataKey="past" stroke={C.muted} strokeWidth={2} strokeDasharray="6 4"
          dot={false} connectNulls name={`Baseline (${baselineRange})`} isAnimationActive={false} />
        <Line dataKey="now" stroke={color} strokeWidth={3}
          dot={false} connectNulls name={`Through ${fmtDay(nowDate)}`} isAnimationActive={false} />
        {/* The reps behind each curve: grip-coloured for those since the
            baseline (up to the Now date), and grey rings on top for the
            baseline's own window so overlapping points stay readable. */}
        {dots.since.map((dot, i) => <ReferenceDot key={`since-${i}`} className="curve-dot-since"
          x={dot.x} y={dot.y} shape={dotShape(dot, { fill: color, fillOpacity: 0.85 })} />)}
        {dots.baseline.map((dot, i) => <ReferenceDot key={`baseline-${i}`} className="curve-dot-baseline"
          x={dot.x} y={dot.y} shape={dotShape(dot, { fill: "transparent", stroke: C.muted, strokeWidth: 2 })} />)}
      </LineChart>
    </ResponsiveContainer>
  );
}

// One grip's full block: header, tiles (at slider date), curve, slider.
function GripBlock({
  grip,
  overlay,
  unit,
  normalizeOn,
  maxDur,
  nowIdx,
  onScrub,
  divider,
  onZoneSelect = null,
  selectedZoneKey = null,
  mode = "percent", reps = [], staticImprovement = null,
  history = [], handView = "pooled", onPeakSelect = null, evidence = [],
}) {
  const [timeZone, setTimeZone] = useState("power");
  const [weightZone, setWeightZone] = useState("power");
  const dates = overlay.dates;
  const last = Math.max(0, dates.length - 1);
  const idx = nowIdx == null ? last : Math.max(0, Math.min(last, nowIdx));
  const nowDate = dates[idx];
  const baselineDate = overlay.baselineDate || staticImprovement?.baselineDate;
  const baselineRange = overlay.baselineEndDate && overlay.baselineEndDate !== baselineDate
    ? `${fmtDay(baselineDate)} – ${fmtDay(overlay.baselineEndDate)}`
    : fmtDay(baselineDate);
  const nowAmps = overlay.ampsByDate.get(nowDate);
  const color = GRIP_COLORS[grip] || C.blue;
  const measuredProgress = useMemo(() => buildMeasuredDomainProgress(history, {
    grip,
    handView,
    throughDate: nowDate || null,
  }), [history, grip, handView, nowDate]);

  // Per-zone baselines fill the long-hold "new" tiles once trained:
  // each such zone is measured from the first date its data reached that
  // duration, not the pooled baseline (which never got there).
  const zoneRef = perZoneBaselineAmps(
    overlay.dates.filter(date => date <= nowDate), overlay.ampsByDate, overlay.maxHoldByDate, overlay.baselineMaxHoldS ?? null,
  );
  let imp = staticImprovement || (nowAmps
    ? improvementForAmps(nowAmps, overlay.baselineAmps, overlay.baselineMaxHoldS ?? null, zoneRef)
    : null);
  const comparisons = Object.fromEntries(ZONE6.map(z => [z.key, forceComparison(overlay, z.key, nowDate)]));
  if(overlay.progressPointsByDate?.has(nowDate)) {
    imp={...imp};
    for(const z of ZONE6) imp[z.key]=comparisons[z.key] ? Math.round(comparisons[z.key].percent) : null;
    const supported=ZONE6.filter(z=>overlay.baselineMaxHoldS==null || overlay.baselineMaxHoldS>=ZONE_REF_T[z.key]*SUPPORT_MIN_HOLD_FRAC)
      .map(z=>comparisons[z.key]).filter(Boolean);
    imp.total=supported.length ? Math.round((Math.exp(supported.reduce((sum,c)=>sum+Math.log(c.now/c.before),0)/supported.length)-1)*100) : null;
  }
  const transition=overlay.continuityByDate?.get(nowDate);
  const hasWeightComparison = Object.values(comparisons).some(Boolean);

  // Every drawable curve for this grip — for the fixed y-axis.
  const candidateAmps = [overlay.baselineAmps, ...overlay.ampsByDate.values()].filter(Boolean);

  return (
    <div style={{
      paddingBottom: divider ? 14 : 0,
      borderBottom: divider ? `1px solid ${C.border}` : "none",
      marginBottom: divider ? 14 : 0,
    }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, justifyContent: "space-between", alignItems: "baseline", marginBottom: 6 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color }}>{grip}</div>
        {baselineDate && <div style={{ fontSize: 11, color: C.muted, textAlign: "right" }}>
          {nowDate && `Through ${fmtDay(nowDate)} vs `}{baselineRange} baseline
        </div>}
      </div>

      {transition && <p style={{fontSize:13,color:C.muted}}>
        Estimated across recording methods · {transition.newSessions} new session{transition.newSessions===1?'':'s'}.
        {transition.linked ? ' Updated where comparable new-method evidence supports change; other domains retain their prior estimate.' : ` Progress through ${transition.historicalDate} retained while new-method comparisons develop.`}
      </p>}
      {mode !== "time" && imp && (mode !== "weight" || hasWeightComparison) && (
        <ImprovementRow
          label={null}
          imp={imp}
          mode={mode} comparisons={comparisons} unit={unit} baselineDate={overlay.baselineDate} evidenceDates={transition?.evidenceDates}
          onZoneSelect={mode === "weight" ? setWeightZone : onZoneSelect
            ? zoneKey => onZoneSelect(grip, zoneKey, staticImprovement ? null : nowDate)
            : null}
          onMeasuredSelect={onZoneSelect
            ? zoneKey => onZoneSelect(grip, zoneKey, staticImprovement ? null : nowDate, true)
            : null}
          onPeakSelect={onPeakSelect
            ? () => onPeakSelect(grip, staticImprovement ? null : nowDate)
            : null}
          selectedZoneKey={mode === "weight" ? weightZone : selectedZoneKey}
          measuredProgress={measuredProgress} normalizeOn={normalizeOn}
        />
      )}

      {mode === "weight" && !hasWeightComparison && <p style={{ fontSize: 14, color: C.muted }}>Weight comparisons need a baseline and a current curve for this selection.</p>}
      {mode === "weight" && hasWeightComparison && <div style={{ fontSize: 12, color: C.muted, marginBottom: 12 }}>Estimated weight change at each domain’s fixed duration.</div>}
      {mode === "time" ? <HoldTimeView overlay={overlay} date={nowDate} unit={unit} reps={reps}
        zone={timeZone} onZoneChange={setTimeZone} />
        : mode === "weight" ? <WeightHistoryView overlay={overlay} date={nowDate} unit={unit} reps={reps} zone={weightZone}
          onShowSessions={onZoneSelect ? () => onZoneSelect(grip, weightZone, staticImprovement ? null : nowDate) : null} />
        : !staticImprovement && <OverlayChart
        overlay={overlay}
        baselineAmps={overlay.baselineAmps}
        nowAmps={nowAmps}
        candidateAmps={candidateAmps}
        unit={unit}
        normalizeOn={normalizeOn}
        maxDur={maxDur}
        color={color}
        baselineRange={baselineRange}
        nowDate={nowDate}
        evidence={evidence}
      />}

      {/* Now slider — scrub the comparison date; tiles + curve follow.
          BELOW the chart (June 2026): the scrubbing thumb sits under
          the user's finger, and with the slider above, that hand
          covered exactly the curve they were trying to watch move. */}
      {!staticImprovement && <div style={{ margin: "8px 0 0" }}>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color, marginBottom: 4 }}>
          <span>As of <b>{fmtDay(nowDate)}</b></span>
          <span style={{ color: C.muted }}>{idx + 1} of {dates.length} eligible day{dates.length === 1 ? "" : "s"}</span>
        </div>
        <HistorySlider endLabel={`${grip} comparison date`} endText={nowDate}
          max={last} end={idx} color={color} onEndChange={value => onScrub(grip, value)} />
      </div>}
    </div>
  );
}

export function CurveImprovementCard({
  improvement,
  gripImprovement = {},
  grip3xEstimates = {},
  gripBaselines = {},
  global3xBaseline,
  selGrip,
  grips = [],
  history,
  // Merged-in overlay data (per grip: baselineAmps, baselineDate, dates,
  // ampsByDate). Supplies the curve + slider.
  historyOverlay = {},
  maxDur = 180,
  unit = "lbs",
  normalizeOn: normalizePreference = false,
  bodyWeight = null,
  bwLog = [],
  // Hand selector (June 2026): "pooled" | "L" | "R". In L/R mode a
  // hand with its own overlay branch (per-hand baseline + ≥1 fitable
  // post-baseline date from useHistoryOverlay) renders the SAME
  // interactive block as pooled — curve + Now slider — off the
  // cumulative per-hand fits (Aug 2026; the slider was pooled-only
  // before that, when the per-hand branches didn't carry the dates/
  // maxHold maps GripBlock needs). Hands without an overlay fall back
  // to static tiles from perHandGripImprovement (keys `${grip}|${hand}`,
  // vs the FROZEN per-hand baselines).
  handView = "pooled",
  perHandGripImprovement = {},
  perHandGripBaselines = {},
  // Current per-hand fits (keys `grip|hand`) — the "now" amps the L/R
  // tiles' supported zones are built from; used so the per-zone fill
  // shares the same basis (July 2026).
  perHandGripEstimates = {},
  comparisonHistory = history,
}) {
  const [comparisonMode, setComparisonMode] = useState("percent");
  // Load and time comparisons always hold physical weight fixed.
  const normalizeOn = normalizePreference && bodyWeight > 0 && comparisonMode === "percent";
  // Per-grip "Now" slider index. null → latest date for that grip.
  const [nowIdxByGrip, setNowIdxByGrip] = useState({});
  const [zoneDetail, setZoneDetail] = useState(null);
  const [peakDetail, setPeakDetail] = useState(null);
  const scrub = (grip, idx) => setNowIdxByGrip(prev => ({ ...prev, [grip]: idx }));
  const openZoneDetail = (grip, zoneKey, throughDate = null, measuredOnly = false) => {
    setZoneDetail({ grip, zoneKey, throughDate, measuredOnly });
  };
  const openPeakDetail = (grip, throughDate = null) => setPeakDetail({ grip, throughDate });

  // The reps every curve here is fitted to, drawn as dots under them. In
  // × BW mode each rep is divided by bodyweight on its own date, the same
  // way the curves are scaled.
  const fitReps = useMemo(() => curveFitReps(comparisonHistory), [comparisonHistory]);
  const evidenceFor = (grip, hand, overlay) => curveEvidence(fitReps, {
    grip, hand, baselineDate: overlay?.baselineDate ?? null,
    forceFor: normalizeOn
      ? rep => effectiveLoad(rep) / (bwOnDate(bwLog, rep.date)?.kg ?? bodyWeight)
      : effectiveLoad,
  });

  const scaledData = useMemo(() => {
    if (!normalizeOn) {
      return {
        gripImprovement, gripBaselines, grip3xEstimates, global3xBaseline,
        perHandGripImprovement, perHandGripBaselines,
        perHandGripEstimates,
        historyOverlay,
        improvement,
      };
    }
    const bwForDate = date => bwOnDate(bwLog, date)?.kg ?? bodyWeight;
    const scaledGripBaselines = normalizeBaselineMap(gripBaselines, bwForDate);
    const scaledGripEstimates = normalizeEstimateMap(grip3xEstimates, history, bwForDate);
    const scaledPerHandBaselines = normalizeBaselineMap(perHandGripBaselines, bwForDate);
    const scaledPerHandEstimates = normalizeEstimateMap(
      perHandGripEstimates,
      history,
      bwForDate
    );
    const fallbackGrip = selGrip || Object.keys(scaledGripEstimates)[0];
    const fallbackCurrent = fallbackGrip ? scaledGripEstimates[fallbackGrip] : null;
    const fallbackBaseline = global3xBaseline?.amps
      ? scaleAmps(global3xBaseline.amps, bwForDate(global3xBaseline.date))
      : null;
    return {
      gripImprovement: buildGripImprovement(scaledGripBaselines, scaledGripEstimates),
      gripBaselines: scaledGripBaselines,
      grip3xEstimates: scaledGripEstimates,
      global3xBaseline: global3xBaseline && { ...global3xBaseline, amps: fallbackBaseline },
      perHandGripBaselines: scaledPerHandBaselines,
      perHandGripImprovement: buildGripImprovement(
        scaledPerHandBaselines,
        scaledPerHandEstimates
      ),
      perHandGripEstimates: scaledPerHandEstimates,
      historyOverlay: normalizeHistoryOverlay(historyOverlay, bwForDate),
      improvement: fallbackCurrent && fallbackBaseline
        ? improvementForAmps(
            fallbackCurrent,
            fallbackBaseline,
            global3xBaseline?.maxHoldS ?? null
          )
        : improvement,
    };
  }, [
    normalizeOn,
    gripImprovement,
    perHandGripImprovement,
    perHandGripEstimates,
    historyOverlay,
    improvement,
    bwLog,
    bodyWeight,
    gripBaselines,
    perHandGripBaselines,
    grip3xEstimates,
    history,
    selGrip,
    global3xBaseline,
  ]);

  const impMap = scaledData.gripImprovement;
  const scopedGripNames = [...new Set([
    ...(selGrip ? [selGrip] : grips),
    ...Object.keys(grip3xEstimates || {}),
    ...Object.keys(impMap),
  ])];
  if (
    !scaledData.improvement
    && Object.keys(impMap).length === 0
    && scopedGripNames.length === 0
  ) return null;

  const perGripMode = !selGrip && scopedGripNames.length >= 2;
  const gripImpEntries = scopedGripNames
    .filter(grip => impMap[grip])
    .map(grip => [grip, impMap[grip]]);
  const pendingGrips = scopedGripNames.filter(grip => !impMap[grip]);

  // Grips that have an interactive overlay (baseline + ≥1 post-baseline
  // fit). These render as full blocks; grips with an improvement but no
  // overlay fall back to a static tiles row.
  const overlayGrips = new Set(
    Object.keys(scaledData.historyOverlay)
      .filter(g => scaledData.historyOverlay[g]?.dates?.length > 0)
  );
  const fallbackGrip = selGrip
    || Object.keys(grip3xEstimates)[0]
    || (history || []).find(rep => rep?.grip)?.grip
    || null;
  // A scoped grip must meet the grip baseline threshold even if it's the
  // only grip the athlete has trained. The global fallback has a lower gate.
  const displayGrip = selGrip || (grips.length === 1 ? grips[0] : null)
    || (!perGripMode && overlayGrips.has(fallbackGrip) ? fallbackGrip : null);
  const zoneHistoryModal = zoneDetail ? (
    <ZoneSessionHistoryModal
      history={history}
      grip={zoneDetail.grip}
      zoneKey={zoneDetail.zoneKey}
      handView={handView}
      throughDate={zoneDetail.throughDate}
      measuredOnly={zoneDetail.measuredOnly}
      unit={unit}
      onClose={() => setZoneDetail(null)}
    />
  ) : null;
  const peakHistoryModal = peakDetail ? (
    <PeakForceHistoryModal
      history={history}
      grip={peakDetail.grip}
      handView={handView}
      throughDate={peakDetail.throughDate}
      unit={unit}
      onClose={() => setPeakDetail(null)}
    />
  ) : null;

  // ── Per-hand mode: interactive blocks where the hand has an overlay,
  // static tiles vs frozen per-hand baselines otherwise ──
  if (handView === "L" || handView === "R") {
    const handImpMap = scaledData.perHandGripImprovement;
    // [grip, staticImp, handOverlay|null]. When the hand overlay exists
    // (per-hand baseline + ≥1 fitable date) GripBlock computes its own
    // tiles from the cumulative per-hand fits — the same basis the
    // pooled blocks use, and the only basis that can follow the slider
    // — so staticImp is only the no-overlay fallback. (This replaced
    // the old static-tiles zone-fill merge, which ran under exactly
    // the same ph.dates gate GripBlock now claims: at the latest
    // slider position the tile numbers may differ a point or two from
    // the old perHandGripEstimates-based tiles, same as pooled.)
    const entries = Object.entries(handImpMap)
      .filter(([key]) =>
        key.endsWith(`|${handView}`)
        && (!selGrip || key.startsWith(`${selGrip}|`))
      )
      .map(([key, imp]) => {
        const grip = key.split("|")[0];
        const ph = scaledData.historyOverlay[grip]?.perHand?.[handView];
        return [grip, imp, ph?.dates?.length > 0 ? ph : null];
      })
      .sort((a, b) => a[0].localeCompare(b[0]));
    return (
      <Card style={{ marginBottom: 16, border: `1px solid ${C.purple}40` }}>
        {zoneHistoryModal}
        {peakHistoryModal}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 4, flexWrap: "wrap", gap: 8 }}>
          <div style={{ fontSize: 14, fontWeight: 700 }}>
            Curve Improvement by Duration
            <span style={{ color: handView === "R" ? C.orange : C.blue, marginLeft: 8, fontSize: 12 }}>
              {handView === "R" ? "Right hand" : "Left hand"}
            </span>
            {normalizeOn && (
              <span style={{ color: C.purple, marginLeft: 8, fontSize: 12 }}>· × BW</span>
            )}
          </div>
        </div>
        <div style={{ fontSize: 11, color: C.muted, marginBottom: 4, lineHeight: 1.4 }}>
          Per-hand fits vs that hand's frozen baseline — half the data
          of the pooled view, so expect noisier numbers.
        </div>
        <ComparisonModeSelector mode={comparisonMode} onChange={setComparisonMode} />
        {comparisonMode !== "time" && <BasisNote normalizeOn={normalizeOn} unit={unit} />}
        {entries.length > 0 ? entries.map(([grip, imp, ph], i, arr) => {
          const divider = i < arr.length - 1;
          const selectedZoneKey = zoneDetail?.grip === grip ? zoneDetail.zoneKey : null;
          if (ph) {
            // Scrub state keyed per grip AND hand so the L, R, and
            // pooled sliders for the same grip don't share an index
            // (their date lists differ in length).
            return (
              <GripBlock key={`${grip}|${handView}`} grip={grip} overlay={ph}
                mode={comparisonMode} reps={comparisonReps(comparisonHistory, grip, handView)}
                evidence={evidenceFor(grip, handView, ph)}
                unit={unit} normalizeOn={normalizeOn} maxDur={maxDur}
                nowIdx={nowIdxByGrip[`${grip}|${handView}`]}
                onScrub={(g, idx) => scrub(`${g}|${handView}`, idx)}
                divider={divider}
                onZoneSelect={openZoneDetail}
                onPeakSelect={openPeakDetail}
                selectedZoneKey={selectedZoneKey}
                history={history}
                handView={handView}
              />
            );
          }
          return (
            <StaticGripTiles key={`${grip}|${handView}`} grip={grip} imp={imp}
              mode={comparisonMode} unit={unit} reps={comparisonReps(comparisonHistory, grip, handView)}
              normalizeOn={normalizeOn}
              overlay={staticOverlay(scaledData.perHandGripBaselines[`${grip}|${handView}`], scaledData.perHandGripEstimates[`${grip}|${handView}`], history, grip, handView)}
              divider={divider}
              onZoneSelect={openZoneDetail}
              onPeakSelect={openPeakDetail}
              selectedZoneKey={selectedZoneKey}
              history={history}
              handView={handView}
            />
          );
        }) : (
          <div style={{ fontSize: 12, color: C.muted, lineHeight: 1.5 }}>
            No {handView === "R" ? "right" : "left"}-hand baseline seeded
            yet — a hand needs ≥{GRIP_BASELINE_REP_THRESHOLD} fresh reps across
            ≥{GRIP_BASELINE_DURATION_THRESHOLD} durations of its own before its frame freezes.
          </div>
        )}
      </Card>
    );
  }

  return (
    <Card style={{ marginBottom: 16, border: `1px solid ${C.purple}40` }}>
      {zoneHistoryModal}
      {peakHistoryModal}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 4, flexWrap: "wrap", gap: 8 }}>
        <div style={{ fontSize: 14, fontWeight: 700 }}>
          Curve Improvement by Duration
          {normalizeOn && (
            <span style={{ color: C.purple, marginLeft: 8, fontSize: 12 }}>· × BW</span>
          )}
        </div>
      </div>
      <ComparisonModeSelector mode={comparisonMode} onChange={setComparisonMode} />
      {comparisonMode !== "time" && <BasisNote normalizeOn={normalizeOn} unit={unit} />}

      {perGripMode ? (
        gripImpEntries.length > 0 || pendingGrips.length > 0 ? (
          <>
            {gripImpEntries.map(([grip, imp], i, arr) => {
              const divider = i < arr.length - 1 || pendingGrips.length > 0;
              if (overlayGrips.has(grip)) {
                return (
                  <GripBlock key={grip} grip={grip} overlay={scaledData.historyOverlay[grip]}
                    mode={comparisonMode} reps={comparisonReps(comparisonHistory, grip)}
                    evidence={evidenceFor(grip, null, scaledData.historyOverlay[grip])}
                    unit={unit} normalizeOn={normalizeOn} maxDur={maxDur}
                    nowIdx={nowIdxByGrip[grip]} onScrub={scrub} divider={divider}
                    onZoneSelect={openZoneDetail}
                    onPeakSelect={openPeakDetail}
                    selectedZoneKey={zoneDetail?.grip === grip ? zoneDetail.zoneKey : null}
                    history={history}
                    handView={handView}
                  />
                );
              }
              // No overlay — static tiles at latest.
              return (
                <StaticGripTiles
                  key={grip}
                  mode={comparisonMode} unit={unit} reps={comparisonReps(comparisonHistory, grip)}
                  normalizeOn={normalizeOn}
                  overlay={staticOverlay(scaledData.gripBaselines[grip], scaledData.grip3xEstimates[grip], history, grip)}
                  grip={grip}
                  imp={imp}
                  divider={divider}
                  onZoneSelect={openZoneDetail}
                  onPeakSelect={openPeakDetail}
                  selectedZoneKey={zoneDetail?.grip === grip ? zoneDetail.zoneKey : null}
                  history={history}
                  handView={handView}
                />
              );
            })}
            {pendingGrips.map((grip, index) => (
              <BaselineProgressRow
                key={grip}
                grip={grip}
                history={history}
                divider={gripImpEntries.length > 0 || index > 0}
              />
            ))}
          </>
        ) : (
          <div style={{ fontSize: 12, color: C.muted, lineHeight: 1.5 }}>
            Need ≥5 failures across ≥3 target durations <i>per grip</i> to seed an initial per-grip baseline. Until then the three-exp fit can't separate the fast / medium / slow components cleanly enough for the per-zone Δ% to be meaningful.
          </div>
        )
      ) : displayGrip ? (
        overlayGrips.has(displayGrip) ? (
          <GripBlock key={displayGrip} grip={displayGrip} overlay={scaledData.historyOverlay[displayGrip]}
            mode={comparisonMode} reps={comparisonReps(comparisonHistory, displayGrip)}
            evidence={evidenceFor(displayGrip, null, scaledData.historyOverlay[displayGrip])}
            unit={unit} normalizeOn={normalizeOn} maxDur={maxDur}
            nowIdx={nowIdxByGrip[displayGrip]} onScrub={scrub} divider={false}
            onZoneSelect={openZoneDetail}
            onPeakSelect={openPeakDetail}
            selectedZoneKey={zoneDetail?.grip === displayGrip ? zoneDetail.zoneKey : null}
            history={history}
            handView={handView}
          />
        ) : (
          <div style={{ fontSize: 12, color: C.muted, lineHeight: 1.5 }}>
            Need ≥{GRIP_BASELINE_REP_THRESHOLD} fresh reps across
            ≥{GRIP_BASELINE_DURATION_THRESHOLD} target durations on <b>{displayGrip}</b> to establish a baseline.
            <BaselineProgressRow grip={displayGrip} history={history} divider />
          </div>
        )
      ) : scaledData.improvement ? (
        // Global fallback (single-grip histories) — the pooled global fit.
        <StaticGripTiles
          grip={fallbackGrip}
          mode={comparisonMode} unit={unit} reps={comparisonReps(comparisonHistory, fallbackGrip)}
          normalizeOn={normalizeOn}
          overlay={staticOverlay(scaledData.global3xBaseline, scaledData.grip3xEstimates[fallbackGrip], history, fallbackGrip)}
          imp={gateGlobalImprovement(scaledData.improvement, global3xBaseline?.maxHoldS ?? null)}
          onZoneSelect={fallbackGrip ? openZoneDetail : null}
          onPeakSelect={fallbackGrip ? openPeakDetail : null}
          selectedZoneKey={zoneDetail?.grip === fallbackGrip ? zoneDetail.zoneKey : null}
          history={history}
          handView={handView}
        />
      ) : null}
    </Card>
  );
}
