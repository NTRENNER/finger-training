# Offline training audit

From the repository root with dependencies installed, run

```sh
npm run audit:frozen
```

The audit runs synthetic workouts in Jest. It uses the real planner, runner and analysis code, with local test storage, a fixed clock and no account or device. The default test suite excludes this directory.

Three controls pass and three checks fail as of December 11. These checks now run in the regular suite: the manual History expectation, the sparse-history load and warm-up checks (`src/views/__tests__/SparseHistoryPlans.test.jsx`), the two comparison checks (`src/model/__tests__/measuredDomainProgress.test.js`) and the two card-versus-Start checks (`src/views/__tests__/PlanStartAgreement.test.jsx`). Expect a nonzero exit while defects remain. Several checks expose the same underlying issue. The results give no estimate of how often an athlete encounters it.

- The controls cover manual and accepted loads, stability at nearly equal durations and same-hand comparisons.
- The remaining checks cover a warm-up built from optional sets, a first manual hold with no weight, and a disputed opener re-entering through the manual fallback.

The twofold jump check and input ceiling flag gross errors only. They cannot establish that a suggested load is appropriate. If the app later withholds a recommendation, explicitly test the withheld state and verify that Start cannot restore it. As fixes land, move the corresponding regression cases into the normal suite.

## Check a single exported history

Run locally from the repository root with a private, single-athlete JSON
array of reps or an object with a `reps` array. Keep exports in the ignored
`scripts/data` directory.

```sh
npm run --silent audit:curve-input -- scripts/data/a1.json
npm run --silent pilot:analysis -- scripts/data/a1.json --as-of 2026-11-29
```

The first command counts input rows, fresh openers, final curve points and
one primary reason per row. The breakdown groups by recorded load source.
Counts use the production selectors. A later rep or set still documents
work even when excluded from the curve. An opening hold can pass the
freshness test and lack a usable load or time. An eligible point can also
fall outside a particular analysis window. This audit covers shared curve
inputs only. It cannot recover an unsaved workout or prove which values
were shown on a device.

The second command runs the read-only pilot report, documented in
[the protocol](../../docs/emphasis-block-protocol.md). Use a cutoff covered
by the export. It does not fetch records or update the athlete's account.
