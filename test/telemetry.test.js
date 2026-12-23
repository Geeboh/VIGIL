import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTrace, readTrace, replay, projector } from "../src/telemetry.js";
import { dispatchReason } from "../src/supervisor.js";

test("private trace detects corrupted and torn records, unclosed trace is not clean", t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "vigil-trace-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const trace = createTrace(join(dir, "programme"));
  trace.append({ kind: "start", at: 100 });
  trace.close();
  assert.equal(fs.statSync(trace.file).mode & 0o777, 0o600);
  assert.equal(replay(readTrace(trace.file)).cleanEnd, false);
  const raw = fs.readFileSync(trace.file, "utf8");
  fs.writeFileSync(trace.file, raw.replace("100", "101"));
  assert.throws(() => readTrace(trace.file), /chain/);
  fs.writeFileSync(trace.file, raw.slice(0, -1));
  assert.throws(() => readTrace(trace.file), /tail/);
});

test("bounded projection preserves counts, does not serialize host data and salts identities per trace", () => {
  const raw = { running: Array.from({length: 200}, () => ({id: "raw", type: "task", label: "secret"})), recent: [] };
  const a = projector(), b = projector(), result = a.snapshot(raw);
  assert.equal(result.runningCount, 200);
  assert.equal(result.running.length, 128);
  assert.equal(result.truncated, true);
  assert.notEqual(a.opaque("raw"), b.opaque("raw"));
  assert.doesNotMatch(JSON.stringify(result), /raw|secret/);
  assert.equal(a.snapshot({running: []}), null);
});

test("deterministic short and long budgets, changing contexts and slow inference", () => {
  const base = { paused: false, review: false, pending: 1, permits: 1, known: true, running: 0,
    maxWorkers: 4, timeBudget: 120, requiredSec: 90, tokenBudget: 2000, requiredTokens: 1000 };
  const cases = [ [base, "admit"], [{...base,timeBudget: 89}, "time"],
    [{...base,tokenBudget: 999}, "context"], [{...base,known: false}, "unknown"],
    [{...base,timeBudget: 900}, "admit"], [{...base,running: 4}, "capacity"] ];
  const events = cases.map(([inputs, proposed], i) => ({ kind: "decision", at: i, inputs, proposed,
    actual: proposed === "admit" ? "allowed" : "blocked" }));
  assert.ok(replay(events).decisions.every(d => d.match));
  assert.equal(dispatchReason({...base,requiredSec: 121}), "time");
});

test("replay distinguishes unknown predicates, actual block and observed drain", () => {
  const inputs = {paused:false, review:false,pending:1,permits:1,running:0,maxWorkers:4,known:true,
    timeBudget:100,requiredSec:1,tokenBudget:100,requiredTokens:1};
  const snapshot = runningCount => ({runningCount,running:[],recent:[]});
  const events = [
    {kind:"decision",at:1,inputs:null,proposed:null,actual:"blocked",jobs:snapshot(0)},
    {kind:"decision",at:2,inputs,proposed:"admit",actual:"blocked",jobs:snapshot(1)},
    {kind:"sample",at:3,jobs:snapshot(0)},
    {kind:"sample",at:4,jobs:snapshot(0)},
  ];
  const r = replay(events);
  assert.deepEqual(r.decisions.map(d=>[d.match,d.gateAgreement]), [[null,null],[true,false]]);
  assert.equal(r.drainAt,3);
  assert.equal(replay([events[0]]).drainAt,null);
  assert.equal(replay([events[1],{kind:"sample",jobs:null},events[2]]).drainAt,null);
});
