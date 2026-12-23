import { constants as F, closeSync, fstatSync, openSync, readSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { validatePlan } from "./planner.js";

export const digest = bytes => createHash("sha256").update(bytes).digest("hex");

// Bound reads even when a file changes while open. Do not persist evidence contents.
function read(cwd, path, limit) {
  if (!path || /[\x00-\x1f\x7f]/.test(path)) throw new Error("Expected a file path.");
  const fd = openSync(resolve(cwd, path), F.O_NOFOLLOW | F.O_NONBLOCK | F.O_RDONLY);
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || !s.size || s.size > limit) throw new Error(`Expected a nonempty regular file up to ${limit} bytes.`);
    const buf = Buffer.alloc(s.size);
    let offset = 0;
    while (offset < s.size) {
      const n = readSync(fd, buf, offset, s.size - offset, offset);
      if (!n) throw new Error("Input changed during read.");
      offset += n;
    }
    const end = fstatSync(fd);
    if (end.size !== s.size || end.ctimeMs !== s.ctimeMs) throw new Error("Input changed during read.");
    return buf;
  } finally { closeSync(fd); }
}

export function readPlan(cwd, file) {
  const data = read(cwd, file, 128 * 1024);
  return validatePlan(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)));
}

export function fingerprint(cwd, file) {
  const data = read(cwd, file, 8 * 1024 * 1024);
  return { sha256: digest(data), bytes: data.length };
}
