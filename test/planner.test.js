import test from "node:test";
import assert from "node:assert/strict";
import { leaves, recommend, validatePlan } from "../src/planner.js";

const part = (id, extra = {}) => ({
  id, title: `Review ${id}`, verify: `Evidence for ${id} recorded`, seconds: 10, tokens: 100, ...extra,
});
const task = (id, extra = {}) => part(id, { dependsOn: [], role: "reader", priority: 2, ...extra });
const plan = (...tasks) => ({ name: "Example", reserveSec: 5, reserveTokens: 20, maxWorkers: 4, tasks });
const window = { remainingSec: 15, remainingTokens: 420 };
const ids = result => result.selected.map(item => item.id);

const staged = plan(
  task("publish", { dependsOn: ["build"], priority: 5 }),
  task("build", { dependsOn: ["audit"], role: "writer", seconds: 30, tokens: 700,
    parts: [part("patch"), part("test")] }),
  task("audit"),
);

test("leaf expansion preserves order, verification and parent role", () => {
  assert.equal(validatePlan(staged), staged);
  const flat = leaves(staged);
  assert.deepEqual(flat.map(p => p.id), ["publish", "patch", "test", "audit"]);
  assert.deepEqual(flat[1], { ...part("patch"), parentId: "build", role: "writer", priority: 2 });
});

test("advances one checkpoint at a time and unblocks children only after all parts", () => {
  const done = [];
  for (const id of ["audit", "patch", "test", "publish"]) {
    const result = recommend(staged, { ...window, done });
    assert.equal(result.status, "ready");
    assert.equal(result.completed, done.length);
    assert.equal(result.total, 4);
    assert.deepEqual(ids(result), [id]);
    if (id !== "publish") assert.match(result.deferred.find(d => d.id === "publish").reason, /build/);
    done.push(id);
  }
  const result = recommend(staged, { remainingSec: 0, remainingTokens: 0, done: done.reverse() });
  assert.equal(result.status, "complete");
  assert.equal(result.completed, 4);
  assert.deepEqual(result.deferred, []);
  assert.deepEqual(result.selected, []);
});

test("requires all dependencies for a join and rejects inconsistent resume state", () => {
  const join = plan(task("a"), task("b"), task("c", { dependsOn: ["a", "b"] }));
  assert.deepEqual(ids(recommend(join, { ...window, done: ["a"] })), ["b"]);
  for (const done of [["build"], ["bogus"], ["audit", "audit"], ["patch"], ["audit", "test"],
    ["audit", "patch", "publish"]]) {
    assert.throws(() => recommend(staged, { ...window, done }), /done|dependencies|out-of-order/);
  }
});

test("honours exact reserve boundaries and keeps parallel time separate from total tokens", () => {
  const p = plan(task("a"), task("b"), task("c"));
  const result = recommend(p, { ...window, remainingTokens: 220 });
  assert.equal(result.timeBudgetSec, 10);
  assert.equal(result.tokenBudget, 200);
  assert.deepEqual(ids(result), ["a", "b"]);
  assert.match(result.deferred[0].reason, /100 tokens/);
  assert.deepEqual(ids(recommend(p, { ...window, remainingTokens: 219 })), ["a"]);
  assert.equal(recommend(p, { ...window, remainingTokens: 119 }).status, "hold");
  assert.equal(recommend(p, { ...window, remainingSec: 14 }).status, "hold");
  const expired = recommend(p, { remainingSec: 0, remainingTokens: 0 });
  assert.equal(expired.status, "hold");
  assert.equal(expired.timeBudgetSec, 0);
  assert.equal(expired.tokenBudget, 0);
});

test("does not invent checkpoints or skip the first unfinished part", () => {
  const p = plan(task("big", { priority: 5, seconds: 40 }),
    task("staged", { parts: [part("slow", { seconds: 20 }), part("tiny", { seconds: 1 })] }), task("fit"));
  const result = recommend(p, window);
  assert.deepEqual(ids(result), ["fit"]);
  assert.deepEqual(result.deferred.map(x => x.id), ["big", "slow"]);
  assert.match(result.deferred[0].reason, /40s, 10s/);
});

test("one writer per batch, worker ceiling, capacity and stable priority", () => {
  const p = plan(task("first", { role: "writer" }), task("top", { role: "writer", priority: 5 }),
    task("short", { seconds: 5 }), task("cheap", { seconds: 5, tokens: 40 }), task("a"), task("b"));
  const result = recommend(p, window);
  assert.deepEqual(ids(result), ["top", "cheap", "short", "a"]);
  assert.match(result.deferred.find(x => x.id === "first").reason, /writer/);
  assert.deepEqual(ids(recommend(p, { ...window, capacity: 2 })), ["top", "cheap"]);
  assert.deepEqual(ids(recommend({ ...p, maxWorkers: 1 }, window)), ["top"]);
  const none = recommend(p, { ...window, capacity: 0 });
  assert.equal(none.status, "hold");
  assert.match(none.deferred[0].reason, /slot/);
});

test("uses role-specific rolling p80, ceiling and bounds without mutating inputs", () => {
  const p = plan(task("check"), task("edit", { role: "writer" }));
  const samples = { reader: [3, 0.2, 2, 0.1, 10], writer: [0.05] };
  const before = structuredClone({ p, samples });
  const result = recommend(p, { ...window, samples });
  assert.deepEqual(ids(result), ["edit"]);
  assert.equal(result.selected[0].estimatedSec, 10);
  assert.match(result.deferred[0].reason, /30s/);
  assert.deepEqual({ p, samples }, before);
  const estimate = reader => recommend(p, { ...window, remainingSec: 50, samples: { reader } })
    .selected.find(x => x.id === "check").estimatedSec;
  assert.equal(estimate([10]), 40);
  assert.equal(estimate([1.25]), 13);
  assert.equal(estimate([...Array(10).fill(4), ...Array(20).fill(1)]), 10);
});

test("rejects ambiguous IDs, cycles, duplicate edges, unknown tasks and dependencies on parts", () => {
  for (const id of ["constructor", "__proto__", "prototype", "toString", "a b", "a/b", "a".repeat(65)]) {
    assert.throws(() => validatePlan(plan(task(id))), /ID/);
  }
  assert.throws(() => leaves(plan(task("a"), task("b", { parts: [part("a")] }))), /Duplicate/);
  assert.throws(() => validatePlan(plan(task("a", { dependsOn: ["a"] }))), /cycle/);
  assert.throws(() => validatePlan(plan(task("a", { dependsOn: ["b"] }), task("b", { dependsOn: ["a"] }))), /cycle/);
  assert.throws(() => validatePlan(plan(task("a"), task("b", { dependsOn: ["a", "a"] }))), /duplicate/);
  assert.throws(() => validatePlan(plan(task("a", { dependsOn: ["b"] }))), /unknown/);
  assert.throws(() => validatePlan(plan(...staged.tasks, task("x", { dependsOn: ["test"] }))), /top-level/);
});

test("rejects malformed plans and undeclared fields at each level", () => {
  for (const change of [{ name: "" }, { name: "bad\nname" }, { reserveSec: 0 }, { reserveTokens: 1.2 },
    { maxWorkers: 5 }, { maxWorkers: 0 }, { tasks: [] }, { shell: "noop" }, JSON.parse('{"__proto__": {}}')]) {
    assert.throws(() => validatePlan({ ...staged, ...change }));
  }
  for (const change of [{ verify: " " }, { title: "bad\x1b[2J" }, { title: "bad\u202e" }, { priority: 6 },
    { role: "owner" }, { seconds: Infinity }, { seconds: Number.MAX_SAFE_INTEGER }, { tokens: -1 },
    { dependsOn: "a" }, { parts: [] }, { parts: [part("b", { role: "writer" })] }, { command: "noop" }]) {
    assert.throws(() => validatePlan(plan(task("a", change))));
  }
});

test("invalid budgets, capacity and history fail closed", () => {
  for (const change of [{ remainingSec: -1 }, { remainingTokens: "100" }, { capacity: 5 }, { capacity: 0.5 },
    { samples: null }, { samples: { foo: [] } }, { samples: { writer: [0] } }, { samples: { reader: [NaN] } },
    { samples: { writer: null } }, { done: "audit" }, { deadline: 0 }]) {
    assert.throws(() => recommend(staged, { ...window, ...change }));
  }
});
