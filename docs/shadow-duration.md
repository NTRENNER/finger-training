# Offline duration study 1

The [current-curve checkpoint](prediction-review.md#december-13-2026--current-curve-checkpoint)
and offline forecast report share the opening-session rules. Use explicit
forecast or decision stamps first. Only the offline report can look up an
unstamped historical build. Keep unresolved and conflicting versions separate.

This protocol is exploratory. It has no browser import, database connection, training effect or influence on the frozen pilot. Use recorded local dates, separate accounts before fitting and give each athlete-day equal weight. Historical exports can contain edits and incomplete early histories. A first recorded day may be well into training. Never count replay toward prospective confirmation.

## Hypotheses and rejection rules, set before scoring

1. In an athlete’s regular measured openers, having three or more earlier same-hand, same-grip days within a factor of 1.25 of the planned band’s reference duration in the preceding 90 days predicts smaller v4 errors. Compare with other openers that also have at least three recent training days for that hand and grip. Record the source of nearby evidence. The thresholds are research choices, not a confidence scale.
2. Compare the nearby day count with the simpler recent day count. Within athlete, grip, hand and planned band, compare distinct days when exactly one miss exceeded 20% absolute force error. How often does the smaller count identify the larger miss? Award half credit for ties, then weight each comparable stratum equally. Pairs share observations. Never interpret their count as a sample of independent trials. If nearby counts do not rank misses better, or the supported group lacks lower average error, do not adopt this rule. With fewer than three athletes contributing comparable pairs, report the test as inconclusive regardless of direction.
3. Does allowing the grip prior to adapt add value? Compare v4 against the least-squares scaled population shape at the grip step only. Preserve the athlete’s hand fit, amplitude anchor and all upstream measurement rules. Compare raw curves before prescription safeguards. A lower mean absolute percentage force error is required, with no worse 90th percentile and no loss of coverage. Check individual duration bands for harm above one percentage point whenever an athlete has at least 20 scored days. Mixed results keep v4. No release decision from this study.

## Population and measures

Use the first opening hold of the first session for that grip and hand on a date. Determine session order before quality or set filters. Require ordinary measured efforts to failure with a complete signal, an eligible interval and a planned duration of at least 12 seconds. Analyze older measurements with missing failure documentation separately. Prior fitting retains eligible manual and accepted settings. Never treat them as measured force. Separate zero, one, two to four, and five or more prior days. Count unavailable forecasts, including first attempts. Keep planned and observed zones distinct.

For every paired hold read both frozen curves at the observed duration on the stored curve’s recording basis. Add acquisition time only when needed and documented. Calculate absolute percentage error relative to measured average force. Average within each athlete-day, then across days. For the 90th percentile give each opener an equal share of its day’s weight. Also report signed and absolute kg error, and the share over 20%. An early valid miss counts. Report absolute seconds separately at a recorded planned load within 10% of measured force, only when both curves cross that load within 1–600 seconds. A historical target is a proxy for the plan. Timing is never inferred from the measured weight.

A forward-looking confirmation would need at least four weeks and 20 fresh openers per athlete, whichever is later, with forecasts recorded in advance (see Advance forecasts). Require further independent evidence before reviewing any change. A forecast scored against one hold cannot establish causality or tell us how long the athlete would have held another weight.

## Running the scripts

Use the repository’s Node 22.19 runtime. No new dependencies. The commands below assume the repository root and a private JSON export in the ignored scripts/data directory. Use an array of rep rows or an object containing a reps array. Run with the athlete’s recorded local calendar. The retrospective command takes a labelled export with a user_id on each rep. Use --single-athlete only after confirming that a file without identifiers belongs to one person.

```sh
npm run test:shadow
node --no-warnings scripts/shadow/cli.mjs replay scripts/data/pool.json
node --no-warnings scripts/shadow/cli.mjs replay scripts/data/one.json --single-athlete
node --no-warnings scripts/shadow/cli.mjs stability scripts/data/pool.json 2026-12-12
```

Always check the input dates and time zone before running. A missing curve is reported as uncovered. Earlier sessions still establish order if work was interrupted or only a later set remains. Historical plans use prescribed_load_kg when available. Typed nominal times are a separate descriptive check at the entered setting. Small and empty cells can appear in local output. Share only aggregate findings, never the input or detailed JSON.

The stability command uses the last available history strictly before its date argument. For each available grip and hand it refits v4 after dropping each contributing day separately. A day counts if either hand provided an eligible opener on that grip, since both inform the grip prior. The second check preserves the latest day for that hand while dropping each other contributing date. A third check adds 0.1 s to one eligible opener at a time. Each curve contributes its largest comparable absolute change per duration. Summaries report median and maximum across curves. Track vanished curves and changes of recording basis separately. When no eligible omission leaves a comparable curve, the change is unavailable. Unrelated training days cannot contribute a zero. On the December 11 export, keeping the latest day at 220 s left 22 comparable curves. Their median largest change was 0.36%, correcting the earlier 0.13% across 26 curves. Allowing the latest day to be removed still gave 12.47% across 26 curves. This is sensitivity of raw force estimates. Actual bounded loads, warm-ups and individual training outcomes are outside this calculation.

## Advance forecasts

The replay scores history only. A forward-looking test needs curves recorded before each workout and scored afterwards against untouched outcomes. The app already records them for its own curve and one challenger (see Stored forecasts), so a candidate is confirmed forward by putting it in the challenger slot. A manual daily lock tool was drafted alongside this study and left out: it needed an export and a lock before every training day, and any later app commit or History edit voided earlier locks.

## Stored forecasts

The app already records advance forecasts. At session start it freezes its own curve and a challenger curve (`established-recent-v2`, see adaptive-capacity-experiment.md) into the opener's `force_recording.prediction_check`, using only earlier days. After the hold it reads both at the duration actually held. The forecasts command scores those records:

```sh
node --no-warnings scripts/shadow/cli.mjs forecasts scripts/data/pool.json
```

Use a complete labelled export with the full `force_recording` on each opener. Keep interrupted attempts, optional sets, later sessions and work without saved forecasts so the first session can be identified correctly. The app's own rules decide what counts, including the check that nothing about the hold was edited afterwards. Accounts stay separate and each athlete-day gets one vote. Later-rep recovery forecasts are a separate experiment and are ignored here. The app scores its curve only from five earlier days on that grip and hand, so new athletes' first days are counted as not ready, not scored. Forecasts record the build, not the curve version, so the command reads the version from git and reports unversioned or unknown builds as such.

The version 2 report scores the opening rep of the first session per athlete, day, grip and hand. It excludes targets below 12 seconds, later sessions and uncertain session order. An earlier interrupted session still counts as work. The `app`, `challenger` and timing summaries include a `curve` breakdown by the app version that generated each forecast. Compare v4 with its challenger on the same paired records in `challenger.curve.v4` and `timing.challenger.curve.v4`. Unknown builds remain separate. App-only timing allows 10% deviation from planned load, paired timing allows 5%. The `allSessions` totals preserve the original descriptive comparison. The saved forecast count does not measure coverage of all workouts.

On the September 26 to December 11 data, six of the 154 previously scored holds were later sessions. Using the 148 fresh openers gave mean absolute percentage force errors of 15.78% for the app and 12.04% for the challenger. The 102 comparable time predictions had mean absolute errors of 37.5 s and 28.7 s respectively. None of these were v4 forecasts.

### Original all-session comparison, December 12, 2026

Of 222 opener forecasts from six accounts, September 26 to December 11, 154 were scored: three athletes over 41 athlete-days. 42 were unscored because the app's curve wasn't ready yet, 14 holds were unmeasured or interrupted, seven came from an older experiment version and five were edited after the hold.

| Measure | App curve | Challenger | Its established curve alone |
|---|---:|---:|---:|
| Mean absolute percentage force error | 15.89% | 11.99% | 12.15% |
| 90th percentile | 34.58% | 24.80% | 25.47% |
| Share over 20% | 33.3% | 19.1% | 19.1% |
| Mean absolute time error at the planned load, 107 holds | 37.3 s | 28.3 s | |

Checked separately: the challenger was better for each athlete (1.4 to 5.1 percentage points), in both halves of the period (5.6 and 2.7 points) and with any one athlete omitted (2.3 to 5.1 points). The established curve alone captured most of the gain. Its recency-weighted fit can include the opening rep of later sessions on earlier dates. The fresh scoring filter applies to outcomes and preserves the original model inputs. The app curve rescales to the most recent opener instead. The app curve in these records is not v4: 36 forecasts came from unversioned builds before November 1 (23.0% error), 112 from v1 (13.1%) and six from v3. v4 forecasts start December 12. This is a lead for the post-pilot review, not a decision: replay the challenger against v4 on history, and keep collecting forecasts against v4.

## Challenger replay

`replay EXPORT --control challenger` swaps the fixed grip shape for the app's background challenger (`established-recent-v2`), built exactly as the app builds it before each opener; `--control established` uses its established curve alone. v4, the openers, the measures and the reports are unchanged. The challenger needs five earlier days, so openers with fewer are reported as missing a curve. This history has already been looked at (see adaptive-capacity-experiment.md), so the replay is exploratory. Apply hypothesis 3's rule: lower mean error, no worse 90th percentile, no band harm above one point for an athlete with 20 scored days. Mixed results keep v4.

### First run, December 12, 2026

The replay rebuilt 151 of 163 stored challenger curves to floating-point precision and 8 more within 0.5%. On the 148 openers both scored, it reproduced the stored errors (app curve and v4 16.0%, challenger 12.0%). Pooled export through December 10: 201 verified openers, 161 with both curves, three athletes over 49 athlete-days. v4 had a curve for 29 openers the challenger couldn't cover.

| Measure | v4 | Challenger | Established curve alone |
|---|---:|---:|---:|
| Mean absolute percentage force error | 21.26% | 14.26% | 14.38% |
| 90th percentile | 38.32% | 29.37% | 29.40% |
| Share over 20% | 38.2% | 21.4% | 21.4% |
| Mean absolute time error at comparable recorded loads, 138 holds | 44.7 s | 34.5 s | 34.6 s |

Checked separately: the challenger's advantage was 5.2 to 10.2 points for each athlete and 5.3 to 9.1 with any one omitted, but 12.5 points in the first half of the period and 2.9 in the second. It came from short and mid holds, most of all on Micro (2 misses over 30% against 13). On Crusher both had 10 misses over 30%. In the endurance band it was worse for two of three athletes (3.4 and 3.6 points; 90th percentile 41% against 31%), and both curves predicted more force than was held on long holds. The band-harm check flags the athlete with 20 scored days, so the result is mixed: keep v4. The models differ in evidence selection, weighting and anchoring. The latest-opener adjustment is tested in isolation below (see Anchor replay); check the long end separately.

## Anchor replay

v4 rescales its fitted curve so it passes through the most recent opening hold in the last 30 days. Two controls change only that step. `--control unanchored` is v4's own fit at scale 1. `--control anchored_challenger` is the challenger rescaled through the same opener v4 anchors to, compared with `--control challenger` on the same openers. When v4 has no opener to anchor to, neither curve is rescaled.

Rule, set before scoring: the anchor helps a curve if it lowers mean error with no worse 90th percentile and no band harm above one point for an athlete with 20 scored days. It harms the curve if the reverse holds. Anything else is mixed. This history has been looked at before, so the result is exploratory, and any change still needs forward evidence.

### First run, December 12, 2026

Same pooled export as the challenger replay, through December 10.

| Measure | v4 | v4 without anchor |
|---|---:|---:|
| Mean absolute percentage force error, 190 openers, five athletes, 58 athlete-days | 21.48% | 15.25% |
| 90th percentile | 38.88% | 34.56% |
| Share over 20% | 36.9% | 18.8% |
| Mean absolute time error at comparable recorded loads, 156 holds | 51.6 s | 40.5 s |

| Measure | Challenger | Challenger with anchor |
|---|---:|---:|
| Mean absolute percentage force error, 161 openers, three athletes, 49 athlete-days | 14.26% | 20.67% |
| 90th percentile | 29.37% | 36.84% |
| Share over 20% | 21.4% | 35.3% |
| Mean absolute time error at comparable recorded loads, 138 holds | 34.5 s | 44.8 s |

Checked separately: without the anchor, v4 was better for the three athletes with ten or more days (1.8 to 13.6 points) and slightly worse for two with two days each (1.4 and 1.9). It was 3.2 to 7.8 points better with any one athlete omitted, and 11.7 and 2.4 points better in the two halves of the period. Adding the anchor made the challenger worse for every athlete (4.2 to 10.4 points) and in both halves (12.1 and 2.1).

The cost comes from carrying one hold's level to other durations. When the anchoring hold was in the same zone as the hold forecast, v4 scored about the same with and without it (15.6% and 15.0%, 38 openers). When it was in another zone, v4 scored 21.2% with it and 14.5% without (148 openers). The unanchored curve was better at every anchor age, including anchors 0–2 days old. Endurance is the exception in both models. On long holds, where every curve predicts more force than was held, the anchor lowered the error: v4 19.9% with it and 22.2% without, the challenger 14.2% with it and 15.6% without. For the athlete with 20 scored days, endurance was worse without the anchor, by 6.9 points for v4 and 3.7 for the challenger. By the rule both contrasts are therefore mixed: keep v4.

On the same 161 openers, v4 without the anchor scored 13.53% and the challenger 14.26% (90th percentile 25.2% and 29.4%). The anchor accounts for nearly all of the gap between them. Evidence selection and weighting mattered mainly at the long end (endurance 18.1% against 15.6%).

The stored advance forecasts agree. On the 142 fresh openers in the complete export, dividing out the stored scale lowered the app curve's error from 15.92% to 11.47% (90th percentile 37.1% to 24.6%). The challenger scored 12.07% on the same openers. The drop held for unversioned builds (23.0% to 15.4%) and for v1 (12.9% to 9.8%), and endurance was again worse without the anchor (13.3% to 14.8%). These forecasts came from v1 and earlier curves, not v4.

Earlier anchor tests (scripts/anchor-backtest.md and later scratch re-tests) scored bounded loads, and every alternative came within about a point of the current anchor. The demonstrated floor and the caps absorb much of the anchor's effect there. This replay scores raw curves, which drive the forecasts, the chart and the curve award. Recheck bounded loads before changing anything.

Post-pilot candidate: stop rescaling across zones, treat the long end separately, and confirm forward by putting v4 without the anchor in the challenger slot. v4 without the anchor has no other way to follow a change in strength, so a longer history may show it lagging.

### Bounded loads

`--bounded` scores the loads the app would recommend instead of the raw curves: each arm's load for the duration actually held, after the demonstrated-capacity floor, the peak cap, the endurance ceiling and the extrapolation floor. v4 uses `prescription()` itself. v4 without the anchor uses the same fit and the same bounds at scale 1. The challenger uses the bounds the app applies to its planned recommendation, including the revised floor. Ladder pins and session adjustments are outside this check. Timing is not scored in this mode.

The earlier anchor backtest (scripts/anchor-backtest.md) scored prescriptions against the load used at rep 1. That load is usually the one the app recommended, which favours the anchor the app already had. Scoring at the held duration avoids that.

Rule, set before scoring: the same as for raw curves.

#### First run, December 12, 2026

Same export. Bounded v4 matched `prescription()` on all 190 openers.

| Bounded loads | v4 | v4 without anchor |
|---|---:|---:|
| Mean absolute percentage force error, 190 openers, five athletes, 58 athlete-days | 22.98% | 22.67% |
| 90th percentile | 64.29% | 59.88% |
| Share over 20% | 27.4% | 22.6% |

| Bounded loads | Challenger | Challenger with anchor |
|---|---:|---:|
| Mean absolute percentage force error, 159 openers, three athletes, 48 athlete-days | 12.75% | 12.72% |
| 90th percentile | 27.14% | 30.88% |
| Share over 20% | 18.6% | 20.1% |

The bounds absorb most of the anchor's effect. They moved v4's load on 89 of 190 openers, mostly upward. The floor set both loads on 47 openers, and 53 loads were identical with and without the anchor. Without the anchor, v4 was 0 to 0.6 points better with any one athlete omitted and in both halves (0.6 and 0.1). Per athlete the change ranged from 1.1 points better to 3.4 points worse, the worst for an athlete with two days. Short holds improved without the anchor (power 28.7% to 26.8%, power-strength 14.1% to 12.0%). Endurance got worse (27.3% to 31.0%, and 9.8 points for the athlete with 20 scored days). The result is mixed: keep v4. This agrees with the earlier bounded tests. For the challenger, adding the anchor left the mean unchanged, worsened the 90th percentile and helped endurance (15.3% to 11.2%). That is also mixed.

On the same 159 openers, bounded v4 scored 14.27% and the bounded challenger 12.75% (90th percentile 35.0% and 27.1%). The challenger was better for every athlete but worse on endurance (15.3% against 11.5%, and 8.8 points for the athlete with 20 days). Bounding the loads shrinks the gap from 7 points on raw curves to 1.5.

Where bounded loads miss: all 19 misses over 40% predicted too much force. The bounds raised 14 of them, and 10 were endurance holds. Eight were held more than 1.5 times longer than any earlier hold, where the extrapolation floor keeps the load up by design; those 12 openers averaged 72% error with or without the anchor. On holds planned as endurance, bounding raised the error from 20.2% for the raw curve to 27.8% (weighted by hold). The floor check below traces that rise to the extrapolation floor, not the demonstrated-capacity floor.

### Floor check, December 12, 2026

This is a one-off breakdown of the bounded run above, made to test the long-end floor lead. It is exploratory and has no decision rule. It splits each bounded v4 load into the curve, the extrapolation floor, the caps and the demonstrated-capacity floor, at the held duration. A second check covers the 80 openers where the load used was within 5% of v4's bounded recommendation for the planned duration, and asks whether the hold reached the target.

The demonstrated-capacity floor is not a long-end problem. On holds that lasted into endurance it lowered the error slightly (13.5% to 13.2%, weighted by hold). It set the load on only 10 openers that lasted into strength-endurance or endurance (13.6% with it, 12.3% without). The six floor-set long loads that were actually pulled reached their target (median 101%, none under 80%).

The rise on planned-endurance holds came from the extrapolation floor. It occurred on 12 openers from three athletes' first one to four days on a grip, held 1.7 to 5.3 times longer than any earlier hold. The curve alone missed them by 35% and the bounded load by 72%. The extrapolation floor keeps a new athlete's first long holds at a short-hold level. The challenger and the stored forecasts start at five days, so neither covers these openers.

The demonstrated-capacity floor set the load on 56 of 190 openers, all from athletes with five or more earlier days, and 46 of them were short or mid holds. There it scored 23.3% against 22.3% without it. It turned a 5% under-prediction into a 14% over-prediction. It helped when the source hold was under 60 days old (30–60 days: 10.9% against 18.5%). It hurt when the source was in the 60–120-day taper (11 openers, two athletes: 49% against 37%). The rule that revises the floor after three lower sessions never fired on these openers. At the planned duration, short and mid loads set by the floor reached their target less often than loads set by the curve (median 95% against 102%; 35% against 23% under 80%; 17 and 30 openers).

The long-end over-prediction belongs to the curve. Long planned loads that the endurance ceiling or peak cap had already lowered still fell short (median 89% of target, 36% reached, 14 openers). Bounded loads on holds that lasted into endurance predicted 11% more force than was held, on average.

Post-pilot leads, replacing the long-end floor lead above: the long-end shape; the extrapolation floor for athletes new to long holds; and the floor's taper for sources older than 60 days, checked at the planned duration.

## First historical run, December 12, 2026

Based on v4 at 7f3636c and the rules above. The read-only extract covers six accounts through December 11, with identifiers replaced before analysis. Of 207 verified eligible openers, 196 had both curves, from five athletes over 59 athlete-days. Eleven had no prior training day for that grip and hand. The 126 paired legacy observations and eight manual timing checks were analyzed separately. The eligibility rules and day weighting differ from the earlier 423-opener roadmap comparison.

| Measure | v4 | Fixed grip shape |
|---|---:|---:|
| Mean absolute percentage force error | 21.28% | 25.60% |
| 90th percentile | 38.88% | 42.93% |
| Absolute force error | 3.01 kg | 3.73 kg |
| Mean absolute time error at comparable recorded loads, 161 holds | 51.19 s | 57.59 s |

Three athletes contributed 27 comparable strata. Counting recent nearby days identified the larger miss 53.36% of the time, compared with 59.82% for all recent days. Neither measure is validated. The predeclared support rule failed. In an exploratory check omitting each contributing athlete in turn, v4’s mean advantage ranged from 1.79 to 6.81 percentage points. The unadjusted advantage of nearby practice reversed in one omission. Keep v4 unchanged. Test whether dependence on the latest day predicts future errors, with a separate protocol and untouched outcomes.
