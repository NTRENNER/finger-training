# Model roadmap: how the recommender learns

Agreed November 2026 (Nathan, with reviews by Claude and ChatGPT). This
governs every change to how the app measures, models and recommends finger
training. Change this document, with a version note, before changing the
rules it sets.

## December 13, 2026 · Consistency corrections

Follow the [governing principles](training-philosophy.md#governing-principles).
The owner authorized the review corrections during the freeze. The change
takes effect per client on adoption of the new build. Do not infer a
version from a calendar date. Preserve earlier decisions and measurements.

- Curve v4 retains the same three exponentials, prior, fit and anchor.
  History plots the engine's fit separately for each grip and hand. Show
  the opening observations, the modeled estimate and the bounded value.
- Recommender v3 and progression v5 close paths around existing limits.
  Determine session order before filtering quality, respect each hand's
  ceilings through Start and leave unsupported loads unassigned. Preserve
  recorded loads and the 4–5–6 ladder. Bind previews to the current day,
  history, grip and hand selection. Freeze a session once started.
- Decision log v3 records each bound separately. Older aggregate flags
  can be ambiguous. Avoid assigning a specific cause without evidence.
- Failure policy v13 retains recording format v5 and the 300 ms criterion.
  A first crossing can start the averaging window. Only sustained acquisition
  qualifies the targeted hold. See [recording rules](rep-force-loss.md).
- Pilot analysis v4 separates sessions and grip-days, current and earlier
  versions, attempts at the same prescription and measured-load matches.
  The pilot still advances once per grip per local day. Its calendar, end
  date and review thresholds stay fixed. See the [protocol](emphasis-block-protocol.md).
- The challenger remains offline. Preserve the earlier implementation at
  `4f2883b` as a replay control. A rollback must retain recorded version
  stamps, original exports and separately versioned reports.

## Goal

Recommend the session with the largest expected gain in the **balanced curve
score** per day of recovery, inside fixed safety rules, and fall back to the
safe default when the evidence is thin.

**Guiding principle (Nathan, 2026-11-06):** focused training where the most
curve growth can happen, while broad curve coverage is maintained. The app
moves toward this only as far as the research supports it. The emphasis
pilot tests the first condition (focused training moves the curve more than
rotation); if it holds, coverage stays as a minimum dose in every domain,
and the remaining training goes where the expected gain is largest
(Stages 1–3 below). If it does not hold, the rotation stays the default.

- The balanced score is the geometric mean of predicted force at the six
  reference durations (5, 30, 70, 115, 160, 220 s), so an equal % gain in any
  domain counts equally. Literal force-time area is rejected: on real fits
  95–97% of it is the slow component (see `computeBalancedCurveScore`).
- The three curve components are regression timescales, not measured
  alactic, glycolytic and aerobic capacities.
- Benefits the curve cannot see (rate of force development, climbing
  transfer) are protected by guardrails, not optimized.

## Layers

Change one layer at a time and judge it with the others held fixed.

| Layer | Decides | Evidence |
|---|---|---|
| Measurement | What counts as a valid rep or fresh opener | Stored records match what happened |
| Curve | The athlete's current force-duration curve | Held-out prediction error by duration |
| Response | How training changes the whole curve | Prediction of later curve change |
| Policy | Which session to recommend | Recommendation audit, then prospective comparison |
| Progression | Load and reps inside the session (density ladder) | Rep 1 within 0.8–1.25× target |
| Display | One checkable "why" line | Less is more (CLAUDE.md) |

## Evidence gates

Every change to a model layer passes all of these:

1. **Hypothesis first.** Write the change, the metric, and the result that
   would reject it before running the test.
2. **Leak-free.** Evaluate with strictly earlier data only, per athlete and
   pooled. Commit the evaluation script; report aggregates only.
3. **Do no harm.** No athlete with at least 20 scored training days may get
   worse by more than 1 percentage point in any duration band.
4. **Mixed evidence means no change.** (Example: the anchor rule, 2026-10-24.)
5. **Prospective confirmation.** A change chosen on past data is exploratory
   until it also holds on data logged after the decision (at least 4 weeks or
   20 fresh openers per athlete, whichever is later).
6. **Versioned and reversible.** Every model, policy and progression change
   bumps a version that is stored with each decision, and the previous
   behavior stays selectable.

Personal parameters shrink toward a population value until data supports
them, and need observations across at least three duration bands (a slow
time constant also needs at least two long-hold sessions).

Population values change only when a predefined evidence threshold is met,
as a versioned update, not on a fixed schedule: two athletes are not enough
to retune them continually.

## Measurement

- Only fresh opening holds (rep 1, set 1, first session for that grip and
  hand that day) update the curve or a learned response.
  - Agreed for after the pilot (2026-11-30): two changes to what counts as
    fresh. They are not live during the freeze, and they need a leak-free
    backtest before shipping.
    1. A later session on the same grip and hand counts when it starts at
       least 3 hours after the previous session ended. Within a multi-set
       workout, only set 1 counts. Evidence: the four same-day repeats on
       record. The three within 2 hours opened 0–20% below the curve. The
       one 7.5 hours later (2026-11-10, no climbing that day) opened 19–31%
       above it, and was the strongest short-end Micro evidence in months.
    2. A rep that lasted 12 s or less recovers almost fully in a 20 s rest,
       so a session's point is its best such rep when that beats rep 1. One
       point per session, as Peak Tests take the best pull. After longer
       holds, 20 s of rest is not enough, so rep 1 stays the measurement.
    Counting tired later reps only as lower bounds was considered and
    dropped. Since 2026-09-10, 12 of 446 later reps (2.7%) beat the curve by
    more than 5%. All of them lasted 22 s or less, and the within-set ones
    did so only when rep 1 beat it by more.
- **Session order: same grip only.** Since 2026-12-10, Analysis treats an
  opener as "after training" only when the same grip was trained earlier
  that day (`ANALYSIS_ORDER_RULE` in `src/model/trainingDayContext.js`).
  Different grips load mostly different muscles, so a Crusher or Prime
  opener after Micro counts as first on its grip.
  - Evidence: at the same hold length, Crusher openers after Micro matched
    Crusher openers done first (under 30 s: +7.6% vs +7.8% against the
    curve), and Micro after Crusher matched Micro done first (30–90 s:
    +9.9% vs +9.5%). The samples are small.
  - **After the pilot: the plateau check** (`src/model/plateau.js`) moves to
    the same rule. Today it drops any opener done after other finger
    training, so most Crusher and all Prime openers are left out of its
    stall comparison. Before shipping, replay the plateau check on the
    history under both rules and report which flags change.
  - Live Chaos load predictions and prediction tracking use the same
    any-grip rule. They are frozen with the pilot; decide them separately.
- **Typed-in and planned loads are real loads** (decided 2026-12-10, during
  the freeze). Users are trusted to enter loads accurately. A typed-in load
  (`nominal_setting`) counts exactly like a measured one, and a rep saved at
  the planned load with nothing typed (`prescription_only`) counts at that
  load, with no down-weighting. Curve, coverage, ladder, warm-up, Analysis
  trends and session awards use them. Older rows with neither a provenance
  nor measured force stay out of Analysis trends, as before.
  - Why: an athlete without a Tindeq was stuck at one load and rep count for
    five sessions. The ladder judged every session incomplete, because only
    measured loads passed its evidence check, and the curve never learned
    from them.
  - A hand with no measured force on a grip skips the cold-start Peak Test,
    which needs a gauge.
  - Freeze check: the owner's history through 2026-12-02 gives identical
    engine, ladder and pilot recommendations every day from 2026-11-01, an
    identical pilot report (its yardstick label now reads curve model v2),
    and identical Analysis trends and session awards. The owner has no
    typed-in loads, and the one planned-load rep on record (2026-12-06) was
    an invalid failure.
  - Versions: curve, recommender and progression all moved to 2.
  - Still measured-only, by choice: the demonstrated-capacity floor, the
    recovery model, the volume and capacity experiments, and the research
    evaluators. They run in the background or only in research.
- **Return after a break** (decided 2026-12-10, during the freeze). After
  more than 30 days without training a grip (the curve's anchor window), the
  first session back does not continue any ladder from before the break. It
  runs the engine's chosen time at 4 reps, 5% under the curve, and its holds
  re-anchor the curve and restart the ladder.
  - Why: the app ignored breaks. A replay gave the same card after 45, 120
    and 365 days off, and the ladder still said "advance" after a year.
  - No detraining rate: pooled data held only 8 returns after more than four
    weeks off a grip (7 after 29–59 days, 1 after 60–119), too few to fit
    one. The step is the ladder's existing 5% recalibration.
  - The owner's returns (exploratory: 4 returns, 8 hand openers) ran −2% to
    −43% against the curve, median −10%. So 5% is a cautious minimum;
    revisit as returns accumulate.
  - Freeze check: identical ladders, loads and pilot choices every day from
    2026-11-01 to 2026-12-03. The owner had no 30-day break in that period.
  - Not changed: a hold length left untrained while the rest of the grip is
    trained keeps its old ladder. Owner's call (2026-12-10): training the
    other domains may maintain it; decide with more evidence.
  - Version: progression moved to 3.
- **Ladder pins respect demonstrated capacity** (decided 2026-12-10, during
  the freeze, pilot included). A pinned ladder load never sits below the
  best load recently held for this long or longer, the floor every other
  prescription already used. The peak-force ceiling still wins over it.
  - Why: one athlete's left-hand Power load was stuck at 8.6 lb for seven
    months. A 1.6 s false start set it, incomplete sessions kept it, and
    pulling 25–31 lb against it varied force by more than 10% between reps,
    so each new session was incomplete again. That hand had held 37.5 lb
    for 62 s. The new card: 37.5 / 44.3 lb.
  - Pilot effect, accepted by the owner: on the pilot days 87 of 1,118
    hand-day loads rose, by 0.7–7.9% (median 5.3%), from six ladders (Prime
    Power/Strength right 8.4 → 8.8 lb; Micro 160 s left 13.9 → 15.0 lb and
    right 14.1 → 15.2 lb; Crusher 220 s 28.4 / 29.5 → 29.8 lb; Micro 220 s
    right 13.9 → 14.1 lb). No ladder decision changed. Replayed on
    training-only history (warm-up pulls excluded, as in the app), which
    reproduces every stored plan. Record it when analysing block A.
  - Partly addresses "the ladder lags capacity" (post-pilot list); the 10%
    force-consistency rule that kept the session incomplete is unchanged.
  - Version: progression moved to 4.
- **Sparse grips take the population curve shape** (decided 2026-12-11,
  during the freeze; the pilot is unaffected). When a grip's fresh holds span
  less than a 2× range of durations, its prior is the endurance-tail power
  law (F ∝ T^-0.45, as three-exp amplitudes) scaled to those holds, instead
  of a free three-component fit.
  - Why: two holds near one duration can't identify three components, so a
    tie-break chose the shape. Moving one hand from 160.0 to 160.1 s moved
    the 70 s load between ~180 and ~11 kg. The warm-up ramp and the 220 s
    load (~1 kg) came from the same fit.
  - Evidence: forward-chained on pooled accounts (earlier days only), at the
    20 sparse first-session openers (5 accounts) the median error at the held
    duration fell 53% → 28%, mean 107% → 48%, misses beyond 2× 7 → 2. The
    guarded fit runs ~25% heavy at the median, mostly long holds predicted
    from short early sessions. From 2× to 3× the free fit was already as
    good, so the threshold stays at 2.
  - Owner's data: today's priors, pilot ladders and loads, baselines,
    improvement, volume response and awards are identical. Seven pre-pilot
    Analysis observations change (Micro 2026-04-23/25, Prime 2026-07-12).
  - Version: curve model moved to 3.
- **Grip priors lean on the population shape smoothly** (decided 2026-12-11,
  during the freeze; replaces the 2× cutoff above). Every grip prior is a
  three-component fit with a small ridge (λ = 0.01, in kg²) toward the
  population shape scaled to the grip's holds.
  - Why: the cutoff left a cliff. Holds at 150 and 299.9 s gave a 30 s load
    of 14 kg; at 300 s, 187 kg. Above 2× the free fit's tie-breaks remained.
    Two clusters of holds can't identify three components at any spacing, so
    a ridge that fades to zero at some range only moves the cliff (with a 4×
    fade, 100/380 s gave 9 kg and 100/420 s gave 62 kg). Any positive ridge
    makes the best fit unique, so it moves smoothly with the data.
  - Evidence: forward-chained on pooled accounts (6 accounts, 423 openers,
    earlier days only), accuracy at the held duration is unchanged (median
    error 9% vs 10%, mean 17%, same misses beyond 2×). Priors more than 2×
    off the population shape at 20 s fell from 2 to 0. Narrow-range grips
    (19 openers) tie at a mean error of 50%. λ of 0.005 and 0.02 gave the
    same results.
  - Owner's data: pilot ladders and pilot-card loads are identical from
    Nov 7 through Dec 10, block A included. Four block-B days change: Micro
    max strength left, Nov 5–6, 19.1 → 19.0 kg; Prime pilot card left,
    Nov 23–27, 3.5 → 3.4 kg. The pilot report changes only its curve-version
    label. Analysis improvement totals: Micro 26 → 27%, Crusher and Prime
    unchanged. Zone splits move up to 5 points (Micro power 45 → 40, strength
    25 → 28) because the April baseline sessions had few hold lengths. No
    observation since Nov 1 moves by more than 2 points.
  - Version: curve model moved to 4.
- **Outcome windows** after a session or block:
  - acute, days 2–7: fatigue, not adaptation; recorded but not learned from;
  - adaptation, days 8–21: fresh openers scored against the curve frozen
    before the session;
  - block response: change against the curve frozen at the start of the
    block, from standardized tests or fresh session openers.
- **Curve-evidence coverage** (the rings) asks whether there is current
  evidence across the curve. **Training exposure** asks whether a domain got
  enough stimulus, and counts qualifying later reps and sets. They are
  separate rules; the policy never schedules an opener only to refresh a
  ring.

## Curve fit after the pilot

Short holds (under 30 s) come in about 11% above the curve, and long holds
(150 s or more) about 10% below it. Source: leak-free, 186 openers from
2026-06-08 to 2026-12-02, one athlete.

- **Rejected (2026-12-03): fitting the fast and medium time constants.** The
  short-hold error moved from 10.9% to 10.1% and the gap stayed at +11%, even
  with the best constants chosen in hindsight. The chosen constants kept
  changing as data accumulated, so the data cannot pin them down.
- **Long end.** The same test helped Crusher's long end (error 28% → 9–16%)
  and hurt Micro's (8.2% → about 10%). That supports a per-grip or personal
  slow constant (Stage 1).
- **The gap predates the pilot.** By period: +12% April–May, +13%
  June–August, +5% September–November 1, +14% in block B. Within a fit,
  early short holds sit below the curve (Micro April–May 0.78–0.87 of it)
  and recent ones above it (1.05–1.27). The short end has grown, and a fit
  that weights all history equally lags behind it. Training, climbing and
  device versions all changed over that time, so the growth has no single
  attributable cause.
- **Candidates,** each through the gates:
  - a fit that resists outliers;
  - down-weighting old or outlier short holds;
  - recency weighting. In an exploratory run, a 60-day half-life cut the
    short-hold error to 9.7% but cost Micro's long end and Prime.
- **Carry-over hypothesis (Nathan, 2026-12-03).** Training long holds may
  raise short-hold strength, which would be a benefit of block B. The pilot
  measures this directly. Block B's short end changed −0.4% against the
  yardstick (90% range −79% to +43%), against −2.8% and −3.1% in the two
  coverage windows, so the effect is not yet detectable. Block A's
  first-week openers (also a rebound check) and the reverse pair will say
  more. Stage 2 estimates carry-over.

## Fatigue rating after the pilot

Idea (Nathan, 2026-12-07): learn what each athlete means by their fatigue
rating, instead of applying one fixed rate to everyone.

- **Today.** The plan card has a cookedness slider (0–10) and an explicit
  choice between "Keep recommended load" (the default) and "Adjust load
  accordingly". Adjusting applies a fixed 2.5% per point, never more than
  25% (`src/model/cookedScaling.js`).
- **Why the earlier learner was removed (September 2026).** It scaled loads
  by the rating before the pull, so a tired day could not be told apart
  from a lighter prescription. Most sessions were unrated, and the ratings
  filled in from the climb log were biased. It ran away.
- **What makes it learnable now.** The session stores the rating and the
  load choice. A rated session at the recommended load measures the rating
  cleanly, and an adjusted one records its cut.
- **First look (exploratory, one athlete).** Openers against the leak-free
  curve, adjusted for duration band, by rating:

  | Rating | Openers | Median vs curve |
  |---|---|---|
  | Not rated | 115 | +1% |
  | 0 | 49 | +1% |
  | 4–6 | 24 (8 days) | +5% |
  | 7–10 | 39 (14 days) | −7% |

  High ratings carry some signal, but much less than the fixed rate's −20%
  at 8, and middle ratings show none. The caveats are serious:
  - since 2026-09-26, only 1 of 55 sessions was rated beforehand;
  - many ratings were entered for the day after training, so they may
    describe the session rather than predict it.
- **Candidate design,** each part through the gates:
  1. Rate before the opener: one tap on the plan card.
  2. Learn each athlete's rating-to-opener relationship, starting from
     the fixed rate and taking over only after about 10 rated days spread
     across ratings. It must beat the fixed rate leak-free before it
     changes any load.
  3. Progression (frozen until 2027-01-24): a session rated tired that
     ends short repeats the rung instead of lowering the load, as an
     adjusted session already does.
  4. Compare against a measured readiness signal: the same-day warm-up
     Peak Test against recent bests. It needs no rating and may predict
     shortfalls better.

## Decision log

Before any further model change, every prescribed session stores the frozen
decision, so audits read it instead of reconstructing it:

- recommended grip, domain, duration, hand, load, reps and rest, and whether
  the ladder or the curve engine set them;
- the leading alternatives with their score terms;
- constraints that changed the result (caps, ladder rules, coverage);
- curve snapshot (time constants, amplitudes, anchor) and evidence cutoff;
- what the athlete selected and whether it overrode the recommendation;
- engine, policy and progression versions.

The completed workout and its measurements are already stored with the reps.

## Stages

Each stage is unlocked by evidence, not by date.

| Stage | Policy | Unlocked when |
|---|---|---|
| 0 (2026-11) | Coverage rotation, weakness signal as tiebreaker, density ladder | — |
| 1 | Coverage becomes a minimum-exposure guardrail; personal slow time constant | Decision log live; personal constant passes the gates above |
| 2 | Duration-to-duration carry-over estimated, with uncertainty | Emphasis-block protocol completed by at least two athletes |
| 3 | Maximize expected balanced gain per recovery day, with bounded exploration | Beats Stage 1 prospectively (below) |

The weakness signal ("below your curve") gains weight only after it predicts
a response: flagged gaps must close more when trained than when not.

**Stage 3 evaluation.** Alternating blocks still mix in carry-over and time
effects. When two candidate sessions are both safe and both satisfy the
minimum-exposure rules, choose between them at random and compare outcomes.
Athletes agree to this explicitly before it starts.

## Emphasis blocks

The protocol is written and fixed before anyone starts (pre-registration):

- within an athlete, A-B-B-A order where possible; across athletes,
  counterbalanced starting order;
- matched total workload between blocks as closely as practical;
- a defined maintenance dose for every domain outside the emphasis;
- measurements defined in advance and taken the same way in every block;
- 3–4 weeks as a pilot, 4–6 weeks per block once the protocol is proven;
- success and failure criteria stated in advance.

Planned question after the first pilot (Nathan, 2026-11-06): the pilot
trains fixed times per domain. If targeted training moves the curve more
than the current rotation, test next whether training at the exact duration
where the athlete underperforms the curve (a continuous target from the
residual) beats fixed domain times.

## Guardrails (never optimized away)

Minimum exposure in every domain including max strength; peak-force and
long-hold load caps; progression limits (+5% ladder steps, at most +20% after
an overshoot); recovery spacing; deloads.

## Scorecard

- **Outcome:** balanced-score growth per month, per athlete.
- **Instruments:** rep 1 within 0.8–1.25× target; held-out force error by
  duration; the recommendation audit (`npm run audit:recommendations`).
- **Guardrails:** whether athletes keep training.

Review monthly: rerun the scorecard against the last snapshot, adopt or
retire changes through the gates, and invite outside review of proposals.
Audit tooling, roadmap changes and production behavior go in separate
commits, because they carry different risk.

## Data

Accounts pool for model work with consent (CLAUDE.md, Supabase); analysis
keeps athletes separate and reports aggregates only; exports stay out of git.
A formal data policy follows as the user base grows.
