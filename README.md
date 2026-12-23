# VIGIL

**A native checkpoint supervisor for [Oh My Pi](https://github.com/can1357/oh-my-pi).**

When an OMP session has eight minutes left, a fifteen-minute task is a bad bet. VIGIL checks whether a smaller piece can be finished and verified in time. It reserves time for handoff, watches the remaining context, and keeps a record of what actually finished.

**Development preview** · Operator-led · Local state · No runtime package dependencies

## See a decision in 10 seconds

From the repository root, with Node.js 22 or newer and Git on Linux, run the following.

```sh
npm run demo
```

The [example plan](examples/plan.json) has 480 seconds and 5,200 free tokens. After reserving 90 seconds and 1,000 tokens, VIGIL has 390 seconds per parallel worker and 4,200 tokens to share.

| Checkpoint | Decision | Why |
| --- | --- | --- |
| Clean save and restore | Select | The 240-second first part fits. Its 900-second parent would overrun. |
| Recovery instructions | Select | This independent 120-second review can run alongside the first part. Together they cost 3,800 tokens. |
| Interrupted save | Wait | The clean restore must be checked first. |
| Update the guide | Wait | Both recovery checks and the review must finish first. |

Try a smaller window. With 180 seconds left, even the shortest task would consume the reserve. The result is `hold` and includes the reasons.

```sh
node src/preview.js examples/plan.json 180 5200
```

## Try it in OMP

Use a disposable checkout on a named branch with a commit. Run from the VIGIL checkout to try the example. The extension loads for this invocation. Other configured extensions stay enabled.

```sh
VIGIL_PROGRAMME=first-look omp -e "$PWD/src/index.js"
```

Then use the commands in OMP. Start with a budget no longer than the time actually available.

```text
/vigil help
/vigil start 480 examples/plan.json
/vigil status
```

Starting a window saves the current batch and arms the guard for this session. VIGIL gives the main agent guidance on the next prompt. You decide what to ask it to do. No worker starts merely because a plan was loaded.

| Command | Effect |
| --- | --- |
| `/vigil record ID SPENT_SECONDS FILE` | Attest that you checked the result, save the evidence file's digest and record elapsed time. |
| `/vigil defer ID REASON_CODE` | Close this attempt without marking the item complete. |
| `/vigil next` | Recalculate the next batch after all open items are resolved and visible jobs have drained. |
| `/vigil pause` | Save the pause and turn off this session's guard. Open work remains on record. |
| `/vigil resume SECONDS` | Open a fresh window on the same paused or expired programme. Reconcile interrupted work before dispatching more. |

For a dry exercise, defer each open ID with reason `demo` and pause. Record real results only after reviewing the named acceptance criteria. **Pause before committing or switching branches.** A changed checkout identity stops access to that history.

## What this build supervises

- The planner checks dependencies, ordered checkpoints, user priorities, measured slowdowns, context and time. It selects up to four items with at most one planned writer.
- In an armed main session, the dispatch hook can block a new direct child when the batch has spent its permits or the remaining time, context or slots are insufficient. Existing work can continue into the reserve.
- Checkpoints live outside the checkout. An interrupted batch returns for review. A stale session cannot write over a later window.
- Project policy, GitGuard, repository locks, test verdicts and release decisions remain with their existing owners.

VIGIL cannot guarantee a deadline. It currently relies on operator-supplied windows, trusted plans with declared checkpoints, and reviewed evidence. It does not relaunch OMP, enforce file permissions across workers, switch providers, run Git transitions or accept a project for release.

## Development

```sh
npm test
```

The local suite uses disposable Git fixtures. The [integration test](scripts/omp-smoke.js) also exercises a real OMP extension runner with synthetic telemetry. See [operations and validation](docs/OPERATIONS.md) for the exact commands and limits, [the roadmap](ROADMAP.md) for the automation and installation milestones, and [AGENTS.md](AGENTS.md) for contributor guidance.
