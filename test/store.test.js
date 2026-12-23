import test from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { openStore } from "../src/store.js";

function fixture(t, initialise = true) {
  const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "vigil-store-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const repo = join(base, "working tree");
  const state = join(base, "private state");
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=VIGIL Test", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args,
  ], { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  if (initialise) git("commit", "-q", "--allow-empty", "-m", "Initial");
  return { base, repo, state, git };
}

function setEnv(t, key, value) {
  const old = process.env[key];
  t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  process.env[key] = value;
}

test("empty reads are inert, checkpoints survive reopening from a subdirectory and a symlink", t => {
  const { base, repo, state, git } = fixture(t);
  const store = openStore(repo, state);
  assert.deepEqual(store.binding, { root: repo, branch: "main", head: git("rev-parse", "HEAD"), namespace: "default" });
  assert.equal(store.read(), null);
  assert.equal(fs.existsSync(state), false);
  const obj = { done: ["A"], samples: [0.7, 1.4] };
  assert.deepEqual(store.commit(0, obj), { revision: 1, data: obj });
  obj.done.push("B");
  assert.deepEqual(store.read().data.done, ["A"]);
  fs.mkdirSync(join(repo, "sub"));
  fs.symlinkSync(join(repo, "sub"), join(base, "alias"));
  const reopened = openStore(join(base, "alias"), state);
  assert.equal(reopened.directory, store.directory);
  assert.deepEqual(reopened.commit(1, obj), { revision: 2, data: obj });
  assert.deepEqual(store.read(), { revision: 2, data: obj });
  assert.throws(() => store.commit(1, obj), /conflict/);
  for (const path of [state, store.directory, ...fs.readdirSync(store.directory).map(f => join(store.directory, f))]) {
    assert.equal(fs.statSync(path).mode & 0o077, 0);
  }
  assert.equal(git("status", "--porcelain"), "");
});

test("default root uses XDG_STATE_HOME and keeps worktrees separate", t => {
  const { base, repo, state, git } = fixture(t);
  setEnv(t, "XDG_STATE_HOME", state);
  const main = openStore(repo);
  assert.equal(main.directory.startsWith(join(state, "omp-vigil") + "/"), true);
  main.commit(0, { title: "original" });
  const second = join(base, "secondary");
  git("worktree", "add", "-q", "-b", "other", second);
  const other = openStore(second);
  assert.notEqual(other.directory, main.directory);
  assert.equal(other.read(), null);
  other.commit(0, { title: "different" });
  assert.equal(main.read().data.title, "original");
});

test("branch and HEAD drift hold both existing and reopened sessions, new programmes are independent", t => {
  const { repo, state, git } = fixture(t);
  const store = openStore(repo, state);
  store.commit(0, { done: [] });
  git("switch", "-qc", "different");
  assert.throws(() => store.read(), /differs/);
  assert.throws(() => openStore(repo, state).read(), /differs/);
  git("switch", "-q", "main");
  assert.equal(store.read().revision, 1);
  git("commit", "-q", "--allow-empty", "-m", "Advance");
  assert.throws(() => store.commit(1, {}), /differs/);
  assert.throws(() => openStore(repo, state).commit(1, {}), /differs/);
  const replacement = openStore(repo, state, "Run_02-more");
  assert.equal(replacement.read(), null);
  assert.equal(replacement.commit(0, {}).revision, 1);
  for (const invalid of ["../default", "", "_", 3, "p".repeat(49)]) {
    assert.throws(() => openStore(repo, state, invalid), /programme name/);
  }
});

test("unborn, detached and redirected checkouts fail closed", t => {
  const { repo, state, git } = fixture(t, false);
  assert.throws(() => openStore(repo, state), /committed HEAD/);
  git("commit", "-q", "--allow-empty", "-m", "Initial");
  git("checkout", "-q", "--detach");
  assert.throws(() => openStore(repo, state), /Detached HEAD/);
  setEnv(t, "GIT_DIR", join(repo, ".git"));
  assert.throws(() => openStore(repo, state), /override/);
  assert.equal(fs.existsSync(state), false);
});

test("state stays outside the checkout and refuses unsafe paths", t => {
  const { base, repo, state } = fixture(t);
  assert.throws(() => openStore(repo, "relative"), /absolute path/);
  assert.throws(() => openStore(repo, join(repo, "state")), /outside/);
  const alias = join(base, "alias");
  const original = openStore(repo, join(alias, "state"));
  fs.symlinkSync(repo, alias);
  assert.throws(() => original.commit(0, {}), /redirected/);
  assert.equal(fs.existsSync(join(repo, "state")), false);
  assert.throws(() => openStore(repo, join(alias, "state")), /outside/);
  const target = join(base, "target");
  fs.mkdirSync(target, { mode: 0o700 });
  fs.symlinkSync(target, state);
  assert.throws(() => openStore(repo, state).commit(0, {}), /private/);
  assert.deepEqual(fs.readdirSync(target), []);
  fs.unlinkSync(state);
  fs.mkdirSync(state);
  fs.chmodSync(state, 0o755);
  assert.throws(() => openStore(repo, state).read(), /private/);
});

test("invalid and lossy snapshots cannot silently advance a revision", t => {
  const { repo, state } = fixture(t);
  const store = openStore(repo, state);
  for (const bad of [undefined, { spent: Infinity }, { task: undefined }, { done: new Set() }]) {
    assert.throws(() => store.commit(0, bad), /lossless JSON/);
  }
  assert.equal(store.read(), null);
  assert.equal(fs.existsSync(state), false);
});

test("abandoned staging files are inert, corrupt or missing interior records block recovery", t => {
  const { repo, state } = fixture(t);
  const store = openStore(repo, state);
  store.commit(0, { done: ["A"] });
  const first = join(store.directory, fs.readdirSync(store.directory)[0]);
  fs.writeFileSync(join(store.directory, ".pending-" + randomUUID()), "{");
  assert.equal(store.read().revision, 1);
  store.commit(1, { done: ["A", "B"] });
  fs.writeFileSync(first, fs.readFileSync(first, "utf8").replace("\"A\"", "\"X\""));
  assert.throws(() => store.read(), /Corrupt/);
  assert.throws(() => store.commit(2, {}), /Corrupt/);
  fs.unlinkSync(first);
  assert.throws(() => store.read(), /Missing/);
  fs.symlinkSync(join(repo, ".git", "HEAD"), first);
  assert.throws(() => store.read(), /ELOOP|symlink/);
});

test("concurrent writers cannot replace a winning snapshot", async t => {
  const { repo, state } = fixture(t);
  const url = new URL("../src/store.js", import.meta.url).href;
  const source = `import { openStore } from ${JSON.stringify(url)}
    const store = openStore(process.argv[1], process.argv[2]);
    try {
      store.commit(0, { writer: process.argv[3] });
      console.log("won");
    } catch (error) {
      if (!error.message.includes("conflict")) throw error;
      console.log("lost");
    }`;
  const outcomes = await Promise.all(["A", "B", "C"].map(async writer => {
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--input-type=module", "-e", source, repo, state, writer,
    ]);
    return { writer, outcome: stdout.trim() };
  }));
  const winners = outcomes.filter(x => x.outcome === "won");
  assert.equal(winners.length, 1);
  assert.deepEqual(openStore(repo, state).read(), { revision: 1, data: { writer: winners[0].writer } });
});
