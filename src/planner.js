// Pure planning. Titles and acceptance criteria are data and never executed.
const BASE_FIELDS = ["id", "title", "verify", "seconds", "tokens"];
const TASK_FIELDS = [...BASE_FIELDS, "dependsOn", "role", "priority", "parts"];
const ROLES = ["reader", "writer"];
const MAX_SLOWDOWN = 4;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function record(value, keys, path) {
  check(value !== null && typeof value === "object" &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)), `${path} must be a plain object`);
  for (const key of Reflect.ownKeys(value)) {
    check(keys.includes(key), `${path} contains an unknown field ${JSON.stringify(String(key))}`);
  }
}

function integer(n, path, min = 1, max = Number.MAX_SAFE_INTEGER) {
  check(Number.isSafeInteger(n) && n >= min && n <= max, `${path} must be an integer in [${min}, ${max}]`);
}

function text(value, path) {
  check(typeof value === "string" && value.length && value === value.trim() &&
    !/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value), `${path} must be a nonempty, trimmed single line without control characters`);
}

function identifier(id, path) {
  check(typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id) &&
    id !== "prototype" && !Object.hasOwn(Object.prototype, id), `${path} is an invalid or reserved ID`);
}

function checkItem(item, fields, path, ids) {
  record(item, fields, path);
  identifier(item.id, `${path}.id`);
  check(!ids.has(item.id), `Duplicate ID ${item.id}`);
  ids.add(item.id);
  text(item.title, `${path}.title`);
  text(item.verify, `${path}.verify`);
  integer(item.seconds, `${path}.seconds`, 1, Math.floor(Number.MAX_SAFE_INTEGER / MAX_SLOWDOWN));
  integer(item.tokens, `${path}.tokens`);
}

function checkGraph(tasks) {
  const children = new Map(tasks.map(t => [t.id, []]));
  const pending = new Map();
  const ready = [];
  for (const task of tasks) {
    const deps = task.dependsOn;
    check(new Set(deps).size === deps.length, `${task.id} has duplicate dependencies`);
    for (const id of deps) {
      identifier(id, `${task.id}.dependsOn`);
      check(children.has(id), `${task.id} requires unknown top-level task ${id}`);
      children.get(id).push(task.id);
    }
    pending.set(task.id, deps.length);
    if (!deps.length) ready.push(task.id);
  }
  // Kahn's algorithm also handles very deep dependency chains without recursion.
  for (const id of ready) {
    for (const child of children.get(id)) {
      const count = pending.get(child) - 1;
      pending.set(child, count);
      if (!count) ready.push(child);
    }
  }
  check(ready.length === tasks.length, "Dependency cycle in plan");
}

export function validatePlan(plan) {
  record(plan, ["name", "reserveSec", "reserveTokens", "maxWorkers", "tasks"], "plan");
  text(plan.name, "name");
  integer(plan.reserveSec, "reserveSec");
  integer(plan.reserveTokens, "reserveTokens");
  integer(plan.maxWorkers, "maxWorkers", 1, 4);
  check(Array.isArray(plan.tasks) && plan.tasks.length, "tasks must be a nonempty array");
  const ids = new Set();
  for (const [index, task] of plan.tasks.entries()) {
    checkItem(task, TASK_FIELDS, `tasks[${index}]`, ids);
    integer(task.priority, `${task.id}.priority`, 1, 5);
    check(ROLES.includes(task.role), `${task.id}.role must be reader or writer`);
    check(Array.isArray(task.dependsOn), `${task.id}.dependsOn must be an array`);
    if (Object.hasOwn(task, "parts")) {
      check(Array.isArray(task.parts) && task.parts.length, `${task.id}.parts must be a nonempty array`);
      for (const [i, part] of task.parts.entries()) {
        checkItem(part, BASE_FIELDS, `${task.id}.parts[${i}]`, ids);
      }
    }
  }
  checkGraph(plan.tasks);
  return plan;
}

function expand(task) {
  return (task.parts ?? [task]).map(({ id, title, verify, seconds, tokens }) => ({
    id, title, verify, seconds, tokens, parentId: task.id, role: task.role, priority: task.priority,
  }));
}

export function leaves(plan) {
  return validatePlan(plan).tasks.flatMap(expand);
}

// A single lucky fast run cannot lower the original estimate. The rolling
// window lets a slowdown age out, while the cap limits the effect of outliers.
function slowdown(ratios, role) {
  check(Array.isArray(ratios), `samples.${role} must be an array`);
  for (const ratio of ratios) {
    check(Number.isFinite(ratio) && ratio > 0, `samples.${role} must contain positive finite ratios`);
  }
  if (!ratios.length) return 1;
  const recent = ratios.slice(-20).sort((a, b) => a - b);
  return Math.min(MAX_SLOWDOWN, Math.max(1, recent[Math.ceil(recent.length * 0.8) - 1]));
}

function frontier(tasks, done) {
  check(Array.isArray(done), "done must be an array of leaf IDs");
  const finished = new Set(done);
  check(finished.size === done.length, "Duplicate ID in done");
  const complete = new Set();
  const pending = [];
  let total = 0;
  let matched = 0;
  for (const task of tasks) {
    const parts = expand(task);
    total += parts.length;
    const next = parts.findIndex(p => !finished.has(p.id));
    if (next === -1) {
      complete.add(task.id);
      matched += parts.length;
    } else {
      check(!parts.slice(next + 1).some(p => finished.has(p.id)), `${task.id} has out-of-order checkpoints`);
      pending.push({ task, leaf: parts[next] });
      matched += next;
    }
  }
  check(matched === done.length, "done contains an unknown or non-leaf ID");
  for (const task of tasks) {
    if (finished.has(task.parts?.[0].id ?? task.id)) {
      check(task.dependsOn.every(id => complete.has(id)), `${task.id} has progress before its dependencies`);
    }
  }
  return { complete, pending, total };
}

/** Recommend one concurrent batch. Time is per worker, tokens are shared.
 * A task with parts advances by one declared, independently verifiable part.
 * Work that needs finer decomposition remains on hold.
 */
export function recommend(plan, options) {
  validatePlan(plan);
  record(options, ["remainingSec", "remainingTokens", "capacity", "done", "samples"], "options");
  const { remainingSec, remainingTokens, done = [], samples = {}, capacity = 4 } = options;
  integer(remainingSec, "remainingSec", 0);
  integer(remainingTokens, "remainingTokens", 0);
  integer(capacity, "capacity", 0, 4);
  record(samples, ROLES, "samples");
  const factors = {};
  for (const role of ROLES) factors[role] = slowdown(Object.hasOwn(samples, role) ? samples[role] : [], role);
  const { complete, pending, total } = frontier(plan.tasks, done);
  const timeBudgetSec = Math.max(0, remainingSec - plan.reserveSec);
  const tokenBudget = Math.max(0, remainingTokens - plan.reserveTokens);
  const availableSlots = Math.min(capacity, plan.maxWorkers);
  let tokensLeft = tokenBudget;
  let writer = false;
  const selected = [];
  const deferred = [];
  const candidates = [];
  for (const { task, leaf } of pending) {
    const waiting = task.dependsOn.filter(id => !complete.has(id));
    if (waiting.length) {
      deferred.push({ id: leaf.id, reason: `Waiting for ${waiting.join(", ")}` });
    } else {
      candidates.push({ ...leaf, estimatedSec: Math.ceil(leaf.seconds * factors[leaf.role]) });
    }
  }
  candidates.sort((a, b) => b.priority - a.priority || a.estimatedSec - b.estimatedSec || a.tokens - b.tokens);
  for (const leaf of candidates) {
    const reasons = [];
    if (leaf.estimatedSec > timeBudgetSec) reasons.push(`needs ${leaf.estimatedSec}s, ${timeBudgetSec}s after reserve`);
    if (leaf.tokens > tokensLeft) reasons.push(`needs ${leaf.tokens} tokens, ${tokensLeft} left after reserve and selections`);
    if (selected.length >= availableSlots) reasons.push("no worker slot available");
    if (leaf.role === "writer" && writer) reasons.push("writer already selected");
    if (reasons.length) {
      deferred.push({ id: leaf.id, reason: reasons.join(", ") });
      continue;
    }
    selected.push(leaf);
    tokensLeft -= leaf.tokens;
    if (leaf.role === "writer") writer = true;
  }
  return {
    status: selected.length ? "ready" : pending.length ? "hold" : "complete",
    selected, deferred, completed: done.length, total, timeBudgetSec, tokenBudget, availableSlots,
  };
}
