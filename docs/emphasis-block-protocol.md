# Emphasis-block pilot protocol

**Status:** v0.4, 2026-11-02. Phase 1 starts with one athlete (Nathan, A1)
on 2026-11-02; other athletes may join in 2027 if phase 1 looks promising.
Pre-registered for A1 when committed with the calendar below; after that,
changes need a dated note here (see `docs/model-roadmap.md`, "Emphasis
blocks").

v0.4 (per Nathan): no separate test weeks, because every session goes to
failure and so measures (see "Measurement"); blocks are 28 days of the
athlete's usual routine, and any grip may be trained on consecutive days.

2026-11-02, before any pilot session: the start moved from Tue Nov 3 to
Mon Nov 2 (the first calendar mislabeled Nov 3 as a Monday), so blocks run
Monday to Sunday, and the yardstick cutoff moved with it.

2026-11-06, after the Nov 2 and Nov 4 sessions: every grip uses one fixed
target time per domain (Power 20 s, Power-strength 70 s, Strength 115 s,
Strength-endurance 160 s, Endurance 220 s). The first two sessions used each
grip's ladder time, so Crusher's step 1 ran at 90 s rather than 115 s. A grip
whose ladder sat at another time (Crusher power 45 s, strength 90 s,
power-strength 50 s) restarts at the fixed time from the curve's load.

2026-11-06, before block A: block A's max-strength steps are 20 s holds, the
same session as its power steps, so the short-end block trains 20 s, 70 s
and maintenance holds. A rotation block R (the app's regular
recommendations, 28 days) follows block A, so focused and rotational
training are compared under the same conditions rather than against the
pre-pilot coverage windows, which differ in season and in training history.
A small change to the Micro device between Oct 14 and Nov 4 needs no
adjustment (per A1).

## Question

For each athlete, how do four weeks emphasizing the **short end** of the
force-duration curve and four weeks emphasizing the **long end** change peak
force, force at short, middle and long durations, and the balanced score?
How much of each emphasis carries over to the durations it did not train?
This is the duration-to-duration carry-over the recommender needs (roadmap,
Stage 2). And how do these changes compare with growth under the coverage
rotation the app used before the pilot?

**What is compared:** two realistic programs over **the same 28 days of the
athlete's usual routine**, with the pre-pilot coverage rotation as a
reference. They differ naturally in force, duration and fatigue; time under
tension and load × duration are recorded, not matched.

This round is a **pilot**: it estimates effect sizes and tests whether the
routine is workable. It does not need to confirm any physiological
hypothesis.

## What we estimate (stated before data)

1. **Specificity:** the change at each duration in each block.
2. **Carry-over:** how the short-end change relates to the long-end change
   in each block, reported as both changes with uncertainty, not as a ratio
   (a ratio is unstable when one change is near zero).
3. **Max carry-over:** peak-force change in each block, as its own outcome.
4. **Whole curve:** balanced-score change in each block. No direction is
   predicted.
5. **Focused against rotation:** each end's change and the balanced-score
   change in the emphasis blocks beside the rotation block. A1's
   hypothesis, stated before block R: focused training moves the curve more
   than rotation. If it holds, the next question is whether training at the
   durations with the largest expected gain beats fixed times
   (docs/model-roadmap.md).

## Design

- **Blocks.** A = short end (max strength, power, power-strength: targets
  under 90 s). B = long end (strength, strength-endurance, endurance:
  targets of 90 s and up). Each block lasts 28 days; block 2 follows
  block 1 directly.
- **Order.** Two blocks per athlete, order drawn at random, roughly half
  starting each way. An athlete may later run the reverse pair for a
  within-person A-B-B-A answer.
- **Phase 1 (one athlete).** With no one to balance across, the reverse
  pair matters more. A1 runs B-A, then the rotation block R, and decides at
  the end of block R whether to run the reverse pair (A-B). Athletes joining
  later get their own start and a balanced random order.
- **Rotation block.** 28 days of the app's regular recommendations on every
  grip, with the same measurement and background record; pilot mode shows
  no steps.
- **Grips.** All of the athlete's grips follow the block emphasis, and each
  is analyzed separately, so a grip that falls short of its dose yields less
  data, not a biased comparison. A1: Micro (primary, about two sessions a
  week), Crusher and Prime (target about one a week each; A1 is building
  consistency on both). Including every grip also keeps an unchanged grip
  from feeding the other end of the curve into shared forearm muscles. All
  grips switch emphasis on the same date.

## Block dose

Finger training follows every climbing session, and any grip may be trained
on consecutive days. The app advances the emphasis cycle once per
**grip-day** (one grip trained on one local date). Two sessions on the
same grip that day use the same step and add two sessions of exposure.
The report tracks both counts and flags a difference of more than 25%
in mean weekly session count between blocks. See the December 13 note
for the difference from the original description.

**Micro (A1's primary grip, about two sessions a week):**

| # | Block A (short end) | Block B (long end) |
|---|---|---|
| 1 | Max strength | Strength (115 s) |
| 2 | Power (20 s) | Strength-endurance (160 s) |
| 3 | Power-strength (70 s) | Endurance (220 s) |
| 4 | Maintenance: strength (115 s) | Maintenance: power (20 s) |
| 5 | Max strength | Strength |
| 6 | Power | Strength-endurance |
| 7 | Power-strength | Endurance |
| 8 | Maintenance: endurance (220 s) | Maintenance: power-strength (70 s) |

**Crusher and Prime (target about one session a week each):**

| # | Block A (short end) | Block B (long end) |
|---|---|---|
| 1 | Max strength | Strength (115 s) |
| 2 | Power (20 s) | Strength-endurance (160 s) |
| 3 | Power-strength (70 s) | Endurance (220 s) |
| 4 | Maintenance: strength (115 s) | Maintenance: power (20 s) |

- Block A's max-strength steps are 20 s holds: the same session, ladder and
  reps as its power steps (dated note above).
- One set per session; no optional extra sets. Every grip uses the target
  time in the table. Loads and reps come from the density ladder when its
  pinned time is that target; otherwise the session restarts at the target
  from the curve's load, and the ladder re-pins there.
- 2026-11-30, second sets: in block B, A1 added a second set to five Micro
  sessions (Nov 10, 16, 22, 27 and 29); Crusher and Prime stayed at one set.
  To keep the blocks comparable, block A follows the same practice (A1). Set
  1's opener is unaffected; the extra sets count as exposure and background
  load.
- **Warm-up Peak Tests** continue unchanged (A1 runs them on Crusher and
  Micro at essentially every warm-up, before climbing), so max exposure is
  identical across blocks; their frequency is recorded. Block A adds
  max-strength *training sessions* on top of that routine.
- **No concurrent reference.** With every grip in the blocks, nothing stays
  on the normal rotation alongside them; the rotation block R that follows
  is the same-conditions comparison, and the reverse pair handles time
  trends.
- **Low dose:** a block with fewer than 6 Micro sessions is flagged; blocks
  are never extended. Crusher or Prime sessions below target are recorded as
  reduced dose for that grip.

## Measurement

Every session is to failure, so the blocks measure themselves:

- **Session openers.** The standard analysis uses the eligible opener
  (set 1, rep 1) of the first training session that day for each grip and
  hand. It records days since the grip's previous training day. A separate
  analysis checks how the results change when rested later sessions count.
- **Peak force.** The warm-up Peak Tests, before climbing, on almost every
  climbing day.
- **Yardstick.** Each grip and hand is scored against its curve **frozen at
  the start of the pilot**: fit on all fresh openers before 2026-11-02 at
  curve model version 1, so it is reproducible from the data. Each opener is
  read as a percentage above or below the yardstick at its duration. The
  yardstick's own shape errors stay constant through the pilot, so they
  largely cancel when the same duration is compared over time.
- **Fixed-load checks.** The ladder can repeat a prescription within a
  block (for Micro, cycle steps 1 and 5, 2 and 6, 3 and 7). Compare the
  recorded forces before interpreting a change in time to failure as a
  fixed-load result. The December 13 note defines the reporting tolerance.
- **Both ends in every block.** The maintenance sessions cover the other
  end of the curve, and the Peak Tests cover max.
- **Trade-off accepted:** there is no fixed-load before-and-after across
  blocks; comparisons across blocks go through the frozen yardstick.

## Background load

Recorded weekly and compared between blocks: finger-training sessions and
their time under tension and load × duration on every grip, climbing
sessions with duration, RPE and main style (endurance or bouldering), trips
and unusual workload. If weekly
background load differs by more than 25% between blocks, the pair is flagged
as contextually mismatched.

**Equipment:** any change to a grip device (for example a new printed Micro
or Crusher version) is recorded with its date. Force from different devices
is not directly comparable, so a window that spans a change is flagged
unless the athlete judges the change negligible (the Micro, Oct 14 to Nov 4).

## Outcomes and analysis

Per athlete (pseudonymous) and pooled; descriptive; aggregates only.

- **Primary:**
  - peak-force change across each block, from the warm-up Peak Tests;
  - change at each duration against the frozen yardstick, from the
    session openers (emphasized and maintenance durations);
  - balanced-score change: the curve refit on each block's openers and Peak
    Tests (with the yardstick's shape as prior), compared with the curve at
    the start of that block.
- **Model-free check:** the fixed-load changes in time to failure from the
  ladder's repeated sessions.
- **Coverage reference:** the same measurements (openers against the same
  frozen yardstick, fixed-load repeats, Peak Tests) over the coverage
  training before the pilot, in two windows of about four weeks since
  2026-09-10, when force-based failure began (earlier holds ended on release
  and are not comparable). Each block's change at each duration is set
  beside the change at that duration in those windows. Growth slows as an
  athlete gets stronger, so this reference probably favors the past; it also
  shows how much a four-week window moves without an emphasis.
- **Secondary:** shape-specific change after subtracting the athlete's
  overall balanced-score change.
- 2026-11-30, rebound check: block A follows block B directly, with no
  recovery week (A1 expects the shorter holds to be lighter). Recovery from
  block B's fatigue would read as block A gains, so block A's first week of
  Peak Tests and openers is also reported separately. The reverse pair (A-B)
  would separate order effects.
- Hands weigh equally; each grip is reported separately.
- **Days since the grip's last session** is a covariate for each opener.
- **Same-day climbing** is a covariate. Nathan's history cannot estimate it
  yet: climbing was logged on only 24 of 51 training days, the logged days
  were all hard (scores 5.0–9.6 of 10), and within them no dose-response was
  detectable (−0.4% per point, 90% range −3.1% to +4.0%; 2026-11-01). So
  every climbing session is logged during the pilot, and the adjustment is
  estimated from pilot data.
- **Noise.** Historical variation of comparable fresh openers is reported as
  context. Individual effect sizes carry uncertainty; pooled results are
  descriptive, not confirmatory.

## Model freeze

From the start of block 1 to the end of block R, the production curve,
recommender and progression versions stay fixed (urgent fixes excepted and
logged). The decision log's version stamps verify this.

2026-11-05, rep recording (curve, recommender and progression unchanged):
an optional Redo replaces the last rep in its slot and keeps the disputed
attempt as recorded work, excluded from capacity and recovery evidence.
When the app confirms a failure while the Tindeq still reads load, it asks
"Still holding?" at once, and Continue keeps the original clock. Prompted by
Prime L rep 3 on 2026-11-04: early settling dips confirmed a failure at
5.9 s, credited 1.3 s, while the hold continued above target for about 15 s.

2026-11-06, failure detection (policy v12): a force loss is confirmed only
when force spent at least 75% of the confirmation window below the failure
boundary. In a replay of stored detector runs across all athletes, the
detector had called 8 failures while the athlete was still loading; only that
Nov 4 Prime rep fell below 75% (65%), and the rest were 82–100% below. Holds
ended by a release, which is most of them, are unaffected.

2026-11-30, hang screen (block A day 1, before its first session): during a
hang the screen now shows which rep is running. From rep 2 on, it also shows
that rep's time in the previous comparable session, as a cue to keep hanging
on. Set 1 rep 1, the opener the blocks are measured on, is shown exactly as
in block B. Later reps may run longer with the cue. The density ladder reads
the last rep, so block A's dose may progress slightly faster than block B's.
This is recorded as a change in conditions for later reps only.

## Missed training

Sessions missed for any reason (illness, schedule, or anything unexpected)
are recorded with the workload change, and the block is marked modified or
incomplete under the low-dose rule. Missed work is never made up with extra
volume later. These devices have a 2.5-year injury-free record for A1, so
injury is not expected; if anything does come up, the athlete's judgment
overrides the protocol and the event is recorded.

## Participant information (to share before anyone starts)

- This is an experimental training protocol among friends, not medical care.
- Data analyzed: your reps (force, duration, load), climbing and workout
  logs, and the app's decision records.
- Results are pseudonymous; your data may also be pooled to improve the
  app's model for everyone.
- You never have to follow a recommendation that feels wrong to you.
- You can withdraw at any time; tell Nathan, and your data stops being used
  for the pilot.
- Connect the Tindeq for every finger session, on every grip, and log your
  climbing sessions in the app.

## Pilot success

**Phase 1 (A1):** three interpretable blocks (B, A, R) with Micro trained at
its usual frequency in each; estimates at both ends of the curve and for
peak force; documented background load and deviations; and enough signal to
decide whether to run the reverse pair and to invite others.

**Full pilot:**

- At least three athletes complete two interpretable blocks.
- The primary grip is trained at its usual frequency in both blocks.
- Peak-force and per-duration effect estimates can be calculated.
- Background workload and deviations are documented.
- The data suffice to design a better-powered confirmation round.

## App and analysis work

- **Pilot mode** (joined on the Research page): the plan card shows each
  grip's next cycle step with a small "Pilot · Long end · day 5 of 28"
  label. Steps count the grip's earlier training days in the block, so a
  step holds for the whole day. The density ladder still sets load and reps
  for domains trained before; a new domain starts from the curve at its
  reference duration.
- **Decision log (v2):** the recommender's own pick stays the logged
  recommendation, with every domain's best alternative; the pilot step is
  recorded beside it, and choosing another session is logged as an
  override of the step. Peak Tests are identified by their protocol tag and
  date, so they need no decision record.
- **Offline (built 2026-11-06):** `npm run pilot:analysis -- <export.json>`
  (src/model/pilotAnalysis.js) reports the frozen yardstick, every opener
  against it, the change at each end of the curve per window (coverage
  reference and blocks; within grip and hand, with a 90% day-bootstrap
  range), the warm-up Peak Test trend (daily maximum per grip and hand),
  repeated prescriptions and measured matches, the whole-curve refit,
  training exposure, and weekly background load with the 25% flag. Exports
  stay in `scripts/data/` (ignored).
- **Opener-rule check (2026-11-30, analysis v2):** the report also shows the
  ends and whole-curve results under the two opener rules agreed for after
  the pilot (docs/model-roadmap.md, Measurement): rested later sessions and
  the best rep of 12 s or less. Points are scored against the same frozen
  yardstick, and every changed point is listed. The pilot's own measurement
  is unchanged.

### 2026-12-11 · Offline reporting clarification, analysis v3

The analysis code called the openers-only level relative to the original
pre-pilot yardstick a change. That level can stay positive across several
blocks even when the athlete has stopped improving. The existing JSON
`balanced` values retain their meaning and the report now names the
reference explicitly. The separate peak and duration trends remain intact.
The report distinguishes the protocol curve version from the version of the
code used to recompute the yardstick. Confirm the fitted values against the
archived v1 analysis on the same export before interpreting them.

The original primary outcome describes the start curve and Peak Tests but
leaves their exact combination unspecified. **No primary endpoint has been
redefined.** The following offline comparison is exploratory. It records
those choices explicitly while the pilot is underway. It was developed
after block B and must be labeled that way in any later write-up.

- `block_comparison` version 1 estimates the starting level from the
  immediately preceding 28 days. It compares that estimate with the fit
  across the closed block. It estimates a difference between periods.
  The result does not measure instantaneous day-one to day-28 growth.
  Withholding open blocks prevents comparison of an incomplete window
  with a full one. The coverage reference windows retain their existing
  analysis only.
- Both windows use the same frozen per-hand prior, three-exponential fit,
  shrinkage of 100 divided by point count, and balanced six-duration score.
  Require two opening days per window on comparable recording intervals,
  a yardstick, and the same grip and hand. Report each grip separately.
  Combine available paired hands by geometric mean with equal weight,
  identifying the hands included for each estimate. Check that hands match
  before comparing estimates.
- Fit openers alone and again with Peak Tests. For the latter, take the
  best valid v2 warm-up peak per day per grip and hand. Average the daily
  maxima in each window and give the average one observation at the
  model's instantaneous maximum, F(0). This keeps repeated tests from
  increasing the weight of the peak term. Standalone and interrupted
  tests are excluded from this check. If either window has no qualifying
  peak, withhold the paired peak estimate. Peak rows never become timed
  failure holds or change live evidence.
- Day counts and exclusion reasons accompany the comparison. Differing
  exercise durations, measurement coverage, and training loads can still
  move a fitted score. Review the existing independent peak trends,
  fixed-load repeats, exposure and background flags alongside it.
- The inclusive `--as-of YYYY-MM-DD` cutoff now filters reps, activities and
  workouts before analysis. Use the date through which collection is
  complete. Otherwise the latest record date is used. A closed calendar
  interval does not establish that every workout was logged.

This clarification changes no training decision, stored record, prescribed
load, progression step, measurement rule or pre-registered calendar.

### 2026-12-13 · Offline reporting corrections, analysis v4

The original dose description said that each session advanced the cycle.
The app has always counted earlier grip-days within the block. Keep that
sequence through the pilot, including the switch to regular rotation on
December 28. Repeated sessions still contribute work. Where a session ID
is missing, use its start timestamp. Older rows with neither identifier
share one session per grip-day and may undercount sessions.

Check each window's `decisions` against the intended freeze. The report
counts sessions by recorded curve, progression and recommender version.
It also counts overrides, ladder floors and missing decisions. Missing
stamps cannot establish adherence. Older decision logs could attribute
several bounds to one adjustment. Use decision log v3's individual stages
to explain new adjustments and leave earlier attributions uncertain.

- The inclusive cutoff determines which windows have closed. Open windows
  show observation dates and counts. Full-window trends, openers-only
  levels and the alternative opener estimates wait until close. Closed
  trends still scale the fitted rate to the calendar window, so check
  the observed span. Weekly means and the 25% flag use complete Monday
  through Sunday weeks only. Partial weeks remain visible in the JSON.
- Primary and exploratory peak comparisons both use valid v2 warm-up
  peaks. Standalone tests are excluded.
- `repeated_prescriptions` compares the last and first eligible opener
  on different dates at the same planned load, grip, hand and target
  duration within a window. Manual History entries have no app plan.
  The `fixed_load` subset requires matching setup IDs, no recorded
  override and two measured forces each within 5% of plan, with the last
  within 5% of the first. This descriptive tolerance was chosen during
  the pilot. Missing setup IDs cannot establish equipment continuity.
- Rebuild the pre-pilot yardstick using eligibility at `84c1000`. Typed
  settings and accepted plans affect ordering but are excluded from
  interval selection and fitting **for this reference only**. The v1
  regression uses synthetic data. For each athlete, compare against the
  original archived v1 report or its `yardstick` object with
  `--yardstick <archive.json>`. A mismatch in cutoff, protocol version,
  grips, hands, sample counts, coefficients or balanced scores stops the
  report. Without an archive, the result is explicitly unverified.
  Check `uncertain_hand_days` when exporting again. Omitting start times
  can change which opening holds qualify even when every ID is present.
  Keep measured start times, session IDs and recording details in the
  export. Never use upload times to fill missing starts.
- Count retained attempts once in exposure and weekly load totals. An
  earlier attempt with a missing load contributes its recorded duration
  only. It cannot supply independent fresh capacity.
- Keep the previous reports and corrected JSON side by side with their
  respective analysis versions and the same data cutoff. Use one athlete
  per export across reps, activities and workouts. Mixed or partial
  account labels stop the report. Check fully unlabelled exports at source.

## Calendar

**A1 (Nathan).** All grips in the blocks: Micro (primary), Crusher and
Prime. No travel planned.

- Random draw, 2026-11-02T03:00:38Z (node:crypto randomInt(2), one draw
  each): block order **B-A** (long end first). The same draw set a test
  order (peak, 30 s, 115 s, 220 s) that v0.4 no longer uses.
- Block 1 (B, long end): Mon 2026-11-02 to Sun 2026-11-29. Includes
  Thanksgiving. It falls in A1's endurance climbing season (noted
  2026-11-02, after the draw), which adds long-end stimulus to block B,
  and to block A if the season continues. Climbing style is part of the
  background record, and the reverse pair separates season from emphasis.
- Block 2 (A, short end): Mon 2026-11-30 to Sun 2026-12-27. Includes
  Christmas.
- Block 3 (R, rotation): Mon 2026-12-28 to Sun 2027-01-24, the app's
  regular recommendations. Includes New Year.
- Decision point, about Jan 25: run the reverse pair (A-B), invite other
  athletes, and ship model changes held by the freeze.

Other athletes: to be added with their own start, draw and dates.
