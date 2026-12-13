# Grip Lab — Foundational Training Philosophy and Architecture

## Core philosophy

- Finger training typically follows climbing.
- Working efforts are intended to reach RPE 10 or task failure within safe, pain-free loading limits.
- The individualized strength-duration curve drives exercise prescription.
- Missing a target is a normal training outcome and an additional data point, not inherently a problem requiring intervention.
- Cookedness describes how cooked the athlete is going into a specific session, not general recovery or readiness. It is not an exertion rating: working efforts are RPE 10.

## 1. Prescription engine

The strength-duration curve is the authoritative source for prescribed weight and duration. The prescription engine continuously learns from valid recorded efforts, including those that fall short of predicted targets. Coaching must not override the curve or interpret individual missed targets as evidence of inadequate consistency, strength, or recovery.

## 2. Behavioral coaching engine

Coaching addresses modifiable training behaviors beyond the scope of the prescription engine:

- Training frequency.
- Training volume.
- Distribution of volume across training days.
- Spacing between training days.
- Distribution of training across grips and protocols.

Recommendations require sufficient evidence, meaningful effect sizes, acceptable statistical uncertainty, and appropriate consideration of confounding variables. Evidence sufficiency must not be determined solely by elapsed time or an arbitrary number of sessions.

Never generate a coaching recommendation merely to populate the interface. **Silence is a successful coaching outcome when evidence is insufficient.**

## 3. Analysis and research engine

Maintain clear distinctions between:

- Frequency: distinct training days.
- Volume: training blocks, sets, repetitions, and cumulative loading exposure.
- Loading characteristics: weight, duration, grip, and protocol.
- Outcomes: longitudinal changes in modeled strength and endurance.

Multiple training blocks performed on the same day increase volume but not frequency. Different grips and protocols may produce distinct, overlapping training stimuli. Two Micro blocks and one Crusher block on a single day count as one training day and three blocks, not three independent training days.

The Analysis tab may display emerging relationships with appropriately communicated uncertainty. Findings should graduate to coaching only when sufficiently reliable, meaningful, and actionable. Distinguish adherence from target attainment, and do not infer general readiness from cookedness.

### Research development

The architecture should support:

1. Individual longitudinal analysis.
2. Population-level analysis using appropriately consented data.
3. Randomized controlled trials with informed consent and appropriate ethical oversight.

Observational associations must not be represented as established causal relationships. Where possible, distinguish frequency effects from volume, climbing exposure, grip, and protocol effects.

## Governing principles

**The curve prescribes. Analysis discovers. Coaching communicates. Research validates.**

**Every valid effort should teach the app something. Every prescription should be supported by evidence. Every exclusion should be explainable.**

An opening hold can inform the strength-duration curve. Later work can document training volume. A Peak Test can document maximum force. Keep what was planned, what was recorded and what each analysis used distinguishable. An audit should be able to explain the difference for each effort, including one recorded without a gauge.

**Every performance claim should identify what it is being compared against.**

Name the reference next to the result. An athlete holding 14.2 kg for 70 seconds against a 15 kg plan and a 12 kg curve estimate is 0.8 kg below plan and 2.2 kg above the curve. Neither comparison establishes improvement over an earlier effort. For that claim, match the grip, hand, load or duration, timing convention and training context. If a fair comparison is unavailable, show the work and explain the gap.

**Recognize breakthroughs immediately. Require repeated evidence before declaring a lasting change in capacity.**

Show the measured change in hold time and load against a comparable earlier effort. Keep the cumulative curve estimate separate. An athlete can improve both time and load on a single day while the long-term estimate barely moves. To describe lasting improvement, look for similar results on independent training days under comparable conditions.

When tracking recovery between reps, show the actual rest, the time on the second hold relative to the first, and the seconds sustained across the same later reps. A longer first hold can lower the retained percentage even if later performance improves. Claims about recovery while climbing require evidence from climbing.

**Consistency across the entire application is our next major development objective.**

Follow one effort from planning and Start through recording, History, Analysis and research. Preserve its source, timing, actual work and the plan shown at the time. Screens answering the same question should use the same evidence and calculation. When two views answer different questions, name each comparison. Test both hand filters, the combined view, device and manual sessions, edits and offline recovery together.

Grip Lab should continuously learn from every valid training effort without feeling obligated to offer advice after every workout.
