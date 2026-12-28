import "../tz.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { reduce } from "../../src/reduce.ts";
import { check } from "../../src/check.ts";
import type { Facts } from "../../src/check.ts";
import { parsePins } from "../../src/pins.ts";
import { crossCheck, validateEvent } from "../../src/events.ts";

const L = (ts: string, ev: string, d: object, by = "backend", v = true) => JSON.stringify(v ? { ts, by, ev, d, v: 1 } : { ts, by, ev, d });
const T = (h: number, m = 0) => `2026-12-18T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+05:30`;
const codes = (lines: string[], facts: Partial<Facts> = {}) =>
  check(reduce(lines), { now: T(12), ...facts }).map((a) => `${a.severity} ${a.code} ${a.subject}`);
const G = L(T(9), "GoalAdded", { goal: "G1" });
const add = L(T(9, 1), "TaskAdded", { task: "G1.A", goal: "G1" });
const SHA1 = "a".repeat(64);
const SHA2 = "b".repeat(64);
const SHA3 = "c".repeat(64);

test("F1: parsePins skips SUPERSEDED/RETIRED/VOID rows; the last live row wins", () => {
  const p = parsePins([
    `| Stepx | r1 | ${SHA1} | SUPERSEDED |`,
    `| Stepx | r2 | ${SHA2} | live |`,
    `| Stepx | r3 | ${SHA3} | retired by r4 |`,
    `| Stepy | r1 | ${SHA1} | void |`,
    `| Stepz | r1 | ${SHA1} | live |`,
    `| Stepz | r2 | ${SHA2} | live |`,
  ].join("\n"));
  assert.deepEqual(p.Stepx, [SHA2]);
  assert.equal(p.Stepy, undefined);
  assert.deepEqual(p.Stepz, [SHA2]);
});

test("F1: a was-wait clears only when the winning live row differs from was", () => {
  const w = [G, add, L(T(10), "TaskWaiting", { task: "G1.A", on: { pin: "Stepx", was: SHA2 } })];
  const pins = parsePins(`| Stepx | r1 | ${SHA1} | SUPERSEDED |\n| Stepx | r2 | ${SHA2} | live |\n`);
  assert.deepEqual(codes(w, { pins }).filter((c) => c.includes("cleared")), []);
  const next = parsePins(`| Stepx | r1 | ${SHA1} | SUPERSEDED |\n| Stepx | r2 | ${SHA2} | SUPERSEDED |\n| Stepx | r3 | ${SHA3} | live |\n`);
  assert.deepEqual(codes(w, { pins: next }).filter((c) => c.includes("cleared")), ["error cleared-wait G1.A"]);
});

test("F2: OwnerItemAnswered on a v line needs cmd_ts and no decided; legacy lines stay readable", () => {
  assert.match(validateEvent("backend", "OwnerItemAnswered", { item: "I1", choice: "you-decide", decided: "A" }) ?? "OK", /decided/);
  assert.match(validateEvent("backend", "OwnerItemAnswered", { item: "I1", choice: "A" }) ?? "OK", /cmd_ts/);
  assert.equal(validateEvent("backend", "OwnerItemAnswered", { item: "I1", choice: "A", cmd_ts: T(10) }), null);
  assert.equal(validateEvent("backend", "OwnerItemAnswered", { item: "I1", decided: "A" }, true), null);
  const s = reduce([L(T(9), "OwnerItemQueued", { item: "I1", kind: "decision", title: "t", place: "p", minutes: 1 }, "backend", false), L(T(10), "OwnerItemAnswered", { item: "I1", decided: "A" }, "backend", false)]);
  assert.equal(s.bad.filter((b) => !b.legacy).length, 0);
});

test("F2: an answer rests on a CmdAnswer for the same item", () => {
  const lines = [L(T(10), "CmdAnswer", { item: "I1", choice: "A", owner_words: "A please" }, "lead")];
  assert.equal(crossCheck("OwnerItemAnswered", { item: "I1", cmd_ts: T(10) }, lines), null);
  assert.match(crossCheck("OwnerItemAnswered", { item: "I2", cmd_ts: T(10) }, lines) ?? "OK", /CmdAnswer/);
  assert.match(crossCheck("OwnerItemAnswered", { item: "I1", cmd_ts: T(11) }, lines) ?? "OK", /CmdAnswer/);
});

test("F2: CmdSet needs owner_words, so it cannot carry an answer without the owner", () => {
  assert.match(validateEvent("lead", "CmdSet", { key: "answer", value: { item: "I1", choice: "A" } }) ?? "OK", /owner_words/);
  assert.equal(validateEvent("lead", "CmdSet", { key: "k", value: 1, owner_words: "set k to 1" }), null);
});

const ITEM = L(T(9, 30), "OwnerItemQueued", { item: "I1", kind: "decision", title: "t", place: "p", minutes: 1 });
test("F3: a wait on a queued item is quiet at 0 min; unsent-item owns it after the grace", () => {
  const w = [G, add, ITEM, L(T(9, 40), "TaskWaiting", { task: "G1.A", on: { item: "I1" } })];
  assert.deepEqual(codes(w, { now: T(9, 31) }), []);
  assert.deepEqual(codes(w, { now: T(10, 30) }), ["error unsent-item I1"]);
});

test("F3: work that rests on legacy lines is a warning, on v lines an error", () => {
  const legacy = [L(T(9), "GoalAdded", { goal: "G1" }, "backend", false), L(T(9, 1), "TaskAdded", { task: "G1.A", goal: "G1", state: "planned" }, "backend", false)];
  assert.deepEqual(codes(legacy).filter((c) => c.includes("idle")), ["warn idle-with-work G1"]);
  assert.deepEqual(codes([G, add]).filter((c) => c.includes("idle")), ["error idle-with-work G1"]);
});

test("F4: a legacy CmdDone settles every command with that cmd_ts, a v one settles one", () => {
  const cmds = [L(T(10), "CmdGoal", { text: "a" }, "lead"), L(T(10), "CmdGoal", { text: "b" }, "lead"), L(T(10), "CmdGoal", { text: "c" }, "lead")];
  const pending = (lines: string[]) => reduce(lines).commands.filter((c) => c.pending).length;
  assert.equal(pending([...cmds, L(T(10, 1), "CmdDone", { cmd_ts: T(10) }, "backend", false)]), 0);
  assert.equal(pending([...cmds, L(T(10, 1), "CmdDone", { cmd_ts: T(10) })]), 2);
  assert.equal(pending([...cmds, L(T(10, 1), "CmdDone", { cmd_ts: T(10) }), L(T(10, 2), "CmdRefused", { cmd_ts: T(10), why: "x" })]), 1);
});

test("F5: a hold past its end stops suppressing checks and is reported", () => {
  const h = L(T(9, 2), "HoldSet", { scope: "all", end: T(10) });
  assert.deepEqual(codes([G, add, L(T(9, 2), "HoldSet", { scope: "all", end: T(13) })]), []);
  const c = codes([G, add, h]);
  assert.ok(c.includes("error idle-with-work G1"), c.join());
  assert.ok(c.includes("warn expired-hold all"), c.join());
  const done = codes([G, L(T(9, 1), "TaskAdded", { task: "G1.A", goal: "G1" }), L(T(9, 2), "TaskDone", { task: "G1.A", check: "x" }), h]);
  assert.ok(done.includes("error stalled-goal G1"), done.join());
});
