# M1 qualification receipt — 2026-12-24

Issue #3, base `9526d5fafa377d266b7f2068c68f8af1fba93057`.
M0 main push CI run 51447267551 completed successfully. All 17 baseline
file blob identities were matched against the connected repository.

## Scope and results

| Gate | Evidence | Status |
| --- | --- | --- |
| Original regression suite | 29 baseline cases preserved | PASS |
| M1 regressions | 7 additional tests (36 total; no skips) | PASS |
| Demo | Existing plan preview | PASS |
| Native SDK | OMP 19.8.12 / Bun 1.5.0, actual ExtensionRunner and loader, injected synthetic job state, no network or provider | PASS (SDK only) |
| Deterministic replay | Recorded decision inputs and actual extension disposition; short/long, changing context, unknown telemetry, pre-registration, overlapping snapshots, interruption | PASS (synthetic) |
| Trace privacy | Explicit opt-in, 0600 files, HMAC identities, whitelisted metadata, bounded rows/size, chain validation | PASS (local cases) |
| Live one-worker qualification | Provider credentials and authorised live host configuration unavailable in this isolated environment | BLOCKED |
| Live four-worker qualification | Must follow one-worker qualification | BLOCKED |
| Actual start, drain, false holds and provider overhead | No live ground truth | BLOCKED |

API surface used: `ExtensionContext.getContextBreakdown`,
`getAsyncJobSnapshot`, `model`, `ExtensionAPI.getThinkingLevel`,
`before_subagent_spawn`, `agent_end`, `session_shutdown`, and existing
host timers. Confirmed against the installed pinned SDK declarations and
smoke. Job startTime is a registration timestamp; worker model and effort,
actual execution start and global worker visibility are not established by
this API. No undocumented host calls or worker spawning by VIGIL.

## Synthetic benchmark

Node 24.24.0, isolated local scratch filesystem, 500 sampled decisions:
pure predicate total 0.131 ms; projected, hashed and synced records total
32.401 ms; p50 0.019 ms, p95 0.190 ms per record; read and replay 10.872 ms;
zero replay predicate mismatches. This is a single local microbenchmark,
not a live overhead or false-hold measurement. Reproduce using
`npm run benchmark`; storage latency may vary.

M1 remains incomplete: preserve the four-worker cap, GitGuard and current
consumer configurations. Do not merge as M1-qualified or close issue #3
without controlled provider-backed evidence and exact-head review/CI.
