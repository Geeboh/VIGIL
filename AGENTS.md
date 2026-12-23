# Working on VIGIL

VIGIL is a standalone Oh My Pi extension. Its goal is verified progress that survives a session boundary. Measure the work completed, the evidence retained and the effort required to recover it.

## Scope

- Keep planning pure and deterministic. Isolate the OMP adapter, durable storage and project-specific acceptance policy. Use documented host APIs and test the exact SDK version. Declare unsupported capabilities explicitly.
- Preserve GitGuard and existing project policy. A plan, an agent message or a successful command cannot grant write, merge, release or deployment authority. Never import permissions from a consumer.
- Keep one canonical checkout. Use isolated temporary fixtures or bounded operational worktrees when needed. Preserve user changes. Keep credentials, model transcripts, local data and generated state out of the repository.
- The current ceiling is four workers. Keep one planned source writer and independent readers. Any increase needs separate capacity, ownership, recovery and overhead evidence.
- Use the selected provider, model and reasoning level. Never silently change these to improve a benchmark.

## Before handoff

Run `npm test` and `npm run demo`. For OMP changes, also run the SDK smoke in [the operations guide](docs/OPERATIONS.md). Report missing coverage. Compare test counts with the expected cases. Do not present an empty or skipped run as success.

Review changes against [the roadmap](ROADMAP.md), especially recovery, isolation and installation. State what was exercised with the real host, what was simulated and what remains open. Use a focused pull request with a reproducible verification record. Keep release, deployment and consumer migration separate from source changes.
