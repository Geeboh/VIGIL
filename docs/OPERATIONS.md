# Operating the preview

## Boundaries

Use a trusted local Linux checkout and a private state directory on a filesystem supporting hard links, atomic creation and directory sync. The target host is Oh My Pi 19.8.12 under Bun 1.5.0. The standalone preview and local tests use Node.js. There is no need to install the SDK inside a consumer repository.

VIGIL is opt-in per main session. Loading the extension registers one command and event handlers. Nothing arms on startup. During an active window, the guard applies to **all direct child dispatches in that session**. An unrelated task can consume a permit. The guard does not cover shell commands, other sessions, nested workers, external processes, or a host that fails to call the hook. Use the host's normal isolation and permissions. The preview is a scheduling aid, not a security boundary.

The selected model receives the admitted titles and criteria in a compact context message. Load only reviewed plans suitable for that model. Keep secrets out of plans. The extension makes no model or network requests of its own.

## Choose a programme

To load the extension from a separate checkout, use an absolute entry path. Preserve your normal host settings and guards.

```sh
VIGIL_PROGRAMME=review-01 omp -e /absolute/path/to/VIGIL/src/index.js
```

Programme names have 1–48 letters, digits, underscores or dashes and start with a letter or digit. The default is `default`. Keep the same name when resuming. A different name starts an independent history. It must never be used to create another writer on an active tree.

The plan and evidence arguments take the rest of the slash command as a literal path relative to the OMP working directory or as an absolute path. Spaces are fine. Omit shell quotes, substitutions and tilde expansion. A final symlink, empty file or non-regular file is refused.

## Build a plan

Start with [the example](../examples/plan.json). The extension accepts UTF-8 JSON up to 128 KiB. Unknown keys are rejected. No field is a shell command.

| Field | Contract |
| --- | --- |
| `name` | Short descriptive line for the programme. |
| `reserveSec`, `reserveTokens` | Positive whole numbers protected for verification and handoff. Allow for final evidence, tool output and orderly shutdown. |
| `maxWorkers` | Integer from 1 to 4, including any planned writer. |
| `tasks` | Nonempty list of tasks. Every task has the fields in the next three rows. |
| `id`, `title`, `verify` | Unique ID plus one-line description and acceptance criterion. IDs start with an ASCII letter or digit and can include dots, dashes and underscores, up to 64 characters. Object prototype names are reserved. |
| `seconds`, `tokens` | Positive whole estimates. Include the cost of checking each result. |
| `dependsOn`, `role`, `priority` | A list of top-level IDs, `reader` or `writer`, and an integer from 1 to 5. Highest priority goes first. |
| `parts` | Optional ordered list. Each part supplies its own ID, title, verify, seconds and tokens. It inherits the parent's dependencies, role and priority. |

Each part needs its own verifiable result. The planner considers the first unfinished part from each ready parent. Later parts wait, even if they are shorter. A task without parts is indivisible. Dependencies on a parent unlock after its last part. Independent tasks may overlap in time. Their token estimates share one context budget. Ties favour shorter estimates, then smaller context, then declaration order.

Each operator-reported duration contributes an actual-to-estimated ratio to that role. The next forecast uses the 80th percentile of the most recent 20 ratios in the programme, bounded between 1 and 4, rounded up to whole seconds. This simple estimator can underestimate severe slowdowns. It does not yet distinguish models or hardware.

## Work and recover

1. Inspect the checkout and confirm no other writer owns it. Run `/vigil start 480 examples/plan.json` from this checkout, or provide your own reviewed path. The time budget is in seconds, between 1 and 2,592,000. Set it below any external hard stop. The clock starts at admission.
2. Read `/vigil status`. A 15-second status line counts down on hosts with timer support. A decision uses fresh telemetry and the stored deadline. Missing context or job data holds new admissions. Do not rely on the status line as a heartbeat from another process.
3. Request the authorised work in OMP. Check the evidence yourself. For a completed clean restore taking 208 seconds, use `/vigil record roundtrip 208 /path/to/report.txt`. For an inconclusive audit, use `/vigil defer audit missing-report`. A reason code may contain letters, digits, underscores, dots and dashes, up to 64 characters.
4. Resolve each open item and drain existing jobs. Use `/vigil next` to replan. A deferred item stays eligible. If the remaining budget is insufficient, save any findings and use `/vigil pause`. There is no automatic retry loop.
5. Before resuming, independently confirm the old session and its workers have stopped or handed off. Time expiry alone does not prove this. Use `/vigil resume 900` in the same worktree, programme, branch and commit once paused or expired. Review any outstanding items against the actual files. Record verified results or defer unfinished attempts, then request the next batch. No work replays automatically.

The guard checks time, free context, visible jobs and direct child permits again at dispatch. It subtracts at most one matching pre-registered task from the job count. It checks the largest open duration and the sum of open token estimates, which can conservatively block later dispatch. The hook cannot prove child-to-checkpoint assignment or writer identity. A later host refusal can spend a permit. After checking actual effects, defer the unresolved item and replan. The main session and already-running workers are never killed by VIGIL.

## State and evidence

Each transition saves a numbered JSON snapshot under `${XDG_STATE_HOME:-$HOME/.local/state}/omp-vigil/<key>/`. The key derives from the canonical worktree path and programme name. The state includes the plan, branch, HEAD, session identity digest, window nonce, decisions and evidence fingerprints. Evidence files up to 8 MiB are hashed locally. Keep the originals separately. A fingerprint identifies bytes. It cannot prove test success, authorship or freshness.

The store uses private directories, synced temporary files, non-replacing hard links and a previous-record digest. Reads validate the entire chain. A revision conflict requires rereading the current state. Corrupt or missing interior records block continuation. A local owner can still rewrite the history or delete its tail. There is no independent audit anchor, encryption, pruning or remote backup. Use short programmes until replay cost is bounded.

Record results and pause **before changing HEAD or branch**. If identity has already changed, preserve the checkout and old history for inspection. The old programme refuses access on the new identity. End the stale session through the normal host workflow. After independent reconciliation, start a separately named programme on the new commit. This does not migrate evidence. Uncommitted file changes alone do not change the binding.

## Reproduce the checks

From the VIGIL root, run `npm test` and `npm run demo`. Tests create temporary repositories and remove only their fixtures. The initial suite covers planning, Git identity, snapshot corruption, concurrent commits, timing, missing telemetry and interrupted-session recovery.

The optional SDK test uses an isolated SDK installation, no provider credentials and no real task execution. With Bun 1.5.0 available, run the following in a POSIX shell.

```sh
sdk_dir="$(mktemp -d)"
npm install --prefix "$sdk_dir" --ignore-scripts --no-audit --no-fund @oh-my-pi/pi-coding-agent@19.8.12
VIGIL_OMP_ROOT="$sdk_dir" bun --no-install --no-env-file scripts/omp-smoke.js
```

The test uses the SDK loader, extension runner, in-memory session, slash command and event dispatch. It supplies synthetic UI, context and job data. A live provider, real worker cancellation, process resumption, actual power loss and production workloads remain outside this test.

Host references at the API revision used for development include [extensions](https://github.com/can1357/oh-my-pi/blob/d9e4c21738b0da0a2dde24d51698c006df991577/docs/extensions.md), [extension loading](https://github.com/can1357/oh-my-pi/blob/d9e4c21738b0da0a2dde24d51698c006df991577/docs/extension-loading.md) and [task dispatch](https://github.com/can1357/oh-my-pi/blob/d9e4c21738b0da0a2dde24d51698c006df991577/packages/coding-agent/src/task/structured-subagent.ts).

## M1 measurement (experimental; provider qualification pending)

After arming a programme, use `/vigil trace start` to open a private, per-window
JSONL trace; use `/vigil trace stop` before pausing. Shutdown and pause also
attempt to finalize it. The command displays its private path. Replay locally:

```sh
npm run replay -- /absolute/private/trace.jsonl
npm run benchmark
```

Trace files live in a sibling `<programme-key>.traces` directory outside the
checkout, with owner-only permissions. Each row has a sequence and previous
hash. A torn or altered row fails replay; a clean prefix without an end record
does not prove orderly completion. The chain is not externally anchored and
cannot detect deletion of an entire suffix. The recorder stops at 10,000 rows
or 8 MiB, or on I/O failure; it does not retry or change scheduling authority.
Delete or retain traces deliberately under your own data retention policy.

Only explicit trace sessions record data. The recorder uses the actual
dispatch inputs (counts, remaining budget, reserve-adjusted estimates), a
fixed decision code, the actual extension hook disposition, and snapshot
observations. Job IDs, agent IDs and parent model/provider IDs are HMACed
with a fresh, nonpersisted key per trace. No prompt, plan title, path, shell
command, job label, raw output, credential or transcript is stored. The
main model/effort is observed, not the eventual worker model/effort; cohort
identities cannot be joined across traces. Samples use the existing 15-second
status timer, agent-end events and commands; no extra context breakdown is
requested by timer samples. Unknown context is represented as null.
Snapshots are bounded to 128 running and 128 recent rows while retaining
total counts and a truncation flag.

Replay separates predicate agreement from actual gate agreement. A permit
can still be blocked by a failed store commit or another host extension.
Job candidates sharing a spawn identity are not one-to-one attempt
correlations; the summary exposes up to four IDs and their total count.
Host startTime is registration time, potentially before admission; it does
not prove actual worker execution. Recent snapshots may be incomplete;
observed drain requires a nonzero-to-zero transition without a missing
snapshot. The deadline is VIGIL's local window, not a host hard-stop
guarantee. Missing data, an interrupted trace or an unmatched job are not
success. False holds are counterfactual and remain unmeasured without
controlled comparable executions.

The pinned SDK exercises real extension loading, command dispatch, job
snapshot access and hook dispatch with synthetic job data. For live
qualification, use a fresh disposable checkout and the supported OMP version
with an explicitly selected provider/model/effort. Run a read-only one-worker
fixture first, then a four-worker fixture without exceeding the ceiling.
Capture short/long windows, context changes, slow inference, overlapping
workers, pre-registration and controlled interruption. Compare independent
actual start, settlement, verified output and drain observations to the trace;
record missing observations and counterfactual hold experiments separately.
No release, consumer changes or unattended restart is authorised here.

Benchmark measurements are local synthetic projections, hash/JSON/fsync
cost and replay, not full runtime or provider overhead. Synchronous fsync
can pause the event loop and change timing, especially on slow disks;
measure actual overhead on the target host before wider use.
