import { randomUUID } from "node:crypto";
import { leaves, recommend } from "./planner.js";
import { digest } from "./files.js";

const check = (ok, why) => { if (!ok) throw new Error(why); };
const seconds = n => check(Number.isSafeInteger(n) && n > 0 && n <= 2_592_000, "Use 1–2592000 whole seconds.");

export function programme(plan) {
  return {
    schema: "vigil/1", id: randomUUID(), plan, planHash: digest(JSON.stringify(plan)),
    window: null, pending: [], receipts: [], dispatches: 0, review: false,
  };
}

export function timeLeft(data, now) {
  return Math.max(0, Math.floor((data.window.until - now) / 1000));
}

export function forecast(data, now, metrics) {
  check(data.schema === "vigil/1" && data.planHash === digest(JSON.stringify(data.plan)), "Invalid plan snapshot.");
  check(now >= data.window.opened && now >= data.event.at, "Clock moved backwards. Review the time source.");
  const samples = { reader: [], writer: [] };
  const items = new Map(leaves(data.plan).map(item => [item.id, item]));
  for (const r of data.receipts) {
    const item = items.get(r.id);
    check(item && /^[0-9a-f]{64}$/.test(r.sha256), "Invalid checkpoint receipt.");
    samples[item.role].push(r.spent / item.seconds);
  }
  const result = recommend(data.plan, {
    remainingSec: timeLeft(data, now), remainingTokens: metrics.free,
    capacity: Math.max(0, data.plan.maxWorkers - metrics.running),
    done: data.receipts.map(r => r.id), samples,
  });
  return result;
}

function choose(data, now, metrics) {
  const view = forecast(data, now, metrics);
  data.pending = view.selected;
  data.batchSize = data.pending.length;
  data.event.deferred = view.deferred;
  data.event.budget = { seconds: view.timeBudgetSec, tokens: view.tokenBudget, slots: view.availableSlots };
  data.dispatches = 0;
  data.review = false;
}

export function openWindow(data, owner, duration, now, metrics) {
  seconds(duration);
  if (data.window) {
    forecast(data, now, metrics);
    check(data.window.paused || now >= data.window.until, "An active window exists. Pause it in its owning session or wait for expiry.");
    check(!metrics.running, "Drain the current session's async jobs before resuming.");
  }
  data.event = { type: data.window ? "resume" : "start", at: now };
  data.window = { owner, nonce: randomUUID(), opened: now, until: now + duration * 1000, paused: false };
  // Earlier work may still have effects. An operator has to account for each
  // outstanding item before a new group can run, even after a forced exit.
  if (data.pending.length) data.review = true;
  else choose(data, now, metrics);
}

export function requireOwner(data, owner, nonce) {
  check(data?.window && !data.window.paused && data.window.owner === owner && data.window.nonce === nonce,
    "This session does not own the active window. Inspect /vigil status.");
}

// Spawn permits bound direct children for the whole batch. The event does not
// prove a particular child is performing a particular task or has finished it.
export function dispatchInputs(data, now, metrics) {
  return {
    paused: data.window.paused, review: data.review, pending: data.pending.length,
    permits: data.batchSize - data.dispatches, running: metrics.running,
    maxWorkers: data.plan.maxWorkers, known: metrics.known !== false,
    timeBudget: timeLeft(data, now) - data.plan.reserveSec,
    requiredSec: Math.max(0, ...data.pending.map(t => t.estimatedSec)),
    tokenBudget: metrics.free - data.plan.reserveTokens,
    requiredTokens: data.pending.reduce((sum, t) => sum + t.tokens, 0),
  };
}

const holds = {
  paused: "Paused.", review: "Resolve interrupted work with record or defer.",
  empty: "No open batch. Check /vigil status.", permits: "No more direct child permits for this batch.",
  unknown: "Missing OMP telemetry.", capacity: "No free worker slots.",
  time: "Insufficient time after handoff reserve.", context: "Insufficient context after reserve.",
};
export function dispatchReason(i) {
  if (i.paused) return "paused";
  if (i.review) return "review";
  if (!i.pending) return "empty";
  if (i.permits <= 0) return "permits";
  if (!i.known) return "unknown";
  if (i.running >= i.maxWorkers) return "capacity";
  if (i.timeBudget < i.requiredSec) return "time";
  if (i.tokenBudget < i.requiredTokens) return "context";
  return "admit";
}

export function dispatchHold(data, now, metrics) {
  return holds[dispatchReason(dispatchInputs(data, now, metrics))] ?? "";
}

export function apply(data, op, now, metrics) {
  forecast(data, now, metrics);
  const event = { type: op.type, at: now };
  switch (op.type) {
    case "next":
      check(!data.pending.length, "Resolve every open checkpoint with record or defer first.");
      check(!metrics.running, "Drain the current session's async jobs before the next batch.");
      check(now < data.window.until, "Window expired. Resume with a fresh budget.");
      data.event = event;
      choose(data, now, metrics);
      return;
    case "pause":
      check(!metrics.running, "Drain this session's async jobs before pausing.");
      data.window.paused = true;
      break;
    case "spawn": {
      const reason = dispatchHold(data, now, metrics);
      check(!reason, reason);
      data.dispatches++;
      break;
    }
    case "record":
    case "defer": {
      const i = data.pending.findIndex(item => item.id === op.id);
      check(i !== -1, "Expected an open checkpoint ID.");
      event.id = op.id;
      if (op.type === "record") {
        seconds(op.spent);
        check(/^[0-9a-f]{64}$/.test(op.file?.sha256) && op.file.bytes > 0, "Expected an evidence file.");
        data.receipts.push({ id: op.id, at: now, spent: op.spent, sha256: op.file.sha256, bytes: op.file.bytes });
      } else {
        check(/^[A-Za-z0-9._-]{1,64}$/.test(op.reason ?? ""), "Supply a short reason code.");
        event.reason = op.reason;
      }
      data.pending.splice(i, 1);
      // A closed checkpoint cannot leave an unused launch permit behind.
      data.batchSize = Math.min(data.batchSize, data.dispatches + data.pending.length);
      if (!data.pending.length) data.review = false;
      break;
    }
    default: throw new Error("Unknown operation.");
  }
  data.event = event;
}
