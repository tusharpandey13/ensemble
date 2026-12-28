import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { CHECK_NAMES, NON_SKIPPABLE } from "../../src/check-names.ts";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src");
const read = (f: string) => fs.readFileSync(path.join(SRC, f), "utf8");

/** Every anomaly code the check code emits: add("<severity>", "<code>", ...) in check.ts and code: "<code>" in alarms.ts and check.ts. */
function emitted(): Set<string> {
  const out = new Set<string>();
  for (const f of ["check.ts", "alarms.ts"]) {
    const s = read(f);
    for (const m of s.matchAll(/\badd\(\s*"(?:alarm|error|warn)"\s*,\s*"([a-z_-]+)"/g)) out.add(m[1]);
    for (const m of s.matchAll(/\bcode:\s*"([a-z_-]+)"/g)) out.add(m[1]);
  }
  return out;
}

test("CHECK_NAMES holds every code check.ts and alarms.ts emit", () => {
  const missing = [...emitted()].filter((c) => !CHECK_NAMES.includes(c));
  assert.deepEqual(missing, [], "add these to CHECK_NAMES");
});

test("every name in CHECK_NAMES is a quoted literal in the check sources (no stale names)", () => {
  const src = ["check.ts", "alarms.ts", "board.ts"].map(read).join("\n");
  const stale = CHECK_NAMES.filter((c) => !src.includes(`"${c}"`));
  assert.deepEqual(stale, []);
});

test("CHECK_NAMES is sorted and has no duplicates", () => {
  assert.equal(new Set(CHECK_NAMES).size, CHECK_NAMES.length);
  assert.deepEqual([...CHECK_NAMES].sort(), [...CHECK_NAMES]);
});

test("NON_SKIPPABLE names are all known checks and include the integrity set", () => {
  for (const c of NON_SKIPPABLE) assert.ok(CHECK_NAMES.includes(c), c);
  for (const c of ["ledger-tampered", "bypass", "time-backwards", "bad-line", "check-failed", "owner-tap"]) assert.ok(NON_SKIPPABLE.includes(c), c);
});
