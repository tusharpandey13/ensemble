import { test } from "node:test";
import assert from "node:assert/strict";
import { reduce } from "../../src/reduce.ts";
import { check } from "../../src/check.ts";
import { board } from "../../src/board.ts";

const L = (ts: string, ev: string, d: object, by = "backend") => JSON.stringify({ ts, by, ev, d, v: 1 });
const T = (h: number, m = 0, day = 18) => `2026-12-${day}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+05:30`;
const render = (lines: string[], now = T(12)) => {
  const s = reduce(lines);
  return board(s, check(s, { now }), now);
};

test("empty board has all sections in order", () => {
  const out = render([]);
  const heads = out.split("\n").filter((l) => /^[A-Z]/.test(l));
  assert.deepEqual(heads, ["AS OF · 18-Dec 12:00", "CHECK", "GOALS", "WAITING ON YOU", "DECIDED FOR YOU", "RUNNING", "WAITING", "HELD", "LATE", "TODAY"]);
  assert.match(out, /CHECK\n {2}clean/);
});

test("shows running, waiting, held, owner items, today", () => {
  const out = render([
    L(T(9), "BackendTick", { runs: 1, ready: 0, waiting_owner: 1 }),
    L(T(10), "TaskStarted", { task: "G1.A", run: "r1", agent: "w" }),
    L(T(10), "TaskWaiting", { task: "G1.B", on: { item: "I1" } }),
    L(T(10), "HoldSet", { scope: "G2", end: "friday" }),
    L(T(10), "OwnerItemQueued", { item: "I1", kind: "decision", title: "Pick one", place: "desk", minutes: 5 }),
    L(T(11), "TaskDone", { task: "G1.C", check: "ok" }),
    L(T(11), "TaskDone", { task: "G1.D", check: "ok" }),
  ], T(11, 30));
  assert.match(out, /RUNNING\n {2}G1\.A\/r1 90m/);
  assert.match(out, /WAITING\n {2}G1\.B item:I1/);
  assert.match(out, /HELD\n {2}G2 until friday/);
  assert.match(out, /WAITING ON YOU\n {2}I1 Pick one \(5m\)/);
  assert.match(out, /TODAY\n {2}done G1\.C\n {2}done G1\.D/);
});

test("check errors show a count and at most three lines", () => {
  const out = render(["a", "b", "c", "d", "e"]);
  assert.match(out, /CHECK\n {2}5 errors\n {2}bad-line line:1\n {2}bad-line line:2\n {2}bad-line line:3\n[A-Z]/);
});

test("late lists overdue things", () => {
  const out = render([
    L(T(9), "TaskStarted", { task: "G1.A", run: "r1", agent: "w", budget_min: 10 }),
    L(T(9), "BackendTick", { runs: 1, ready: 0, waiting_owner: 0 }),
  ], T(9, 35));
  assert.match(out, /LATE\n {2}open-run G1\.A\/r1/);
});

test("every line is at most 40 columns; long text is cut with an ellipsis", () => {
  const title = "x".repeat(100);
  const out = render([L(T(9), "OwnerItemQueued", { item: "I1", kind: "manual", title, place: "p", minutes: 1 })]);
  for (const line of out.split("\n")) assert.ok([...line].length <= 40, line);
  assert.match(out, /x…\n/);
});

test("GOALS: open goals best first with the score, hours since milestone, owner", () => {
  const out = render([
    L(T(1), "GoalAdded", { goal: "G1", text: "alpha" }),
    L(T(1), "GoalAdded", { goal: "G2", text: "beta" }),
    L(T(1), "GoalAdded", { goal: "G3", text: "gamma" }),
    L(T(1), "GoalAdded", { goal: "G4", text: "closed" }),
    L(T(2), "GoalDone", { goal: "G4" }),
    L(T(3), "PrioritySet", { goal: "G1", rate: 6, why: "w", cmd_ts: T(3) }),
    L(T(4), "PrioritySet", { goal: "G1", rate: 8, why: "w", cmd_ts: T(4) }),
    L(T(6), "MilestoneSet", { goal: "G1", milestone: "M1", outcome: "o", check: "c" }),
    L(T(7), "MilestoneReached", { goal: "G1", milestone: "M1", evidence: "e" }),
    L(T(8), "Note", { kind: "milestone-reached", goal: "G2" }),
    L(T(9), "GoalOwnerSet", { goal: "G2", agent: "backend:G2", why: "w", cmd_ts: T(9) }),
  ], T(12));
  const rows = out.split("\n").slice(out.split("\n").indexOf("GOALS") + 1).filter((l) => l.startsWith("  ")).slice(0, 3);
  assert.deepEqual(rows, ["  G1 11.3 5h ms backend alpha", "  G2 1.9 4h ms backend:G2 beta", "  G3 1.9 11h add backend gamma"]);
  assert.ok(!out.includes("closed"));
});
