# VIGIL roadmap

The project optimises for **verified outcomes per available session**, subject to the owner's scope, evidence requirements and resource limits. It must be possible to explain why a task was started, split, held, retried or completed. Worker count and token consumption are costs to measure.

## Milestones

| Stage | Deliverable | Exit evidence |
| --- | --- | --- |
| M0 · Operator-led preview | Native command, admission, private checkpoints, dispatch guard and interruption review. | Local regressions, decision examples and SDK smoke pass. Live worker qualification remains open. |
| M1 · Measure the host | Observe deadlines, job identity, model and effort, context, progress and completion using supported host surfaces. Compare proposed decisions with actual outcomes without changing the running supervisor. | Reproducible traces for short and long windows, missing telemetry, overlapping workers, changing context, slow inference and host interruption. Quantify overhead and false holds. |
| M2 · Adaptive decomposition | Propose smaller checkpoints with dependency, acceptance and evidence contracts. Replan on changed estimates, capacity, failed checks and deadline pressure. | Reject scope changes, missing acceptance conditions and dependency inversions. Replay real traces and compare verified throughput against fixed batches. |
| M3 · Qualified execution and recovery | Bind each permitted dispatch to a specific worker, resource scope, checkout, work item and evidence requirement. Add validated handoff between sessions. | Prove single-writer exclusion across sessions, bounded retries, stale-worker rejection, crash recovery and no repeat of externally completed effects. Stop on ambiguous outcomes. |
| M4 · Unattended continuation | Coordinate with an explicitly authorised external process owner for restart and worker drain. Keep project adapters responsible for their own Git transitions and acceptance evidence. | Recover after loss of the OMP process without duplicate work, lost evidence or policy changes. Exercise clean shutdown, prolonged waits, missing permissions and blocked gates. |
| M5 · Distribution and adoption | Qualify the supported installation and update lifecycle, then onboard projects individually. | Reproducible packages, upgrade and rollback drills, isolated consumer pilots, compatibility reports and explicit release approval. |

Capacity qualification starts with one worker, then the current maximum of four. Evaluate 6, 8, 12 and 16 separately after measuring the previous level. Record queue delay, provider limits, context pressure, memory, time to drain, review effort, failures, deadline overruns and **verified results per hour**. A higher tier stays disabled until the evidence supports it. Independent readers never grant another source writer.

## Adaptive execution coverage · STD-ADE-01

These are implementation targets. A preview feature only covers the behaviour stated here.

| Rule | Preview behaviour | Remaining qualification |
| --- | --- | --- |
| ADE-01 · Dependency-aware planning | Validates a dependency graph and recomputes ready work. | Reconcile graph changes with completed work. |
| ADE-02 · Adaptive decomposition | Advances declared, ordered checkpoints. | Generate and validate smaller units under pressure. |
| ADE-03 · Model-independent planning | Core accepts resource estimates without selecting a model. | Measure across providers and local runtimes. |
| ADE-04 · Proportional reasoning | Preserves host settings. | Estimate complexity and recommend effort within owner policy. |
| ADE-05 · Time-aware admission | Reserves handoff time at planning and dispatch. | Integrate authoritative deadlines and account for drain costs. |
| ADE-06 · Context-aware scheduling | Accounts for free tokens, per-item estimates and a reserve. | Measure child contexts, compaction and return payloads. |
| ADE-07 · Workload placement | Distinguishes readers and a single planned writer. | Bind roles to actual workers, resources and isolation. |
| ADE-08 · Elastic orchestration | Selects zero to four items, limits direct dispatch. | Qualify global concurrency, backpressure and graduated ceilings. |
| ADE-09 · Durable checkpoints | Revisioned snapshots and stale-session checks. | Add bounded replay, retention and cross-commit reconciliation. |
| ADE-10 · Predictive budgeting | Uses recent duration ratios by role. | Calibrate tail costs by workload and host. |
| ADE-11 · Continuous replanning | Refreshes on operator decisions and checks dispatch. | Replan safely from verified host events. |
| ADE-12 · Failure-aware recovery | Preserves open work for explicit review. | Classify failures, bound retries and reconcile external effects. |
| ADE-13 · Evidence-aware qualification | Records operator attestations and file fingerprints. | Verify project-specific evidence against the exact source and criteria. |
| ADE-14 · Unattended continuation | Explicit resume only. | Prove process ownership and restart outside the dying session. |
| ADE-15 · Cross-session learning | Retains timing observations in the same programme. | Isolate model, effort and workload cohorts. Detect stale estimates. |
| ADE-16 · Observability | Shows decisions, progress, reserves and holds locally. | Distinguish process health, worker progress, waiting and stalls. |
| ADE-17 · Proportional overhead | Inactive sessions do not poll or write state. | Benchmark large histories and small local contexts. |
| ADE-18 · Outcome optimisation | Prioritises work that fits and has a verification criterion. | Compare verified results, failed attempts, rework and time to recovery. |

## Installation and lifecycle · STD-LCM-01

Track LCM-01 through LCM-18 as a release prerequisite. The current source invocation is for development. Before a public release, provide a one-command bootstrap and a user-level versioned runtime with verified, transactional activation. The update command must discover, download and install GitHub releases automatically. Default to stable, with explicit version and prerelease selection.

Cover install, update, status, doctor, rollback, uninstall, version and help. Include update checks, dry runs, machine-readable diagnostics, offline behaviour, concurrency, idempotence, ownership-aware migration and removal, and configuration preservation. Test invalid downloads, failed activation, interrupted rollback and modified user files. Keep consumer checkouts clean. No release, deployment or change to a consumer's existing supervisor follows from this roadmap.

## Next implementation task

Start M1 with a deterministic trace recorder and replay test for one main session and one direct worker. Use supported APIs and record only timing, counts, opaque identities, model/effort metadata and result classifications. Keep prompt text and raw outputs out of the trace. Compare the proposed admission with actual job start, completion and drain. Include the pre-registered job case. Run in an isolated fixture, report unknowns explicitly, and leave the active consumer path unchanged.
