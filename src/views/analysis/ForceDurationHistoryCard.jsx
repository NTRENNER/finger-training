import React, { useMemo, useState } from "react";
import { C } from "../../ui/theme.js";
import { buildForceDurationSeries } from "../../model/forceDurationHistory.js";
import { recordedPlanKg } from "../../model/historyEntry.js";
import { effectiveLoad } from "../../model/load.js";
import { buildRepCurveBundle } from "../../model/repCurveData.js";
import { useEscapeDismiss } from "../../hooks/useEscapeDismiss.js";
import { RepCurveChart } from "../cards/RepCurveChart.jsx";
import { ForceDurationCard } from "./ForceDurationCard.jsx";

export function ForceDurationHistoryCard({
  history = [],
  grip = "",
  hand = "",
  unit = "lbs",
  freshMap = null,
  threeExpPriors = null,
}) {
  const [basis, setBasis] = useState("current");
  const [selectedPoint, setSelectedPoint] = useState(null);
  useEscapeDismiss(Boolean(selectedPoint), () => setSelectedPoint(null));
  const series = useMemo(() => buildForceDurationSeries(history, {
    grip, hand, freshMap, threeExpPriors, basis,
  }), [history, grip, hand, freshMap, threeExpPriors, basis]);
  const selectedSession = useMemo(() => {
    if (!selectedPoint || (!selectedPoint.session_id && !selectedPoint.date)) return null;
    const sessionReps = history.filter(rep =>
      (selectedPoint.session_id ? rep.session_id === selectedPoint.session_id
        : !rep.session_id && (rep.session_started_at || null) === (selectedPoint.session_started_at || null))
      && (!selectedPoint.grip || rep.grip === selectedPoint.grip)
      && (!selectedPoint.date || rep.date === selectedPoint.date)
    );
    if (sessionReps.length === 0) return null;
    const sorted = [...sessionReps].sort((a, b) =>
      Number(a.set_num ?? 1) - Number(b.set_num ?? 1)
      || Number(a.rep_num ?? 0) - Number(b.rep_num ?? 0)
    );
    const date = sorted[0].date;
    const sessionGrip = sorted[0].grip;
    const targetDuration = sorted[0].target_duration;
    const restS = sorted[0].rest_s ?? 20;
    const hands = [...new Set(sorted.map(rep => rep.hand).filter(value => value === "L" || value === "R"))];
    return {
      meta: {
        date,
        grip: sessionGrip,
        targetDuration,
        restS,
        multipleSets: sorted.some(rep => Number(rep.set_num ?? 1) > 1),
      },
      perHand: (hands.length ? hands : [sorted[0].hand || "L"]).map(handKey => {
        const handReps = sorted.filter(rep =>
          rep.hand === handKey && Number(rep.set_num ?? 1) === 1
        );
        const firstRep = handReps[0];
        if (!firstRep) return null;
        return {
          handKey,
          firstRep,
          target: recordedPlanKg(firstRep),
          bundle: buildRepCurveBundle({
            history,
            grip: sessionGrip,
            hand: handKey,
            numReps: handReps.length,
            firstRepTime: firstRep.actual_time_s,
            restSeconds: firstRep.rest_s ?? restS,
            actualReps: handReps,
            targetDuration,
            beforeDate: date,
          }),
        };
      }).filter(Boolean),
    };
  }, [selectedPoint, history]);

  if (!series.length) return <p style={{ color: C.muted }}>No eligible opening holds for this selection. All recorded work remains in History.</p>;

  return <>
    {selectedSession?.perHand.length > 0 && (
      <div
        onClick={() => setSelectedPoint(null)}
        role="dialog"
        aria-modal="true"
        aria-label="Force-duration session details"
        style={{
          position: "fixed", inset: 0, zIndex: 100,
          background: "rgba(0,0,0,0.7)", display: "flex",
          alignItems: "center", justifyContent: "center", padding: 16,
        }}
      >
        <div
          onClick={event => event.stopPropagation()}
          style={{
            background: C.card ?? "#1a1a1a", borderRadius: 8, padding: 16,
            maxWidth: 520, width: "100%", maxHeight: "90vh", overflowY: "auto",
            border: `1px solid ${C.border}`,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 10 }}>
            <div style={{ fontSize: 14, fontWeight: 700 }}>
              {selectedSession.meta.grip}
              <span style={{ marginLeft: 8, fontSize: 12, color: C.muted, fontWeight: 400 }}>
                {selectedSession.meta.date} · target {selectedSession.meta.targetDuration}s
              </span>
            </div>
            <button type="button" onClick={() => setSelectedPoint(null)} aria-label="Close"
              style={{ background: "none", border: "none", color: C.muted, fontSize: 20, cursor: "pointer" }}>×</button>
          </div>
          {selectedSession.meta.multipleSets && <p style={{ color: C.muted, fontSize: 12 }}>Set 1 comparison. All sets remain in History.</p>}
          {selectedSession.perHand.map(item => <div key={item.handKey} style={{ marginBottom: 12 }}>
            {selectedSession.perHand.length > 1 && <div style={{ fontSize: 10, fontWeight: 700, color: item.handKey === "L" ? C.blue : C.orange }}>
              {item.handKey === "L" ? "LEFT" : "RIGHT"}
            </div>}
            <RepCurveChart
              forecasted={item.bundle.forecasted}
              actual={item.bundle.actual}
              prevSession={item.bundle.prevSession}
              asymptoticHold={item.bundle.asymptoticHold}
              targetS={item.bundle.targetS}
              targetWeightKg={item.target}
              usedWeightKg={effectiveLoad(item.firstRep) || null}
              unit={unit}
              height={220}
            />
          </div>)}
        </div>
      </div>
    )}
    <ForceDurationCard
      unit={unit}
      series={series}
      basis={basis}
      onBasisChange={setBasis}
      handleDotClick={setSelectedPoint}
    />
  </>;
}
