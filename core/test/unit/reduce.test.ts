import "../tz.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { reduce, isSeat } from "../../src/reduce.ts";

const L = (ts: string, ev: string, d: object, by = "backend", v: number | null = 1) =>
  JSON.stringify(v === null ? { ts, by, ev, d } : { ts, by, ev, d, v });
const T = (m: number) => `2026-12-18T10:${String(m).padStart(2, "0")}:00+05:30`;

test("goals, tasks, runs follow the last event", () => {
  const s = reduce([
    L(T(0), "GoalAdded", { goal: "G1", text: "t" }),
    L(T(1), "TaskAdded", { task: "G1.A", goal: "G1", deps: ["G1.B"], title: "A" }),
    L(T(1), "TaskAdded", { task: "G1.B", goal: "G1", state: "ready" }),
    L(T(2), "TaskStarted", { task: "G1.B", run: "r1", agent: "w", budget_min: 30 }),
    L(T(3), "TaskWaiting", { task: "G1.A", on: { task: "G1.B" } }),
  ]);
  assert.equal(s.goals.G1.state, "open");
  assert.equal(s.tasks["G1.A"].state, "waiting");
  assert.equal(s.tasks["G1.A"].waitTs, T(3));
  assert.deepEqual(s.tasks["G1.A"].wait, { task: "G1.B" });
  assert.equal(s.tasks["G1.B"].state, "running");
  assert.equal(s.runs["G1.B/r1"].open, true);
  assert.equal(s.runs["G1.B/r1"].budget_min, 30);
  assert.equal(s.bad.length, 0);
});

test("run end lines close runs; done/failed/cancelled", () => {
  const s = reduce([
    L(T(0), "TaskStarted", { task: "G1.A", run: "r1", agent: "w" }),
    L(T(1), "RunEnded", { task: "G1.A", run: "r1", status: "done" }),
    L(T(2), "TaskDone", { task: "G1.A", check: "ok" }),
    L(T(3), "TaskStarted", { task: "G1.B", run: "r1", agent: "w" }),
    L(T(4), "RunLost", { task: "G1.B", run: "r1" }),
    L(T(5), "TaskFailed", { task: "G1.B", why: "x" }),
    L(T(6), "GoalCancelled", { goal: "G9" }),
  ]);
  assert.equal(s.runs["G1.A/r1"].open, false);
  assert.equal(s.runs["G1.B/r1"].endEv, "RunLost");
  assert.equal(s.tasks["G1.A"].state, "done");
  assert.equal(s.tasks["G1.B"].state, "failed");
  assert.equal(s.goals.G9.state, "cancelled");
  assert.ok(s.marks.taskDone["G1.A"] > 0);
});

test("items go queued, sent, answered or withdrawn", () => {
  const s = reduce([
    L(T(0), "OwnerItemQueued", { item: "I1", kind: "decision", title: "pick", place: "desk", minutes: 5 }),
    L(T(1), "OwnerItemQueued", { item: "I2", kind: "manual", title: "do", place: "desk", minutes: 1 }),
    L(T(2), "OwnerItemSent", { item: "I1" }),
    L(T(3), "OwnerItemAnswered", { item: "I1", choice: "a" }),
    L(T(4), "OwnerItemWithdrawn", { item: "I2" }),
  ]);
  assert.equal(s.items.I1.state, "answered");
  assert.equal(s.items.I1.sentTs, T(2));
  assert.equal(s.items.I2.state, "withdrawn");
});

test("holds and commands", () => {
  const s = reduce([
    L(T(0), "HoldSet", { scope: "all", end: "tomorrow" }),
    L(T(1), "HoldSet", { scope: "G1", end: "x" }),
    L(T(2), "HoldEnded", { scope: "all" }),
    L(T(3), "CmdGoal", { text: "a" }, "lead"),
    L(T(4), "CmdGoal", { text: "b" }, "lead"),
    L(T(5), "CmdDone", { cmd_ts: T(3) }),
  ]);
  assert.deepEqual(Object.keys(s.holds), ["G1"]);
  assert.deepEqual(s.commands.map((c) => c.pending), [false, true]);
});

test("backend timestamps", () => {
  const s = reduce([
    L(T(0), "BackendTick", { runs: 0, ready: 0, waiting_owner: 0 }),
    L(T(1), "Note", { kind: "k" }),
    L(T(2), "CmdGoal", { text: "a" }, "lead"),
  ]);
  assert.equal(s.backend.lastTs, T(1));
  assert.equal(s.backend.lastTickTs, T(0));
});

test("bad lines are kept with numbers; blank lines skipped", () => {
  const s = reduce([
    L(T(0), "GoalAdded", { goal: "G1" }),
    "{not json",
    "",
    L(T(1), "Bogus", {}),
    L(T(2), "GoalDone", { goal: "G1", extra: 1 }), // invalid but applied
  ]);
  assert.deepEqual(s.bad.map((b) => b.line), [2, 4, 5]);
  assert.equal(s.goals.G1.state, "done");
  assert.equal(s.bad[0].legacy, false);
});

test("legacy tolerance: id, ids, string on, no v", () => {
  const s = reduce([
    L(T(0), "OwnerItemQueued", { id: "I1", kind: "decision", title: "t", place: "p", minutes: 1 }, "backend", null),
    L(T(1), "OwnerItemSent", { ids: ["I1", "I2"] }, "backend", null),
    L(T(2), "TaskWaiting", { task: "G1.A", on: "the owner" }, "backend", null),
  ]);
  assert.equal(s.items.I1.state, "sent");
  assert.equal(s.items.I2.state, "sent");
  assert.equal(s.tasks["G1.A"].wait, "the owner");
  assert.ok(s.bad.every((b) => b.legacy));
});

test("bypass and time-backwards", () => {
  const s = reduce([
    L(T(0), "Note", { kind: "k" }, "backend", null), // legacy before first v: fine
    L(T(30), "Note", { kind: "k" }),
    L(T(31), "Note", { kind: "k" }, "backend", null), // bypass
    L(T(10), "Note", { kind: "k" }), // 21 min backwards
    L(T(8), "Note", { kind: "k" }), // 2 min: fine
  ]);
  assert.deepEqual(s.bypass, [3]);
  assert.deepEqual(s.backwards.map((b) => b.line), [4]);
});

test("hostile ids do not pollute prototypes", () => {
  const s = reduce([
    '{"ts":"2026-12-18T10:00:00+05:30","by":"backend","ev":"GoalAdded","d":{"goal":"__proto__"},"v":1}',
    '{"ts":"2026-12-18T10:00:00+05:30","by":"backend","ev":"TaskReady","d":{"task":"constructor"},"v":1}',
  ]);
  assert.equal(({} as any).state, undefined);
  assert.equal(Object.keys(s.goals).length, 1);
  assert.equal(s.tasks["constructor"].state, "ready");
});

test("F4: one CmdDone settles one of two same-second commands", () => {
  const s = reduce([
    L(T(0), "CmdGoal", { text: "a" }, "lead"),
    L(T(0), "CmdHold", { scope: "all", end: "2099-01-01T00:00:00+05:30", now: true }, "lead"),
    L(T(1), "CmdDone", { cmd_ts: T(0) }),
  ]);
  assert.deepEqual(s.commands.map((c) => c.pending), [false, true]);
  const s2 = reduce([
    L(T(0), "CmdGoal", { text: "a" }, "lead"),
    L(T(0), "CmdGoal", { text: "b" }, "lead"),
    L(T(1), "CmdDone", { cmd_ts: T(0) }),
    L(T(1), "CmdRefused", { cmd_ts: T(0), why: "x" }),
  ]);
  assert.deepEqual(s2.commands.map((c) => c.pending), [false, false]);
});

test("F5: a non-event line without v after v lines is a bypass; legacy before v stays a warn", () => {
  const raw = JSON.stringify({ ts: T(2), by: "backend", ev: "TaskDone", task: "G1.A" });
  const s = reduce([L(T(0), "BackendInit", {}), raw]);
  assert.deepEqual(s.bypass, [2]);
  assert.equal(s.bad[0].legacy, true);
  const early = reduce([raw, L(T(3), "BackendInit", {})]);
  assert.deepEqual(early.bypass, []);
});

test("F6: a very wide stored line does not throw", () => {
  const wide = JSON.stringify({ ts: T(1), by: "backend", ev: "Note", d: { kind: "x", a: new Array(300000).fill(0) }, v: 1 });
  const s = reduce([L(T(0), "BackendInit", {}), wide]);
  assert.equal(s.lines, 2);
  assert.equal(s.bypass.length, 0);
});

test("P9: isSeat on a run and a task, Task.runner, Run.note, prevAgent", () => {
  const A1 = "5f0c2a9e-1111-4222-8333-944455556666";
  const A2 = "9c1e0000-aaaa-4bbb-8ccc-dddddddddddd";
  const lines = [
    L(T(0), "TaskAdded", { task: "G3.SEAT", goal: "G3" }),
    L(T(1), "TaskAdded", { task: "G3.T1", goal: "G3" }),
    L(T(2), "TaskStarted", { task: "G3.SEAT", run: "r1", agent: A1, runner: "seat", brief: "b.md" }),
    L(T(3), "TaskStarted", { task: "G3.T1", run: "r1", agent: A1 }),
  ];
  let s = reduce(lines);
  assert.equal(isSeat(s.runs["G3.SEAT/r1"]), true);
  assert.equal(isSeat(s.tasks["G3.SEAT"]), true);
  assert.equal(s.tasks["G3.SEAT"].runner, "seat");
  assert.equal(isSeat(s.runs["G3.T1/r1"]), false);
  assert.equal(isSeat(s.tasks["G3.T1"]), false);
  assert.equal(isSeat(undefined), false);
  assert.equal(isSeat({ runner: "agent" }), false);
  assert.equal(s.runs["G3.SEAT/r1"].prevAgent, undefined, "the first seat run has no previous agent");
  assert.equal(s.runs["G3.SEAT/r1"].open, true);

  s = reduce([...lines,
    L(T(4), "RunEnded", { task: "G3.SEAT", run: "r1", status: "done", note: "relabelled" }),
    L(T(5), "TaskStarted", { task: "G3.SEAT", run: "r2", agent: A2, runner: "seat", brief: "b.md" }),
    L(T(6), "RunLost", { task: "G3.SEAT", run: "r2" }),
    L(T(7), "TaskStarted", { task: "G3.SEAT", run: "r3", agent: A1, runner: "seat", brief: "b.md" }),
  ]);
  assert.equal(s.runs["G3.SEAT/r1"].note, "relabelled");
  assert.equal(s.runs["G3.SEAT/r1"].open, false);
  assert.equal(s.runs["G3.SEAT/r2"].prevAgent, A1);
  assert.equal(s.runs["G3.SEAT/r2"].note, undefined);
  assert.equal(s.runs["G3.SEAT/r3"].prevAgent, A2);
  assert.equal(s.tasks["G3.T1"].runner, undefined);
  assert.equal(s.bad.length, 0);
});
