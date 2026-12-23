import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "../src/index.js";
import { openStore } from "../src/store.js";

const plan = fileURLToPath(new URL("../examples/plan.json", import.meta.url));

function fixture(t) {
  const base = fs.mkdtempSync(join(tmpdir(), "vigil-host-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const repo = join(base, "repo"), root = join(base, "store");
  const evidence = join(base, "report with spaces.txt");
  fs.writeFileSync(evidence, "sensitive test output");
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=VIGIL fixture", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgSign=false", ...args,
  ], { cwd: repo });
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "Initial");
  const env = { time: 1000, free: 5200, running: [], name: "A" };
  const state = () => openStore(repo, root, "test").read();
  function session(name) {
    const hooks = {}, notes = [];
    let command;
    const ctx = {
      agent: { kind: "main" }, cwd: repo, sessionManager: { getSessionId: () => name ?? env.name },
      ui: { notify: (text, level) => notes.push({text, level}), setStatus: () => {} },
      getContextBreakdown: async () => ({ freeTokens: env.free }),
      getAsyncJobSnapshot: () => ({ running: env.running }),
    };
    register({
      registerCommand: (id, def) => { assert.equal(id, "vigil"); command = def.handler; },
      on: (id, callback) => { hooks[id] = callback; },
    }, { root, namespace: "test", clock: () => env.time });
    async function run(args, level = "info") {
      await command(args, ctx);
      const note = notes.pop();
      assert.equal(note.level, level, note.text);
      return note.text;
    }
    return { ctx, run, hooks,
      spawn: () => hooks.before_subagent_spawn({}, ctx),
      advice: () => hooks.before_agent_start({}, ctx),
    };
  }
  return { ...session(), session, evidence, state, env, git, repo, root };
}

test("idle hooks, help, status and invalid requests create no store", async t => {
  const f = fixture(t);
  assert.equal(await f.spawn(), undefined);
  assert.equal(await f.advice(), undefined);
  assert.match(await f.run("help"), /VIGIL/);
  assert.match(await f.run(""), /no programme/);
  await f.run("run arbitrary shell", "error");
  await f.run("start 0 " + plan, "error");
  await f.run("start 240 " + f.evidence, "error");
  f.ctx.agent.kind = "sub";
  await f.run("start 480 " + plan, "error");
  assert.equal(fs.existsSync(f.root), false);
});

test("explicitly armed session limits direct dispatch and leaves host policy intact", async t => {
  const f = fixture(t);
  assert.match(await f.run("start 480 " + plan), /roundtrip/);
  const advice = await f.advice();
  assert.deepEqual(Object.keys(advice), ["message"]);
  assert.match(advice.message.content, /audit/);
  assert.equal(advice.message.display, false);
  const results = await Promise.all([f.spawn(), f.spawn(), f.spawn()]);
  assert.equal(results.filter(x => !x).length, 2);
  assert.equal(results.filter(x => x?.block).length, 1);
  assert.equal(f.state().data.dispatches, 2);
  await f.run("next", "error");
  await f.run("start 480 " + plan, "error");
  assert.equal(f.state().revision, 3);
});

test("time, telemetry, missing capacity and adjusted context guard direct dispatch", async t => {
  const f = fixture(t);
  await f.run("start 480 " + plan);
  f.env.free = 4700;
  assert.match((await f.spawn()).reason, /context/);
  f.env.free = undefined;
  assert.equal((await f.spawn()).block, true);
  f.env.free = 5200;
  f.env.running = Array(4).fill({});
  assert.equal((await f.spawn()).block, true);
  await f.run("pause", "error");
  f.env.running = [];
  f.env.time += 151000;
  assert.match((await f.spawn()).reason, /time/);
  assert.equal(f.state().revision, 1);
  f.env.time += 480000;
  await f.run("record audit 121 " + f.evidence);
  assert.equal(f.state().data.receipts.length, 1);
});

test("operator attestations retain only evidence fingerprints and influence later estimates", async t => {
  const f = fixture(t);
  await f.run("start 480 " + plan);
  await f.run("record notes 10 " + f.evidence, "error");
  await f.run("record audit 10 missing-file", "error");
  await f.run("record audit 240 " + f.evidence);
  await f.run("record audit 240 " + f.evidence, "error");
  await f.run("defer roundtrip retry");
  assert.match(await f.run("next"), /no checkpoint currently fits/);
  assert.equal(f.state().data.pending.length, 0);
  assert.doesNotMatch(JSON.stringify(f.state()), /sensitive test output|report with spaces/);
  await f.run("pause");
  await f.run("resume 800");
  assert.equal(f.state().data.pending[0].estimatedSec, 480);
  assert.equal(f.git("status", "--porcelain").toString(), "");
});

test("fresh factory has no ownership, force-exit recovery reconciles before redispatch", async t => {
  const f = fixture(t);
  await f.run("start 480 " + plan);
  const other = f.session("B");
  await other.run("resume 900", "error");
  await other.run("defer audit busy", "error");
  assert.equal(await other.spawn(), undefined);
  f.env.time += 481000;
  assert.match(await other.run("resume 900"), /Reconcile interrupted/);
  assert.equal((await f.spawn()).block, true);
  assert.equal((await other.spawn()).block, true);
  await other.run("record audit 120 " + f.evidence);
  await other.run("defer roundtrip interrupted");
  await other.run("next");
  assert.deepEqual(f.state().data.pending.map(p => p.id), ["roundtrip"]);
  await other.run("pause");
  assert.equal(await other.spawn(), undefined);
});

test("a changed branch blocks armed dispatch and state transitions", async t => {
  const f = fixture(t);
  await f.run("start 480 " + plan);
  f.git("switch", "-qc", "other");
  assert.equal((await f.spawn()).block, true);
  await f.run("defer audit changed", "error");
  assert.match((await f.advice()).message.content, /hold/);
});

test("new sessions and child sessions never inherit the parent watch", async t => {
  const f = fixture(t);
  await f.run("start 480 " + plan);
  f.env.name = "B";
  assert.equal(await f.advice(), undefined);
  await f.run("pause", "error");
  f.env.name = "A";
  f.ctx.agent.kind = "sub";
  assert.equal(await f.advice(), undefined);
  assert.equal(await f.spawn(), undefined);
  f.ctx.agent.kind = "main";
  f.hooks.session_shutdown({}, f.ctx);
  await f.run("pause", "error");
  assert.equal(f.state().revision, 1);
});

test("completed plan stops issuing direct child permits without claiming project acceptance", async t => {
  const f = fixture(t);
  f.env.free = 20000;
  await f.run("start 3600 " + plan);
  for (const id of ["roundtrip", "audit"]) await f.run("record " + id + " 90 " + f.evidence);
  await f.run("next");
  await f.run("record interrupt 600 " + f.evidence);
  await f.run("next");
  assert.match(await f.run("record notes 100 " + f.evidence), /acceptance remains separate/);
  assert.equal((await f.spawn()).block, true);
  assert.equal(f.state().data.receipts.length, 4);
});

test("count all other jobs and exclude only the exact task being dispatched", async t => {
  const f = fixture(t);
  await f.run("start 480 " + plan);
  const hook = (kind, key) => f.hooks.before_subagent_spawn({ invocationKind: kind, spawnKey: key }, f.ctx);
  f.env.running = [{ type: "task", agentId: "child" }, {}, {}, {}];
  assert.equal((await hook("eval", "child")).block, true);
  assert.equal((await hook("task", "other")).block, true);
  assert.equal((await hook("task", undefined)).block, true);
  f.env.running.push({ type: "task", agentId: "child" });
  assert.equal((await hook("task", "child")).block, true);
  f.env.running.pop();
  assert.equal(await hook("task", "child"), undefined);
  assert.equal(f.state().data.dispatches, 1);
});

test("a move during telemetry collection leaves the original checkout untouched", async t => {
  const f = fixture(t);
  let live = f.repo;
  f.ctx.sessionManager.getCwd = () => live;
  f.ctx.getContextBreakdown = async () => { live += "/different"; return { freeTokens: 5200 }; };
  assert.match(await f.run("start 480 " + plan, "error"), /session changed/);
  assert.equal(f.state(), null);
});

test("a timed-out context estimate cannot consume a permit after the hook returns", async t => {
  const f = fixture(t);
  await f.run("start 480 " + plan);
  let finish;
  f.ctx.getContextBreakdown = () => new Promise(resolve => { finish = resolve; });
  assert.equal((await f.spawn()).block, true);
  finish({ freeTokens: 5200 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.state().revision, 1);
});
