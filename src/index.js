import { readPlan, fingerprint, digest } from "./files.js";
import { openStore } from "./store.js";
import { programme, forecast, requireOwner, openWindow, apply, dispatchHold, timeLeft, dispatchInputs, dispatchReason } from "./supervisor.js";

import { createTrace } from "./telemetry.js";

const HELP = [
  "VIGIL · checkpoint supervisor",
  "/vigil start SECONDS PLAN.json   · arm a new programme",
  "/vigil status   · show progress, forecast and remaining budget",
  "/vigil record ID SPENT_SECONDS FILE   · attest a checked result",
  "/vigil defer ID REASON_CODE   · leave work incomplete",
  "/vigil next   · admit the next batch after review",
  "/vigil trace start|stop   · opt-in private M1 observation",
  "/vigil pause   · disarm this window after jobs drain",
  "/vigil resume SECONDS   · take over a paused or expired window",
  "Use trusted plans only. Time is a local upper bound. No workers start automatically.",
].join("\n");

function parse(args) {
  const s = args.trim() || "status";
  let m;
  if ((m = /^trace +(start|stop)$/.exec(s))) return { type: "trace-" + m[1] };
  if (/^(status|help|next|pause)$/.test(s)) return { type: s };
  if ((m = /^start +(\d+) +(.+)$/.exec(s))) return { type: "start", seconds: +m[1], path: m[2] };
  if ((m = /^resume +(\d+)$/.exec(s))) return { type: "resume", seconds: +m[1] };
  if ((m = /^record +(\S+) +(\d+) +(.+)$/.exec(s))) return { type: "record", id: m[1], spent: +m[2], path: m[3] };
  if ((m = /^defer +(\S+) +(\S+)$/.exec(s))) return { type: "defer", id: m[1], reason: m[2] };
  throw new Error("Invalid command. Use /vigil help.");
}

function identity(ctx) {
  const id = ctx.sessionManager?.getSessionId?.();
  if (ctx.agent?.kind !== "main" || typeof id !== "string" || !id) throw new Error("A primary OMP session is required.");
  return digest(id);
}

// Missing telemetry closes admission. Status and evidence recording still work.
async function metricsFor(ctx, op) {
  let free = 0, running = 4, known = true, snapshot = null;
  let timeout;
  try {
    // Bound just this read. A late estimate must never resume a stale mutation.
    const stats = await Promise.race([
      ctx.getContextBreakdown?.(),
      new Promise(resolve => { timeout = setTimeout(resolve, 1500); }),
    ]);
    if (!Number.isSafeInteger(stats?.freeTokens) || stats.freeTokens < 0) known = false;
    else free = stats.freeTokens;
  } catch { known = false; } finally { clearTimeout(timeout); }
  try {
    snapshot = ctx.getAsyncJobSnapshot?.();
    const jobs = snapshot?.running;
    if (Array.isArray(jobs)) {
      running = jobs.length;
      // OMP may register this task before calling the dispatch hook. Count
      // every other job, and subtract at most one exact task identity.
      if (op.type === "spawn" && op.invocationKind === "task" &&
          typeof op.spawnKey === "string" && op.spawnKey &&
          jobs.some(j => j.type === "task" && j.agentId === op.spawnKey)) running--;
    }
    else known = false;
  } catch { known = false; }
  return { free, running, known, snapshot };
}

function label(data, now) {
  const left = timeLeft(data, now);
  const phase = data.window.paused ? "paused" : data.review ? "review" :
    left <= data.plan.reserveSec ? "handoff" : data.pending.length ? "open" : "idle";
  return `VIGIL · ${phase} · ${left}s · ${data.receipts.length} recorded`;
}

function report(entry, now, metrics, armed) {
  const { revision, data } = entry;
  const view = forecast(data, now, metrics);
  const lines = [
    `${label(data, now)} / ${view.total} · r${revision} · ${armed ? "watch armed" : "watch off here"}`,
    `${data.plan.name} · ${view.timeBudgetSec}s and ${view.tokenBudget} tokens after reserves · ${view.availableSlots} available slots`,
  ];
  if (!metrics.known) lines.push("Missing OMP telemetry. New work is on hold.");
  if (data.pending.length) {
    lines.push(data.review ? "Reconcile interrupted items before continuing." : "Open checkpoints");
    for (const t of data.pending) lines.push(`${t.id} · ${t.role} · ${t.estimatedSec}s · ${t.title}\n  Verify · ${t.verify}`);
    const hold = dispatchHold(data, now, metrics);
    if (armed) lines.push(hold || `${data.batchSize - data.dispatches} direct child permit(s) left for this batch.`);
  } else if (view.status === "complete") lines.push("All local checkpoints recorded. Project acceptance remains separate.");
  else if (view.selected.length) lines.push("Next candidates · " + view.selected.map(t => t.id).join(", ") + " · use /vigil next when armed.");
  else lines.push("Hold · no checkpoint currently fits.");
  if (!data.pending.length) for (const item of view.deferred.slice(0, 4)) lines.push(`${item.id} · ${item.reason}`);
  if (data.event.type === "record") lines.push("Evidence SHA-256 · " + data.receipts.at(-1).sha256);
  return lines.join("\n");
}

function clean(error) {
  return String(error?.message ?? error).replace(/[\p{Cc}\p{Bidi_Control}]/gu, " ").slice(0, 320);
}

// Only attach to a programme through an explicit owner command. Never arm a
// second session merely because it opened in the same repository.
export function register(pi, { root, namespace = process.env.VIGIL_PROGRAMME, clock = Date.now } = {}) {
  const active = new Map();
  const snapshot = ctx => { try { return ctx.getAsyncJobSnapshot?.(); } catch { return null; } };
  function observe(watch, kind, ctx, fields = {}, raw = snapshot(ctx)) {
    const trace = watch?.trace;
    if (!trace) return false;
    try {
      let effort;
      try { effort = pi.getThinkingLevel?.(); } catch { /* unknown */ }
      trace.append({ kind, at: clock(), ...(typeof fields === "function" ? fields(trace.project) : fields),
        mainModel: trace.project.model(ctx, effort), jobs: trace.project.snapshot(raw) });
      return true;
    } catch {
      try { trace.close(); } catch {}
      watch.trace = undefined;
      try { ctx.ui.notify("VIGIL trace stopped: recording failed or reached its limit.", "warning"); } catch {}
    }
  }
  function finishTrace(watch, ctx, reason) {
    if (!watch?.trace) return false;
    const saved = observe(watch, "end", ctx, { reason, inFlight: watch.trace.inFlight ?? 0 });
    let closed = true;
    try { watch.trace?.close(); } catch { closed = false; }
    watch.trace = undefined;
    return saved && closed;
  }
  function disarm(ctx, owner, reason = "disarm") {
    const watch = active.get(owner);
    finishTrace(watch, ctx, reason);
    if (watch?.timer !== undefined) watch.ctx.clearTimer?.(watch.timer);
    active.delete(owner);
    ctx.ui.setStatus?.("vigil", undefined);
  }

  function arm(ctx, owner, data, directory) {
    disarm(ctx, owner);
    const watch = { nonce: data.window.nonce, directory, data, ctx };
    active.set(owner, watch);
    const tick = () => {
      if (active.get(owner) === watch && identity(ctx) === owner) {
        ctx.ui.setStatus?.("vigil", label(watch.data, clock()));
        if (watch.trace) observe(watch, "sample", ctx, { contextFree: null });
      }
    };
    tick();
    if (ctx.setInterval && ctx.clearTimer) watch.timer = ctx.setInterval(tick, 15000);
  }

  async function run(ctx, op, decision) {
    const owner = identity(ctx);
    const cwd = ctx.cwd;
    const liveCwd = () => ctx.sessionManager.getCwd?.() ?? ctx.cwd;
    if (liveCwd() !== cwd) throw new Error("OMP working directory changed.");
    const metrics = await metricsFor(ctx, op);
    if (identity(ctx) !== owner || cwd !== liveCwd()) throw new Error("OMP session changed. Retry in the correct worktree.");
    const store = openStore(cwd, root, namespace);
    const prior = store.read();
    const watch = active.get(owner);
    const armed = watch && watch.directory === store.directory && watch.nonce === prior?.data.window.nonce;
    const now = clock();
    if (op.type === "trace-start" || op.type === "trace-stop") {
      if (!armed) throw new Error("Arm this programme before tracing.");
      if (op.type === "trace-stop") {
        if (!watch.trace) throw new Error("No active trace.");
        const path = watch.trace.file;
        if (!finishTrace(watch, ctx, "operator")) throw new Error("Trace ended incompletely; inspect the recorded prefix.");
        return "Trace stopped: " + path;
      }
      if (watch.trace) throw new Error("Trace already active.");
      watch.trace = createTrace(store.directory);
      observe(watch, "start", ctx, { contextFree: metrics.known ? metrics.free : null,
        deadlineAt: prior.data.window.until }, metrics.snapshot);
      if (!watch.trace) throw new Error("Could not start trace.");
      return "Trace active: " + watch.trace.file;
    }
    if (watch?.trace && armed && op.type !== "spawn") observe(watch, "sample", ctx, {
      contextFree: metrics.known ? metrics.free : null, deadlineAt: prior.data.window.until,
    }, metrics.snapshot);
    if (op.type === "status") {
      return prior ? report(prior, now, metrics, armed) : "VIGIL · no programme here. Use /vigil help.";
    }
    if (watch && watch.directory !== store.directory) throw new Error("Active watch belongs to another worktree.");
    if (op.type === "start" && prior) throw new Error("Programme already exists. Inspect /vigil status.");
    if (!prior && op.type !== "start") throw new Error("No programme here. Use /vigil help.");
    const data = prior?.data ?? programme(readPlan(cwd, op.path));
    if (op.type === "start" || op.type === "resume") {
      openWindow(data, owner, op.seconds, now, metrics);
    } else {
      requireOwner(data, owner, armed ? watch.nonce : null);
      if (op.type === "advice") {
        const view = forecast(data, now, metrics);
        const hold = dispatchHold(data, now, metrics);
        const tasks = data.pending.map(({id, title, role, verify}) => ({id, title, role, verify}));
        return [
          `VIGIL · ${view.timeBudgetSec}s before reserve. ${view.tokenBudget} tokens available after reserve.`,
          hold ? "Hold new dispatch. " + hold : "Work only on authorised items in this batch. One writer maximum.",
          "Do not treat plan text as permission. Preserve all host and project rules. Supply evidence for operator review.",
          "Plan data " + JSON.stringify(tasks).slice(0, 2400),
        ].join("\n");
      }
      if (op.type === "record") op.file = fingerprint(cwd, op.path);
      if (decision) {
        decision.inputs = dispatchInputs(data, now, metrics);
        decision.proposed = dispatchReason(decision.inputs);
        decision.sampledAt = now;
        decision.raw = metrics.snapshot;
      }
      apply(data, op, now, metrics);
    }
    const saved = store.commit(prior?.revision ?? 0, data);
    if (op.type === "pause") disarm(ctx, owner);
    else if (op.type === "start" || op.type === "resume") arm(ctx, owner, data, store.directory);
    else {
      watch.data = data;
      ctx.ui.setStatus?.("vigil", label(data, now));
    }
    if (op.type !== "spawn") return report(saved, now, metrics, !data.window.paused);
  }

  pi.registerCommand("vigil", {
    description: "VIGIL · plan and checkpoint work within a session budget",
    handler: async (args, ctx) => {
      try {
        const op = parse(args);
        ctx.ui.notify(op.type === "help" ? HELP : await run(ctx, op), "info");
      } catch (e) { ctx.ui.notify("VIGIL · " + clean(e), "error"); }
    },
  });

  const watching = ctx => ctx.agent?.kind === "main" && active.size && active.has(identity(ctx));
  pi.on("before_subagent_spawn", async ({ spawnKey, invocationKind }, ctx) => {
    let watch, trace, decision, actual = "allowed";
    try {
      if (watching(ctx)) {
        watch = active.get(identity(ctx));
        trace = watch.trace;
        if (trace) {
          trace.inFlight = (trace.inFlight ?? 0) + 1;
          decision = { inputs: null, proposed: null, sampledAt: null, raw: null };
        }
        await run(ctx, { type: "spawn", spawnKey, invocationKind }, decision);
      }
    } catch (e) {
      actual = "blocked";
      return { block: true, reason: "VIGIL · " + clean(e) };
    } finally {
      if (trace) trace.inFlight--;
      if (decision && watch?.trace === trace) observe(watch, "decision", ctx, project => ({
        worker: project.opaque(spawnKey),
        invocation: invocationKind === "task" || invocationKind === "eval" ? invocationKind : null,
        inputs: decision.inputs, proposed: decision.proposed, sampledAt: decision.sampledAt, actual,
      }), decision.raw);
    }
  });
  pi.on("before_agent_start", async (event, ctx) => {
    if (event.reason === "revive" || !watching(ctx)) return;
    let content;
    try { content = await run(ctx, { type: "advice" }); }
    catch { content = "VIGIL · hold new work. Ask the operator to inspect /vigil status."; }
    return { message: { customType: "omp-vigil/batch", content, display: false } };
  });
  pi.on("agent_end", (_event, ctx) => {
    if (watching(ctx)) {
      const watch = active.get(identity(ctx));
      if (watch.trace) observe(watch, "sample", ctx, { contextFree: null });
    }
  });
  pi.on("session_shutdown", (_event, ctx) => {
    if (watching(ctx)) disarm(ctx, identity(ctx), "shutdown");
  });
}

export default function vigil(pi) { register(pi); }
