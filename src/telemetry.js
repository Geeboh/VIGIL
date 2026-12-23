// Observer-only projection of documented OMP data. Never serialize host objects.
import { createHmac, randomBytes, randomUUID, createHash } from "node:crypto";
import * as fs from "node:fs";
import { join, dirname } from "node:path";
import { dispatchReason } from "./supervisor.js";

const integer = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const oneOf = (v, allowed) => allowed.includes(v) ? v : null;
const sha = s => createHash("sha256").update(s).digest("hex");
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_ROWS = 10000;
const MAX_JOBS = 128;

export function projector(key = randomBytes(32)) {
  const opaque = value => typeof value === "string" && value.length > 0
    ? createHmac("sha256", key).update(value).digest("hex") : null;
  const job = j => ({
    id: opaque(j?.id), worker: opaque(j?.agentId),
    type: oneOf(j?.type, ["task", "eval", "bash", "extension"]),
    status: oneOf(j?.status, ["running", "completed", "failed", "cancelled"]),
    registeredAt: integer(j?.startTime), settledAt: integer(j?.endTime),
    progress: Number.isFinite(j?.completionPercent) && j.completionPercent >= 0 && j.completionPercent <= 100
      ? j.completionPercent : null,
  });
  return {
    opaque,
    snapshot(raw) {
      if (!Array.isArray(raw?.running) || !Array.isArray(raw?.recent)) return null;
      return {
        runningCount: raw.running.length, recentCount: raw.recent.length,
        running: raw.running.slice(0, MAX_JOBS).map(job),
        recent: raw.recent.slice(0, MAX_JOBS).map(job),
        truncated: raw.running.length > MAX_JOBS || raw.recent.length > MAX_JOBS,
      };
    },
    model(ctx, effort) {
      return {
        provider: opaque(ctx.model?.provider), model: opaque(ctx.model?.id),
        effort: oneOf(effort, ["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
      };
    },
  };
}

export function createTrace(directory) {
  // The programme store rejects extra files; use a private sibling under its
  // already validated state root. Never place traces inside the checkout.
  const path = directory + ".traces";
  fs.mkdirSync(path, { mode: 0o700, recursive: true });
  const stat = fs.lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077))
    throw new Error("Trace directory must be private and not a symlink.");
  const file = join(path, randomUUID() + ".jsonl");
  const fd = fs.openSync(file, "wx", 0o600);
  let previous = null, sequence = 0, bytes = 0, closed = false;
  const project = projector();
  function close() {
    if (!closed) { closed = true; fs.closeSync(fd); }
  }
  function append(event) {
    if (closed) throw new Error("Trace closed.");
    const body = { version: 1, sequence: sequence + 1, previous, event };
    const hash = sha(JSON.stringify(body));
    const line = JSON.stringify({ ...body, hash }) + "\n";
    const size = Buffer.byteLength(line);
    if (sequence >= MAX_ROWS || bytes + size > MAX_BYTES) {
      close(); throw new Error("Trace limit reached.");
    }
    try {
      fs.writeFileSync(fd, line);
      fs.fsyncSync(fd);
    } catch (error) { close(); throw error; }
    sequence++; bytes += size; previous = hash;
  }
  try {
    for (const dir of [path, dirname(path)]) {
      const d = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
      try { fs.fsyncSync(d); } finally { fs.closeSync(d); }
    }
  } catch (error) { close(); throw error; }
  return { file, project, append, close };
}

export function readTrace(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES || stat.mode & 0o077 || stat.uid !== process.getuid()) throw new Error("Invalid private trace.");
    const raw = fs.readFileSync(fd, "utf8");
    if (!raw.endsWith("\n")) throw new Error("Incomplete trace tail.");
    const lines = raw.slice(0, -1).split("\n");
    if (lines.length > MAX_ROWS) throw new Error("Trace exceeds row limit.");
    let previous = null;
    return lines.map((line, i) => {
      const { hash, ...body } = JSON.parse(line);
      if (body.version !== 1 || body.sequence !== i + 1 || body.previous !== previous ||
          hash !== sha(JSON.stringify(body))) throw new Error("Invalid trace chain.");
      previous = hash;
      return body.event;
    });
  } finally { fs.closeSync(fd); }
}

// Replay the actual dispatch predicate, not a separate approximate scheduler.
// Only infer what snapshots establish: registration, settlement, observed drain.
// A pre-registered job is not proof that inference has started.
export function replay(events) {
  const decisions = [], jobs = new Map();
  let peakRunning = 0, missing = 0, drainAt = null, previousRunning = null, interrupted = false, ended = false, inFlightAtEnd = null;
  for (const event of events) {
    if (event.kind === "decision") {
      const predicted = event.inputs ? dispatchReason(event.inputs) : null;
      decisions.push({ at: event.at, worker: event.worker, predicted,
        recorded: event.proposed, actual: event.actual,
        match: predicted === null || event.proposed === null ? null : predicted === event.proposed,
        gateAgreement: predicted === null ? null : (predicted === "admit") === (event.actual === "allowed") });
    }
    if (event.kind === "end") { ended = true; interrupted = event.reason === "shutdown"; inFlightAtEnd = integer(event.inFlight); }
    if ("jobs" in event) {
      if (!event.jobs) { missing++; previousRunning = null; drainAt = null; continue; }
      peakRunning = Math.max(peakRunning, event.jobs.runningCount);
      if (event.jobs.runningCount > 0) drainAt = null;
      else if (previousRunning > 0) drainAt = event.at;
      previousRunning = event.jobs.runningCount;
      for (const j of [...event.jobs.running, ...event.jobs.recent]) {
        if (!j.id || j.type !== "task") continue;
        jobs.set(j.id, { ...j, firstObservedAt: jobs.get(j.id)?.firstObservedAt ?? event.at });
      }
    }
  }
  const byWorker = new Map();
  for (const job of jobs.values()) {
    if (!job.worker) continue;
    if (!byWorker.has(job.worker)) byWorker.set(job.worker, []);
    byWorker.get(job.worker).push(job);
  }
  return {
    // Candidates only: registration may predate the hook. Retries/reused keys
    // are ambiguous, and do not prove any specific attempt actually executed.
    decisions: decisions.map(d => {
      const candidates = d.worker ? (byWorker.get(d.worker) ?? []) : [];
      return { ...d, candidateCount: candidates.length, candidateJobs: candidates.slice(0, 4).map(j => j.id) };
    }),
    jobs: [...jobs.values()],
    peakRunning, missing, drainAt, interrupted, inFlightAtEnd, cleanEnd: ended && inFlightAtEnd === 0,
    // A held job normally never executes. No counterfactual claim is justified.
    falseHolds: null,
  };
}
