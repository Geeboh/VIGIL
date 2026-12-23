// Immutable local snapshots. The store never invokes a shell or writes to Git.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";

const F = fs.constants;
const maxBytes = 8 * 1024 * 1024;
const digest = value => createHash("sha256").update(value).digest("hex");
const conflict = () => new Error("Checkpoint revision conflict. Read current status before retrying.");
const nameOf = revision => String(revision).padStart(12, "0") + ".json";

function checkout(cwd, namespace) {
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE",
    "GIT_SHALLOW_FILE", "GIT_GRAFT_FILE", "GIT_QUARANTINE_PATH"]) {
    if (key in process.env) throw new Error(`Refusing Git path override ${key}.`);
  }
  let output;
  try {
    output = execFileSync("git", ["rev-parse", "--show-toplevel", "HEAD", "--symbolic-full-name", "HEAD", "--"], {
      cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 1500,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
    });
  } catch {
    throw new Error("VIGIL needs an existing Git worktree with a committed HEAD on a named branch.");
  }
  const [path, head, ref, separator] = output.split("\n");
  if (separator !== "--" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head) || !ref.startsWith("refs/heads/")) {
    throw new Error("Cannot bind Git checkout. Detached HEAD and ambiguous paths are unsupported.");
  }
  const root = fs.realpathSync(path);
  if (!inside(root, cwd)) throw new Error("Git root does not contain this working directory.");
  return Object.freeze({ root, branch: ref.slice("refs/heads/".length), head, namespace });
}

function inside(parent, child) {
  const path = relative(parent, child);
  return path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path);
}

// Resolve existing ancestors before mkdir, including a redirected XDG parent.
function physicalPath(path) {
  let ancestor = path;
  while (!fs.lstatSync(ancestor, { throwIfNoEntry: false })) ancestor = dirname(ancestor);
  return join(fs.realpathSync(ancestor), relative(ancestor, path));
}

function defaultRoot() {
  const xdg = process.env.XDG_STATE_HOME;
  return join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".local", "state"), "omp-vigil");
}

function checkPrivate(stat, type) {
  if (!stat[type]() || (stat.mode & 0o077) || stat.uid !== process.getuid()) {
    throw new Error("VIGIL state must be private, owned by this user and free of symlinks.");
  }
}

function syncDirectory(path) {
  const fd = fs.openSync(path, F.O_RDONLY | F.O_DIRECTORY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function privateDirectory(path, create) {
  if (create) {
    const first = fs.mkdirSync(path, { recursive: true, mode: 0o700 });
    if (first) {
      for (let p = path; ; p = dirname(p)) {
        syncDirectory(dirname(p));
        if (p === first || p === dirname(p)) break;
      }
    }
  }
  const stat = fs.lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  checkPrivate(stat, "isDirectory");
  return true;
}

function snapshot(path) {
  const fd = fs.openSync(path, F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    checkPrivate(stat, "isFile");
    if (stat.size > maxBytes) throw new Error("Checkpoint exceeds 8 MiB.");
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function encode(binding, revision, previous, data) {
  const body = { format: 1, binding, revision, previous, data };
  const sha256 = digest(JSON.stringify(body));
  return { sha256, raw: JSON.stringify({ ...body, sha256 }) + "\n" };
}

export function openStore(cwd, stateRoot = defaultRoot(), namespace = "default") {
  if (typeof process.getuid !== "function") throw new Error("VIGIL requires a POSIX state directory.");
  if (typeof namespace !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(namespace)) {
    throw new Error("Invalid programme name. Use 1–48 letters, digits, dashes or underscores starting with a letter or digit.");
  }
  cwd = fs.realpathSync(cwd);
  const binding = checkout(cwd, namespace);
  if (!isAbsolute(stateRoot)) throw new Error("State root must be an absolute path.");
  stateRoot = resolve(stateRoot);
  const physical = physicalPath(stateRoot);
  if (inside(binding.root, stateRoot) || inside(binding.root, physical)) {
    throw new Error("State root must be outside the Git worktree.");
  }
  const directory = join(stateRoot, digest(JSON.stringify([binding.root, namespace])));

  function checkBinding(actual) {
    if (actual?.root !== binding.root || actual.branch !== binding.branch ||
        actual.head !== binding.head || actual.namespace !== namespace) {
      throw new Error("Worktree, branch, HEAD or programme differs from the checkpoint. Reconcile before continuing.");
    }
  }

  function history() {
    checkBinding(checkout(cwd, namespace));
    if (physicalPath(stateRoot) !== physical) throw new Error("State root was redirected.");
    if (!privateDirectory(stateRoot, false) || !privateDirectory(directory, false)) return null;
    const files = fs.readdirSync(directory).filter(name => !/^\.pending-[0-9a-f-]{36}$/.test(name)).sort();
    let last = null;
    for (const [i, name] of files.entries()) {
      const revision = i + 1;
      if (name !== nameOf(revision)) throw new Error(`Missing or unexpected checkpoint at revision ${revision}.`);
      const raw = snapshot(join(directory, name));
      let record;
      try { record = JSON.parse(raw); } catch { throw new Error(`Corrupt checkpoint ${revision}.`); }
      checkBinding(record?.binding);
      const expected = encode(binding, revision, last?.sha256 ?? null, record.data);
      if (record.data === undefined || raw !== expected.raw) throw new Error(`Corrupt checkpoint ${revision}.`);
      last = record;
    }
    return last;
  }

  function read() {
    const record = history();
    if (record) checkBinding(checkout(cwd, namespace));
    return record ? { revision: record.revision, data: record.data } : null;
  }

  function commit(expectedRevision, data) {
    const last = history();
    if (expectedRevision !== (last?.revision ?? 0)) throw conflict();
    const revision = expectedRevision + 1;
    const stored = JSON.parse(JSON.stringify({ data })).data;
    if (stored === undefined || !isDeepStrictEqual(data, stored)) throw new Error("Checkpoint must contain lossless JSON data.");
    const { raw } = encode(binding, revision, last?.sha256 ?? null, stored);
    if (Buffer.byteLength(raw) > maxBytes) throw new Error("Checkpoint exceeds 8 MiB.");
    privateDirectory(stateRoot, true);
    privateDirectory(directory, true);
    const pending = join(directory, ".pending-" + randomUUID());
    const fd = fs.openSync(pending, "wx", 0o600);
    try {
      try {
        fs.writeFileSync(fd, raw);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      checkBinding(checkout(cwd, namespace));
      // A competing writer can win this exact revision. link never replaces it.
      try { fs.linkSync(pending, join(directory, nameOf(revision))); } catch (error) {
        if (error.code === "EEXIST") throw conflict();
        throw error;
      }
    } finally {
      fs.unlinkSync(pending);
    }
    syncDirectory(directory);
    return { revision, data: stored };
  }

  return Object.freeze({ binding, directory, read, commit });
}
